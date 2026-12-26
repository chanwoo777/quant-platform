"""Phase 4 automation: run the data pipeline and the paper-trading bot on a schedule.

    python -m quant.scheduler               # run forever (Ctrl+C to stop)
    python -m quant.scheduler --list        # show the jobs and their next run times
    python -m quant.scheduler --run-now     # one daily cycle immediately, then exit

Jobs (US/Eastern):
  Mon-Fri 17:30       daily cycle: ingest prices, macro, factors, SEC filings and news for the
                      deep tier (default watchlist + names promoted in Global Overview), then the
                      bot processes the session (stops, signals, trades, ledger), then the global
                      universe refresh (~30 min; skip with --no-universe); with --publish-site,
                      the static website is exported and pushed to GitHub Pages (~2 min)
  Mon-Fri 08:00-20:00 news refresh every 2 hours (headlines, FinBERT, relevance)

    python -m quant.scheduler --refresh     # headlines + deep-tier prices, then republish the site

The Windows task "QuantPlatform refresh" runs --refresh every 3 hours: news (with FinBERT and the
Bing fallback) and the deep tier's daily and 15-minute bars (with the CNBC fallback), then the site
is republished without the universe refresh, the quantum simulations or the signal log, which stay
in the nightly cycle. A lock file keeps the two jobs from running at the same time.
The same refresh also runs on GitHub's servers every 3 hours (.github/workflows/refresh.yml,
quant/web/cloud_refresh.py), so the site updates while this computer is off; the Windows task is optional.
  Sat 10:00           weekly backtest refresh (dashboard history and Kelly statistics)

With --publish-site and a STATE_KEY in .env, this computer is the backup of the nightly run on GitHub's servers
(.github/workflows/nightly.yml): it skips a night the cloud did, and otherwise continues from the cloud's data
and stores the result there, so there is one signal log and one paper portfolio (quant/cloud_state.py).

Everything is idempotent. On market holidays there is no new session, so the bot
does nothing. A run missed while the machine slept fires late, within 6 hours.
The bot also replays stop checks for any sessions it missed. Logs go to
data/logs/scheduler.log.
"""

from __future__ import annotations

import argparse
import dataclasses
import logging
import os
import socket
import sys
import time
from contextlib import contextmanager
from datetime import datetime
from logging.handlers import RotatingFileHandler
from zoneinfo import ZoneInfo

from apscheduler.schedulers.base import BaseScheduler
from apscheduler.schedulers.blocking import BlockingScheduler
from apscheduler.triggers.cron import CronTrigger

from quant import trading_bot as bot
from quant.config import get_settings
from quant.db import init_db, session_scope
from quant.ingestion.pipeline import print_summary, run_pipeline

log = logging.getLogger("quant.scheduler")
EASTERN = ZoneInfo("America/New_York")


def _deep_tier() -> tuple[list[str], list[str]]:
    """(deep-tier tickers, tickers the USD paper bot may trade): default watchlist + promoted names."""
    try:
        from quant.universe.watchlist import bot_tickers, deep_tier_tickers

        return deep_tier_tickers(), bot_tickers()
    except Exception:
        log.exception("watchlist unavailable; using the default watchlist")
        equities = list(get_settings().equities)
        return equities, equities


def daily_cycle(sizing: str = "vol_parity", universe: bool = True, publish_site: bool = False) -> None:
    with job_lock("nightly", wait=45 * 60) as got:  # a refresh in progress finishes first
        if not got:
            log.warning("daily cycle: another job still holds the lock after 45 minutes; running anyway")
        with stay_awake():
            if not wait_online():
                raise RuntimeError("no internet connection after 15 minutes; nothing was updated or published")
            key = (os.getenv("STATE_KEY") or "").strip()
            if publish_site and universe and len(key) >= 20:
                _shared_cycle(sizing, key)
            else:
                _daily_cycle(sizing, universe, publish_site)


def us_session(now: datetime | None = None) -> bool:
    """From shortly before the US open until prices are final. The nightly run in the cloud has the same rule."""
    now = now or datetime.now(EASTERN)
    return now.weekday() < 5 and 9 * 60 <= now.hour * 60 + now.minute < 16 * 60 + 30


def _shared_cycle(sizing: str, key: str) -> None:
    """The nightly cycle as the cloud's backup: one of the two does a night, and both continue the same data."""
    from quant import alerts, cloud_state

    if us_session():
        log.info("daily cycle skipped: US stocks are trading, so today's prices aren't final")
        return
    data = get_settings().data_dir
    if not cloud_state.begin_night(data, key):
        return
    try:
        if not _daily_cycle(sizing, True, True):
            raise RuntimeError("the site wasn't published, so tonight is left to the cloud")
        try:
            alerts.main(["signals", "--data", str(data)])
        except Exception:
            log.exception("the alerts could not be sent")
        log.info("stored for the cloud: %s", cloud_state.push(data, key))
    finally:
        try:
            cloud_state.end_claim()
        except Exception:
            log.warning("the note that this computer is working could not be removed; it expires by itself")


@contextmanager
def stay_awake():
    """Ask Windows not to sleep while a job runs: after a timer wake it goes back to sleep within minutes."""
    if sys.platform != "win32":
        yield
        return
    import ctypes

    continuous, system_required = 0x80000000, 0x00000001
    ctypes.windll.kernel32.SetThreadExecutionState(ctypes.c_uint(continuous | system_required))
    try:
        yield
    finally:
        ctypes.windll.kernel32.SetThreadExecutionState(ctypes.c_uint(continuous))


def online(host: str = "query1.finance.yahoo.com") -> bool:
    try:
        socket.create_connection((host, 443), timeout=10).close()
        return True
    except OSError:
        return False


def wait_online(minutes: float = 15, poll: float = 20.0, check=online) -> bool:
    """Wi-Fi can take a while after a wake. On 19 December a run started without it and published old prices."""
    deadline = time.monotonic() + minutes * 60
    while not check():
        if time.monotonic() >= deadline:
            return False
        time.sleep(poll)
    return True


def _daily_cycle(sizing: str, universe: bool, publish_site: bool) -> bool:
    """True when the site was published."""
    deep, tradable = _deep_tier()
    settings = dataclasses.replace(get_settings(), equities=tuple(deep))
    log.info("daily cycle: ingesting data for %d deep-tier names", len(deep))
    heal_yfinance_cache()
    print_summary(run_pipeline(settings))
    with session_scope(init_db()) as session:
        days = bot.run_live(session, tradable, bot.BotParams(sizing=sizing))
    if not days:
        log.info("bot: no new session to process")
    for d in days:
        log.info("bot %s: equity %.2f, %d fills, regime %s/%s", d.date, d.equity, len(d.fills), d.regime, d.stance)
        for f in d.fills:
            log.info("  %s %g %s @ %.2f [%s] %s", f.side, f.shares, f.ticker, f.price, f.reason, f.rationale)
    if universe:
        universe_refresh()
        exchange_rates()
    credit_refresh()
    signal_scan()
    model_portfolio()
    model_trial()
    catch_up_daily([*deep, *settings.indices])
    return site_publish() if publish_site else False


def heal_yfinance_cache() -> None:
    """yfinance keeps a small SQLite cache of ticker time zones (py-yfinance/tkr-tz.db). On 30 October it was
    corrupt (written by two processes at once, or cut off by sleep), and every lookup through it failed with
    "database disk image is malformed". It is only a cache, so a damaged copy is removed and yfinance rebuilds it."""
    import sqlite3
    from pathlib import Path

    try:
        import yfinance.cache as yfc

        folder = Path(yfc._TzDBManager.get_location())
    except Exception:
        return
    for db in (folder / "tkr-tz.db", folder / "cookies.db"):
        if not db.exists():
            continue
        con = None
        try:
            con = sqlite3.connect(db)
            ok = con.execute("pragma integrity_check").fetchone()[0] == "ok"
        except sqlite3.DatabaseError:
            ok = False
        finally:
            if con is not None:
                con.close()  # sqlite3's context manager doesn't close, and Windows can't delete an open file
        if not ok:
            db.unlink(missing_ok=True)
            log.warning("removed a corrupt yfinance cache (%s); it will be rebuilt", db.name)


def catch_up_daily(tickers: list[str]) -> None:
    """Fetch the deep-tier daily bars once more just before publishing. Yahoo can post a stock's daily bar
    hours after its index's (on 29 and 30 October, after 20:45 New York), so a ticker still missing the latest
    complete session gets a stand-in bar from its 15-minute bars (market_data.daily_from_intraday), which the
    official bar replaces on the next run. This runs after the paper bot, which only ever trades official bars."""
    from quant.ingestion.market_data import daily_from_intraday, update_daily

    engine, rows, filled, failed = init_db(), 0, [], []
    for t in dict.fromkeys(tickers):  # one ticker's failure (Yahoo, its local cache) doesn't stop the others
        try:
            with session_scope(engine) as session:
                rows += update_daily(session, t, get_settings().daily_history_period)
        except Exception as exc:
            failed.append(f"{t} ({type(exc).__name__})")
        try:
            with session_scope(engine) as session:
                if daily_from_intraday(session, t):
                    filled.append(t)
        except Exception as exc:
            failed.append(f"{t} stand-in ({type(exc).__name__})")
    log.info("deep-tier daily bars re-checked before publishing: %d rows%s", rows,
             f"; built from 15-minute bars for {', '.join(filled)}" if filled else "")
    if failed:
        log.warning("deep-tier daily catch-up failed for %s", ", ".join(failed))


def universe_refresh() -> None:
    """Broad tier: re-discover, update prices, rolling fundamentals, re-score (~30 min)."""
    try:
        from quant.universe.refresh import run as refresh

        for step, ok, detail, secs in refresh():
            (log.info if ok else log.error)("universe %s: %s (%.0fs)", step, detail, secs)
    except Exception:
        log.exception("universe refresh failed")


def exchange_rates() -> None:
    """Daily exchange rates for the Portfolio tracker's currency risk; the last good ones stay when Yahoo doesn't answer."""
    try:
        from quant.universe.currencies import run

        run()
    except Exception:
        log.exception("exchange rates failed; the site keeps the last ones")


def signal_scan() -> None:
    """Candlestick buy / sell signals for every US stock (OTC and penny stocks included) and the global universe."""
    try:
        from quant.universe.signals import run

        doc = run()
        log.info("signal scan: %d stocks scanned with %d methods", doc["counts"]["scanned"], len(doc["methods"]))
    except Exception:
        log.exception("signal scan failed")


def model_portfolio() -> None:
    """This month's weights and the history of the model portfolio; the last good one stays when prices are missing."""
    try:
        from quant.universe.model_portfolio import run

        run()
    except Exception:
        log.exception("model portfolio failed; the site keeps the last one")


def model_trial() -> None:
    """Tonight's risk forecasts by the site's formula and by Chronos-3, stored to be scored later. The site doesn't depend on it."""
    try:
        from quant.universe.model_trial import run

        run()
    except Exception:
        log.exception("model trial failed; no forecast is recorded for this night")


def credit_refresh() -> None:
    """Korean listings' annual statements from OpenDART for the Credit page; skipped without DART_API_KEY."""
    try:
        from quant.ingestion import opendart

        if not opendart.api_key():
            log.info("credit: DART_API_KEY not set, so the Credit page keeps its last data")
            return
        doc = opendart.refresh()
        log.info("credit: %d companies from OpenDART (%d calls)", len(doc["companies"]), doc["calls"])
    except Exception:
        log.exception("credit refresh failed")


def site_publish(quantum: bool = True, track_log: bool = True) -> bool:
    """Export the dashboard data and push the static site to the gh-pages branch. True when that worked."""
    try:
        from quant.web.publish import run as publish

        log.info("website published: %s", publish(quantum=quantum, track_log=track_log))
        return True
    except Exception:
        log.exception("website publish failed")
        return False


LOCK_STALE = 4 * 3600  # seconds; a lock older than this is left over from a crash or a power cut


@contextmanager
def job_lock(name: str, wait: float = 0.0, poll: float = 30.0):
    """One job at a time (nightly cycle or refresh): both use yfinance's cache, the database and the gh-pages
    push. Yields True when the lock was taken, False when another job still holds it after `wait` seconds."""
    lock = get_settings().data_dir / "logs" / "job.lock"
    lock.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + wait
    while True:
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(fd, f"{name} {os.getpid()} {datetime.now():%Y-%m-%d %H:%M}".encode())
            os.close(fd)
            break
        except FileExistsError:
            try:
                if time.time() - lock.stat().st_mtime > LOCK_STALE:
                    log.warning("removing a stale job lock (%s)", lock.read_text(errors="replace"))
                    lock.unlink(missing_ok=True)
                    continue
            except FileNotFoundError:
                continue
            if time.monotonic() >= deadline:
                yield False
                return
            time.sleep(poll)
    try:
        yield True
    finally:
        lock.unlink(missing_ok=True)


def refresh_cycle() -> None:
    """Every few hours: headlines and the deep tier's prices, then the site. Skipped while another job runs."""
    with job_lock("refresh") as got:
        if not got:
            log.info("refresh skipped: the nightly cycle (or another refresh) is running")
            return
        heal_yfinance_cache()
        deep, _ = _deep_tier()
        settings = dataclasses.replace(get_settings(), equities=tuple(deep))
        log.info("refresh: news and prices for %d deep-tier names", len(deep))
        print_summary(run_pipeline(settings, steps=("prices", "news")))
        catch_up_daily([*deep, *settings.indices])
        site_publish(quantum=False, track_log=False)


def news_refresh() -> None:
    run_pipeline(get_settings(), steps=("news",))


def weekly_backtest(sizing: str = "vol_parity") -> None:
    settings = get_settings()
    with session_scope(init_db()) as session:
        params = bot.BotParams(sizing=sizing)
        ctx = bot.load_context(session, list(settings.equities), params.vol_window)
        result = bot.backtest(ctx, params, "2018-01-02")
        bot.save_backtest(session, result)
    log.info("weekly backtest saved: CAGR %.1f%%, %d closed trades", 100 * result.stats["cagr"],
             result.stats["closed_trades"])


def _guarded(fn, *args):
    """Log and swallow job errors so one bad day doesn't stop the scheduler."""
    def run():
        try:
            fn(*args)
        except Exception:
            log.exception("job %s failed", fn.__name__)
    run.__name__ = fn.__name__
    return run


def build_scheduler(scheduler: BaseScheduler | None = None, sizing: str = "vol_parity",
                    publish_site: bool = False) -> BaseScheduler:
    sched = scheduler or BlockingScheduler(timezone=EASTERN)
    common = {"max_instances": 1, "coalesce": True, "misfire_grace_time": 6 * 3600}
    sched.add_job(_guarded(daily_cycle, sizing, True, publish_site), CronTrigger(day_of_week="mon-fri", hour=17, minute=30, timezone=EASTERN),
                  id="daily_cycle", name="ingest data, then run the paper-trading bot", **common)
    sched.add_job(_guarded(news_refresh), CronTrigger(day_of_week="mon-fri", hour="8-20/2", minute=0, timezone=EASTERN),
                  id="news_refresh", name="refresh headlines and sentiment", **common)
    sched.add_job(_guarded(weekly_backtest, sizing), CronTrigger(day_of_week="sat", hour=10, minute=0, timezone=EASTERN),
                  id="weekly_backtest", name="refresh the stored backtest", **common)
    return sched


def _configure_logging() -> None:
    log_dir = get_settings().data_dir / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    # pythonw.exe (used by the Windows scheduled task, so no console window pops up)
    # has no stdout/stderr; send prints and library progress output to a file instead.
    windowless = sys.stdout is None or sys.stderr is None
    if windowless:
        out = open(log_dir / "scheduler.out", "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stdout or out
        sys.stderr = sys.stderr or out
    fmt = logging.Formatter("%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    file_handler = RotatingFileHandler(log_dir / "scheduler.log", maxBytes=2_000_000, backupCount=5, encoding="utf-8")
    file_handler.setFormatter(fmt)
    handlers: list[logging.Handler] = [file_handler]
    if not windowless:
        console = logging.StreamHandler()
        console.setFormatter(fmt)
        handlers.append(console)
    logging.basicConfig(level=logging.INFO, handlers=handlers)
    for noisy in ("yfinance", "urllib3", "peewee", "httpx", "httpx2", "huggingface_hub", "filelock", "streamlit"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Schedule the pipeline and the paper-trading bot.")
    parser.add_argument("--list", action="store_true", help="show the jobs and exit")
    parser.add_argument("--run-now", action="store_true", help="run one daily cycle now and exit")
    parser.add_argument("--sizing", choices=("vol_parity", "kelly"), default="vol_parity")
    parser.add_argument("--no-universe", action="store_true", help="skip the global universe refresh")
    parser.add_argument("--publish-site", action="store_true", help="after the daily cycle, publish the GitHub Pages site")
    parser.add_argument("--build-site", action="store_true", help="after the daily cycle, build the site in data/site without pushing it (GitHub Actions)")
    parser.add_argument("--refresh", action="store_true", help="refresh headlines and deep-tier prices, republish the site, exit")
    args = parser.parse_args(argv)
    _configure_logging()

    if args.refresh:
        try:
            refresh_cycle()
        except Exception:
            log.exception("refresh failed")
            return 1
        return 0

    if args.run_now:
        try:
            daily_cycle(args.sizing, universe=not args.no_universe, publish_site=args.publish_site)
            if args.build_site:
                from quant.web.publish import prepare

                prepare()
        except Exception:
            log.exception("daily cycle failed")
            return 1  # shows up as the task's "Last Run Result"
        return 0
    sched = build_scheduler(sizing=args.sizing, publish_site=args.publish_site)
    now = datetime.now(EASTERN)
    for job in sched.get_jobs():
        nxt = job.trigger.get_next_fire_time(None, now)
        log.info("job %-16s next %s  (%s)", job.id, f"{nxt:%a %Y-%m-%d %H:%M %Z}", job.name)
    if args.list:
        return 0
    log.info("scheduler started (Ctrl+C to stop)")
    try:
        sched.start()
    except (KeyboardInterrupt, SystemExit):
        log.info("scheduler stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
