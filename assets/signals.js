/* Chart signals: their own page (#/signals), and a short list at the bottom of the Stock page.
 * First what each method really earned (every closed trade of the scan's window, after costs, beside the S&P 500 over
 * the same days), then the signals, then the forward record of what was shown here (quant/universe/signal_log.py).
 * Whole market: the nightly scan of every US stock (OTC, unlisted and penny stocks included) and the global
 * universe (data/signals.json, quant/universe/signals.py), best 10 buys and sells after the visitor's filters.
 * Your watchlist and portfolio: a live scan with Q.signalMethod (the method the visitor picked) on daily candles loaded in the browser (CNBC;
 * today's candle included while the market is open), every 5 minutes while the page is open.
 * tests/test_signals_js.py checks the engine, tests/test_signal_scan.py the nightly scan.
 */
(function () {
  "use strict";
  const LISTS = { market: "Whole market", watch: "Your watchlist and portfolio (live)" };
  const RECENT = 5, EVERY = 5 * 60000, CONCURRENCY = 6, BEST = 10;
  const S = { list: new Set([Util.oneOf(store.get("signalList", "market"), Object.keys(LISTS), "market")]), timer: null, results: [], scanned: 0, total: 0, at: null,
    include: new Set(store.get("signalInclude", [])), region: new Set([store.get("signalRegion", "US")]) };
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

  const strength = (a) => (a && a.grade ? `<span class="badge">${num(a.score, 1)}</span>` : "–");
  const when = (x) => `${esc(x.last.time)}${x.last.pending ? ` <span class="muted">${esc(tr("today, not final until the close"))}</span>` : ""}`;
  const MIN_TRADES = 20;
  const few = (n) => `${n} · <span class="muted">${esc(tr("too few to judge"))}</span>`;
  const backtest = (x) => (x.r.stats.trades && x.r.stats.trades < MIN_TRADES ? few(x.r.stats.trades) : x.r.stats.trades ? `${x.r.stats.trades} · ${pct(x.r.stats.winRate, 0, false)} ${esc(tr("won"))}` : "–");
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
          { h: "Signal date", f: when }, { h: "Pattern", f: (x) => esc(tr(x.last.pattern || "")) }, { h: "Confirmations", f: (x) => strength(x.last) },
          { h: "Buy price", r: 1, f: (x) => fp(x.last.price) }, { h: "Now", r: 1, f: (x) => fp(x.price) },
          { h: "Since buy", r: 1, f: (x) => `<span class="${tone(x.r.state.open)}">${pct(x.r.state.open)}</span>` },
          { h: "Target (2:1)", r: 1, f: (x) => fp(x.r.state.target) }, { h: "Stop", r: 1, f: (x) => fp(x.r.state.stop) },
          { h: "Past signals here", r: 1, f: backtest }], buys, { empty: "No fresh buy signal in this list right now." })}</div>
        <div><h3 class="h3"><span class="neg">▼</span> ${esc(tr("Sell signals"))} (${sells.length})</h3>${table([
          { h: "Stock", f: (x) => link(x.sym) }, { h: "Name", cls: "clip", f: (x) => name(rows, x.sym) },
          { h: "Signal date", f: when }, { h: "Why", f: (x) => esc(tr(x.last.pattern || "Chandelier stop")) }, { h: "Confirmations", f: (x) => strength(x.last) },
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
  function flags(x, rows) {
    const f = [];
    if (x.penny) f.push(`<span class="badge warn" title="${esc(tr("Under $5 a share: thin trading, wide spreads and big jumps are common"))}">${esc(tr("Penny"))}</span>`);
    if (x.otc) f.push(`<span class="badge warn" title="${esc(tr("Traded over the counter, not on an exchange: fewer disclosure rules, prices can be stale"))}">${esc(tr(x.venue === "OTC" ? "OTC" : "Unlisted"))}</span>`);
    if (x.market === "US" && ok(x.adv) && x.adv < 1e5) f.push(`<span class="badge bad" title="${esc(tr("Under $100K traded a day on average"))}">${esc(tr("Illiquid"))}</span>`);
    const e = earningsOf(((rows && rows.get(x.s)) || {}).er);
    if (e && e.days <= 14) f.push(`<span class="badge" title="${esc(tr(`Next earnings report: ${e.day}${e.est ? " (estimated)" : ""}.`))}">${esc(tr(`Reports in ${e.days} days`))}</span>`);
    return f.join(" ");
  }
  /** The site's other label for the same stock, and whether the two agree: one line instead of two that contradict. */
  function verdict(row, side) {
    if (!row || !SIGNAL[row.sig]) return "–";
    const agree = (side === "buy" && row.sig === "BUY") || (side === "sell" && row.sig === "AVOID"), clash = (side === "buy" && row.sig === "AVOID") || (side === "sell" && row.sig === "BUY");
    return `<span class="sig-${esc(row.sig)}">${SIGNAL[row.sig]}</span>${clash ? ` <span class="badge warn">${esc(tr("Mixed"))}</span>` : agree ? ` <span class="badge">${esc(tr("Agrees"))}</span>` : ""}`;
  }

  // --- what the methods really earned ---------------------------------------------------------------
  function resultsHtml(doc) {
    const R = Q.SIGNAL_METHODS.map((m) => ({ id: m.id, name: m.name, r: (doc.methods[m.id] || {}).results })).filter((x) => x.r).sort((a, b) => (b.r.mean - b.r.index_mean) - (a.r.mean - a.r.index_mean));
    if (!R.length) return "";
    const n = R.reduce((t, x) => t + x.r.trades, 0), bad = R.filter((x) => x.r.median < 0).length, win = R.map((x) => x.r.win), ahead = R.filter((x) => x.r.mean > x.r.index_mean);
    return `<h2>What each method really earned ${mq("signal-results")}</h2>
      <p class="soft" style="max-width:78ch"><span>${`The scan replayed ${n.toLocaleString("en-US")} finished trades on liquid US stocks from the last year or so, taking ${pct(doc.cost, 1, false)} off each buy and each sell.`}</span>
        <span>${`Only ${pct(Math.min(...win), 0, false)} to ${pct(Math.max(...win), 0, false)} of trades made money, and the typical trade lost money in ${bad} of ${R.length} methods.`}</span>
        <span>${ahead.length ? `${ahead.length} of ${R.length} had an average above the S&P 500's over the same days, helped by a few very large winners.` : "None had an average above the S&P 500's over the same days."}</span></p>
      ${table([{ h: "Method", f: (x) => `<b>${esc(x.name)}</b>` }, { h: "Trades", r: 1, f: (x) => x.r.trades.toLocaleString("en-US") }, { h: "Made money", r: 1, f: (x) => pct(x.r.win, 0, false) },
        { h: "Typical trade", r: 1, f: (x) => signed(x.r.median, 1) }, { h: "Average trade", r: 1, f: (x) => signed(x.r.mean, 2) }, { h: "S&P 500, same days", r: 1, f: (x) => signed(x.r.index_mean, 2) },
        { h: "Beat the index", r: 1, f: (x) => pct(x.r.beat, 0, false) }], R, { cards: true })}
      <p class="caption">"Typical" is the median trade: half did better, half worse. Trades are bought and sold at the closing price of the signal day, which nobody could quite have got, and today's list of stocks leaves out companies that have since been delisted. Both flatter these numbers.</p>`;
  }
  function forwardHtml(doc) {
    const f = doc.forward;
    if (!f || !f.nights) return "";
    const rows = Q.SIGNAL_METHODS.map((m) => ({ name: m.name, r: (f.methods || {})[m.id] })).filter((x) => x.r);
    const cell = (h) => (x) => { const r = x.r[h]; return !r || r.nights < (f.min_nights || 20) ? `<span class="muted">${esc(tr("too early"))}</span>` : `${signed(r.excess, 2)} <span class="muted">(${r.picks})</span>`; };
    return `<h2>Forward record</h2>
      <p class="soft" style="max-width:78ch"><span>${`Since ${f.since}, the ten buys at the top of each default list are written down every night and never changed.`}</span> <span>This is the fairest test, because nobody knew the outcome.</span>
        <span>${`Nights so far: ${f.nights}. Averages appear after ${f.min_nights || 20}.`}</span></p>
      ${table([{ h: "Method", f: (x) => `<b>${esc(x.name)}</b>` }, { h: "After 5 sessions, against the S&P 500", r: 1, f: cell("5") }, { h: "After 20 sessions, against the S&P 500", r: 1, f: cell("20") }], rows, { cards: true })}`;
  }

  function drawMarket(root, rows, doc, compact) {
    const el = $("#sg-out", root);
    if (!el) return;
    const method = signalMethodId(), m = (doc.methods || {})[method] || { buys: [], sells: [], n_buys: 0, n_sells: 0, holding: 0 };
    const buys = m.buys.filter(keep).slice(0, compact ? 5 : BEST), sells = m.sells.filter(keep).slice(0, compact ? 5 : BEST);
    const dp = (v) => (!ok(v) ? 2 : v >= 1000 ? 0 : v >= 1 ? 2 : 4), px = (v) => num(v, dp(v));
    const when = (x) => `${esc(x.date)}${x.bars_ago ? ` <span class="muted">${esc(tr(x.bars_ago === 1 ? "1 session ago" : `${x.bars_ago} sessions ago`))}</span>` : ""}`;
    const head = [{ h: "#", r: 1, f: (x) => String(x.rank) },
      { h: "Stock", f: (x) => `${stockLink(rows, x.s)} ${flags(x, rows)}` }, { h: "Name", cls: "clip", f: (x) => raw(x.n || "") }];
    const riskCol = { h: "Forecast risk", f: (x) => riskChip(x.fv) };
    const tail = compact ? [riskCol] : [riskCol, { h: "Confirmations", f: (x) => (x.grade ? `<span class="badge">${num(x.score, 1)}</span>` : "–") },
      { h: "Past signals here", r: 1, f: (x) => (!x.trades ? "–" : x.trades < MIN_TRADES ? few(x.trades) : `${x.trades} · ${pct(x.win, 0, false)} ${esc(tr("won"))}`) },
      { h: "Site score", f: (x) => verdict(rows.get(x.s), x.side) },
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
      <div class="controls" style="margin-top:0"${compact ? " hidden" : ""}>
        <div class="control"><label for="sg-method">Signal method</label><select id="sg-method">${Q.SIGNAL_METHODS.map((x) =>
          `<option value="${x.id}"${x.id === method ? " selected" : ""}>${esc(x.name)}${x.likes ? ` · ${x.likes} ♥` : ""}</option>`).join("")}</select></div>
        <div class="control"><span class="label">Include</span>${chips("sginc", [["penny", "Penny stocks (under $5)"], ["otc", "OTC and unlisted"]], S.include, true)}</div>
        <div class="control"><span class="label">Market</span>${chips("sgreg", Object.entries(REGIONS), S.region, false)}</div>
      </div>
      <h3 class="h3"><span class="pos">▲</span> ${esc(tr("Buy signals"))} · ${esc(tr(methodName(method)))}</h3>
      ${table(buyCols, ranked(buys), { empty: "No current buy signal passes these filters.", cards: true })}
      <h3 class="h3" style="margin-top:22px"><span class="neg">▼</span> ${esc(tr("Sell signals"))} · ${esc(tr(methodName(method)))}</h3>
      ${table(sellCols, ranked(sells), { empty: "No current sell signal passes these filters.", cards: true })}
      <p class="caption">${esc(tr(`Scanned ${c.scanned.toLocaleString("en-US")} stocks after the ${doc.as_of} close: every US stock with a ticker (${c.otc.toLocaleString("en-US")} of them over the counter or unlisted), penny stocks included, and the global universe. ${m.n_buys.toLocaleString("en-US")} current buy and ${m.n_sells.toLocaleString("en-US")} current sell signals with this method; the first are shown.`))}</p>
      <p class="caption">"Buy price" is the close on the signal day; "Target" is twice the distance from there to the first stop (2:1, like TradingView's Long Position tool) and
        "Stop" is the trailing chandelier stop the rule sells at; a sell's "Profit" runs from its own buy signal to the sell. The list is in order of confirmations: the pattern or script itself, plus volume and trend. A higher number
        has not meant a better result, so read it as an order, not a rating. "Mixed" marks a stock where the chart signal and the site's own score disagree. A stock can open below its stop, so a real loss can be larger than the stop shows. A signal stays current for ${doc.fresh_sessions} sessions. Penny, OTC and illiquid stocks are flagged: their candles are often gapped or stale, so signals
        there fail more often, and their prices can move far on small orders. These are mechanical chart signals, not recommendations: they are often wrong,
        and they ignore news, valuation and your own situation. Companies with no traded shares (private firms) have no prices, so no signals.</p>`;
    $("#sg-method", el).addEventListener("change", (e) => { store.set("signalMethod", e.target.value); drawMarket(root, rows, doc, compact); });
    bindChips(el, "sginc", S.include, true, () => { store.set("signalInclude", [...S.include]); drawMarket(root, rows, doc, compact); });
    bindChips(el, "sgreg", S.region, false, () => { store.set("signalRegion", [...S.region][0]); drawMarket(root, rows, doc, compact); });
    csvFor(el, () => ({ cols: ["rank", "side", "method", "symbol", "name", "market", "venue", "penny", "otc", "signal_date", "pattern", "grade", "score",
      "buy_price", "buy_date", "price_now", "since_buy", "sell_price", "profit", "target", "stop", "past_trades", "past_win_rate", "avg_dollar_volume"],
    rows: [...ranked(buys).map((x) => ["buy", x]), ...ranked(sells).map((x) => ["sell", x])].map(([side, x]) => [x.rank, side, method, x.s, x.n, x.market, x.venue,
      x.penny, x.otc, x.date, x.pattern, x.grade, x.score, x.entry, x.entry_date, x.price, x.open_ret, x.exit, x.ret, x.target, x.stop, x.trades, x.win, x.adv]) }));
  }

  /** The page: results first, then the signals, then the forward record. */
  async function view(el) {
    clearTimeout(S.timer);
    const doc = await load("signals.json").catch(() => null);
    el.innerHTML = `<h1>Chart signals</h1>
      <p class="soft" style="max-width:75ch">Seven popular chart methods, run every night on every stock the site has prices for. They are here to study, with their results beside them, because these lists alone make them look better than they are.</p>
      <div id="sg-owner"></div>
      <div id="sg-results">${doc ? resultsHtml(doc) : ""}</div>
      <div id="sg-list"></div>
      <div id="sg-forward">${doc ? forwardHtml(doc) : ""}</div>`;
    ownerNote($("#sg-owner", el));
    await lists($("#sg-list", el), false);
    window.onRouteCleanup(() => { clearTimeout(S.timer); S.timer = null; });
  }

  /** A short list at the bottom of the Stock page; its data loads only when it comes into view. */
  function section(container) {
    clearTimeout(S.timer);
    container.insertAdjacentHTML("beforeend", '<div id="signals-short" style="min-height:220px"></div>');
    const box = $("#signals-short", container);
    const go = () => lists(box, true).catch((e) => { box.innerHTML = errorBox(e.message); });
    if (!("IntersectionObserver" in window)) { go(); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); go(); } }, { rootMargin: "200px" });
    io.observe(box);
  }

  async function lists(root, compact) {
    root.innerHTML = `<h2 id="signals" data-nofresh>${esc(tr(compact ? "Chart signals across the market" : "Tonight's signals"))} ${mq("signal-methods")}</h2>
      <p class="soft" style="max-width:75ch">${compact ? `The first five of last night's list, from the method chosen for the chart. <a href="#/signals">All signals, and how each method really did</a>` : "A signal here is the same one the chart marks when you turn on \"Buy / sell signals\" on a stock's page."}</p>
      <div class="controls" style="margin-top:0"${compact ? " hidden" : ""}>${chips("sglist", Object.entries(LISTS), S.list, false)}
        <button class="btn" type="button" id="sg-rescan">Rescan now</button><span id="sg-fresh"></span></div>
      <div id="sg-out"><div class="loading">Loading the signals…</div></div>`;
    const rows = compact ? new Map((await load("symbols.json")).map((r) => [r[0], null])) : new Map((await screenerRows()).map((r) => [r.s, r]));
    const market = () => compact || [...S.list][0] === "market";
    const run = async () => {
      clearTimeout(S.timer);
      const el = $("#sg-out", root), fr = $("#sg-fresh", root);
      if (!el) return;
      $("#sg-rescan", root).hidden = market();
      if (market()) {
        try {
          const doc = await load("signals.json");
          if (fr) fr.innerHTML = fresh({ provider: "Nightly scan", label: "Market-wide signal scan", asOf: doc.as_of, expect: 1 });
          drawMarket(root, rows, doc, compact);
        } catch (e) {
          el.innerHTML = `<div class="unavail"><span class="state amber">not published yet</span> ${esc(tr("The market-wide scan runs with the nightly update; until its first run, use your watchlist and portfolio (live)."))}</div>`;
        }
        return;
      }
      if (fr) fr.innerHTML = "";
      await need("live");
      return scan(root, rows).catch((e) => { const box = $("#sg-out", root); if (box) box.innerHTML = errorBox(e.message, run); })
        .finally(() => { if (root.isConnected && $("#sg-out", root) && !market()) S.timer = setTimeout(run, EVERY); });
    };
    bindChips(root, "sglist", S.list, false, () => { store.set("signalList", [...S.list][0]); S.results = []; run(); });
    $("#sg-rescan", root).addEventListener("click", run);
    await run();
  }
  window.SIGNALS = { view, section, stop: () => { clearTimeout(S.timer); S.timer = null; }, classify };
})();
