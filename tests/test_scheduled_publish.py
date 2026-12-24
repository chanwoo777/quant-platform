"""The nightly task runs under pythonw (no console handles): the publish gate must give its test run a stdin of
its own, and the daily cycle re-checks the deep-tier daily bars before publishing."""
import subprocess

import pytest

from quant import scheduler
from quant.web import publish


def test_gate_runs_tests_with_their_own_stdin(monkeypatch):
    seen = {}

    def fake_run(cmd, **kw):
        seen.update(kw)
        return subprocess.CompletedProcess(cmd, 0, stdout="55 passed in 1s\n", stderr="")

    monkeypatch.setattr(publish.subprocess, "run", fake_run)
    publish.check_calculations()
    assert seen["stdin"] is subprocess.DEVNULL and seen["capture_output"] is True


def test_gate_failure_blocks_the_publish(monkeypatch):
    calls = []

    def failing(cmd, **kw):
        calls.append(cmd)
        return subprocess.CompletedProcess(cmd, 1, stdout="1 failed\n", stderr="")

    monkeypatch.setattr(publish.subprocess, "run", failing)
    with pytest.raises(RuntimeError, match="not published"):
        publish.check_calculations()
    assert len(calls) == 2  # repeated once before giving up


def test_gate_retries_a_one_off_failure(monkeypatch):
    codes = iter([1, 0])  # e.g. a Node.js process killed once
    monkeypatch.setattr(publish.subprocess, "run",
                        lambda cmd, **kw: subprocess.CompletedProcess(cmd, next(codes), stdout="55 passed\n", stderr=""))
    publish.check_calculations()


def test_gate_runs_under_the_console_python(tmp_path):
    """pythonw (the scheduled task) can't give the Node.js tests a console; python.exe beside it can."""
    (tmp_path / "pythonw.exe").touch()
    (tmp_path / "python.exe").touch()
    assert publish.console_python(str(tmp_path / "pythonw.exe")) == str(tmp_path / "python.exe")
    assert publish.console_python(str(tmp_path / "python.exe")) == str(tmp_path / "python.exe")
    assert publish.console_python("/usr/bin/python3") == "/usr/bin/python3"


def test_daily_cycle_catches_up_daily_bars_before_publishing(tmp_data, monkeypatch):
    order = []
    monkeypatch.delenv("STATE_KEY", raising=False)  # the owner's .env has one: it would talk to GitHub
    monkeypatch.setattr(scheduler, "_deep_tier", lambda: (["AAPL"], ["AAPL"]))
    monkeypatch.setattr(scheduler, "run_pipeline", lambda settings: [])
    monkeypatch.setattr(scheduler, "print_summary", lambda results: None)
    monkeypatch.setattr(scheduler.bot, "run_live", lambda *a, **k: [])
    monkeypatch.setattr(scheduler, "init_db", lambda: None)
    monkeypatch.setattr(scheduler, "heal_yfinance_cache", lambda: None)

    class _Session:
        def __enter__(self): return None
        def __exit__(self, *a): return False

    monkeypatch.setattr(scheduler, "session_scope", lambda engine: _Session())
    monkeypatch.setattr(scheduler, "universe_refresh", lambda: order.append("universe"))
    monkeypatch.setattr(scheduler, "credit_refresh", lambda: order.append("credit"))
    monkeypatch.setattr(scheduler, "signal_scan", lambda: order.append("signals"))
    monkeypatch.setattr(scheduler, "catch_up_daily", lambda tickers: order.append(("catch_up", tickers[0])))
    monkeypatch.setattr(scheduler, "site_publish", lambda: order.append("publish"))
    scheduler.daily_cycle(publish_site=True)
    assert order == ["universe", "credit", "signals", ("catch_up", "AAPL"), "publish"]


def test_corrupt_yfinance_cache_is_removed(tmp_path, monkeypatch):
    import yfinance.cache as yfc

    bad, good = tmp_path / "tkr-tz.db", tmp_path / "cookies.db"
    bad.write_bytes(b"SQLite format 3\x00" + b"\xff" * 4000)  # a header and garbage: not a usable database
    import sqlite3
    with sqlite3.connect(good) as con:
        con.execute("create table t (x)")
    monkeypatch.setattr(yfc._TzDBManager, "get_location", classmethod(lambda cls: str(tmp_path)))
    scheduler.heal_yfinance_cache()
    assert not bad.exists() and good.exists()


@pytest.fixture
def tmp_data(tmp_path, monkeypatch):
    import dataclasses

    settings = dataclasses.replace(scheduler.get_settings(), data_dir=tmp_path)
    monkeypatch.setattr(scheduler, "get_settings", lambda: settings)
    return tmp_path


def test_job_lock_is_exclusive_and_recovers_from_a_crash(tmp_data):
    import os
    import time

    with scheduler.job_lock("nightly") as first:
        assert first and (tmp_data / "logs" / "job.lock").exists()
        with scheduler.job_lock("refresh") as second:
            assert second is False  # the refresh skips while the nightly cycle runs
    assert not (tmp_data / "logs" / "job.lock").exists()
    stale = tmp_data / "logs" / "job.lock"
    stale.write_text("nightly 123 crashed")
    old = time.time() - scheduler.LOCK_STALE - 60
    os.utime(stale, (old, old))
    with scheduler.job_lock("refresh") as got:
        assert got


def test_refresh_updates_news_and_prices_then_republishes_without_nightly_steps(tmp_data, monkeypatch):
    seen = []
    monkeypatch.setattr(scheduler, "heal_yfinance_cache", lambda: seen.append("heal"))
    monkeypatch.setattr(scheduler, "_deep_tier", lambda: (["AAPL"], ["AAPL"]))
    monkeypatch.setattr(scheduler, "run_pipeline", lambda settings, steps: seen.append(tuple(steps)) or [])
    monkeypatch.setattr(scheduler, "print_summary", lambda results: None)
    monkeypatch.setattr(scheduler, "catch_up_daily", lambda tickers: seen.append("catch_up"))
    monkeypatch.setattr(scheduler, "site_publish", lambda **kw: seen.append(kw))
    scheduler.refresh_cycle()
    assert seen == ["heal", ("prices", "news"), "catch_up", {"quantum": False, "track_log": False}]


def test_the_nightly_run_waits_for_the_network_and_gives_up_without_publishing(tmp_data, monkeypatch):
    from quant import scheduler

    tries = iter([False, False, True])
    assert scheduler.wait_online(minutes=1, poll=0, check=lambda: next(tries))
    assert not scheduler.wait_online(minutes=0, poll=0, check=lambda: False)
    ran = []
    monkeypatch.setattr(scheduler, "wait_online", lambda: False)
    monkeypatch.setattr(scheduler, "_daily_cycle", lambda *a: ran.append(a))
    with pytest.raises(RuntimeError, match="no internet"):
        scheduler.daily_cycle()
    assert not ran
