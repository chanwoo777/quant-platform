/* Today (#/start): the site's front page. Tonight's risk as a depth profile, the model portfolio, search, market
 * regimes and what the chart signals are worth; three guided examples below (util.js buildHash fills in their pages,
 * so the same links work when shared).
 */
(function (root) {
  "use strict";

  const PEERS = ["005930.KS", "000660.KS", "TSM", "AAPL", "NVDA"];
  const BASKET = ["005930.KS", "AAPL", "NVDA", "TSM", "MSFT"];
  const EXAMPLES = [
    { id: "peers", title: "Compare Samsung with its rivals", what: "Samsung Electronics, SK hynix, TSMC, Apple and Nvidia side by side: returns, risk, margins and how closely they move together.",
      href: Util.buildHash("compare", PEERS.join(","), { years: 2, model: "FF3", cw: "1Y", co: "cluster" }) },
    { id: "risk", title: "Measure the risk of a basket", what: "$10,000 split equally across five technology stocks: the worst day in 20, and the average of the days beyond it.",
      href: Util.buildHash("quantum", "risk", { syms: BASKET.join(","), w: BASKET.map(() => 20).join(","), look: 500, amt: 10000 }) },
    { id: "option", title: "Price an option three ways", what: "A 90-day call on Apple from the Black-Scholes formula, a simulation, and a simulated quantum computer.",
      href: Util.buildHash("quantum", "options", { sym: "AAPL", days: 90, kind: "call", win: 126, n: 100000 }) },
  ];

  const reading = (F) => {
    const s = [...F].sort((a, b) => a.vol - b.vol), spy = F.find((f) => f.s === "SPY"), top = s[s.length - 1];
    if (!spy) return "";
    const up = ok(spy.vol_month_ago) ? spy.vol / spy.vol_month_ago - 1 : 0;
    const change = up > 0.1 ? "That is rougher than a month ago." : up < -0.1 ? "That is calmer than a month ago." : "That is about the same as a month ago.";
    return `<span>For the next month, the model expects US large companies to swing at</span> <span class="keep">${riskChip(spy.vol)}.</span> <span>${change}</span>
      <span>The roughest of the 12 funds is</span> <b>${esc(window.RISK.name(top.s))}</b>, <span class="keep">${riskChip(top.vol)}.</span>`;
  };

  async function view(el) {
    const [meta, model, sig, briefs] = await Promise.all([load("meta.json"), load("model.json").catch(() => null), load("signals.json").catch(() => null), load("briefs.json").catch(() => null)]);
    const F = model ? model.funds.filter((f) => ok(f.vol)) : [];
    const g = meta.global || { regimes: [] };
    el.innerHTML = `
      <section class="today" style="margin-top:28px">
        <div><h1 style="margin-top:0">How rough are the markets?</h1>
          ${F.length ? `<p class="lead">${reading(F)}</p>` : '<p class="lead">Free research on about 11,000 stocks, ETFs and coins, rebuilt every night.</p>'}</div>
        <div><p style="margin:0 0 6px"><b>Look up a stock, ETF or coin</b></p><div id="t-search">${searchBox("Apple, 삼성전자, BTC…")}</div>
          <p class="caption">Search in English or Korean. Every stock page has a risk forecast.</p></div>
      </section>
      ${F.length ? `<div id="t-bed" style="margin-top:14px"></div>` : ""}
      <div class="grid g2" style="margin-top:34px">
        ${model && model.portfolios ? `<section><h2 style="margin-top:0">Portfolio lab${fresh({ provider: "Nightly model", label: "Portfolio lab", asOf: model.as_of, expect: 1 })}</h2>
          <p class="soft" style="margin-top:0">${`${model.study.allocation.tried} ways to share money between twelve funds, tested on 2018 to 2026. Simple beat clever.`}</p>
          <ul class="rows">${[["mix", "60/40"], ["equal", "Equal weight"], ["model", "The tested rule"]].map(([k, l]) => { const P = model.portfolios[k], r = model.study.allocation.rows.find((x) => x.method === P.method);
            return `<li><b>${esc(tr(l))}</b><span><span>swing now</span> ${riskChip(P.vol, false)} <span>return a year</span> ${signed(r.hold.cagr, 1)}</span></li>`; }).join("")}</ul>
          <p><a class="btn" href="#/model">Look inside each portfolio</a></p></section>` : ""}
        <section><h2 style="margin-top:0">Market regimes ${mq("regimes-global")}${fresh("scores", "yahoo-prices")}</h2>
          <ul class="rows">${g.regimes.slice(0, 8).map((r) => `<li><b>${esc(r.market)}</b><span><span class="badge ${{ Bull: "good", Bear: "bad", Sideways: "warn" }[r.trend] || ""}">${esc(r.trend)}</span> <span>1 month</span> ${signed(r.ret_1m, 1)}</span></li>`).join("")}</ul>
          <p><a class="btn" href="#/markets">Market overview</a></p></section>
      </div>
      ${briefs ? '<div id="t-brief" style="margin-top:34px"></div>' : ""}
      <div class="grid g2" style="margin-top:34px">${reportsCard(g.reports)}${sig ? signalsCard(sig) : ""}</div>
      <h2>Your watchlist</h2>
      <div id="t-watch" class="reserve-watch" data-watch-panel="stock"><div class="card wl-panel"><div class="loading small">Loading your watchlist…</div></div></div>
      <h2>Three things to try</h2>
      <ul class="rows">${EXAMPLES.map((x) => `<li data-example="${x.id}" style="display:block"><a href="${esc(x.href)}"><b>${esc(x.title)}</b></a><div class="soft">${esc(x.what)}</div></li>`).join("")}</ul>
      <p class="soft st-feedback">Found something wrong, or want a feature for your class or project?
        <a href="https://github.com/chanwoo777/quant-platform/issues/new/choose" target="_blank" rel="noopener noreferrer">Suggest a feature or report a bug on GitHub</a>.</p>`;
    bindSearch($("#t-search", el), (s) => { location.hash = `#/stock/${encodeURIComponent(s)}`; });
    watchPanel($("#t-watch", el));
    if (briefs) drawBrief($("#t-brief", el), briefs);
    const bed = $("#t-bed", el);
    if (bed) {
      let was = 0;
      const draw = () => { const w = bed.clientWidth; if (w && Math.abs(w - was) > 8) { was = w; bed.innerHTML = window.RISK.seabed(model.funds, w); } };
      draw();
      window.addEventListener("resize", draw);
      window.onRouteCleanup(() => window.removeEventListener("resize", draw));
    }
  }

  function signalsCard(sig) {
    const R = Object.values(sig.methods).map((m) => m.results).filter(Boolean);
    if (!R.length) return "";
    const med = R.filter((r) => r.median < 0).length, ahead = R.filter((r) => r.mean > r.index_mean).length;
    return `<section><h2 style="margin-top:0">Chart signals, honestly</h2>
      <p class="soft" style="max-width:75ch"><span>${`Of the ${R.length} popular chart methods this site runs, the typical trade lost money after costs in ${med}.`}</span>
        <span>${`On average, ${ahead} of ${R.length} did better than holding the S&P 500 over the same days.`}</span> <span>The page shows the signals beside these results.</span></p>
      <p><a class="btn" href="#/signals">Signals and results</a></p></section>`;
  }

  /** The largest companies reporting earnings in the next two weeks. */
  function reportsCard(list) {
    const L = (list || []).filter((r) => earningsOf(r.er));
    if (!L.length) return "";
    return `<section><h2 style="margin-top:0">Reporting soon${fresh("scores", "yahoo-prices")}</h2>
      <p class="soft" style="margin-top:0">The largest companies with an earnings report in the next two weeks. Prices often jump on the day.</p>
      <ul class="rows">${L.map((r) => { const e = earningsOf(r.er); return `<li><span class="clip"><a href="#/stock/${encodeURIComponent(r.s)}"><b>${esc(r.s)}</b></a> <span class="soft" translate="no">${esc(r.n)}</span></span>
        <span class="keep">${e.day}${e.est ? ` <span class="muted">${esc(tr("est."))}</span>` : ""} ${ok(r.fv) ? riskChip(r.fv) : ""}</span></li>`; }).join("")}</ul></section>`;
  }

  root.START = { view, EXAMPLES };
})(typeof window !== "undefined" ? window : globalThis);
