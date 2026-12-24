"""The nightly run on GitHub's servers: the encrypted working data (quant/cloud_state.py) and the alerts (quant/alerts.py)."""

from __future__ import annotations

import json
import re
import shutil
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from quant import alerts, cloud_state

GPG = shutil.which("gpg") or Path(r"C:\Program Files\Git\usr\bin\gpg.exe").exists()
KEY = "a-test-key-that-is-long-enough"


@pytest.mark.skipif(not GPG, reason="needs gpg")
def test_the_working_data_survives_a_round_trip_and_needs_its_key(tmp_path):
    data = tmp_path / "data"
    (data / "track").mkdir(parents=True)
    (data / "logs").mkdir()
    (data / "track" / "manifest.jsonl").write_bytes(b'{"date": "2026-12-21"}\n')
    (data / "logs" / "scheduler.log").write_text("private")
    db = sqlite3.connect(data / "quant.db")
    db.execute("pragma journal_mode=wal")
    db.execute("create table t (x)")
    db.execute("insert into t values (42)")
    db.commit()  # still open: the row is in the write-ahead log, not in quant.db
    blob = tmp_path / "state.gpg"
    cloud_state.pack(data, blob, KEY)
    db.close()
    assert b"manifest" not in blob.read_bytes() and b"SQLite" not in blob.read_bytes()

    back = tmp_path / "back"
    (back / "track").mkdir(parents=True)
    (back / "track" / "old.parquet").write_text("from an older run")
    with pytest.raises(RuntimeError):
        cloud_state.unpack(blob, back, "the wrong key, also long enough")
    assert (back / "track" / "old.parquet").exists()  # a failed restore changes nothing
    assert cloud_state.unpack(blob, back, KEY) == ["quant.db", "track"]
    con = sqlite3.connect(back / "quant.db")
    assert con.execute("select x from t").fetchall() == [(42,)]
    con.close()
    assert (back / "track" / "manifest.jsonl").read_bytes() == b'{"date": "2026-12-21"}\n'
    assert not (back / "track" / "old.parquet").exists() and not (back / "logs").exists()


def test_only_finished_uploads_count_and_the_newest_comes_first():
    release = {"assets": [{"name": "state-20261222T221700Z.gpg", "state": "uploaded"}, {"name": "state-20261224T221700Z.gpg", "state": "starter"},
                          {"name": "state-20261223T221700Z.gpg", "state": "uploaded"}, {"name": "notes.txt", "state": "uploaded"}]}
    assert [a["name"][6:14] for a in cloud_state._copies(release)] == ["20261223", "20261222"]
    assert cloud_state._stamp(release["assets"][0]) == datetime(2026, 12, 22, 22, 17, tzinfo=timezone.utc)
    assert cloud_state._copies(None) == []


def row(s, method="candles", side="buy", date="2026-12-23", **kw):
    return {"s": s, "side": side, "method": method, "date": date, "price": 100.0, "stop": 92.5, "bars_ago": 0} | kw


def test_signals_on_chosen_stocks_are_grouped_and_sent_once():
    fresh = [row("AAPL"), row("AAPL", "utbot"), row("TSLA", side="sell"), row("ZZZZ")]
    title, text, keys, n = alerts.signal_message(fresh, [row("HCI"), row("UNP")], ["aapl", "TSLA"], set())
    assert title == "2 new signals on your stocks" and n == 2
    assert "AAPL buy signal at 100.00 (12-23): Candlesticks, UT Bot. Stop level 92.50" in text
    assert "TSLA sell signal" in text and "ZZZZ" not in text and "HCI 100.00; UNP 100.00" in text and alerts.NOTE in text
    title, text, again, n = alerts.signal_message(fresh, [row("HCI"), row("UNP")], ["AAPL", "TSLA"], keys)
    assert title == "No new signals on your stocks" and not again and n == 0 and "AAPL" not in text
    assert alerts.signal_message([*fresh, row("AAPL", "wavetrend")], [], ["AAPL"], keys)[3] == 1  # a new method is new


def test_a_late_run_is_reported_for_one_window_only():
    def utc(day, hour):
        return datetime(2026, 12, day, hour, 30, tzinfo=timezone.utc)

    stale, done = "2026-12-22T23:50:00+00:00", "2026-12-23T23:50:00+00:00"
    assert not alerts.overdue(stale, utc(24, 8))  # Thursday 08:30: a later start time may still do it
    assert alerts.overdue(stale, utc(24, 10)) and not alerts.overdue(done, utc(24, 10))
    assert not alerts.overdue(stale, utc(24, 18))
    assert not alerts.overdue("2026-12-25T23:50:00+00:00", utc(27, 12))  # Sunday: Friday's run was the last one due


def test_sending_uses_what_is_set_up_and_never_prints_the_details(monkeypatch, capsys, tmp_path):
    seen = []

    class Reply:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(alerts.urllib.request, "urlopen", lambda req, timeout: seen.append(json.loads(req.data)) or Reply())
    assert alerts.send("Hi", "text", env={}) == [] and "not set up" in capsys.readouterr().out
    folder = tmp_path / "signals"
    folder.mkdir()
    (folder / "fresh.json").write_text(json.dumps([row("SECRETCO")]))
    (folder / "signals.json").write_text(json.dumps({"methods": {"candles": {"buys": [row("HCI"), row("OLD", bars_ago=2)]}}}))
    monkeypatch.setenv("NTFY_TOPIC", "private-topic")
    monkeypatch.setenv("ALERT_TICKERS", "SECRETCO")
    monkeypatch.delenv("ALERT_EMAIL", raising=False)
    assert alerts.main(["signals", "--data", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "SECRETCO" not in out and "private-topic" not in out and "alert sent: phone" in out
    assert seen[0]["topic"] == "private-topic" and "SECRETCO" in seen[0]["message"] and "OLD" not in seen[0]["message"]
    alerts.main(["signals", "--data", str(tmp_path)])
    assert seen[1]["title"] == "No new signals on your stocks"  # the first run remembered what it sent


def test_a_failed_channel_sends_nothing_and_says_so_without_the_address(monkeypatch, capsys):
    def refuse(*a, **k):
        raise OSError("private-topic refused")

    monkeypatch.setattr(alerts.urllib.request, "urlopen", refuse)
    assert alerts.send("Hi", "text", env={"NTFY_TOPIC": "private-topic"}) == []
    assert "private-topic" not in capsys.readouterr().out


def test_the_alert_schedule_matches_the_workflow():
    text = (Path(__file__).parents[1] / ".github" / "workflows" / "nightly.yml").read_text(encoding="utf-8")
    assert f'cron: "{alerts.RUN_AT.minute} {alerts.RUN_AT.hour} * * 1-5"' in text
    # Every start time belongs to a US trading day's evening: after the close (21:00 UTC at the latest), and with
    # hours to spare before the next open (13:30 UTC at the earliest).
    for hours, days in re.findall(r'cron: "[\d,]+ ([\d-]+) \* \* ([\d-]+)"', text):
        first, last = int(hours.split("-")[0]), int(hours.split("-")[-1])
        assert (first >= 22 and days == "1-5") or (last <= 9 and days == "2-6"), (hours, days)


def workflows():
    yaml = pytest.importorskip("yaml")
    folder = Path(__file__).parents[1] / ".github" / "workflows"
    return {f.name: yaml.safe_load(f.read_text(encoding="utf-8")) for f in folder.glob("*.yml")}


def test_a_job_that_can_write_to_the_repository_never_runs_outside_code():
    for name, doc in workflows().items():
        for job_id, job in doc["jobs"].items():
            rights = job.get("permissions", doc.get("permissions"))
            assert isinstance(rights, dict), f"{name}: {job_id} doesn't say what it may do"
            if "write" not in rights.values():
                continue
            for step in job["steps"]:
                run = step.get("run", "")
                assert not re.search(r"\bpip\b|\bnpm\b|\bnpx\b|\bcurl\b|quant\.(web|universe|scheduler|ingestion)", run), f"{name}: {job_id} runs outside code with write access"
                assert "setup-" not in step.get("uses", ""), f"{name}: {job_id}"
            assert "main" in job.get("if", "") or job.get("needs"), f"{name}: {job_id} would run for another branch"


def test_workflows_pin_their_actions_and_keep_keys_from_pull_requests():
    for name, doc in workflows().items():
        text = json.dumps(doc["jobs"])
        assert all(re.fullmatch(r"[\w./-]+@[0-9a-f]{40}", u) for u in re.findall(r'"uses": "([^"]+)"', text)), name
        triggers = doc.get("on", doc.get(True))  # YAML reads a bare `on` as true
        assert "pull_request_target" not in triggers, name
        if "secrets." in text:
            assert "pull_request" not in triggers and "push" not in triggers, name
        for job in doc["jobs"].values():
            if "secrets." in json.dumps(job):
                assert job.get("environment") == "nightly", f"{name}: keys are only for the main branch's environment"
            for step in job["steps"]:
                assert "${{" not in step.get("run", ""), f"{name}: a value is pasted into a script instead of passed as a variable"


def test_only_an_encrypted_file_can_be_uploaded(tmp_path, monkeypatch):
    monkeypatch.setattr(cloud_state, "_run", lambda *a, **k: pytest.fail("nothing may be sent"))
    plain = tmp_path / "quant.db"
    plain.write_bytes(b"SQLite format 3")
    with pytest.raises(RuntimeError, match="isn't encrypted"):
        cloud_state.upload(plain)


# --- the owner's computer as the backup -------------------------------------------------------------

class GitHub:
    """The draft release and the list of cloud runs, in memory."""

    def __init__(self, monkeypatch, *names, running=()):
        self.assets = [{"id": n, "name": n, "state": "uploaded", "size": 1} for n in names]
        self.running, self.log = list(running), []
        monkeypatch.setattr(cloud_state, "_release", lambda: {"assets": list(self.assets), "upload_url": "u{?name}"})
        monkeypatch.setattr(cloud_state, "_run", self.run)
        monkeypatch.setattr(cloud_state, "cloud_running", lambda: self.running.pop(0)() if self.running else False)
        monkeypatch.setattr(cloud_state, "pull", lambda data, key: self.log.append("pull") or cloud_state._copies({"assets": self.assets})[0]["name"])
        monkeypatch.setattr(cloud_state.time, "sleep", lambda s: None)

    def run(self, args, **kw):
        if "DELETE" in args:
            self.assets = [a for a in self.assets if a["id"] != args[-1].rsplit("/", 1)[1]]
            return
        name = args[4].split("name=")[1]
        self.assets.append({"id": name, "name": name, "state": "uploaded", "size": 1})

    @property
    def claimed(self):
        return any(a["name"].startswith("laptop-") for a in self.assets)


def stamp(when):
    return f"{when:%Y%m%dT%H%M%SZ}"


def test_a_night_runs_from_one_us_close_to_the_next():
    def utc(day, hour, minute=0):
        return datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc)

    assert cloud_state.night_start(utc(24, 22, 30)) == utc(24, 22)  # Friday 07:30 in Seoul
    assert cloud_state.night_start(utc(24, 21, 59)) == utc(23, 22)
    assert cloud_state.night_start(utc(27, 12)) == utc(25, 22)  # Sunday still belongs to Friday's close

    def release(name):
        return {"assets": [{"name": name, "state": "uploaded"}]}

    late_last_night = release(f"state-{stamp(utc(24, 9, 40))}.gpg")
    assert cloud_state.night_done(late_last_night, utc(24, 21)) and not cloud_state.night_done(late_last_night, utc(24, 22, 17))
    claim = release(f"laptop-{stamp(utc(24, 22, 30))}.txt")
    assert cloud_state.night_claimed(claim, utc(25, 1)) and not cloud_state.night_claimed(claim, utc(25, 2))  # expires
    assert not cloud_state.night_done(claim, utc(25, 1)) and not cloud_state.night_claimed(None, utc(25, 1))


def test_the_computer_leaves_a_night_that_the_cloud_did_or_is_doing(tmp_path, monkeypatch):
    now = datetime.now(timezone.utc)
    hub = GitHub(monkeypatch, f"state-{stamp(now)}.gpg")
    assert not cloud_state.begin_night(tmp_path, KEY) and hub.log == [] and not hub.claimed

    old = f"state-{stamp(now - timedelta(days=5))}.gpg"
    hub = GitHub(monkeypatch, old)

    def finishes():
        assert hub.claimed  # it claims before it looks, so a cloud run that starts now stops
        hub.assets.append({"id": "new", "name": f"state-{stamp(datetime.now(timezone.utc))}.gpg", "state": "uploaded", "size": 1})
        return True

    hub.running = [finishes]
    assert not cloud_state.begin_night(tmp_path, KEY) and hub.log == [] and not hub.claimed

    hub = GitHub(monkeypatch, old, running=[lambda: True])
    assert not cloud_state.begin_night(tmp_path, KEY, wait=0) and not hub.claimed  # still busy: left to it


def test_the_computer_takes_over_the_newest_data_once(tmp_path, monkeypatch):
    old = f"state-{stamp(datetime.now(timezone.utc) - timedelta(days=5))}.gpg"
    hub = GitHub(monkeypatch, old, running=[lambda: True])  # a cloud run that ended without doing the night
    assert cloud_state.begin_night(tmp_path, KEY) and hub.log == ["pull"] and hub.claimed
    cloud_state._remember(tmp_path, old)
    hub = GitHub(monkeypatch, old)
    assert cloud_state.begin_night(tmp_path, KEY) and hub.log == []  # its own data is the newest

    hub = GitHub(monkeypatch, old)
    monkeypatch.setattr(cloud_state, "_marker", lambda data: tmp_path / "none")
    tonight = {"id": "new", "name": f"state-{stamp(datetime.now(timezone.utc))}.gpg", "state": "uploaded", "size": 1}
    monkeypatch.setattr(cloud_state, "pull", lambda *a: hub.assets.append(tonight) or old)
    assert not cloud_state.begin_night(tmp_path, KEY) and not hub.claimed  # the cloud did it during a slow download

    hub = GitHub(monkeypatch, old)
    monkeypatch.setattr(cloud_state, "pull", lambda *a: (_ for _ in ()).throw(RuntimeError("no download")))
    with pytest.raises(RuntimeError, match="no download"):  # never runs on old data, and frees the night for the cloud
        cloud_state.begin_night(tmp_path, KEY)
    assert not hub.claimed


@pytest.mark.parametrize("published", [True, False])
def test_the_computer_shares_its_night_only_when_the_site_was_published(tmp_path, monkeypatch, published):
    import dataclasses

    from quant import scheduler

    did, settings = [], dataclasses.replace(scheduler.get_settings(), data_dir=tmp_path)
    monkeypatch.setattr(scheduler, "get_settings", lambda: settings)
    monkeypatch.setattr(scheduler, "wait_online", lambda: True)
    monkeypatch.setattr(scheduler, "us_session", lambda: False)
    monkeypatch.setattr(scheduler, "_daily_cycle", lambda *a: did.append("cycle") or published)
    monkeypatch.setattr(cloud_state, "begin_night", lambda data, key: did.append("begin") or True)
    monkeypatch.setattr(cloud_state, "push", lambda data, key: did.append("push") or "state")
    monkeypatch.setattr(cloud_state, "end_claim", lambda: did.append("end"))
    monkeypatch.setattr(alerts, "main", lambda argv: did.append(argv[0]))
    monkeypatch.setenv("STATE_KEY", KEY)
    if published:
        scheduler.daily_cycle(publish_site=True)
        assert did == ["begin", "cycle", "signals", "push", "end"]  # what was alerted is stored with the rest
    else:
        with pytest.raises(RuntimeError, match="left to the cloud"):
            scheduler.daily_cycle(publish_site=True)
        assert did == ["begin", "cycle", "end"]
    did.clear()
    monkeypatch.setattr(cloud_state, "begin_night", lambda data, key: False)
    scheduler.daily_cycle(publish_site=True)
    monkeypatch.setattr(scheduler, "us_session", lambda: True)
    monkeypatch.setattr(cloud_state, "begin_night", lambda data, key: pytest.fail("prices aren't final"))
    scheduler.daily_cycle(publish_site=True)
    assert did == []


def test_us_session_hours():
    from quant.scheduler import EASTERN, us_session

    assert us_session(datetime(2026, 12, 23, 9, 0, tzinfo=EASTERN)) and us_session(datetime(2026, 12, 23, 16, 29, tzinfo=EASTERN))
    assert not us_session(datetime(2026, 12, 23, 17, 30, tzinfo=EASTERN)) and not us_session(datetime(2026, 12, 26, 12, 0, tzinfo=EASTERN))


@pytest.mark.skipif(not GPG, reason="needs gpg")
def test_a_restore_that_is_interrupted_puts_everything_back(tmp_path, monkeypatch):
    src, data = tmp_path / "src", tmp_path / "data"
    for folder, text in ((src, "new"), (data, "old")):
        (folder / "track").mkdir(parents=True)
        (folder / "track" / "log").write_text(text)
        con = sqlite3.connect(folder / "quant.db")
        con.execute(f"create table {text} (x)")
        con.commit()
        con.close()
    cloud_state.pack(src, tmp_path / "s.gpg", KEY)
    real = cloud_state.os.replace

    def locked(a, b):
        if Path(a).name == "track" and Path(a).parent == data:
            raise PermissionError("in use")
        real(a, b)

    monkeypatch.setattr(cloud_state.os, "replace", locked)
    with pytest.raises(PermissionError):
        cloud_state.unpack(tmp_path / "s.gpg", data, KEY)
    con = sqlite3.connect(data / "quant.db")
    assert con.execute("select name from sqlite_master").fetchall() == [("old",)]
    con.close()
    assert (data / "track" / "log").read_text() == "old"
