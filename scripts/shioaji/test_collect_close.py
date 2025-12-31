#!/usr/bin/env python3
"""Direct tests for latest_close_from_kbars — the prior-trading-SESSION extractor
that backs 永豐 Phase A's honest rescue delta (hostile-QA R1 blocker on PR #549).

No pytest in this repo's CI, so these are plain asserts runnable standalone:
    python3 scripts/shioaji/test_collect_close.py
They are also pytest-compatible (def test_*) if pytest is later added.
"""

import datetime as dt
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import collect_close as c  # noqa: E402


def test_prior_session_is_the_previous_trading_day():
    # closes oldest->newest; prior session = the bar before the latest.
    latest, ts, prev = c.latest_close_from_kbars(
        {"Close": [150, 160], "ts": [dt.date(2026, 6, 17), dt.date(2026, 6, 18)]}
    )
    assert latest == 160
    assert ts[:10] == "2026-06-18"
    assert prev == 150  # 06-17 close


def test_intraday_bars_do_not_count_as_the_prior_session():
    # Two 06-18 intraday bars + a 06-17 daily bar. previousClose MUST be the
    # 06-17 close (150), NOT the earlier same-day 09:00 bar (158).
    latest, ts, prev = c.latest_close_from_kbars(
        {
            "Close": [150, 158, 160],
            "ts": [
                dt.date(2026, 6, 17),
                dt.datetime(2026, 6, 18, 9, 0),
                dt.datetime(2026, 6, 18, 13, 30),
            ],
        }
    )
    assert latest == 160
    assert ts[:10] == "2026-06-18"
    assert prev == 150  # the prior calendar SESSION, not the 158 same-day bar


def test_single_session_window_has_no_previous():
    latest, ts, prev = c.latest_close_from_kbars(
        {"Close": [160], "ts": [dt.date(2026, 6, 18)]}
    )
    assert latest == 160
    assert prev is None  # → collect_one omits previousClose → rescue self-skips


def test_skips_non_positive_closes_for_both_latest_and_previous():
    # 0 on 06-17 is skipped; prior session falls through to 06-16's 150.
    latest, ts, prev = c.latest_close_from_kbars(
        {
            "Close": [150, 0, 160],
            "ts": [dt.date(2026, 6, 16), dt.date(2026, 6, 17), dt.date(2026, 6, 18)],
        }
    )
    assert latest == 160
    assert prev == 150  # skipped the non-positive 06-17 row


def test_no_usable_close_raises():
    raised = False
    try:
        c.latest_close_from_kbars({"Close": [0, -5], "ts": [dt.date(2026, 6, 17), dt.date(2026, 6, 18)]})
    except RuntimeError:
        raised = True
    assert raised, "expected RuntimeError when no positive close exists"


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for t in tests:
        t()
        print(f"ok - {t.__name__}")
    print(f"\nPASS: {len(tests)} tests")
