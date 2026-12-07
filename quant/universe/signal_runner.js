/* Runs the site's candlestick signal engine (docs/assets/quant.js, Q.candleSignals) over many stocks for the
 * nightly market-wide scan (quant/universe/signals.py).
 *   node signal_runner.js <quant.js> <in.json: [{s, d}]> <out.json>
 * Writes one summary per stock that has a current action or an open position. */
"use strict";
const fs = require("fs");
const Q = require(process.argv[2]);
const input = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
const out = [];
for (const { s, d } of input) {
  let r;
  try { r = Q.candleSignals(d, { live: false }); } catch (e) { continue; }
  const n = d.close.length, a = r.state.last;
  if (!a && !r.state.inPosition) continue;
  out.push({
    s, side: a ? a.side : null, date: a ? a.time : null, bars_ago: a ? n - 1 - a.i : null, holding: r.state.inPosition,
    pattern: a ? a.pattern : null, grade: a ? a.grade : null, score: a ? a.score : null, why: a ? a.text : null,
    reason: a ? a.reason : null, ret: a && a.side === "sell" ? a.ret : null,
    price: d.close[n - 1], stop: r.state.stop, rsi: r.state.rsi,
    trades: r.stats.trades, win: Number.isFinite(r.stats.winRate) ? r.stats.winRate : null,
    avg: Number.isFinite(r.stats.avgRet) ? r.stats.avgRet : null,
  });
}
fs.writeFileSync(process.argv[4], JSON.stringify(out));
