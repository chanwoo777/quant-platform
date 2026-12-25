/* Model portfolio (#/model): this month's weights for twelve broad funds, what they mean in money, how the rule did in
 * the years it was chosen on and in the years after, and a resampled range of outcomes. The numbers come from
 * data/model.json (quant/universe/model_portfolio.py); the test and its rules are in research/PROTOCOL.md.
 */
(function () {
  "use strict";
  const M = { amount: 10000 };
  const SERIES = [["model", "Model portfolio"], ["equal", "Equal weight"], ["mix", "60/40"]];
  const color = (k) => { const c = pal().series; return { model: c[4], equal: c[0], mix: c[1] }[k]; };
  const fundName = (s) => window.RISK.name(s);

  const RULES = {
    "Inverse volatility": "Each fund's weight is one divided by its volatility, so calm funds get more money and rough ones less.",
    "Minimum variance": "The mix with the smallest expected swing, given how rough each fund is and how the funds move together.",
    "Equal risk": "Every fund adds the same amount of risk to the whole, so no single market decides the result.",
    HRP: "Funds that move together are grouped first, and risk is then shared between the groups (hierarchical risk parity).",
    "Equal weight": "The same amount in every fund.", "60/40": "60% US large companies and 40% medium US Treasuries.",
  };
  /** A method's name in plain words. The study's names look like "Equal risk (trailing) + trend". */
  function explain(method) {
    const base = Object.keys(RULES).find((k) => method.startsWith(k)), out = [RULES[base] || ""];
    if (/\(forecast\)/.test(method)) out.push("Each fund's volatility is the risk model's forecast for the next month.");
    if (/\(trailing\)/.test(method)) out.push("Each fund's volatility is measured over the last three months.");
    if (/\+ trend/.test(method)) out.push("A fund whose price is below its ten-month average is swapped for Treasury bills until it recovers.");
    return out;
  }

  // --- a range of outcomes (block bootstrap of monthly returns) ----------------------------------------
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  /** Percentiles of growth over `years`, from `paths` histories stitched out of random 12-month stretches. */
  function resample(levels, years = 10, paths = 2000, block = 12, seed = 11) {
    const r = levels.slice(1).map((x, i) => x / levels[i]), n = r.length, T = years * 12, rand = rng(seed);
    if (n < 36) return null;
    const at = Array.from({ length: years + 1 }, () => []);
    let worst = 0;
    for (let p = 0; p < paths; p++) {
      let v = 1, peak = 1, dd = 0, i = 0;
      at[0].push(1);
      for (let t = 0; t < T; t++) {
        if (t % block === 0) i = Math.floor(rand() * n);
        v *= r[i % n]; i++;
        peak = Math.max(peak, v); dd = Math.min(dd, v / peak - 1);
        if ((t + 1) % 12 === 0) at[(t + 1) / 12].push(v);
      }
      if (dd < -0.2) worst++;
    }
    const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
    return { years: at.map((a) => ({ p5: q(a, 0.05), p25: q(a, 0.25), p50: q(a, 0.5), p75: q(a, 0.75), p95: q(a, 0.95) })), loss: at[years].filter((v) => v < 1).length / paths, deep: worst / paths };
  }

  const drawdown = (v) => { let p = -Infinity; return v.map((x) => { p = Math.max(p, x); return x / p - 1; }); };

  async function view(el) {
    const d = await load("model.json").catch(() => null);
    if (!d) {
      el.innerHTML = `<h1>Model portfolio</h1><div class="unavail">The model portfolio appears after the next nightly update.</div>`;
      return;
    }
    const A = d.study.allocation, rows = d.funds.concat(d.cash > 0.0005 || d.cash_before > 0.0005 ? [{ s: "BIL", w: d.cash, before: d.cash_before, risk_share: 0, vol: null }] : []).sort((a, b) => b.w - a.w);
    const top = Math.max(0.05, ...rows.map((r) => Math.max(r.w, r.risk_share || 0)));
    const dev = A.development.map((x) => x.slice(0, 4)), hold = A.holdout.map((x) => x.slice(0, 4));
    const R = SERIES.map(([k, label]) => ({ k, label, r: A.rows.find((x) => x.method === (k === "model" ? A.chosen : label)) })).filter((x) => x.r);
    const eq = A.gap.equal, clear = eq[1] > 0 ? 1 : eq[2] < 0 ? -1 : 0;
    el.innerHTML = `
      <h1>Model portfolio</h1>
      <p class="soft" style="max-width:75ch;font-size:1.05rem">${`Twelve broad funds, weighted once a month by one rule. The rule was picked on ${dev[0]} to ${dev[1]} from ${A.tried} candidates, then tested once on ${hold[0]} to ${hold[1]}.`}
        <span>It is a study of risk, not a recommendation.</span></p>
      <div class="grid g4" style="margin-top:18px">
        ${kpi("Forecast swing, next month", riskChip(d.portfolio_vol), `${tr("Equal weight")}: ${pct(d.equal_vol, 1, false)}`, "", "forecast-risk")}
        ${kpi("In Treasury bills", pct(d.cash, 0, false), `${tr("a month earlier")} ${pct(d.cash_before, 0, false)}`)}
        ${kpi("Weights decided", esc(d.decided), "traded at the next close")}
        ${kpi(`Return a year, ${hold[0]}–${hold[1]}`, signed(R[0].r.hold.cagr, 1), `${tr("Equal weight")}: ${pct(R.find((x) => x.k === "equal").r.hold.cagr, 1)}`)}
      </div>
      <h2>This month's weights${fresh({ provider: "Nightly model", label: "Model portfolio", asOf: d.as_of, expect: 1 })}</h2>
      <p class="soft" style="max-width:75ch"><b>${esc(tr(d.method))}.</b> ${explain(d.method).map((t) => `<span>${t}</span>`).join(" ")} <span>No fund may be more than 35%.</span></p>
      <div class="grid g2">
        <div class="panel"><div class="weights">${rows.map((r) => `<div class="w"><span><a href="#/stock/${r.s}"><b>${esc(r.s)}</b></a> <span class="soft">${esc(fundName(r.s))}</span></span>
            <span title="${esc(`${tr("Weight")} ${pct(r.w, 1, false)}, ${tr("share of the risk")} ${pct(r.risk_share, 1, false)}`)}"><span class="bar"><i style="width:${(100 * r.w) / top}%;background:${color("equal")}"></i></span>
            <span class="bar thin"><i style="width:${(100 * Math.max(0, r.risk_share || 0)) / top}%;background:${color("mix")}"></i></span></span><b>${pct(r.w, 1, false)}</b></div>`).join("")}</div>
          <ul class="depth-key"><li><i style="background:${color("equal")}"></i><span>share of the money</span></li><li><i style="background:${color("mix")}"></i><span>share of the risk</span></li></ul></div>
        <div>
          <div class="controls" style="margin-top:0"><div class="control"><label for="m-amt">Show the weights for an amount of</label><input id="m-amt" type="number" min="0" step="100" value="${M.amount}" style="width:150px"></div></div>
          <div id="m-table"></div>
        </div>
      </div>
      <h2>How the rule did</h2>
      ${table([{ h: "Portfolio", f: (x) => `<b>${esc(tr(x.label))}</b>` },
        { h: `Return a year, ${dev[0]}–${dev[1]}`, r: 1, f: (x) => signed(x.r.dev.cagr, 1) }, { h: `Sharpe, ${dev[0]}–${dev[1]}`, r: 1, f: (x) => num(x.r.dev.sharpe, 2) },
        { h: `Return a year, ${hold[0]}–${hold[1]}`, r: 1, f: (x) => signed(x.r.hold.cagr, 1) }, { h: `Sharpe, ${hold[0]}–${hold[1]}`, r: 1, f: (x) => `<b>${num(x.r.hold.sharpe, 2)}</b>` },
        { h: "Swing a year", r: 1, f: (x) => pct(x.r.hold.vol, 1, false) }, { h: "Deepest fall", r: 1, f: (x) => signed(x.r.hold.max_dd, 0) }, { h: "Worst 21 sessions", r: 1, f: (x) => signed(x.r.hold.worst_month, 1) }], R, { cards: true })}
      <p class="caption">${`The last five columns are ${hold[0]} to ${hold[1]}, which had no part in choosing the rule. After trading costs of 0.1%, before tax. Sharpe is the return above Treasury bills for each unit of swing.`}</p>
      <p style="max-width:78ch">${`In the test years the rule's Sharpe ratio was ${num(Math.abs(eq[0]), 2)} ${eq[0] >= 0 ? "above" : "below"} equal weight, with a 95% range from ${num(eq[1], 2)} to ${num(eq[2], 2)}.`}
        <span>${clear > 0 ? "The whole range is above zero, so luck alone is an unlikely explanation." : clear < 0 ? "The whole range is below zero: the rule was worse than simply splitting the money equally." : "The range includes zero, so this could be luck. Splitting the money equally may do just as well."}</span></p>
      <div class="chart-title">${`Growth of 100 since ${dev[0]} (log scale); the shaded years were used to choose the rule`}</div><div class="chart" id="m-growth" style="min-height:380px"></div>
      <div class="chart-title">Fall from the highest point so far, at month ends</div><div class="chart" id="m-dd" style="min-height:240px"></div>
      <h2>A range of ten-year outcomes ${mq("model-range")}</h2>
      <p class="soft" style="max-width:75ch" id="m-mc"></p>
      <div class="chart" id="m-fan" style="min-height:340px"></div>
      <h2>Since the rule was fixed</h2>
      <p class="soft" style="max-width:75ch" id="m-live"></p>
      <h2>What to keep in mind</h2>
      <ul class="reasons"><li>These are US-listed funds in dollars. An investor in Korea also carries the won-dollar rate, tax and trading fees, which the test leaves out.</li>
        <li>One history was tested. The next ten years will not repeat it, and bonds and stocks can fall together, as they did in 2022.</li>
        <li>The funds were chosen with hindsight: all twelve still exist today.</li></ul>
      <p><a class="btn" href="#/case-study">Read how the test was run</a></p>
      ${riskNote()}`;

    const money = () => {
      const a = Number($("#m-amt", el).value);
      M.amount = a > 0 ? a : 0;
      $("#m-table", el).innerHTML = table([{ h: "Fund", f: (r) => `<b>${esc(r.s)}</b> <span class="soft">${esc(fundName(r.s))}</span>` }, { h: "Amount", r: 1, f: (r) => num(M.amount * r.w, 0) },
        { h: "Change since last month", r: 1, f: (r) => (Math.abs(r.w - r.before) < 0.0005 ? "–" : signed(r.w - r.before, 1)) }, { h: "Forecast risk", r: 1, f: (r) => (r.vol === null ? "–" : riskChip(r.vol, false)) }], rows.filter((r) => r.w > 0.0005 || r.before > 0.0005), { cards: true });
    };
    $("#m-amt", el).addEventListener("input", money);
    money();

    const g = d.growth, c = pal(), split = A.holdout[0];
    const shade = [{ type: "rect", xref: "x", yref: "paper", x0: g.dates[0], x1: split, y0: 0, y1: 1, fillcolor: c.muted, opacity: 0.1, line: { width: 0 }, layer: "below" }];
    const line = (k, label, y, extra) => Object.assign({ type: "scatter", mode: "lines", name: label, x: g.dates, y, line: { color: color(k), width: k === "model" ? 2.6 : 1.8 } }, extra);
    plot($("#m-growth", el), SERIES.map(([k, l]) => line(k, l, g[k], { hovertemplate: "%{y:.0f}" })), layout(400, { shapes: shade, yaxis: yaxis({ type: "log", side: "right" }), xaxis: dateAxis() }));
    plot($("#m-dd", el), SERIES.map(([k, l]) => line(k, l, drawdown(g[k]), { hovertemplate: "%{y:.1%}" })), layout(250, { shapes: shade, yaxis: yaxis({ tickformat: ".0%", side: "right" }), xaxis: dateAxis() }));

    const mc = resample(g.model);
    if (mc) {
      const x = mc.years.map((_, i) => i), band = (hi, lo, op, name) => [{ type: "scatter", mode: "lines", x, y: mc.years.map((v) => 100 * v[lo]), line: { width: 0 }, showlegend: false, hoverinfo: "skip", name: `${name} (low)` },
        { type: "scatter", mode: "lines", x, y: mc.years.map((v) => 100 * v[hi]), fill: "tonexty", fillcolor: rgba(color("equal"), op), line: { width: 0 }, name, hoverinfo: "skip" }];
      const last = mc.years[10];
      $("#m-mc", el).innerHTML = `<span>${`2,000 possible decades, stitched together from random years of the rule's own history. In the middle one, 100 becomes ${num(100 * last.p50, 0)}; nine in ten end between ${num(100 * last.p5, 0)} and ${num(100 * last.p95, 0)}.`}</span>
        <span>${`${pct(mc.loss, 0, false)} end below where they started, and ${pct(mc.deep, 0, false)} fall more than 20% at some point.`}</span> <span>It assumes the future resembles the past, which is generous: bond yields fell for much of this period.</span>`;
      plot($("#m-fan", el), [...band("p95", "p5", 0.16, "9 in 10"), ...band("p75", "p25", 0.3, "Half"), { type: "scatter", mode: "lines+markers", name: "Middle", x, y: mc.years.map((v) => 100 * v.p50), line: { color: color("model"), width: 2.4 }, hovertemplate: "%{y:.0f}" }],
        layout(350, { xaxis: { title: { text: tr("Years") }, dtick: 1, showgrid: false, tickfont: { color: c.muted } }, yaxis: yaxis({ side: "right" }) }));
    }
    const s = d.since_choice;
    $("#m-live", el).innerHTML = s.sessions < 5 ? `<span>${`The rule was fixed on ${esc(s.from)}. Results from here on are the only ones nobody could have fitted to; they appear after five sessions.`}</span>`
      : `<span>${`Since ${esc(s.from)}, ${s.sessions} sessions:`}</span> ${SERIES.map(([k, l]) => `<b>${esc(tr(l))}</b> ${signed(s[k], 1)}`).join(" · ")}. ${s.sessions < 250 ? "<span>That is too short to judge.</span>" : ""}`;
  }
  const rgba = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(",")},${a})`;
  window.MODEL = { view, resample, explain };
})();
