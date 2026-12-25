/* The depth profile: forecast risk of the model portfolio's 12 funds, drawn like the soundings on a sea chart. The
 * deeper the seabed, the more a fund is forecast to swing over the next month (data/model.json, quant/universe/
 * model_portfolio.py). The tints are the site's five risk bands (app.js riskBand), so a colour means the same here
 * as on every stock page. On phones it is a plain ranked list.
 */
(function () {
  "use strict";
  const NAMES = { SPY: "US large companies", IWM: "US small companies", EFA: "Developed markets", EEM: "Emerging markets", VNQ: "US real estate", TLT: "Long US Treasuries",
    IEF: "Medium US Treasuries", LQD: "Company bonds", HYG: "High-yield bonds", TIP: "Inflation-linked bonds", GLD: "Gold", DBC: "Commodities", BIL: "Cash (Treasury bills)" };
  const name = (s) => tr(NAMES[s] || s);

  /** A smooth line through points that never overshoots them (monotone cubic, Fritsch and Carlson 1980). */
  function smooth(p) {
    const n = p.length, d = [], m = [];
    for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]));
    for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
    let s = `${p[0][0].toFixed(1)},${p[0][1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i++) {
      const h = (p[i + 1][0] - p[i][0]) / 3;
      s += ` C${(p[i][0] + h).toFixed(1)},${(p[i][1] + m[i] * h).toFixed(1)} ${(p[i + 1][0] - h).toFixed(1)},${(p[i + 1][1] - m[i + 1] * h).toFixed(1)} ${p[i + 1][0].toFixed(1)},${p[i + 1][1].toFixed(1)}`;
    }
    return s;
  }

  function list(funds) {
    return `<ul class="rows">${funds.map((f) => `<li><a href="#/stock/${f.s}"><b>${esc(f.s)}</b> <span>${esc(name(f.s))}</span></a>${riskChip(f.vol)}</li>`).join("")}</ul>${riskKey()}`;
  }

  /** The figure as HTML. funds: [{s, vol, vol_month_ago}]. */
  function seabed(funds, width) {
    const F = funds.filter((f) => ok(f.vol)).sort((a, b) => a.vol - b.vol);
    if (!F.length) return "";
    if (width < 700) return `<div class="seabed">${list(F)}</div>`;
    const W = Math.round(width), H = 390, top = 62, floor = H - 46, col = W / F.length;
    const max = Math.max(0.24, ...F.map((f) => Math.max(f.vol, f.vol_month_ago || 0))) * 1.06;
    const y = (v) => top + (v / max) * (floor - top), x = (i) => col * (i + 0.5);
    const edge = (key) => { const p = F.map((f, i) => [x(i), y(ok(f[key]) ? f[key] : f.vol)]); return [[0, p[0][1]], ...p, [W, p[p.length - 1][1]]]; };
    const bed = smooth(edge("vol")), ago = smooth(edge("vol_month_ago"));
    const cuts = [0, ...RISK_EDGES.filter((e) => e < max), max];
    const uid = "sb" + Math.random().toString(36).slice(2, 7);
    const words = (s, w) => { const out = [""]; name(s).split(" ").forEach((t) => { const l = out[out.length - 1]; if (l && (l + " " + t).length * 6.4 > w) out.push(t); else out[out.length - 1] = l ? `${l} ${t}` : t; }); return out.slice(0, 2); };
    return `<figure class="seabed"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(tr("Forecast risk of 12 broad funds, from the calmest to the roughest"))}: ${esc(F.map((f) => `${f.s} ${pct(f.vol, 0, false)}`).join(", "))}">
      <defs><clipPath id="${uid}"><path d="M0,${top} L${bed.replace(/^/, "")} L${W},${top} Z"/></clipPath></defs>
      <rect x="0" y="${top}" width="${W}" height="${H - top}" fill="var(--bg-soft)"/>
      <g clip-path="url(#${uid})"><g class="water" style="transform-origin:0 ${top}px">${cuts.slice(0, -1).map((c, i) => `<rect x="0" y="${y(c).toFixed(1)}" width="${W}" height="${(y(cuts[i + 1]) - y(c) + 1).toFixed(1)}" fill="var(--d${i + 1})"/>`).join("")}</g></g>
      ${RISK_EDGES.filter((e) => e < max).map((e) => `${Math.abs(y(e) - 10 - y(F[F.length - 1].vol)) < 14 ? "" : `<text class="tint" x="${W - 6}" y="${(y(e) - 6).toFixed(1)}" font-size="12" text-anchor="end">${pct(e, 0, false)}</text>`}<line x1="0" x2="${W}" y1="${y(e).toFixed(1)}" y2="${y(e).toFixed(1)}" stroke="var(--text)" stroke-opacity="0.16" stroke-dasharray="2 5"/>`).join("")}
      <line x1="0" x2="${W}" y1="${top}" y2="${top}" stroke="var(--text)" stroke-width="1.5"/>
      <path d="M${ago}" fill="none" stroke="var(--accent)" stroke-width="1.8" stroke-dasharray="6 5"/>
      <path d="M${bed}" fill="none" stroke="var(--text)" stroke-width="2.4"/>
      ${F.map((f, i) => `<a href="#/stock/${f.s}" aria-label="${esc(`${f.s}, ${name(f.s)}: ${pct(f.vol, 0, false)}`)}"><title>${esc(`${name(f.s)} (${f.s}): ${pct(f.vol, 1, false)}${ok(f.vol_month_ago) ? `, ${tr("a month ago")} ${pct(f.vol_month_ago, 1, false)}` : ""}`)}</title>
        <rect class="col" x="${(col * i + 2).toFixed(1)}" y="4" width="${(col - 4).toFixed(1)}" height="${H - 8}" fill="transparent" rx="4"/>
        ${words(f.s, col - 8).map((w, k, a) => `<text class="sub" x="${x(i).toFixed(1)}" y="${top - 11 - 14 * (a.length - 1 - k)}" font-size="11.5" text-anchor="middle">${esc(w)}</text>`).join("")}
        <text class="snd" x="${x(i).toFixed(1)}" y="${(Math.max(y(f.vol), y(f.vol_month_ago || 0) < y(f.vol) + 26 ? y(f.vol_month_ago || 0) : 0) + 23).toFixed(1)}" font-size="19" text-anchor="middle">${(100 * f.vol).toFixed(0)}</text>
        <text class="sub" x="${x(i).toFixed(1)}" y="${H - 10}" font-size="12" font-weight="600" text-anchor="middle">${esc(f.s)}</text></a>`).join("")}
    </svg>
    <figcaption class="depth-row">${riskKey()}<p class="caption"><span>Numbers are the forecast price swing over the next month, as a percentage a year.</span> <span>The dashed line is the forecast a month ago.</span></p></figcaption></figure>`;
  }
  window.RISK = { seabed, name, NAMES };
})();
