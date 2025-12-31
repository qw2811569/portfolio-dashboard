#!/usr/bin/env python3
"""Dry-run phase of scripts/codex-rollout-compress.py (S2, locked 2026-10-03)."""
import datetime
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location("compress", Path(__file__).with_name("codex-rollout-compress.py"))
RUNNER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RUNNER)

NOW = datetime.datetime(2026, 10, 3, tzinfo=datetime.timezone.utc)
OLD = (NOW - datetime.timedelta(days=30)).timestamp()
YOUNG = (NOW - datetime.timedelta(days=1)).timestamp()


def rollout(home, rollout_id, *, mtime=OLD, history_base=None, first_line=None, store="sessions", size=100):
    path = home / store / "2026" / "09" / "01" / f"rollout-2026-09-01T00-00-00-{rollout_id}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    meta = {"type": "session_meta", "payload": {"id": f"thread-{rollout_id}", "history_base": history_base}}
    path.write_text((first_line if first_line is not None else json.dumps(meta)) + "\n" + "x" * size + "\n")
    os.utime(path, (mtime, mtime))
    return path


def snapshot(home):
    return sorted((str(p.relative_to(home)), p.stat().st_mtime_ns, p.stat().st_size) for p in home.rglob("*"))


class DryRunTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="codex-compress-")
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name) / "codex-home"
        self.out = Path(self.tmp.name) / "report"
        self.home.mkdir()

    def run_main(self, *extra, open_paths=()):
        return RUNNER.main(["--codex-home", str(self.home), "--out-dir", str(self.out), *extra],
                           now=NOW, open_paths_fn=lambda candidates: set(map(str, open_paths)) & candidates)

    def report(self):
        return json.loads((self.out / "dry-run-report.json").read_text())

    def test_candidate_rule_excludes_young_open_and_history_base_targets(self):
        cold = rollout(self.home, "aaaa")
        young = rollout(self.home, "bbbb", mtime=YOUNG)
        opened = rollout(self.home, "cccc")
        base = rollout(self.home, "dddd")
        child = rollout(self.home, "eeee", history_base={"thread_id": "dddd", "byte_offset": 10})
        archived = rollout(self.home, "ffff", store="archived_sessions")
        self.assertEqual(self.run_main(open_paths=[opened]), 0)
        report = self.report()
        self.assertEqual(report["status"], "DRY_RUN")
        self.assertEqual(sorted(c["path"] for c in report["candidates"]),
                         sorted(map(str, [cold, child, archived])),
                         "已結束且引用底稿的子檔可以壓；底稿本身、太新、開啟中的不行")
        self.assertNotIn(str(base), [c["path"] for c in report["candidates"]])
        self.assertNotIn(str(young), [c["path"] for c in report["candidates"]])
        self.assertEqual(report["totals"]["history_base_targets"], 1)

    def test_unreadable_first_line_or_unresolved_history_base_fails_closed(self):
        for label, make in {
            "壞第一行": lambda: rollout(self.home, "aaaa", first_line="{not json"),
            "底稿目標解不到": lambda: rollout(self.home, "bbbb", history_base={"thread_id": "missing"}),
        }.items():
            with self.subTest(label):
                for path in list(self.home.rglob("*.jsonl")):
                    path.unlink()
                make()
                self.assertEqual(self.run_main(), RUNNER.EXIT_FAIL_CLOSED, label)
                self.assertEqual(self.report()["status"], "FAIL_CLOSED", label)

    def test_dry_run_never_writes_codex_home(self):
        rollout(self.home, "aaaa")
        rollout(self.home, "bbbb", history_base={"thread_id": "aaaa"})
        before = snapshot(self.home)
        self.assertEqual(self.run_main(), 0)
        self.assertEqual(snapshot(self.home), before, "dry-run 不得在 home 建立或修改任何東西")
        self.assertFalse((self.home / ".tmp").exists(), "dry-run 不取 maintenance 鎖，所以不建 .tmp/rollout-maintenance.lock")

    def test_apply_and_out_dir_inside_home_are_refused_without_writing(self):
        rollout(self.home, "aaaa")
        before = snapshot(self.home)
        self.assertEqual(self.run_main("--apply"), RUNNER.EXIT_REFUSED)
        self.assertFalse(self.out.exists())
        inside = RUNNER.main(["--codex-home", str(self.home), "--out-dir", str(self.home / "report")],
                             now=NOW, open_paths_fn=lambda c: set())
        self.assertEqual(inside, RUNNER.EXIT_REFUSED)
        self.assertEqual(snapshot(self.home), before)

    def test_unknown_compressed_siblings_are_reported_as_an_apply_stop(self):
        path = rollout(self.home, "aaaa")
        path.with_name(path.name + ".zst").write_bytes(b"\x28\xb5\x2f\xfd")
        self.assertEqual(self.run_main(), 0)
        report = self.report()
        self.assertTrue(report["apply_would_stop_on_unknown_zst"])
        self.assertEqual(len(report["unknown_compressed_siblings"]), 1)


if __name__ == "__main__":
    unittest.main()
