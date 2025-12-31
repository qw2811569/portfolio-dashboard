#!/usr/bin/env python3
"""Small, read-only disk-pressure sampler for the local Mac.

The only writes are its own observation records under ~/Library/Logs. It never
deletes or compacts another application's files.
"""

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
DATA = Path.home() / "Library" / "Logs" / "jiucai-disk-watch"
LEGACY_DATA = ROOT / ".tmp" / "disk-samples"
STATE = DATA / "latest.json"
LOG = DATA / "samples.jsonl"
GIB = 1024 ** 3
LOW_BYTES = 20 * GIB
DROP_BYTES = 2 * GIB
SESSION_GROWTH_BYTES = GIB
TRACKED_BYTES = (
    "codex_sessions_bytes", "claude_vm_bytes", "claude_diff_bytes",
    "claude_projects_bytes", "claude_app_cache_bytes", "chrome_cache_bytes",
    "vscode_agent_cache_bytes",
    "workspace_tmp_bytes", "huggingface_cache_bytes",
    "codex_runtime_cache_bytes", "notion_update_cache_bytes",
    "podcast_raw_bytes", "codex_thread_index_bytes",
    "vscode_extensions_bytes", "claude_cli_versions_bytes",
    "private_tmp_bytes",
)


def allocated_bytes(path):
    """Count allocated blocks, without following symlinks or reading contents."""
    try:
        info = path.lstat()
    except OSError:
        return 0
    if path.is_symlink():
        return 0
    if not path.is_dir():
        return info.st_blocks * 512
    total = info.st_blocks * 512
    try:
        with os.scandir(path) as entries:
            for entry in entries:
                total += allocated_bytes(Path(entry.path))
    except OSError:
        # A transiently removed or protected cache must not suppress the
        # filesystem-wide free-space alert.
        pass
    return total


def sample(now=None):
    now = now or datetime.now(timezone.utc)
    volume = os.statvfs("/System/Volumes/Data")
    home = Path.home()
    return {
        "at_utc": now.isoformat(timespec="seconds"),
        "free_bytes": volume.f_bavail * volume.f_frsize,
        "codex_sessions_bytes": allocated_bytes(home / ".codex/sessions"),
        "claude_vm_bytes": allocated_bytes(home / "Library/Application Support/Claude/vm_bundles"),
        "claude_diff_bytes": allocated_bytes(Path("/private/tmp/claude-501/bash-edit-diff")),
        "claude_projects_bytes": allocated_bytes(home / ".claude/projects"),
        "claude_app_cache_bytes": allocated_bytes(home / "Library/Application Support/Claude/Cache"),
        "chrome_cache_bytes": allocated_bytes(home / "Library/Caches/Google/Chrome"),
        "vscode_agent_cache_bytes": allocated_bytes(home / "Library/Application Support/Code/agent-host/sdk-cache"),
        "workspace_tmp_bytes": allocated_bytes(ROOT / ".tmp"),
        "huggingface_cache_bytes": allocated_bytes(home / ".cache/huggingface"),
        "codex_runtime_cache_bytes": allocated_bytes(home / ".cache/codex-runtimes"),
        "notion_update_cache_bytes": allocated_bytes(home / "Library/Caches/notion.id.ShipIt")
        + allocated_bytes(home / "Library/Caches/notion-updater"),
        "podcast_raw_bytes": allocated_bytes(ROOT / "docs/self-media/podcast/data/raw"),
        "codex_thread_index_bytes": allocated_bytes(home / ".codex/thread_history_1.sqlite"),
        "vscode_extensions_bytes": allocated_bytes(home / ".vscode-server/extensions"),
        "claude_cli_versions_bytes": allocated_bytes(home / ".local/share/claude/versions"),
        "private_tmp_bytes": allocated_bytes(Path("/private/tmp")),
    }


def usable_bytes(value):
    return isinstance(value, int) and not isinstance(value, bool)


def usable_sample(row):
    """Only rows whose timestamp and free space the alert/trend math can read."""
    if not isinstance(row, dict):
        return False
    at_utc, free = row.get("at_utc"), row.get("free_bytes")
    if not isinstance(at_utc, str) or not usable_bytes(free):
        return False
    try:
        return datetime.fromisoformat(at_utc).tzinfo is not None
    except ValueError:
        return False


def read_history():
    """Keep the existing temporary samples visible while the stable log warms up.

    A full disk or an interrupted append can leave a truncated line. Such a line
    is skipped and reported by location; it must never block the free-space alert.
    Returns (usable rows, skipped locations).
    """
    rows, skipped = [], []
    for path in (LEGACY_DATA / "samples.jsonl", LOG):
        if not path.exists():
            continue
        try:
            lines = path.read_text().splitlines()
        except (OSError, UnicodeDecodeError):
            skipped.append(f"{path}: unreadable")
            continue
        for number, line in enumerate(lines, 1):
            if not line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                row = None
            if usable_sample(row):
                rows.append(row)
            else:
                skipped.append(f"{path}:{number}")
    return rows, skipped


def read_previous():
    """The last state only dedupes alerts, so a damaged file falls back to alerting."""
    path = STATE if STATE.exists() else LEGACY_DATA / "latest.json"
    if not path.exists():
        return None, None
    try:
        row = json.loads(path.read_text())
    except (OSError, UnicodeDecodeError, ValueError):
        return None, f"{path}: unreadable"
    if not usable_sample(row):
        return None, f"{path}: unusable"
    return row, None


def append_sample(row):
    """Start on a fresh line even if a previous append was cut off mid-record."""
    with LOG.open("ab+") as output:
        end = output.seek(0, os.SEEK_END)
        if end:
            output.seek(end - 1)
            if output.read(1) != b"\n":
                output.write(b"\n")
        output.write((json.dumps(row, ensure_ascii=False) + "\n").encode())


def alert_reason(current, previous, growth=None):
    if previous:
        drop = previous["free_bytes"] - current["free_bytes"]
        if drop >= DROP_BYTES:
            elapsed = datetime.fromisoformat(current["at_utc"]) - datetime.fromisoformat(previous["at_utc"])
            window = "15 分鐘內" if elapsed.total_seconds() <= 20 * 60 else "自上次採樣後"
            return f"{window}可用空間減少 {drop / GIB:.1f} GiB"
    if current["free_bytes"] < LOW_BYTES:
        day = current["at_utc"][:10]
        if not previous or previous.get("last_low_alert_day") != day:
            return f"可用空間只剩 {current['free_bytes'] / GIB:.1f} GiB"
    if growth and growth["status"] == "observed":
        increase = growth["tracked_allocated_delta_bytes"].get("codex_sessions_bytes", 0)
        day = current["at_utc"][:10]
        if increase >= SESSION_GROWTH_BYTES and (
            not previous or previous.get("last_growth_alert_day") != day
        ):
            return f"Codex 對話紀錄近 24 小時增加 {increase / GIB:.1f} GiB"
    return None


def trend(current, history):
    """Compare like-for-like observations; deltas are clues, not disk attribution."""
    now = datetime.fromisoformat(current["at_utc"])
    candidates = [row for row in history
                  if 0 <= (now - datetime.fromisoformat(row["at_utc"])).total_seconds() <= 86400]
    if not candidates:
        return {"status": "no_24h_baseline", "current": current}
    # Prefer a complete sample to an older, partial sample from a previous
    # watcher version; otherwise a category could silently disappear.
    baseline = min(candidates, key=lambda row: (
        -sum(usable_bytes(row.get(key)) for key in TRACKED_BYTES), row["at_utc"]))
    return {
        "status": "observed",
        "baseline_at_utc": baseline["at_utc"],
        "current_at_utc": current["at_utc"],
        "available_delta_bytes": current["free_bytes"] - baseline["free_bytes"],
        # A category value that is not a byte count (string, null, bool) is treated
        # as missing, never subtracted.
        "baseline_missing_fields": [key for key in TRACKED_BYTES
                                    if usable_bytes(current.get(key)) and not usable_bytes(baseline.get(key))],
        "tracked_allocated_delta_bytes": {
            key: current[key] - baseline[key]
            for key in TRACKED_BYTES if usable_bytes(current.get(key)) and usable_bytes(baseline.get(key))
        },
        "note": "分類目錄增減不等於可用空間變化的完整歸因；快取汰換和 APFS 另計。",
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Print one sample without writing or notifying")
    parser.add_argument("--trend", action="store_true", help="Read-only comparison with the oldest sample from the past 24h")
    parser.add_argument("--no-notify", action="store_true", help="Write the sample but do not show a macOS notification")
    args = parser.parse_args()
    current = sample()
    if args.trend:
        history, skipped = read_history()
        report_skipped(skipped)
        print(json.dumps(trend(current, history), ensure_ascii=False))
        return
    if args.check:
        print(json.dumps(current, ensure_ascii=False))
        return
    previous, previous_problem = read_previous()
    history, skipped = read_history()
    skipped += [previous_problem] if previous_problem else []
    report_skipped(skipped)
    # The trend is a clue for the growth alert only. Whatever it trips over, the
    # free-space and sudden-drop alerts below must still be reachable.
    try:
        growth = trend(current, history)
    except Exception as error:  # noqa: BLE001 - deliberately broad, see above
        growth = None
        print(f"mac-disk-watch: trend unavailable: {error!r}", file=sys.stderr)
    reason = alert_reason(current, previous, growth)
    current["last_low_alert_day"] = previous.get("last_low_alert_day") if previous else None
    current["last_growth_alert_day"] = previous.get("last_growth_alert_day") if previous else None
    if reason and current["free_bytes"] < LOW_BYTES:
        if reason.startswith("可用空間只剩"):
            current["last_low_alert_day"] = current["at_utc"][:10]
    if reason and reason.startswith("Codex 對話紀錄"):
        current["last_growth_alert_day"] = current["at_utc"][:10]
    # On a full disk these writes are exactly what fails; the alert must still go out.
    try:
        DATA.mkdir(parents=True, exist_ok=True)
        append_sample(current)
        temp = STATE.with_suffix(".tmp")
        temp.write_text(json.dumps(current, ensure_ascii=False) + "\n")
        temp.replace(STATE)
    except OSError as error:
        print(f"mac-disk-watch: could not record sample: {error}", file=sys.stderr)
    if reason and not args.no_notify:
        subprocess.run(["/usr/bin/osascript", "-e",
                        f'display notification "{reason}" with title "Mac 磁碟空間"'],
                       check=False, timeout=10)
    print(json.dumps({"free_gib": round(current["free_bytes"] / GIB, 2), "alert": reason,
                      "skipped_records": len(skipped)}, ensure_ascii=False))


def report_skipped(skipped):
    if skipped:
        shown = ", ".join(skipped[:5]) + (" ..." if len(skipped) > 5 else "")
        print(f"mac-disk-watch: skipped {len(skipped)} unusable record(s): {shown}", file=sys.stderr)


if __name__ == "__main__":
    main()
