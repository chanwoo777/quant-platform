/* Buy and sell signal lists (bottom of the Stock page).
 * Whole market: the nightly scan of every US stock (OTC, unlisted and penny stocks included) and the global
 * universe (data/signals.json, quant/universe/signals.py), best 10 buys and sells after the visitor's filters.
 * Your watchlist and portfolio: a live scan with Q.signalMethod (the method the visitor picked) on daily candles loaded in the browser (CNBC;
 * today's candle included while the market is open), every 5 minutes while the page is open.
 * tests/test_signals_js.py checks the engine, tests/test_signal_scan.py the nightly scan.
 */
(function () {
  "use strict";
  const LISTS = { market: "Whole market: best 10", watch: "Your watchlist and portfolio (live)" };
  const RECENT = 5, EVERY = 5 * 60000, CONCURRENCY = 6, BEST = 10;
  const S = { list: new Set([Util.oneOf(store.get("signalList", "market"), Object.keys(LISTS), "market")]), timer: null, results: [], scanned: 0, total: 0, at: null,
    include: new Set(store.get("signalInclude", ["penny", "otc"])), region: new Set([store.get("signalRegion", "all")]) };
  const REGIONS = { all: "All markets", US: "US", Korea: "Korea", other: "Other markets" };

  async function symbolsFor() {
    const held = ((store.get("portfolio", null) || {}).holdings || []).map((h) => h.sym);
    return [...new Set([...(await watchlist()), ...held])].filter((s) => Util.isTicker(s) && !/-USD$|^\^/.test(s)).slice(0, 60);
  }

  /** What the signals say about one stock now. */
  function classify(sym, h) {
    const d = { time: h.dates, open: h.open, high: h.high, low: h.low, close: h.close, volume: h.volume };
    const r = Q.signalMethod(d, signalMethodId(), { live: formingToday(d.time) }), n = d.close.length, last = r.state.last;
    const recent = last && n - 1 - last.i < RECENT;
    const setup = r.setups.slice().sort((a, b) => b.side - a.side)[0];
    const kind = recent ? last.side : r.state.inPosition ? "hold" : setup ? "setup" : "wait";
    return { sym, kind, r, last, setup, price: d.close[n - 1], date: d.time[n - 1], source: h.source };
  }

  async function scan(root, rows) {
    const syms = await symbolsFor();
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
  const fp = (v) => (ok(v) ? num(v, v >= 1000 ? 0 : v >= 1 ? 2 : 4) : "–");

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
          { h: "Buy price", r: 1, f: (x) => fp(x.last.price) }, { h: "Now", r: 1, f: (x) => fp(x.price) },
          { h: "Since buy", r: 1, f: (x) => `<span class="${tone(x.r.state.open)}">${pct(x.r.state.open)}</span>` },
          { h: "Target (2:1)", r: 1, f: (x) => fp(x.r.state.target) }, { h: "Stop", r: 1, f: (x) => fp(x.r.state.stop) },
          { h: "Past signals here", r: 1, f: backtest }], buys, { empty: "No fresh buy signal in this list right now." })}</div>
        <div><h3 class="h3"><span class="neg">▼</span> ${esc(tr("Sell signals"))} (${sells.length})</h3>${table([
          { h: "Stock", f: (x) => link(x.sym) }, { h: "Name", cls: "clip", f: (x) => name(rows, x.sym) },
          { h: "Signal date", f: when }, { h: "Why", f: (x) => esc(tr(x.last.pattern || "Chandelier stop")) }, { h: "Strength", f: (x) => strength(x.last) },
          { h: "Bought", r: 1, f: (x) => fp(x.last.entryPrice) }, { h: "Sold at", r: 1, f: (x) => fp(x.last.price) },
          { h: "Profit", r: 1, f: (x) => `<b class="${tone(x.last.ret)}">${pct(x.last.ret)}</b>` },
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

  // --- whole market: the nightly scan --------------------------------------------------------------
  const marketOf = (x) => (x.market === "US" ? "US" : x.market === "Korea" ? "Korea" : "other");
  function keep(x) {
    if (x.penny && !S.include.has("penny")) return false;
    if (x.otc && !S.include.has("otc")) return false;
    const reg = [...S.region][0];
    return reg === "all" || marketOf(x) === reg;
  }
  function stockLink(rows, sym) {  // the Stock page knows the screener's stocks; any other ticker opens the Live chart
    return rows.has(sym) ? routeLink("stock", sym) : `<a href="#/live/${encodeURIComponent(sym)}"><b>${esc(sym)}</b></a>`;
  }
  function flags(x) {
    const f = [];
    if (x.penny) f.push(`<span class="badge warn" title="${esc(tr("Under $5 a share: thin trading, wide spreads and big jumps are common"))}">${esc(tr("Penny"))}</span>`);
    if (x.otc) f.push(`<span class="badge warn" title="${esc(tr("Traded over the counter, not on an exchange: fewer disclosure rules, prices can be stale"))}">${esc(tr(x.venue === "OTC" ? "OTC" : "Unlisted"))}</span>`);
    if (x.market === "US" && ok(x.adv) && x.adv < 1e5) f.push(`<span class="badge bad" title="${esc(tr("Under $100K traded a day on average"))}">${esc(tr("Illiquid"))}</span>`);
    return f.join(" ");
  }
  function drawMarket(root, rows, doc) {
    const el = $("#sg-out", root);
    if (!el) return;
    const method = signalMethodId(), m = (doc.methods || {})[method] || { buys: [], sells: [], n_buys: 0, n_sells: 0, holding: 0 };
    const buys = m.buys.filter(keep).slice(0, BEST), sells = m.sells.filter(keep).slice(0, BEST);
    const dp = (v) => (!ok(v) ? 2 : v >= 1000 ? 0 : v >= 1 ? 2 : 4), px = (v) => num(v, dp(v));
    const when = (x) => `${esc(x.date)}${x.bars_ago ? ` <span class="muted">${esc(tr(`${x.bars_ago} session(s) ago`))}</span>` : ""}`;
    const head = [{ h: "#", r: 1, f: (x) => String(x.rank) },
      { h: "Stock", f: (x) => `${stockLink(rows, x.s)} ${flags(x)}` }, { h: "Name", cls: "clip", f: (x) => raw(x.n || "") }];
    const tail = [{ h: "Strength", f: (x) => (x.grade ? `<span class="badge ${x.grade === "Strong" ? "good" : "info"}">${esc(tr(x.grade))} · ${num(x.score, 1)}</span>` : "–") },
      { h: "Past signals here", r: 1, f: (x) => (x.trades ? `${x.trades} · ${pct(x.win, 0, false)} ${esc(tr("won"))}` : "–") },
      { h: "$ traded / day (US)", r: 1, f: (x) => (x.market === "US" ? money(x.adv, 0) : "–") }];
    // buys: where you'd have bought, where it is now, and the exits the rule watches
    const buyCols = [...head, { h: "Bought on", f: when }, { h: "Buy price", r: 1, f: (x) => px(x.entry) }, { h: "Now", r: 1, f: (x) => px(x.price) },
      { h: "Since buy", r: 1, f: (x) => `<span class="${tone(x.open_ret)}">${pct(x.open_ret)}</span>` },
      { h: "Target (2:1)", r: 1, f: (x) => (ok(x.target) ? `${px(x.target)} <span class="muted">${pct(x.target / x.entry - 1)}</span>` : "–") },
      { h: "Stop", r: 1, f: (x) => (ok(x.stop) ? `${px(x.stop)} <span class="muted">${pct(x.stop / x.entry - 1)}</span>` : "–") }, ...tail];
    // sells: what the trade earned from its buy signal to this sell signal
    const sellCols = [...head, { h: "Sold on", f: when }, { h: "Why", f: (x) => esc(tr(x.reason === "stop" ? "Chandelier stop" : x.pattern || methodName(method))) },
      { h: "Bought", f: (x) => (ok(x.entry) ? `${px(x.entry)} <span class="muted">${esc(x.entry_date || "")}</span>` : "–") }, { h: "Sold at", r: 1, f: (x) => px(x.exit) },
      { h: "Profit", r: 1, f: (x) => `<b class="${tone(x.ret)}">${pct(x.ret)}</b>` }, ...tail];
    const ranked = (list) => list.map((x, i) => Object.assign({ rank: i + 1 }, x));
    const c = doc.counts;
    el.innerHTML = `
      <div class="controls" style="margin-top:0">
        <div class="control"><label for="sg-method">Signal method</label><select id="sg-method">${Q.SIGNAL_METHODS.map((x) =>
          `<option value="${x.id}"${x.id === method ? " selected" : ""}>${esc(x.name)}${x.likes ? ` · ${x.likes} ♥` : ""}</option>`).join("")}</select></div>
        <div class="control"><span class="label">Include</span>${chips("sginc", [["penny", "Penny stocks (under $5)"], ["otc", "OTC and unlisted"]], S.include, true)}</div>
        <div class="control"><span class="label">Market</span>${chips("sgreg", Object.entries(REGIONS), S.region, false)}</div>
      </div>
      <h3 class="h3"><span class="pos">▲</span> ${esc(tr(`Best ${BEST} buy signals`))} · ${esc(tr(methodName(method)))}</h3>
      ${table(buyCols, ranked(buys), { empty: "No current buy signal passes these filters." })}
      <h3 class="h3" style="margin-top:22px"><span class="neg">▼</span> ${esc(tr(`Best ${BEST} sell signals`))} · ${esc(tr(methodName(method)))}</h3>
      ${table(sellCols, ranked(sells), { empty: "No current sell signal passes these filters." })}
      <p class="caption">${esc(tr(`Scanned ${c.scanned.toLocaleString("en-US")} stocks after the ${doc.as_of} close: every US stock with a ticker (${c.otc.toLocaleString("en-US")} of them over the counter or unlisted), penny stocks included, and the global universe. ${m.n_buys.toLocaleString("en-US")} current buy and ${m.n_sells.toLocaleString("en-US")} current sell signals with this method; the best are shown.`))}</p>
      <p class="caption">"Buy price" is the close on the signal day; "Target" is twice the distance from there to the first stop (2:1, like TradingView's Long Position tool) and
        "Stop" is the trailing chandelier stop the rule sells at; a sell's "Profit" runs from its own buy signal to the sell. "Best" means the highest signal score
        (pattern or script, plus volume and trend confirmations), then the most recent, then how this rule's past trades did on the same stock, then the most traded.
        A signal stays current for ${doc.fresh_sessions} sessions. Penny, OTC and illiquid stocks are flagged: their candles are often gapped or stale, so signals
        there fail more often, and their prices can move far on small orders. These are mechanical chart signals, not recommendations: they are often wrong,
        and they ignore news, valuation and your own situation. Companies with no traded shares (private firms) have no prices, so no signals.</p>`;
    $("#sg-method", el).addEventListener("change", (e) => { store.set("signalMethod", e.target.value); drawMarket(root, rows, doc); });
    bindChips(el, "sginc", S.include, true, () => { store.set("signalInclude", [...S.include]); drawMarket(root, rows, doc); });
    bindChips(el, "sgreg", S.region, false, () => { store.set("signalRegion", [...S.region][0]); drawMarket(root, rows, doc); });
    csvFor(el, () => ({ cols: ["rank", "side", "method", "symbol", "name", "market", "venue", "penny", "otc", "signal_date", "pattern", "grade", "score",
      "buy_price", "buy_date", "price_now", "since_buy", "sell_price", "profit", "target", "stop", "past_trades", "past_win_rate", "avg_dollar_volume"],
    rows: [...ranked(buys).map((x) => ["buy", x]), ...ranked(sells).map((x) => ["sell", x])].map(([side, x]) => [x.rank, side, method, x.s, x.n, x.market, x.venue,
      x.penny, x.otc, x.date, x.pattern, x.grade, x.score, x.entry, x.entry_date, x.price, x.open_ret, x.exit, x.ret, x.target, x.stop, x.trades, x.win, x.adv]) }));
  }

  /** The section at the bottom of the Stock page. */
  async function section(container) {
    clearTimeout(S.timer);
    container.insertAdjacentHTML("beforeend", `<h2 id="signals" data-nofresh>${esc(tr("Buy and sell signals"))} ${mq("signal-methods")}</h2>
      <p class="soft">${esc(tr("Candlestick reversal signals: the strongest across the whole market from last night's scan, or your own stocks live. A buy or sell signal here is the same one the chart marks above when you turn on \"Buy / sell signals\"."))}</p>
      <div class="controls" style="margin-top:0">${chips("sglist", Object.entries(LISTS), S.list, false)}
        <button class="btn" type="button" id="sg-rescan">Rescan now</button><span id="sg-fresh"></span></div>
      <div id="sg-out"><div class="loading">Loading the signals…</div></div>`);
    const rows = new Map((await screenerRows()).map((r) => [r.s, r]));
    const root = container;
    const run = async () => {
      clearTimeout(S.timer);
      const el = $("#sg-out", root), fr = $("#sg-fresh", root);
      if (!el) return;
      $("#sg-rescan", root).hidden = [...S.list][0] === "market";
      if ([...S.list][0] === "market") {
        try {
          const doc = await load("signals.json");
          if (fr) fr.innerHTML = fresh({ provider: "Nightly scan", label: "Market-wide signal scan", asOf: doc.as_of, expect: 1 });
          drawMarket(root, rows, doc);
        } catch (e) {
          el.innerHTML = `<div class="unavail"><span class="state amber">● not published yet</span> ${esc(tr("The market-wide scan runs with the nightly update; until its first run, use your watchlist and portfolio (live)."))}</div>`;
        }
        return;
      }
      if (fr) fr.innerHTML = "";
      await need("live");
      return scan(root, rows).catch((e) => { const box = $("#sg-out", root); if (box) box.innerHTML = errorBox(e.message, run); })
        .finally(() => { if (root.isConnected && $("#sg-out", root) && [...S.list][0] === "watch") S.timer = setTimeout(run, EVERY); });
    };
    bindChips(root, "sglist", S.list, false, () => { store.set("signalList", [...S.list][0]); S.results = []; run(); });
    $("#sg-rescan", root).addEventListener("click", run);
    run();
  }
  window.SIGNALS = { section, stop: () => { clearTimeout(S.timer); S.timer = null; }, classify };
})();
