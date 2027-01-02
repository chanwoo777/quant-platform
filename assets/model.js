/* Portfolio lab (#/model): 60/40, equal weight and the rule the study picked, side by side. How each did in the test years,
 * why the rule failed, what each holds now in money, a dial that holds the forecast swing to a limit by adding Treasury
 * bills, and a resampled range of outcomes. The numbers come from
 * data/model.json (quant/universe/model_portfolio.py); the test and its rules are in research/PROTOCOL.md.
 */
(function () {
  "use strict";
  const M = { amount: 10000, dial: 21, port: new Set(["mix"]), fans: {} };
  const SERIES = [["mix", "60/40"], ["equal", "Equal weight"], ["model", "The tested rule"]];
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

  /** The part of the money in the portfolio, the rest in Treasury bills, that holds the forecast swing to `target`. */
  const dial = (vol, target) => (ok(target) && vol > target ? target / vol : 1);

  const FALLS = { 2008: "Financial crisis", 2011: "Euro debt crisis", 2018: "Rate rises and trade dispute", 2020: "Covid-19", 2022: "Inflation and rate rises", 2025: "Tariffs" };
  /** Every fall of 15% or more in US shares, and what each portfolio did over the same days (model_portfolio.py, market_falls). */
  function falls(d, split) {
    const F = [...(d.falls || [])].reverse(), n = (k) => F.filter((x) => x[k] > x.market).length;
    if (!F.length) return "";
    const worst = F.reduce((a, b) => (b.market < a.market ? b : a)), date = (s) => esc(s.slice(0, 7));
    return `<h2>In past market falls ${mq("market-falls")}</h2>
      <p style="max-width:75ch"><span>${`US shares have fallen 15% or more ${F.length} times since mid-2008.`}</span>
        <span>${n("mix") === F.length && n("equal") === F.length ? "Both simple portfolios fell less than shares every time, but they still fell." : `60/40 fell less than shares in ${n("mix")} of them.`}</span>
        <span>${`In the worst one, 10,000 became ${num(10000 * (1 + worst.mix), 0)} in 60/40, ${num(10000 * (1 + worst.equal), 0)} in equal weight and ${num(10000 * (1 + worst.market), 0)} in shares alone.`}</span>
        ${F.every((x) => x.model > x.mix && x.model > x.equal) ? "<span>The tested rule held up best in these falls, and paid for that calm with low returns in between.</span>" : ""}</p>
      ${table([{ h: "Market fall", f: (x) => `<b>${esc(tr(FALLS[x.from.slice(0, 4)] || "Market fall"))}</b>${x.from < split ? "*" : ""}` }, { h: "High to low", f: (x) => `${date(x.from)} – ${date(x.to)}` },
        { h: "US shares", r: 1, f: (x) => signed(x.market, 1) }, ...SERIES.map(([k, l]) => ({ h: l, r: 1, f: (x) => signed(x[k], 1) })), { h: "Shares back at the old high", r: 1, f: (x) => (x.recovered ? date(x.recovered) : "–") }], F, { cards: true })}
      <p class="caption">US shares are the SPY fund with dividends, from its high to its low at daily closes. The history starts in July 2008, so the first fall leaves out its beginning in 2007. *These years were used to choose the rule, so its result there is flattered.</p>`;
  }

  async function view(el) {
    const d = await load("model.json").catch(() => null);
    if (!d || !d.portfolios) {
      el.innerHTML = `<h1>Portfolio lab</h1><div class="unavail">The portfolio lab appears after the next nightly update.</div>`;
      return;
    }
    const A = d.study.allocation, H = [...A.rows].sort((a, b) => b.hold.sharpe - a.hold.sharpe);
    const dev = A.development.map((x) => x.slice(0, 4)), hold = A.holdout.map((x) => x.slice(0, 4));
    const R = SERIES.map(([k, label]) => ({ k, label, r: A.rows.find((x) => x.method === d.portfolios[k].method) }));
    const rank = (k) => H.findIndex((r) => r.method === d.portfolios[k].method) + 1;
    const split = A.holdout[0], mix = A.gap.mix, why = A.why, rule = R.find((x) => x.k === "model").r;
    el.innerHTML = `
      <h1>Portfolio lab</h1>
      <p class="lede" style="max-width:70ch">${rank("model") === A.tried ? `We tested ${A.tried} ways to share money between twelve funds. The rule that looked best on old data came last on new data.`
    : `We tested ${A.tried} ways to share money between twelve funds. The rule that looked best on old data came ${rank("model")} of ${A.tried} on new data.`}
        <span>${rank("mix") === 1 && rank("equal") === 2 ? "The two simplest came first and second." : `60/40 came ${rank("mix")} and equal weight ${rank("equal")}.`}</span></p>
      ${table([{ h: "Portfolio", f: (x) => `<b>${esc(tr(x.label))}</b>` }, { h: "Place in the test", r: 1, f: (x) => `<b>${rank(x.k)}</b> / ${A.tried}` },
        { h: `Return a year, ${hold[0]}–${hold[1]}`, r: 1, f: (x) => signed(x.r.hold.cagr, 1) }, { h: "Swing a year", r: 1, f: (x) => pct(x.r.hold.vol, 1, false) }, { h: "Deepest fall", r: 1, f: (x) => signed(x.r.hold.max_dd, 0) },
        { h: `Sharpe, ${dev[0]}–${dev[1]}`, r: 1, f: (x) => num(x.r.dev.sharpe, 2) }, { h: `Sharpe, ${hold[0]}–${hold[1]}`, r: 1, f: (x) => `<b>${num(x.r.hold.sharpe, 2)}</b>` }], R, { cards: true })}
      <p class="caption">${`The rule was picked on ${dev[0]} to ${dev[1]} and run once on ${hold[0]} to ${hold[1]}. After trading costs of 0.1%, before tax. Sharpe is the return above Treasury bills for each unit of swing; Treasury bills themselves returned ${pct(why.cash_cagr, 1, false)} a year.`}</p>

      <h2>What went wrong</h2>
      <div class="grid g2"><div>
      <p style="max-width:72ch"><span>${`The rule looks for calm, so in the test years it kept ${pct(why.bonds + why.bills, 0, false)} of the money in bonds and Treasury bills and ${pct(why.shares, 0, false)} in shares.`}</span>
        <span>${`From ${dev[0]} to ${dev[1]} that paid well, because falling interest rates lifted bond prices. In the test years rates rose sharply instead, and the rule returned ${pct(rule.hold.cagr, 1, false)} a year, less than Treasury bills.`}</span>
        <span>${`Its one good point is that it was calm: in 2022 it lost ${pct(Math.abs(why.y2022.model), 0, false)} while 60/40 lost ${pct(Math.abs(why.y2022.mix), 0, false)}.`}</span></p>
      <p style="max-width:72ch"><span>${`Its Sharpe ratio was ${num(Math.abs(mix[0]), 2)} below 60/40, with a 95% range from ${num(Math.abs(mix[2]), 2)} to ${num(Math.abs(mix[1]), 2)}, so bad luck alone is an unlikely excuse.`}</span>
        <span>Calling 60/40 the winner is hindsight too: it did best because US shares had a very strong run.</span></p></div>
        <div><div class="chart" id="m-tried" style="min-height:360px"></div>
          <p class="caption">Each dot is one of the methods. On the dotted line, new data would match old data; every dot below it did worse than its past promised.</p></div></div>

      <h2>Look inside a portfolio${fresh({ provider: "Nightly model", label: "Portfolio lab", asOf: d.as_of, expect: 1 })}</h2>
      <div class="controls" style="margin-top:0">
        <div class="control"><span class="label">Portfolio</span>${chips("mport", SERIES.map(([k, l]) => [k, l]), M.port, false)}</div>
        <div class="control"><label for="m-amt">Amount</label><input id="m-amt" type="number" min="0" step="100" value="${M.amount}" style="width:150px"></div>
        <div class="control"><label for="m-dial">Hold the forecast swing to: <b id="m-dial-v"></b></label><input id="m-dial" type="range" min="2" max="21" step="1" value="${M.dial}"></div>
      </div>
      <p class="soft" style="max-width:75ch" id="m-what"></p>
      <div class="grid g2" style="align-items:start"><div class="panel"><div class="weights" id="m-bars"></div>
          <ul class="depth-key"><li><i style="background:var(--text)"></i><span>share of the money</span></li><li><i style="background:var(--d3)"></i><span>share of the risk</span></li></ul></div>
        <div><div id="m-risk"></div><div id="m-table"></div></div></div>

      <div id="m-dialtest"></div>

      <h2>How all three did</h2>
      <div class="chart-title">${`Growth of 100 since ${dev[0]} (log scale); the shaded years were used to choose the rule`}</div><div class="chart" id="m-growth" style="min-height:380px"></div>
      <div class="chart-title">Fall from the highest point so far, at month ends</div><div class="chart" id="m-dd" style="min-height:240px"></div>
      ${falls(d, split)}
      <h2><span id="m-fan-h"></span> ${mq("model-range")}</h2>
      <p class="soft" style="max-width:75ch" id="m-mc"></p>
      <div class="chart" id="m-fan" style="min-height:340px"></div>
      <h2>Since the test</h2>
      <p class="soft" style="max-width:75ch" id="m-live"></p>
      <h2>What to keep in mind</h2>
      <ul class="reasons"><li>This is a study, not a recommendation. The best portfolio of the last nine years is not known to be the best of the next nine.</li>
        <li>These are US-listed funds in dollars. An investor in Korea also carries the won-dollar rate, tax and trading fees, which the test leaves out.</li>
        <li>The funds were chosen with hindsight: all twelve still exist today.</li></ul>
      <p><a class="btn" href="#/case-study">Read how the test was run</a></p>
      ${riskNote()}`;

    window.EVIDENCE.allocPlot($("#m-tried", el), A, 370);

    const inside = () => {
      const key = [...M.port][0], P = d.portfolios[key], amount = Number($("#m-amt", el).value) > 0 ? Number($("#m-amt", el).value) : 0;
      M.amount = amount; M.dial = Number($("#m-dial", el).value);
      const target = M.dial > 20 ? NaN : M.dial / 100, k = dial(P.vol, target), vol = P.vol * k, bills = 1 - k * (1 - P.cash);
      $("#m-dial-v", el).textContent = ok(target) ? `${M.dial}%` : tr("no limit");
      $("#m-what", el).innerHTML = `<b>${esc(tr(P.method))}.</b> ${explain(P.method).map((t) => `<span>${t}</span>`).join(" ")}${key === "model" ? " <span>No fund may be more than 35%.</span>" : ""}`;
      const risk = Object.fromEntries(d.funds.map((f) => [f.s, f.vol]));
      const rows = Object.entries(P.funds).map(([s, [w, before, share]]) => ({ s, w: w * k, before, share, now: w })).filter((r) => r.w > 0.0005).concat(bills > 0.0005 ? [{ s: "BIL", w: bills, share: 0 }] : []).sort((a, b) => b.w - a.w);
      const top = Math.max(0.05, ...rows.map((r) => Math.max(r.w, r.share)));
      $("#m-bars", el).innerHTML = rows.map((r) => `<div class="w"><span><a href="#/stock/${r.s}"><b>${esc(r.s)}</b></a> <span class="soft">${esc(fundName(r.s))}</span></span>
        <span title="${esc(`${tr("Weight")} ${pct(r.w, 1, false)}, ${tr("share of the risk")} ${pct(r.share, 1, false)}`)}"><span class="bar"><i style="width:${(100 * r.w) / top}%;background:var(--text)"></i></span>
        <span class="bar thin"><i style="width:${(100 * Math.max(0, r.share)) / top}%;background:var(--d3)"></i></span></span><b>${pct(r.w, 1, false)}</b></div>`).join("");
      const [lo, hi] = riskRange(amount, vol);
      $("#m-risk", el).innerHTML = P.vol < 0.005 ? `<p style="margin-top:0">Right now this rule holds only Treasury bills, because every fund it would pick is below its ten-month average.</p>`
        : `<p style="margin-top:0"><span>${`Forecast swing ${riskChip(vol)} a year.`}</span> <span>${`About 9 times in 10, ${num(amount, 0)} should be worth between ${num(lo, 0)} and ${num(hi, 0)} in a month.`}</span>
          <span>${k < 1 ? `Without the limit it would be ${pct(P.vol, 1, false)}, so ${pct(1 - k, 0, false)} moves to Treasury bills.` : ""}</span> <span>In a crisis, real swings can be far above any forecast.</span></p>`;
      $("#m-table", el).innerHTML = table([{ h: "Fund", f: (r) => `<b>${esc(r.s)}</b> <span class="soft">${esc(fundName(r.s))}</span>` }, { h: "Amount", r: 1, f: (r) => num(amount * r.w, 0) },
        { h: "Forecast risk", r: 1, f: (r) => (ok(risk[r.s]) ? riskChip(risk[r.s], false) : "–") }], rows, { cards: true });
      fan(key);
      dialTest(P.method);
    };
    /** What the limit really did in the test years, for the portfolio on show (research/PROTOCOL.md, part 3). */
    function dialTest(method) {
      const T = (d.study.dial || []).filter((x) => x.period === "hold-out" && x.mix === method), t = T.find((x) => x.limit === 0.08), at = $("#m-dialtest", el);
      if (!t) { at.innerHTML = d.study.dial ? `<p class="soft">The limit was tested on 60/40 and equal weight only.</p>` : ""; return; }
      at.innerHTML = `<h3 style="margin-top:28px">Does the limit work?</h3>
        <p style="max-width:75ch"><span>${`It holds the risk. With a limit of 8%, this portfolio really swung ${pct(t.model.vol, 1, false)} a year from ${hold[0]} to ${hold[1]}, against ${pct(t.none.vol, 1, false)} without one, and its deepest fall was ${pct(Math.abs(t.model.max_dd), 0, false)} instead of ${pct(Math.abs(t.none.max_dd), 0, false)}.`}</span>
          <span>${t.model.sharpe < t.fixed.sharpe ? `It did not earn more. Leaving a fixed ${pct(t.share, 0, false)} in the portfolio the whole time returned ${pct(t.fixed.cagr, 1, false)} a year, and moving with the forecast returned ${pct(t.model.cagr, 1, false)}.` : `Moving with the forecast returned ${pct(t.model.cagr, 1, false)} a year; leaving a fixed ${pct(t.share, 0, false)} in the portfolio returned ${pct(t.fixed.cagr, 1, false)}.`}</span></p>
        ${table([{ h: "Limit", f: (x) => `<b>${pct(x.limit, 0, false)}</b>` }, { h: "Real swing", r: 1, f: (x) => `<b>${pct(x.model.vol, 1, false)}</b>` }, { h: "Quarters far above the limit", r: 1, f: (x) => `${x.over.model} / ${x.quarters}` },
          { h: "Deepest fall", r: 1, f: (x) => signed(x.model.max_dd, 0) }, { h: "Return a year", r: 1, f: (x) => signed(x.model.cagr, 1) }, { h: "Return with a fixed share", r: 1, f: (x) => signed(x.fixed.cagr, 1) }], T, { cards: true })}
        <p class="caption">${`Far above means more than 25% over the limit. Without a limit, ${t.over.none} of ${t.quarters} quarters were far above 8%. These years were not unseen any more, so this checks the tool and picks nothing.`}</p>`;
    }

    const g = d.growth, c = pal();
    const shade = [{ type: "rect", xref: "x", yref: "paper", x0: g.dates[0], x1: split, y0: 0, y1: 1, fillcolor: c.muted, opacity: 0.1, line: { width: 0 }, layer: "below" }];
    const line = (k, label, y, extra) => Object.assign({ type: "scatter", mode: "lines", name: label, x: g.dates, y, line: { color: color(k), width: 2 } }, extra);
    plot($("#m-growth", el), SERIES.map(([k, l]) => line(k, l, g[k], { hovertemplate: "%{y:.0f}" })), layout(400, { shapes: shade, yaxis: yaxis({ type: "log", side: "right" }), xaxis: dateAxis() }));
    plot($("#m-dd", el), SERIES.map(([k, l]) => line(k, l, drawdown(g[k]), { hovertemplate: "%{y:.1%}" })), layout(250, { shapes: shade, yaxis: yaxis({ tickformat: ".0%", side: "right" }), xaxis: dateAxis() }));

    function fan(key) {
      const mc = M.fans[key] || (M.fans[key] = resample(g[key])), label = tr(SERIES.find(([k]) => k === key)[1]);
      $("#m-fan-h", el).textContent = `${tr("A range of ten-year outcomes")}: ${label}`;
      if (!mc) return;
      const x = mc.years.map((_, i) => i), band = (hi, lo, op, name) => [{ type: "scatter", mode: "lines", x, y: mc.years.map((v) => 100 * v[lo]), line: { width: 0 }, showlegend: false, hoverinfo: "skip", name: `${name} (low)` },
        { type: "scatter", mode: "lines", x, y: mc.years.map((v) => 100 * v[hi]), fill: "tonexty", fillcolor: rgba(color(key), op), line: { width: 0 }, name, hoverinfo: "skip" }];
      const last = mc.years[10];
      $("#m-mc", el).innerHTML = `<span>${`2,000 possible decades, stitched together from random years of this portfolio's own history. In the middle one, 100 becomes ${num(100 * last.p50, 0)}; nine in ten end between ${num(100 * last.p5, 0)} and ${num(100 * last.p95, 0)}.`}</span>
        <span>${`${pct(mc.loss, 0, false)} end below where they started, and ${pct(mc.deep, 0, false)} fall more than 20% at some point.`}</span> <span>It assumes the future resembles the past, which may be too kind.</span>`;
      plot($("#m-fan", el), [...band("p95", "p5", 0.16, "9 in 10"), ...band("p75", "p25", 0.3, "Half"), { type: "scatter", mode: "lines+markers", name: "Middle", x, y: mc.years.map((v) => 100 * v.p50), line: { color: color(key), width: 2.4 }, hovertemplate: "%{y:.0f}" }],
        layout(350, { xaxis: { title: { text: tr("Years") }, dtick: 1, showgrid: false, tickfont: { color: c.muted } }, yaxis: yaxis({ side: "right" }) }));
    }
    $("#m-amt", el).addEventListener("input", inside);
    $("#m-dial", el).addEventListener("input", inside);
    bindChips(el, "mport", M.port, false, inside);
    inside();
    const s = d.since_choice;
    $("#m-live", el).innerHTML = s.sessions < 5 ? `<span>${`The test ended on ${esc(s.from)}. Results from here on are the only ones nobody could have fitted to; they appear after five sessions.`}</span>`
      : `<span>${`Since ${esc(s.from)}, ${s.sessions} sessions:`}</span> ${SERIES.map(([k, l]) => `<b>${esc(tr(l))}</b> ${signed(s[k], 1)}`).join(" · ")}. ${s.sessions < 250 ? "<span>That is too short to judge.</span>" : ""}`;
  }
  const rgba = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(",")},${a})`;
  window.MODEL = { view, resample, explain, dial };
})();
