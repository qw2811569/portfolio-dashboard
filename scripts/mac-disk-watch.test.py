import importlib.util
import io
import json
import tempfile
import unittest
from contextlib import ExitStack, redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("mac_disk_watch", Path(__file__).with_name("mac-disk-watch.py"))
watch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watch)


class DiskWatchTest(unittest.TestCase):
    def test_sample_tracks_growing_app_caches_separately(self):
        current = watch.sample()
        for key in ("claude_projects_bytes", "claude_app_cache_bytes",
                    "chrome_cache_bytes", "vscode_agent_cache_bytes",
                    "private_tmp_bytes"):
            self.assertIn(key, watch.TRACKED_BYTES)
            self.assertIsInstance(current[key], int)

    def test_history_reads_legacy_and_stable_samples(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            legacy = root / "legacy"
            stable = root / "stable"
            legacy.mkdir()
            stable.mkdir()
            (legacy / "samples.jsonl").write_text(json.dumps({"at_utc": "2026-09-23T00:00:00+00:00", "free_bytes": 1}) + "\n")
            (stable / "samples.jsonl").write_text(json.dumps({"at_utc": "2026-09-24T00:00:00+00:00", "free_bytes": 1}) + "\n")
            with patch.object(watch, "LEGACY_DATA", legacy), patch.object(watch, "LOG", stable / "samples.jsonl"):
                rows, skipped = watch.read_history()
                self.assertEqual((len(rows), skipped), (2, []))

    def test_trend_is_read_only_clue_and_skips_missing_baseline_fields(self):
        old = {"at_utc": "2026-09-23T00:00:00+00:00", "free_bytes": 18 * watch.GIB,
               "codex_sessions_bytes": 10 * watch.GIB}
        current = {"at_utc": "2026-09-24T00:00:00+00:00", "free_bytes": 16 * watch.GIB,
                   "codex_sessions_bytes": 11 * watch.GIB, "claude_vm_bytes": 9 * watch.GIB}
        result = watch.trend(current, [old])
        self.assertEqual(result["available_delta_bytes"], -2 * watch.GIB)
        self.assertEqual(result["tracked_allocated_delta_bytes"], {"codex_sessions_bytes": watch.GIB})
        self.assertIn("claude_vm_bytes", result["baseline_missing_fields"])
        self.assertIn("不等於", result["note"])

    def test_trend_prefers_complete_baseline_over_older_partial_one(self):
        old = {"at_utc": "2026-09-23T00:00:00+00:00", "free_bytes": 18 * watch.GIB}
        full = {"at_utc": "2026-09-23T01:00:00+00:00", "free_bytes": 17 * watch.GIB,
                **{key: 0 for key in watch.TRACKED_BYTES}}
        current = {"at_utc": "2026-09-24T00:00:00+00:00", "free_bytes": 16 * watch.GIB,
                   **{key: 0 for key in watch.TRACKED_BYTES}}
        result = watch.trend(current, [old, full])
        self.assertEqual(result["baseline_at_utc"], full["at_utc"])
        self.assertEqual(result["baseline_missing_fields"], [])

    def test_trend_treats_non_byte_category_values_as_missing(self):
        baseline = {"at_utc": "2026-09-24T12:00:00+00:00", "free_bytes": 18 * watch.GIB,
                    "codex_sessions_bytes": "corrupt", "claude_vm_bytes": None,
                    "chrome_cache_bytes": True, "claude_projects_bytes": 5}
        current = {"at_utc": "2026-09-25T00:00:00+00:00", "free_bytes": 16 * watch.GIB,
                   "codex_sessions_bytes": 9, "claude_vm_bytes": 9,
                   "chrome_cache_bytes": 9, "claude_projects_bytes": 7}
        result = watch.trend(current, [baseline])
        self.assertEqual(result["tracked_allocated_delta_bytes"], {"claude_projects_bytes": 2})
        for key in ("codex_sessions_bytes", "claude_vm_bytes", "chrome_cache_bytes"):
            self.assertIn(key, result["baseline_missing_fields"])

    def test_trend_rejects_stale_samples(self):
        old = {"at_utc": "2026-09-22T23:59:59+00:00", "free_bytes": 18 * watch.GIB}
        current = {"at_utc": "2026-09-24T00:00:00+00:00", "free_bytes": 16 * watch.GIB}
        self.assertEqual(watch.trend(current, [old])["status"], "no_24h_baseline")

    def test_first_low_sample_alerts_then_same_day_dedupes(self):
        current = {"at_utc": "2026-09-24T00:00:00+00:00", "free_bytes": 16 * watch.GIB}
        self.assertIn("只剩", watch.alert_reason(current, None))
        previous = {**current, "last_low_alert_day": "2026-09-24"}
        self.assertIsNone(watch.alert_reason({**current, "at_utc": "2026-09-24T00:15:00+00:00"}, previous))

    def test_sudden_drop_alerts_even_when_daily_low_was_already_sent(self):
        previous = {"at_utc": "2026-09-24T00:00:00+00:00", "free_bytes": 18 * watch.GIB,
                    "last_low_alert_day": "2026-09-24"}
        current = {"at_utc": "2026-09-24T00:15:00+00:00", "free_bytes": 15 * watch.GIB}
        self.assertIn("15 分鐘內", watch.alert_reason(current, previous))
        current["at_utc"] = "2026-09-24T03:00:00+00:00"
        self.assertIn("自上次採樣後", watch.alert_reason(current, previous))

    def test_session_growth_alert_is_observational_and_daily_deduped(self):
        previous = {"at_utc": "2026-09-24T00:00:00+00:00", "free_bytes": 18 * watch.GIB,
                    "last_low_alert_day": "2026-09-24"}
        current = {"at_utc": "2026-09-24T00:15:00+00:00", "free_bytes": 18 * watch.GIB}
        growth = {"status": "observed", "tracked_allocated_delta_bytes": {
            "codex_sessions_bytes": watch.GIB}}
        self.assertIn("對話紀錄近 24 小時增加", watch.alert_reason(current, previous, growth))
        previous["last_growth_alert_day"] = "2026-09-24"
        self.assertIsNone(watch.alert_reason(current, previous, growth))

    def test_session_growth_does_not_infer_from_missing_history(self):
        current = {"at_utc": "2026-09-24T00:15:00+00:00", "free_bytes": 25 * watch.GIB}
        self.assertIsNone(watch.alert_reason(current, None, {"status": "no_24h_baseline"}))

    def test_allocated_blocks_do_not_follow_symlink(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "file").write_bytes(b"a" * 4096)
            (root / "link").symlink_to(root / "file")
            self.assertEqual(watch.allocated_bytes(root / "link"), 0)
            self.assertGreater(watch.allocated_bytes(root), 0)


class MainPathTest(unittest.TestCase):
    """Drive main() end to end: a damaged record must never silence the low-space alert."""

    LOW = {"at_utc": "2026-09-25T01:00:00+00:00", "free_bytes": watch.GIB}

    def run_main(self, root, argv=(), current=None, fail_append=False):
        data = root / "data"
        data.mkdir(exist_ok=True)
        with ExitStack() as stack:
            for name, value in (("DATA", data), ("STATE", data / "latest.json"),
                                ("LOG", data / "samples.jsonl"), ("LEGACY_DATA", root / "legacy")):
                stack.enter_context(patch.object(watch, name, value))
            stack.enter_context(patch.object(watch, "sample", return_value=dict(current or self.LOW)))
            if fail_append:
                stack.enter_context(patch.object(
                    watch, "append_sample", side_effect=OSError(28, "No space left on device")))
            notify = stack.enter_context(patch.object(watch.subprocess, "run"))
            stack.enter_context(patch("sys.argv", ["mac-disk-watch.py", *argv]))
            out = stack.enter_context(redirect_stdout(io.StringIO()))
            err = stack.enter_context(redirect_stderr(io.StringIO()))
            watch.main()
            history = watch.read_history()
        return notify, out.getvalue(), err.getvalue(), history

    def assert_low_space_notified(self, notify):
        self.assertEqual(notify.call_count, 1)
        self.assertIn("可用空間只剩 1.0 GiB", notify.call_args.args[0][2])

    def test_truncated_history_line_does_not_block_low_space_alert(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "data").mkdir()
            old = {"at_utc": "2026-09-24T12:00:00+00:00", "free_bytes": 30 * watch.GIB}
            (root / "data" / "samples.jsonl").write_text(json.dumps(old) + "\n" + '{"at_utc":')
            notify, out, err, (rows, skipped) = self.run_main(root)
            self.assert_low_space_notified(notify)
            self.assertIn("skipped 1 unusable record(s)", err)
            self.assertEqual(json.loads(out)["skipped_records"], 1)
            self.assertTrue((root / "data" / "latest.json").exists())
            # The new sample starts on its own line instead of fusing with the fragment.
            self.assertEqual([row["at_utc"] for row in rows], [old["at_utc"], self.LOW["at_utc"]])
            self.assertEqual(len(skipped), 1)

    def test_damaged_latest_state_falls_back_to_alerting(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "data").mkdir()
            (root / "data" / "latest.json").write_text("{broken")
            notify, _, err, _ = self.run_main(root)
            self.assert_low_space_notified(notify)
            self.assertIn("latest.json: unreadable", err)

    def test_trend_keeps_the_usable_baseline_among_damaged_rows(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "data").mkdir()
            good = {"at_utc": "2026-09-24T12:00:00+00:00", "free_bytes": 30 * watch.GIB}
            lines = [
                "not json",
                json.dumps({"at_utc": "2026-09-24T13:00:00+00:00"}),
                json.dumps({"at_utc": "2026-09-24T14:00:00", "free_bytes": 1}),
                json.dumps(good),
            ]
            (root / "data" / "samples.jsonl").write_text("\n".join(lines) + "\n")
            current = {"at_utc": "2026-09-25T01:00:00+00:00", "free_bytes": 25 * watch.GIB}
            notify, out, err, _ = self.run_main(root, ["--trend"], current)
            result = json.loads(out)
            self.assertEqual(result["status"], "observed")
            self.assertEqual(result["baseline_at_utc"], good["at_utc"])
            self.assertEqual(result["available_delta_bytes"], -5 * watch.GIB)
            self.assertIn("skipped 3 unusable record(s)", err)
            notify.assert_not_called()

    def test_alert_still_sent_when_the_sample_cannot_be_recorded(self):
        with tempfile.TemporaryDirectory() as temp:
            notify, out, err, _ = self.run_main(Path(temp), fail_append=True)
            self.assert_low_space_notified(notify)
            self.assertIn("could not record sample", err)
            self.assertIn("只剩", json.loads(out)["alert"])

    def test_unusable_category_value_does_not_block_low_space_alert(self):
        # Codex R8 witness: valid JSON, valid at_utc/free_bytes, one category is a string.
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "data").mkdir()
            bad = {"at_utc": "2026-09-24T12:00:00+00:00", "free_bytes": 30 * watch.GIB,
                   "codex_sessions_bytes": "corrupt"}
            (root / "data" / "samples.jsonl").write_text(json.dumps(bad) + "\n")
            current = {**self.LOW, "codex_sessions_bytes": 1}
            notify, _, err, _ = self.run_main(root, current=current)
            self.assert_low_space_notified(notify)
            self.assertNotIn("trend unavailable", err)

    def test_any_trend_failure_falls_back_to_alerting(self):
        with tempfile.TemporaryDirectory() as temp:
            with patch.object(watch, "trend", side_effect=RuntimeError("unexpected history shape")):
                notify, out, err, _ = self.run_main(Path(temp))
            self.assert_low_space_notified(notify)
            self.assertIn("trend unavailable", err)
            self.assertIn("只剩", json.loads(out)["alert"])


if __name__ == "__main__":
    unittest.main()
