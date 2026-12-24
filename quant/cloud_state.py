"""The nightly job's working data, kept between runs on GitHub's servers.

    python -m quant.cloud_state push            # pack data/, encrypt it, upload it, keep the newest 3
    python -m quant.cloud_state pull            # download the newest copy and unpack it into data/
    python -m quant.cloud_state fresh           # exit 0 when tonight's update is done, or the owner's computer is doing it

In GitHub Actions the two halves run on separate machines (.github/workflows/nightly.yml): the one that installs
packages and reads data from the internet has the key but can't write to the repository, and the one that can
write runs no outside code and only ever sees the encrypted file:

    download FILE, upload FILE                  # the encrypted file, from and to GitHub
    unpack FILE, pack FILE                      # the encrypted file, to and from data/

A GitHub runner starts empty, but the nightly cycle builds on what it already has: price history, the paper
portfolio, fundamentals collected over several nights and the append-only signal log. That data is stored as an
asset of a draft release, which only people with write access can see, and is encrypted with STATE_KEY as well
(AES-256, gpg), because the repository is public and the prices and headlines in it are not ours to republish.

The owner's computer can do a night too (quant/scheduler.py --publish-site). Both then continue one signal log and
one paper portfolio, because a night is done by one of them only: `begin_night` leaves it to the cloud when the
cloud did it or is doing it; otherwise it puts a small "laptop-" note beside the stored copies, which the cloud's
start times respect for CLAIM_FOR, and takes over the newest copy. The computer stores its data when it is done.

Needs the GitHub CLI (GH_TOKEN in Actions, your own login on a computer) and gpg. Standard library only.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

log = logging.getLogger("quant.cloud_state")

REPO = "chanwoo777/quant-platform"
TAG = "nightly-state"
KEEP = 3
NIGHT_HOUR = 22  # UTC, Monday to Friday: after the US close all year, and before the first start time in nightly.yml
CLAIM_FOR = timedelta(hours=3)  # a computer that was switched off mid-run holds the cloud back no longer than this
# Everything a run reads from an earlier one. Left out: logs, the built site and SQLite's side files.
PARTS = ("quant.db", "universe", "signals", "track", "cache", "briefs", "quantum.json", "changelog.json")


def _run(args: list[str], **kw) -> subprocess.CompletedProcess:
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    done = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL,
                          creationflags=flags, **kw)
    if done.returncode:
        raise RuntimeError(f"{Path(args[0]).stem} {args[1] if len(args) > 1 else ''} failed: {done.stderr.strip()[-500:]}")
    return done


def _posix(path: Path) -> str:
    """The path as gpg wants it: Git for Windows' gpg takes C:/x for a relative path in places, /c/x never."""
    text = path.as_posix()
    return f"/{text[0].lower()}{text[2:]}" if text[1:2] == ":" else text


def _gpg(args: list[str], key: str) -> None:
    exe = shutil.which("gpg") or r"C:\Program Files\Git\usr\bin\gpg.exe"  # Git for Windows ships one
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
        secret = Path(home) / "key"
        secret.write_text(key, encoding="utf-8")
        _run([exe, "--batch", "--yes", "--quiet", "--no-symkey-cache", "--pinentry-mode", "loopback",
              "--passphrase-file", _posix(secret), *args], env={**os.environ, "GNUPGHOME": _posix(Path(home))})


def pack(data_dir: Path, target: Path, key: str) -> int:
    """data_dir's PARTS as one encrypted archive at `target`; returns its size in bytes."""
    with tempfile.TemporaryDirectory() as tmp:
        plain = Path(tmp) / "state.tar.zst"
        with tarfile.open(plain, "w:zst") as tar:
            for part in PARTS:
                src = data_dir / part
                if not src.exists():
                    continue
                if part.endswith(".db"):  # a consistent copy, with whatever is still in the write-ahead log
                    copy = Path(tmp) / part
                    a, b = sqlite3.connect(src), sqlite3.connect(copy)
                    try:
                        a.backup(b)
                    finally:
                        a.close()
                        b.close()
                    src = copy
                tar.add(src, arcname=part)
        _gpg(["--symmetric", "--cipher-algo", "AES256", "--compress-algo", "none", "--output", _posix(target), _posix(plain)], key)
    return target.stat().st_size


def unpack(source: Path, data_dir: Path, key: str) -> list[str]:
    """Decrypt `source` and put its parts into data_dir, replacing the ones there. Nothing in data_dir changes
    unless the whole archive decrypts and unpacks."""
    data_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=data_dir, ignore_cleanup_errors=True) as tmp:
        plain, fresh = Path(tmp) / "state.tar.zst", Path(tmp) / "fresh"
        _gpg(["--decrypt", "--output", _posix(plain), _posix(source)], key)
        with tarfile.open(plain, "r:zst") as tar:
            tar.extractall(fresh, filter="data")
        parts = [p for p in PARTS if (fresh / p).exists()]
        if "quant.db" not in parts:
            raise RuntimeError("the stored copy has no database")
        replaced, aside = [], Path(tmp) / "old"
        aside.mkdir()
        try:
            for part in parts:
                if (data_dir / part).exists():
                    os.replace(data_dir / part, aside / part)
                replaced.append(part)
                os.replace(fresh / part, data_dir / part)
        except OSError:  # on Windows a file that another program has open can't be moved: put everything back
            for part in reversed(replaced):
                if (data_dir / part).exists():
                    os.replace(data_dir / part, fresh / part)
                if (aside / part).exists():
                    os.replace(aside / part, data_dir / part)
            raise
        for side in ("quant.db-wal", "quant.db-shm"):  # they belong to the replaced database
            (data_dir / side).unlink(missing_ok=True)
    return parts


# --- the draft release ------------------------------------------------------------------------------

def _release() -> dict | None:
    found = json.loads(_run(["gh", "api", f"repos/{REPO}/releases?per_page=100"]).stdout)
    return next((r for r in found if r["draft"] and r["name"] == TAG), None)


def _copies(release: dict | None) -> list[dict]:
    """Finished uploads, newest first (the names sort by time)."""
    assets = [a for a in (release or {}).get("assets", []) if a["name"].startswith("state-") and a["state"] == "uploaded"]
    return sorted(assets, key=lambda a: a["name"], reverse=True)


def _stamp(asset: dict) -> datetime:
    return datetime.strptime(asset["name"].split("-")[1].split(".")[0], "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)


def _add(release: dict, kind: str, file: Path) -> str:
    name = f"{kind}-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}.{'gpg' if kind == 'state' else 'txt'}"
    _run(["gh", "api", "-X", "POST", f"{release['upload_url'].split('{')[0]}?name={name}", "-H", "Content-Type: application/octet-stream", "--input", str(file)])
    return name


def _claims(release: dict | None) -> list[dict]:
    return [a for a in (release or {}).get("assets", []) if a["name"].startswith("laptop-")]


def night_start(now: datetime) -> datetime:
    """When the current night began: the last Monday-to-Friday 22:00 UTC."""
    start = now.replace(hour=NIGHT_HOUR, minute=0, second=0, microsecond=0)
    while start > now or start.weekday() >= 5:
        start -= timedelta(days=1)
    return start


def night_done(release: dict | None, now: datetime) -> bool:
    copies = _copies(release)
    return bool(copies) and _stamp(copies[0]) >= night_start(now)


def night_claimed(release: dict | None, now: datetime) -> bool:
    return any(now - _stamp(a) < CLAIM_FOR for a in _claims(release))


def upload(file: Path) -> str:
    """Store an encrypted file as the newest copy and drop all but the newest KEEP."""
    with open(file, "rb") as fh:
        head = fh.read(1)
    if not head or head[0] not in (0x8C, 0xC3):  # how a passphrase-encrypted OpenPGP file starts
        raise RuntimeError("that file isn't encrypted, so it isn't uploaded")
    release = _release()
    if release is None:
        release = json.loads(_run(["gh", "api", "-X", "POST", f"repos/{REPO}/releases", "-f", f"tag_name={TAG}", "-f", f"name={TAG}",
                                   "-F", "draft=true", "-f", "body=The nightly job's encrypted working data (quant/cloud_state.py). Keep this as a draft."]).stdout)
    name, size = _add(release, "state", file), file.stat().st_size
    stored = _copies(_release())
    if not stored or stored[0]["name"] != name or stored[0]["size"] != size:
        raise RuntimeError("the upload didn't arrive complete; the older copies are untouched")
    for old in stored[KEEP:]:
        _run(["gh", "api", "-X", "DELETE", f"repos/{REPO}/releases/assets/{old['id']}"])
    log.info("stored %s (%.0f MB, encrypted)", name, size / 1e6)
    return name


def download(file: Path) -> str:
    """Save the newest stored copy, still encrypted, as `file`."""
    copies = _copies(_release())
    if not copies:
        raise RuntimeError("no stored copy yet; run `python -m quant.cloud_state push` once from the computer that has the data")
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    with open(file, "wb") as fh:
        done = subprocess.run(["gh", "api", f"repos/{REPO}/releases/assets/{copies[0]['id']}", "-H", "Accept: application/octet-stream"],
                              stdout=fh, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, creationflags=flags)
    if done.returncode or file.stat().st_size != copies[0]["size"]:
        raise RuntimeError(f"download failed: {done.stderr.decode(errors='replace')[-300:]}")
    log.info("downloaded %s", copies[0]["name"])
    return copies[0]["name"]


# --- the owner's computer -----------------------------------------------------------------------------

def _patiently(fn, *args, tries: int = 5, wait: float = 60.0):
    """GitHub or the Wi-Fi can fail for a moment, above all right after a wake."""
    for left in range(tries - 1, -1, -1):
        try:
            return fn(*args)
        except (RuntimeError, OSError) as exc:
            if not left:
                raise
            log.warning("%s; trying again in %.0f s", str(exc)[:200], wait)
            time.sleep(wait)


def _marker(data_dir: Path) -> Path:
    return data_dir / "logs" / "cloud_copy.txt"  # the stored copy this computer's data continues from


def _remember(data_dir: Path, name: str) -> None:
    _marker(data_dir).parent.mkdir(parents=True, exist_ok=True)
    _marker(data_dir).write_text(name, encoding="utf-8")


def push(data_dir: Path, key: str) -> str:
    with tempfile.TemporaryDirectory() as tmp:
        file = Path(tmp) / "state.gpg"
        pack(data_dir, file, key)
        name = _patiently(upload, file)
    _remember(data_dir, name)
    return name


def pull(data_dir: Path, key: str) -> str:
    with tempfile.TemporaryDirectory() as tmp:
        file = Path(tmp) / "state.gpg"
        name = _patiently(download, file)
        unpack(file, data_dir, key)
    _remember(data_dir, name)
    return name


def cloud_running() -> bool:
    runs = json.loads(_run(["gh", "run", "list", "--repo", REPO, "--workflow", "nightly.yml", "--limit", "10", "--json", "status"]).stdout)
    return any(r["status"] != "completed" for r in runs)


def end_claim() -> None:
    for a in _claims(_release()):
        _run(["gh", "api", "-X", "DELETE", f"repos/{REPO}/releases/assets/{a['id']}"])


def _claim() -> None:
    end_claim()
    release = _release()
    if release:  # without one nothing is stored yet, so the cloud can't run either
        with tempfile.TemporaryDirectory() as tmp:
            note = Path(tmp) / "note.txt"
            note.write_text("The owner's computer is doing tonight's update.", encoding="utf-8")
            _add(release, "laptop", note)


def begin_night(data_dir: Path, key: str, wait: float = 90 * 60, poll: float = 60.0) -> bool:
    """Take tonight's update for this computer, with the newest stored data in data_dir. False when the cloud did it,
    or is still busy after `wait` seconds. Raises, and leaves the night to the cloud, when GitHub can't be reached."""
    def done() -> bool:
        return night_done(_patiently(_release), datetime.now(timezone.utc))

    if done():
        log.info("tonight's update is already done and stored; nothing to do")
        return False
    try:
        _patiently(_claim)  # first the claim, then the look: a cloud run that starts now sees it and stops
        deadline, waited = time.monotonic() + wait, False
        while _patiently(cloud_running):
            if time.monotonic() >= deadline:
                log.warning("a cloud run is still going after %.0f minutes, so tonight is left to it", wait / 60)
                end_claim()
                return False
            if not waited:
                log.info("a cloud run is going; waiting for it to finish")
            waited = True
            time.sleep(poll)
        if waited:
            if done():
                log.info("the cloud did tonight's update; nothing to do")
                end_claim()
                return False
            _patiently(_claim)
        copies = _copies(_patiently(_release))
        have = _marker(data_dir).read_text(encoding="utf-8").strip() if _marker(data_dir).exists() else ""
        if copies and copies[0]["name"] != have:
            log.info("continuing from the cloud's data: %s", pull(data_dir, key))
            if done():  # a download over slow Wi-Fi can outlast the claim
                log.info("the cloud did tonight's update meanwhile; nothing to do")
                end_claim()
                return False
            _patiently(_claim)
    except BaseException:
        try:
            end_claim()
        except (RuntimeError, OSError):
            pass  # it expires by itself
        raise
    return True


def _key(root: Path) -> str:
    env = {}
    if (root / ".env").exists():
        env = dict(line.split("=", 1) for line in (root / ".env").read_text(encoding="utf-8").splitlines() if "=" in line and not line.startswith("#"))
    key = (os.getenv("STATE_KEY") or env.get("STATE_KEY", "")).strip()
    if len(key) < 20:
        raise SystemExit("STATE_KEY is missing: it is a GitHub Actions secret, and a line in .env on the owner's computer")
    return key


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Store or restore the nightly job's working data.")
    parser.add_argument("action", choices=("push", "pull", "fresh", "download", "upload", "pack", "unpack"))
    parser.add_argument("file", nargs="?", type=Path, help="the encrypted file, for download, upload, pack and unpack")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    if args.action == "fresh":
        release, now = _release(), datetime.now(timezone.utc)
        done, claimed = night_done(release, now), night_claimed(release, now)
        log.info("tonight's update: %s", "done" if done else "the owner's computer is doing it" if claimed else "not done yet")
        return 0 if done or claimed else 1
    if args.action not in ("push", "pull") and args.file is None:
        parser.error(f"{args.action} needs a file")
    root = Path(__file__).resolve().parent.parent
    data_dir = Path(os.getenv("DATA_DIR") or root / "data")
    if args.action == "download":
        download(args.file)
    elif args.action == "upload":
        upload(args.file)
    elif args.action == "pack":
        log.info("packed and encrypted %.0f MB", pack(data_dir, args.file, _key(root)) / 1e6)
    elif args.action == "unpack":
        log.info("restored %s", ", ".join(unpack(args.file, data_dir, _key(root))))
    else:
        (push if args.action == "push" else pull)(data_dir, _key(root))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
