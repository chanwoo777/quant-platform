/* The Portfolio tracker's currency, crash and comparison sections (portfolio.js draws the page).
 * Currency: data/together.json carries each currency's volatility and links; Q.inCurrency turns a holding into "its price
 * plus its currency" (research/PROTOCOL.md, part 10). Crashes: data/falls.json holds what every listing returned in each
 * past fall, and an estimate where it wasn't trading yet (part 9). Nothing here is sent anywhere.
 */
(function () {
  "use strict";
  const NAMES = { USD: "US dollars", KRW: "Korean won", EUR: "euros", JPY: "Japanese yen", GBP: "British pounds", CNY: "Chinese yuan", HKD: "Hong Kong dollars", INR: "Indian rupees",
    TWD: "Taiwan dollars", AUD: "Australian dollars", CAD: "Canadian dollars", CHF: "Swiss francs", SEK: "Swedish kronor", NOK: "Norwegian kroner", DKK: "Danish kroner" };
  const SIGN = { USD: "$", KRW: "₩", EUR: "€", JPY: "¥", GBP: "£" }, WHOLE = new Set(["KRW", "JPY", "TWD", "INR"]);
  const FALL = { 2008: "Financial crisis", 2011: "Euro debt crisis", 2018: "Rate rises and trade dispute", 2020: "Covid-19", 2022: "Inflation and rate rises", 2025: "Tariffs" };
  const TWELVE = ["SPY", "IWM", "EFA", "EEM", "VNQ", "TLT", "IEF", "LQD", "HYG", "TIP", "GLD", "DBC"];
  const PRESETS = { sp500: ["S&P 500 fund", [["SPY", 1]]], mix: ["60/40", [["SPY", 0.6], ["IEF", 0.4]]], equal: ["Equal weight, 12 funds", TWELVE.map((s) => [s, 1 / 12])] };
  const MAX_SAVED = 5, C = { pick: "mix" };

  /** The currency the visitor counts in: their choice, else won in Korean and dollars in English. */
  function home() { const c = store.get("home", null); return NAMES[c] ? c : I18N.lang === "ko" ? "KRW" : "USD"; }
  const name = (c) => tr(NAMES[c] || c);
  const tagged = (c) => `<b translate="no">${esc(name(c))}</b>`;  // inside a sentence, so the sentence translates once for all currencies
  const options = () => Object.entries(NAMES).map(([c, n]) => `<option translate="no" value="${c}"${c === home() ? " selected" : ""}>${esc(tr(n))} (${c})</option>`).join("");
  /** A US-dollar amount in the home currency. */
  function cash(usd, fx) {
    const c = home(), rate = c === "USD" ? 1 : fx[c];
    return `<b class="num" translate="no">${c === "USD" || !(rate > 0) ? money(usd, 0) : `${SIGN[c] || `${c} `}${num(usd / rate, WHOLE.has(c) || usd / rate >= 1000 ? 0 : 2)}`}</b>`;
  }

  // --- exchange rates ------------------------------------------------------------------------------
  function currency(s, T, P) {
    const H = home(), by = new Map();
    for (const r of s.rows) if (ok(r.weight) && r.weight > 0) by.set(Q.majorOf(r.cur), (by.get(Q.majorOf(r.cur)) || 0) + r.weight);
    if (!by.size) return "";
    const other = [...by].filter(([c]) => c !== H).sort((a, b) => b[1] - a[1]), share = other.reduce((a, [, w]) => a + w, 0), head = `<h2>Exchange-rate risk ${mq("currency-risk")}${fresh({ provider: "Nightly model", label: "Exchange rates and their links", asOf: P.loadsAsOf, expect: 1 })}</h2>`;
    if (!other.length) return `${head}<p style="max-width:75ch">${`Everything here is priced in ${tagged(H)}, the currency you count in, so exchange rates add nothing directly.`}</p>`;
    const swing = (c) => { const x = P.money && Q.inCurrency(0, new Array((P.loads && P.loads("SPY") || []).length).fill(0), c, H, P.money); return x ? x.vol : NaN; };
    const rows = other.map(([c, w]) => ({ c, w, vol: swing(c), hit: -0.1 * w })), diff = T && T.counted && ok(T.own) ? T.vol - T.own : NaN;
    return `${head}
      <p style="max-width:75ch"><span>${`${pct(share, 0, false)} of these holdings are priced in another currency than ${tagged(H)}.`}</span>
        <span>${!ok(diff) ? "" : Math.abs(diff) < 0.003 ? `Exchange rates leave the forecast about the same, at ${pct(T.vol, 1, false)} a year.` : diff > 0
    ? `Exchange rates raise the forecast from ${pct(T.own, 1, false)} to ${pct(T.vol, 1, false)} a year.` : `Exchange rates lower the forecast from ${pct(T.own, 1, false)} to ${pct(T.vol, 1, false)} a year, because these currencies have tended to rise when the holdings fell.`}</span></p>
      ${table([{ h: "Currency", f: (r) => `<b>${esc(name(r.c))}</b>` }, { h: "Share of the value", r: 1, f: (r) => pct(r.w, 1, false) }, { h: "Its forecast swing", r: 1, f: (r) => (ok(r.vol) ? `${pct(r.vol, 1, false)}` : "–") },
    { h: "If it falls 10%", r: 1, f: (r) => signed(r.hit, 1) }], rows, { cards: true })}
      <p class="caption"><span>${`Each currency is measured against ${tagged(H)}. The last column is the effect on the whole portfolio if share prices stayed the same.`}</span>
        <span>A company can earn its money in other currencies than the one its shares are priced in; that part is already in its price.</span></p>`;
  }

  // --- past market falls ---------------------------------------------------------------------------
  /** A listing's returns in each fall, and which of them are estimates. */
  const past = (D, sym) => { const x = D.s[sym]; return x ? D.falls.map((_, i) => ({ r: x[i + 1] === null ? NaN : x[i + 1] / 1000, est: Boolean((x[0] >> i) & 1) })) : D.falls.map(() => ({ r: NaN, est: false })); };
  const rates = (D, i) => Object.fromEntries(Object.entries(D.fx).map(([c, v]) => [c, v[i] === null ? NaN : v[i] / 10000]));
  /** What a portfolio [{sym, w, cur}] did in each fall, in the home currency. */
  function through(D, side) {
    const got = side.map((x) => past(D, x.sym)), H = home();
    return D.falls.map((f, i) => {
      const x = Q.fallReturn(side.map((a) => a.w), got.map((g) => g[i].r), side.map((a) => a.cur), H, rates(D, i)), all = side.reduce((a, b) => a + b.w, 0);
      return Object.assign(x, { from: f[0], to: f[1], est: side.reduce((a, b, k) => a + (got[k][i].est && ok(got[k][i].r) ? b.w : 0), 0) / all });
    });
  }
  const usd = (list) => list.map(([sym, w]) => ({ sym, w, cur: "USD" }));
  const sideOf = (rows) => rows.filter((r) => ok(r.weight) && r.weight > 0).map((r) => ({ sym: r.sym, w: r.weight, cur: r.cur, vol: r.fv }));

  async function falls(el, s, P) {
    const D = await load("falls.json").catch(() => null), side = sideOf(s.rows);
    if (!el || !el.isConnected) return;
    if (!D || !side.length) { el.innerHTML = ""; return; }
    const mine = through(D, side), us = through(D, usd(PRESETS.sp500[1])), mix = through(D, usd(PRESETS.mix[1])), H = home();
    const R = mine.map((x, i) => Object.assign({}, x, { us: us[i].ret, mix: mix[i].ret, i })).filter((x) => ok(x.ret) && x.covered >= 0.5).reverse();
    if (!R.length) { el.innerHTML = ""; return; }
    const worst = R.reduce((a, b) => (b.ret < a.ret ? b : a)), title = (x) => tr(FALL[x.from.slice(0, 4)] || "Market fall"), milder = R.filter((x) => x.ret > x.us).length, key = JSON.stringify([H, side.map((x) => [x.sym, x.w.toFixed(3)])]);
    if (el.dataset.key === key) return;  // a price refresh that changed nothing here: keep the chart and the open table
    el.dataset.key = key;
    const open = Boolean($("details[open]", el));
    el.innerHTML = `<h2 data-nofresh>If a past crash happened again ${mq("crash-test")}</h2>
      <p style="max-width:75ch"><span>${worst.ret >= 0 ? "" : `In the worst of these, <b translate="no">${esc(title(worst))}</b>, today's mix would have lost ${pct(-worst.ret, 0, false)}: ${cash(s.total, P.fx)} would have become ${cash(s.total * (1 + worst.ret), P.fx)}.`}</span>
        <span>${milder === R.length ? "It would have fallen less than US shares every time." : milder === 0 ? "It would have fallen more than US shares every time." : `It would have fallen less than US shares in ${milder} of ${R.length}.`}</span>
        <span>${H === "USD" ? "" : `All figures are counted in ${tagged(H)}.`}</span></p>
      <div class="chart" id="pt-falls-chart" style="min-height:300px"></div>
      ${table([{ h: "Market fall", f: (x) => `<b>${esc(title(x))}</b>` }, { h: "High to low", f: (x) => `${esc(x.from.slice(0, 7))} – ${esc(x.to.slice(0, 7))}` }, { h: "Your holdings", r: 1, f: (x) => `<b>${signed(x.ret, 0)}</b>` },
    { h: "US shares", r: 1, f: (x) => signed(x.us, 0) }, { h: "60/40", r: 1, f: (x) => signed(x.mix, 0) }, { h: "Estimated part", r: 1, f: (x) => pct(x.est, 0, false) }], R, { cards: true })}
      <details${open ? " open" : ""}><summary>Each holding in each fall</summary>
        ${table([{ h: "Symbol", f: (r) => routeLink("stock", r.sym) }, ...R.map((x) => ({ h: x.from.slice(0, 4), r: 1, f: (r) => { const m = past(D, r.sym)[x.i], one = Q.fallReturn([1], [m.r], [r.cur], H, rates(D, x.i)).ret; return ok(one) ? `${m.est ? '<span class="muted">≈</span> ' : ""}${signed(one, 0)}` : "–"; } }))], side.slice().sort((a, b) => b.w - a.w), { cards: true })}</details>
      <p class="caption"><span>${`≈ marks a holding that was not trading yet. Its figure is an estimate from similar listings, and the typical estimate was ${num(100 * D.error, 0)} points off in tests.`}</span>
        ${R.some((x) => x.covered < 0.995) ? "<span>A dash means there was nothing like it to go by; that holding is left out of that fall.</span>" : ""}
        <span>The lists hold only companies that survived, so real portfolios of those years did worse. The next fall may look like none of these.</span></p>`;
    const c = pal(), B = R.slice().reverse(), x = B.map((b) => innerWidth < 700 ? b.from.slice(0, 4) : `${title(b)} ${b.from.slice(0, 4)}`);
    plot($("#pt-falls-chart", el), [["Your holdings", "ret", c.series[0]], ["US shares", "us", c.series[1]], ["60/40", "mix", c.muted]].map(([n, k, col]) => ({ type: "bar", name: tr(n), x, y: B.map((b) => b[k]), marker: { color: col }, hovertemplate: "%{y:.0%}" })),
      layout(300, { barmode: "group", bargap: 0.35, bargroupgap: 0.08, xaxis: { type: "category", automargin: true, showgrid: false, side: "top", tickfont: { color: c.muted } }, yaxis: yaxis({ tickformat: ".0%" }), legend: { orientation: "h", y: -0.08 } }));
  }

  // --- two portfolios side by side -----------------------------------------------------------------
  const saved = () => { const x = store.get("portfolios", []); return (Array.isArray(x) ? x : []).filter((p) => p && typeof p.name === "string" && Array.isArray(p.holdings)).slice(0, MAX_SAVED)
    .map((p) => ({ name: p.name.slice(0, 40), holdings: p.holdings.filter((h) => h && Util.isTicker(String(h.sym)) && h.qty > 0) })); };
  /** The other portfolio as weights: a preset, or a saved list at last night's prices. */
  async function other(pick, P) {
    const list = PRESETS[pick] ? PRESETS[pick][1] : null, mine = list ? null : saved()[+pick.slice(1)];
    if (!list && !mine) return null;
    const rows = await Promise.all((list ? list.map(([sym]) => ({ sym })) : mine.holdings).map(async (h) => ({ h, row: await rowFor(h.sym).catch(() => null) })));
    const side = rows.map(({ h, row }, i) => ({ sym: h.sym, cur: (row && row.cur) || "USD", vol: row ? row.fv : NaN, w: list ? list[i][1] : row ? h.qty * row.px * (P.fx[row.cur] || NaN) : NaN }));
    const good = side.filter((x) => ok(x.w) && x.w > 0), total = good.reduce((a, x) => a + x.w, 0);
    return { name: list ? tr(PRESETS[pick][0]) : mine.name, side: good.map((x) => Object.assign(x, { w: x.w / total })), missing: side.length - good.length };
  }
  function measure(side, P, D) {
    const H = home(), R = side.filter((x) => x.vol > 0 && P.loads && P.loads(x.sym)), held = R.reduce((a, x) => a + x.w, 0);
    const A = R.map((x) => { const a = P.money && Q.inCurrency(x.vol, P.loads(x.sym), x.cur, H, P.money); return a && { sym: x.sym, w: x.w / held, vol: a.vol, load: a.load }; });
    const good = held >= 0.8 && A.every(Boolean), top = side.reduce((a, b) => (b.w > a.w ? b : a));
    return { A: good ? A : null, vol: good ? Q.portfolioRisk(A.map((a) => a.w), A.map((a) => a.vol), A.map((a) => a.load)).vol : NaN, top, n: side.length,
      even: 1 / side.reduce((a, x) => a + x.w * x.w, 0), away: side.reduce((a, x) => a + (Q.majorOf(x.cur) === H ? 0 : x.w), 0), falls: D ? through(D, side) : [] };
  }
  async function compare(el, s, T, P, current, open) {
    const mine = sideOf(s.rows);
    if (!el || !mine.length) return;
    if (el.contains(document.activeElement) && document.activeElement.matches("input, select")) return;  // someone is using it
    const list = saved(), run = (C.run = (C.run || 0) + 1);
    if (!PRESETS[C.pick] && !list[+C.pick.slice(1)]) C.pick = "mix";
    const [D, B] = await Promise.all([load("falls.json").catch(() => null), other(C.pick, P)]);
    if (run !== C.run || !el.isConnected || !B || !B.side.length) return;
    const a = measure(mine, P, D), b = measure(B.side, P, D), like = a.A && b.A ? Q.alike(a.A, b.A) : null, bad = (v) => -(1 - Math.exp(-1.645 * v * Math.sqrt(21 / 252)));
    const row = (h, f, hint) => ({ h, a: f(a), b: f(b), hint }), ratio = a.vol / b.vol;
    const rows = [row("Forecast risk, a year", (x) => riskChip(x.vol)), row("A bad month (1 in 20)", (x) => (ok(x.vol) ? signed(bad(x.vol), 0) : "–")), row("Largest holding", (x) => `${esc(x.top.sym)} ${pct(x.top.w, 0, false)}`),
      row("Holdings", (x) => String(x.n)), row("Spread like this many equal holdings", (x) => num(x.even, 1)), row("Priced in other currencies", (x) => pct(x.away, 0, false)),
      ...(D ? D.falls.map((f, i) => row(`${tr(FALL[f[0].slice(0, 4)] || "Market fall")} ${f[0].slice(0, 4)}`, (x) => (x.falls[i].covered >= 0.5 ? signed(x.falls[i].ret, 0) : "–"))).reverse() : [])];
    el.innerHTML = `<h2 data-nofresh>Compare with another portfolio</h2>
      <div class="controls"><div class="control"><label for="pt-cmp-pick">Compare with</label><select id="pt-cmp-pick">${Object.entries(PRESETS).map(([k, p]) => `<option value="${k}"${k === C.pick ? " selected" : ""}>${esc(tr(p[0]))}</option>`).join("")}
          ${list.map((p, i) => `<option value="s${i}"${`s${i}` === C.pick ? " selected" : ""} translate="no">${esc(p.name)}</option>`).join("")}</select></div>
        <div class="control"><label for="pt-cmp-name">Save these holdings as</label><input id="pt-cmp-name" type="text" maxlength="40" autocomplete="off" placeholder="${esc(tr("A name, e.g. Plan B"))}"></div>
        <button class="btn" type="button" id="pt-cmp-save">Save a copy</button>
        ${PRESETS[C.pick] ? "" : '<button class="btn" type="button" id="pt-cmp-open">Open it above</button><button class="btn" type="button" id="pt-cmp-del">Delete it</button>'}</div>
      <p style="max-width:75ch"><span>${!ok(ratio) ? "One of the two has too few holdings with a forecast to compare their risk." : Math.abs(ratio - 1) < 0.05 ? "Both are forecast to swing about the same." : ratio > 1 ? `Yours is forecast to swing ${num(ratio, 1)} times as much.` : `Yours is forecast to swing ${pct(1 - ratio, 0, false)} less.`}</span>
        <span>${like ? `They have ${pct(like.overlap, 0, false)} of the money in the same holdings, and their forecast swings have a link of ${num(like.corr, 2)}, where 1 is in step and 0 is unrelated.` : ""}</span></p>
      ${table([{ h: "", f: (r) => `<b>${esc(tr(r.h))}</b>` }, { h: "Your holdings", r: 1, f: (r) => r.a }, { h: B.name, r: 1, f: (r) => r.b }], rows, { cards: true })}
      <p class="caption"><span>${`Risk and falls are counted in ${tagged(home())}.`}</span> <span>${B.missing ? `${B.missing} saved holdings have no price here and are left out.` : ""}</span>
        <span>To try a different mix, save a copy, change the holdings above, and compare. Less risk usually means less return, and this table says nothing about returns.</span></p>`;
    const again = () => { document.activeElement.blur(); compare(el, s, T, P, current, open); };
    $("#pt-cmp-pick", el).addEventListener("change", (e) => { C.pick = e.target.value; again(); });
    $("#pt-cmp-save", el).addEventListener("click", () => {
      const label = $("#pt-cmp-name", el).value.trim().slice(0, 40), all = saved(), at = all.findIndex((p) => p.name === label);
      if (!label) { toast("Give the copy a name first."); return; }
      if (at < 0 && all.length >= MAX_SAVED) { toast(`Up to ${MAX_SAVED} portfolios can be saved. Delete one first.`); return; }
      if (at >= 0) all[at].holdings = current(); else all.push({ name: label, holdings: current() });
      store.set("portfolios", all); C.pick = `s${at >= 0 ? at : all.length - 1}`; toast("Saved in this browser."); again();
    });
    const chosen = () => saved()[+C.pick.slice(1)];
    const o = $("#pt-cmp-open", el), d = $("#pt-cmp-del", el);
    if (o) o.addEventListener("click", () => { if (confirm(tr("Replace the holdings above with this portfolio?"))) open(chosen().holdings); });
    if (d) d.addEventListener("click", () => { if (!confirm(tr("Delete this saved portfolio?"))) return; store.set("portfolios", saved().filter((_, i) => i !== +C.pick.slice(1))); C.pick = "mix"; again(); });
  }

  window.HOLDINGS = { home, name, tagged, options, cash, currency, falls, compare };
})();
