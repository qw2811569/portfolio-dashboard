#!/usr/bin/env python3
"""PD 拉取式 CD 上線遷移工具（CD-5e）。

僅使用 Python 3.9+ 標準庫，設計為以 `/usr/bin/python3 -IB` 執行。
將原本分散於 MIGRATION.md 的守門、鎖定、備份、plist 更新、演練、驗證與退回邏輯
集中到此工具，確保守門只寫一次且所有子命令皆先行驗證前置條件。
"""
from __future__ import annotations

import argparse
import base64
from collections import Counter
from contextlib import contextmanager, ExitStack
from datetime import datetime, timezone
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import plistlib
import pwd
import re
import secrets
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
from typing import Any, BinaryIO, Dict, Iterator, List, Optional, Tuple
import urllib.error
import urllib.parse
import urllib.request

REPO_KEY = "qw2811569/portfolio-dashboard"
COMPONENT_ID = "pd-web"
DEFAULT_BRANCH = "main"
DEFAULT_MIRROR_URL = "https://github.com/qw2811569/portfolio-dashboard.git"
DEFAULT_PROD_RT = "/Volumes/JCV-Projects/runtime/portfolio-dashboard"
DEFAULT_PROD_CD_ROOT = "/Volumes/JCV-Projects/runtime/_cd"
DEFAULT_PROD_JCV_OPS_ROOT = "/Volumes/JCV-Projects/runtime/jcv-ops"
DEFAULT_PROD_API_LABEL = "local.jcv.pd-api"
DEFAULT_PROD_WEB_LABEL = "com.portfolio.local-server"
DEFAULT_PROD_API_PORT = "3000"
DEFAULT_PROD_WEB_PORT = "3002"
PROD_FORBIDDEN_PORTS = frozenset({int(DEFAULT_PROD_API_PORT), int(DEFAULT_PROD_WEB_PORT)})
DEFAULT_PROD_LAUNCHCTL = "/bin/launchctl"
DEFAULT_TAILSCALE_BIN = "/usr/local/bin/tailscale"
DEFAULT_PROD_TOOLCHAIN_BIN = "/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin"
DEFAULT_PROD_CD_PULLER_DIR = "/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current"
SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
RECEIPT_SCHEMA = "jcv.pd-migrate-receipt/v1"
MANIFEST_REL_PATHS = (".jcv-release-manifest.json", "dist/release-manifest.json")
REBUILD_METADATA_FILES = frozenset(
    {".jcv-release-manifest.json", "dist/release-manifest.json", "SHA256SUMS"}
)
MANIFEST_VOLATILE_KEYS = frozenset({"builtAt", "runId"})

RECEIPT_PIPELINE_ORDER: Tuple[str, ...] = (
    "link",
    "plists",
    "reload",
    "seed-state",
    "drill-switch",
    "drill-reject",
    "rollback-to",
    "verify",
    "archive-release",
    "registry-enable",
    "dry-run",
)

CORE_VARS = (
    "PD_MIG_RT",
    "PD_MIG_CD_ROOT",
    "PD_MIG_LAUNCH_AGENTS_DIR",
    "PD_MIG_API_LABEL",
    "PD_MIG_WEB_LABEL",
    "PD_MIG_API_PORT",
    "PD_MIG_WEB_PORT",
    "PD_MIG_LAUNCHCTL_BIN",
)

AUX_VARS = (
    "PD_MIG_BACKUP_BASE",
    "PD_MIG_OVERLAY_FILE",
    "PD_MIG_MIRROR_URL",
    "PD_MIG_LAUNCHD_DOMAIN",
    "PD_MIG_WEB_HOST",
    "PD_MIG_TOOLCHAIN_BIN",
    "PD_MIG_CD_PULLER_DIR",
    "PD_MIG_DEPLOY_ENV_DIR",
    "PD_MIG_STORAGE_LOCAL_DATA_DIR",
    "PD_MIG_REHEARSAL_REAL_LAUNCHCTL",
)
# 工具位置也可在正式模式指定，不能當作排練模式的識別變數。
KNOWN_PD_MIG_VARS = frozenset(CORE_VARS) | frozenset(AUX_VARS) | {"PD_MIG_TAILSCALE_BIN"}

FORBIDDEN_RECEIPT_KEYS = frozenset(
    {
        "token",
        "secret",
        "password",
        "env",
        "environmentvariables",
        "environment_variables",
        "private_overlay",
        "overlay_values",
    }
)


class MigrateError(RuntimeError):
    """Expected operational or guard failure with clear diagnostic message."""


class _CorruptRegistryError(MigrateError):
    """Raised when registry.json exists as a regular file but cannot be parsed or is malformed."""


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_now_iso() -> str:
    return utc_now().isoformat(timespec="seconds")


def rehearsal_rt_for(cfg: Dict[str, Any]) -> Optional[str]:
    return str(cfg["rt"]) if cfg.get("mode") == "rehearsal" else None


def realpath_str(raw: str) -> str:
    return os.path.realpath(os.path.expanduser(raw))


def _split_existing_prefix(path_obj: Path) -> Tuple[Path, Tuple[str, ...]]:
    cur = path_obj
    tail: List[str] = []
    while True:
        try:
            if cur.exists():
                return cur, tuple(reversed(tail))
        except OSError:
            pass
        if cur.parent == cur:
            return cur, tuple(reversed(tail))
        tail.append(cur.name)
        cur = cur.parent


def _tail_has_casefold_prefix(cand_parts: Tuple[str, ...], base_parts: Tuple[str, ...]) -> bool:
    if len(cand_parts) < len(base_parts):
        return False
    return all(c.casefold() == b.casefold() for c, b in zip(cand_parts, base_parts))


def is_path_inside(candidate: str, parent: str) -> bool:
    cand = Path(realpath_str(candidate))
    base = Path(realpath_str(parent))
    try:
        cand.relative_to(base)
        return True
    except ValueError:
        pass

    cand_exist, cand_tail = _split_existing_prefix(cand)
    base_exist, base_tail = _split_existing_prefix(base)

    for anc in (cand_exist, *cand_exist.parents):
        try:
            if os.path.samefile(anc, base_exist):
                if not base_tail:
                    return True
                cand_rem = cand.parts[len(anc.parts) :]
                if _tail_has_casefold_prefix(cand_rem, base_tail):
                    return True
                break
        except OSError:
            continue

    for b_anc in base_exist.parents:
        try:
            if os.path.samefile(cand_exist, b_anc):
                base_rem = base.parts[len(b_anc.parts) :]
                if _tail_has_casefold_prefix(cand_tail, base_rem):
                    return True
                break
        except OSError:
            continue

    return False


def assert_partial_vars_complete(core_set: int, aux_set: int, missing: List[str]) -> str:
    if core_set == 0 and aux_set == 0:
        return "prod"
    if core_set == len(CORE_VARS):
        return "rehearsal"
    missing_text = " ".join(missing) if missing else "無"
    raise MigrateError(
        f"中止：排練變數只設了一部分（核心已設 {core_set}/{len(CORE_VARS)}，缺少：{missing_text}），為避免誤打正式機已中止"
    )


def assert_owner_consent(mode: str, has_owner_consent: bool) -> None:
    if mode == "prod" and not has_owner_consent:
        raise MigrateError(
            "中止：正式模式必須明確帶入 --i-have-owner-consent（須先完成同機排練並經本人同意才可動正式機）"
        )


def receipt_steps_from(step: str, *, include_self: bool = True) -> Tuple[str, ...]:
    """Return pipeline steps from `step` onward using the single RECEIPT_PIPELINE_ORDER."""
    try:
        idx = RECEIPT_PIPELINE_ORDER.index(step)
    except ValueError:
        raise MigrateError(f"未知的收據管線步驟：{step!r}") from None
    return RECEIPT_PIPELINE_ORDER[idx if include_self else idx + 1 :]


def get_account_home_dir() -> str:
    """Return the OS account home directory via pwd (independent of HOME env var)."""
    try:
        return pwd.getpwuid(os.getuid()).pw_dir
    except (KeyError, AttributeError, OSError):
        return os.path.expanduser("~")


def _effective_home_dirs(home_dir: str, account_home_dir: Optional[str] = None) -> Tuple[str, ...]:
    acct = get_account_home_dir() if account_home_dir is None else account_home_dir
    homes: List[str] = []
    for raw in (home_dir, acct):
        val = str(raw or "").strip()
        if val and val not in homes:
            homes.append(val)
    return tuple(homes)


def prod_forbidden_roots(home_dir: str, *, account_home_dir: Optional[str] = None) -> Tuple[str, ...]:
    """All formal machine roots (for both HOME and pwd account home) that rehearsal paths must never touch or enclose."""
    roots: List[str] = [
        DEFAULT_PROD_RT,
        DEFAULT_PROD_CD_ROOT,
        DEFAULT_PROD_JCV_OPS_ROOT,
    ]
    for h in _effective_home_dirs(home_dir, account_home_dir):
        roots.extend(
            [
                os.path.join(h, "Library", "LaunchAgents"),
                os.path.join(h, "Library", "Logs", "pd-cd-migration-backups"),
                os.path.join(h, ".config", "jcv"),
            ]
        )
    return tuple(roots)


def assert_rehearsal_path_not_prod(
    label: str,
    candidate: str,
    home_dir: str,
    *,
    account_home_dir: Optional[str] = None,
) -> None:
    """Reject a rehearsal path if it lies inside or encloses any formal machine root."""
    for prod_root in prod_forbidden_roots(home_dir, account_home_dir=account_home_dir):
        if is_path_inside(candidate, prod_root) or is_path_inside(prod_root, candidate):
            raise MigrateError(
                f"中止：排練模式 {label} 不得指向正式路徑（{prod_root}）：{candidate}"
            )


def parse_and_normalize_rehearsal_ports(api_port_raw: str, web_port_raw: str) -> Tuple[str, str]:
    """Parse rehearsal API/WEB ports as ASCII integers, block prod ports 3000/3002 and collisions."""
    normalized: List[int] = []
    for port_name, raw_val in (("PD_MIG_API_PORT", api_port_raw), ("PD_MIG_WEB_PORT", web_port_raw)):
        raw_s = str(raw_val or "").strip()
        if not (raw_s.isascii() and raw_s.isdigit()):
            raise MigrateError(f"中止：排練模式埠號無效：{port_name}={raw_val!r}")
        port_num = int(raw_s, 10)
        if not (1 <= port_num <= 65535) or port_num in PROD_FORBIDDEN_PORTS:
            raise MigrateError(
                f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{port_name}={raw_val!r}"
            )
        normalized.append(port_num)
    if normalized[0] == normalized[1]:
        raise MigrateError(f"中止：排練模式 API 與 WEB 埠不得相同：{normalized[0]}")
    return str(normalized[0]), str(normalized[1])


def validate_rehearsal_isolation(
    cfg: Dict[str, Any],
    env: Dict[str, str],
    *,
    account_home_dir: Optional[str] = None,
) -> None:
    home_dir = str(cfg.get("home_dir") or env.get("HOME") or os.path.expanduser("~"))
    acct_home = cfg.get("account_home_dir") if account_home_dir is None else account_home_dir
    # Two read-only exceptions only: PD_MIG_TOOLCHAIN_BIN and PD_MIG_CD_PULLER_DIR.
    # Every writable/state rehearsal path must avoid ALL formal machine roots.
    checked_paths = (
        ("PD_MIG_RT", cfg["rt"]),
        ("PD_MIG_CD_ROOT", cfg["cd_root"]),
        ("PD_MIG_LAUNCH_AGENTS_DIR", cfg["launch_agents_dir"]),
        ("PD_MIG_BACKUP_BASE", cfg["backup_base"]),
        ("PD_MIG_OVERLAY_FILE", cfg["overlay_file"]),
        ("PD_MIG_LAUNCHCTL_BIN", cfg["launchctl_bin"]),
    )
    for var_name, val in checked_paths:
        assert_rehearsal_path_not_prod(var_name, val, home_dir, account_home_dir=acct_home)

    mirror_val = str(cfg.get("mirror_url") or "").strip()
    if mirror_val and not re.match(r"^(?:https?|ssh)://", mirror_val, re.IGNORECASE) and not mirror_val.startswith("git@"):
        raw_mirror_path = mirror_val[len("file://") :] if mirror_val.startswith("file://") else mirror_val
        assert_rehearsal_path_not_prod("PD_MIG_MIRROR_URL", raw_mirror_path, home_dir, account_home_dir=acct_home)

    for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
        opt_val = env.get(opt_name, "").strip()
        if opt_val:
            if not is_path_inside(opt_val, cfg["rt"]):
                raise MigrateError(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")
            assert_rehearsal_path_not_prod(opt_name, opt_val, home_dir, account_home_dir=acct_home)

    prod_labels = {DEFAULT_PROD_API_LABEL, DEFAULT_PROD_WEB_LABEL}
    api_label = cfg["api_label"]
    web_label = cfg["web_label"]
    if api_label in prod_labels or web_label in prod_labels or api_label == web_label:
        raise MigrateError(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_label!r}, {web_label!r}")

    norm_api_port, norm_web_port = parse_and_normalize_rehearsal_ports(cfg["api_port"], cfg["web_port"])
    cfg["api_port"] = norm_api_port
    cfg["web_port"] = norm_web_port

    lctl = cfg["launchctl_bin"]
    which_lctl = shutil.which(lctl, path=env.get("PATH"))
    resolved_lctl = realpath_str(which_lctl or lctl)
    if resolved_lctl == realpath_str(DEFAULT_PROD_LAUNCHCTL) or lctl == "launchctl":
        real_opt_in = env.get("PD_MIG_REHEARSAL_REAL_LAUNCHCTL", "").strip() == "1"
        labels_rehearsal = api_label.endswith(".rehearsal") and web_label.endswith(".rehearsal")
        la_outside_home = all(
            not is_path_inside(cfg["launch_agents_dir"], os.path.join(h, "Library", "LaunchAgents"))
            for h in _effective_home_dirs(home_dir, acct_home)
        )
        if not (real_opt_in and labels_rehearsal and la_outside_home):
            raise MigrateError(
                "中止：排練模式禁止使用系統 /bin/launchctl（若要以真 launchctl 做隔離排練，必須同時符合：PD_MIG_REHEARSAL_REAL_LAUNCHCTL=1、兩支 label 皆以 .rehearsal 結尾、且 PD_MIG_LAUNCH_AGENTS_DIR 不在 ~/Library/LaunchAgents）"
            )


def validate_runtime_config(
    env: Optional[Dict[str, str]] = None,
    *,
    has_owner_consent: bool = False,
    account_home_dir: Optional[str] = None,
) -> Dict[str, Any]:
    raw_env = dict(os.environ if env is None else env)
    unknown_vars = sorted(
        k for k in raw_env if k.startswith("PD_MIG_") and k not in KNOWN_PD_MIG_VARS and raw_env.get(k, "").strip()
    )
    if unknown_vars:
        raise MigrateError(
            f"中止：發現未知的 PD_MIG_* 環境變數（避免拼錯誤打正式機）：{', '.join(unknown_vars)}"
        )
    core_set = 0
    missing: List[str] = []
    for var in CORE_VARS:
        if raw_env.get(var, "").strip():
            core_set += 1
        else:
            missing.append(var)

    aux_set = sum(1 for var in AUX_VARS if raw_env.get(var, "").strip())
    mode = assert_partial_vars_complete(core_set, aux_set, missing)
    assert_owner_consent(mode, has_owner_consent)

    home_dir = raw_env.get("HOME") or os.path.expanduser("~")
    acct_home = get_account_home_dir() if account_home_dir is None else account_home_dir
    rt = raw_env.get("PD_MIG_RT", "").strip() or DEFAULT_PROD_RT
    cd_root = raw_env.get("PD_MIG_CD_ROOT", "").strip() or DEFAULT_PROD_CD_ROOT
    la_dir = raw_env.get("PD_MIG_LAUNCH_AGENTS_DIR", "").strip() or os.path.join(home_dir, "Library", "LaunchAgents")
    api_label = raw_env.get("PD_MIG_API_LABEL", "").strip() or DEFAULT_PROD_API_LABEL
    web_label = raw_env.get("PD_MIG_WEB_LABEL", "").strip() or DEFAULT_PROD_WEB_LABEL
    api_port = raw_env.get("PD_MIG_API_PORT", "").strip() or DEFAULT_PROD_API_PORT
    web_port = raw_env.get("PD_MIG_WEB_PORT", "").strip() or DEFAULT_PROD_WEB_PORT
    launchctl_bin = raw_env.get("PD_MIG_LAUNCHCTL_BIN", "").strip() or DEFAULT_PROD_LAUNCHCTL
    tailscale_bin = raw_env.get("PD_MIG_TAILSCALE_BIN", DEFAULT_TAILSCALE_BIN).strip()
    if not os.path.isabs(tailscale_bin):
        raise MigrateError("中止：PD_MIG_TAILSCALE_BIN 必須使用絕對路徑")
    launchd_domain = raw_env.get("PD_MIG_LAUNCHD_DOMAIN", "").strip() or f"gui/{os.getuid()}"
    toolchain_bin = raw_env.get("PD_MIG_TOOLCHAIN_BIN", "").strip() or DEFAULT_PROD_TOOLCHAIN_BIN
    cd_puller_dir = raw_env.get("PD_MIG_CD_PULLER_DIR", "").strip() or DEFAULT_PROD_CD_PULLER_DIR
    mirror_url = raw_env.get("PD_MIG_MIRROR_URL", "").strip() or DEFAULT_MIRROR_URL
    # PD-31 第 5 輪：3002 一律只聽本機（正式與排練都是）；CD 回退到沒有帳密能力的舊版時也不會對網路匿名開放
    web_host = raw_env.get("PD_MIG_WEB_HOST", "").strip() or WEB_LOOPBACK_HOSTS[0]
    if web_host not in WEB_LOOPBACK_HOSTS:
        raise MigrateError(f"中止：PD_MIG_WEB_HOST 只接受 {' 或 '.join(WEB_LOOPBACK_HOSTS)}（3002 只聽本機），收到 {web_host!r}")
    override_deploy_env_dir = raw_env.get("PD_MIG_DEPLOY_ENV_DIR", "").strip()
    override_storage_dir = raw_env.get("PD_MIG_STORAGE_LOCAL_DATA_DIR", "").strip()

    if mode == "rehearsal":
        backup_base = raw_env.get("PD_MIG_BACKUP_BASE", "").strip() or os.path.join(rt, "migration-backups")
        overlay_file = raw_env.get("PD_MIG_OVERLAY_FILE", "").strip() or os.path.join(rt, "private-overlay.json")
    else:
        backup_base = raw_env.get("PD_MIG_BACKUP_BASE", "").strip() or os.path.join(
            home_dir, "Library", "Logs", "pd-cd-migration-backups"
        )
        overlay_file = raw_env.get("PD_MIG_OVERLAY_FILE", "").strip() or os.path.join(
            home_dir, ".config", "jcv", "portfolio-dashboard", "private-overlay.json"
        )

    cfg: Dict[str, Any] = {
        "mode": mode,
        "home_dir": home_dir,
        "account_home_dir": acct_home,
        "rt": rt,
        "cd_root": cd_root,
        "launch_agents_dir": la_dir,
        "api_label": api_label,
        "web_label": web_label,
        "api_port": api_port,
        "web_port": web_port,
        "launchctl_bin": launchctl_bin,
        "tailscale_bin": tailscale_bin,
        "tailscale_bin_explicit": "PD_MIG_TAILSCALE_BIN" in raw_env,
        "launchd_domain": launchd_domain,
        "toolchain_bin": toolchain_bin,
        "cd_puller_dir": cd_puller_dir,
        "mirror_url": mirror_url,
        "web_host": web_host,
        "backup_base": backup_base,
        "overlay_file": overlay_file,
        "override_deploy_env_dir": override_deploy_env_dir,
        "override_storage_dir": override_storage_dir,
    }
    if mode == "rehearsal":
        validate_rehearsal_isolation(cfg, raw_env, account_home_dir=acct_home)
    return cfg


def print_banner(cfg: Dict[str, Any]) -> None:
    print(
        f"[pd-migrate] mode={cfg['mode']} RT={cfg['rt']} CD_ROOT={cfg['cd_root']} "
        f"LAUNCH_AGENTS_DIR={cfg['launch_agents_dir']} API_LABEL={cfg['api_label']} "
        f"WEB_LABEL={cfg['web_label']} API_PORT={cfg['api_port']} WEB_PORT={cfg['web_port']} "
        f"LAUNCHCTL_BIN={cfg['launchctl_bin']}"
    )


def validate_sha40(raw: str, flag_name: str = "--sha") -> str:
    val = str(raw or "").strip().lower()
    if not SHA40_RE.fullmatch(val):
        raise MigrateError(f"{flag_name} 必須為 40 字元小寫 hex，收到：{raw!r}")
    return val


@contextmanager
def acquire_cd_lock(lock_path: Path, *, wait_sec: float = 0.0) -> Iterator[None]:
    if lock_path.is_symlink():
        raise MigrateError(f"拒絕符號連結鎖檔：{lock_path}")
    lock_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    os.chmod(str(lock_path), 0o600)
    try:
        deadline = time.monotonic() + max(0.0, float(wait_sec))
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if wait_sec <= 0 or time.monotonic() >= deadline:
                    raise MigrateError(f"cd.lock 正在被 cd-puller 使用中，中止寫入：{lock_path}") from None
                time.sleep(0.2)
        try:
            yield
        finally:
            try:
                fcntl.flock(fd, fcntl.LOCK_UN)
            except OSError:
                pass
    finally:
        os.close(fd)


def atomic_write_bytes(path: Path, data: bytes, mode: int = 0o644) -> None:
    if path.is_symlink():
        raise MigrateError(f"拒絕寫入符號連結：{path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), mode)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(str(tmp), mode)
        os.replace(str(tmp), str(path))
    finally:
        if tmp.exists() or tmp.is_symlink():
            tmp.unlink()


def atomic_write_json(path: Path, data: object, mode: int = 0o600) -> None:
    raw = (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    atomic_write_bytes(path, raw, mode=mode)


def _assert_safe_receipt_obj(obj: Any) -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if str(k).lower() in FORBIDDEN_RECEIPT_KEYS:
                raise MigrateError(f"收據禁止包含敏感欄位：{k}")
            _assert_safe_receipt_obj(v)
    elif isinstance(obj, list):
        for item in obj:
            _assert_safe_receipt_obj(item)


def write_receipt(backup_dir: Path, step: str, payload: Dict[str, Any]) -> Path:
    _assert_safe_receipt_obj(payload)
    backup_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(str(backup_dir), 0o700)
    doc: Dict[str, Any] = {
        "schema": RECEIPT_SCHEMA,
        "step": step,
        "at_utc": utc_now_iso(),
    }
    doc.update(payload)
    receipt_path = backup_dir / f"receipt-{step}.json"
    atomic_write_json(receipt_path, doc, mode=0o600)
    return receipt_path


def load_receipt(backup_dir: Path, step: str, expected_mode: str) -> Dict[str, Any]:
    path = backup_dir / f"receipt-{step}.json"
    if not path.is_file() or path.is_symlink():
        raise MigrateError(f"缺少前置步驟收據（請先完成 {step}）：{path}")
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise MigrateError(f"無法讀取前置收據 {path}：{exc}") from None
    if not isinstance(doc, dict) or doc.get("ok") is not True or doc.get("step") != step:
        raise MigrateError(f"前置收據狀態未通過（step={step}）：{path}")
    actual_mode = doc.get("mode")
    if actual_mode != expected_mode:
        raise MigrateError(
            f"前置收據模式不符（step={step}，收據 mode={actual_mode!r}，目前模式={expected_mode!r}）：{path}"
        )
    return doc


def invalidate_receipts(
    backup_dir: Path,
    *,
    steps: Optional[Tuple[str, ...]] = None,
    keep_only_backup: bool = False,
) -> List[str]:
    if not backup_dir.is_dir():
        return []
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    suffix = f"invalidated-{stamp}-{secrets.token_hex(3)}"
    renamed: List[str] = []
    targets: List[Path] = []
    if keep_only_backup:
        for entry in sorted(backup_dir.iterdir()):
            if (
                entry.name.startswith("receipt-")
                and entry.name.endswith(".json")
                and entry.name != "receipt-backup.json"
                and entry.is_file()
                and not entry.is_symlink()
            ):
                targets.append(entry)
    elif steps:
        for step in steps:
            p = backup_dir / f"receipt-{step}.json"
            if p.is_file() and not p.is_symlink():
                targets.append(p)
    for src in targets:
        dest = backup_dir / f"{src.name}.{suffix}"
        os.rename(str(src), str(dest))
        renamed.append(dest.name)
    return renamed


def validate_backup_dir(cfg: Dict[str, Any], backup_dir: Path, *, source: str = "--backup-dir") -> Path:
    """Validate that backup_dir stays within its mode's isolation boundary and has no cross-mode receipts."""
    cand_str = str(backup_dir)
    if not cand_str.strip():
        raise MigrateError(f"無效的 {source}：不可為空")
    home_dir = str(cfg.get("home_dir") or os.path.expanduser("~"))
    mode = cfg.get("mode")
    if mode == "rehearsal":
        assert_rehearsal_path_not_prod(
            source,
            cand_str,
            home_dir,
            account_home_dir=cfg.get("account_home_dir"),
        )
        in_rt = is_path_inside(cand_str, cfg["rt"])
        in_backup_base = is_path_inside(cand_str, cfg["backup_base"])
        if not (in_rt or in_backup_base):
            raise MigrateError(
                f"中止：排練模式 {source} 必須位於 PD_MIG_RT ({cfg['rt']}) 或排練備份根目錄 ({cfg['backup_base']}) 內：{cand_str}"
            )
    else:
        backup_base = str(cfg.get("backup_base") or "").strip()
        if backup_base and not is_path_inside(cand_str, backup_base):
            raise MigrateError(
                f"中止：正式模式 {source} 必須位於正式備份根目錄 ({backup_base}) 內，不得指到排練或其他目錄：{cand_str}"
            )
        resolved_parts = [p.lower() for p in Path(realpath_str(cand_str)).parts]
        if any(part == ".tmp" or "rehearsal" in part for part in resolved_parts):
            raise MigrateError(f"中止：正式模式 {source} 不得指到排練目錄：{cand_str}")
        if backup_dir.is_dir() and not backup_dir.is_symlink():
            for entry in sorted(backup_dir.iterdir()):
                if (
                    entry.name.startswith("receipt-")
                    and entry.name.endswith(".json")
                    and entry.is_file()
                    and not entry.is_symlink()
                ):
                    try:
                        doc = json.loads(entry.read_text(encoding="utf-8"))
                    except (OSError, ValueError):
                        continue
                    if isinstance(doc, dict) and doc.get("mode") is not None and doc.get("mode") != "prod":
                        raise MigrateError(
                            f"中止：正式模式 {source} 目錄內含非正式模式收據（{entry.name} mode={doc.get('mode')!r}）：{cand_str}"
                        )
    return backup_dir


def resolve_backup_dir(cfg: Dict[str, Any], explicit_backup_dir: Optional[str], *, required: bool = True) -> Optional[Path]:
    if explicit_backup_dir:
        return validate_backup_dir(cfg, Path(explicit_backup_dir), source="--backup-dir")
    latest_marker = Path(cfg["backup_base"]) / ".latest"
    if latest_marker.is_file() and not latest_marker.is_symlink():
        val = latest_marker.read_text(encoding="utf-8").strip()
        if val:
            return validate_backup_dir(cfg, Path(val), source=".latest")
    if required:
        raise MigrateError(f"找不到備份目錄（請先執行 backup 或傳入 --backup-dir）：{latest_marker}")
    return None


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _snapshot_tree(root: Path) -> Dict[str, Tuple[str, Any]]:
    entries: Dict[str, Tuple[str, Any]] = {}
    for cur_root, dirs, files in os.walk(str(root), followlinks=False):
        cur_path = Path(cur_root)
        # Include symlinked directories explicitly without descending into them
        kept_dirs: List[str] = []
        for d in sorted(dirs):
            full = cur_path / d
            rel = full.relative_to(root).as_posix()
            if full.is_symlink():
                entries[rel] = ("symlink", os.readlink(str(full)))
            else:
                entries[rel] = ("dir", None)
                kept_dirs.append(d)
        dirs[:] = kept_dirs
        for fname in sorted(files):
            full = cur_path / fname
            rel = full.relative_to(root).as_posix()
            if full.is_symlink():
                entries[rel] = ("symlink", os.readlink(str(full)))
            else:
                entries[rel] = ("file", (full.stat().st_size, _file_sha256(full)))
    return entries


def verify_trees_equal(src: Path, dst: Path) -> None:
    src_map = _snapshot_tree(src)
    dst_map = _snapshot_tree(dst)
    if src_map != dst_map:
        src_keys = set(src_map.keys())
        dst_keys = set(dst_map.keys())
        only_src = sorted(src_keys - dst_keys)[:5]
        only_dst = sorted(dst_keys - src_keys)[:5]
        diff_keys = [k for k in sorted(src_keys & dst_keys) if src_map[k] != dst_map[k]][:5]
        raise MigrateError(
            f"目錄核對不一致：only_src={only_src}, only_dst={only_dst}, changed={diff_keys}"
        )


def safe_copy_dir_atomic(src: Path, dest: Path, tmp_prefix: str) -> None:
    if not src.is_dir() or src.is_symlink():
        raise MigrateError(f"來源必須為真實目錄：{src}")
    if dest.exists() or dest.is_symlink():
        raise MigrateError(f"封存／還原目的地已存在，中止（不覆寫）：{dest}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix=tmp_prefix, dir=str(dest.parent)))
    try:
        os.chmod(str(tmp_dir), 0o755)
        shutil.copytree(str(src), str(tmp_dir), symlinks=True, dirs_exist_ok=True)
        verify_trees_equal(src, tmp_dir)
        if dest.exists() or dest.is_symlink():
            raise MigrateError(f"目的地已於複製期間出現，中止（不覆寫）：{dest}")
        os.rename(str(tmp_dir), str(dest))
    except BaseException:
        if tmp_dir.exists() or tmp_dir.is_symlink():
            shutil.rmtree(str(tmp_dir), ignore_errors=True)
        raise


def check_overlay_file_permissions(overlay_path: Path) -> str:
    try:
        st = os.lstat(str(overlay_path))
    except FileNotFoundError:
        raise MigrateError(f"找不到私有覆蓋檔：{overlay_path}") from None
    except OSError as exc:
        raise MigrateError(f"無法讀取私有覆蓋檔狀態 {overlay_path}：{exc}") from None
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise MigrateError(f"私有覆蓋檔必須為一般檔案（不可為符號連結）：{overlay_path}")
    mode = stat.S_IMODE(st.st_mode)
    if mode != 0o600:
        raise MigrateError(f"私有覆蓋檔權限必須為 0600，目前為 {oct(mode)}：{overlay_path}")
    if st.st_uid != os.geteuid():
        raise MigrateError(f"私有覆蓋檔擁有者必須為目前執行帳號（uid={os.geteuid()}）：{overlay_path}")
    return f"0{mode:03o}"


def lint_plist(
    plist_path: Path,
    expected_label: Optional[str] = None,
    *,
    rehearsal_rt: Optional[str] = None,
) -> Dict[str, Any]:
    if not plist_path.is_file() or plist_path.is_symlink():
        raise MigrateError(f"plist 不存在或為符號連結：{plist_path}")
    try:
        doc = plistlib.loads(plist_path.read_bytes())
    except Exception as exc:
        raise MigrateError(f"plistlib 解析失敗 {plist_path}：{exc}") from None
    if not isinstance(doc, dict) or not doc.get("Label"):
        raise MigrateError(f"plist 缺少 Label：{plist_path}")
    actual_label = str(doc.get("Label") or "")
    if expected_label is not None and actual_label != expected_label:
        raise MigrateError(
            f"plist Label 不符（中止，避免誤動其他服務）：{plist_path} 內為 {actual_label!r}，預期 {expected_label!r}"
        )
    if rehearsal_rt is not None:
        for log_key in ("StandardOutPath", "StandardErrorPath"):
            raw_log = doc.get(log_key)
            if isinstance(raw_log, str) and raw_log.strip():
                if not is_path_inside(raw_log.strip(), rehearsal_rt):
                    raise MigrateError(
                        f"排練模式中止：{plist_path} 的 {log_key}={raw_log!r} 不在隔離根目錄 {rehearsal_rt!r} 內"
                    )
    plutil_bin = shutil.which("plutil")
    if plutil_bin:
        proc = subprocess.run([plutil_bin, "-lint", str(plist_path)], capture_output=True, text=True)
        if proc.returncode != 0:
            raise MigrateError(f"plutil -lint 失敗 {plist_path}：{proc.stderr.strip() or proc.stdout.strip()}")
    return doc


def is_port_listening(port: int) -> bool:
    lsof_bin = shutil.which("lsof")
    if lsof_bin:
        proc = subprocess.run(
            [lsof_bin, "-nP", f"-iTCP:{port}", "-sTCP:LISTEN"],
            capture_output=True,
            text=True,
        )
        return proc.returncode == 0
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.3):
            return True
    except OSError:
        return False


def http_get_json(url: str, timeout: float = 5.0) -> Tuple[int, Any]:
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw)
    except urllib.error.HTTPError as exc:
        raise MigrateError(f"HTTP {exc.code} 失敗：{url}") from None
    except urllib.error.URLError as exc:
        raise MigrateError(f"HTTP 連線失敗 {url}：{exc.reason}") from None


def http_get_status(url: str, timeout: float = 5.0) -> int:
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status
    except urllib.error.HTTPError as exc:
        raise MigrateError(f"HTTP {exc.code} 失敗：{url}") from None
    except urllib.error.URLError as exc:
        raise MigrateError(f"HTTP 連線失敗 {url}：{exc.reason}") from None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """探測只認原始回應：3xx 不跟隨，直接以 3xx 狀態回給呼叫端（別處的 401／200 不能算成 3002 通過）。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        return None


def _direct_opener() -> urllib.request.OpenerDirector:
    """不經環境 HTTP proxy、不跟隨重新導向的 opener（探測專用）。"""
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


def http_request_direct(
    url: str,
    *,
    method: str = "GET",
    headers: Optional[Dict[str, str]] = None,
    data: Optional[bytes] = None,
    timeout: float = 5.0,
) -> Tuple[int, bytes]:
    """回 (HTTP 狀態碼, 本文)，含 3xx／4xx／5xx；不經環境 proxy、不跟隨重新導向。連線失敗丟 MigrateError。"""
    req = urllib.request.Request(url, data=data, method=method, headers=dict(headers or {}))
    try:
        with _direct_opener().open(req, timeout=timeout) as resp:
            return resp.status, resp.read(65536)
    except urllib.error.HTTPError as exc:
        try:
            body = exc.read(65536) if exc.fp is not None else b""
        except Exception:
            body = b""
        return exc.code, body
    except (urllib.error.URLError, OSError) as exc:
        raise MigrateError(f"HTTP 連線失敗 {url}：{getattr(exc, 'reason', exc)}") from None


def http_post_status_direct(url: str, timeout: float = 5.0) -> int:
    """空本文 POST，回 HTTP 狀態碼（含 3xx／4xx／5xx）；不經環境 HTTP proxy、不跟隨重新導向。"""
    return http_request_direct(url, method="POST", data=b"", timeout=timeout)[0]


def run_cmd(argv: List[str], *, cwd: Optional[Path] = None, env: Optional[Dict[str, str]] = None, check: bool = True) -> subprocess.CompletedProcess:
    proc = subprocess.run(
        argv,
        cwd=str(cwd) if cwd is not None else None,
        env=env,
        capture_output=True,
        text=True,
    )
    if check and proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "").strip()[-600:]
        raise MigrateError(f"指令失敗 (rc={proc.returncode})：{' '.join(argv)}\n{tail}")
    return proc


def load_cd_puller(cd_puller_dir: Path) -> Any:
    cd_puller_py = cd_puller_dir / "cd_puller.py"
    if not cd_puller_py.is_file():
        raise MigrateError(f"找不到 cd_puller.py：{cd_puller_py}")
    dir_str = str(cd_puller_dir)
    if dir_str not in sys.path:
        sys.path.insert(0, dir_str)
    import cd_puller  # type: ignore
    return cd_puller


def parse_launchctl_print(stdout: str) -> Dict[str, Optional[str]]:
    state_m = re.search(r"\bstate\s*=\s*([^\s;]+)", stdout)
    pid_m = re.search(r"\bpid\s*=\s*(\d+)", stdout)
    return {
        "state": state_m.group(1) if state_m else None,
        "pid": pid_m.group(1) if pid_m else None,
    }


def filter_launchctl_print(stdout: str) -> str:
    kept = [
        line
        for line in stdout.splitlines()
        if re.search(r"state =|pid =|last exit code =|program =", line)
    ]
    return "\n".join(kept) + ("\n" if kept else "")


def _load_registry_json(reg_path: Path, *, for_restore: bool = False) -> Dict[str, Any]:
    if reg_path.is_symlink():
        raise MigrateError(f"拒絕讀取符號連結 registry.json：{reg_path}")
    if not reg_path.exists():
        if for_restore:
            raise _CorruptRegistryError(
                f"找不到 registry.json（{reg_path}）。請先補回或修復 registry.json（確認 {REPO_KEY} 的 enabled 為 false），或在確認 cd-puller 已停用後改加 --skip-registry-update 重新執行 restore"
            )
        raise MigrateError(f"找不到 registry.json：{reg_path}")
    if not reg_path.is_file():
        raise MigrateError(f"registry.json 非一般檔案：{reg_path}")
    try:
        doc = json.loads(reg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        if for_restore:
            raise _CorruptRegistryError(
                f"registry.json 損壞或無法解析（{reg_path}）：{exc}。請先修復 registry.json（確認 {REPO_KEY} 的 enabled 為 false），或在確認 cd-puller 已停用後改加 --skip-registry-update 重新執行 restore"
            ) from None
        raise _CorruptRegistryError(f"registry.json 損壞或無法解析（{reg_path}）：{exc}") from None
    if not isinstance(doc, dict) or not isinstance(doc.get("repos"), list):
        if for_restore:
            raise _CorruptRegistryError(
                f"registry.json 格式損壞（{reg_path} 缺少 repos 清單）。請先修復 registry.json（確認 {REPO_KEY} 的 enabled 為 false），或在確認 cd-puller 已停用後改加 --skip-registry-update 重新執行 restore"
            )
        raise _CorruptRegistryError(f"registry.json 格式損壞（{reg_path} 缺少 repos 清單）")
    return doc


def check_registry_pd_disabled(cd_root: Path) -> None:
    reg_path = cd_root / "registry.json"
    reg = _load_registry_json(reg_path, for_restore=False)
    entries = [
        entry
        for entry in reg.get("repos", [])
        if isinstance(entry, dict) and entry.get("repo") == REPO_KEY
    ]
    if not entries:
        raise MigrateError(f"registry.json 找不到 {REPO_KEY}：{reg_path}")
    if any(bool(entry.get("enabled")) for entry in entries):
        raise MigrateError(f"演練期間 registry.json 中 {REPO_KEY} 的 enabled 必須為 false")


def require_current_points_to(rt: Path, sha: str) -> Tuple[Path, Path]:
    cur_link = rt / "current"
    rel_dir = rt / "releases" / sha
    if not cur_link.is_symlink():
        raise MigrateError(f"current 不是 symlink：{cur_link}")
    if not rel_dir.is_dir() or rel_dir.is_symlink():
        raise MigrateError(f"目標 release 目錄不存在：{rel_dir}")
    if realpath_str(str(cur_link)) != realpath_str(str(rel_dir)):
        raise MigrateError(
            f"current 尚未指向目標 release {sha}：actual={realpath_str(str(cur_link))}, expected={realpath_str(str(rel_dir))}"
        )
    return cur_link, rel_dir


def resolve_verify_script(explicit: Optional[str]) -> Path:
    if explicit:
        p = Path(explicit)
    else:
        p = Path(__file__).resolve().parents[2] / "scripts" / "build-pd-release.mjs"
    if not p.is_file():
        raise MigrateError(f"找不到 build-pd-release.mjs：{p}")
    return p


def _tool_env(cfg: Dict[str, Any]) -> Dict[str, str]:
    env = os.environ.copy()
    env["PATH"] = f"{cfg['toolchain_bin']}{os.pathsep}{env.get('PATH', '/usr/bin:/bin')}"
    env["npm_config_cache"] = str(Path(cfg["cd_root"]) / "npm-cache")
    return env


def _export_archive(mirror_dir: Path, sha: str, dest_dir: Path) -> None:
    run_cmd(["git", "-C", str(mirror_dir), "cat-file", "-e", f"{sha}^{{commit}}"])
    git_proc = subprocess.Popen(
        ["git", "-C", str(mirror_dir), "archive", sha],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    tar_proc = subprocess.Popen(
        ["tar", "-x", "-C", str(dest_dir)],
        stdin=git_proc.stdout,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if git_proc.stdout is not None:
        git_proc.stdout.close()
    _, tar_err = tar_proc.communicate()
    git_err = git_proc.stderr.read() if git_proc.stderr else b""
    git_rc = git_proc.wait()
    if git_rc != 0 or tar_proc.returncode != 0:
        raise MigrateError(
            f"git archive 匯出失敗 (git={git_rc}, tar={tar_proc.returncode}): "
            f"{git_err.decode('utf-8', 'replace')} {tar_err.decode('utf-8', 'replace')}".strip()
        )


def _plist_points_to_current(doc: Dict[str, Any], rt: Path) -> bool:
    cur_norm = os.path.normpath(str(rt / "current"))
    wd = str(doc.get("WorkingDirectory") or "").strip()
    if wd and os.path.normpath(wd) == cur_norm:
        return True
    env_vars = doc.get("EnvironmentVariables")
    if isinstance(env_vars, dict):
        expected_dir = str(env_vars.get("EXPECTED_REPO_DIR") or "").strip()
        if expected_dir and os.path.normpath(expected_dir) == cur_norm:
            return True
    for arg in doc.get("ProgramArguments") or []:
        arg_str = str(arg or "").strip()
        if arg_str:
            norm_arg = os.path.normpath(arg_str)
            if norm_arg == cur_norm or norm_arg.startswith(cur_norm + os.sep):
                return True
    return False


def _plist_migrated_to_current(doc: Dict[str, Any], rt: Path, *, is_api: bool) -> bool:
    cur_norm = os.path.normpath(str(rt / "current"))
    wd = str(doc.get("WorkingDirectory") or "").strip()
    if not wd or os.path.normpath(wd) != cur_norm:
        return False
    args = [str(a or "").strip() for a in (doc.get("ProgramArguments") or [])]
    if not any(os.path.normpath(a).startswith(cur_norm + os.sep) for a in args if a):
        return False
    if is_api:
        env_vars = doc.get("EnvironmentVariables")
        if not isinstance(env_vars, dict):
            return False
        exp_dir = str(env_vars.get("EXPECTED_REPO_DIR") or "").strip()
        return bool(exp_dir) and os.path.normpath(exp_dir) == cur_norm
    root_idx = args.index("--root") if "--root" in args else -1
    if root_idx < 0 or root_idx + 1 >= len(args):
        return False
    return os.path.normpath(args[root_idx + 1]) == os.path.normpath(os.path.join(cur_norm, "dist"))


def _validate_api_plist_points_to_release(
    api_doc: Dict[str, Any],
    old_rel: Path,
    *,
    label: str = "API plist",
) -> None:
    expected_rel = realpath_str(str(old_rel))
    matched = False
    wd = str(api_doc.get("WorkingDirectory") or "").strip()
    if wd:
        if realpath_str(wd) != expected_rel:
            raise MigrateError(
                f"中止：{label} 的 WorkingDirectory ({wd}) 與目標 release ({old_rel}) 不一致"
            )
        matched = True
    env_vars = api_doc.get("EnvironmentVariables")
    if isinstance(env_vars, dict):
        exp_dir = str(env_vars.get("EXPECTED_REPO_DIR") or "").strip()
        if exp_dir:
            if realpath_str(exp_dir) != expected_rel:
                raise MigrateError(
                    f"中止：{label} 的 EXPECTED_REPO_DIR ({exp_dir}) 與目標 release ({old_rel}) 不一致"
                )
            matched = True
    args = [str(a or "").strip() for a in (api_doc.get("ProgramArguments") or [])]
    for arg in args:
        if arg.endswith("vercel-api-server.mjs"):
            if not is_path_inside(arg, expected_rel):
                raise MigrateError(
                    f"中止：{label} 啟動腳本 ({arg}) 不在目標 release ({old_rel}) 內"
                )
            matched = True
    if not matched:
        raise MigrateError(f"中止：無法確認 {label} 是否指向舊 release ({old_rel})")


def validate_restore_old_sha(
    old_sha: str,
    backup_receipt: Dict[str, Any],
    api_before_doc: Dict[str, Any],
    web_before_doc: Dict[str, Any],
    rt: Path,
) -> Path:
    """Verify --old-sha matches receipt-backup.json old_sha and both .plist.before files."""
    receipt_old_sha = str(backup_receipt.get("old_sha") or "").strip()
    if not receipt_old_sha:
        raise MigrateError("中止：receipt-backup.json 缺少 old_sha，拒絕繼續退回")
    if old_sha != receipt_old_sha:
        raise MigrateError(
            f"中止：--old-sha ({old_sha}) 與 receipt-backup.json 的 old_sha ({receipt_old_sha}) 不符，拒絕寫入或重啟"
        )
    if _plist_points_to_current(api_before_doc, rt) or _plist_points_to_current(web_before_doc, rt):
        raise MigrateError("中止：備份的 .plist.before 指向 current 而非固定舊 release")
    expected_rel = rt / "releases" / old_sha
    _validate_api_plist_points_to_release(api_before_doc, expected_rel, label="API .plist.before")
    _validate_web_plist_points_to_release(web_before_doc, expected_rel)
    return expected_rel


def _parse_sha256sums_file(sums_path: Path) -> Dict[str, str]:
    if not sums_path.is_file() or sums_path.is_symlink():
        raise MigrateError(f"缺少 SHA256SUMS 或為符號連結：{sums_path}")
    result: Dict[str, str] = {}
    for line in sums_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        if "  " not in line:
            raise MigrateError(f"SHA256SUMS 格式錯誤（{sums_path}）：{line[:120]}")
        digest, rel = line.split("  ", 1)
        if rel in result:
            raise MigrateError(f"SHA256SUMS 含重複項目（{sums_path}）：{rel}")
        result[rel] = digest
    return result


def _verify_rearchive_compatible(
    rel_dir: Path,
    archive_dest: Path,
    sha: str,
    cd_puller: Any,
) -> bool:
    """Return True if trees are byte-identical, False if only rebuild metadata (builtAt/runId + manifest lines) differs, else raise MigrateError."""
    src_map = _snapshot_tree(rel_dir)
    dst_map = _snapshot_tree(archive_dest)
    if src_map == dst_map:
        return True

    src_keys = set(src_map.keys())
    dst_keys = set(dst_map.keys())
    only_src = sorted(src_keys - dst_keys)
    only_dst = sorted(dst_keys - src_keys)
    diff_keys = [k for k in sorted(src_keys & dst_keys) if src_map[k] != dst_map[k]]
    unexpected_diff = [k for k in diff_keys if k not in REBUILD_METADATA_FILES]
    if only_src or only_dst or unexpected_diff:
        raise MigrateError(
            f"目錄核對不一致（僅允許重建時間欄位差異）：only_src={only_src[:5]}, only_dst={only_dst[:5]}, changed={(unexpected_diff or diff_keys)[:5]}"
        )

    for rel_meta in REBUILD_METADATA_FILES:
        if src_map.get(rel_meta, (None,))[0] != "file" or dst_map.get(rel_meta, (None,))[0] != "file":
            raise MigrateError(f"archive 核對失敗：兩側皆必須含一般檔案 {rel_meta}")

    for label, target_dir in (("releases", rel_dir), ("archive", archive_dest)):
        ok, detail = cd_puller.verify_sha256sums(target_dir)
        if not ok:
            raise MigrateError(f"{label} 的 SHA256SUMS 驗證失敗（{target_dir}）：{detail}")

    for rel_m in MANIFEST_REL_PATHS:
        rel_path = rel_dir / rel_m
        arch_path = archive_dest / rel_m
        try:
            rel_doc = json.loads(rel_path.read_text(encoding="utf-8"))
            arch_doc = json.loads(arch_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise MigrateError(f"無法解析 {rel_m}：{exc}") from None
        if not isinstance(rel_doc, dict) or not isinstance(arch_doc, dict):
            raise MigrateError(f"{rel_m} 格式錯誤（必須為 JSON 物件）")
        if rel_doc.get("targetSha") != sha or arch_doc.get("targetSha") != sha:
            raise MigrateError(
                f"{rel_m} 的 targetSha 與 --sha ({sha}) 不符：releases={rel_doc.get('targetSha')!r}, archive={arch_doc.get('targetSha')!r}"
            )
        rel_stripped = {k: v for k, v in rel_doc.items() if k not in MANIFEST_VOLATILE_KEYS}
        arch_stripped = {k: v for k, v in arch_doc.items() if k not in MANIFEST_VOLATILE_KEYS}
        if rel_stripped != arch_stripped:
            raise MigrateError(
                f"{rel_m} 除 builtAt／runId 外內容不一致，拒絕沿用既有 archive"
            )

    rel_sums = _parse_sha256sums_file(rel_dir / "SHA256SUMS")
    arch_sums = _parse_sha256sums_file(archive_dest / "SHA256SUMS")
    if set(rel_sums.keys()) != set(arch_sums.keys()):
        raise MigrateError("兩側 SHA256SUMS 檔案清單不一致，拒絕沿用既有 archive")
    changed_sum_entries = {p for p in rel_sums if rel_sums[p] != arch_sums[p]}
    if not changed_sum_entries.issubset(set(MANIFEST_REL_PATHS)):
        raise MigrateError(
            f"SHA256SUMS 差異超出 manifest 範圍：{sorted(changed_sum_entries)[:5]}"
        )
    return False


def _quarantine_failed_build(rt: Path, rel_dir: Path, sha: str) -> Optional[Path]:
    if not rel_dir.exists() and not rel_dir.is_symlink():
        return None
    (rt / "archive").mkdir(parents=True, exist_ok=True)
    stamp = utc_now().strftime("%Y%m%d-%H%M%S")
    dest = rt / "archive" / f"{sha}.failed-{stamp}-{secrets.token_hex(3)}"
    os.rename(str(rel_dir), str(dest))
    return dest


def _verify_healthcheck_mismatch_rejection(
    stderr_text: str,
    stdout_text: str,
    expected_sha: str,
    expected_release: Path,
) -> str:
    """Ensure drill-reject failed specifically due to SHA/release mismatch, not missing files or server down."""
    lines = [ln.strip() for ln in (stderr_text or "").splitlines() if ln.strip()]
    if not lines:
        lines = [ln.strip() for ln in (stdout_text or "").splitlines() if ln.strip()]
    if not lines:
        raise MigrateError("drill-reject 失敗：healthcheck 未輸出任何錯誤 JSON，無法確認是否為 SHA／release 不符拒收")
    try:
        parsed = json.loads(lines[-1])
    except ValueError as exc:
        raise MigrateError(
            f"drill-reject 失敗：healthcheck 錯誤輸出非預期 JSON（可能為缺少腳本或執行異常）：{exc}；raw={lines[-1][:200]}"
        ) from None
    if not isinstance(parsed, dict) or parsed.get("ok") is not False or not isinstance(parsed.get("error"), str) or not parsed["error"].strip():
        raise MigrateError(f"drill-reject 失敗：healthcheck 錯誤格式異常：{parsed!r}")

    err_msg = parsed["error"]
    if "healthcheck 逾時失敗" not in err_msg:
        raise MigrateError(
            f"drill-reject 失敗：並非預期的 healthcheck 不符逾時拒收（可能為參數錯誤、缺檔或無效 SHA）：{err_msg}"
        )
    disallowed_causes = (
        "連線失敗",
        "回傳非 JSON",
        "API /healthz status=",
        "Web / status=",
        "未知參數",
        "缺少參數值",
        "不存在",
        "缺少 dist/",
    )
    for bad in disallowed_causes:
        if bad in err_msg:
            raise MigrateError(
                f"drill-reject 失敗：錯誤含非預期原因 ({bad})，不得視為正確拒收：{err_msg}"
            )
    has_sha_mismatch = expected_sha in err_msg and any(
        k in err_msg for k in ("X-Build-SHA", "gitCommit", "targetSha")
    )
    has_release_mismatch = any(k in err_msg for k in ("current realpath", "releasePath"))
    if not (has_sha_mismatch and has_release_mismatch):
        raise MigrateError(
            f"drill-reject 失敗：錯誤訊息未同時證明 SHA 與 release 不符（expected_sha={expected_sha}, expected_release={expected_release}）：{err_msg}"
        )
    return err_msg


def _validate_web_plist_points_to_release(web_doc: Dict[str, Any], old_rel: Path) -> None:
    expected_rel = realpath_str(str(old_rel))
    expected_dist = realpath_str(str(old_rel / "dist"))
    matched = False
    wd = str(web_doc.get("WorkingDirectory") or "").strip()
    if wd:
        if realpath_str(wd) != expected_rel:
            raise MigrateError(
                f"中止：Web plist 的 WorkingDirectory ({wd}) 與 /healthz releasePath ({old_rel}) 不一致"
            )
        matched = True
    args = [str(a or "").strip() for a in (web_doc.get("ProgramArguments") or [])]
    for idx, arg in enumerate(args):
        if arg == "--root" and idx + 1 < len(args):
            root_val = args[idx + 1]
            if realpath_str(root_val) != expected_dist:
                raise MigrateError(
                    f"中止：Web plist 的 --root ({root_val}) 與 /healthz releasePath/dist ({expected_dist}) 不一致"
                )
            matched = True
        elif arg.endswith("local-preview-server.mjs"):
            if not is_path_inside(arg, expected_rel):
                raise MigrateError(
                    f"中止：Web plist 啟動腳本 ({arg}) 不在 /healthz releasePath ({old_rel}) 內"
                )
            matched = True
    if not matched:
        raise MigrateError(f"中止：無法確認 Web plist 是否指向舊 release ({old_rel})")


def _load_cd_contract(cfg: Dict[str, Any], rel_dir: Path, sha: str) -> Dict[str, Any]:
    candidates = [
        rel_dir / "deploy" / "cd.json",
        Path(__file__).resolve().parent.parent / "cd.json",
    ]
    for cand in candidates:
        if cand.is_file() and not cand.is_symlink():
            try:
                doc = json.loads(cand.read_text(encoding="utf-8"))
                if isinstance(doc, dict):
                    return doc
            except (OSError, ValueError) as exc:
                raise MigrateError(f"讀取 {cand} 失敗：{exc}") from None
    mirror_dir = Path(cfg["cd_root"]) / "mirrors" / "qw2811569__portfolio-dashboard.git"
    if mirror_dir.is_dir():
        proc = subprocess.run(
            ["git", "-C", str(mirror_dir), "show", f"{sha}:deploy/cd.json"],
            capture_output=True,
            text=True,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            try:
                doc = json.loads(proc.stdout)
                if isinstance(doc, dict):
                    return doc
            except ValueError as exc:
                raise MigrateError(f"解析 mirror 內 {sha}:deploy/cd.json 失敗：{exc}") from None
    raise MigrateError(f"找不到可用的 deploy/cd.json 進行禁止窗檢查（release={rel_dir}）")


def check_blackout_window(
    cfg: Dict[str, Any],
    rel_dir: Path,
    sha: str,
    *,
    now_utc: Optional[datetime] = None,
) -> Dict[str, Any]:
    cd_puller = load_cd_puller(Path(cfg["cd_puller_dir"]))
    contract = _load_cd_contract(cfg, rel_dir, sha)
    comp = next(
        (c for c in contract.get("components", []) if isinstance(c, dict) and c.get("id") == COMPONENT_ID),
        None,
    )
    raw_global = getattr(cd_puller, "DEFAULT_GLOBAL_BLACKOUT_WINDOWS", None)
    if not isinstance(raw_global, (list, tuple)) or len(raw_global) == 0:
        raise MigrateError("中止：cd_puller 缺少或為空的 DEFAULT_GLOBAL_BLACKOUT_WINDOWS，拒絕略過全域禁止窗檢查")
    windows: List[Dict[str, Any]] = list(raw_global)
    windows.extend(contract.get("blackout_windows", []))
    if comp is not None:
        windows.extend(comp.get("blackout_windows", []))
    budget_sec = int((comp or {}).get("budget_sec", 480))
    bw = cd_puller.evaluate_blackout(now_utc or utc_now(), windows, budget_sec)
    if not bw.get("allowed"):
        raise MigrateError(
            f"中止：目前位於禁止窗內或剩餘時間不足（budget={budget_sec}s）：{bw.get('window_reason')}"
        )
    return bw


# ---------------------------------------------------------------------------
# Subcommand handlers
# ---------------------------------------------------------------------------

def cmd_backup(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    rt = Path(cfg["rt"])
    la_dir = Path(cfg["launch_agents_dir"])
    api_plist = la_dir / f"{cfg['api_label']}.plist"
    web_plist = la_dir / f"{cfg['web_label']}.plist"
    if not api_plist.is_file() or not web_plist.is_file():
        raise MigrateError(f"找不到現行 plist：{api_plist} 或 {web_plist}")

    rehearsal_rt = rehearsal_rt_for(cfg)
    api_doc = lint_plist(api_plist, cfg["api_label"], rehearsal_rt=rehearsal_rt)
    web_doc = lint_plist(web_plist, cfg["web_label"], rehearsal_rt=rehearsal_rt)
    if _plist_points_to_current(api_doc, rt) or _plist_points_to_current(web_doc, rt):
        raise MigrateError(
            "中止：現行 plist 已指向 current（已遷移過），拒絕把遷移後狀態當作舊版備份並覆寫 .latest；如需退回請先執行 restore"
        )

    overlay_mode = check_overlay_file_permissions(Path(cfg["overlay_file"]))

    status, healthz = http_get_json(f"http://127.0.0.1:{cfg['api_port']}/healthz")
    if status != 200 or not isinstance(healthz, dict) or not healthz.get("releasePath"):
        raise MigrateError(f"/healthz 回傳異常：{status} {healthz!r}")
    old_rel = Path(str(healthz["releasePath"]))
    if not old_rel.is_dir() or old_rel.is_symlink():
        raise MigrateError(f"healthz.releasePath 不是真實目錄：{old_rel}")
    expected_releases_dir = Path(realpath_str(str(rt / "releases")))
    actual_old_rel = Path(realpath_str(str(old_rel)))
    if actual_old_rel.parent != expected_releases_dir:
        raise MigrateError(
            f"中止：healthz.releasePath ({old_rel}) 不位於 {rt / 'releases'} 下"
        )
    old_sha = old_rel.name
    hz_commit = str(healthz.get("gitCommit") or "").strip()
    if hz_commit != old_sha:
        raise MigrateError(
            f"中止：healthz.gitCommit ({hz_commit!r}) 與 release 目錄名稱 ({old_sha!r}) 不符"
        )
    _validate_api_plist_points_to_release(api_doc, old_rel)
    _validate_web_plist_points_to_release(web_doc, old_rel)

    backup_base = Path(cfg["backup_base"])
    if args.backup_dir:
        backup_dir = validate_backup_dir(cfg, Path(args.backup_dir), source="--backup-dir")
    else:
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        backup_dir = validate_backup_dir(cfg, backup_base / stamp, source="backup_base")

    archive_dest = rt / "archive" / old_sha
    archive_reused = False
    if archive_dest.is_symlink() or (archive_dest.exists() and not archive_dest.is_dir()):
        raise MigrateError(f"archive 目的地非一般目錄，中止（不覆寫）：{archive_dest}")
    if archive_dest.is_dir():
        verify_trees_equal(old_rel, archive_dest)
        archive_reused = True
    else:
        safe_copy_dir_atomic(old_rel, archive_dest, f".{old_sha}.tmp.")

    backup_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(str(backup_dir), 0o700)

    shutil.copy2(str(api_plist), str(backup_dir / f"{cfg['api_label']}.plist.before"))
    shutil.copy2(str(web_plist), str(backup_dir / f"{cfg['web_label']}.plist.before"))

    api_print = run_cmd([cfg["launchctl_bin"], "print", f"{cfg['launchd_domain']}/{cfg['api_label']}"])
    web_print = run_cmd([cfg["launchctl_bin"], "print", f"{cfg['launchd_domain']}/{cfg['web_label']}"])
    (backup_dir / f"{cfg['api_label']}.print.txt").write_text(filter_launchctl_print(api_print.stdout), encoding="utf-8")
    (backup_dir / f"{cfg['web_label']}.print.txt").write_text(filter_launchctl_print(web_print.stdout), encoding="utf-8")
    (backup_dir / "healthz.before.json").write_text(json.dumps(healthz, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    backup_base.mkdir(parents=True, exist_ok=True)
    (backup_base / ".latest").write_text(str(backup_dir) + "\n", encoding="utf-8")
    write_receipt(
        backup_dir,
        "backup",
        {
            "ok": True,
            "mode": cfg["mode"],
            "backup_dir": str(backup_dir),
            "old_sha": old_sha,
            "old_release_path": str(old_rel),
            "archive_path": str(archive_dest),
            "archive_reused": archive_reused,
            "overlay_mode": overlay_mode,
        },
    )
    print(f"BACKUP_DIR={backup_dir}")
    print(f"OLD_SHA={old_sha}")
    return 0


def cmd_mirror(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    cd_root = Path(cfg["cd_root"])
    mirror_dir = cd_root / "mirrors" / "qw2811569__portfolio-dashboard.git"
    cd_puller = load_cd_puller(Path(cfg["cd_puller_dir"]))

    lock = cd_puller.GlobalCdLock(cd_root / "cd.lock")
    if not lock.acquire():
        raise MigrateError(f"cd.lock 正在被使用中，中止更新 mirror：{cd_root / 'cd.lock'}")
    try:
        cd_puller.ensure_bare_mirror_and_fetch(mirror_dir, cfg["mirror_url"], args.branch, sha, token="")
    except Exception as exc:
        raise MigrateError(f"mirror 失敗（{getattr(exc, 'code', type(exc).__name__)}）：{exc}") from None
    finally:
        lock.release()

    run_cmd(["git", "-C", str(mirror_dir), "cat-file", "-e", f"{sha}^{{commit}}"])
    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=False)
    if backup_dir is not None and backup_dir.is_dir():
        write_receipt(
            backup_dir,
            "mirror",
            {
                "ok": True,
                "mode": cfg["mode"],
                "sha": sha,
                "branch": args.branch,
                "mirror_dir": str(mirror_dir),
            },
        )
    print(json.dumps({"ok": True, "mirror": str(mirror_dir), "branch": args.branch, "sha": sha}, ensure_ascii=False))
    return 0


def cmd_warm_cache(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    cd_root = Path(cfg["cd_root"])
    mirror_dir = cd_root / "mirrors" / "qw2811569__portfolio-dashboard.git"
    if not mirror_dir.is_dir():
        raise MigrateError(f"mirror 目錄不存在（請先執行 mirror）：{mirror_dir}")

    env = _tool_env(cfg)
    Path(env["npm_config_cache"]).mkdir(parents=True, exist_ok=True)
    staging_parent = cd_root / "staging"
    staging_parent.mkdir(parents=True, exist_ok=True)
    warm_dir = Path(tempfile.mkdtemp(prefix="warm-", dir=str(staging_parent)))
    try:
        _export_archive(mirror_dir, sha, warm_dir)
        npm_bin = str(Path(cfg["toolchain_bin"]) / "npm")
        run_cmd([npm_bin, "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=warm_dir, env=env)
        nm_dir = warm_dir / "node_modules"
        if nm_dir.exists():
            shutil.rmtree(str(nm_dir))
        run_cmd([npm_bin, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=warm_dir, env=env)
    finally:
        shutil.rmtree(str(warm_dir), ignore_errors=True)

    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=False)
    if backup_dir is not None and backup_dir.is_dir():
        write_receipt(
            backup_dir,
            "warm-cache",
            {"ok": True, "mode": cfg["mode"], "sha": sha, "npm_cache": env["npm_config_cache"]},
        )
    print(json.dumps({"ok": True, "step": "warm-cache", "sha": sha}, ensure_ascii=False))
    return 0


def cmd_build(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    rt = Path(cfg["rt"])
    cd_root = Path(cfg["cd_root"])
    mirror_dir = cd_root / "mirrors" / "qw2811569__portfolio-dashboard.git"
    if not mirror_dir.is_dir():
        raise MigrateError(f"mirror 目錄不存在（請先執行 mirror）：{mirror_dir}")
    if args.check_registry_disabled:
        check_registry_pd_disabled(cd_root)
    rel_dir = rt / "releases" / sha
    if rel_dir.exists() or rel_dir.is_symlink():
        raise MigrateError(f"目標 release 已存在，拒絕覆寫：{rel_dir}")

    check_overlay_file_permissions(Path(cfg["overlay_file"]))
    cd_puller = load_cd_puller(Path(cfg["cd_puller_dir"]))
    env = _tool_env(cfg)
    node_bin = str(Path(cfg["toolchain_bin"]) / "node")
    npm_bin = str(Path(cfg["toolchain_bin"]) / "npm")

    (rt / "releases").mkdir(parents=True, exist_ok=True)
    (rt / "receipts").mkdir(parents=True, exist_ok=True)
    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=False)
    staging_parent = cd_root / "staging"
    staging_parent.mkdir(parents=True, exist_ok=True)
    src_dir = Path(tempfile.mkdtemp(prefix=f"build-{sha[:8]}-", dir=str(staging_parent)))
    try:
        _export_archive(mirror_dir, sha, src_dir)
        run_cmd([npm_bin, "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=src_dir, env=env)
        run_cmd(
            [
                node_bin,
                str(src_dir / "scripts" / "build-pd-release.mjs"),
                "--source",
                str(src_dir),
                "--out-root",
                str(rt / "releases"),
                "--sha",
                sha,
                "--private-overlay",
                cfg["overlay_file"],
                "--overlay-receipt",
                str(rt / "receipts" / f"overlay-{sha}.json"),
                "--node-bin",
                node_bin,
                "--npm-bin",
                npm_bin,
            ],
            env=env,
        )
        try:
            run_cmd([node_bin, str(src_dir / "scripts" / "build-pd-release.mjs"), "--verify", str(rel_dir)], env=env)
        except MigrateError as exc:
            quarantined = _quarantine_failed_build(rt, rel_dir, sha)
            if quarantined is not None:
                raise MigrateError(
                    f"build --verify 失敗：{exc}；已將本次產物移至 {quarantined}，排除後可直接重跑 build"
                ) from None
            raise
    finally:
        shutil.rmtree(str(src_dir), ignore_errors=True)

    ok, detail = cd_puller.verify_sha256sums(rel_dir)
    if not ok:
        quarantined = _quarantine_failed_build(rt, rel_dir, sha)
        if quarantined is not None:
            raise MigrateError(
                f"verify_sha256sums 失敗：{detail}；已將本次產物移至 {quarantined}，排除後可直接重跑 build"
            )
        raise MigrateError(f"verify_sha256sums 失敗：{detail}")

    if backup_dir is not None and backup_dir.is_dir():
        payload = {"ok": True, "mode": cfg["mode"], "sha": sha, "release_dir": str(rel_dir), "sha256sums": detail}
        write_receipt(backup_dir, f"build-{sha[:12]}", payload)
        write_receipt(backup_dir, "build", payload)
    print(json.dumps({"ok": True, "step": "build", "sha": sha, "release_dir": str(rel_dir)}, ensure_ascii=False))
    return 0


LEGACY_PENDING = Path("coordination/llm-bus/pending-decisions.jsonl")
PENDING_KEY = "PENDING_DECISIONS_PATH"
AUDIT_KEY = "TRADE_AUDIT_LOG_DIR"
DIVERGENCE_KEY = "STORAGE_DIVERGENCE_LOG_DIR"


def runtime_paths(
    cfg: Dict[str, Any], api_doc: Dict[str, Any], backup_dir: Optional[Path]
) -> Dict[str, str]:
    """link 與 plists 使用同一份生效路徑；不改變 knowledge 的 WORKSPACE_ROOT。"""
    rt = Path(cfg["rt"]).resolve(strict=True)
    releases = rt / "releases"
    if releases.is_symlink():
        raise MigrateError("拒絕 releases 符號連結")
    env = api_doc.get("EnvironmentVariables") or {}
    paths = {}
    for key in (AUDIT_KEY, DIVERGENCE_KEY, PENDING_KEY):
        default = rt / ("pending-decisions.jsonl" if key == PENDING_KEY else "logs")
        value = env.get(key, str(default))
        path = Path(str(value))
        # is_path_inside 會比對 realpath。允許系統別名，但仍拒絕指回 release。
        invalid = (
            not isinstance(value, str) or value.strip() != value or not path.is_absolute()
            or ".." in path.parts or path.is_symlink()
            or is_path_inside(str(path), str(releases))
            or is_path_inside(str(path), str(rt / "current"))
            or (cfg["mode"] == "rehearsal" and not is_path_inside(str(path), str(rt)))
        )
        if not invalid and path.exists():
            if key == PENDING_KEY:
                invalid = not path.is_file() or path.stat().st_nlink != 1
            else:
                invalid = not path.is_dir()
        if invalid:
            if key in env and backup_dir is not None:
                write_receipt(backup_dir, "runtime-path-rejected", {
                    "ok": False, "mode": cfg["mode"], "key": key, "previous_path": str(value),
                })
            kind = "待決事項路徑" if key == PENDING_KEY else "日誌目錄"
            raise MigrateError(f"拒絕不安全的{kind}：{key}")
        paths[key] = value
    return paths


def require_single_file(path: Path) -> None:
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise MigrateError(f"拒絕非一般檔或多重連結：{path}")


def legacy_files(root: Path) -> List[Tuple[Path, str]]:
    """只辨識兩種月誌及唯一的待決事項檔。其餘一般 JSONL 只封存，不匯入。"""
    if root.is_symlink() or not root.is_dir():
        raise MigrateError(f"拒絕不安全的資料來源：{root}")
    files = []
    logs = root / "logs"
    entries = os.listdir(root)
    if "logs" in entries:
        fd = os.open(logs, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            names = sorted(os.listdir(fd))
            if not names:
                raise MigrateError(f"無法辨識執行期日誌：{logs} 為空")
            for name in names:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                        or name.startswith(".") or not name.endswith(".jsonl")):
                    raise MigrateError(f"拒絕封存非一般 JSONL 檔案：{logs / name}")
                if name.startswith("trade-audit-"):
                    files.append((logs / name, AUDIT_KEY))
                elif name.startswith("storage-divergence-"):
                    files.append((logs / name, DIVERGENCE_KEY))
        finally:
            os.close(fd)

    if "coordination" in entries:
        pending = root / LEGACY_PENDING
        for folder, child in ((pending.parent.parent, "llm-bus"), (pending.parent, pending.name)):
            if folder.is_symlink() or not folder.is_dir() or os.listdir(folder) != [child]:
                raise MigrateError(f"待決事項目錄含非預期項目：{folder}")
        require_single_file(pending)
        files.append((pending, PENDING_KEY))
    return files


def archive_release_logs(rt: Path, rel_dir: Path) -> None:
    """先另存原件，兩項 release 驗證通過才匯入。中途失敗時可從封存重試。"""
    try:
        legacy_files(rel_dir)
        entries = os.listdir(rel_dir)
        roots = [rel_dir / name for name in ("logs", "coordination") if name in entries]
        if not roots:
            return
        archive = Path(tempfile.mkdtemp(prefix=f"archived-logs-{rel_dir.name}-", dir=rt))
        for source in roots:
            target = archive / source.name
            info = source.lstat()
            source.rename(target)
            print(f"[link] 已封存 {source} -> {target}", file=sys.stderr, flush=True)
            if not os.path.samestat(info, target.lstat()):
                raise MigrateError(f"封存期間目錄已被替換：{target}")
        legacy_files(archive)
    except OSError as exc:
        raise MigrateError(f"無法封存執行期資料：{exc}") from exc


def jsonl_records(stream: BinaryIO) -> Iterator[Tuple[Optional[bytes], bytes]]:
    """合法物件回傳摘要與正文。壞行保留原始 bytes（包括行尾），不讓內容進錯誤訊息。"""
    def reject_constant(_value: str) -> None:
        # Python 預設接受 NaN / Infinity，API 的 JSON.parse 會拒絕。
        raise ValueError

    for raw in stream:
        line = raw.rstrip(b"\r\n")
        if not line.strip():
            continue
        try:
            record = json.loads(line.decode("utf-8"), parse_constant=reject_constant)
        except (ValueError, RecursionError):
            record = None
        if isinstance(record, dict):
            yield hashlib.sha256(line).digest(), line
        else:
            yield None, raw


@contextmanager
def locked_append_file(path: Path, *, private: bool = False) -> Iterator[BinaryIO]:
    if path.parent.is_symlink():
        raise MigrateError(f"拒絕寫入符號連結目錄：{path.parent}")
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.is_symlink() or path.exists():
        require_single_file(path)
    flags = os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(path, flags, 0o600)
    with os.fdopen(fd, "a+b") as out:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise MigrateError(f"拒絕不安全的目的檔：{path}")
        if private:
            os.fchmod(fd, 0o600)
        out.seek(0)
        yield out
        out.flush()
        os.fsync(fd)
        if not os.path.samestat(info, path.lstat()):
            raise MigrateError(f"匯入期間目的檔被替換：{path}")


def append_separator(stream: BinaryIO) -> bytes:
    """僅在有新行要附加時補分隔，不修改既有殘行。"""
    if stream.seek(0, os.SEEK_END) == 0:
        return b""
    stream.seek(-1, os.SEEK_END)
    return b"" if stream.read(1) == b"\n" else b"\n"


def append_missing_records(source: Path, dest: Path, reject_path: Path) -> Dict[str, Any]:
    """正常與拒收資料分別以目的檔的行摘要及次數去重，重試時只補缺行。"""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(source, flags), "rb") as src, ExitStack() as files:
        original = os.fstat(src.fileno())
        if not stat.S_ISREG(original.st_mode) or original.st_nlink != 1:
            raise MigrateError(f"拒絕不安全的來源：{source}")
        out = files.enter_context(locked_append_file(dest))
        if os.path.samestat(original, os.fstat(out.fileno())):
            raise MigrateError(f"來源與目的檔相同：{source}")
        present = Counter(digest for digest, _ in jsonl_records(out))
        invalid_dest = present.pop(None, 0)
        separator = append_separator(out)
        rejects = None
        appended = duplicates = rejected = rejected_added = 0
        for digest, data in jsonl_records(src):
            if digest is None:
                rejected += 1
                if rejects is None:
                    rejects = files.enter_context(locked_append_file(reject_path, private=True))
                    # 最後一行可能缺 LF，之後補分隔符也不能改變該行的身分。
                    seen_bad = Counter(hashlib.sha256(row.removesuffix(b"\n")).digest() for row in rejects)
                    reject_sep = append_separator(rejects)
                bad_key = hashlib.sha256(data.removesuffix(b"\n")).digest()
                if seen_bad[bad_key]:
                    seen_bad[bad_key] -= 1
                    continue
                rejects.write(reject_sep + data)
                reject_sep = b"" if data.endswith(b"\n") else b"\n"
                rejected_added += 1
            elif present[digest]:
                present[digest] -= 1
                duplicates += 1
            else:
                out.write(separator + data + b"\n")
                separator = b""
                appended += 1
        after = source.lstat()
        if (not os.path.samestat(original, after) or after.st_mtime_ns != original.st_mtime_ns
                or after.st_size != original.st_size):
            raise MigrateError(f"匯入期間檔案有變動，請暫停寫入後重試：{source}")
    print(f"[migrate] {source} -> {dest} 新增 {appended} 筆、重複 {duplicates} 筆、"
          f"來源拒收 {rejected} 行、目的略過 {invalid_dest} 行", file=sys.stderr)
    return {
        "source": str(source), "destination": str(dest), "appended": appended,
        "duplicates_skipped": duplicates, "destination_invalid_lines": invalid_dest,
        "rejected_lines": rejected, "rejected_appended": rejected_added,
        "reject_file": str(reject_path) if rejected else None,
    }


def runtime_warning(warnings: List[str], message: str) -> None:
    # 雜檔名可能不是合法 UTF-8，仍須能寫入 JSON 收據。
    message = message.encode("utf-8", "backslashreplace").decode("utf-8")
    warnings.append(message)
    print(f"[migrate] WARNING: {message}", file=sys.stderr)


def merge_runtime_data(
    rt: Path, paths: Dict[str, str], api_doc: Dict[str, Any], target_sha: Optional[str] = None
) -> Dict[str, Any]:
    """目標版封存必須成功。退出中的版本即使無法讀取，也不能擋住回退。"""
    rt = rt.resolve(strict=True)
    releases = rt / "releases"
    report = []
    warnings: List[str] = []

    def merge_file(source: Path, key: str, sha: str) -> None:
        dest = Path(paths[key])
        if key != PENDING_KEY:
            dest = dest / source.name
        dest = dest.parent.resolve() / dest.name
        # 現行版日後轉為封存，仍沿用同一份拒收檔。
        reject = rt / f"rejected-logs-{sha}" / source.name
        report.append(append_missing_records(source, dest, reject))

    if target_sha:
        prefix = f"archived-logs-{target_sha}-"
        try:
            for name in sorted(os.listdir(rt)):
                if name.startswith(prefix):
                    for source, key in legacy_files(rt / name):
                        merge_file(source, key, target_sha)
        except OSError as exc:
            raise MigrateError(f"無法併入目標版封存：{exc}") from exc

    # 首次遷移可能只有固定版。解析父目錄別名後才比對，current 與固定版相同時只讀一次。
    candidates = []
    if api_doc:
        candidates.append(("API plist WorkingDirectory", Path(str(api_doc.get("WorkingDirectory") or ""))))
    current = rt / "current"
    if current.is_symlink():
        candidates.append(("current", current))
    visited = set()
    for label, path in candidates:
        try:
            if not path.is_absolute():
                raise MigrateError("缺少絕對路徑")
            root = path.resolve(strict=True)
            if root.parent != releases or not SHA40_RE.fullmatch(root.name):
                raise MigrateError("未指向 releases 下的版本")
            if root in visited:
                continue
            visited.add(root)
            sources = legacy_files(root)
        except (OSError, RuntimeError, ValueError) as exc:
            runtime_warning(warnings, f"{label} 無法收集執行期資料，請人工核對 {path}：{exc}")
            continue
        for source, key in sources:
            try:
                merge_file(source, key, root.name)
            except (OSError, RuntimeError, ValueError) as exc:
                runtime_warning(warnings, f"{label} 匯入未完成，請人工核對 {source}：{exc}")
    return {"runtime_files": report, "runtime_warnings": warnings}


def warn_legacy_trade_audit(rel_dir: Path, warnings: List[str]) -> None:
    # 只讀已驗證的程式碼，不載入或執行目標版本。
    try:
        code = (rel_dir / "api" / "_lib" / "trade-audit.js").read_bytes()
    except OSError as exc:
        runtime_warning(warnings, f"無法確認目標版支援 {AUDIT_KEY}，請依 DEPLOY §8 核對交易紀錄：{exc}")
        return
    if not re.search(rb"\bprocess\.env\.TRADE_AUDIT_LOG_DIR\b", code):
        runtime_warning(warnings, "目標版早於 PD-39，交易紀錄會寫回 release 內；回到新版時由 link 併回。"
                                  "舊版看不到外部交易紀錄，請依 DEPLOY §8 核對。")


def cmd_link(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    rt = Path(cfg["rt"])
    check_registry_pd_disabled(Path(cfg["cd_root"]))
    rel_dir = rt / "releases" / sha
    if not rel_dir.is_dir() or rel_dir.is_symlink():
        raise MigrateError(f"目標 release 目錄不存在：{rel_dir}")

    node_bin = str(Path(cfg["toolchain_bin"]) / "node")
    verify_script = resolve_verify_script(args.verify_script)
    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=False)
    api_plist = Path(cfg["launch_agents_dir"]) / f"{cfg['api_label']}.plist"
    api_doc = {}
    if api_plist.exists() or api_plist.is_symlink():
        try:
            api_doc = lint_plist(api_plist, cfg["api_label"], rehearsal_rt=rehearsal_rt_for(cfg))
        except (MigrateError, OSError) as exc:
            raise MigrateError(
                f"link 無法確認 API 寫入位置：{exc}。請先依備份修復 API plist 並核對三個資料路徑，再重跑 link"
            ) from exc
    paths = runtime_paths(cfg, api_doc, backup_dir)
    archive_release_logs(rt, rel_dir)
    run_cmd([node_bin, str(verify_script), "--verify", str(rel_dir)])

    cd_puller = load_cd_puller(Path(cfg["cd_puller_dir"]))
    ok, detail = cd_puller.verify_sha256sums(rel_dir)
    if not ok:
        raise MigrateError(f"verify_sha256sums 失敗：{detail}")

    report = merge_runtime_data(rt, paths, api_doc, target_sha=sha)
    warn_legacy_trade_audit(rel_dir, report["runtime_warnings"])
    if backup_dir is not None and backup_dir.is_dir():
        invalidate_receipts(backup_dir, steps=receipt_steps_from("link"))
    elif report["runtime_files"] or report["runtime_warnings"]:
        # 未指定備份目錄時只記錄合併結果與警告，不能替代成功切版的 receipt-link.json。
        atomic_write_json(rt / "receipt-link-runtime.json", {
            "step": "link-runtime", "at_utc": utc_now_iso(), "sha": sha, **report,
        })

    cur_link = rt / "current"
    cd_puller.atomic_symlink(rel_dir, cur_link)
    if realpath_str(str(cur_link)) != realpath_str(str(rel_dir)):
        raise MigrateError(f"atomic_symlink 驗證失敗：{cur_link} -> {rel_dir}")

    if backup_dir is not None and backup_dir.is_dir():
        write_receipt(
            backup_dir,
            "link",
            {"ok": True, "mode": cfg["mode"], "sha": sha, "current_link": str(cur_link),
             "target": realpath_str(str(cur_link)), **report},
        )
    print(realpath_str(str(cur_link)))
    return 0


WEB_PROXY_FILE_ENV = ("PD_PREVIEW_HTPASSWD_FILE", "PD_PREVIEW_PROXY_SECRET_FILE")
WEB_PROXY_UPSTREAM_ENV = "PD_PREVIEW_API_UPSTREAM"
WEB_PROXY_ARGV_FLAGS = ("--htpasswd", "--proxy-secret-file", "--api-upstream")


def normalize_web_proxy_env(web_env: Dict[str, Any], old_args: Any, cfg: Dict[str, Any]) -> Dict[str, Any]:
    """PD-31：3002 的 /api 轉接設定放在 Web plist 的 EnvironmentVariables（範本即如此），`plists` 原樣保留，
    只把上游改指本次設定的 API 埠。只看路徑、不讀檔案內容。
    - 設定放在 ProgramArguments（--htpasswd 等）→ 中止：重寫參數會悄悄丟掉它們，且回退到舊 release 會拒啟。
    - 只設一個檔、空值或相對路徑 → 中止，不留半套設定。
    - 排練模式下兩個檔都必須在 $PD_MIG_RT 內。"""
    args = [str(a or "").strip() for a in (old_args or [])]
    flagged = [a for a in args if a in WEB_PROXY_ARGV_FLAGS]
    if flagged:
        raise MigrateError(
            f"中止：Web plist 以命令列參數設定 3002 API 轉接（{', '.join(flagged)}）；請改用 EnvironmentVariables（見 PD-31 範本）"
        )
    env = dict(web_env or {})
    present = [k for k in WEB_PROXY_FILE_ENV if k in env]
    if not present and WEB_PROXY_UPSTREAM_ENV not in env:
        return env
    if len(present) != len(WEB_PROXY_FILE_ENV):
        raise MigrateError("中止：Web plist 只設了 3002 API 轉接的部分環境變數，設定不完整")
    for key in WEB_PROXY_FILE_ENV:
        # 用原始值：server 就是拿這個字串開檔（不去頭尾空白）
        val = env.get(key)
        if not isinstance(val, str) or not val or not os.path.isabs(val):
            raise MigrateError(f"中止：Web plist 的 {key} 須為非空的絕對路徑")
        if cfg["mode"] == "rehearsal" and not real_file_inside(val, cfg["rt"]):
            raise MigrateError(f"排練模式中止：Web plist 的 {key}={val!r} 實際檔案不在隔離根目錄 {cfg['rt']!r} 內（或不存在）")
    env[WEB_PROXY_UPSTREAM_ENV] = f"http://127.0.0.1:{cfg['api_port']}"
    return env


def real_file_inside(raw: str, root: str) -> bool:
    """raw 解析符號連結後是一般檔，且實際位置在 root（同樣解析後）之內。不展開 ~、不去空白：與 server 開檔一致。"""
    real = os.path.realpath(raw)
    base = os.path.realpath(root)
    return os.path.isfile(real) and (real == base or real.startswith(base.rstrip(os.sep) + os.sep))


WEB_LOOPBACK_HOSTS: Tuple[str, ...] = ("127.0.0.1", "::1")

WEB_PROXY_FLAG_FOR_ENV = {
    "PD_PREVIEW_HTPASSWD_FILE": "--htpasswd",
    "PD_PREVIEW_PROXY_SECRET_FILE": "--proxy-secret-file",
    "PD_PREVIEW_API_UPSTREAM": "--api-upstream",
}


def web_proxy_settings(web_doc: Dict[str, Any]) -> Tuple[Dict[str, str], List[str]]:
    """抽出 Web plist 生效的 3002 轉接設定，全部保留原始字串（不去空白）：
    (環境變數中非空的 PD_PREVIEW_*, ProgramArguments 裡的轉接旗標與值，依原順序成對)。"""
    env_in = web_doc.get("EnvironmentVariables") or {}
    env: Dict[str, str] = {}
    for key in WEB_PROXY_FLAG_FOR_ENV:
        val = env_in.get(key)
        if isinstance(val, str) and val != "":
            env[key] = val
    args = [a if isinstance(a, str) else str(a) for a in (web_doc.get("ProgramArguments") or [])]
    flags: List[str] = []
    for idx, arg in enumerate(args):
        if arg in WEB_PROXY_ARGV_FLAGS:
            flags.extend([arg, args[idx + 1] if idx + 1 < len(args) else ""])
    return env, flags


def validate_rehearsal_web_proxy(web_doc: Dict[str, Any], cfg: Dict[str, Any], source: str) -> None:
    """PD-31：排練模式下，實際要載入的 3002 plist 若開了 /api 轉接（環境變數或命令列參數），帳密檔與密鑰檔
    必須是實際位於 $PD_MIG_RT 內的一般檔（以原始字串解析符號連結），上游必須原樣明寫為本次排練 API 埠；
    指到正式的就中止。只看路徑、不讀檔案內容。正式模式不檢查（正式本來就該指正式）。"""
    if cfg["mode"] != "rehearsal":
        return
    env, flags = web_proxy_settings(web_doc)
    paths: List[Tuple[str, str]] = [(k, env[k]) for k in WEB_PROXY_FILE_ENV if k in env]
    upstreams: List[Tuple[str, str]] = []
    if WEB_PROXY_UPSTREAM_ENV in env:
        upstreams.append((WEB_PROXY_UPSTREAM_ENV, env[WEB_PROXY_UPSTREAM_ENV]))
    for idx in range(0, len(flags), 2):
        name, value = flags[idx], flags[idx + 1]
        if name in ("--htpasswd", "--proxy-secret-file"):
            paths.append((name, value))
        elif name == "--api-upstream":
            upstreams.append((name, value))
    if not paths and not upstreams:
        return
    for name, val in paths:
        if not val or not os.path.isabs(val) or not real_file_inside(val, cfg["rt"]):
            raise MigrateError(
                f"排練模式中止（{source}）：Web plist 的 {name}={val!r} 不是實際位於隔離根目錄 {cfg['rt']!r} 內的一般檔"
            )
    if paths and not upstreams:
        raise MigrateError(f"排練模式中止（{source}）：Web plist 開了 3002 API 轉接卻沒明寫上游（server 預設會連正式 3000）")
    port = cfg["api_port"]
    allowed = {f"http://127.0.0.1:{port}", f"http://127.0.0.1:{port}/", f"http://[::1]:{port}", f"http://[::1]:{port}/"}
    for name, val in upstreams:
        if val not in allowed:
            raise MigrateError(f"排練模式中止（{source}）：Web plist 的 {name} 不是本次排練 API 埠 {port}（原值不印出）")


WEB_PROXY_FEATURE_MARKER = b"PD_PREVIEW_HTPASSWD_FILE"


def web_plist_host(web_doc: Dict[str, Any]) -> Optional[str]:
    """Web plist ProgramArguments 裡最後一個 `--host` 的值（server 取最後一個）；沒有就 None（server 預設 `::` 萬用）。"""
    args = [a if isinstance(a, str) else str(a) for a in (web_doc.get("ProgramArguments") or [])]
    host: Optional[str] = None
    for idx, arg in enumerate(args):
        if arg == "--host":
            host = args[idx + 1] if idx + 1 < len(args) else ""
    return host


def require_web_loopback_plist(web_doc: Dict[str, Any], source: str) -> None:
    """PD-31 第 5 輪：要載入的 3002 plist 必須明寫只聽本機（--host 127.0.0.1 或 ::1）。"""
    host = web_plist_host(web_doc)
    if host not in WEB_LOOPBACK_HOSTS:
        raise MigrateError(
            f"中止（{source}）：Web plist 沒有限定 3002 只聽本機（--host 須為 {' 或 '.join(WEB_LOOPBACK_HOSTS)}，"
            f"實為 {host if host is not None else '未設＝萬用位址'}）；未停舊服務"
        )


def force_web_loopback_host(web_doc: Dict[str, Any]) -> bool:
    """restore 用：還原的 Web plist 若沒限定只聽本機，就改成 `--host 127.0.0.1`（只改這一項，回傳是否改過）。
    只認得 `local-preview-server.mjs serve` 形式（它一定接受 --host 127.0.0.1）；認不得就中止、不猜。"""
    args = [a if isinstance(a, str) else str(a) for a in (web_doc.get("ProgramArguments") or [])]
    if web_plist_host(web_doc) in WEB_LOOPBACK_HOSTS:
        return False
    if not any(a.endswith("/scripts/local-preview-server.mjs") for a in args) or "serve" not in args:
        raise MigrateError(
            "中止：備份的 Web plist 沒有限定 3002 只聽本機，且不是 local-preview-server.mjs serve 形式，無法安全補上 --host；"
            "未動任何服務，請人工處理備份 plist"
        )
    out: List[str] = []
    skip = False
    for idx, arg in enumerate(args):
        if skip:
            skip = False
            continue
        if arg == "--host":
            skip = True
            continue
        out.append(arg)
    out.extend(["--host", WEB_LOOPBACK_HOSTS[0]])
    web_doc["ProgramArguments"] = out
    return True


_LOCAL_ADDR_JS = (
    "const os=require('os');const o=[];"
    "for(const l of Object.values(os.networkInterfaces()))for(const i of l||[]){"
    "if(i.internal)continue;const v6=i.family==='IPv6'||i.family===6;"
    "if(v6&&/^fe[89ab]/i.test(i.address))continue;if(!v6&&i.address.startsWith('169.254.'))continue;"
    "if(!o.includes(i.address))o.push(i.address)}console.log(JSON.stringify(o))"
)


_TAILNET_NETWORKS = (ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("fd7a:115c:a1e0::/48"))
_WEB_SERVE_HANDLERS = ({"Proxy": "http://127.0.0.1:3002"}, {"Proxy": "http://localhost:3002"})


def _unique_serve_fields(pairs: List[Tuple[str, Any]]) -> Dict[str, Any]:
    # JSON 預設只保留最後一筆，不能因此漏掉同名的 handler 或 Funnel 設定。
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate key")
    return fields


def _serve_port(key: str, error: str) -> int:
    host, _, port = key.rpartition(":")
    if not host.strip() or not re.fullmatch(r"[1-9][0-9]{0,4}", port) or int(port) > 65535:
        raise MigrateError(error + "Web／AllowFunnel 主機與埠格式錯誤")
    return int(port)


def _targets_local_web(target: Any, error: str) -> bool:
    """跨埠轉發只看目的埠，避免別名或非標準位址繞過 3002 限制。"""
    if not isinstance(target, str) or not target or re.search(r"[\s\x00-\x1f\x7f]", target):
        raise MigrateError(error + "Proxy／TCPForward 目標格式錯誤")
    try:
        raw_port = target
        if not re.fullmatch(r"[0-9]+", target):
            if not re.match(r"^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?//", target):
                target = "//" + target
            url = urllib.parse.urlsplit(target)
            # 部分 Python 版本的 url.port 會把正號、底線或全形數字也解讀為埠。
            match = re.fullmatch(r"(?:\[[^\[\]]+\]|[^:@\[\]\\]+):([0-9]+)", url.netloc)
            if not match or not url.hostname:
                raise ValueError
            raw_port = match.group(1)
        port = int(raw_port)
        if not 1 <= port <= 65535:
            raise ValueError
    except ValueError:
        raise MigrateError(error + "Proxy／TCPForward 目標缺少有效主機或埠") from None
    return port == 3002


def _scan_web_serve(status: Dict[str, Any], error: str, *, reachable: bool, allow_serve: bool) -> None:
    # 先收齊各層的 Funnel 埠。轉發與 Funnel 可能分列在不同主機或工作階段。
    configs = []
    pending = [status]
    funnel_ports = set()
    while pending:
        config = pending.pop()
        configs.append(config)
        for field in ("Foreground", "Services"):
            children = config.get(field, {})
            if not isinstance(children, dict) or not all(isinstance(c, dict) for c in children.values()):
                raise MigrateError(error + f"{field} 結構錯誤")
            pending.extend(children.values())
        funnel = config.get("AllowFunnel", {})
        if not isinstance(funnel, dict) or not all(isinstance(flag, bool) for flag in funnel.values()):
            raise MigrateError(error + "AllowFunnel 結構錯誤")
        for key, enabled in funnel.items():
            port = _serve_port(key, error)
            if config is not status and port == 3002:
                raise MigrateError(error + "Foreground／Services 另有 3002 Funnel 規則")
            if enabled:
                funnel_ports.add(port)

    def reject_forward(field: str, port: int) -> None:
        reason = f"{field} 不得從埠 {port} 轉到 3002"
        if port in funnel_ports:
            reason += "，該埠已開啟 Funnel"
        raise MigrateError(error + reason)

    found = False
    for config in configs:
        tcp = config.get("TCP", {})
        if not isinstance(tcp, dict):
            raise MigrateError(error + "TCP 結構錯誤")
        for key, listener in tcp.items():
            if not re.fullmatch(r"[1-9][0-9]{0,4}", key) or int(key) > 65535 or not isinstance(listener, dict):
                raise MigrateError(error + "TCP 埠或規則格式錯誤")
            if "TCPForward" in listener and _targets_local_web(listener["TCPForward"], error):
                reject_forward("TCPForward", int(key))
            if key == "3002":
                if config is not status:
                    raise MigrateError(error + "Foreground／Services 另有 TCP 3002 規則")
                if len(listener) != 1 or not (listener.get("HTTP") is True or listener.get("HTTPS") is True):
                    raise MigrateError(error + "TCP 3002 未限定為 HTTP／HTTPS")

        web = config.get("Web", {})
        if not isinstance(web, dict):
            raise MigrateError(error + "Web 結構錯誤")
        for key, server in web.items():
            port = _serve_port(key, error)
            handlers = server.get("Handlers") if isinstance(server, dict) else None
            if not isinstance(handlers, dict) or not handlers:
                raise MigrateError(error + "Web 缺少有效 Handlers")
            for mount, handler in handlers.items():
                if not mount.startswith("/") or not isinstance(handler, dict) or not handler:
                    raise MigrateError(error + "Web handler／Proxy 結構錯誤")
                if port == 3002:
                    if config is not status:
                        raise MigrateError(error + "Foreground／Services 另有 Web 3002 規則")
                    if handler not in _WEB_SERVE_HANDLERS:
                        raise MigrateError(error + "Web 的 3002 handler 只能用 Proxy 轉到指定的本機目標")
                    found = True
                elif "Proxy" in handler and _targets_local_web(handler["Proxy"], error):
                    reject_forward("Web Proxy", port)

    if 3002 in funnel_ports:
        raise MigrateError(error + "3002 已開啟 Funnel")
    has_listener = "3002" in status.get("TCP", {})
    if not (reachable or found or has_listener):
        return
    if not has_listener:
        raise MigrateError(error + "TCP 缺少 3002")
    if not found:
        raise MigrateError(error + "Web 沒有 3002 的轉發設定")
    if not allow_serve:
        raise MigrateError(error + "3002 已設轉發但未驗證登入，請立即停用未受保護的轉發")


def _require_web_tailnet_serve(cfg: Dict[str, Any], step: str, *, reachable: bool, allow_serve: bool) -> bool:
    def reject_constant(_value: str) -> None:
        raise ValueError  # JSON 不允許 NaN 或 Infinity

    # 不轉印命令輸出或例外，兩者都可能含主機名、位址。
    error = f"{step} 驗收失敗：無法確認 3002 的 Tailscale Serve 轉發，不寫收據："
    try:
        proc = subprocess.run(
            [cfg["tailscale_bin"], "serve", "status", "--json"],
            capture_output=True, timeout=10, env={"PATH": "/usr/bin:/bin"},
        )
    except FileNotFoundError:
        # 操作者即使明寫預設路徑，也必須完成查驗。
        if not reachable and cfg["tailscale_bin"] == DEFAULT_TAILSCALE_BIN and not cfg.get("tailscale_bin_explicit"):
            return False
        raise MigrateError(error + "找不到 tailscale") from None
    except subprocess.TimeoutExpired:
        raise MigrateError(error + "tailscale serve status 逾時") from None
    except OSError:
        raise MigrateError(error + "無法執行 tailscale") from None
    if proc.returncode != 0:
        raise MigrateError(error + f"tailscale serve status 失敗（exit {proc.returncode}）")
    try:
        status = json.loads(proc.stdout, object_pairs_hook=_unique_serve_fields, parse_constant=reject_constant)
    except (ValueError, RecursionError):
        raise MigrateError(error + "無效或欄位重複的 JSON") from None
    if not isinstance(status, dict):
        raise MigrateError(error + "JSON 結構錯誤")
    _scan_web_serve(status, error, reachable=reachable, allow_serve=allow_serve)
    return True


def verify_web_loopback_only(cfg: Dict[str, Any], step: str, *, allow_serve: bool = True) -> Tuple[int, int, bool]:
    """回傳探測總數、豁免數與是否完成 Serve 查驗，不記錄位址。"""
    node_bin = str(Path(cfg["toolchain_bin"]) / "node")
    try:
        proc = subprocess.run(
            [node_bin, "-e", _LOCAL_ADDR_JS], capture_output=True, text=True, timeout=30, env={"PATH": "/usr/bin:/bin"}
        )
        addrs = json.loads(proc.stdout.strip() or "null") if proc.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired, ValueError):
        addrs = None
    if not isinstance(addrs, list) or not all(isinstance(a, str) for a in addrs):
        raise MigrateError(f"{step} 驗收失敗：列不出本機網卡位址，無法確認 3002 只聽本機；不寫收據")
    port = int(cfg["web_port"])
    reachable = exempt = 0
    for addr in addrs:
        try:
            ip = ipaddress.ip_address(addr)
        except ValueError:
            raise MigrateError(f"{step} 驗收失敗：網卡位址格式錯誤；不寫收據") from None
        try:
            with socket.create_connection((addr, port), timeout=1.0):
                if port == int(DEFAULT_PROD_WEB_PORT) and any(ip in net for net in _TAILNET_NETWORKS):
                    exempt += 1
                else:
                    reachable += 1
        except OSError:
            pass
    # 排練埠不得查正式機的 Serve。正式埠即使無法直連，也可能透過其他埠公開。
    serve_checked = False
    if port == int(DEFAULT_PROD_WEB_PORT):
        serve_checked = _require_web_tailnet_serve(cfg, step, reachable=bool(exempt), allow_serve=allow_serve)
    if reachable:
        raise MigrateError(
            f"{step} 驗收失敗：3002（埠 {port}）在 {reachable} 個非本機位址上連得到（應只聽本機）；不寫收據，請立刻 bootout Web 服務並排查 plist 的 --host"
        )
    return len(addrs), exempt, serve_checked


def release_supports_web_proxy(rel_dir: Path) -> bool:
    """目標 release 的 3002 server 是否有 PD-31 /api 轉接（以設定名稱字串判斷；回退到舊版時為 False）。"""
    server = rel_dir / "scripts" / "local-preview-server.mjs"
    try:
        return WEB_PROXY_FEATURE_MARKER in server.read_bytes()
    except OSError:
        return False


def wait_web_bootstrap_unauthorized(web_port: str, timeout_sec: float, *, step: str = "reload") -> int:
    """PD-31：3002 的匿名 POST /api/session/bootstrap 必須回 401（轉接已開、先驗帳密）。405＝轉接沒開。"""
    url = f"http://127.0.0.1:{web_port}/api/session/bootstrap"
    deadline = time.monotonic() + max(1.0, timeout_sec)
    last: Any = None
    while True:
        try:
            last = http_post_status_direct(url, timeout=2.0)
            if last == 401:
                return last
        except MigrateError as exc:
            last = str(exc)
        if time.monotonic() >= deadline:
            hint = "（405＝3002 沒開 /api 轉接：Web plist 缺 PD_PREVIEW_* 設定）" if last == 405 else ""
            raise MigrateError(f"3002 驗收失敗：匿名 POST /api/session/bootstrap 應回 401，實得 {last}{hint}；不寫 {step} 收據")
        time.sleep(0.5)


def check_web_proxy_before_stop(
    cfg: Dict[str, Any], rel_dir: Path, web_doc: Dict[str, Any], probe_file: str, *, step: str = "reload"
) -> Dict[str, Any]:
    """PD-31：停舊服務前，用目標 release 的 3002 server 與 Web plist 的生效設定跑 `check-auth --probe-auth-file`。
    設定缺漏、檔案讀不到、雜湊格式不支援、驗收帳密不符登入設定、上游不是本次 API 埠 → 中止（舊服務照跑）。
    輸出只含帳號數、雜湊種類、上游與 probe 是否相符。"""
    env, flags = web_proxy_settings(web_doc)
    if not env and not flags:
        raise MigrateError(
            "目標 release 的 3002 有 /api 轉接功能，但 Web plist 沒有轉接設定（PD_PREVIEW_*）：啟動後 tailnet 會一律 403、"
            "bootstrap 回 405。中止，未停舊服務"
        )
    server = rel_dir / "scripts" / "local-preview-server.mjs"
    node_bin = str(Path(cfg["toolchain_bin"]) / "node")
    child_env = {"PATH": "/usr/bin:/bin", **env}
    login_file = (web_doc.get("EnvironmentVariables") or {}).get("PD_PREVIEW_LOGIN_FILE")
    if isinstance(login_file, str) and login_file != "":
        child_env["PD_PREVIEW_LOGIN_FILE"] = login_file
    try:
        proc = subprocess.run(
            [node_bin, str(server), "check-auth", *flags, "--probe-auth-file", probe_file],
            cwd=str(rel_dir),
            env=child_env,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise MigrateError(f"3002 check-auth 無法執行（{type(exc).__name__}）；中止，未停舊服務") from None
    doc: Any = None
    try:
        doc = json.loads((proc.stdout or "").strip() or "null")
    except ValueError:
        doc = None
    if (
        proc.returncode != 0
        or not isinstance(doc, dict)
        or doc.get("ok") is not True
        or not doc.get("users")
        or doc.get("probe") != "match"
    ):
        tail = (proc.stderr or "").strip()[-400:]
        raise MigrateError(f"3002 check-auth 失敗（exit {proc.returncode}）：{tail}；中止（{step}），未停舊服務")
    port = cfg["api_port"]
    expected = {f"http://127.0.0.1:{port}", f"http://[::1]:{port}"}
    if doc.get("upstream") not in expected:
        raise MigrateError(
            f"3002 轉接上游 {doc.get('upstream')!r} 不是本次 API 埠 {port}（應為 http://127.0.0.1:{port}）；中止（{step}），未停舊服務"
        )
    return {"upstream": doc.get("upstream"), "users": doc.get("users"), "schemes": doc.get("schemes")}


def load_web_probe_credentials(raw: Optional[str], cfg: Dict[str, Any], *, step: str = "reload") -> Tuple[str, str]:
    """PD-31：reload 驗收用的 3002 帳密檔（單行 `帳號:密碼`，僅擁有者可讀寫，絕對路徑）。
    只在記憶體使用、不印、不寫收據。排練模式下實際檔案必須在 $PD_MIG_RT 內。"""
    if not raw:
        raise MigrateError(
            f"目標 release 的 3002 有 /api 轉接功能：{step} 需要 --web-probe-auth-file（單行 帳號:密碼、0600）做帶身分驗收；中止，未停舊服務"
        )
    if not os.path.isabs(raw):
        raise MigrateError("--web-probe-auth-file 須為絕對路徑")
    if cfg["mode"] == "rehearsal" and not real_file_inside(raw, cfg["rt"]):
        raise MigrateError(f"排練模式中止：--web-probe-auth-file 實際檔案不在隔離根目錄 {cfg['rt']!r} 內（或不存在）")
    try:
        st = os.stat(raw)
    except OSError:
        raise MigrateError("--web-probe-auth-file 不存在或讀不到") from None
    if not stat.S_ISREG(st.st_mode):
        raise MigrateError("--web-probe-auth-file 不是一般檔")
    if st.st_mode & 0o077:
        raise MigrateError("--web-probe-auth-file 須僅擁有者可讀寫（0600）")
    try:
        text = Path(raw).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        raise MigrateError("--web-probe-auth-file 讀不到") from None
    lines = [ln for ln in text.splitlines() if ln != ""]
    if len(lines) != 1 or ":" not in lines[0]:
        raise MigrateError("--web-probe-auth-file 格式須為單行 帳號:密碼（內容不印出）")
    user, password = lines[0].split(":", 1)
    if not user or not password:
        raise MigrateError("--web-probe-auth-file 帳號或密碼為空（內容不印出）")
    return user, password


def probe_web_proxy_identity(
    web_port: str, sha: str, creds: Tuple[str, str], timeout_sec: float, *, step: str = "reload"
) -> None:
    """PD-31：經 3002、帶 Basic 身分、不改資料的探測（不跟隨重新導向、不經環境 proxy）：
    - GET /healthz：3002 驗過帳密後轉給上游，回 200 且 gitCommit＝目標 sha（上游接對、版本對）。
    - POST /api/session/bootstrap：上游核對代理密鑰與帳號，回 200 {"ok":true}（密鑰對）；cookie 丟棄、不寫資料。"""
    token = base64.b64encode(f"{creds[0]}:{creds[1]}".encode("utf-8")).decode("ascii")
    headers = {"Authorization": f"Basic {token}"}
    base = f"http://127.0.0.1:{web_port}"
    deadline = time.monotonic() + max(1.0, timeout_sec)
    last = ""
    while True:
        try:
            st_hz, body_hz = http_request_direct(f"{base}/healthz", headers=headers, timeout=3.0)
            hz: Any = None
            try:
                hz = json.loads(body_hz.decode("utf-8") or "null")
            except (UnicodeDecodeError, ValueError):
                hz = None
            commit = hz.get("gitCommit") if isinstance(hz, dict) else None
            if st_hz != 200 or commit != sha:
                last = f"GET /healthz 經 3002 應回 200 且 gitCommit={sha}，實得 {st_hz}、gitCommit={commit!r}"
            else:
                st_bs, body_bs = http_request_direct(
                    f"{base}/api/session/bootstrap", method="POST", headers=headers, data=b"", timeout=3.0
                )
                ok = False
                try:
                    ok = json.loads(body_bs.decode("utf-8") or "null") == {"ok": True}
                except (UnicodeDecodeError, ValueError):
                    ok = False
                if st_bs == 200 and ok:
                    return
                last = f"帶身分 POST /api/session/bootstrap 應回 200 {{\"ok\":true}}，實得 {st_bs}（401＝代理密鑰或帳號對不上 API 設定）"
        except MigrateError as exc:
            last = str(exc)
        if time.monotonic() >= deadline:
            raise MigrateError(f"3002 帶身分驗收失敗：{last}；不寫 {step} 收據")
        time.sleep(0.5)


def cmd_plists(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    rt = Path(cfg["rt"])
    check_registry_pd_disabled(Path(cfg["cd_root"]))
    cur_link = rt / "current"
    if not cur_link.is_symlink() or not cur_link.is_dir():
        raise MigrateError(f"前置條件失敗：current symlink 不存在或指向無效目錄：{cur_link}")

    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=True)
    assert backup_dir is not None
    load_receipt(backup_dir, "backup", cfg["mode"])
    if not (backup_dir / f"{cfg['api_label']}.plist.before").is_file() or not (backup_dir / f"{cfg['web_label']}.plist.before").is_file():
        raise MigrateError(f"備份目錄缺少 .plist.before 檔案：{backup_dir}")

    la_dir = Path(cfg["launch_agents_dir"])
    api_plist = la_dir / f"{cfg['api_label']}.plist"
    web_plist = la_dir / f"{cfg['web_label']}.plist"
    rehearsal_rt = rehearsal_rt_for(cfg)
    api_doc = lint_plist(api_plist, cfg["api_label"], rehearsal_rt=rehearsal_rt)
    web_doc = lint_plist(web_plist, cfg["web_label"], rehearsal_rt=rehearsal_rt)
    api_mode = stat.S_IMODE(api_plist.stat().st_mode)
    web_mode = stat.S_IMODE(web_plist.stat().st_mode)
    node_bin = str(Path(cfg["toolchain_bin"]) / "node")
    cur_str = str(cur_link)

    paths = runtime_paths(cfg, api_doc, backup_dir)
    old_api_doc = api_doc.copy()
    api_doc["ProgramArguments"] = [node_bin, f"{cur_str}/scripts/vercel-api-server.mjs"]
    api_doc["WorkingDirectory"] = cur_str
    api_env = dict(api_doc.get("EnvironmentVariables") or {})
    # 一起移除 APP_BUILD_SHA、GIT_SHA、APP_OVERLAY_DIGEST，避免換版後 resolveRuntimeReleaseIdentity 比對舊值拒啟
    removed_keys: List[str] = []
    for key in ("APP_BUILD_SHA", "GIT_SHA", "APP_OVERLAY_DIGEST"):
        if key in api_env:
            api_env.pop(key, None)
            removed_keys.append(key)
    api_env["PORT"] = cfg["api_port"]
    api_env.update(paths)
    if cfg["override_deploy_env_dir"]:
        api_env["DEPLOY_ENV_DIR"] = cfg["override_deploy_env_dir"]
    if cfg["override_storage_dir"]:
        api_env["STORAGE_LOCAL_DATA_DIR"] = cfg["override_storage_dir"]

    if cfg["mode"] == "rehearsal":
        for env_key in ("DEPLOY_ENV_DIR", "STORAGE_LOCAL_DATA_DIR"):
            raw_val = str(api_env.get(env_key) or "").strip()
            if not raw_val:
                raise MigrateError(f"排練模式中止：API plist 缺少 {env_key}")
            if not is_path_inside(raw_val, cfg["rt"]):
                raise MigrateError(f"排練模式中止：{env_key}={raw_val!r} 不在隔離根目錄 {cfg['rt']!r} 內")

    api_env["EXPECTED_REPO_DIR"] = cur_str
    api_env["LOAD_LOCAL_DOTENV"] = "1"
    api_doc["EnvironmentVariables"] = api_env
    api_bytes = plistlib.dumps(api_doc, sort_keys=True)

    web_env_in = dict(web_doc.get("EnvironmentVariables") or {})
    # PD-31 第 5 輪：補上（或更換）3002 轉接設定的更新流程；只寫路徑、不讀內容，ProgramArguments 照舊指向 current
    new_ht = getattr(args, "web_htpasswd_file", None)
    new_secret = getattr(args, "web_proxy_secret_file", None)
    if bool(new_ht) != bool(new_secret):
        raise MigrateError("中止：--web-htpasswd-file 與 --web-proxy-secret-file 須一起給")
    if new_ht:
        web_env_in["PD_PREVIEW_HTPASSWD_FILE"] = new_ht
        web_env_in["PD_PREVIEW_PROXY_SECRET_FILE"] = new_secret
    web_env = normalize_web_proxy_env(web_env_in, web_doc.get("ProgramArguments"), cfg)
    if web_env:
        web_doc["EnvironmentVariables"] = web_env
    target_dir = Path(realpath_str(str(cur_link)))
    if release_supports_web_proxy(target_dir) and not any(k in web_env for k in WEB_PROXY_FILE_ENV):
        raise MigrateError(
            "中止：current 指向的 release 有 3002 /api 轉接功能，但 Web plist 沒有轉接設定；照這樣換上去 tailnet 會 403、"
            "bootstrap 會 405。請加 --web-htpasswd-file 與 --web-proxy-secret-file（絕對路徑，不讀內容）後重跑 plists"
        )
    web_args = [
        node_bin,
        f"{cur_str}/scripts/local-preview-server.mjs",
        "serve",
        "--root",
        f"{cur_str}/dist",
        "--port",
        cfg["web_port"],
    ]
    # 一律只聽本機（cfg 只會是 127.0.0.1 或 ::1）
    web_args.extend(["--host", cfg["web_host"]])
    web_doc["ProgramArguments"] = web_args
    web_doc["WorkingDirectory"] = cur_str
    web_doc.pop("StartInterval", None)
    web_doc.pop("AbandonProcessGroup", None)
    web_doc["RunAtLoad"] = True
    web_doc["KeepAlive"] = True
    web_doc["ThrottleInterval"] = 30
    web_bytes = plistlib.dumps(web_doc, sort_keys=True)

    invalidate_receipts(backup_dir, steps=receipt_steps_from("plists"))

    report = merge_runtime_data(rt, paths, old_api_doc)
    atomic_write_bytes(api_plist, api_bytes, mode=api_mode)
    atomic_write_bytes(web_plist, web_bytes, mode=web_mode)

    lint_plist(api_plist, cfg["api_label"], rehearsal_rt=rehearsal_rt)
    lint_plist(web_plist, cfg["web_label"], rehearsal_rt=rehearsal_rt)
    write_receipt(
        backup_dir,
        "plists",
        {
            "ok": True,
            "mode": cfg["mode"],
            "api_plist": str(api_plist),
            "web_plist": str(web_plist),
            "removed_env_keys": removed_keys,
            **report,
            "set_env_keys": [
                "PORT", "EXPECTED_REPO_DIR", "LOAD_LOCAL_DOTENV",
                "STORAGE_DIVERGENCE_LOG_DIR", "TRADE_AUDIT_LOG_DIR", "PENDING_DECISIONS_PATH",
            ],
            "web_port": cfg["web_port"],
            "web_host": cfg["web_host"],
            "web_proxy_configured": any(k in web_env for k in WEB_PROXY_FILE_ENV),
        },
    )
    print(json.dumps({"ok": True, "step": "plists", "removed_env_keys": removed_keys}, ensure_ascii=False))
    return 0


def _bootout_and_wait(
    cfg: Dict[str, Any],
    wait_timeout_sec: int,
    *,
    timeout_hint: str = "請檢查服務狀態後依 §7 退回",
) -> None:
    lctl = cfg["launchctl_bin"]
    domain = cfg["launchd_domain"]
    api_target = f"{domain}/{cfg['api_label']}"
    web_target = f"{domain}/{cfg['web_label']}"
    run_cmd([lctl, "bootout", api_target], check=False)
    run_cmd([lctl, "bootout", web_target], check=False)

    api_port = int(cfg["api_port"])
    web_port = int(cfg["web_port"])
    deadline = time.monotonic() + max(1, wait_timeout_sec)
    while True:
        api_up = run_cmd([lctl, "print", api_target], check=False).returncode == 0
        web_up = run_cmd([lctl, "print", web_target], check=False).returncode == 0
        if not api_up and not web_up and not is_port_listening(api_port) and not is_port_listening(web_port):
            return
        if time.monotonic() >= deadline:
            raise MigrateError(f"bootout 等待逾時（{wait_timeout_sec} 秒內未卸完或埠未釋放）；{timeout_hint}")
        time.sleep(0.5)


def _bootstrap_both(cfg: Dict[str, Any], api_plist: Path, web_plist: Path) -> None:
    errors: List[str] = []
    for role, label, plist_path in (
        ("API", cfg["api_label"], api_plist),
        ("Web", cfg["web_label"], web_plist),
    ):
        proc = run_cmd(
            [cfg["launchctl_bin"], "bootstrap", cfg["launchd_domain"], str(plist_path)],
            check=False,
        )
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout or "").strip()[-400:]
            errors.append(f"{role} ({label}) bootstrap 失敗 (rc={proc.returncode})：{tail}")
    if errors:
        raise MigrateError("；".join(errors))


def cmd_reload(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    rt = Path(cfg["rt"])
    check_registry_pd_disabled(Path(cfg["cd_root"]))
    cur_link, rel_dir = require_current_points_to(rt, sha)
    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=True)
    assert backup_dir is not None
    load_receipt(backup_dir, "plists", cfg["mode"])

    la_dir = Path(cfg["launch_agents_dir"])
    api_plist = la_dir / f"{cfg['api_label']}.plist"
    web_plist = la_dir / f"{cfg['web_label']}.plist"
    rehearsal_rt = rehearsal_rt_for(cfg)
    lint_plist(api_plist, cfg["api_label"], rehearsal_rt=rehearsal_rt)
    web_doc = lint_plist(web_plist, cfg["web_label"], rehearsal_rt=rehearsal_rt)
    if cfg["mode"] == "prod":
        check_blackout_window(cfg, rel_dir, sha)
    # PD-31 的各項檢查之前先作廢自身與下游收據：這次 reload 只要在檢查或啟動中失敗，就不能留下舊的成功收據
    # 讓 seed-state 往下走（plist 結構錯與禁止窗屬於「沒開始」，維持原本不動收據）
    invalidate_receipts(backup_dir, steps=receipt_steps_from("reload"))
    validate_rehearsal_web_proxy(web_doc, cfg, "reload")
    require_web_loopback_plist(web_doc, "reload")
    needs_web_proxy = release_supports_web_proxy(rel_dir)
    probe_creds: Optional[Tuple[str, str]] = None
    if needs_web_proxy:
        # 停舊前：驗收帳密檔先備妥，並用目標版本與生效設定跑 check-auth（含驗收帳密比對、上游＝本次 API 埠）；
        # 任一失敗就中止、舊服務照跑
        probe_file = getattr(args, "web_probe_auth_file", None)
        probe_creds = load_web_probe_credentials(probe_file, cfg)
        check_web_proxy_before_stop(cfg, rel_dir, web_doc, probe_file)

    _bootout_and_wait(cfg, args.wait_timeout_sec, timeout_hint="請檢查服務狀態與埠佔用後依 §7 退回")
    _bootstrap_both(cfg, api_plist, web_plist)

    node_bin = str(Path(cfg["toolchain_bin"]) / "node")
    hc_proc = run_cmd(
        [
            node_bin,
            str(cur_link / "deploy" / "cd" / "pd-cd.mjs"),
            "healthcheck",
            "--release",
            str(rel_dir),
            "--sha",
            sha,
            "--link",
            str(cur_link),
            "--api-url",
            f"http://127.0.0.1:{cfg['api_port']}",
            "--web-url",
            f"http://127.0.0.1:{cfg['web_port']}",
        ]
    )
    # PD-31：目標 release 有 /api 轉接時，3002 必須真的開了轉接（匿名 bootstrap 回 401，不是 405）才算成功；
    # 回退到沒有轉接功能的舊版只做上面的靜態檢查。
    # 再經 3002 帶身分探測：上游版本對、代理密鑰對，才寫成功收據。
    if needs_web_proxy:
        wait_web_bootstrap_unauthorized(cfg["web_port"], 15.0)
        assert probe_creds is not None
        probe_web_proxy_identity(cfg["web_port"], sha, probe_creds, 15.0)
    addrs_checked, exempt, serve_checked = verify_web_loopback_only(cfg, "reload", allow_serve=needs_web_proxy)
    write_receipt(
        backup_dir,
        "reload",
        {
            "ok": True,
            "mode": cfg["mode"],
            "sha": sha,
            "web_proxy_checked": needs_web_proxy,
            "web_loopback_only_checked_addrs": addrs_checked,
            "web_tailnet_serve_exempt_addrs": exempt,
            "web_tailnet_serve_checked": serve_checked,
        },
    )
    print(hc_proc.stdout.strip())
    return 0


def cmd_seed_state(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    rt = Path(cfg["rt"])
    cd_root = Path(cfg["cd_root"])
    check_registry_pd_disabled(cd_root)
    cur_link, _ = require_current_points_to(rt, sha)
    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=True)
    assert backup_dir is not None
    load_receipt(backup_dir, "reload", cfg["mode"])

    state_path = cd_root / "state.json"
    with acquire_cd_lock(cd_root / "cd.lock"):
        if state_path.exists():
            if state_path.is_symlink():
                raise MigrateError(f"拒絕讀取符號連結 state.json：{state_path}")
            doc = json.loads(state_path.read_text(encoding="utf-8"))
        else:
            doc = {"schema": "jcv.cd-state/v1", "repos": {}, "components": {}}
        doc.setdefault("repos", {})
        doc.setdefault("components", {})

        repo_state = doc["repos"].setdefault(REPO_KEY, {})
        repo_state["last_completed_sha"] = sha
        repo_state.setdefault("ci_cache", {})
        repo_state.setdefault("blocked_shas", {})
        repo_state.setdefault("manual_gate_shas", {})

        comp_state = doc["components"].setdefault(COMPONENT_ID, {})
        comp_state["repo"] = REPO_KEY
        comp_state["current_sha"] = sha
        comp_state.setdefault("prev_sha", None)
        comp_state["consecutive_failures"] = 0
        comp_state["paused"] = False
        comp_state["pause_reason"] = None
        comp_state["paused_at_utc"] = None
        comp_state.setdefault("last_receipt", None)

        invalidate_receipts(backup_dir, steps=receipt_steps_from("seed-state"))
        atomic_write_json(state_path, doc, mode=0o600)

    saved = json.loads(state_path.read_text(encoding="utf-8"))
    got_repo_sha = saved.get("repos", {}).get(REPO_KEY, {}).get("last_completed_sha")
    got_comp = saved.get("components", {}).get(COMPONENT_ID, {})
    if got_repo_sha != sha or got_comp.get("current_sha") != sha or got_comp.get("repo") != REPO_KEY:
        raise MigrateError(f"state.json 回讀驗證失敗：last_completed_sha={got_repo_sha!r}, comp={got_comp!r}, expected={sha!r}")

    node_bin = str(Path(cfg["toolchain_bin"]) / "node")
    pf_proc = run_cmd(
        [
            node_bin,
            str(cur_link / "deploy" / "cd" / "pd-cd.mjs"),
            "preflight",
            "--runtime-root",
            str(rt),
            "--current-link",
            str(cur_link),
            "--prev-sha",
            sha,
        ]
    )
    write_receipt(backup_dir, "seed-state", {"ok": True, "mode": cfg["mode"], "sha": sha, "state_path": str(state_path)})
    print(pf_proc.stdout.strip())
    return 0


def _launchctl_pids(cfg: Dict[str, Any]) -> Tuple[str, str]:
    lctl = cfg["launchctl_bin"]
    domain = cfg["launchd_domain"]
    api_info = parse_launchctl_print(run_cmd([lctl, "print", f"{domain}/{cfg['api_label']}"]).stdout)
    web_info = parse_launchctl_print(run_cmd([lctl, "print", f"{domain}/{cfg['web_label']}"]).stdout)
    if api_info.get("state") != "running" or not api_info.get("pid"):
        raise MigrateError(f"API 服務未處於 running 狀態：{api_info}")
    if web_info.get("state") != "running" or not web_info.get("pid"):
        raise MigrateError(f"Web 服務未處於 running 狀態：{web_info}")
    return str(api_info["pid"]), str(web_info["pid"])


def cmd_drill_switch(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    rt = Path(cfg["rt"])
    cd_root = Path(cfg["cd_root"])
    check_registry_pd_disabled(cd_root)
    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=True)
    assert backup_dir is not None
    load_receipt(backup_dir, "seed-state", cfg["mode"])

    rel_v2 = rt / "releases" / sha
    if not rel_v2.is_dir() or rel_v2.is_symlink():
        raise MigrateError(f"演練目標 release 不存在：{rel_v2}")
    if cfg["mode"] == "prod":
        check_blackout_window(cfg, rel_v2, sha)

    invalidate_receipts(backup_dir, steps=receipt_steps_from("drill-switch"))

    pre_api_pid, pre_web_pid = _launchctl_pids(cfg)
    node_bin = str(Path(cfg["toolchain_bin"]) / "node")
    cur_link = rt / "current"

    run_cmd(
        [
            node_bin,
            str(rel_v2 / "deploy" / "cd" / "pd-cd.mjs"),
            "activate",
            "--target",
            str(rel_v2),
            "--link",
            str(cur_link),
            "--launchctl-bin",
            cfg["launchctl_bin"],
            "--launchd-domain",
            cfg["launchd_domain"],
            "--api-label",
            cfg["api_label"],
            "--web-label",
            cfg["web_label"],
        ]
    )
    hc_proc = run_cmd(
        [
            node_bin,
            str(cur_link / "deploy" / "cd" / "pd-cd.mjs"),
            "healthcheck",
            "--release",
            str(rel_v2),
            "--sha",
            sha,
            "--link",
            str(cur_link),
            "--api-url",
            f"http://127.0.0.1:{cfg['api_port']}",
            "--web-url",
            f"http://127.0.0.1:{cfg['web_port']}",
        ]
    )
    post_api_pid, post_web_pid = _launchctl_pids(cfg)
    write_receipt(
        backup_dir,
        "drill-switch",
        {
            "ok": True,
            "mode": cfg["mode"],
            "sha": sha,
            "pre_api_pid": pre_api_pid,
            "pre_web_pid": pre_web_pid,
            "post_api_pid": post_api_pid,
            "post_web_pid": post_web_pid,
        },
    )
    print(hc_proc.stdout.strip())
    return 0


def cmd_drill_reject(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    rt = Path(cfg["rt"])
    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=True)
    assert backup_dir is not None
    switch_receipt = load_receipt(backup_dir, "drill-switch", cfg["mode"])
    live_sha = validate_sha40(str(switch_receipt.get("sha") or ""), "receipt-drill-switch.sha")
    cur_link, rel_live = require_current_points_to(rt, live_sha)

    rel_expected = rt / "releases" / sha
    if not rel_expected.is_dir() or rel_expected.is_symlink():
        raise MigrateError(f"期望 release 不存在或為符號連結：{rel_expected}")
    if realpath_str(str(cur_link)) == realpath_str(str(rel_expected)):
        raise MigrateError(f"drill-reject 需要 current 指向不同版本，目前卻已指向 {sha}")

    pd_cd_script = cur_link / "deploy" / "cd" / "pd-cd.mjs"
    if not pd_cd_script.is_file() or pd_cd_script.is_symlink():
        raise MigrateError(f"找不到現行版本的 pd-cd.mjs：{pd_cd_script}")

    invalidate_receipts(backup_dir, steps=receipt_steps_from("drill-reject"))

    node_bin = str(Path(cfg["toolchain_bin"]) / "node")
    live_proc = run_cmd(
        [
            node_bin,
            str(pd_cd_script),
            "healthcheck",
            "--release",
            str(rel_live),
            "--sha",
            live_sha,
            "--link",
            str(cur_link),
            "--api-url",
            f"http://127.0.0.1:{cfg['api_port']}",
            "--web-url",
            f"http://127.0.0.1:{cfg['web_port']}",
            "--timeout-ms",
            str(max(args.timeout_ms, 5000)),
        ],
        check=False,
    )
    live_ok = False
    if live_proc.returncode == 0:
        out_lines = [ln.strip() for ln in (live_proc.stdout or "").splitlines() if ln.strip()]
        if out_lines:
            try:
                live_parsed = json.loads(out_lines[-1])
                live_ok = isinstance(live_parsed, dict) and live_parsed.get("ok") is True and live_parsed.get("sha") == live_sha
            except ValueError:
                live_ok = False
    if not live_ok:
        detail = (live_proc.stderr or live_proc.stdout or "").strip()[-400:]
        raise MigrateError(
            f"drill-reject 前置確認失敗：線上現行版本 ({live_sha}) 自己的 healthcheck 未通過，無法認定後續失敗是版本不符拒收：{detail}"
        )

    proc = run_cmd(
        [
            node_bin,
            str(pd_cd_script),
            "healthcheck",
            "--release",
            str(rel_expected),
            "--sha",
            sha,
            "--link",
            str(cur_link),
            "--api-url",
            f"http://127.0.0.1:{cfg['api_port']}",
            "--web-url",
            f"http://127.0.0.1:{cfg['web_port']}",
            "--timeout-ms",
            str(args.timeout_ms),
        ],
        check=False,
    )
    if proc.returncode == 0:
        raise MigrateError("預期 healthcheck 應失敗卻通過")

    reason = _verify_healthcheck_mismatch_rejection(proc.stderr, proc.stdout, sha, rel_expected)
    write_receipt(
        backup_dir,
        "drill-reject",
        {"ok": True, "mode": cfg["mode"], "rejected_sha": sha, "live_sha": live_sha, "rejection_reason": reason},
    )
    print("EXPECTED_HEALTHCHECK_REJECTED_OK")
    return 0


def cmd_rollback_to(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    rt = Path(cfg["rt"])
    rel_v1 = rt / "releases" / sha
    if not rel_v1.is_dir() or rel_v1.is_symlink():
        raise MigrateError(f"退回目標 release 不存在：{rel_v1}")

    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=True)
    assert backup_dir is not None
    load_receipt(backup_dir, "drill-reject", cfg["mode"])

    invalidate_receipts(backup_dir, steps=receipt_steps_from("rollback-to"))

    node_bin = str(Path(cfg["toolchain_bin"]) / "node")
    cur_link = rt / "current"
    run_cmd(
        [
            node_bin,
            str(rel_v1 / "deploy" / "cd" / "pd-cd.mjs"),
            "activate",
            "--target",
            str(rel_v1),
            "--link",
            str(cur_link),
            "--launchctl-bin",
            cfg["launchctl_bin"],
            "--launchd-domain",
            cfg["launchd_domain"],
            "--api-label",
            cfg["api_label"],
            "--web-label",
            cfg["web_label"],
        ]
    )
    hc_proc = run_cmd(
        [
            node_bin,
            str(cur_link / "deploy" / "cd" / "pd-cd.mjs"),
            "healthcheck",
            "--release",
            str(rel_v1),
            "--sha",
            sha,
            "--link",
            str(cur_link),
            "--api-url",
            f"http://127.0.0.1:{cfg['api_port']}",
            "--web-url",
            f"http://127.0.0.1:{cfg['web_port']}",
        ]
    )
    api_pid, web_pid = _launchctl_pids(cfg)
    write_receipt(backup_dir, "rollback-to", {"ok": True, "mode": cfg["mode"], "sha": sha, "api_pid": api_pid, "web_pid": web_pid})
    print(hc_proc.stdout.strip())
    return 0


def cmd_verify(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    rt = Path(cfg["rt"])
    _, rel_dir = require_current_points_to(rt, sha)
    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=True)
    assert backup_dir is not None
    load_receipt(backup_dir, "rollback-to", cfg["mode"])
    switch_receipt = load_receipt(backup_dir, "drill-switch", cfg["mode"])

    invalidate_receipts(backup_dir, steps=receipt_steps_from("verify"))

    status_api, healthz = http_get_json(f"http://127.0.0.1:{cfg['api_port']}/healthz")
    if (
        status_api != 200
        or healthz.get("ok") is not True
        or healthz.get("gitCommit") != sha
        or realpath_str(str(healthz.get("releasePath", ""))) != realpath_str(str(rel_dir))
    ):
        raise MigrateError(f"/healthz 外部驗收失敗：{healthz!r}")

    status_web, manifest = http_get_json(f"http://127.0.0.1:{cfg['web_port']}/release-manifest.json")
    if status_web != 200 or manifest.get("targetSha") != sha:
        raise MigrateError(f"/release-manifest.json 外部驗收失敗：{manifest!r}")

    api_pid_1, web_pid_1 = _launchctl_pids(cfg)
    if api_pid_1 == switch_receipt.get("pre_api_pid") or web_pid_1 == switch_receipt.get("pre_web_pid"):
        raise MigrateError(f"PID 未與換版前不同：api={api_pid_1}, web={web_pid_1}")

    if args.wait_sec > 0:
        time.sleep(args.wait_sec)

    api_pid_2, web_pid_2 = _launchctl_pids(cfg)
    if api_pid_2 != api_pid_1 or web_pid_2 != web_pid_1:
        raise MigrateError(f"等待 {args.wait_sec}s 後 PID 發生變動：({api_pid_1},{web_pid_1}) -> ({api_pid_2},{web_pid_2})")

    write_receipt(
        backup_dir,
        "verify",
        {
            "ok": True,
            "mode": cfg["mode"],
            "sha": sha,
            "api_pid": api_pid_2,
            "web_pid": web_pid_2,
            "wait_sec": args.wait_sec,
        },
    )
    print(json.dumps({"ok": True, "step": "verify", "sha": sha, "api_pid": api_pid_2, "web_pid": web_pid_2}, ensure_ascii=False))
    return 0


def cmd_archive_release(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    sha = validate_sha40(args.sha)
    rt = Path(cfg["rt"])
    check_registry_pd_disabled(Path(cfg["cd_root"]))
    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=True)
    assert backup_dir is not None
    verify_receipt = load_receipt(backup_dir, "verify", cfg["mode"])
    verified_sha = validate_sha40(str(verify_receipt.get("sha") or ""), "receipt-verify.sha")
    switch_receipt = load_receipt(backup_dir, "drill-switch", cfg["mode"])
    drill_sha = validate_sha40(str(switch_receipt.get("sha") or ""), "receipt-drill-switch.sha")
    if sha != drill_sha:
        raise MigrateError(
            f"中止：archive-release 版本 ({sha}) 與 drill-switch 收據版本 ({drill_sha}) 不符"
        )
    if sha == verified_sha:
        raise MigrateError(f"中止：拒絕封存 verify 通過的目標版本：{sha}")

    rel_dir = rt / "releases" / sha
    cur_link = rt / "current"
    if cur_link.is_symlink() and realpath_str(str(cur_link)) == realpath_str(str(rel_dir)):
        raise MigrateError(f"拒絕封存目前使用中的 release：{sha}")
    if not rel_dir.is_dir() or rel_dir.is_symlink():
        raise MigrateError(f"要移走的 release 不存在：{rel_dir}")

    archive_dest = rt / "archive" / sha
    archive_reused = False
    archive_identical = True
    moved_to = archive_dest
    if archive_dest.is_symlink() or (archive_dest.exists() and not archive_dest.is_dir()):
        raise MigrateError(f"archive 目的地非一般目錄，中止（不覆寫）：{archive_dest}")
    if archive_dest.is_dir():
        cd_puller = load_cd_puller(Path(cfg["cd_puller_dir"]))
        archive_identical = _verify_rearchive_compatible(rel_dir, archive_dest, sha, cd_puller)
        archive_reused = True
        stamp = utc_now().strftime("%Y%m%d-%H%M%S")
        moved_to = rt / "archive" / f"{sha}.rearchived-{stamp}-{secrets.token_hex(3)}"
        if moved_to.exists() or moved_to.is_symlink():
            raise MigrateError(f"rearchive 目的地已存在，中止（不覆寫）：{moved_to}")

    invalidate_receipts(backup_dir, steps=receipt_steps_from("archive-release"))
    (rt / "archive").mkdir(parents=True, exist_ok=True)
    shutil.move(str(rel_dir), str(moved_to))

    write_receipt(
        backup_dir,
        "archive-release",
        {
            "ok": True,
            "mode": cfg["mode"],
            "archived_sha": sha,
            "archive_path": str(archive_dest),
            "moved_to": str(moved_to),
            "archive_reused": archive_reused,
            "archive_identical": archive_identical,
        },
    )
    print(
        json.dumps(
            {
                "ok": True,
                "step": "archive-release",
                "sha": sha,
                "archive_path": str(archive_dest),
                "moved_to": str(moved_to),
                "archive_reused": archive_reused,
                "archive_identical": archive_identical,
            },
            ensure_ascii=False,
        )
    )
    return 0


def _set_registry_enabled(cd_root: Path, enabled: bool) -> None:
    reg_path = cd_root / "registry.json"
    with acquire_cd_lock(cd_root / "cd.lock"):
        doc = _load_registry_json(reg_path, for_restore=False)
        cur_mode = stat.S_IMODE(reg_path.stat().st_mode)
        found = False
        for repo_entry in doc.get("repos", []):
            if isinstance(repo_entry, dict) and repo_entry.get("repo") == REPO_KEY:
                repo_entry["enabled"] = enabled
                found = True
        if not found:
            raise MigrateError(f"registry.json 找不到 {REPO_KEY}")
        atomic_write_json(reg_path, doc, mode=cur_mode or 0o644)


def _ensure_registry_pd_disabled_for_restore(
    cd_root: Path,
    *,
    lock_wait_sec: int,
    skip_on_corrupt: bool = False,
) -> Tuple[bool, bool]:
    reg_path = cd_root / "registry.json"
    try:
        doc = _load_registry_json(reg_path, for_restore=True)
    except _CorruptRegistryError:
        if skip_on_corrupt:
            return False, True
        raise
    entries = [e for e in doc.get("repos", []) if isinstance(e, dict) and e.get("repo") == REPO_KEY]
    if not entries:
        raise MigrateError(f"registry.json 找不到 {REPO_KEY}")
    if not any(bool(e.get("enabled")) for e in entries):
        return False, False

    with acquire_cd_lock(cd_root / "cd.lock", wait_sec=float(lock_wait_sec)):
        try:
            locked_doc = _load_registry_json(reg_path, for_restore=True)
        except _CorruptRegistryError:
            if skip_on_corrupt:
                return False, True
            raise
        cur_mode = stat.S_IMODE(reg_path.stat().st_mode)
        changed = False
        found = False
        for repo_entry in locked_doc.get("repos", []):
            if isinstance(repo_entry, dict) and repo_entry.get("repo") == REPO_KEY:
                found = True
                if repo_entry.get("enabled"):
                    repo_entry["enabled"] = False
                    changed = True
        if not found:
            raise MigrateError(f"registry.json 找不到 {REPO_KEY}")
        if changed:
            atomic_write_json(reg_path, locked_doc, mode=cur_mode or 0o644)
        return changed, False


def cmd_registry(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    rt = Path(cfg["rt"])
    cd_root = Path(cfg["cd_root"])
    enable = bool(args.enable)
    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=enable)

    if enable:
        assert backup_dir is not None
        verify_receipt = load_receipt(backup_dir, "verify", cfg["mode"])
        verified_sha = validate_sha40(str(verify_receipt.get("sha") or ""), "receipt-verify.sha")
        arch_receipt = load_receipt(backup_dir, "archive-release", cfg["mode"])
        archived_sha = str(arch_receipt.get("archived_sha") or "")
        if not archived_sha or (rt / "releases" / archived_sha).exists():
            raise MigrateError(f"啟用 registry 前演練版本必須已移出 releases/：{archived_sha}")
        if not (rt / "archive" / archived_sha).is_dir():
            raise MigrateError(f"演練版本尚未封存至 archive/：{archived_sha}")
        if archived_sha == verified_sha:
            raise MigrateError(f"演練封存版本與 verify 目標版本不可相同：{verified_sha}")

        _, rel_verified = require_current_points_to(rt, verified_sha)

        la_dir = Path(cfg["launch_agents_dir"])
        api_plist = la_dir / f"{cfg['api_label']}.plist"
        web_plist = la_dir / f"{cfg['web_label']}.plist"
        rehearsal_rt = rehearsal_rt_for(cfg)
        api_doc = lint_plist(api_plist, cfg["api_label"], rehearsal_rt=rehearsal_rt)
        web_doc = lint_plist(web_plist, cfg["web_label"], rehearsal_rt=rehearsal_rt)
        if not _plist_migrated_to_current(api_doc, rt, is_api=True):
            raise MigrateError(f"啟用 registry 拒絕：API plist 尚未指向 current ({rt / 'current'})")
        if not _plist_migrated_to_current(web_doc, rt, is_api=False):
            raise MigrateError(f"啟用 registry 拒絕：Web plist 尚未指向 current ({rt / 'current'})")

        st_api, healthz = http_get_json(f"http://127.0.0.1:{cfg['api_port']}/healthz")
        if (
            st_api != 200
            or not isinstance(healthz, dict)
            or healthz.get("ok") is not True
            or healthz.get("gitCommit") != verified_sha
            or realpath_str(str(healthz.get("releasePath") or "")) != realpath_str(str(rel_verified))
        ):
            raise MigrateError(
                f"啟用 registry 拒絕：線上 /healthz 與 verify SHA ({verified_sha}) 不符：{healthz!r}"
            )

        state_path = cd_root / "state.json"
        if not state_path.is_file() or state_path.is_symlink():
            raise MigrateError(f"啟用 registry 拒絕：找不到 state.json：{state_path}")
        state_doc = json.loads(state_path.read_text(encoding="utf-8"))
        got_repo_sha = state_doc.get("repos", {}).get(REPO_KEY, {}).get("last_completed_sha")
        got_comp_sha = state_doc.get("components", {}).get(COMPONENT_ID, {}).get("current_sha")
        if got_repo_sha != verified_sha or got_comp_sha != verified_sha:
            raise MigrateError(
                f"啟用 registry 拒絕：state.json SHA ({got_repo_sha!r}, {got_comp_sha!r}) 與 verify ({verified_sha}) 不符"
            )

    _set_registry_enabled(cd_root, enable)
    step_name = "registry-enable" if enable else "registry-disable"
    if backup_dir is not None and backup_dir.is_dir():
        write_receipt(backup_dir, step_name, {"ok": True, "mode": cfg["mode"], "enabled": enable})
    print(json.dumps({"ok": True, "step": "registry", "enabled": enable}, ensure_ascii=False))
    return 0


def cmd_dry_run(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    cd_root = Path(cfg["cd_root"])
    reg_path = cd_root / "registry.json"
    if not reg_path.is_file():
        raise MigrateError(f"找不到 registry.json：{reg_path}")
    cd_puller_py = Path(cfg["cd_puller_dir"]) / "cd_puller.py"
    if not cd_puller_py.is_file():
        raise MigrateError(f"找不到 cd_puller.py：{cd_puller_py}")

    proc = run_cmd([sys.executable, "-IB", str(cd_puller_py), "run", "--registry", str(reg_path), "--dry-run"])
    try:
        parsed = json.loads(proc.stdout.strip().splitlines()[-1])
    except (IndexError, ValueError) as exc:
        raise MigrateError(f"cd_puller --dry-run 輸出無法解析：{exc}") from None
    if parsed.get("ok") is not True:
        raise MigrateError(f"cd_puller --dry-run 失敗：{parsed}")

    repos = parsed.get("repos")
    if not isinstance(repos, list):
        raise MigrateError(f"cd_puller --dry-run 輸出缺少 repos 清單：{parsed}")
    pd_entry = next((r for r in repos if isinstance(r, dict) and r.get("repo") == REPO_KEY), None)
    if pd_entry is None:
        raise MigrateError(
            f"dry-run 報告中找不到 {REPO_KEY}（可能 registry.json 仍停用或未納入檢查）：{parsed}"
        )
    status = pd_entry.get("status")
    target_sha = pd_entry.get("sha")
    if status == "WOULD_DEPLOY":
        raise MigrateError(
            f"dry-run 結果為 WOULD_DEPLOY（目標 SHA={target_sha}），表示線上版本與基準尚未對齊，中止：{pd_entry}"
        )
    if status != "NO_CHANGE":
        raise MigrateError(
            f"dry-run 狀態非 NO_CHANGE：{REPO_KEY} status={status!r} sha={target_sha!r} detail={pd_entry.get('detail')!r}"
        )

    backup_dir = resolve_backup_dir(cfg, args.backup_dir, required=False)
    if backup_dir is not None and backup_dir.is_dir():
        write_receipt(backup_dir, "dry-run", {"ok": True, "mode": cfg["mode"], "dry_run_result": parsed})
    print(proc.stdout.strip())
    return 0


def cmd_restore(cfg: Dict[str, Any], args: argparse.Namespace) -> int:
    backup_dir = validate_backup_dir(cfg, Path(args.backup_dir), source="--backup-dir")
    old_sha = str(args.old_sha or "").strip()
    if not old_sha or "/" in old_sha or ".." in old_sha or old_sha.startswith("<"):
        raise MigrateError(f"無效的 --old-sha：{args.old_sha!r}")

    backup_receipt = load_receipt(backup_dir, "backup", cfg["mode"])

    api_before = backup_dir / f"{cfg['api_label']}.plist.before"
    web_before = backup_dir / f"{cfg['web_label']}.plist.before"
    if not api_before.is_file() or not web_before.is_file():
        raise MigrateError(f"備份目錄缺少還原用 plist：{api_before} 或 {web_before}")

    rehearsal_rt = rehearsal_rt_for(cfg)
    api_before_doc = lint_plist(api_before, cfg["api_label"], rehearsal_rt=rehearsal_rt)
    web_before_doc = lint_plist(web_before, cfg["web_label"], rehearsal_rt=rehearsal_rt)
    validate_rehearsal_web_proxy(web_before_doc, cfg, "restore")

    rt = Path(cfg["rt"])
    validate_restore_old_sha(old_sha, backup_receipt, api_before_doc, web_before_doc, rt)
    # PD-31 第 5 輪：退回的 3002 一律只聽本機（舊版 server 可能沒有帳密能力）；在動任何東西之前決定好
    web_host_forced = force_web_loopback_host(web_before_doc)
    web_restore_bytes = (
        plistlib.dumps(web_before_doc, sort_keys=True) if web_host_forced else web_before.read_bytes()
    )

    la_dir = Path(cfg["launch_agents_dir"])
    api_plist = la_dir / f"{cfg['api_label']}.plist"
    web_plist = la_dir / f"{cfg['web_label']}.plist"
    # On live disk plists may be corrupted; only refuse symlinks/non-regular files so restore never gets blocked by broken plist contents.
    for live_p in (api_plist, web_plist):
        if live_p.is_symlink() or (live_p.exists() and not live_p.is_file()):
            raise MigrateError(f"拒絕覆寫非一般檔案或符號連結 plist：{live_p}")

    cd_root = Path(cfg["cd_root"])
    skip_registry_update_flag = bool(getattr(args, "skip_registry_update", False))
    _, skipped_registry_update = _ensure_registry_pd_disabled_for_restore(
        cd_root,
        lock_wait_sec=args.lock_wait_sec,
        skip_on_corrupt=skip_registry_update_flag,
    )

    restore_dest = rt / "releases" / old_sha
    archive_src = rt / "archive" / old_sha
    quarantined_release: Optional[str] = None
    if restore_dest.is_symlink() or (restore_dest.exists() and not restore_dest.is_dir()):
        raise MigrateError(f"releases 目標非一般目錄，中止（不覆寫）：{restore_dest}")
    if restore_dest.is_dir():
        if archive_src.is_symlink():
            raise MigrateError(f"archive 來源為符號連結，中止：{archive_src}")
        if archive_src.is_dir():
            try:
                verify_trees_equal(archive_src, restore_dest)
            except MigrateError as exc:
                if not args.quarantine_drifted_release:
                    raise MigrateError(
                        f"releases/{old_sha} 與 archive/{old_sha} 內容不一致（{exc}）。請先執行 `diff -rq {archive_src} {restore_dest}` 確認差異，或加上 `--quarantine-drifted-release` 重新執行 restore，將漂移目錄移往 archive/ 保留後還原"
                    ) from None
                quarantine_name = f"{old_sha}.drifted-{datetime.now().strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}"
                quarantine_dest = rt / "archive" / quarantine_name
                if quarantine_dest.exists() or quarantine_dest.is_symlink():
                    raise MigrateError(f"隔離保留目錄已存在：{quarantine_dest}") from None
                os.rename(str(restore_dest), str(quarantine_dest))
                quarantined_release = str(quarantine_dest)
                safe_copy_dir_atomic(archive_src, restore_dest, f".{old_sha}.restore.")
    else:
        safe_copy_dir_atomic(archive_src, restore_dest, f".{old_sha}.restore.")

    invalidate_receipts(backup_dir, keep_only_backup=True)

    # 依還原版本能力：有 3002 轉接功能且備份 plist 有轉接設定 → 停舊前先核對驗收帳密、帳密檔、上游埠
    restore_proxy_capable = release_supports_web_proxy(restore_dest)
    web_env_before, web_flags_before = web_proxy_settings(web_before_doc)
    restore_proxy_configured = bool(web_env_before or web_flags_before)
    restore_probe_creds: Optional[Tuple[str, str]] = None
    if restore_proxy_capable and restore_proxy_configured:
        probe_file = getattr(args, "web_probe_auth_file", None)
        restore_probe_creds = load_web_probe_credentials(probe_file, cfg, step="restore")
        check_web_proxy_before_stop(cfg, restore_dest, web_before_doc, probe_file, step="restore")

    api_mode = stat.S_IMODE(api_plist.stat().st_mode) if api_plist.is_file() else stat.S_IMODE(api_before.stat().st_mode)
    web_mode = stat.S_IMODE(web_plist.stat().st_mode) if web_plist.is_file() else stat.S_IMODE(web_before.stat().st_mode)
    atomic_write_bytes(api_plist, api_before.read_bytes(), mode=api_mode)
    atomic_write_bytes(web_plist, web_restore_bytes, mode=web_mode)
    lint_plist(api_plist, cfg["api_label"], rehearsal_rt=rehearsal_rt)
    require_web_loopback_plist(lint_plist(web_plist, cfg["web_label"], rehearsal_rt=rehearsal_rt), "restore")

    bootout_timeout_sec = int(getattr(args, "bootout_timeout_sec", 30))
    ready_timeout_sec = int(getattr(args, "ready_timeout_sec", 90))
    _bootout_and_wait(
        cfg,
        bootout_timeout_sec,
        timeout_hint="舊版 plist 已寫回磁碟且可安全重跑 restore；請檢查 launchctl print、API/Web log 與埠佔用後重試",
    )
    _bootstrap_both(cfg, api_plist, web_plist)

    api_port = int(cfg["api_port"])
    web_port = int(cfg["web_port"])
    deadline = time.monotonic() + max(1, ready_timeout_sec)
    healthz: Any = None
    while True:
        if is_port_listening(api_port) and is_port_listening(web_port):
            try:
                st_api, hz = http_get_json(f"http://127.0.0.1:{api_port}/healthz", timeout=2.0)
                st_web = http_get_status(f"http://127.0.0.1:{web_port}/", timeout=2.0)
                if st_api == 200 and st_web == 200 and hz.get("gitCommit") == old_sha:
                    healthz = hz
                    break
            except Exception:
                pass
        if time.monotonic() >= deadline:
            raise MigrateError(
                f"退回後服務啟動逾時（{ready_timeout_sec} 秒內未就緒）；舊版 plist 與 release 已留在磁碟，可安全重跑 restore。請檢查 launchctl print {cfg['launchd_domain']}/{cfg['api_label']} 與 {cfg['web_label']}、兩支服務 stdout/stderr log 及埠 {api_port}/{web_port} 佔用狀態"
            )
        time.sleep(0.5)

    # 依還原版本能力驗收 3002：有轉接設定 → 匿名 401＋經 3002 帶身分（版本＝old_sha、密鑰對）；
    # 沒有轉接設定（含 PD-31 以前的版本）→ 只聽本機的純靜態，下面的監聽與轉發檢查就是它的驗收
    if restore_probe_creds is not None:
        wait_web_bootstrap_unauthorized(cfg["web_port"], 15.0, step="restore")
        probe_web_proxy_identity(cfg["web_port"], old_sha, restore_probe_creds, 15.0, step="restore")
    addrs_checked, exempt, serve_checked = verify_web_loopback_only(
        cfg, "restore", allow_serve=restore_probe_creds is not None
    )

    restore_payload: Dict[str, Any] = {
        "ok": True,
        "mode": cfg["mode"],
        "old_sha": old_sha,
        "restored_release": str(restore_dest),
        "skip_registry_update": skipped_registry_update,
        "web_host_forced_loopback": web_host_forced,
        "web_proxy_checked": restore_probe_creds is not None,
        "web_proxy_configured": restore_proxy_configured,
        "web_loopback_only_checked_addrs": addrs_checked,
        "web_tailnet_serve_exempt_addrs": exempt,
        "web_tailnet_serve_checked": serve_checked,
    }
    if quarantined_release:
        restore_payload["quarantined_release"] = quarantined_release
    write_receipt(backup_dir, "restore", restore_payload)
    print(json.dumps({"ok": True, "step": "restore", "old_sha": old_sha, "healthz": healthz}, ensure_ascii=False))
    return 0


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--i-have-owner-consent", dest="consent_sub", action="store_true", default=False)
    common.add_argument("--backup-dir", dest="backup_dir_sub", default=None)

    parser = argparse.ArgumentParser(description="PD 拉取式 CD 遷移工具（CD-5e）")
    parser.add_argument("--i-have-owner-consent", dest="consent_top", action="store_true", default=False)
    parser.add_argument("--backup-dir", dest="backup_dir_top", default=None)
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("backup", parents=[common], help="§1 封存現行 plist、狀態與舊版 release")

    p_mirror = sub.add_parser("mirror", parents=[common], help="§2.1 建立／更新公開庫 bare mirror")
    p_mirror.add_argument("--sha", required=True)
    p_mirror.add_argument("--branch", default=DEFAULT_BRANCH)

    p_warm = sub.add_parser("warm-cache", parents=[common], help="§2.2 預熱 SSD npm 快取")
    p_warm.add_argument("--sha", required=True)

    p_build = sub.add_parser("build", parents=[common], help="§3 / §6.1 打包並驗證不可變 release")
    p_build.add_argument("--sha", required=True)
    p_build.add_argument("--check-registry-disabled", action="store_true", default=False)

    p_link = sub.add_parser("link", parents=[common], help="§3 驗證後原子切換 current symlink")
    p_link.add_argument("--sha", required=True)
    p_link.add_argument("--verify-script", default=None)

    p_plists = sub.add_parser("plists", parents=[common], help="§4.1 改寫兩支 plist 指到 current 並移除三鍵")
    p_plists.add_argument(
        "--web-htpasswd-file",
        default=None,
        help="PD-31：補上／更換 3002 轉接用 htpasswd 的絕對路徑（寫進 Web plist 環境變數；不讀內容）；須與 --web-proxy-secret-file 一起給",
    )
    p_plists.add_argument(
        "--web-proxy-secret-file",
        default=None,
        help="PD-31：補上／更換 3002 轉接用代理密鑰檔的絕對路徑（寫進 Web plist 環境變數；不讀內容）",
    )

    p_reload = sub.add_parser("reload", parents=[common], help="§4.2 bootout/bootstrap 並執行 healthcheck")
    p_reload.add_argument("--sha", required=True)
    p_reload.add_argument("--wait-timeout-sec", type=int, default=30)
    p_reload.add_argument(
        "--web-probe-auth-file",
        default=None,
        help="PD-31：目標 release 有 3002 轉接時必填；單行 帳號:密碼、0600 的絕對路徑，供停舊前檢查與帶身分驗收（內容不印出）",
    )

    p_seed = sub.add_parser("seed-state", parents=[common], help="§5 持鎖雙寫 state.json 並跑 preflight")
    p_seed.add_argument("--sha", required=True)

    p_sw = sub.add_parser("drill-switch", parents=[common], help="§6.2 切換演練版並記錄前後 PID")
    p_sw.add_argument("--sha", required=True)

    p_rej = sub.add_parser("drill-reject", parents=[common], help="§6.3 驗證不符 SHA 的 healthcheck 會拒收")
    p_rej.add_argument("--sha", required=True)
    p_rej.add_argument("--timeout-ms", type=int, default=2000)

    p_rb = sub.add_parser("rollback-to", parents=[common], help="§6.4 演練還原回 V1")
    p_rb.add_argument("--sha", required=True)

    p_ver = sub.add_parser("verify", parents=[common], help="§6.5 外部驗收含 PID 變更與等待重查")
    p_ver.add_argument("--sha", required=True)
    p_ver.add_argument("--wait-sec", type=int, default=60)

    p_arch = sub.add_parser("archive-release", parents=[common], help="§6.6 將演練版從 releases/ 移至 archive/")
    p_arch.add_argument("--sha", required=True)

    p_reg = sub.add_parser("registry", parents=[common], help="§6.6 / §7 持鎖切換 registry.json enabled")
    grp = p_reg.add_mutually_exclusive_group(required=True)
    grp.add_argument("--enable", action="store_true")
    grp.add_argument("--disable", action="store_true")

    sub.add_parser("dry-run", parents=[common], help="§6.6 執行 cd_puller.py --dry-run")

    p_res = sub.add_parser("restore", parents=[common], help="§7 緊急退回舊版 release 與 plist")
    p_res.add_argument("--old-sha", required=True)
    p_res.add_argument("--bootout-timeout-sec", "--wait-timeout-sec", dest="bootout_timeout_sec", type=int, default=30)
    p_res.add_argument("--ready-timeout-sec", type=int, default=90)
    p_res.add_argument("--lock-wait-sec", type=int, default=120)
    p_res.add_argument("--quarantine-drifted-release", action="store_true", default=False)
    p_res.add_argument("--skip-registry-update", action="store_true", default=False)
    p_res.add_argument(
        "--web-probe-auth-file",
        default=None,
        help="PD-31：還原的 release 有 3002 轉接且備份 plist 有轉接設定時必填；同 reload（單行 帳號:密碼、0600 的絕對路徑）",
    )

    return parser


HANDLERS = {
    "backup": cmd_backup,
    "mirror": cmd_mirror,
    "warm-cache": cmd_warm_cache,
    "build": cmd_build,
    "link": cmd_link,
    "plists": cmd_plists,
    "reload": cmd_reload,
    "seed-state": cmd_seed_state,
    "drill-switch": cmd_drill_switch,
    "drill-reject": cmd_drill_reject,
    "rollback-to": cmd_rollback_to,
    "verify": cmd_verify,
    "archive-release": cmd_archive_release,
    "registry": cmd_registry,
    "dry-run": cmd_dry_run,
    "restore": cmd_restore,
}


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    args.backup_dir = args.backup_dir_sub or args.backup_dir_top
    if args.command == "restore" and not args.backup_dir:
        parser.error("restore 需要 --backup-dir")
    has_consent = bool(args.consent_top or args.consent_sub)

    try:
        cfg = validate_runtime_config(has_owner_consent=has_consent)
        if args.backup_dir:
            validate_backup_dir(cfg, Path(args.backup_dir), source="--backup-dir")
        print_banner(cfg)
        handler = HANDLERS[args.command]
        return handler(cfg, args)
    except MigrateError as exc:
        print(str(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
