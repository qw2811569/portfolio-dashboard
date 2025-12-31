#!/usr/bin/env python3
from __future__ import annotations

import argparse
import contextlib
import ctypes
import datetime as dt
import importlib
import json
import math
import os
import re
import sys
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo


TAIPEI = ZoneInfo("Asia/Taipei")
UTC = dt.timezone.utc
READ_ENV_KEYS = {
    "SHIOAJI_API_KEY",
    "SHIOAJI_SECRET_KEY",
    "SHIOAJI_READONLY",
    "SHIOAJI_ALLOW_ORDER",
}
FALLBACK_BROKER_REDACT_CONFIG = {
    "exact": [
        "SHIOAJI_API_KEY",
        "SHIOAJI_SECRET_KEY",
        "SHIOAJI_CERT_PATH",
        "SHIOAJI_CA_PATH",
        "SHIOAJI_CERT_PASSWORD",
        "SHIOAJI_CERT_PASS",
        "SHIOAJI_ACCOUNT",
        "SHIOAJI_ACCOUNT_ID",
        "SHIOAJI_ACCT",
        "SHIOAJI_PERSON_ID",
        "SHIOAJI_PERSONAL_ID",
        "SHIOAJI_ID_NO",
        "SHIOAJI_NATIONAL_ID",
    ],
    "patterns": [
        r"^SHIOAJI_.*(API_?KEY|SECRET|CERT|CA_?PATH|PASSWORD|PASS|ACCOUNT|ACCT|PERSON_?ID|PERSONAL_?ID|ID_?NO|NATIONAL_?ID).*$",
    ],
}
DEFAULT_BATCH_SIZE = 200


def load_broker_redaction_config() -> tuple[tuple[str, ...], tuple[re.Pattern[str], ...]]:
    config_path = Path(__file__).resolve().parents[2] / "config" / "broker-redaction-env.json"
    try:
        raw = json.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raw = FALLBACK_BROKER_REDACT_CONFIG

    exact_values = raw.get("exact") if isinstance(raw, dict) else None
    pattern_values = raw.get("patterns") if isinstance(raw, dict) else None
    exact = tuple(
        str(key or "").strip()
        for key in (
            exact_values
            if isinstance(exact_values, list)
            else FALLBACK_BROKER_REDACT_CONFIG["exact"]
        )
        if str(key or "").strip()
    )
    patterns: list[re.Pattern[str]] = []
    source_patterns = (
        pattern_values
        if isinstance(pattern_values, list)
        else FALLBACK_BROKER_REDACT_CONFIG["patterns"]
    )
    for pattern in source_patterns:
        try:
            patterns.append(re.compile(str(pattern)))
        except re.error:
            continue
    return exact, tuple(patterns)


BROKER_REDACT_ENV_KEYS, BROKER_REDACT_ENV_PATTERNS = load_broker_redaction_config()


def clean_bool(value: Any) -> str:
    return str(value or "").strip().lower()


def today_taipei() -> dt.date:
    return dt.datetime.now(TAIPEI).date()


def parse_env_value(value: str) -> str:
    raw = value.strip()
    if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in {"'", '"'}:
        return raw[1:-1]
    return raw


def load_env_file(path: str | os.PathLike[str]) -> None:
    env_path = Path(path)
    if not env_path.exists():
        return

    try:
        lines = env_path.read_text(encoding="utf-8").splitlines()
    except OSError as exc:
        raise RuntimeError(f"failed to read env file: {exc}") from exc

    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key not in READ_ENV_KEYS or key in os.environ:
            continue
        os.environ[key] = parse_env_value(value)


def is_broker_redact_env_key(key: str) -> bool:
    normalized = str(key or "").strip()
    if not normalized:
        return False
    return normalized in BROKER_REDACT_ENV_KEYS or any(
        pattern.search(normalized) for pattern in BROKER_REDACT_ENV_PATTERNS
    )


def iter_broker_redact_env_keys() -> list[str]:
    keys = set(BROKER_REDACT_ENV_KEYS)
    keys.update(key for key in os.environ if is_broker_redact_env_key(key))
    return sorted(keys)


def redact_text(value: Any) -> str:
    text = str(value)
    for key in iter_broker_redact_env_keys():
        secret = str(os.environ.get(key) or "").strip()
        if secret and len(secret) >= 4:
            text = text.replace(secret, f"[REDACTED:{key}]")
    return text


def json_default(value: Any) -> str:
    if isinstance(value, (dt.date, dt.datetime)):
        return value.isoformat()
    return str(value)


def flush_process_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except Exception:
            pass
    try:
        ctypes.CDLL(None).fflush(None)
    except Exception:
        pass


@contextlib.contextmanager
def redirect_os_stdout_to_stderr():
    stdout_fd = sys.stdout.fileno()
    stderr_fd = sys.stderr.fileno()
    saved_stdout_fd = os.dup(stdout_fd)
    try:
        flush_process_stdio()
        os.dup2(stderr_fd, stdout_fd)
        with contextlib.redirect_stdout(sys.stderr):
            yield
    finally:
        flush_process_stdio()
        os.dup2(saved_stdout_fd, stdout_fd)
        os.close(saved_stdout_fd)


def emit_payload(payload: dict[str, Any], exit_code: int = 0) -> None:
    print(json.dumps(payload, ensure_ascii=False, sort_keys=True, default=json_default))
    raise SystemExit(exit_code)


def error_payload(stage: str, message: str, *, code: str | None = None) -> dict[str, Any]:
    return {
        "date": today_taipei().isoformat(),
        "asOf": None,
        "prices": {},
        "errors": [
            {
                "code": code,
                "stage": stage,
                "message": redact_text(message),
            }
        ],
    }


def assert_readonly_guard() -> None:
    readonly = clean_bool(os.environ.get("SHIOAJI_READONLY"))
    allow_order = clean_bool(os.environ.get("SHIOAJI_ALLOW_ORDER"))
    if readonly == "true" and allow_order == "false":
        return

    message = "refusing to run unless SHIOAJI_READONLY=true and SHIOAJI_ALLOW_ORDER=false"
    print(f"[collect_close] {message}", file=sys.stderr)
    emit_payload(error_payload("readonly_guard", message), exit_code=2)


def normalize_codes(values: list[str]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for value in values:
        for part in str(value or "").split(","):
            code = part.strip()
            if not code or code in seen:
                continue
            seen.add(code)
            out.append(code)
    return out


def chunk_codes(codes: list[str], batch_size: int = DEFAULT_BATCH_SIZE) -> list[list[str]]:
    safe_size = max(1, min(DEFAULT_BATCH_SIZE, int(batch_size or DEFAULT_BATCH_SIZE)))
    return [codes[i : i + safe_size] for i in range(0, len(codes), safe_size)]


def to_list(value: Any) -> list[Any]:
    if value is None:
        return []
    if hasattr(value, "tolist"):
        return list(value.tolist())
    if isinstance(value, (list, tuple)):
        return list(value)
    return [value]


def get_series(kbars: Any, keys: tuple[str, ...]) -> list[Any]:
    for key in keys:
        if isinstance(kbars, dict) and key in kbars:
            return to_list(kbars[key])
        if hasattr(kbars, key):
            return to_list(getattr(kbars, key))
    return []


def to_float(value: Any) -> float | None:
    try:
        result = float(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return None
    if not math.isfinite(result):
        return None
    return result


def normalize_exchange(value: Any, fallback: str) -> str:
    text = str(value or fallback or "").strip()
    if "." in text:
        text = text.split(".")[-1]
    return text or fallback


def normalize_timestamp(value: Any) -> str | None:
    if value is None:
        return None

    if hasattr(value, "to_pydatetime"):
        value = value.to_pydatetime()

    if isinstance(value, dt.datetime):
        parsed = value
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=TAIPEI)
        return parsed.astimezone(TAIPEI).isoformat(timespec="seconds")

    if isinstance(value, dt.date):
        parsed = dt.datetime.combine(value, dt.time(13, 30), tzinfo=TAIPEI)
        return parsed.isoformat(timespec="seconds")

    if isinstance(value, (int, float)) and math.isfinite(float(value)):
        raw = float(value)
        magnitude = abs(raw)
        if magnitude > 1e17:
            seconds = raw / 1_000_000_000
        elif magnitude > 1e14:
            seconds = raw / 1_000_000
        elif magnitude > 1e11:
            seconds = raw / 1_000
        else:
            seconds = raw
        # Shioaji kbars encode Taiwan market wall-clock as a numeric timestamp.
        # Treating it as an absolute UTC instant would shift 13:30 close to
        # 21:30+08. Decode the epoch fields, then attach Asia/Taipei.
        parsed = dt.datetime.utcfromtimestamp(seconds).replace(tzinfo=TAIPEI)
        return parsed.isoformat(timespec="seconds")

    text = str(value).strip()
    if not text:
        return None
    if text.isdigit():
        return normalize_timestamp(int(text))

    candidate = text.replace("Z", "+00:00")
    if len(candidate) == 10 and candidate[4] == "-" and candidate[7] == "-":
        candidate = f"{candidate}T13:30:00+08:00"
    else:
        candidate = candidate.replace(" ", "T")

    try:
        parsed = dt.datetime.fromisoformat(candidate)
    except ValueError:
        return None

    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=TAIPEI)
    return parsed.astimezone(TAIPEI).isoformat(timespec="seconds")


# Substrings of the RuntimeError messages below that mean "this instrument has
# no usable daily kbar" (as opposed to a transient fetch error). Keep in sync
# with the raise statements in this module + KBARS_NO_DATA_MARKERS in
# api/cron/collect-close.js (Node message-marker fallback).
KBARS_NO_DATA_MARKERS = (
    "kbars returned no Close values",
    "kbars returned no usable latest close",
    "contract not found",
)


def latest_close_from_kbars(kbars: Any, *, with_raw: bool = False) -> tuple:
    """Return (latestClose, latestTs, previousClose).

    previousClose is the close of the immediately-PRIOR trading SESSION — the next
    positive-close kbar on an EARLIER calendar day. The kbar series IS the actual
    trading-session sequence (no weekend/holiday/cron gaps), so this is the genuine
    "yesterday" for a one-day delta — unlike walking back through daily snapshots,
    which can skip a missing snapshot and mislabel a multi-session move as today's
    (hostile-QA R1 blocker on PR #549). None when the window has only one session.
    """
    closes = get_series(kbars, ("Close", "close"))
    timestamps = get_series(kbars, ("ts", "Timestamp", "Time", "Date"))
    if not closes:
        raise RuntimeError("kbars returned no Close values")

    latest_raw: Any = None
    latest_close: float | None = None
    latest_ts: str | None = None
    previous_close: float | None = None
    for index in range(len(closes) - 1, -1, -1):
        close = to_float(closes[index])
        if close is None or close <= 0:
            continue
        ts = normalize_timestamp(timestamps[index] if index < len(timestamps) else None)
        if not ts:
            continue
        if latest_close is None:
            latest_close, latest_ts = close, ts
            latest_raw = timestamps[index] if index < len(timestamps) else None
            continue
        # First positive close on an earlier calendar day = the prior session.
        if ts[:10] != (latest_ts or "")[:10]:
            previous_close = close
            break

    if latest_close is None or latest_ts is None:
        raise RuntimeError("kbars returned no usable latest close")
    result = (latest_close, latest_ts, previous_close)
    return (*result, latest_raw) if with_raw else result


def resolve_contract(api: Any, code: str) -> tuple[Any | None, str | None]:
    stocks = getattr(getattr(api, "Contracts", None), "Stocks", None)
    if stocks is None:
        return None, None

    for exchange in ("TSE", "OTC"):
        group = getattr(stocks, exchange, None)
        getter = getattr(group, "get", None)
        contract = getter(code) if callable(getter) else None
        if contract:
            return contract, normalize_exchange(getattr(contract, "exchange", None), exchange)

    return None, None



def timestamp_identity(value: Any) -> tuple[dict[str, Any], str]:
    """Keep pre-normalization type/value; unsupported text cannot leak SDK secrets."""
    if hasattr(value, "to_pydatetime"):
        value = value.to_pydatetime()
    if isinstance(value, dt.datetime):
        return {"kind": "datetime", "value": value.isoformat()}, "subsecond" if value.microsecond else "second"
    if isinstance(value, dt.date):
        return {"kind": "date", "value": value.isoformat()}, "date"
    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
        return {"kind": "numeric-wall-clock", "value": str(value)}, "unknown"
    if isinstance(value, str) and re.fullmatch(r"[0-9TtZz:+. /-]{1,80}", value):
        precision = "date" if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value.strip()) else "unknown"
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?", value.strip()):
            precision = "subsecond" if "." in value else "second"
        return {"kind": "string", "value": value}, precision
    return {"kind": "unsupported", "value": None}, "unknown"

def collect_one(api: Any, code: str, *, start: dt.date, end: dt.date, timeout_ms: int) -> dict[str, Any]:
    contract, exchange = resolve_contract(api, code)
    if not contract:
        raise RuntimeError("contract not found in Stocks.TSE/Stocks.OTC")

    request_started_at = dt.datetime.now(UTC).isoformat()
    kbars = api.kbars(
        contract,
        start=start.isoformat(),
        end=end.isoformat(),
        timeout=timeout_ms,
    )
    request_finished_at = dt.datetime.now(UTC).isoformat()
    close, ts, previous_close, raw = latest_close_from_kbars(kbars, with_raw=True)
    identity, precision = timestamp_identity(raw)
    row: dict[str, Any] = {
        "close": close,
        "ts": ts,
        "exchange": exchange or normalize_exchange(getattr(contract, "exchange", None), ""),
        "observation": {
            "rawTimestampIdentity": identity,
            "timestampPrecision": precision,
            "normalizedTimestamp": ts,
            "requestedFrom": start.isoformat(),
            "requestedTo": end.isoformat(),
            "requestStartedAt": request_started_at,
            "requestFinishedAt": request_finished_at,
        },
    }
    # Genuine prior-session close for the daily delta (rescue path). Omitted when
    # the kbar window had only one session, so consumers can fall back rather than
    # invent a delta.
    if previous_close is not None and previous_close > 0:
        row["previousClose"] = previous_close
    return row


def build_result(
    prices: dict[str, dict[str, Any]],
    errors: list[dict[str, Any]],
    *,
    fallback_date: dt.date,
) -> dict[str, Any]:
    timestamps = [price["ts"] for price in prices.values() if price.get("ts")]
    as_of = sorted(timestamps)[-1] if timestamps else None
    date = as_of[:10] if as_of else fallback_date.isoformat()
    return {
        "date": date,
        "asOf": as_of,
        "prices": prices,
        "errors": errors,
    }


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Collect Shioaji latest daily close prices")
    parser.add_argument("codes", nargs="*", help="Stock/warrant codes; comma-separated is allowed")
    parser.add_argument("--codes", dest="codes_csv", default="", help="Comma-separated codes")
    parser.add_argument("--env-file", default=".env.local", help="Env file with SHIOAJI_* settings")
    parser.add_argument("--batch-size", type=int, default=DEFAULT_BATCH_SIZE)
    parser.add_argument("--lookback-days", type=int, default=14)
    parser.add_argument("--timeout-ms", type=int, default=30_000)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(list(argv or sys.argv[1:]))
    try:
        load_env_file(args.env_file)
    except RuntimeError as exc:
        print(f"[collect_close] {redact_text(exc)}", file=sys.stderr)
        emit_payload(error_payload("env_load", str(exc)), exit_code=2)

    assert_readonly_guard()

    codes = normalize_codes([args.codes_csv, *args.codes])
    if not codes:
        emit_payload(error_payload("input", "at least one code is required"), exit_code=2)

    api_key = str(os.environ.get("SHIOAJI_API_KEY") or "").strip()
    secret_key = str(os.environ.get("SHIOAJI_SECRET_KEY") or "").strip()
    if not api_key or not secret_key:
        emit_payload(error_payload("env", "SHIOAJI_API_KEY and SHIOAJI_SECRET_KEY are required"), exit_code=2)

    end_date = today_taipei()
    lookback_days = max(1, int(args.lookback_days or 14))
    start_date = end_date - dt.timedelta(days=lookback_days)
    timeout_ms = max(1_000, int(args.timeout_ms or 30_000))
    prices: dict[str, dict[str, Any]] = {}
    errors: list[dict[str, Any]] = []
    api = None

    try:
        with redirect_os_stdout_to_stderr():
            try:
                sj = importlib.import_module("shioaji")
                api = sj.Shioaji(simulation=False)
                api.login(
                    api_key=api_key,
                    secret_key=secret_key,
                    fetch_contract=True,
                    contracts_timeout=timeout_ms,
                    subscribe_trade=False,
                )

                for batch in chunk_codes(codes, args.batch_size):
                    for code in batch:
                        try:
                            prices[code] = collect_one(
                                api,
                                code,
                                start=start_date,
                                end=end_date,
                                timeout_ms=timeout_ms,
                            )
                        except Exception as exc:  # noqa: BLE001 - collector records per-code failures.
                            # Classify "this instrument simply has no daily kbar"
                            # (warrants / index / delisted / halted) vs a transient
                            # fetch error, so the cron can tolerate the former
                            # without degrading the whole batch.
                            raw_message = str(exc)
                            reason = (
                                "no_data"
                                if any(marker in raw_message for marker in KBARS_NO_DATA_MARKERS)
                                else "error"
                            )
                            errors.append(
                                {
                                    "code": code,
                                    "stage": "kbars",
                                    "reason": reason,
                                    "message": redact_text(exc),
                                }
                            )
            finally:
                if api is not None:
                    try:
                        api.logout()
                    except Exception as exc:  # noqa: BLE001 - logout failure is diagnostic only.
                        errors.append(
                            {"code": None, "stage": "logout", "message": redact_text(exc)}
                        )
    except Exception as exc:  # noqa: BLE001 - top-level collector failure becomes JSON.
        errors.append({"code": None, "stage": "collector", "message": redact_text(exc)})

    emit_payload(build_result(prices, errors, fallback_date=end_date), exit_code=0)
    return 0


if __name__ == "__main__":
    main()
