/* Live candlestick signal list (bottom of the Stock page): scans a list of stocks with Q.candleSignals on
 * daily candles loaded in the browser (CNBC; today's candle included while the market is open) and sorts them
 * into buy signals, sell signals, positions still open and setups waiting for tomorrow's confirming close.
 * Rescans every 5 minutes while the page is open. tests/test_signals_js.py checks the engine.
 */
(function () {
  "use strict";
  const LISTS = { watch: "Your watchlist and portfolio", us: "US large caps (40)", kr: "Korea large caps (20)", deep: "Deep-tier stocks" };
  const RECENT = 5, EVERY = 5 * 60000, CONCURRENCY = 6;
  const S = { list: new Set([store.get("signalList", "us")]), timer: null, results: [], scanned: 0, total: 0, at: null };

  async function symbolsFor(list) {
    const rows = (await screenerRows()).filter((r) => r.a === "s" && ok(r.cap));
    if (list === "us") return rows.filter((r) => r.m === "US").sort((a, b) => b.cap - a.cap).slice(0, 40).map((r) => r.s);
    if (list === "kr") return rows.filter((r) => /\.K[SQ]$/.test(r.s)).sort((a, b) => b.cap - a.cap).slice(0, 20).map((r) => r.s);
    if (list === "deep") return (await load("meta.json")).deep.map((t) => t.ticker);
    const held = ((store.get("portfolio", null) || {}).holdings || []).map((h) => h.sym);
    return [...new Set([...(await watchlist()), ...held])].filter((s) => Util.isTicker(s) && !/-USD$|^\^/.test(s)).slice(0, 60);
  }

  /** What the signals say about one stock now. */
  function classify(sym, h) {
    const d = { time: h.dates, open: h.open, high: h.high, low: h.low, close: h.close, volume: h.volume };
    const r = Q.candleSignals(d, { live: formingToday(d.time) }), n = d.close.length, last = r.state.last;
    const recent = last && n - 1 - last.i < RECENT;
    const setup = r.setups.slice().sort((a, b) => b.side - a.side)[0];
    const kind = recent ? last.side : r.state.inPosition ? "hold" : setup ? "setup" : "wait";
    return { sym, kind, r, last, setup, price: d.close[n - 1], date: d.time[n - 1], source: h.source };
  }

  async function scan(root, rows) {
    const syms = await symbolsFor([...S.list][0]);
    S.total = syms.length; S.scanned = 0;
    const out = [], queue = syms.slice();
    const worker = async () => {
      while (queue.length) {
        const sym = queue.shift();
        try { out.push(classify(sym, await window.LIVE.dailyHistory(sym, { fresh: true }))); } catch (e) { out.push({ sym, kind: "error", error: e.message }); }
        S.scanned++;
        if (!root.isConnected) return;  // the visitor left the page: stop fetching
        if (S.scanned % 4 === 0 || S.scanned === S.total) { S.results = out.slice(); draw(root, rows); }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    S.results = out; S.at = new Date();
    draw(root, rows);
  }

  const strength = (a) => (a && a.grade ? `<span class="badge ${a.grade === "Strong" ? "good" : "info"}">${esc(tr(a.grade))} · ${num(a.score, 1)}</span>` : "–");
  const when = (x) => `${esc(x.last.time)}${x.last.pending ? ` <span class="muted">${esc(tr("today, not final until the close"))}</span>` : ""}`;
  const backtest = (x) => (x.r.stats.trades ? `${x.r.stats.trades} · ${pct(x.r.stats.winRate, 0, false)} ${esc(tr("won"))}` : "–");
  const name = (rows, sym) => raw((rows.get(sym) || {}).n || "");

  function draw(root, rows) {
    const el = $("#sg-out", root);
    if (!el) return;
    const res = S.results, by = (k) => res.filter((x) => x.kind === k);
    const buys = by("buy").sort((a, b) => b.last.score - a.last.score || (a.last.time < b.last.time ? 1 : -1));
    const sells = by("sell").sort((a, b) => (b.last.score || 0) - (a.last.score || 0) || (a.last.time < b.last.time ? 1 : -1));
    const holds = by("hold"), setups = by("setup"), errors = by("error");
    const link = (sym) => routeLink("stock", sym);
    const progress = S.scanned < S.total ? `<p class="caption" role="status">${esc(tr(`Scanning ${S.scanned} of ${S.total}…`))}</p>` : "";
    el.innerHTML = `${progress}
      <div class="grid g2">
        <div><h3 class="h3"><span class="pos">▲</span> ${esc(tr("Buy signals"))} (${buys.length})</h3>${table([
          { h: "Stock", f: (x) => link(x.sym) }, { h: "Name", cls: "clip", f: (x) => name(rows, x.sym) },
          { h: "Signal date", f: when }, { h: "Pattern", f: (x) => esc(tr(x.last.pattern || "")) }, { h: "Strength", f: (x) => strength(x.last) },
          { h: "Price", r: 1, f: (x) => num(x.price, x.price >= 1000 ? 0 : 2) }, { h: "Stop", r: 1, f: (x) => num(x.r.state.stop, x.price >= 1000 ? 0 : 2) },
          { h: "Past signals here", r: 1, f: backtest }], buys, { empty: "No fresh buy signal in this list right now." })}</div>
        <div><h3 class="h3"><span class="neg">▼</span> ${esc(tr("Sell signals"))} (${sells.length})</h3>${table([
          { h: "Stock", f: (x) => link(x.sym) }, { h: "Name", cls: "clip", f: (x) => name(rows, x.sym) },
          { h: "Signal date", f: when }, { h: "Why", f: (x) => esc(tr(x.last.pattern || "Chandelier stop")) }, { h: "Strength", f: (x) => strength(x.last) },
          { h: "Price", r: 1, f: (x) => num(x.price, x.price >= 1000 ? 0 : 2) }, { h: "Trade", r: 1, f: (x) => `<span class="${tone(x.last.ret)}">${pct(x.last.ret)}</span>` },
          { h: "Past signals here", r: 1, f: backtest }], sells, { empty: "No fresh sell signal in this list right now." })}</div>
      </div>
      <details${holds.length + setups.length ? "" : " hidden"}><summary>${esc(tr(`Still holding (${holds.length}) and setups waiting for confirmation (${setups.length})`))}</summary>
        ${table([{ h: "Stock", f: (x) => link(x.sym) }, { h: "Status", f: (x) => (x.kind === "hold" ? esc(tr(`Holding since ${x.last.time}`))
          : `${x.setup.side > 0 ? "▲" : "▼"} ${esc(tr(x.setup.name))} ${esc(tr("formed; needs the next close to confirm"))}`) },
        { h: "Price", r: 1, f: (x) => num(x.price, x.price >= 1000 ? 0 : 2) }, { h: "Stop", r: 1, f: (x) => (x.kind === "hold" ? num(x.r.state.stop, x.price >= 1000 ? 0 : 2) : "–") },
        { h: "RSI", r: 1, f: (x) => num(x.r.state.rsi, 0) }], [...holds, ...setups])}</details>
      ${errors.length ? `<p class="caption">${esc(tr(`No prices for ${errors.length} stock(s): ${errors.map((x) => x.sym).join(", ")}.`))}</p>` : ""}
      ${S.at ? `<p class="caption">${esc(tr(`Scanned at ${S.at.toLocaleTimeString()}; rescans every 5 minutes while this page is open.`))}</p>` : ""}
      <p class="caption">"Fresh" means the signal fired in the last ${RECENT} trading days. A buy is a confirmed bullish candlestick reversal (Nison) scoring 3 or more
        once volume, RSI and the 200-day trend are counted; a sell is a confirmed bearish pattern or a close under the chandelier stop.
        "Past signals here" is how this rule's closed trades did on the same stock over the last two years.
        These are mechanical chart signals, not recommendations: they are often wrong, and they ignore news, valuation and your own situation.</p>`;
    csvFor(el, () => ({ cols: ["symbol", "signal", "date", "pending", "pattern", "grade", "score", "price", "stop", "past_trades", "past_win_rate"],
      rows: res.filter((x) => x.kind !== "error" && x.kind !== "wait").map((x) => [x.sym, x.kind, x.last ? x.last.time : x.date, x.last ? x.last.pending : "",
        x.last ? x.last.pattern : x.setup ? x.setup.name : "", x.last ? x.last.grade : "", x.last ? x.last.score : "", x.price, x.r.state.stop, x.r.stats.trades, x.r.stats.winRate]) }));
  }

  /** The section at the bottom of the Stock page. */
  async function section(container) {
    clearTimeout(S.timer);
    container.insertAdjacentHTML("beforeend", `<h2 id="signals" data-nofresh>${esc(tr("Live buy and sell signals"))} ${mq("candle-signals")}</h2>
      <p class="soft">${esc(tr("Candlestick reversal signals across a list of stocks, from live daily candles. A buy or sell signal here is the same one the chart marks above when you turn on \"Buy / sell signals\"."))}</p>
      <div class="controls" style="margin-top:0">${chips("sglist", Object.entries(LISTS), S.list, false)}
        <button class="btn" type="button" id="sg-rescan">Rescan now</button></div>
      <div id="sg-out"><div class="loading">Loading prices for the list…</div></div>`);
    await need("live");
    const rows = new Map((await screenerRows()).map((r) => [r.s, r]));
    const root = container;
    const run = () => {
      clearTimeout(S.timer);
      return scan(root, rows).catch((e) => { const el = $("#sg-out", root); if (el) el.innerHTML = errorBox(e.message, run); })
        .finally(() => { if (root.isConnected && $("#sg-out", root)) S.timer = setTimeout(run, EVERY); });
    };
    bindChips(root, "sglist", S.list, false, () => { store.set("signalList", [...S.list][0]); S.results = []; run(); });
    $("#sg-rescan", root).addEventListener("click", run);
    run();
  }
  window.SIGNALS = { section, stop: () => { clearTimeout(S.timer); S.timer = null; }, classify };
})();
