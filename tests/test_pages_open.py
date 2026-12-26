"""Opens every page of the site in a real browser with the last exported data, in English and Korean, and fails if one
shows an error or no heading. Needs Chrome or Edge and data/site (python -m quant.web.export), so it is skipped on a
fresh checkout. Live prices are switched off: what is checked is that the pages work without them."""

from __future__ import annotations

import functools
import http.server
import os
import re
import shutil
import subprocess
import threading
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "site" / "data"
BROWSER = next((p for p in (shutil.which("google-chrome"), shutil.which("chromium"), shutil.which("chrome"),
                            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe") if p and Path(p).exists()), None)
PAGES = ["start", "signals", "model", "case-study", "stock/AAPL", "stock/005930.KS", "global", "markets", "financials/AAPL", "credit", "credit/005930",
         "compare/AAPL,MSFT", "portfolio", "pairs", "quantum", "track-record", "status", "methodology", "changelog", "live"]
BROKEN = ("<h1>Data not available", "This page couldn't load", "이 페이지를 불러오지 못했습니다", "undefined</", ">NaN", "[object Object]")

pytestmark = pytest.mark.skipif(not BROWSER or not (DATA / "meta.json").exists(), reason="needs Chrome or Edge and an exported site")


WIDTHS = [360, 480, 641, 768, 1024, 1180, 1239, 1241, 1255, 1280, 1366, 1440, 1501, 1536, 1920]
# Loads the site in frames of every width and lists what overlaps in the header, runs out of it, or shows the menu twice (or not at all).
FIT = """<!doctype html><body><pre id="out">waiting</pre><script>
const W = %s, bad = [], done = [];
const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
for (const w of W) {
  const f = document.createElement("iframe"); f.style.cssText = `width:${w}px;height:700px;border:0`; f.src = "/index.html#/methodology";
  f.onload = () => setTimeout(() => {
    f.contentDocument.documentElement.classList.remove("framed");  // the site hides itself in frames (boot.js); here the frame is only a ruler
    f.contentDocument.querySelector(".framed-notice")?.remove(); f.contentDocument.querySelector("header.top").hidden = false;
    const d = f.contentDocument, bar = d.querySelector("header.top .bar"), nav = d.querySelector("#nav"), box = bar.getBoundingClientRect();
    const items = [...bar.children].filter((e) => e !== nav && seen(e)).concat([...nav.children].filter(seen)).map((e) => [e.id || e.innerText.trim().slice(0, 12), e.getBoundingClientRect()]);
    if (seen(nav) === seen(d.querySelector("#menu"))) bad.push(`${w}: full menu and menu button both ${seen(nav) ? "shown" : "hidden"}`);
    if (!seen(d.querySelector("#hsearch input")) || d.querySelector("#hsearch").getBoundingClientRect().width < 90) bad.push(`${w}: search box too small`);
    items.forEach(([n, a], i) => {
      if (a.right > box.right + 1) bad.push(`${w}: ${n} runs out of the header`);
      items.slice(i + 1).forEach(([m, b]) => { if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) bad.push(`${w}: ${n} overlaps ${m}`); });
    });
    done.push(w); if (done.length === W.length) document.querySelector("#out").textContent = "checked " + W.length + " " + JSON.stringify(bad);
  }, 3000);
  document.body.append(f);
}
</script>""" % WIDTHS


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/fit":
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(FIT.encode())

    def translate_path(self, path):
        path = path.split("?")[0].split("#")[0].lstrip("/")
        base = DATA.parent if path.startswith("data/") else ROOT / "docs"
        return str(base / (path or "index.html"))

    def log_message(self, *_):
        pass

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except ConnectionError:  # the browser closed before the file was sent
            pass


@pytest.fixture(scope="module")
def site():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}"
    srv.shutdown()


def dom(url: str, profile: Path, lang: str) -> str:
    env = {k: v for k, v in os.environ.items() if k != "PYTHONUTF8"}
    r = subprocess.run([BROWSER, "--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run", f"--user-data-dir={profile}", f"--lang={lang}", f"--accept-lang={lang}",
                        "--host-resolver-rules=MAP *.cnbc.com ~NOTFOUND, MAP *.binance.com ~NOTFOUND, MAP *.binance.vision ~NOTFOUND",
                        "--virtual-time-budget=12000", "--timeout=40000", "--dump-dom", url], capture_output=True, timeout=90, env=env)
    return r.stdout.decode("utf-8", "replace")


@pytest.mark.parametrize("lang", ["en", "ko"])
def test_every_page_opens(site, tmp_path, lang):
    def check(i):
        html = dom(f"{site}/#/{PAGES[i]}", tmp_path / f"{lang}{i}", lang)
        view = html[html.find('id="view"'):]
        problems = [b for b in BROKEN if b in view]
        if not re.search(r"<h1[^>]*>\s*\S", view):
            problems.append("no heading")
        return f"{PAGES[i]}: {problems}" if problems else None

    bad = [x for x in map(check, range(len(PAGES))) if x]  # one at a time: several at once starve the browser's virtual clock
    assert not bad, "; ".join(bad)


@pytest.mark.parametrize("lang", ["en", "ko"])
def test_the_header_fits_at_every_width(site, tmp_path, lang):
    out = re.search(r'<pre id="out">(.*?)</pre>', dom(f"{site}/fit", tmp_path / lang, lang), re.S).group(1)
    assert out == f"checked {len(WIDTHS)} []", out
