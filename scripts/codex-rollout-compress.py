#!/usr/bin/env python3
"""Cold Codex rollout compression — dry-run inventory only (S2, locked 2026-10-03).

Spec: .tmp/conversation-bloat/discussion.md, S2 locked by Codex R6 and Claude R6.
The official `local_thread_store_compression` worker is not used here: it does not
exclude rollouts that other rollouts read by byte offset (`history_base`), and
reading a compressed file decodes it whole to a temp file. This runner keeps such
bases plain and recompresses with a long window (`zstd --long=27`).

This version implements only the dry-run phase (S2 step 7 / B5):
- reads each rollout's first line, stat, and one lsof snapshot;
- never takes the official maintenance lock and never creates or modifies
  anything under CODEX_HOME;
- writes its report to an output directory outside CODEX_HOME.
`--apply` is refused: it needs the isolated consumer gates (S2 step 6) and the
owner's explicit consent for the first real-home run.

Candidate rule: mtime at least --min-age-days old, not open per lsof, not the
target of any rollout's history_base (resolved by physical rollout id from the
file name), and unchanged while its first line was read. Any unreadable first
line or unresolved history_base fails the whole run closed (exit 3).
"""

import argparse
import datetime
import json
import os
import subprocess
import sys
from pathlib import Path

ROOTS = ("sessions", "archived_sessions")
EXIT_REFUSED = 2
EXIT_FAIL_CLOSED = 3


def physical_rollout_id(path):
    """rollout-<YYYY-MM-DDTHH-MM-SS>-<id>.jsonl; revert files are <thread>_<rollout>."""
    stem = path.name.removeprefix("rollout-").removesuffix(".jsonl")
    return stem[20:].split("_")[-1]


def read_first_line(path):
    before = path.stat()
    with path.open("rb") as stream:
        first = stream.readline()
    after = path.stat()
    obj = json.loads(first)
    if obj.get("type") != "session_meta" or not isinstance(obj.get("payload"), dict):
        raise ValueError("first line is not session_meta")
    stable = (before.st_size, before.st_mtime_ns, before.st_ino) == (after.st_size, after.st_mtime_ns, after.st_ino)
    return obj["payload"], after, stable


def lsof_open_paths(candidates, lsof_cmd=("lsof", "-nP", "-Ffn")):
    """Only rollout paths are retained; other processes' paths are discarded."""
    result = subprocess.run(list(lsof_cmd), capture_output=True, text=True)
    return {line[1:] for line in result.stdout.splitlines() if line.startswith("n") and line[1:] in candidates}


def inventory(codex_home, *, now, min_age_days, open_paths_fn=lsof_open_paths):
    rows, errors = [], []
    for root in ROOTS:
        for path in sorted((codex_home / root).rglob("rollout-*.jsonl")):
            try:
                meta, stat, stable = read_first_line(path)
            except Exception as error:  # noqa: BLE001 — any unreadable first line fails closed
                errors.append({"path": str(path), "error": type(error).__name__})
                continue
            rows.append({
                "path": str(path), "store": root, "id": meta.get("id"),
                "rollout_id": physical_rollout_id(path),
                "history_base": meta.get("history_base"),
                "bytes": stat.st_size, "mtime_ns": stat.st_mtime_ns,
                "age_ok": now.timestamp() - stat.st_mtime >= min_age_days * 86400,
                "stable": stable,
            })
    by_rollout = {}
    for row in rows:
        by_rollout.setdefault(row["rollout_id"], []).append(row["path"])
    referenced, unresolved = set(), []
    for row in rows:
        base = row["history_base"]
        if not base:
            continue
        target = base.get("thread_id") if isinstance(base, dict) else None
        matches = by_rollout.get(target, [])
        if len(matches) == 1:
            referenced.add(matches[0])
        else:
            unresolved.append({"path": row["path"], "target_rollout_id": target, "matches": matches})
    open_paths = open_paths_fn({row["path"] for row in rows})
    for row in rows:
        row["open"] = row["path"] in open_paths
        row["history_base_target"] = row["path"] in referenced
        row["candidate"] = row["age_ok"] and row["stable"] and not row["open"] and not row["history_base_target"]
    compressed = sorted(str(path) for root in ROOTS for path in (codex_home / root).rglob("rollout-*.jsonl.zst"))
    return rows, errors, unresolved, compressed


def is_within(child, parent):
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def main(argv=None, *, now=None, open_paths_fn=lsof_open_paths):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--codex-home", type=Path, default=Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")))
    parser.add_argument("--out-dir", type=Path, required=True, help="report directory; must be outside CODEX_HOME")
    parser.add_argument("--min-age-days", type=float, default=7)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args(argv)
    if args.apply:
        print("REFUSED: --apply 尚未實作；需先通過 S2 第 6 步隔離驗收，且第一次真 home apply 要本人當次同意", file=sys.stderr)
        return EXIT_REFUSED
    if is_within(args.out_dir, args.codex_home):
        print(f"REFUSED: --out-dir 不得在 CODEX_HOME 內（dry-run 不寫 home）：{args.out_dir}", file=sys.stderr)
        return EXIT_REFUSED
    now = now or datetime.datetime.now(datetime.timezone.utc)
    rows, errors, unresolved, compressed = inventory(
        args.codex_home, now=now, min_age_days=args.min_age_days, open_paths_fn=open_paths_fn)
    candidates = [row for row in rows if row["candidate"]]
    status = "FAIL_CLOSED" if errors or unresolved else "DRY_RUN"
    report = {
        "schema": "codex-rollout-compress-dry-run/v1",
        "status": status,
        "observed_at": now.isoformat(),
        "codex_home": str(args.codex_home),
        "min_age_days": args.min_age_days,
        "maintenance_lock": "not taken (dry-run); snapshot may be stale — apply must re-inventory under the lock",
        "unknown_compressed_siblings": compressed,
        "apply_would_stop_on_unknown_zst": bool(compressed),
        "errors": errors,
        "unresolved_history_bases": unresolved,
        "totals": {
            "rollouts": len(rows),
            "logical_bytes": sum(row["bytes"] for row in rows),
            "history_base_targets": sum(row["history_base_target"] for row in rows),
            "open": sum(row["open"] for row in rows),
            "candidates": len(candidates),
            "candidate_logical_bytes": sum(row["bytes"] for row in candidates),
        },
        "candidates": [{"path": row["path"], "bytes": row["bytes"]} for row in candidates],
        "limitations": "Logical bytes are not reclaimable space. A dry-run candidate list is not an apply list.",
    }
    args.out_dir.mkdir(parents=True, exist_ok=True)
    out = args.out_dir / "dry-run-report.json"
    tmp = out.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, out)
    print(json.dumps({"status": status, "report": str(out), **report["totals"]}, ensure_ascii=False))
    return EXIT_FAIL_CLOSED if status == "FAIL_CLOSED" else 0


if __name__ == "__main__":
    sys.exit(main())
