/* Case study (#/case-study): the question, the rules fixed beforehand, every result (good and bad) and what the site
 * does because of them. All numbers come from the published data: data/model.json carries research/results.json, and
 * data/signals.json the results of the chart methods. The test and its amendments are in research/PROTOCOL.md.
 */
(function () {
  "use strict";
  const REPO = "https://github.com/chanwoo777/quant-platform/blob/main/research/";
  const MODELS = { avg21: "Average of the last month", avg63: "Average of the last three months", ewma94: "RiskMetrics (0.94)", "log-HAR": "log-HAR",
    chronos3: "Chronos-3 mini", "HAR+chronos3": "log-HAR and Chronos-3 averaged" };
  const PERIODS = { development: "Choosing years, 2010 to 2017", "hold-out": "Test years, 2018 to 2026", clean: "After the model's training ended, January 2025 on" };
  const name = (k) => tr(MODELS[k] || k);
  const code = (f, label) => `<a href="${REPO}${f}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  const sig = (t) => (Math.abs(t) >= 1.96 ? "clear" : "could be luck");

  function volTable(rows, h) {
    const R = rows.filter((r) => r.horizon === h), models = [...new Set(R.map((r) => r.model))];
    const at = (m, p) => R.find((r) => r.model === m && r.period === p);
    const base = (p) => at("log-HAR", p).qlike;
    models.sort((a, b) => at(a, "hold-out").qlike - at(b, "hold-out").qlike);
    const cell = (p) => (m) => { const r = at(m, p); if (!r) return "–"; const g = r.qlike / base(p) - 1;
      return `${num(r.qlike, 4)}${m === "log-HAR" ? "" : ` <span class="muted">${g > 0 ? "+" : "−"}${Math.abs(g * 100).toFixed(1)}%</span>`}`; };
    return table([{ h: "Forecast", f: (m) => `<b>${esc(name(m))}</b>` }, ...Object.entries(PERIODS).map(([p, l]) => ({ h: l, r: 1, f: cell(p) })),
      { h: "Difference from log-HAR, test years", f: (m) => { const r = at(m, "hold-out"); return m === "log-HAR" ? "–" : `t = ${num(r.dm_vs_har, 1)} <span class="muted">${esc(tr(sig(r.dm_vs_har)))}</span>`; } }], models, { cards: true });
  }

  /** The newer model's live trial: tonight's forecasts side by side, and the score on days that had not happened yet. */
  function trial(T) {
    const names = [["formula", "The formula"], ["newer", "Chronos-3"], ["average", "Average of both"]], S = T.score, n5 = S["5"].nights, n21 = S["21"].nights;
    const lead = n5 ? names.reduce((a, b) => (S["5"].mean[b[0]] < S["5"].mean[a[0]] ? b : a)) : null;
    return `<h2>The newer model, live ${mq("live-trial")}${fresh({ provider: "Nightly model", label: "Live trial", asOf: T.as_of, expect: 1 })}</h2>
      <p style="max-width:72ch"><span>${`Since ${T.started}, both models forecast ${T.assets} funds and stocks every night, before the days they forecast have happened.`}</span>
        <span>${`After ${T.need} settled nights the average of both replaces the site's formula only if it is clearly better. Nothing is decided early.`}</span>
        <span>${n5 ? `${n5} nights have settled so far. Lowest error for the next week: ${esc(tr(lead[1]))}.` : "The first night settles after five trading days."}</span></p>
      ${n5 ? table([{ h: "Error so far (lower is better)", f: (r) => `<b>${esc(tr(r[1]))}</b>` }, { h: `Next week, ${n5} nights`, r: 1, f: (r) => num(S["5"].mean[r[0]], 3) },
        { h: `Next month, ${n21} nights`, r: 1, f: (r) => (n21 ? num(S["21"].mean[r[0]], 3) : "–") }], names, { cards: true }) : ""}
      ${table([{ h: "Forecast swing, next month", f: (r) => `<a href="#/stock/${esc(r[0])}"><b>${esc(r[0])}</b></a> <span class="soft">${esc(tr(window.RISK.name(r[0])))}</span>` },
        ...names.map((m, i) => ({ h: m[1], r: 1, f: (r) => riskChip(r[1]["21"][i], false) }))], Object.entries(T.tonight), { cards: true })}
      <p class="caption">Every column is corrected for its own recent bias, so the formula can differ a little from the stock pages.</p>`;
  }

  /** The stock pages' ranges on every group of listings, one autumn (research/PROTOCOL.md, part 7). */
  function ranges(W) {
    const G = ["US large", "US middle", "US small", "US, size not recorded", "US penny", "US preferred shares", "Korea", "Japan", "Other markets", "Funds"].filter((g) => W.groups[g]).map((g) => [g, W.groups[g]]);
    const upper = (t) => t.charAt(0).toUpperCase() + t.slice(1), state = (x) => (x.held > 0.95 ? "Too wide that autumn" : x.held < 0.85 ? "Too narrow" : "As promised");
    return `${table([{ h: "Listings", f: ([g]) => `<b>${esc(upper(tr(RANGE_NAMES[g])))}</b>` }, { h: "How many", r: 1, f: ([, x]) => x.n.toLocaleString("en-US") }, { h: "90% ranges held", r: 1, f: ([, x]) => pct(x.held, 0, false) },
        { h: "Verdict", f: ([, x]) => tr(state(x)) }, { h: "On the worst date", r: 1, f: ([, x]) => pct(x.worst, 0, false) }, { h: "Error below last month's average", r: 1, f: ([, x]) => pct(x.less, 0, false) }], G, { cards: true })}
      <p class="caption">Forecasts from ${esc(W.from)} to ${esc(W.to)}, each judged 21 sessions later. 85% to 95% counts as keeping the promise; that rule was set before the check. It is one autumn, so all listings shared the same markets. Funds missed most from the date after which the S&P 500 fell 7% in a month: when everything falls together, many ranges break at once.</p>
      ${W.longer && W.longer.Korea ? `<p style="max-width:72ch"><span>${`Korean ranges looked too wide, so we tested narrower ones on ${W.longer.Korea.n} Korean stocks from ${W.longer.Korea.from} to ${W.longer.Korea.to}.`}</span>
        <span>${`Over those years the ranges on the site held ${pct(W.longer.Korea.held, 0, false)} of prices, close to the promise, and the narrower ones were not clearly better.`}</span> <span>The autumn was unusually still, so nothing was changed.</span></p>` : ""}`;
  }

  /** Part 4: how much holdings move together (research/PROTOCOL.md, part 5). */
  function together(G, X) {
    const names = { factors: "Factor model, ten factors", constant: "One average correlation", together: "All move together (the old way)" }, by = Object.fromEntries(G.methods.map((m) => [m.id, m]));
    const kinds = ["US stocks", "Korean stocks", "One US sector", "Mixed"], off = (m) => kinds.map((k) => m.ratio[k] - 1), old = off(by.together), now = off(by.factors);
    return `<h2>Part 4: how much do holdings move together? ${mq("portfolio-risk")}</h2>
      <p style="max-width:72ch"><span>${`A portfolio is calmer than its parts when they move differently. The tracker used to ignore that, and its risk figure was ${pct(Math.min(...old), 0, false)} to ${pct(Math.max(...old), 0, false)} too high.`}</span>
        <span>${`We tested nine replacements on random portfolios of 4 to 12 holdings. The one picked on earlier dates also had the lowest error on ${G.dates} later ones, with its typical estimate at most ${pct(Math.max(...now.map(Math.abs)), 0, false)} from the truth.`}</span>
        <span>This one passed, so the portfolio tracker uses it.</span></p>
      ${table([{ h: "Method", f: (m) => `<b>${esc(tr(names[m.id]))}</b>` }, { h: "Error, later dates", r: 1, f: (m) => `<b>${num(m.judge, 3)}</b>` }, { h: "Error, choosing dates", r: 1, f: (m) => num(m.choose, 3) },
        ...kinds.map((k) => ({ h: k, r: 1, f: (m) => (Math.abs(m.ratio[k] - 1) < 0.005 ? "0%" : pct(m.ratio[k] - 1, 0)) }))], G.methods, { cards: true })}
      <p class="caption">Lower error is better. The last four columns show how far the typical estimate was above (+) or below (−) the real risk. On the choosing dates one average correlation did just as well, so the lead may shrink. Every method was given the real volatility of each holding, so only the way they move together was tested.</p>
      ${X ? `<h3>Exchange rates</h3><p style="max-width:72ch"><span>${`Someone who counts in won and owns US shares also carries the dollar. Counting currencies as extra holdings cut the error by ${pct(1 - X.counted.qlike / X.ignored.qlike, 0, false)} on ${X.dates} later dates, and every kind of portfolio came within ${pct(Math.max(...Object.values(X.counted.kinds).map((k) => Math.abs(k[1] - 1))), 0, false)} of its real swing.`}</span>
        <span>This passed too, so the tracker counts risk in the currency you choose.</span></p>` : ""}`;
  }

  function allocPlot(el, A, height = 400) {
    const c = pal(), rows = A.rows, best = (m) => m === A.chosen;
    const group = (f, label, color, size) => { const R = rows.filter(f); return { type: "scatter", mode: "markers", name: label, x: R.map((r) => r.dev.sharpe), y: R.map((r) => r.hold.sharpe), text: R.map((r) => tr(r.method)),
      marker: { color, size, line: { color: c.surface || c.bg, width: 2 } }, hovertemplate: "%{text}<br>%{x:.2f} → %{y:.2f}<extra></extra>" }; };
    const all = rows.flatMap((r) => [r.dev.sharpe, r.hold.sharpe]), lo = Math.min(0, ...all) - 0.05, hi = Math.max(...all) + 0.08;
    const bench = (m) => m === "Equal weight" || m === "60/40";
    plot(el, [{ type: "scatter", mode: "lines", x: [lo, hi], y: [lo, hi], line: { color: c.muted, width: 1, dash: "dot" }, name: "Same in both periods", hoverinfo: "skip" },
      group((r) => !best(r.method) && !bench(r.method), "Other methods tried", c.series[0], 10), group((r) => bench(r.method) && !best(r.method), "Simple benchmarks", c.series[1], 12), group((r) => best(r.method), "Chosen before the test", c.series[4], 14)],
    layout(height, { hovermode: "closest", xaxis: { title: { text: tr("Sharpe ratio in the choosing years"), standoff: 14 }, automargin: true, range: [lo, hi], zeroline: false, gridcolor: c.grid, tickfont: { color: c.muted } },
      yaxis: yaxis({ title: { text: tr("Sharpe ratio in the test years") }, range: [lo, hi] }) }));
  }

  async function view(el) {
    const [d, s, T, G, W, X] = await Promise.all([load("model.json").catch(() => null), load("signals.json").catch(() => null), load("trial.json").catch(() => null), load("together-test.json").catch(() => null), load("range-check.json").catch(() => null), load("fx-test.json").catch(() => null)]);
    if (!d || !d.study || !d.study.volatility.rows.length) { el.innerHTML = '<h1>Case study</h1><div class="unavail">The case study appears after the next nightly update.</div>'; return; }
    const V = d.study.volatility, A = d.study.allocation, H = V.rows.filter((r) => r.horizon === 21 && r.period === "hold-out");
    const q = (m, p = "hold-out", h = 21) => (V.rows.find((r) => r.horizon === h && r.period === p && r.model === m) || {}).qlike;
    const chosen = A.rows.find((r) => r.method === A.chosen), eq = A.rows.find((r) => r.method === "Equal weight"), mix = A.rows.find((r) => r.method === "60/40");
    const byDev = [...A.rows].sort((a, b) => b.dev.sharpe - a.dev.sharpe), byHold = [...A.rows].sort((a, b) => b.hold.sharpe - a.hold.sharpe);
    const rank = byHold.findIndex((r) => r.method === A.chosen) + 1, sure = (g) => g[1] > 0 || g[2] < 0;
    const usesNew = /chronos3/.test(V.chosen), better = 1 - q(V.chosen) / q("avg21");
    const M = s ? Q.SIGNAL_METHODS.map((m) => ({ name: m.name, r: (s.methods[m.id] || {}).results })).filter((x) => x.r) : [];
    const spread = 1 - Math.min(...H.map((r) => r.qlike)) / q("log-HAR");
    const pairs = A.rows.filter((r) => /\(forecast\)/.test(r.method)).map((r) => [r, A.rows.find((x) => x.method === r.method.replace("(forecast)", "(trailing)"))]).filter((x) => x[1]);
    const wins = pairs.filter(([f, t]) => f.hold.sharpe > t.hold.sharpe).length, gain = pairs.reduce((t, [f, x]) => t + f.hold.sharpe - x.hold.sharpe, 0) / (pairs.length || 1);
    const st = V.site, gainOf = (p) => 1 - q("HAR+chronos3", p) / q("log-HAR", p);
    const late = !usesNew && gainOf("hold-out") > 0 && gainOf("clean") > 0 ? [gainOf("hold-out"), gainOf("clean")] : null;
    el.innerHTML = `<h1>Can a newer model build a better portfolio?</h1>
      <p class="lede" style="max-width:70ch">This project tested a pretrained model from December 2026 against much older methods, then ${A.tried} ways to share money between twelve funds. The rules were written down before any result was seen, and everything that was tried is on this page.</p>
      <div class="grid g3">
        ${kpi("Risk can be forecast", `${pct(1 - q(V.chosen, "hold-out", 5) / q("avg21", "hold-out", 5), 0, false)}`, `smaller error than last month's average for the next week; ${pct(better, 0, false)} for the next month`, "How much lower the chosen forecast's average QLIKE loss was, 2018 to 2026")}
        ${kpi("The newer model", usesNew ? "Kept" : "Not kept", usesNew ? "the average with it won in every period" : T ? "it narrowly lost the choosing years; now on live trial every night" : "it narrowly lost the choosing years, then did better")}
        ${kpi("The chosen portfolio", `${rank} / ${A.rows.length}`, "its place in the test years, by return for risk", "Rank by Sharpe ratio among every method tried, 2018 to 2026")}
      </div>

      <h2>The rules came first</h2>
      <p style="max-width:72ch">With enough tries, something always looks good on old data. So the data, the methods, the yardsticks and the rule for picking a winner were ${code("PROTOCOL.md", "written down and saved publicly")} before the first run. Methods were chosen on the years to 2017. The years from 2018 were looked at once.</p>

      <h2>Part 1: how far will prices swing? ${mq("forecast-risk")}</h2>
      <p style="max-width:72ch">Six forecasts of the next month's swings, on 29 funds and 60 large US stocks. The score is QLIKE, a standard loss for volatility forecasts. Lower is better, and it punishes underestimating risk more than overestimating it.</p>
      ${volTable(V.rows, 21)}
      <p class="caption"><span>Percentages compare each forecast with log-HAR.</span> <span>A t value beyond ±2 is unlikely to be luck; a negative one favours the forecast in that row.</span></p>
      <p style="max-width:72ch"><span>${`Lowest error in the choosing years: ${esc(name(V.dev_best))}.`}</span> <span>${usesNew
    ? "It also beat log-HAR alone in the test years and in the stretch after the newer model's training data ended, so by the rule it is used for the study."
    : V.dev_best === V.chosen ? "That is the forecast the study uses." : "But it did not beat log-HAR alone in every later stretch, as the rule required, so the study uses log-HAR."}</span>
        ${late ? `<span>${`Averaged with log-HAR, the newer model then did better in both later periods, by ${pct(late[0], 0, false)} and ${pct(late[1], 0, false)}, though a gap of that size could be luck. Switching to it after seeing that would be fitting to the test years, so it waits for the next study.`}</span>` : ""}
        <span>${`The best forecast in the test years was ${pct(Math.max(0, spread), 1, false)} better than log-HAR, a formula from 2009.`}</span></p>
      <details><summary>The same table for the next week</summary>${volTable(V.rows, 5)}</details>

      ${T ? trial(T) : ""}

      <h2>Part 2: does a better forecast make a better portfolio? ${mq("model-portfolio")}</h2>
      <p style="max-width:72ch">${A.tried} ways to divide money between twelve broad funds, rebalanced monthly, with trading costs. Each dot is one method. Dots above the dotted line did better in the test years than in the years used to choose; dots below did worse.</p>
      <div class="chart" id="ev-alloc" style="min-height:400px"></div>
      <details><summary>All results as a table</summary>${table([{ h: "Method", f: (r) => (r.method === A.chosen ? `<b>${esc(tr(r.method))}</b> <span class="badge">${esc(tr("chosen"))}</span>` : esc(tr(r.method))) },
    { h: "Sharpe, choosing years", r: 1, f: (r) => num(r.dev.sharpe, 2) }, { h: "Sharpe, test years", r: 1, f: (r) => num(r.hold.sharpe, 2) }, { h: "Return a year, test years", r: 1, f: (r) => signed(r.hold.cagr, 1) },
    { h: "Swing a year, test years", r: 1, f: (r) => pct(r.hold.vol, 1, false) }, { h: "Worst fall, test years", r: 1, f: (r) => pct(r.hold.max_dd, 0) }], byDev, { cards: true })}</details>
      ${pairs.length ? `<p style="max-width:72ch"><span>${`Eight rules were run twice, once with plain past swings and once with the chosen forecast. The forecast version had the better Sharpe ratio in ${wins} of ${pairs.length} in the test years, by ${gain >= 0 ? "+" : "−"}${num(Math.abs(gain), 2)} on average.`}</span>
        <span>${Math.abs(gain) < 0.05 ? "So a better risk forecast barely changed the portfolios: once a month, across broad funds, simple past swings are good enough." : gain > 0 ? "So the better forecast did help the portfolios." : "So the better forecast did not help the portfolios."}</span></p>` : ""}
      <p style="max-width:72ch"><span>${`The method with the best score in the choosing years was ${esc(tr(A.chosen))}. In the test years it came ${rank} of ${A.rows.length}: a Sharpe ratio of ${num(chosen.hold.sharpe, 2)}, against ${num(eq.hold.sharpe, 2)} for equal weight and ${num(mix.hold.sharpe, 2)} for 60/40.`}</span>
        <span>${sure(A.gap.equal) ? (A.gap.equal[0] > 0 ? "Its lead over equal weight is larger than luck would usually give." : "It trailed equal weight by more than luck would usually give.")
    : `The gap to equal weight could be luck: the plausible range runs from ${num(A.gap.equal[1], 2)} to ${num(A.gap.equal[2], 2)}.`}</span></p>
      ${(d.study.dial || []).length ? `<p style="max-width:72ch">The portfolio lab can also hold a portfolio's swing to a limit. Checked on the test years, that kept risk close to the limit but earned less than a fixed mix of the same average size.</p>` : ""}
      <p><a href="#/model">See what each portfolio holds now</a></p>

      ${M.length ? `<h2>Part 3: do chart signals work? ${mq("signal-results")}</h2>
      <p style="max-width:72ch"><span>${`The site also runs ${M.length} popular chart methods every night. Over ${M.reduce((t, x) => t + x.r.trades, 0).toLocaleString("en-US")} finished trades after costs, the typical trade lost money in ${M.filter((x) => x.r.median < 0).length} of ${M.length}.`}</span>
        <span>${`${M.filter((x) => x.r.mean > x.r.index_mean).length} of ${M.length} had an average above the S&P 500's over the same days.`}</span> <a href="#/signals">All results and the forward record</a></p>` : ""}

      ${G ? together(G, X) : ""}

      <h2>What the site does because of this</h2>
      <ul class="reasons">
        <li>Every stock page leads with a forecast of risk, not of direction. Risk could be forecast; the chart methods' calls on direction mostly lost money.</li>
        <li>The chart signals moved to their own page, with their results above the list.</li>
        <li>The portfolio lab shows the rule that won on old data next to 60/40 and equal weight, with its failure at the top of the page. It is not offered as the site's portfolio.</li>
        <li>All three are recorded from the day of the test on, where nobody can have fitted to them.</li>
        ${G ? "<li>The portfolio tracker measures how your holdings move together instead of assuming that they all do.</li>" : ""}
      </ul>
      ${st ? `<p style="max-width:72ch"><span>${`The stock pages use a shorter version of log-HAR that needs only a year of prices. On 60 large stocks after 2018 its error was ${pct(1 - st.qlike21 / st.avg21, 0, false)} below last month's plain average, without the correction for past bias used in the table above, and its 90% ranges held ${pct(st.coverage, 0, false)} of outcomes.`}</span> <span>Here is one check of it on everything else the site covers.</span></p>
      ${W ? ranges(W) : ""}` : ""}

      <h2>What this can't tell you</h2>
      <ul class="reasons">
        <li>The 60 stocks are large companies that still exist, which makes the past look kinder than it was.</li>
        <li>Nine test years hold only a few crises. One different decade could reorder the table.</li>
        <li>The newer model's makers do not say whether market prices were in its training data, so its results before 2025 may flatter it.</li>
        <li>Taxes, and the gap between buying and selling prices beyond 0.1%, are left out.</li>
      </ul>

      <h2>Check it yourself</h2>
      <p style="max-width:72ch">${code("PROTOCOL.md", "The rules and results")} · ${code("vol_study.py", "Volatility test")} · ${code("alloc_study.py", "Allocation test")} · ${code("short_history.py", "Stock-page risk model")} · ${code("dial_study.py", "Risk limit test")} · ${code("results.json", "All numbers")}</p>
      ${riskNote()}`;
    allocPlot($("#ev-alloc", el), A);
  }
  window.EVIDENCE = { view, allocPlot };
})();
