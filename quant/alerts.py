"""Phone and email alerts from the nightly run.

    python quant/alerts.py signals --data data      # new signals on your stocks, and the market's strongest
    python quant/alerts.py failed --link <run url>  # the nightly run failed
    python quant/alerts.py late --site <gh-pages>   # the nightly run is overdue
    python quant/alerts.py test                     # check that alerts arrive

Settings (GitHub Actions secrets; none is ever published):
  NTFY_TOPIC          phone: a private topic name of the free ntfy app (https://ntfy.sh). Anyone who knows the
                      name can read the alerts, so it is long and random.
  ALERT_EMAIL         email: a Gmail address, with ALERT_EMAIL_PASSWORD, a Google app password for it. Alerts
                      are sent from this address to itself.
  ALERT_TICKERS       your stocks, separated by commas (AAPL,005930.KS). Without it: the site's ten core stocks.

Standard library only, so the failure alert works even when installing the packages is what failed. The Actions
log is public: this prints how many signals were sent, never which stocks.
"""

from __future__ import annotations

import argparse
import json
import os
import smtplib
import urllib.request
from datetime import datetime, time, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path

SITE = "https://chanwoo777.github.io/quant-platform/"
CORE = ("AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "JPM", "XOM", "JNJ", "TSLA")
METHODS = {"candles": "Candlesticks", "squeeze": "Squeeze Momentum", "supertrend": "SuperTrend", "utbot": "UT Bot",
           "wavetrend": "WaveTrend", "chandelier": "Chandelier Exit", "rangefilter": "Range Filter"}
NOTE = "Research only, not a recommendation. In testing, these signals did worse than the S&P 500 after costs."
RUN_AT = time(22, 17)  # UTC, Monday to Friday: the first schedule in .github/workflows/nightly.yml
LATE_AFTER, LATE_UNTIL = timedelta(hours=11), timedelta(hours=19)


def read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def price(x) -> str:
    return f"{x:,.0f}" if x >= 1000 else f"{x:,.2f}" if x >= 1 else f"{x:.4f}"


def signal_message(fresh: list[dict], best: list[dict], tickers: list[str], sent: set[str]) -> tuple[str, str, set[str], int]:
    """(title, text, keys to remember, signals on your stocks). `fresh` holds every method's signals of the last two
    sessions, so one that Yahoo delivered a day late is still sent, and `sent` keeps it from being sent twice."""
    def key(r, method):
        return f"{r['s']}|{r['side']}|{method}|{r['date']}"

    wanted, groups, keys = {t.upper() for t in tickers}, {}, set()
    for r in fresh:
        if r["s"].upper() in wanted and key(r, r["method"]) not in sent:
            groups.setdefault((r["s"], r["side"], r["date"]), []).append(r)
            keys.add(key(r, r["method"]))
    lines = []
    for (sym, side, date), rows in sorted(groups.items(), key=lambda g: (-len(g[1]), g[0])):
        names = ", ".join(METHODS.get(r["method"], r["method"]) for r in rows)
        r = rows[0]
        stop = next((x["stop"] for x in rows if x.get("stop")), None)
        lines.append(f"{sym} {side} signal at {price(r['price'])} ({date[5:]}): {names}"
                     + (f". Stop level {price(stop)}" if stop and side == "buy" else ""))
    top = [r for r in best if key(r, "market") not in sent][:3]
    keys |= {key(r, "market") for r in top}
    n = len(groups)
    title = f"{n} new signal{'' if n == 1 else 's'} on your stocks" if n else "No new signals on your stocks"
    parts = ["\n".join(lines)] if lines else []
    if top:
        parts.append("Strongest new buy signals in the market: " + "; ".join(f"{r['s']} {price(r['price'])}" for r in top))
    return title, "\n\n".join([*parts, NOTE]), keys, n


def overdue(generated_at: str, now: datetime) -> bool:
    """True from 11 to 19 hours after a scheduled run that never updated the signal list: after the last start time,
    and short enough that the half-hourly check doesn't repeat itself for days."""
    due = datetime.combine(now.date(), RUN_AT, timezone.utc)
    while due > now or due.weekday() >= 5:
        due -= timedelta(days=1)
    return LATE_AFTER <= now - due <= LATE_UNTIL and datetime.fromisoformat(generated_at) < due


# --- sending ----------------------------------------------------------------------------------------

def send(title: str, text: str, link: str = SITE, urgent: bool = False, env=os.environ) -> list[str]:
    """Send to every channel that is set up; returns the ones that worked. One failing doesn't stop the other,
    and the error text is left out because it can hold the address."""
    done, topic, mail, password = [], *(env.get(k, "").strip() for k in ("NTFY_TOPIC", "ALERT_EMAIL", "ALERT_EMAIL_PASSWORD"))
    if topic:
        body = json.dumps({"topic": topic, "title": title, "message": text, "click": link, "priority": 4 if urgent else 3}).encode()
        try:
            req = urllib.request.Request("https://ntfy.sh", data=body, headers={"Content-Type": "application/json", "User-Agent": "quant-platform"})
            with urllib.request.urlopen(req, timeout=30):
                done.append("phone")
        except OSError as exc:
            print(f"phone alert failed ({type(exc).__name__})")
    if mail and password:
        msg = EmailMessage()
        msg["Subject"], msg["From"], msg["To"] = f"Quant Platform: {title}", mail, mail
        msg.set_content(f"{text}\n\n{link}")
        try:
            with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=30) as smtp:
                smtp.login(mail, password)
                smtp.send_message(msg)
                done.append("email")
        except (OSError, smtplib.SMTPException) as exc:
            print(f"email alert failed ({type(exc).__name__})")
    if not topic and not (mail and password):
        print("alerts are not set up: add NTFY_TOPIC, or ALERT_EMAIL and ALERT_EMAIL_PASSWORD, as repository secrets")
    return done


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Send phone and email alerts.")
    parser.add_argument("kind", choices=("signals", "failed", "late", "test"))
    parser.add_argument("--data", type=Path, default=Path("data"))
    parser.add_argument("--site", type=Path)
    parser.add_argument("--link", default=SITE)
    args = parser.parse_args(argv)
    if args.kind == "test":
        done = send("Test alert", "Alerts from your Quant Platform work.")
    elif args.kind == "failed":
        done = send("Nightly update failed", "The site keeps its last good data. Tap to see which step failed.", args.link, urgent=True)
    elif args.kind == "late":
        if not overdue(read(args.site / "data" / "signals.json")["generated_at"], datetime.now(timezone.utc)):
            return 0
        done = send("Nightly update is late", "The signal list wasn't updated by last night's run. The site keeps its last good data.",
                    f"{SITE}#/status", urgent=True)
    else:
        folder = args.data / "signals"
        record = folder / "alerted.json"
        sent = read(record) if record.exists() else []
        tickers = [t.strip() for t in os.environ.get("ALERT_TICKERS", "").split(",") if t.strip()] or list(CORE)
        best = [r for r in read(folder / "signals.json")["methods"]["candles"]["buys"] if r["bars_ago"] == 0]
        title, text, keys, n = signal_message(read(folder / "fresh.json"), best, tickers, set(sent))
        done = send(title, text, f"{SITE}#/stock")
        if done:
            record.write_text(json.dumps((sent + sorted(keys))[-3000:]), encoding="utf-8")
        print(f"{n} signals on {len(tickers)} chosen stocks")
    print(f"alert sent: {', '.join(done) or 'nowhere'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
