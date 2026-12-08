/* Runs the site's buy / sell engine (docs/assets/quant.js: Q.signalMethod, every method in Q.SIGNAL_METHODS) over
 * many stocks for the nightly market-wide scan (quant/universe/signals.py).
 *   node signal_runner.js <quant.js> <in.json: [{s, d}]> <out.json> [freshBars]
 * Writes {method: [summary]} with one summary per stock whose last action is at most freshBars old, and a count of
 * open positions per method. */
"use strict";
const fs = require("fs");
const Q = require(process.argv[2]);
const input = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
const fresh = Number(process.argv[5] || 3);
const out = { results: {}, holding: {} };
for (const m of Q.SIGNAL_METHODS) { out.results[m.id] = []; out.holding[m.id] = 0; }
for (const { s, d } of input) {
  const n = d.close.length;
  for (const m of Q.SIGNAL_METHODS) {
    let r;
    try { r = Q.signalMethod(d, m.id, { live: false }); } catch (e) { continue; }
    if (r.state.inPosition) out.holding[m.id]++;
    const a = r.state.last;
    if (!a || n - 1 - a.i >= fresh) continue;
    out.results[m.id].push({
      s, side: a.side, date: a.time, bars_ago: n - 1 - a.i, holding: r.state.inPosition,
      pattern: a.pattern, grade: a.grade, score: a.score, why: a.text, reason: a.reason,
      entry: a.side === "buy" ? a.price : a.entryPrice, entry_date: a.side === "buy" ? a.time : a.entryTime,
      exit: a.side === "sell" ? a.price : null, ret: a.side === "sell" ? a.ret : null,
      price: d.close[n - 1], open_ret: r.state.inPosition ? r.state.open : null, stop: r.state.stop, target: r.state.target, rsi: r.state.rsi,
      trades: r.stats.trades, win: Number.isFinite(r.stats.winRate) ? r.stats.winRate : null,
      avg: Number.isFinite(r.stats.avgRet) ? r.stats.avgRet : null,
    });
  }
}
fs.writeFileSync(process.argv[4], JSON.stringify(out));
