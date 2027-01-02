/* Free Quant Platform: static web dashboard.
 * Reads the JSON written by `python -m quant.web.export` (data/) and renders the pages with
 * Plotly; quant.js (window.Q) does the in-browser statistics, live.js the WebSocket charts and
 * quantum.js the Quantum page. Hash routes: #/global, #/markets, #/stock/<ticker>,
 * #/financials/<ticker>, #/compare/<A,B,C>, #/quantum/<section>, #/live/<symbol> (#/bot, the retired paper bot,
 * redirects to #/global). Pretty paths (/stock/AAPL) redirect via 404.html.
 */
/* exported basketHtml, bindBasket, basketPrices, sameSet, riskKey, drawBrief */  // used by quantum.js, research.js, risk.js and start.js
"use strict";

// --- data -----------------------------------------------------------------------------------------
const cache = new Map();
/** An abort signal for a request timeout (undefined on browsers without AbortSignal.timeout). */
const timeoutSignal = (ms) => (window.AbortSignal && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
const fetchJson = (url, path, opts) => fetch(url, Object.assign({ signal: timeoutSignal(30000) }, opts)).then((r) => {
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
});
/** A data file, once per page load. meta.json is always revalidated; every other file is fetched as
 * data/<file>?v=<the export's time>, so a new nightly export is never mixed with yesterday's cached files. */
function load(path) {
  if (!cache.has(path)) {
    const req = path === "meta.json" ? fetchJson("data/meta.json", path, { cache: "no-cache" })
      : dataVersion().then((v) => fetchJson(`data/${path}${v ? `?v=${v}` : ""}`, path));
    cache.set(path, req.catch((e) => { cache.delete(path); e.dataPath = path; throw e; }));  // dataPath: the page says which file is missing
  }
  return cache.get(path);
}
const dataVersion = () => load("meta.json").then((m) => String(m.generated_at || "").replace(/\D/g, "").slice(0, 12)).catch(() => "");

// --- code loaded when a page needs it ---------------------------------------------------------------
// index.html loads only the core (i18n, util, quant, app); each route's script and Plotly come on demand.
const ASSET_V = (document.querySelector('meta[name="asset-version"]') || {}).content || "";
const PLOTLY_URL = "https://cdn.jsdelivr.net/npm/plotly.js-finance-dist-min@2.35.2/plotly-finance.min.js";
// Subresource Integrity: the browser refuses the file if jsDelivr ever serves different bytes for this version.
const PLOTLY_SRI = "sha384-KsNgLhXFbcwGkJtsvDe7JYwiZXVXe8STH+79eXVSy1QAvMAsVtRF+Y4lkr1lwRut";
const MODULES = { model: "model.js", evidence: "evidence.js", risk: "risk.js", live: "live.js", quantum: "quantum.js", research: "research.js", methodology: "methodology.js", trust: "trust.js", start: "start.js",
  pairs: "pairs.js", portfolio: "portfolio.js", holdings: "holdings.js", credit: "credit.js", signals: "signals.js" };
const scripts = new Map();
function needScript(src, label, integrity) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((done, fail) => {
      const s = Object.assign(document.createElement("script"), { src, async: true });
      if (integrity) { s.integrity = integrity; s.crossOrigin = "anonymous"; }
      s.onload = done;
      s.onerror = () => { scripts.delete(src); s.remove(); fail(new Error(`${label} couldn't load; check your connection`)); };
      document.head.appendChild(s);
    }));
  }
  return scripts.get(src);
}
const need = (...names) => Promise.all(names.map((n) => needScript(`assets/${MODULES[n]}${ASSET_V ? `?v=${ASSET_V}` : ""}`, MODULES[n])));
const needPlotly = () => (window.Plotly ? Promise.resolve() : needScript(PLOTLY_URL, "The chart library (cdn.jsdelivr.net)", PLOTLY_SRI));
const NS = (window.QP_STORAGE && QP_STORAGE.NS) || "qp:v1:";  // storage namespace, from boot.js
const store = {
  // keys are namespaced "qp:v1:" (boot.js); a value that doesn't parse is dropped and the default used
  get(k, fallback = null) {
    try { const v = localStorage.getItem(NS + k); return v === null ? fallback : JSON.parse(v); }
    catch (e) { try { localStorage.removeItem(NS + k); } catch (e2) { /* blocked */ } return fallback; }
  },
  set(k, v) { try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch (e) { /* private mode: keep in memory only */ } },
  del(k) { try { localStorage.removeItem(NS + k); } catch (e) { /* ignore */ } },
};

// --- formatting -----------------------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ok = (x) => x !== null && x !== undefined && Number.isFinite(x);
const minus = (s) => s.replace(/^-/, "−");
function pct(x, d = 1, sign = true) {
  if (!ok(x)) return "–";
  return minus((sign && x > 0 ? "+" : "") + (x * 100).toFixed(d) + "%");
}
function num(x, d = 2, sign = false) {
  if (!ok(x)) return "–";
  return minus((sign && x > 0 ? "+" : "") + x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
}
function money(x, d = 0) {
  if (!ok(x)) return "–";
  const sign = x < 0 ? "−" : "", a = Math.abs(x);  // −$3,840, not $-3,840
  for (const [u, v] of [["T", 1e12], ["B", 1e9], ["M", 1e6]]) {
    if (a >= v) return sign + "$" + (a / v).toFixed(Math.max(d, 1)) + u;
  }
  return sign + "$" + a.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}
/** Line icons (drawn here, so nothing depends on which symbols a device's font has). */
const ICONS = { star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8L3.5 9.7l5.9-.8z"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
  down: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>', camera: '<path d="M4 8h3.5L9 5.5h6L16.5 8H20v11H4z"/><circle cx="12" cy="13" r="3.4"/>',
  full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>', keys: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8"/>',
  swap: '<path d="M4 8h14l-3-3M20 16H6l3 3"/>', warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.01"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.01"/>',
  check: '<path d="M5 13l4 4L19 7"/>', out: '<path d="M14 5h5v5M19 5l-9 9M17 14v5H5V7h5"/>' };
const icon = (name, solid) => `<svg class="ico" viewBox="0 0 24 24" fill="${solid ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

// --- forecast risk: one scale for the whole site (quant/universe/risk.py) ----------------------------
const RISK_WORDS = ["Very low", "Low", "Medium", "High", "Very high"], RISK_EDGES = [0.1, 0.2, 0.3, 0.5];
const riskBand = (v) => (ok(v) ? 1 + RISK_EDGES.filter((e) => Math.round(v * 100) / 100 >= e).length : null);  // by the whole percent shown
/** The forecast swing a year as a depth chip: "High 35%". */
const riskChip = (v, words = true) => (ok(v) ? `<span class="depth b${riskBand(v)}" title="${esc(tr("Forecast price swing a year (one standard deviation). It says how far a price may move, not which way."))}">${words ? `<span>${RISK_WORDS[riskBand(v) - 1]}</span> ` : ""}<span>${pct(v, 0, false)}</span></span>` : "–");
const riskKey = () => `<ul class="depth-key">${RISK_WORDS.map((w, i) => `<li><i style="background:var(--d${i + 1})"></i><span>${w}</span> <span>${i === 0 ? "under 10%" : i === 4 ? "50% or more" : `${[10, 20, 30][i - 1]}–${[20, 30, 50][i - 1]}%`}</span></li>`).join("")}</ul>`;
/** The range a price should end in, 9 times out of 10, after `days` sessions: 1.645 standard deviations. */
const riskRange = (px, v, days = 21) => { const w = 1.645 * v * Math.sqrt(days / 252); return [px * Math.exp(-w), px * Math.exp(w)]; };

/** The numbers on a stock page as plain sentences, by rule: size, the year so far, how rough it may be, how it compares. */
function plainRead(r) {
  if (!r || r.a === "i") return "";
  const L = [], p = (x) => pct(Math.abs(x), 0, false);
  if (r.a === "s" && ok(r.cap)) L.push(document.documentElement.lang === "ko" ? `회사 전체의 가치는 약 ${r.cap >= 1000 ? `${num(r.cap / 1000, 1)}조` : `${num(r.cap * 10, 0)}억`} 달러입니다.` : `The whole company is worth about ${r.cap >= 1000 ? `$${num(r.cap / 1000, 1)} trillion` : `$${num(r.cap, r.cap >= 10 ? 0 : 1)} billion`}.`);
  if (ok(r.ytd)) L.push(Math.abs(r.ytd) < 0.005 ? "Its price is about where it started the year." : r.ytd > 0 ? `Its price is up ${p(r.ytd)} this year.` : `Its price is down ${p(r.ytd)} this year.`);
  if (ok(r.d200) && Math.abs(r.d200) >= 0.005) L.push(r.d200 > 0 ? `It is ${p(r.d200)} above its average of the last 200 sessions.` : `It is ${p(r.d200)} below its average of the last 200 sessions.`);
  if (ok(r.fv)) L.push(`Over the next month, the model expects a move smaller than ${pct(r.fv * Math.sqrt(21 / 252), 0, false)} either way about two times out of three.`);
  if (r.a === "s" && ok(r.v)) L.push(r.v >= 67 ? "Measured against its profits and assets, it is cheaper than most similar stocks." : r.v <= 33 ? "Measured against its profits and assets, it is more expensive than most similar stocks." : "Measured against its profits and assets, its price is in the middle of similar stocks.");
  if (r.a === "s" && ok(r.q)) L.push(r.q >= 67 ? "It is more profitable than most of them." : r.q <= 33 ? "It is less profitable than most of them." : "Its profitability is about average.");
  return L.length < 2 ? "" : `<section class="plain"><h2>In plain words</h2><p>${L.map((x) => `<span>${x}</span>`).join(" ")}</p></section>`;
}

const tone = (x) => (!ok(x) ? "" : x > 0 ? "pos" : x < 0 ? "neg" : "");
const toneMark = { bullish: "▲ bullish", bearish: "▼ bearish", neutral: "● neutral" };
// The data keeps its codes (BUY / HOLD / AVOID); the page shows neutral words, never an instruction to trade.
const SIGNAL = { BUY: "▲ Positive", HOLD: "● Neutral", AVOID: "▼ Negative", "N/A": "–" };
const SIGNAL_NOTE = "Positive / Neutral / Negative are mechanical signal labels from ranking past data against peers: not recommendations, and not predictions of returns.";
const RISK_NOTE = "Scores and signals describe past data. They are not advice, and past performance does not predict future results.";
const riskNote = () => `<p class="risk-note" role="note">${RISK_NOTE}</p>`;
const CLASS_NAME = { s: "Stock", e: "ETF", c: "Crypto", i: "Index" };
const signed = (x, d = 2) => `<span class="${tone(x)}">${pct(x, d)}</span>`;
/** A small "?" link to a metric's section on the Methodology page. */
const mq = (id) => `<a class="mq" href="#/methodology/${id}" title="How this is calculated" aria-label="How this is calculated">?</a>`;

function kpi(label, value, sub = "", help = "", q = "") {
  return `<div class="card kpi"><div class="label"${help ? ` title="${esc(help)}"` : ""}>${esc(label)}${help ? ` ${icon("info")}` : ""}${q ? mq(q) : ""}</div>
    <div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
}
function bar(v, max = 100) {
  if (!ok(v)) return "–";
  const w = Math.max(0, Math.min(100, (100 * v) / max));
  return `<div class="bar-cell"><div class="track"><div class="fill" style="width:${w}%"></div></div><span class="num">${v.toFixed(0)}</span></div>`;
}
function spark(points, w = 90, h = 24, color) {
  if (!points || points.length < 2) return "";
  const lo = Math.min(...points), hi = Math.max(...points), span = hi - lo || 1;
  const xy = points.map((p, i) => `${((i / (points.length - 1)) * (w - 2) + 1).toFixed(1)},${(h - 1 - ((p - lo) / span) * (h - 2)).toFixed(1)}`);
  const up = points[points.length - 1] >= points[0];
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline fill="none" stroke="${color || (up ? pal().up : pal().down)}" stroke-width="1.5" points="${xy.join(" ")}"/></svg>`;
}
function chips(name, options, selected, multi = true) {
  return `<div class="chips" data-chips="${name}" data-multi="${multi}">${options.map(([v, label]) =>
    `<button type="button" class="chip${selected.has(v) ? " on" : ""}" data-v="${esc(v)}">${esc(label)}</button>`).join("")}</div>`;
}
function bindChips(root, name, selected, multi, onChange) {
  root.querySelectorAll(`[data-chips="${name}"] .chip`).forEach((b) => b.addEventListener("click", () => {
    const v = b.dataset.v;
    if (multi) { selected.has(v) ? selected.delete(v) : selected.add(v); } else { selected.clear(); selected.add(v); }
    root.querySelectorAll(`[data-chips="${name}"] .chip`).forEach((x) => x.classList.toggle("on", selected.has(x.dataset.v)));
    onChange();
  }));
}
function table(cols, rows, opts = {}) {
  if (!rows.length) return `<div class="empty">${esc(opts.empty || "Nothing to show.")}</div>`;
  const head = cols.map((c) => `<th class="${c.r ? "r" : ""}${c.sort ? " sortable" : ""}" ${c.sort ? `data-sort="${c.sort}"` : ""}>${esc(c.h)}${c.mark || ""}</th>`).join("");
  const body = rows.map((r, i) => `<tr class="${opts.click ? "clickable" : ""}${opts.rowClass ? " " + opts.rowClass(r) : ""}" data-i="${i}">${cols.map((c) =>
    `<td class="${c.r ? "r" : ""}${c.cls ? " " + c.cls : ""}${c.wide ? " wide" : ""}"${c.style ? ` style="${c.style(r)}"` : ""}${opts.cards ? ` data-h="${esc(tr(c.h))}"` : ""}>${opts.cards ? `<span>${c.f(r)}</span>` : c.f(r)}</td>`).join("")}</tr>`).join("");
  return `<div class="table-wrap${opts.tall ? " tall" : ""}"><table${opts.cards ? ' class="cards"' : ""}><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}
// --- error states: every panel that can fail says why and offers to try again --------------------------
const retries = new Map();
let retryId = 0;
/** An error panel with a "Try again" button; `retry` re-runs just that panel (default: the whole page).
 * Failed downloads aren't cached (load, dailyHistory), so trying again really fetches again. */
/** What a visitor sees for an error: our own readable messages pass through; anything with a file path, an
 * HTTP status, a URL or a stack frame becomes a plain sentence, and the detail goes to the console. */
function publicError(message) {
  const s = String(message || "");
  if (/timed? ?out|TimeoutError|aborted/i.test(s)) { console.warn(s); return "The request timed out. Try again in a moment."; }
  if (/Failed to fetch|NetworkError|Load failed|ERR_[A-Z_]+/i.test(s)) { console.warn(s); return "Couldn't reach the data source. Check your connection and try again."; }
  if (/HTTP \d{3}|\.json\b|\.js\b|https?:\/\/|\bat \S+ \(|[A-Za-z]:\\|\/[a-z_]+\/[a-z_]+\.py/i.test(s)) { console.warn(s); return "This data couldn't be loaded right now. Try again in a moment."; }
  return s;
}
function errorBox(message, retry = null) {
  message = publicError(message);
  const id = String(++retryId);
  retries.set(id, retry || (() => render()));
  if (retries.size > 200) retries.delete(retries.keys().next().value);
  return `<div class="panel-error" role="alert"><span class="pe-icon" aria-hidden="true">!</span><span class="pe-msg">${esc(message)}</span>
    <button type="button" class="btn q-small" data-retry="${id}">Try again</button></div>`;
}
document.addEventListener("click", (e) => {  // footer: "Clear my saved data"
  const b = e.target.closest && e.target.closest("[data-clear-data]");
  if (!b || !window.QP_STORAGE) return;
  if (!confirm(tr("Remove your watchlist, alerts, settings and language choice from this browser?"))) return;
  let n = 0;
  try { n = QP_STORAGE.clearAll(); } catch (err) { toast("Your browser blocked access to its storage, so there was nothing to clear."); return; }
  watchCache = null;
  toast(n ? `Removed ${n} saved items. The page now uses its defaults.` : "Nothing was saved.");
  setTimeout(() => location.reload(), 1200);
});
document.addEventListener("click", (e) => {  // the skip link moves focus to the page, not the URL
  const skip = e.target.closest && e.target.closest("a.skip");
  if (skip) { e.preventDefault(); $("#view").focus(); }
});
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("[data-retry]");
  if (!b || !retries.has(b.dataset.retry)) return;
  const box = b.closest(".panel-error");
  if (box) box.innerHTML = '<span class="loading-inline">Trying again…</span>';
  retries.get(b.dataset.retry)();
});
/** http(s) URLs only: a feed's javascript:, data: or relative link becomes null. */
const safeUrl = (url) => { try { const u = new URL(String(url)); return u.protocol === "https:" || u.protocol === "http:" ? u.href : null; } catch (e) { return null; } };
const link = (url, text = "Open", data = false) => {
  const href = url ? safeUrl(url) : null;
  if (!href) return url && text !== "Open" ? `<span${data ? ' translate="no"' : ""}>${esc(text)}</span>` : "–";
  return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer"${data ? ' translate="no"' : ""}>${esc(text)}</a>`;
};
/** Data shown as is in every language (company names, headlines): the page translator skips it. */
const raw = (s) => `<span translate="no">${esc(s ?? "")}</span>`;
const routeLink = (route, sym, text) => `<a href="#/${route}/${encodeURIComponent(sym)}">${text ?? `<b>${esc(sym)}</b>`}</a>`;

// --- data status (status.json, written by the nightly job: quant/web/status.py) ---------------------
/** Weekdays from an ISO date to today (UTC), like numpy.busday_count in status.py: 1 = yesterday's close.
 * calendar: count every day (coins trade at weekends). */
function ageDays(iso, calendar = false, now = new Date()) {
  if (!iso) return null;
  const a = Date.parse(String(iso).slice(0, 10) + "T00:00:00Z"), b = Date.parse(now.toISOString().slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(a)) return null;
  if (calendar) return Math.max(0, Math.round((b - a) / 864e5));
  let n = 0;
  for (let t = a; t < b; t += 864e5) { const w = new Date(t).getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return n;
}
/** green, amber when older than expected, red beyond three times that (the same rule as status.py). */
const ageState = (age, expect = 1) => (age === null || age === undefined ? "red" : age > 3 * expect ? "red" : age > expect ? "amber" : "green");
const STATE_RANK = { green: 0, amber: 1, red: 2 };
const worstState = (states) => states.reduce((w, s) => (STATE_RANK[s] > STATE_RANK[w] ? s : w), "green");
const STATE_TEXT = { green: "fresh", amber: "older than expected", red: "missing or stale" };
let statusDoc;  // status.json once loaded; null when it isn't published
async function dataStatus() {
  if (statusDoc === undefined) statusDoc = await load("status.json").catch(() => null);
  return statusDoc;
}
/** A status.json source with its age and state recomputed for today: never better than the nightly state,
 * so a site that stopped updating turns amber, then red, on its own. */
function sourceState(id) {
  const s = statusDoc && (statusDoc.sources || []).find((x) => x.id === id);
  if (!s) return { id, label: id, provider: "", asOf: null, age: null, expect: 1, state: "red",
    error: statusDoc ? `no "${id}" source in status.json` : "status.json is missing from this export" };
  const age = ageDays(s.as_of, s.calendar);
  return { id, label: s.label, provider: s.provider, asOf: s.as_of, age, expect: s.expect_days || 1, error: s.error,
    state: worstState([s.state || "red", s.error ? "red" : "green", ageState(age, s.expect_days || 1)]) };
}
// --- freshness badges: every panel names its source and as-of date, coloured by age -------------------
/** A part loaded in the browser, or a per-symbol date: {provider, label, asOf, expect?, calendar?, live?, error?}. */
function partState(p) {
  const asOf = p.live ? new Date().toISOString().slice(0, 10) : p.asOf, expect = p.expect || 1;
  const age = ageDays(asOf, p.calendar);
  return { label: p.label || p.provider, provider: p.provider || "", asOf, age, expect, calendar: !!p.calendar, error: p.error,
    state: p.error ? "red" : p.state || ageState(age, expect) };
}
/** Badge for prices loaded in the browser (priceHistory), or for the error that stopped them. */
const pxSrc = (h) => (h && !h.error && h.dates && h.dates.length
  ? { provider: h.source, label: `${h.weekly ? "Weekly" : "Daily"} prices loaded in your browser`, asOf: h.dates[h.dates.length - 1], calendar: h.source === "Binance", expect: h.weekly ? 5 : 1 }
  : { provider: "CNBC / Binance", label: "Prices loaded in your browser", error: (h && h.error) || "no prices" });
/** The freshness badge: status.json source ids and/or browser parts. Shows the providers and the oldest
 * as-of date; green, amber (older than expected) or red (missing, failed or 3x too old); links to #/status. */
function fresh(...parts) {
  const infos = parts.flat().filter(Boolean).map((p) => (typeof p === "string" ? sourceState(p) : partState(p)));
  if (!infos.length) return "";
  const state = worstState(infos.map((i) => i.state)), oldest = infos.map((i) => i.asOf).filter(Boolean).sort()[0];
  const names = [...new Set(infos.map((i) => tr(i.provider || i.label)))].join(" + ");
  const src = infos.map((i) => `${i.label}${i.provider && i.provider !== i.label ? ` (${i.provider})` : ""}, ${i.asOf ? `as of ${i.asOf}` : "no date"}`).join("; ");
  const tip = infos.map((i) => `${tr(i.label)}${i.provider && i.provider !== i.label ? ` · ${tr(i.provider)}` : ""}: ${i.asOf
    ? tr(`as of ${i.asOf}, ${i.age} ${i.calendar ? "days" : "weekdays"} old (expected ≤ ${i.expect})`) : tr("no data")} · ${tr(STATE_TEXT[i.state])}${i.error ? ` · ${tr(i.error)}` : ""}`).join("\n");
  // Translated here, so the page translator leaves the badge alone (translate="no"); data-src stays English for CSV headers.
  return ` <a class="fresh ${state}" href="#/status" translate="no" data-src="${esc(src)}" data-asof="${esc(oldest || "")}" title="${esc(tip + "\n" + tr("Data status →"))}"><i aria-hidden="true">${{ green: "✓", amber: "!", red: "×" }[state]}</i><span class="sr-only">${esc(tr(STATE_TEXT[state]))}: </span>${esc(names)} · ${oldest ? esc(I18N.localToken(oldest)) : esc(tr("missing"))}</a>`;
}
// Each route's default source, given to any panel heading the view didn't label itself (null: no data panels).
const PAGE_SOURCES = { global: ["scores"], markets: ["deep-prices"], stock: ["scores"], financials: ["yahoo-fundamentals"], compare: ["scores"],
  quantum: [{ provider: "Simulated in your browser", live: true }], pairs: [{ provider: "Backtested in your browser", live: true }],
  portfolio: [{ provider: "Live quotes in your browser", live: true }], credit: null, start: null, "track-record": ["track"], live: null, methodology: null, status: null, changelog: null };
let pageSources = null;
/** Give every h2 and chart title in the view (and the drawer) a badge, unless it has one or opts out (data-nofresh). */
function decorate(root) {
  if (!pageSources) return;
  root.querySelectorAll("h2, .chart-title").forEach((h) => {
    if (h.querySelector(".fresh") || h.closest("[data-nofresh]") || !h.textContent.trim()) return;
    h.insertAdjacentHTML("beforeend", fresh(pageSources));
    h.lastElementChild.dataset.default = "1";
  });
}
// --- CSV downloads: every table and chart, with its source and as-of date in the file's header -------
const DISCLAIMER = Util.DISCLAIMER;
const csvExtra = new WeakMap();  // element -> () => {cols, rows}, for panels that aren't a <table> or a Plotly chart
function csvFor(el, fn) { if (el) { csvExtra.set(el, fn); el.dataset.csv = "1"; } }
function cellText(c) {
  const x = c.cloneNode(true);
  x.querySelectorAll(".mq, .fresh, button, .cmp-src, summary").forEach((n) => n.remove());
  x.querySelectorAll("div, br, li").forEach((n) => n.before(" "));  // keep nested lines apart
  return x.textContent.replace(/\s+/g, " ").trim();
}
/** The last element matching `sel` before `el` in the page (its panel's heading or badge). */
function before(el, sel) {
  let found = null;
  for (const n of document.querySelectorAll(sel)) { if (n !== el && n.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && !n.contains(el)) found = n; }
  return found;
}
function panelData(el) {
  if (csvExtra.has(el)) return csvExtra.get(el)();
  const tbl = el.querySelector("table");
  if (tbl) {
    const rows = [...tbl.rows].map((tr) => [...tr.cells].map(cellText));
    return { cols: rows[0] || [], rows: rows.slice(1).filter((r) => r.some(Boolean)) };
  }
  const rows = [];
  for (const t of el.data || []) {
    const name = t.name || t.type || "series";
    if (t.type === "candlestick") (t.x || []).forEach((x, i) => rows.push([name, x, t.open[i], t.high[i], t.low[i], t.close[i]]));
    else if (t.type === "heatmap") (t.z || []).forEach((zr, i) => zr.forEach((z, j) => rows.push([name, `${(t.x || [])[j] ?? j} / ${(t.y || [])[i] ?? i}`, z])));
    else { const n = Math.max((t.x || []).length, (t.y || []).length); for (let i = 0; i < n; i++) rows.push([name, t.x ? t.x[i] : i, t.y ? t.y[i] : ""]); }
  }
  const candles = (el.data || []).some((t) => t.type === "candlestick");
  return { cols: candles ? ["series", "x", "open/y", "high", "low", "close"] : ["series", "x", "y"], rows };
}
function downloadPanel(el) {
  const { cols, rows } = panelData(el);
  const head = before(el, "#view h1, #view h2, #view h3, #view .chart-title, #drawer h2, #drawer .chart-title, #view .panel-meta");
  const badge = el.closest("[data-fresh-src]") || before(el, ".fresh");
  const title = head ? cellText(head) : document.title;
  const asOf = badge ? badge.dataset.asof || "" : "";
  saveCsv([`Free Quant Platform: ${title}`, `Source: ${badge ? badge.dataset.src : "see the page"}`, `As of: ${asOf || "n/a"}`,
    `Downloaded: ${new Date().toISOString()} from ${location.origin}${location.pathname}${location.hash}`, DISCLAIMER], cols, rows, Util.fileName(title, asOf, "csv"));
}
/** Download rows as CSV with the given header lines (Util.toCsv: BOM, quoted, formula-safe). */
function saveCsv(header, cols, rows, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([Util.toCsv(header, cols, rows)], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
// --- PNG export: a chart as an image, with the site's address and the data's as-of date on it ----------
const SITE_URL = "chanwoo777.github.io/quant-platform";
/** Draw `img` (a chart) on a canvas with a footer strip: the panel's title and source on the left, the site
 * and the as-of date on the right, the disclaimer below, plus a faint watermark of the address in the chart's
 * corner. Nothing else from the page or the browser goes into the image. */
function watermark(img, { title = "", asOf = "", source = "", scale = 2 } = {}) {
  const c = pal(), strip = 46 * scale, canvas = document.createElement("canvas");
  canvas.width = img.width; canvas.height = img.height + strip;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = c.surface; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  ctx.save();
  ctx.globalAlpha = 0.14; ctx.fillStyle = c.ink; ctx.font = `600 ${13 * scale}px ${FONT}`; ctx.textAlign = "right"; ctx.textBaseline = "top";
  ctx.fillText(SITE_URL, img.width - 60 * scale, 8 * scale);  // top right, clear of the axes
  ctx.restore();
  ctx.fillStyle = c.grid; ctx.fillRect(0, img.height, canvas.width, scale);
  ctx.textBaseline = "middle"; ctx.font = `${11 * scale}px ${FONT}`;
  const right = `${SITE_URL} · ${asOf ? `data as of ${asOf}` : new Date().toISOString().slice(0, 10)}`;
  const room = canvas.width - ctx.measureText(right).width - 34 * scale;
  const label = source ? `${title} · Source: ${source}` : title;
  let t = label;
  while (t && ctx.measureText(t).width > room) t = t.slice(0, -2);
  const row1 = img.height + 15 * scale, row2 = img.height + 34 * scale;
  ctx.fillStyle = c.ink2; ctx.textAlign = "left";
  ctx.fillText(t === label ? t : `${t.trimEnd()}…`, 10 * scale, row1);
  ctx.fillStyle = c.muted; ctx.textAlign = "right";
  ctx.fillText(right, canvas.width - 10 * scale, row1);
  ctx.font = `${10 * scale}px ${FONT}`; ctx.textAlign = "left";
  ctx.fillText(DISCLAIMER, 10 * scale, row2);
  return canvas;
}
function saveCanvas(canvas, name) {
  canvas.toBlob((blob) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, "image/png");
}
/** The panel title and as-of date for a chart (its heading and freshness badge). */
function panelMeta(el) {
  const head = before(el, "#view h1, #view h2, #view h3, #view .chart-title, #drawer h2, #drawer .chart-title, #view .panel-meta");
  const badge = el.closest("[data-fresh-src]") || before(el, ".fresh");
  return { title: head ? cellText(head) : document.title, asOf: badge ? badge.dataset.asof || "" : "", source: badge ? badge.dataset.src || "" : "" };
}
async function downloadPng(el) {
  if (!window.Plotly || !el.data) return;
  const { title, asOf, source } = panelMeta(el);
  const url = await Plotly.toImage(el, { format: "png", width: Math.max(900, el.clientWidth), height: Math.max(360, el.clientHeight), scale: 2 });
  const img = await new Promise((done, fail) => {  // onload, not img.decode(), which never settles in some embedded browsers
    const i = new Image();
    i.onload = () => done(i); i.onerror = () => fail(new Error("the chart image didn't load"));
    i.src = url;
  });
  saveCanvas(watermark(img, { title, asOf, source }), Util.fileName(title, asOf, "png", "chart"));
}
/** "CSV" above every table, chart and registered panel that has data, and "PNG" next to it on charts. */
function addDownloads(root) {
  root.querySelectorAll(".table-wrap, .chart.js-plotly-plot, [data-csv]").forEach((el) => {
    if (el.parentElement.closest(".table-wrap, [data-csv]")) return;
    const prev = el.previousElementSibling;
    if (prev && prev.classList.contains("dl-row")) return;
    const png = el.classList.contains("js-plotly-plot") ? '<button type="button" class="dl" data-png title="Download this chart as a PNG image, marked with the site and the as-of date">PNG</button>' : "";
    el.insertAdjacentHTML("beforebegin", `<div class="dl-row">${png}<button type="button" class="dl" title="Download this panel as CSV, with its source and as-of date">CSV</button></div>`);
  });
}
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("button.dl");
  if (!b) return;
  const el = b.parentElement.nextElementSibling;
  if (b.hasAttribute("data-png")) downloadPng(el).catch((err) => { console.warn(err); toast("Couldn't make the image. Try again in a moment."); });
  else downloadPanel(el);
});
function watchPanels() {
  let timer = null;
  const run = () => { timer = null; for (const r of [$("#view"), $("#drawer")]) { decorate(r); addDownloads(r); } };
  const obs = new MutationObserver((records) => {
    if (records.every((r) => r.target.closest && r.target.closest(".js-plotly-plot, .pc-stage"))) return;  // chart internals
    if (!timer) timer = setTimeout(run, 60);
  });
  obs.observe($("#view"), { childList: true, subtree: true });
  obs.observe($("#drawer"), { childList: true, subtree: true });
}

// Quality flags from the nightly checks (quant/web/quality.py), published per symbol as "dq".
const DQ_LABEL = { duplicate: "repeated rows", gap: "3+ missing sessions", negative: "a close at or below zero", zero_volume: "zero volume on 5+ of 20 sessions",
  unit_change: "a 20x one-day jump (a unit change?)", stale: "no price for 5+ sessions", outlier: "a move beyond 5 standard deviations (flagged for review)" };
/** A GitHub issue form, pre-filled (field ids from .github/ISSUE_TEMPLATE). */
const issueLink = (template, fields = {}) => `https://github.com/chanwoo777/quant-platform/issues/new?${new URLSearchParams({ template, ...fields })}`;
const dqCodes = (s) => (s ? String(s).split(",").filter(Boolean) : []);
/** A warning mark next to a symbol whose series failed a check (outliers alone are only for review, so no mark). */
function dqMark(dq) {
  const codes = dqCodes(dq).filter((c) => c !== "outlier");
  return codes.length ? ` <a class="dq" href="#/status" title="Data check failed: ${esc(codes.map((c) => DQ_LABEL[c] || c).join("; "))}. Numbers from this series may be wrong.">${icon("warn")}</a>` : "";
}
function dqNote(dq) {
  const codes = dqCodes(dq);
  if (!codes.length) return "";
  const review = codes.length === 1 && codes[0] === "outlier";
  return `<div class="note ${review ? "" : "dq-note"}"><b>${review ? "Flagged for review" : "Data check failed"}:</b> tonight's checks found ${esc(codes.map((c) => DQ_LABEL[c] || c).join("; "))}
    in this symbol's price series. ${review ? "The move may be real; it is listed for review." : "Scores and returns from it may be wrong."} <a href="#/status">Data status</a> ·
    <a href="${esc(issueLink("data_error.yml", { link: location.href }))}" target="_blank" rel="noopener noreferrer">Report a data error</a></div>`;
}

// --- theme and charts -----------------------------------------------------------------------------
const PAL = {
  light: { ink: "#0c1f2b", ink2: "#3a5060", muted: "#6d828f", grid: "#dbe6ec", axis: "#a9bcc7", surface: "#ffffff",
    up: "#1478a6", down: "#d0561f", ma50: "#6757c9", ma200: "#0e8a6e", good: "#0b6e4f", bad: "#ad3418",
    series: ["#1478a6", "#d0561f", "#0e8a6e", "#b8860b", "#a3126f", "#6757c9", "#4d6675", "#7a3b1d"] },
  dark: { ink: "#e7f0f5", ink2: "#b6c8d2", muted: "#8fa6b3", grid: "#1d3643", axis: "#3a5866", surface: "#10222d",
    up: "#3f9cc9", down: "#db6a3f", ma50: "#8b7de8", ma200: "#1f9e80", good: "#55cb9e", bad: "#f58f6e",
    series: ["#3f9cc9", "#db6a3f", "#1f9e80", "#b98a1e", "#d2569f", "#8b7de8", "#8fa6b3", "#c98a6b"] },
};
const STANCE = { "Risk-On": "#0e8a6e", Neutral: "#b8860b", "Risk-Off": "#d0561f" };
function isDark() {
  const t = document.documentElement.getAttribute("data-theme");
  return t ? t === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
}
const pal = () => (isDark() ? PAL.dark : PAL.light);
const FONT = 'Archivo, "QP Hangul", "QP Hangul Rest", "Malgun Gothic", system-ui, sans-serif';

function layout(height, extra = {}) {
  const c = pal();
  const axis = { showgrid: false, linecolor: c.axis, tickfont: { color: c.muted }, zeroline: false, automargin: true };
  return Object.assign({
    height, margin: { l: 8, r: 52, t: 36, b: 28 }, hovermode: "x unified", paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)", font: { family: FONT, color: c.ink2, size: 12 },
    hoverlabel: { font: { family: FONT } }, showlegend: true,
    legend: { orientation: "h", yanchor: "bottom", y: 1.01, xanchor: "left", x: 0, font: { color: c.ink2 } },
    xaxis: Object.assign({}, axis), yaxis: Object.assign({}, axis, { showgrid: true, gridcolor: c.grid }),
  }, extra);
}
function yaxis(extra = {}) {
  const c = pal();
  return Object.assign({ showgrid: true, gridcolor: c.grid, linecolor: c.axis, tickfont: { color: c.muted }, zeroline: false, automargin: true }, extra);
}
const dateAxis = (extra = {}) => Object.assign({ type: "date", showgrid: false, linecolor: pal().axis, tickfont: { color: pal().muted } }, extra);
function plot(el, traces, lay) {
  if (!el) return;
  if (!window.Plotly) {  // the library loads with the first chart, not with every page
    if (!el.classList.contains("js-plotly-plot")) el.innerHTML = '<div class="loading">Loading the chart…</div>';
    needPlotly().then(() => { if (el.isConnected) plot(el, traces, lay); })
      .catch((e) => { el.innerHTML = errorBox(e.message, () => plot(el, traces, lay)); });
    return;
  }
  if (!el.classList.contains("js-plotly-plot")) el.innerHTML = "";  // drop any "Loading…" placeholder
  [traces, lay] = I18N.plotly(traces, lay);  // trace names and axis titles in the visitor's language
  Plotly.react(el, traces, lay, { displaylogo: false, responsive: true, modeBarButtonsToRemove: ["lasso2d", "select2d"] });
  el.querySelectorAll(".modebar-btn:not([role])").forEach((a) => {  // toolbar <a>s have no href: name them as buttons
    a.setAttribute("role", "button");
    a.setAttribute("aria-label", a.getAttribute("data-title") || "Chart tool");
  });
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", chartSummary(el, traces));
  if (el.parentElement) addDownloads(el.parentElement);  // the CSV button (chart redraws don't reach the panel observer)
}
/** What a chart shows, in words, for screen readers: each series' span, last value and range. */
function chartSummary(el, traces) {
  const head = before(el, "#view h2, #view h3, #view .chart-title, #drawer .chart-title");
  const fmt = (v) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString("en-US") : Number(v.toPrecision(4)).toString());
  const parts = (traces || []).slice(0, 8).map((t) => {
    const ys = (Array.isArray(t.y) && t.y.some((v) => typeof v === "number") ? t.y : t.close || t.x || []).filter(ok);
    if (!ys.length) return null;
    const xs = Array.isArray(t.x) ? t.x : [], dated = typeof xs[0] === "string" && /^\d{4}-\d{2}-\d{2}/.test(xs[0]);
    const span = dated ? tr(`${ys.length} points from ${xs[0].slice(0, 10)} to ${String(xs[xs.length - 1]).slice(0, 10)}`) : tr(`${ys.length} points`);
    return `${tr(t.name || "series")}: ${span}; ${tr(`last ${fmt(ys[ys.length - 1])}, range ${fmt(Math.min(...ys))} to ${fmt(Math.max(...ys))}`)}`;
  }).filter(Boolean);
  return `${head ? cellText(head) + ". " : ""}${tr("Chart")}: ${parts.join(". ")}. ${tr("The CSV button above has every value.")}`;
}
function missingWeekdays(dates) {
  // Plotly rangebreaks for holidays: weekdays between the first and last bar with no bar.
  if (!dates.length) return [];
  const have = new Set(dates), out = [];
  const d = new Date(dates[0] + "T00:00:00Z"), end = new Date(dates[dates.length - 1] + "T00:00:00Z");
  while (d <= end) {
    const day = d.getUTCDay(), iso = d.toISOString().slice(0, 10);
    if (day !== 0 && day !== 6 && !have.has(iso)) out.push(iso);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
function startFor(lastIso, span) {
  const months = { "3M": 3, "6M": 6, "1Y": 12, "2Y": 24, "3Y": 36, "5Y": 60, "10Y": 120 }[span];
  if (!months) return null;
  const d = new Date(lastIso + "T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

// --- universe lookups -----------------------------------------------------------------------------
let screener = null, screenerBySym = null;
async function screenerRows() {
  if (!screener) {
    const g = await load("global.json");
    const idx = Object.fromEntries(g.cols.map((c, i) => [c, i]));
    screener = g.rows.map((r) => { const o = {}; for (const c in idx) o[c] = r[idx[c]]; return o; });
    screenerBySym = new Map(screener.map((r) => [r.s, r]));
  }
  return screener;
}
/** The sparkline and the signal's reason for every screener row (global-extra.json), loaded after the table
 * first draws; pages that show them redraw on the "screenerextra" event. */
let extraLoad = null;
function screenerExtra() {
  if (!extraLoad) {
    extraLoad = screenerRows().then(() => load("global-extra.json")).then((x) => {
      const at = new Map(x.s.map((s, i) => [s, i]));
      for (const r of screener) { const i = at.get(r.s); if (i !== undefined) { r.why = x.why[i]; r.sp = x.sp[i]; } }
      window.dispatchEvent(new Event("screenerextra"));
    }).catch((e) => { extraLoad = null; console.warn(e); });
  }
  return extraLoad;
}
/** Screener row, or an index row shaped like one, or null. */
async function rowFor(sym) {
  if (!screener) {  // a page that shows a few names reads their buckets, not the 2.6 MB screener
    const bucket = await symbolBucket(sym), rec = bucket[sym];
    if (rec && rec.r) return rec.r.a === "i" ? Object.assign({ sig: "N/A", why: "", sec: "Index" }, rec.r) : rec.r;
    if (Object.values(bucket).some((x) => x.r)) return null;  // buckets carry rows, and this symbol has none
  }
  await screenerRows();
  if (screenerBySym.has(sym)) return screenerBySym.get(sym);
  const idx = await load("indices.json").catch(() => []);
  const i = idx.find((x) => x.s === sym);
  return i ? Object.assign({ sig: "N/A", why: "", sec: "Index" }, i) : null;
}
// FNV-1a over UTF-8, identical to quant/web/export.py, picks the symbol's data bucket.
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(text)) { h ^= b; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
const symbolBucket = (sym) => load(`sym/${(fnv1a(sym) % 256).toString(16).padStart(2, "0")}.json`).catch(() => ({}));
/** {info: fundamentals} from the symbol's bucket. The site publishes no price history: see priceHistory. */
async function symbolData(sym) {
  const rec = (await symbolBucket(sym))[sym];
  return rec ? { info: rec.i || {} } : null;
}
/** Where to look at a full chart when the price service won't answer: TradingView's own page for the listing. */
function tradingViewUrl(sym) {
  const [code, ex] = String(sym).split("."), v = { KS: "KRX", KQ: "KRX", T: "TSE", HK: "HKEX", L: "LSE", TW: "TWSE", NS: "NSE", AX: "ASX", TO: "TSX", DE: "XETR", PA: "EURONEXT", AS: "EURONEXT", SS: "SSE", SZ: "SZSE" }[ex];
  if (/^\^/.test(sym) || (ex && !v)) return null;
  const s = /-USD$/.test(sym) ? `${sym.replace(/-USD$/, "")}USD` : v ? `${v}:${ex === "HK" ? String(+code) : code}` : code.replace("-", ".");
  return `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(s)}`;
}
/** TradingView's embedded chart: a framed page from their own domain, so none of their code runs in this site. It loads
 * only on a click. US listings and coins only: their embed doesn't carry Korea and most other exchanges. */
function tvButton(sym) {
  return /^[A-Z][A-Z0-9-]{0,9}$/.test(sym) ? `<button class="btn q-small" type="button" data-tv="${esc(sym)}">Show TradingView's chart here</button> ` : "";
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-tv]");
  if (!b) return;
  const sym = b.dataset.tv, cfg = { symbol: /-USD$/.test(sym) ? sym.replace("-", "") : sym.replace("-", "."), interval: "D", theme: isDark() ? "dark" : "light", autosize: true };
  const frame = document.createElement("iframe");
  frame.className = "tv-frame"; frame.title = tr(`${sym} chart by TradingView`); frame.referrerPolicy = "no-referrer";
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox");
  frame.src = `https://www.tradingview-widget.com/embed-widget/advanced-chart/?locale=${document.documentElement.lang === "ko" ? "kr" : "en"}#${encodeURIComponent(JSON.stringify(cfg))}`;
  (b.closest("[data-nightly]") || b.parentElement).replaceWith(frame);
});
/** Stands in for a chart whose prices couldn't load: last night's six-month line from the site's own data (the shape
 * only: the site doesn't publish price history), with what went wrong, a retry and a link out. */
function nightlyChart(sym, row, message) {
  const tv = tradingViewUrl(sym), pts = row && row.sp, c = pal();
  const actions = `${tvButton(sym)}${tv ? `<a class="btn q-small" href="${esc(tv)}" target="_blank" rel="noopener noreferrer"><span>Open on TradingView</span>&nbsp;${icon("out")}</a>` : ""}`;
  if (!pts || pts.length < 2) return `${errorBox(message)}<p>${actions}</p>`;
  const W = 900, H = 300, lo = Math.min(...pts), hi = Math.max(...pts), xy = pts.map((p, i) => [(i / (pts.length - 1)) * W, 14 + (1 - (p - lo) / (hi - lo || 1)) * (H - 28)]);
  const line = xy.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ");
  return `<div class="panel" data-nightly>
    <div style="display:flex;flex-wrap:wrap;gap:6px 14px;align-items:baseline;justify-content:space-between"><b>Last six months, from last night's data</b>
      <span class="soft">${ok(row.px) ? `<span>last close</span> <b class="num">${num(row.px, row.px >= 1000 ? 0 : 2)} ${esc(row.cur || "")}</b> · ` : ""}<span>3 months</span> ${signed(row.r3m, 1)}</span></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:300px;margin:10px 0" role="img" aria-label="${esc(sym)}: ${esc(tr("the shape of the last six months, without a price scale"))}">
      <polygon points="0,${H} ${line} ${W},${H}" fill="${c.up}" opacity="0.10"/><polyline points="${line}" fill="none" stroke="${c.up}" stroke-width="2.2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>
    <p class="caption">This shows the shape only, without a price scale or indicators, because the live price service didn't answer.</p>
    ${errorBox(message)}<p style="margin:0">${actions}</p></div>`;
}
async function isDeep(sym) { return (await load("meta.json")).deep.some((t) => t.ticker === sym); }
/** About two years of daily bars {dates, open, high, low, close, volume, values (= close), source}, loaded in
 * the visitor's browser from CNBC or Binance (live.js), since the site doesn't republish price history.
 * {weekly: true} gives ten years of weekly bars. Throws with a readable message when no source has the symbol. */
async function priceHistory(sym, opts) {
  await need("live");
  const h = await window.LIVE.dailyHistory(sym, opts);
  return Object.assign({ values: h.close }, h);
}
const ohlcv = (h) => ({ time: h.dates, open: h.open, high: h.high, low: h.low, close: h.close, volume: h.volume });
const usTicker = (sym) => /^[A-Z][A-Z0-9-]{0,6}$/.test(sym) && !sym.endsWith("-USD");

/** The next earnings report ("2027-01-29", "e" on the end while it is an estimate): {day, est, days} or null once it has passed. */
function earningsOf(er) {
  if (!er) return null;
  const day = er.slice(0, 10), days = Math.round((Date.parse(day) - Date.parse(new Date().toISOString().slice(0, 10))) / 864e5);
  return days < 0 ? null : { day, est: er.length > 10, days };
}
function earningsNote(er) {
  const e = earningsOf(er);
  if (!e) return "";
  return `<p class="soft" style="margin:8px 0 0">${e.days <= 31 ? `<span class="badge warn">${esc(tr("Earnings"))}</span> ` : ""}<span>${`Next earnings report: ${e.day}${e.est ? " (estimated)" : ""}.`}</span>
    ${e.days <= 31 ? "<span>Prices often move more than usual that day, and the forecast does not know the date.</span>" : ""}</p>`;
}
/** The group a listing belongs to in the range check (research/small_study.py, `groups`). */
function rangeGroup(r) {
  if (r.a === "e") return "Funds";
  if (r.a !== "s") return null;
  if (r.m && r.m !== "US") return r.m === "Korea" || r.m === "Japan" ? r.m : "Other markets";
  if (String(r.s).includes("-P")) return "US preferred shares";
  if (r.px < 5) return "US penny";
  return !(r.cap > 0) ? "US, size not recorded" : r.cap > 10 ? "US large" : r.cap >= 2 ? "US middle" : "US small";
}
const RANGE_NAMES = { Funds: "funds", Korea: "Korean stocks", Japan: "Japanese stocks", "Other markets": "stocks in other markets", "US large": "large US companies", "US middle": "mid-sized US companies",
  "US small": "small US companies", "US penny": "US stocks under $5", "US preferred shares": "US preferred shares", "US, size not recorded": "other US listings" };
/** Under the price range: how often it held for listings like this one, with a warning where it held too much or too little. */
async function rangeCheck(el, r) {
  const g = r && rangeGroup(r), C = g && await load("range-check.json").catch(() => null), x = C && C.groups[g];
  if (!x || !el.isConnected) return;
  const held = pct(x.held, 0, false), who = tr(RANGE_NAMES[g]), long = (C.longer || {})[g];
  if (long) {  // checked over several years too, so the autumn figure is the footnote
    el.innerHTML = `<span>${`90% ranges held ${pct(long.held, 0, false)} of prices in a check of ${long.n.toLocaleString("en-US")} listings from ${long.from} to ${long.to}`}</span> (${esc(who)}).
      <span>${`In autumn 2026, an unusually still time for them, it was ${held}.`}</span>`;
    return;
  }
  el.innerHTML = `<span>${`90% ranges held ${held} of prices in an autumn 2026 check of ${x.n.toLocaleString("en-US")} listings`}</span> (${esc(who)}).
    ${x.held > 0.95 ? `<span class="badge warn">${esc(tr("Too wide"))}</span> <span>The real range is probably narrower here.</span>` : x.held < 0.85 ? `<span class="badge warn">${esc(tr("Too narrow"))}</span> <span>Prices leave this range more often than it says.</span>` : ""}`;
}
/** Which listed stocks the site's author owns, once they have stated it (quant/web/owner.json). With a symbol: a note only if they own it. */
async function ownerNote(el, sym) {
  const d = await load("owner.json").catch(() => null);
  if (!el || !el.isConnected || !d || !d.stated || (sym && !d.symbols.includes(sym))) return;
  const text = sym ? `The author of this site owns ${esc(sym)} (stated ${d.stated}).` : d.symbols.length ? `Of the stocks on this site, its author owns ${d.symbols.map(esc).join(", ")} (stated ${d.stated}).` : `The author of this site owns none of the stocks on it (stated ${d.stated}).`;
  el.innerHTML = `<p class="risk-note" role="note"><b>Disclosure</b> <span>${text}</span></p>`;
}
/** Forecast risk for one stock: the band, the month's range, and a position-size calculator that uses it. */
function riskPanel(sym, px, v, cur, er) {
  if (!ok(v)) return "";
  const [lo, hi] = ok(px) ? riskRange(px, v) : [], d = (x) => num(x, x >= 1000 ? 0 : 2), down = 1 - Math.exp(-1.645 * v * Math.sqrt(21 / 252));
  return `<div class="panel" id="risk-panel" data-vol="${v}">
    <div class="grid g2">
      <div><h2 style="margin-top:0" data-nofresh>Forecast risk ${mq("forecast-risk")}</h2>
        <p style="font-size:1.05rem;margin:0 0 8px">${riskChip(v)}</p>
        <p class="soft" style="margin:0">${ok(px) ? `<span>In about 9 months out of 10, a price at ${d(px)} should be between</span> <b class="num">${d(lo)}</b> <span>and</span> <b class="num">${d(hi)}</b> <span>${esc(cur || "")} a month from now.</span>` : ""}
          <span>The model says how far the price may move, not which way.</span></p><p class="caption" id="rk-check" style="margin:8px 0 0"></p>${earningsNote(er)}</div>
      <div><h2 style="margin-top:0" data-nofresh>Size a position by its risk</h2>
        <div class="controls" style="margin:0 0 8px"><div class="control"><label for="rk-acc">Portfolio value</label><input id="rk-acc" type="number" min="0" step="100" value="10000" style="width:130px"></div>
          <div class="control"><label for="rk-loss">Largest loss to accept (%)</label><input id="rk-loss" type="number" min="0.1" max="100" step="0.5" value="1"></div></div>
        <p class="soft" style="margin:0" id="rk-out" aria-live="polite" data-down="${down}"></p></div>
    </div></div>`;
}
function bindRiskPanel(view, row) {
  const out = $("#rk-out", view);
  if (!out) return;
  rangeCheck($("#rk-check", view), row);
  const own = document.createElement("div"); $("#risk-panel", view).after(own); ownerNote(own, row && row.s);
  const calc = () => {
    const acc = Number($("#rk-acc", view).value), loss = Number($("#rk-loss", view).value) / 100, down = Number(out.dataset.down);
    if (!(acc > 0) || !(loss > 0)) { out.textContent = tr("Enter a portfolio value and a loss above zero."); return; }
    const size = Math.min(acc, (acc * loss) / down);
    out.innerHTML = `<span>${tr("A bad month (1 in 20) would take this price down about")}</span> <b>${pct(down, 0, false)}</b>. <span>${tr("To keep that loss near")}</span> <b class="num">${num(acc * loss, 0)}</b>, <span>${tr("the position would be about")}</span> <b class="num">${num(size, 0)}</b> <span>(${pct(size / acc, 0, false)} ${tr("of the portfolio")})</span>.`;
  };
  $("#rk-acc", view).addEventListener("input", calc); $("#rk-loss", view).addEventListener("input", calc);
  calc();
}

// --- watchlist (per visitor, in this browser) -------------------------------------------------------
let watchCache = null;
async function watchlist() {
  if (watchCache) return watchCache;
  let list = store.get("watchlist");
  if (!Array.isArray(list)) {
    const meta = await load("meta.json");
    list = [...meta.deep.map((t) => t.ticker), "^GSPC"];
    for (const s of store.get("saved", [])) if (!list.includes(s)) list.push(s);  // stars from the first version
    store.set("watchlist", list);
  }
  watchCache = list;
  return list;
}
function setWatchlist(list) { watchCache = [...new Set(list)]; store.set("watchlist", watchCache); }
const inWatch = (sym) => (watchCache || []).includes(sym);
async function toggleWatch(sym) {
  const list = await watchlist();
  setWatchlist(list.includes(sym) ? list.filter((s) => s !== sym) : [...list, sym]);
  window.dispatchEvent(new CustomEvent("watchchange", { detail: { sym, on: inWatch(sym) } }));
  return inWatch(sym);
}
const watchLabel = (on) => `${icon("star", on)} <span>${tr(on ? "In watchlist" : "Add to watchlist")}</span>`;
/** Star toggle for any ticker, anywhere: one click handler (below) serves every star on the page. */
const starBtn = (sym) => `<button type="button" class="star${inWatch(sym) ? " on" : ""}" data-star="${esc(sym)}" aria-pressed="${inWatch(sym)}"
  title="Add ${esc(sym)} to or remove it from your watchlist (saved in this browser)" aria-label="Watchlist: ${esc(sym)}">${icon("star", inWatch(sym))}</button>`;
document.addEventListener("click", async (e) => {  // capture phase, so a star inside a clickable row doesn't open the row
  const b = e.target.closest && e.target.closest("[data-star]");
  if (!b) return;
  e.stopPropagation(); e.preventDefault();
  await toggleWatch(b.dataset.star);
}, true);
window.addEventListener("watchchange", (e) => {
  const { sym, on } = e.detail;
  document.querySelectorAll("[data-star]").forEach((x) => {
    if (x.dataset.star !== sym) return;
    x.classList.toggle("on", on); x.innerHTML = icon("star", on); x.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll("[data-watch-panel]").forEach((p) => watchPanel(p));
});
/** The watchlist as a card: each name with its 1-day move, links to `route`, star to remove, export and import. */
async function watchPanel(el) {
  if (!el || !el.isConnected) return;
  const route = el.dataset.watchPanel || "stock", list = await watchlist();
  const rows = await Promise.all(list.map(async (s) => (await rowFor(s).catch(() => null)) || { s }));
  el.innerHTML = `<div class="card wl-panel">
      <div class="wl-head"><h2 class="h3">Your watchlist</h2><span class="caption">${list.length} name${list.length === 1 ? "" : "s"}, saved in this browser</span>
        <span class="wl-actions"><button type="button" class="btn q-small" data-wl="export">Export JSON</button>
        <label class="btn q-small">Import JSON<input type="file" accept="application/json,.json" data-wl="import" hidden></label></span></div>
      <div class="wl-chips">${rows.length ? rows.map((r) => `<span class="wl-chip">${starBtn(r.s)}<a href="#/${route}/${encodeURIComponent(r.s)}"><b>${esc(r.s)}</b></a>
        <span class="${tone(r.r1d)}">${ok(r.r1d) ? pct(r.r1d, 1) : ""}</span></span>`).join("") : '<span class="muted">Star any ticker to add it here.</span>'}</div>
      <p class="caption wl-msg" aria-live="polite"></p></div>`;
  const msg = (t) => { $(".wl-msg", el).textContent = t; };
  $("[data-wl=export]", el).addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([Util.exportWatchlist(list)], { type: "application/json" }));
    a.download = `watchlist_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $("[data-wl=import]", el).addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      if (file.size > Util.WATCH_BYTES) throw new Error("the file is larger than 100 KB");
      const { list: incoming, skipped } = Util.parseWatchlist(await file.text());
      const before = (await watchlist()).length;
      setWatchlist([...(await watchlist()), ...incoming]);
      const added = watchCache.length - before;
      document.querySelectorAll("[data-watch-panel]").forEach((p) => watchPanel(p));
      setTimeout(() => document.querySelectorAll(".wl-msg").forEach((m) => { m.textContent = `Imported: ${added} added, ${incoming.length - added} already there${skipped ? `, ${skipped} skipped` : ""}.`; }), 50);
    } catch (err) { msg(`Couldn't import the file: ${err.message}.`); e.target.value = ""; }
  });
}

// --- basket picker (Quantum labs, Compare, correlations) ------------------------------------------
const basketHtml = (p, placeholder = "Add a stock") => `<div class="q-basket"><div class="q-chips" id="${p}-chips"></div><div class="q-add" id="${p}-add">${searchBox(placeholder)}</div></div>
  <p class="caption" id="${p}-msg"></p>`;
/** Wire a basket editor. B = {syms, w?}; onChange() runs after every edit. Each added symbol must have
 * at least `minBars` daily bars in the browser's price history. */
function bindBasket(sec, p, B, { min, max, weights = false, minBars = 130, onChange }) {
  const msg = (t) => { $(`#${p}-msg`, sec).textContent = t; };
  const draw = () => {
    $(`#${p}-chips`, sec).innerHTML = B.syms.map((s, i) => `<span class="chip q-chip"><b>${esc(s)}</b>${weights
      ? `<input type="number" class="q-w" data-i="${i}" value="${+(100 * B.w[i]).toFixed(1)}" min="0" max="100" step="1" aria-label="Weight of ${esc(s)}, percent">%` : ""}
      <button type="button" data-rm="${i}" aria-label="Remove ${esc(s)}"${B.syms.length <= min ? " disabled" : ""}>${icon("close")}</button></span>`).join("")
      + (weights ? `<button type="button" class="btn q-small" id="${p}-eq">Equal weights</button>` : "");
    sec.querySelectorAll(`#${p}-chips [data-rm]`).forEach((b) => b.addEventListener("click", () => {
      const i = Number(b.dataset.rm);
      B.syms.splice(i, 1); if (B.w) B.w.splice(i, 1);
      if (weights) B.w = B.w.map(() => 1 / B.syms.length);
      msg(""); draw(); onChange();
    }));
    sec.querySelectorAll(`#${p}-chips .q-w`).forEach((inp) => inp.addEventListener("change", () => {
      B.w[Number(inp.dataset.i)] = Math.min(100, Math.max(0, Number(inp.value) || 0)) / 100;
      msg(Math.abs(B.w.reduce((t, x) => t + x, 0) - 1) > 1e-6 ? "Weights are scaled to add up to 100%." : ""); onChange();
    }));
    const eq = $(`#${p}-eq`, sec);
    if (eq) eq.addEventListener("click", () => { B.w = B.syms.map(() => 1 / B.syms.length); msg(""); draw(); onChange(); });
  };
  bindSearch($(`#${p}-add`, sec), async (sym) => {
    if (B.syms.includes(sym)) { msg(`${sym} is already in the basket.`); return; }
    if (B.syms.length >= max) { msg(`At most ${max} at a time.`); return; }
    let h;
    try { h = await priceHistory(sym); } catch (e) { msg(e.message); return; }
    if (h.close.length < minBars) { msg(`${sym}: not enough price history.`); return; }
    B.syms.push(sym);
    if (weights) B.w = B.syms.map(() => 1 / B.syms.length);
    msg(""); draw(); onChange();
  });
  draw();
  return draw;
}
/** Aligned closes of a basket over the last `sessions` returns, loaded in the browser (priceHistory). */
async function basketPrices(syms, sessions) {
  const hist = await Promise.all(syms.map(async (s) => [s, await priceHistory(s).catch((e) => ({ error: e.message }))]));
  const missing = hist.filter(([, h]) => h.error);
  if (missing.length) throw new Error(missing.map(([, h]) => h.error).join(" · "));
  const al = Q.align(hist.map(([, h]) => h));
  const start = Math.max(0, al.dates.length - sessions - 1);
  return { dates: al.dates.slice(start), values: al.values.map((v) => v.slice(start)) };
}
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

// --- search with autocomplete ---------------------------------------------------------------------
function matchSymbols(syms, q) {
  const Q = q.toUpperCase(), ql = q.toLowerCase(), out = [];
  for (const s of syms) {
    const sym = s[0].toUpperCase(), name = (s[1] || "").toLowerCase(), ko = (s[4] || "").toLowerCase().replace(/\s/g, "");
    const kq = ko ? ql.replace(/\s/g, "") : "";
    const sc = sym === Q ? 0 : ko && ko === kq ? 0 : ko && ko.startsWith(kq) ? 1 : ko && ko.includes(kq) ? 3 : sym.startsWith(Q) ? 1 : sym.split(/[.\-]/)[0] === Q ? 1 : name.startsWith(ql) ? 2
      : name.includes(" " + ql) ? 3 : sym.includes(Q) ? 4 : name.includes(ql) ? 5 : -1;
    if (sc >= 0) out.push([sc, sym.length, s]);
  }
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}
function searchBox(placeholder = "Search any ticker or company") {
  return `<div class="search"><input type="search" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"
    aria-label="${esc(placeholder)}" role="combobox" aria-autocomplete="list" aria-expanded="false"><div class="results" role="listbox" hidden></div></div>`;
}
/** Wire a searchBox inside `root`; onPick(symbol) gets an exact universe symbol or the typed text. */
function bindSearch(root, onPick) {
  const input = $("input", root), box = $(".results", root);
  let items = [], active = -1;
  const close = () => { box.hidden = true; input.setAttribute("aria-expanded", "false"); };
  const draw = () => {
    box.innerHTML = items.length ? items.map((s, i) => `<div class="opt${i === active ? " on" : ""}" role="option" data-i="${i}">
        <b>${esc(s[0])}</b>${raw(s[4] ? `${s[4]} · ${s[1] || ""}` : s[1] || "")}<em>${esc(CLASS_NAME[s[2]] || s[2])} · ${esc(s[3])}</em></div>`).join("")
      : `<div class="none">Not in the universe. Press Enter to look it up anyway.</div>`;
    box.hidden = false; input.setAttribute("aria-expanded", "true");
  };
  const update = async () => {
    const q = input.value.trim();
    if (!q) { close(); return; }
    const syms = await load("symbols.json");
    if (input.value.trim() !== q) return;  // a newer keystroke won
    items = matchSymbols(syms, q).slice(0, 12); active = items.length ? 0 : -1; draw();
  };
  const pick = (sym) => { close(); input.value = ""; input.blur(); onPick(sym); };
  input.addEventListener("input", update);
  input.addEventListener("focus", () => { if (input.value.trim()) update(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && items.length) { active = (active + 1) % items.length; draw(); e.preventDefault(); }
    else if (e.key === "ArrowUp" && items.length) { active = (active - 1 + items.length) % items.length; draw(); e.preventDefault(); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      if (items[active]) pick(items[active][0]);
      else if (Util.isTicker(q)) pick(q.toUpperCase());
      else { box.innerHTML = '<div class="none">Not a valid ticker: use letters, digits and . ^ = - only.</div>'; box.hidden = false; }
    }
    else if (e.key === "Escape") close();
  });
  box.addEventListener("mousedown", (e) => { const o = e.target.closest(".opt"); if (o) { e.preventDefault(); pick(items[Number(o.dataset.i)][0]); } });
  input.addEventListener("blur", () => setTimeout(close, 120));
}

// --- Finnhub (optional, the visitor's own free key) -----------------------------------------------
// The key is a credential, so by default it lives in sessionStorage and is gone when the tab closes;
// "Remember on this device" moves it to localStorage. It is only ever sent to finnhub.io.
const session = {
  get(k) { try { return sessionStorage.getItem(NS + k); } catch (e) { return null; } },
  set(k, v) { try { sessionStorage.setItem(NS + k, v); } catch (e) { /* storage blocked: keep nothing */ } },
  del(k) { try { sessionStorage.removeItem(NS + k); } catch (e) { /* ignore */ } },
};
const FH = {
  key: () => session.get("finnhubKey") || store.get("finnhubKey", ""),
  remembered: () => !!store.get("finnhubKey", ""),
  save(key, remember) {
    if (remember) { store.set("finnhubKey", key); session.del("finnhubKey"); } else { session.set("finnhubKey", key); store.del("finnhubKey"); }
  },
  forget() { store.del("finnhubKey"); session.del("finnhubKey"); },
  async get(path, params = {}) {
    const key = FH.key();
    if (!key) throw new Error("No Finnhub key: add one in the settings");
    const r = await fetch(`https://finnhub.io/api/v1/${path}?${new URLSearchParams(Object.assign({}, params, { token: key }))}`, { signal: timeoutSignal(15000) });
    if (r.status === 401 || r.status === 403) throw new Error("Finnhub refused the request (invalid key, or this data needs a paid plan)");
    if (r.status === 429) throw new Error("Finnhub rate limit reached (60 calls a minute on the free plan); try again shortly");
    if (!r.ok) throw new Error(`Finnhub HTTP ${r.status}`);
    return r.json();
  },
};

// ====================================================================================================
// Global Overview
// ====================================================================================================
const G = { classes: new Set(["s"]), signals: new Set(), market: "", sector: "", q: "", min: 0, cap: "",
  unusual: false, sort: "cap", dir: -1, page: 0, tab: "screener" };
const PAGE = 50;
const G_TABS = ["screener", "sectors", "movers", "watch"];
const gDefaults = () => ({ classes: new Set(["s"]), signals: new Set(), market: "", sector: "", q: "", min: 0, cap: "", unusual: false,
  sort: "cap", dir: -1, page: 0, tab: "screener", brief: "" });
function globalFromUrl(p) {
  if (!Object.keys(p).length) return;  // a plain #/global keeps this session's filters
  Object.assign(G, gDefaults());
  if (p.cls !== undefined) G.classes = new Set(Util.listParam(p.cls).filter((c) => ["s", "e", "c"].includes(c)));
  if (p.sig) G.signals = new Set(Util.listParam(p.sig).filter((s) => ["BUY", "HOLD", "AVOID"].includes(s)));
  Object.assign(G, { market: p.mkt || "", sector: p.sec || "", q: p.q || "", min: Util.numParam(p.min, 0, 0, 100), cap: Util.oneOf(p.cap, ["10", "100"], ""),
    unusual: p.unu === "1", sort: Util.oneOf(p.sort, SCREEN_COLS.map((c) => c.sort).filter(Boolean), "cap"), dir: p.dir === "1" ? 1 : -1,
    page: Math.floor(Util.numParam(p.page, 1, 1, 1e4)) - 1, tab: Util.oneOf(p.tab, G_TABS, "screener"), brief: /^\d{4}-\d{2}-\d{2}$/.test(p.brief || "") ? p.brief : "" });
  GS.sector = p.hm || null;
}
function globalToUrl() {
  const cls = ["s", "e", "c"].filter((c) => G.classes.has(c));
  setPageParams("global", { tab: G.tab === "screener" ? "" : G.tab, cls: cls.join(",") === "s" ? "" : cls.join(",") || "none", sig: [...G.signals].join(","),
    mkt: G.market, sec: G.sector, q: G.q, min: G.min || "", cap: G.cap, unu: G.unusual ? 1 : "", sort: G.sort === "cap" ? "" : G.sort, dir: G.dir === 1 ? 1 : "",
    page: G.page ? G.page + 1 : "", hm: G.tab === "sectors" ? GS.sector : "", brief: G.brief });
}

async function viewGlobal(view) {
  const meta = await load("meta.json");
  const g = meta.global || await load("global.json");  // an export from before meta.global: the full file has the header too
  globalFromUrl(pageParams());
  G.asOf = { scored: g.scored_at, prices: meta.prices_as_of };
  await watchlist();
  const counts = g.counts || { s: 0, e: 0, c: 0 };

  view.innerHTML = `
    <h1>Screener</h1>
    <p class="caption">${counts.s.toLocaleString()} stocks ≥ $1B in 21 markets · ${counts.e.toLocaleString()} liquid US-listed ETFs ·
      ${counts.c.toLocaleString()} coins · scored ${esc(g.scored_at.slice(0, 16).replace("T", " "))} UTC. Click a row for its chart and the reasons behind its signal.
      ${SIGNAL_NOTE}</p>
    <p class="delay-note" role="note">Data delay: prices are the last daily closes from the nightly export, so they can be a day or more old, and sources can revise them. Not for trading.</p>
    <div id="g-rest" class="reserve-screener"><div class="loading">Loading the screener: every stock, ETF and coin…</div></div>`;
  const rows = await screenerRows();
  const rest = $("#g-rest", view);
  if (!rest) return;  // the visitor moved on while the screener loaded
  const markets = [...new Set(rows.map((r) => r.m))].sort();
  const sectors = [...new Set(rows.filter((r) => r.sec).map((r) => r.sec))].sort();
  rest.classList.remove("reserve-screener");
  rest.innerHTML = `
    <div class="controls">
      <div class="control"><span class="label">Asset class</span>${chips("cls", [["s", "Stocks"], ["e", "ETFs"], ["c", "Crypto"]], G.classes)}</div>
      <div class="control"><span class="label">Signal</span>${chips("sig", [["BUY", "Positive"], ["HOLD", "Neutral"], ["AVOID", "Negative"]], G.signals)}</div>
      <div class="control"><label for="g-market">Market</label><select id="g-market"><option value="">All markets</option>${markets.map((m) => `<option${m === G.market ? " selected" : ""}>${esc(m)}</option>`).join("")}</select></div>
      <div class="control"><label for="g-sector">Sector</label><select id="g-sector"><option value="">All sectors</option>${sectors.map((s) => `<option${s === G.sector ? " selected" : ""}>${esc(s)}</option>`).join("")}</select></div>
      <div class="control"><label for="g-q">Filter</label><input id="g-q" type="search" placeholder="Name or symbol" value="${esc(G.q)}"></div>
      <div class="control"><label for="g-min">Min score</label><input id="g-min" type="number" min="0" max="100" step="5" value="${G.min}"></div>
      <div class="control"><label for="g-cap">Size</label><select id="g-cap"><option value="">Any</option><option value="10"${G.cap === "10" ? " selected" : ""}>≥ $10B</option><option value="100"${G.cap === "100" ? " selected" : ""}>≥ $100B</option></select></div>
      <label class="toggle"><input id="g-unusual" type="checkbox"${G.unusual ? " checked" : ""}> Unusual moves only</label>
    </div>
    <div class="grid g4" id="g-kpis"></div>
    <div class="subtabs" id="g-tabs">
      <button type="button" data-tab="screener">Screener</button><button type="button" data-tab="sectors">Sector heatmap</button><button type="button" data-tab="movers">Unusual movers today</button><button type="button" data-tab="watch">Watchlist</button>
    </div>
    <div class="panel-meta" id="g-meta"></div>
    <div id="g-body"></div>`;

  const refresh = () => { G.page = 0; drawGlobal(); };
  bindChips(view, "cls", G.classes, true, refresh);
  bindChips(view, "sig", G.signals, true, refresh);
  $("#g-market", view).addEventListener("change", (e) => { G.market = e.target.value; refresh(); });
  $("#g-sector", view).addEventListener("change", (e) => { G.sector = e.target.value; refresh(); });
  $("#g-q", view).addEventListener("input", (e) => { G.q = e.target.value; refresh(); });
  $("#g-min", view).addEventListener("input", (e) => { G.min = Util.numParam(e.target.value, 0, 0, 100); refresh(); });
  $("#g-cap", view).addEventListener("change", (e) => { G.cap = e.target.value; refresh(); });
  $("#g-unusual", view).addEventListener("change", (e) => { G.unusual = e.target.checked; refresh(); });
  view.querySelectorAll("#g-tabs button").forEach((b) => b.addEventListener("click", () => { G.tab = b.dataset.tab; refresh(); }));
  const onWatch = () => { if (G.tab === "watch" && $("#g-body")) drawGlobal(); };
  const onExtra = () => { if ($("#g-body") && G.tab !== "sectors") drawGlobal(); };
  window.addEventListener("watchchange", onWatch);
  window.addEventListener("screenerextra", onExtra);
  window.onRouteCleanup(() => { window.removeEventListener("watchchange", onWatch); window.removeEventListener("screenerextra", onExtra); });
  drawGlobal();
  // The sparklines and reasons (3 MB) load when the table comes into view, or at the visitor's first scroll or touch
  const body = $("#g-body", view), events = ["scroll", "pointerdown", "keydown", "touchstart"];
  const io = "IntersectionObserver" in window ? new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) go(); }, { rootMargin: "200px" }) : null;
  const stop = () => { if (io) io.disconnect(); events.forEach((t) => window.removeEventListener(t, go)); };
  function go() { stop(); screenerExtra(); }
  if (io && body) io.observe(body);
  events.forEach((t) => window.addEventListener(t, go, { passive: true }));
  window.onRouteCleanup(stop);
}

/** Tonight's rule-based brief (quant/web/brief.py), with the last 30 a click away. */
function drawBrief(el, doc) {
  if (!el || !doc || !(doc.briefs || []).length) return;
  const pick = doc.briefs.find((b) => b.date === G.brief) || doc.briefs[0];
  const latest = pick === doc.briefs[0];
  el.innerHTML = `<div class="card brief">
    <div class="brief-head"><h2>Daily brief · ${esc(pick.date)}${fresh({ provider: "Nightly brief", label: "Daily brief", asOf: latest ? pick.date : doc.briefs[0].date })}</h2>
      <label class="brief-pick">Archive <select id="brief-date">${doc.briefs.map((b) => `<option value="${esc(b.date)}"${b === pick ? " selected" : ""}>${esc(b.date)}${b === doc.briefs[0] ? " (latest)" : ""}</option>`).join("")}</select></label></div>
    ${latest ? "" : `<p class="note">An archived brief, written on the night of ${esc(pick.date)}. <button type="button" class="linklike" id="brief-latest">Back to the latest</button></p>`}
    <ul class="brief-list" translate="no">${pick.items.map((it) => `<li data-kind="${esc(it.kind)}">${esc(I18N.lang === "ko" && it.ko ? it.ko : it.en)}</li>`).join("")}</ul>
    <p class="caption">Written by rules from the nightly data, not by AI: the largest moves among stocks worth $10B or more, the best and worst sector (cap-weighted),
      factor ETFs against SPY, the VIX and Treasury yields. Prices as of the close of ${esc(pick.date)}. ${SIGNAL_NOTE}</p></div>`;
  $("#brief-date", el).addEventListener("change", (e) => { G.brief = e.target.value === doc.briefs[0].date ? "" : e.target.value; drawBrief(el, doc); });
  const back = $("#brief-latest", el);
  if (back) back.addEventListener("click", (e) => { e.preventDefault(); G.brief = ""; drawBrief(el, doc); });
}

function filtered() {
  const q = G.q.trim().toLowerCase();
  const cap = G.cap ? Number(G.cap) : 0;
  return screener.filter((r) => G.classes.has(r.a)
    && (!G.signals.size || G.signals.has(r.sig))
    && (!G.market || r.m === G.market)
    && (!G.sector || r.sec === G.sector)
    && (!G.min || (ok(r.sc) && r.sc >= G.min))
    && (!cap || (ok(r.cap) && r.cap >= cap))
    && (!G.unusual || r.u)
    && (!q || r.s.toLowerCase().includes(q) || (r.n || "").toLowerCase().includes(q)));
}

const starCell = { h: "Star", f: (r) => starBtn(r.s) };
const SCREEN_COLS = [
  starCell,
  { h: "Symbol", sort: "s", f: (r) => `<b>${esc(r.s)}</b>${dqMark(r.dq)}` },
  { h: "Name", cls: "clip", f: (r) => raw(r.n) },
  { h: "Market", f: (r) => esc(r.m) },
  { h: "Sector", cls: "clip", f: (r) => esc(r.sec || { e: "ETF", c: "Crypto" }[r.a] || "–") },
  { h: "Signal", q: "signal", f: (r) => `<span class="sig-${esc(r.sig)}">${SIGNAL[r.sig] || "–"}</span>` },
  { h: "Score", sort: "sc", q: "composite", f: (r) => bar(r.sc) },
  { h: "Trend", wide: 1, sort: "t", q: "pillars", r: 1, f: (r) => num(r.t, 0) },
  { h: "Mom.", wide: 1, sort: "mo", q: "pillars", r: 1, f: (r) => num(r.mo, 0) },
  { h: "Value", wide: 1, sort: "v", q: "pillars", r: 1, f: (r) => num(r.v, 0) },
  { h: "Quality", wide: 1, sort: "q", q: "pillars", r: 1, f: (r) => num(r.q, 0) },
  { h: "Safety", wide: 1, sort: "r", q: "pillars", r: 1, f: (r) => num(r.r, 0) },
  { h: "Forecast risk", sort: "fv", q: "forecast-risk", f: (r) => riskChip(r.fv) },
  { h: "1D", sort: "r1d", q: "returns", r: 1, f: (r) => signed(r.r1d, 1) },
  { h: "1M", sort: "r1m", q: "returns", r: 1, f: (r) => signed(r.r1m, 1) },
  { h: "YTD", sort: "ytd", q: "returns", r: 1, f: (r) => signed(r.ytd, 1) },
  { h: "12-1", wide: 1, sort: "m121", q: "momentum", r: 1, f: (r) => pct(r.m121, 0) },
  { h: "Fwd P/E", wide: 1, sort: "fpe", r: 1, f: (r) => num(r.fpe, 1) },
  { h: "Mkt cap $B", sort: "cap", r: 1, f: (r) => num(r.cap, r.cap >= 100 ? 0 : 1) },
  { h: "6M", cls: "spark-cell", f: (r) => spark(r.sp) },
  { h: "Earnings", wide: 1, sort: "er", f: (r) => { const e = earningsOf(r.er); return e ? `${e.day}${e.est ? ` <span class="muted">${esc(tr("est."))}</span>` : ""}` : "–"; } },
  { h: "Why", wide: 1, cls: "wrap-text", f: (r) => `<div class="clamp" title="${esc(r.why)}">${esc(r.why)}</div>` },
];

// --- sector heatmap (Global, "Sector heatmap" tab) -----------------------------------------------
const GS = { sector: null, view: null };  // view: "map" or "list"; unset = list on narrow screens, map otherwise
const narrow = () => window.matchMedia("(max-width: 640px)").matches;
/** A ranked list in place of a heatmap: what phones show, and a table for screen readers everywhere. */
function moveList(items, scale) {
  const sorted = [...items].sort((a, b) => (ok(b.change) ? b.change : -Infinity) - (ok(a.change) ? a.change : -Infinity));
  return `<ol class="move-list">${sorted.map((t) => {
    const w = ok(t.change) ? Math.min(100, (100 * Math.abs(t.change)) / scale) : 0;
    return `<li><button type="button" class="move-row" data-i="${t.i}"><span class="ml-name"><b>${esc(t.label)}</b>${t.sub ? `<em>${esc(t.sub)}</em>` : ""}</span>
      <span class="ml-bar ${ok(t.change) && t.change < 0 ? "dn" : "up"}" aria-hidden="true"><i style="width:${w}%"></i></span>
      <span class="ml-val ${tone(t.change)}">${ok(t.change) ? pct(t.change, 2) : "n/a"}</span></button></li>`;
  }).join("")}</ol>`;
}
function moveColor(x, scale) {
  if (!ok(x)) return { bg: "var(--bg-soft)", fg: "var(--text-faint)" };
  const a = 0.15 + 0.75 * Math.min(1, Math.abs(x) / scale);
  return { bg: x >= 0 ? `rgba(20,120,166,${a.toFixed(3)})` : `rgba(208,86,31,${a.toFixed(3)})`, fg: a > 0.55 ? "#fff" : "var(--text)" };
}
/** Sectors as a treemap (size: market cap, colour: the day's move); a click drills into the stocks. */
function drawSectorMap(body, rows) {
  const stocks = rows.filter((r) => r.a === "s");
  if (GS.sector && !stocks.some((r) => r.sec === GS.sector)) GS.sector = null;
  const W = Math.max(300, body.clientWidth || 900), H = W < 600 ? 460 : 540;
  let tiles, scale, crumb;
  if (!GS.sector) {
    const groups = Q.groupMoves(stocks, "sec");
    const byCap = groups.length && groups.every((t) => ok(t.cap) && t.cap > 0);
    tiles = groups.map((t) => ({ label: tr(t.key), sub: tr(`${t.n.toLocaleString()} stocks`), size: byCap ? t.cap : 1, change: t.change, sector: t.key,
      tip: `${tr(t.key)}: ${tr(`${ok(t.change) ? pct(t.change, 2) : "n/a"} (cap-weighted) · ${t.n} stocks · ${ok(t.cap) ? money(t.cap * 1e9) : "cap n/a"}${t.missing ? ` · ${t.missing} without a 1-day change` : ""}`)}` }));
    scale = 0.03;
    crumb = `<b>All sectors</b> · ${stocks.length.toLocaleString()} stocks${byCap ? "" : " (equal-sized: market caps missing)"}. Click a sector for its stocks.`;
  } else {
    const members = stocks.filter((r) => r.sec === GS.sector).sort((a, b) => (b.cap || 0) - (a.cap || 0)), shown = members.slice(0, 150);
    const caps = shown.map((r) => r.cap).filter((c) => ok(c) && c > 0).sort((a, b) => a - b), median = caps.length ? caps[Math.floor(caps.length / 2)] : 1;
    tiles = shown.map((r) => ({ label: r.s, sub: r.n || "", size: ok(r.cap) && r.cap > 0 ? r.cap : median, change: r.r1d, row: r,
      tip: `${r.s} · ${r.n || ""}: ${ok(r.r1d) ? pct(r.r1d, 2) : "n/a"} · ${ok(r.cap) ? I18N.localToken(money(r.cap * 1e9)) : tr("cap n/a")} · ${tr(r.m)}` }));
    scale = 0.05;
    crumb = `<button type="button" class="btn q-small" id="sm-back">← All sectors</button> <b>${esc(GS.sector)}</b> · ${members.length.toLocaleString()} stocks${members.length > shown.length ? `, the largest ${shown.length} shown` : ""}. Click a stock for its details.`;
  }
  const mode = GS.view || (narrow() ? "list" : "map");
  const rects = mode === "map" ? Q.squarify(tiles.map((t) => t.size), 0, 0, W, H) : [];
  setTimeout(() => csvFor($(".sm-map", body), () => ({ cols: ["tile", "detail", "size", "change_1d"], rows: tiles.map((t) => [t.label, t.sub, t.size, t.change]) })));
  const cell = (r) => {
    const t = tiles[r.i], col = moveColor(t.change, scale), area = r.w * r.h;
    const big = area > 9000 && r.w > 70, mid = area > 2500 && r.w > 44;
    return `<button type="button" class="sm-tile" data-i="${r.i}" translate="no" title="${esc(t.tip)}" style="left:${(100 * r.x) / W}%;top:${(100 * r.y) / H}%;width:${(100 * r.w) / W}%;height:${(100 * r.h) / H}%;background:${col.bg};color:${col.fg}">
      ${mid ? `<b>${esc(t.label)}</b><span>${ok(t.change) ? pct(t.change, GS.sector ? 1 : 2) : "n/a"}</span>${big ? `<em>${esc(t.sub)}</em>` : ""}` : ""}</button>`;
  };
  body.innerHTML = `
    <div class="sm-asof">Latest nightly close: prices as of <b>${esc(G.asOf.prices)}</b>, scored ${esc(G.asOf.scored.slice(0, 16).replace("T", " "))} UTC.
      This is not live intraday data. ${mq("sector-map")}${fresh("scores", "yahoo-prices")}</div>
    <div class="sm-crumb">${crumb}</div>
    <div class="chips sm-view" role="group" aria-label="Show as">${[["map", "Map"], ["list", "List"]].map(([v, l]) =>
      `<button type="button" class="chip${v === mode ? " on" : ""}" data-smv="${v}" aria-pressed="${v === mode}">${l}</button>`).join("")}</div>
    ${mode === "list" ? moveList(tiles.map((t, i) => Object.assign({ i }, t)), scale)
    : `<div class="sm-map" style="height:${H}px">${rects.map(cell).join("")}</div>
    <div class="sm-legend"><span>${pct(-scale, 0)}</span><span class="sm-scale"></span><span>${pct(scale, 0)}</span><span class="sm-na">n/a</span></div>`}
    <p class="caption">${mode === "list" ? "Ranked by the 1-day close-to-close change (sectors: cap-weighted average); the bar's length is the size of the move." : "Tile size: market cap in US dollars; colour: the 1-day close-to-close change (sector tiles: cap-weighted average)."} Sector: the sector field
      from Yahoo Finance in the nightly export. Stocks only; the filters above apply. Grey tiles have no 1-day change in the export.</p>`;
  body.querySelectorAll("[data-smv]").forEach((b) => b.addEventListener("click", () => { GS.view = b.dataset.smv; drawGlobal(); }));
  body.querySelectorAll(".sm-tile, .move-row").forEach((b) => b.addEventListener("click", () => {
    const t = tiles[Number(b.dataset.i)];
    if (t.sector) { GS.sector = t.sector; drawGlobal(); } else if (t.row) openDetail(t.row);
  }));
  const back = $("#sm-back", body);
  if (back) back.addEventListener("click", () => { GS.sector = null; drawGlobal(); });
}

function drawGlobal() {
  const view = $("#view");
  globalToUrl();
  const rows = filtered();
  const buy = rows.filter((r) => r.sig === "BUY").length, avoid = rows.filter((r) => r.sig === "AVOID").length;
  $("#g-kpis", view).innerHTML = kpi("Matching", rows.length.toLocaleString()) +
    kpi("Positive signals", buy.toLocaleString(), "", "Up-trend + composite ≥ 60 + market not in a Bear regime", "signal") +
    kpi("Negative signals", avoid.toLocaleString(), "", "Down-trend + composite ≤ 40", "signal") +
    kpi("Unusual move today", rows.filter((r) => r.u).length.toLocaleString(), "", "≥ 8% (crypto 20%), or ≥ 3 robust σ and ≥ 2% (crypto 5%)", "unusual");
  view.querySelectorAll("#g-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === G.tab));

  $("#g-meta", view).innerHTML = G.tab === "sectors" ? "" : `${{ screener: "Screener", movers: "Unusual movers today", watch: "Watchlist" }[G.tab]}: nightly scores and fundamentals${fresh("scores", "yahoo-prices", "yahoo-fundamentals")}`;
  if (G.tab === "sectors") { drawSectorMap($("#g-body", view), rows); return; }
  let list = rows, cols = SCREEN_COLS;
  if (G.tab === "movers") {
    list = rows.filter((r) => r.u).sort((a, b) => Math.abs(b.r1d || 0) - Math.abs(a.r1d || 0));
    cols = [SCREEN_COLS[0], SCREEN_COLS[1], SCREEN_COLS[2], SCREEN_COLS[3],
      { h: "1D", r: 1, q: "returns", f: (r) => signed(r.r1d, 1) }, { h: "z", r: 1, q: "unusual", f: (r) => num(r.z, 1) }, SCREEN_COLS[5], SCREEN_COLS[6], SCREEN_COLS[20]];
  } else {
    if (G.tab === "watch") list = rows.filter((r) => inWatch(r.s));
    const k = G.sort, dir = G.dir;
    list = [...list].sort((a, b) => {
      const x = a[k], y = b[k];
      if (typeof x === "string" || typeof y === "string") return dir * String(x ?? "").localeCompare(String(y ?? ""));
      if (!ok(x)) return 1;
      if (!ok(y)) return -1;
      return dir * (x - y);
    });
  }
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  G.page = Math.min(G.page, pages - 1);
  const pageRows = list.slice(G.page * PAGE, (G.page + 1) * PAGE);
  const marked = cols.map((c) => Object.assign({}, c, { mark: (c.q ? mq(c.q) : "") + (c.sort && c.sort === G.sort && G.tab !== "movers" ? (G.dir < 0 ? " ↓" : " ↑") : "") }));
  const empty = G.tab === "watch" ? "Your watchlist has no names matching these filters. Click the star on any row to add it (saved in this browser)." : "No matches. Try loosening the filters.";
  const body = $("#g-body", view);
  body.innerHTML = table(marked, pageRows, { click: true, empty, cards: true }) + (list.length > PAGE ? `
    <div class="pager"><span>${(G.page * PAGE + 1).toLocaleString()}–${Math.min(list.length, (G.page + 1) * PAGE).toLocaleString()} of ${list.length.toLocaleString()}</span>
      <button class="btn" id="g-prev"${G.page ? "" : " disabled"}>← Previous</button><button class="btn" id="g-next"${G.page < pages - 1 ? "" : " disabled"}>Next →</button></div>` : "");
  body.querySelectorAll("th.sortable").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    G.dir = G.sort === k ? -G.dir : (k === "s" ? 1 : -1);
    G.sort = k; G.page = 0; drawGlobal();
  }));
  csvFor($(".table-wrap", body), () => ({  // every matching row, not just this page of 50
    cols: ["symbol", "name", "class", "market", "sector", "signal", "score", "trend", "momentum", "value", "quality", "risk", "analysts",
      "ret_1d", "ret_1m", "ret_ytd", "mom_12_1", "fwd_pe", "mkt_cap_usd_bn", "unusual", "forecast_vol_1y", "data_checks", "why"],
    rows: list.map((r) => [r.s, r.n, CLASS_NAME[r.a] || r.a, r.m, r.sec, r.sig, r.sc, r.t, r.mo, r.v, r.q, r.r, r.an, r.r1d, r.r1m, r.ytd, r.m121, r.fpe, r.cap,
      r.u ? 1 : 0, r.fv, r.dq || "", r.why]) }));
  body.querySelectorAll("tr.clickable").forEach((tr) => {
    const open = () => openDetail(pageRows[Number(tr.dataset.i)]);
    tr.tabIndex = 0;
    tr.setAttribute("aria-label", `${pageRows[Number(tr.dataset.i)].s} ${pageRows[Number(tr.dataset.i)].n || ""}`);
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === tr) { e.preventDefault(); open(); } });
  });
  const prev = $("#g-prev", body), next = $("#g-next", body);
  if (prev) prev.addEventListener("click", () => { G.page--; drawGlobal(); body.scrollIntoView({ block: "start" }); });
  if (next) next.addEventListener("click", () => { G.page++; drawGlobal(); body.scrollIntoView({ block: "start" }); });
}

function closeDrawer() {
  $("#drawer").classList.remove("open"); $("#drawer-back").classList.remove("open"); $("#drawer").setAttribute("aria-hidden", "true");
}
async function openDetail(r, span = "1Y") {
  if (r.why === undefined && r.a !== "i") await screenerExtra();
  const drawer = $("#drawer"), back = $("#drawer-back");
  const yahoo = `https://finance.yahoo.com/quote/${encodeURIComponent(r.s)}`;
  const pill = (label, v) => `<div class="card kpi"><div class="label">${label}${mq(label === "Score" ? "composite" : label.startsWith("RSI") ? "rsi" : "pillars")}</div>
    <div class="value">${ok(v) ? v.toFixed(0) : "–"}</div></div>`;
  drawer.innerHTML = `
    <div class="head"><div><h2>${esc(r.s)} · ${raw(r.n || "")}</h2>
      <div class="caption"><span>${esc(r.m)}</span> · <span>${esc(r.sec || { e: "ETF", c: "Crypto" }[r.a] || "")}</span>${r.also ? ` · <span>also listed:</span> ${raw(r.also)}` : ""} · <span>last</span> ${num(r.px, 2)} ${raw(r.cur || "")}</div></div>
      <button class="btn close" id="d-close">${icon("close")} Close</button></div>
    <p><span class="badge ${r.sig === "BUY" ? "good" : r.sig === "AVOID" ? "bad" : ""}">${SIGNAL[r.sig] || "–"}</span>
      <span class="soft">${esc(r.why || "")}</span></p><p class="caption">${SIGNAL_NOTE}</p>
    <div class="chips" id="d-span">${["6M", "1Y", "All"].map((s) => `<button class="chip${s === span ? " on" : ""}" data-v="${s}">${s}</button>`).join("")}</div>
    <div class="chart-title" id="d-title" data-nofresh>Price, 50 and 200-day averages</div>
    <div class="chart" id="d-chart" style="min-height:320px"><div class="loading">Loading prices…</div></div>
    <div class="chart-title">Pillars and returns${fresh("scores", "yahoo-prices")}</div>
    <div class="pillars">${pill("Score", r.sc)}${pill("Trend", r.t)}${pill("Momentum", r.mo)}${pill("Safety", r.r)}${pill("Value", r.v)}${pill("Quality", r.q)}${pill("Analysts", r.an)}${pill(r.a === "e" ? "Cost" : "RSI (14)", r.a === "e" ? r.co : r.rsi)}</div>
    <div class="grid g4" style="margin-top:12px">
      ${kpi("1 month", signed(r.r1m, 1))}${kpi("Year to date", signed(r.ytd, 1))}
      ${kpi("Momentum 12-1", pct(r.m121, 0), "", "", "momentum")}${kpi("vs 200-day MA", pct(r.d200), "", "", "moving-averages")}
      ${kpi("Fwd P/E", num(r.fpe, 1))}${kpi("ROE", pct(r.roe, 0, false))}${kpi("Dividend yield", ok(r.dy) ? num(r.dy, 2) + "%" : "–")}${kpi("Mkt cap", ok(r.cap) ? money(r.cap * 1e9) : "–")}
    </div>
    <p class="caption">Pillars are percentiles among peers (stocks: same market, and same sector for value and quality; ETFs and coins within their class).</p>
    <div class="asset-actions">
      ${routeLink("stock", r.s, "Stock page →")} · ${routeLink("financials", r.s, "Research →")} · ${link(yahoo, "Yahoo Finance ↗")}
      <button class="btn${inWatch(r.s) ? " on" : ""}" id="d-watch" type="button">${watchLabel(inWatch(r.s))}</button>
    </div>`;
  drawer.classList.add("open"); back.classList.add("open"); drawer.setAttribute("aria-hidden", "false");
  $("#d-close").onclick = closeDrawer; back.onclick = closeDrawer;
  drawer.querySelectorAll("a[href^='#/']").forEach((a) => (a.onclick = closeDrawer));
  document.onkeydown = (e) => { if (e.key === "Escape") closeDrawer(); };
  drawer.querySelectorAll("#d-span .chip").forEach((b) => b.addEventListener("click", () => openDetail(r, b.dataset.v)));
  $("#d-watch").onclick = async () => { const on = await toggleWatch(r.s); $("#d-watch").classList.toggle("on", on); $("#d-watch").innerHTML = watchLabel(on); };

  const el = $("#d-chart");
  let h;
  try { h = await priceHistory(r.s); priceChart(el, h, span, { height: 340 }); }
  catch (e) { h = { error: e.message }; el.innerHTML = errorBox(e.message, () => openDetail(r, span)); }
  const t = $("#d-title");
  if (t) t.insertAdjacentHTML("beforeend", fresh(pxSrc(h)));
}

/** Line chart of closes with 50/200-day MAs (and optional Bollinger + RSI panel). */
function priceChart(el, px, span, { height = 360, bollinger = false, rsiPanel = false } = {}) {
  const c = pal(), ma50 = Q.sma(px.values, 50), ma200 = Q.sma(px.values, 200);
  const start = span === "All" ? px.dates[0] : startFor(px.dates[px.dates.length - 1], span);
  const i0 = Math.max(0, px.dates.findIndex((d) => d >= start));
  const x = px.dates.slice(i0), sl = (a) => a.slice(i0);
  const traces = [
    { x, y: sl(px.values), name: "Close", line: { color: c.ink, width: 1.5 }, hovertemplate: "%{y:,.4~f}" },
    { x, y: sl(ma50), name: "50-day MA", line: { color: c.ma50, width: 2 }, hovertemplate: "%{y:,.4~f}" },
    { x, y: sl(ma200), name: "200-day MA", line: { color: c.ma200, width: 2 }, hovertemplate: "%{y:,.4~f}" },
  ];
  if (bollinger) {
    const bb = Q.bollinger(px.values, 20, 2);
    traces.push({ x, y: sl(bb.upper), name: "Bollinger (20, 2)", line: { color: c.muted, width: 1 }, hoverinfo: "skip" });
    traces.push({ x, y: sl(bb.lower), showlegend: false, line: { color: c.muted, width: 1 }, fill: "tonexty", fillcolor: "rgba(109,130,143,0.08)", hoverinfo: "skip" });
  }
  const lay = { xaxis: dateAxis() };
  if (rsiPanel) {
    traces.push({ x, y: sl(Q.rsi(px.values, 14)), name: "RSI (14)", yaxis: "y2", showlegend: false, line: { color: c.ink2, width: 1.5 }, hovertemplate: "%{y:.0f}" });
    Object.assign(lay, { yaxis: yaxis({ domain: [0.3, 1] }), yaxis2: yaxis({ domain: [0, 0.22], range: [0, 100], tickvals: [30, 70], title: { text: "RSI", font: { size: 11 } } }),
      shapes: [30, 70].map((y) => ({ type: "line", xref: "paper", x0: 0, x1: 1, yref: "y2", y0: y, y1: y, line: { color: c.axis, width: 1 } })) });
  }
  plot(el, traces, layout(height, lay));
}

// --- indicator charts (Stock pages): any mix of TradingView-style overlays and oscillator panes ---
const S_IND = new Set(store.get("stockIndicators", ["sma", "volume", "rsi"]));
let shareIndicators = () => {};  // the page on screen sets this to rewrite its link when indicators change
const PANE_VOLUME = { id: "volume", name: "Volume", kind: "pane" };
const SIGNALS_CHIP = { id: "csig", name: "Buy / sell signals", kind: "overlay" };  // markers from Q.candleSignals (signalTraces)
const colorOf = (key) => { const c = pal(); return { s0: c.series[0], s1: c.series[1], s2: c.series[2], s3: c.series[3], s4: c.series[4], s5: c.series[5], s6: c.series[6], s7: c.series[7] }[key] || c[key] || key; };
function withAlpha(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
const ANY_BARS = { close: [], high: [], low: [], volume: [] };  // chip state before a page's prices arrive
let kindSeq = 0;  // unique ids for the method pickers
function indicatorChipsHtml(d) {
  const fit = (i) => (i.id === "volume" ? !!d.volume : i.id === "csig" ? !!(d.high && d.low && (d.open || d.close)) : Q.indicatorFits(i, d));
  return [["Overlays", "overlay"], ["Oscillators", "pane"]].map(([label, kind]) => `<div class="control"><span class="label">${label}</span>
    <div class="chips" data-ind="${kind}">${[...(kind === "pane" ? [PANE_VOLUME] : [SIGNALS_CHIP]), ...Q.INDICATORS.filter((i) => i.kind === kind && !i.intraday)].map((i) =>
      `<button type="button" class="chip${S_IND.has(i.id) && fit(i) ? " on" : ""}" data-v="${i.id}"${fit(i) ? ""
        : ' disabled style="opacity:.45" title="Needs high/low prices or volume, which are kept for the deep-tier stocks; open the Live chart for TradingView\'s version"'}>${esc(i.name)}</button>`).join("")}</div></div>`).join("")
    + `<div class="control"><label for="sig-method-${kindSeq}">Signal method</label><select class="sig-method" id="sig-method-${kindSeq++}">${Q.SIGNAL_METHODS.map((m) =>
      `<option value="${m.id}"${m.id === signalMethodId() ? " selected" : ""}>${esc(m.name)}${m.likes ? ` · ${m.likes} ♥` : ""}</option>`).join("")}</select></div>`;
}
function bindIndicatorChips(root, redraw) {
  root.querySelectorAll("select.sig-method").forEach((sel) => sel.addEventListener("change", () => { store.set("signalMethod", sel.value); redraw(); }));
  root.querySelectorAll("[data-ind] .chip").forEach((b) => b.addEventListener("click", () => {
    const id = b.dataset.v;
    S_IND.has(id) ? S_IND.delete(id) : S_IND.add(id);
    store.set("stockIndicators", [...S_IND]);
    shareIndicators();
    b.classList.toggle("on", S_IND.has(id));
    redraw();
  }));
}
/** The last daily candle is still forming when it is dated today (the visitor's date): CNBC adds today's bar once
 * the market opens. A candle from an earlier day is final. */
const formingToday = (times) => String(times[times.length - 1]).slice(0, 10) === new Date().toLocaleDateString("en-CA");
/** The buy / sell method the charts and lists use (Q.SIGNAL_METHODS), saved per visitor. */
const signalMethodId = () => Util.oneOf(store.get("signalMethod", "candles"), Q.SIGNAL_METHODS.map((m) => m.id), "candles");
const methodName = (id) => (Q.SIGNAL_METHODS.find((m) => m.id === id) || {}).name || id;
/** Everything the price chart draws for the buy / sell method: buy arrows under the candle's low and sell arrows over its
 * high (hover: why, entry, profit), a line from each buy to its sell labelled with the trade's profit, the method's
 * own trailing line (SuperTrend, UT Bot, Chandelier, Range Filter), and for an open trade its entry, stop and 2:1
 * target as zones, like TradingView's Long Position tool. */
function signalOverlay(d, from, to) {
  const method = signalMethodId(), res = Q.signalMethod(d, method, { live: formingToday(d.time) });
  const c = pal(), pad = (i) => (d.high[i] - d.low[i]) * 0.35 + d.close[i] * 0.004, dp = (v) => num(v, v >= 1000 ? 0 : 2);
  const pick = (side) => res.actions.filter((a) => a.side === side && a.time >= from);
  const text = (a) => {
    const head = `<b>${a.side === "buy" ? tr("Buy signal") : tr("Sell signal")}</b> · ${esc(tr(methodName(method)))}${a.pending ? ` (${tr("today, not final until the close")})` : ""}`;
    const what = a.pattern ? `${esc(tr(a.pattern))} · ${esc(tr(a.grade))} (${tr("score")} ${a.score})` : esc(tr("Stop"));
    const money = a.side === "buy" ? `${tr("Entry")} ${dp(a.price)} · ${tr("Stop")} ${dp(a.stop)} · ${tr("Target")} ${dp(a.target)}`
      : `${tr("Bought")} ${esc(a.entryTime)} ${tr("at")} ${dp(a.entryPrice)} → ${tr("sold at")} ${dp(a.price)}: <b>${pct(a.ret)}</b>`;
    return `${head}<br>${what}<br>${money}<br>${esc(a.text).replace(/; /g, "<br>")}`;
  };
  const mk = (side) => {
    const list = pick(side), buy = side === "buy";
    return { type: "scatter", mode: "markers+text", name: buy ? "Buy signal" : "Sell signal", x: list.map((a) => a.time),
      y: list.map((a) => (buy ? d.low[a.i] - pad(a.i) : d.high[a.i] + pad(a.i))),
      text: list.map((a) => (buy ? "BUY" : `SELL ${pct(a.ret)}`)), textposition: buy ? "bottom center" : "top center",
      textfont: { size: 10, color: list.map((a) => (buy ? c.good : a.ret > 0 ? c.good : c.bad)) }, hovertext: list.map(text), hoverinfo: "text",
      marker: { symbol: buy ? "triangle-up" : "triangle-down", size: 12, color: buy ? c.good : c.bad, line: { width: 1, color: c.surface } } };
  };
  const traces = [];
  const k0 = Math.max(0, d.time.findIndex((t) => t >= from));
  if (res.line) traces.push({ type: "scatter", mode: "lines", name: tr(res.lineName || methodName(method)), x: d.time.slice(k0), y: res.line.slice(k0),
    line: { color: c.good, width: 1.3, dash: "dot" }, connectgaps: false, hovertemplate: "%{y:,.2f}" });
  // each closed trade: entry to exit, green if it made money
  for (const t of res.trades.filter((t) => t.exit && t.exit >= from)) {
    traces.push({ type: "scatter", mode: "lines", x: [t.entry, t.exit], y: [t.entryPrice, t.exitPrice], showlegend: false, hoverinfo: "skip",
      line: { color: t.ret > 0 ? c.good : c.bad, width: 2, dash: "dash" } });
  }
  traces.push(mk("buy"), mk("sell"));
  const shapes = [], annotations = [], open = res.trades.find((t) => !t.exit);
  if (open && to >= open.entry) {
    const x0 = open.entry, x1 = to, now = d.close[d.close.length - 1], stop = ok(res.state.stop) ? res.state.stop : open.stop;  // the trailing stop as of now
    shapes.push({ type: "rect", xref: "x", yref: "y", x0, x1, y0: open.entryPrice, y1: open.target, fillcolor: c.good, opacity: 0.1, line: { width: 0 }, layer: "below" },
      { type: "rect", xref: "x", yref: "y", x0, x1, y0: Math.min(stop, open.entryPrice), y1: Math.max(stop, open.entryPrice), fillcolor: stop < open.entryPrice ? c.bad : c.good, opacity: 0.1, line: { width: 0 }, layer: "below" });
    const lbl = (y, t, color) => annotations.push({ x: x1, y, xref: "x", yref: "y", text: t, showarrow: false, xanchor: "left", font: { size: 10, color }, bgcolor: c.surface });
    lbl(open.target, `${tr("Target")} ${dp(open.target)} (${pct(open.target / open.entryPrice - 1)})`, c.good);
    lbl(open.entryPrice, `${tr("Entry")} ${dp(open.entryPrice)} · ${tr("now")} ${pct(now / open.entryPrice - 1)}`, c.ink);
    lbl(stop, `${tr("Stop")} ${dp(stop)} (${pct(stop / open.entryPrice - 1)}${stop > open.entryPrice ? `, ${tr("locked in")}` : ""})`, stop > open.entryPrice ? c.good : c.bad);
  }
  return { traces, shapes, annotations, res, method };
}
/** TradingView-style strategy tester under the chart: the chosen method's trades on this stock, and how every
 * method would have done on the same candles. */
function signalSummary(el, d, sig) {
  let box = el.nextElementSibling;
  if (!box || !box.classList.contains("sig-summary")) { box = document.createElement("div"); box.className = "sig-summary"; el.after(box); }
  const all = Q.SIGNAL_METHODS.map((m) => ({ m, r: m.id === sig.method ? sig.res : Q.signalMethod(d, m.id) }));
  const s = sig.res.stats, open = sig.res.trades.find((t) => !t.exit), last = sig.res.trades.filter((t) => t.exit).slice(-6).reverse();
  const dp = (v) => num(v, v >= 1000 ? 0 : 2);
  box.innerHTML = `<div class="grid g5" style="margin-top:8px">
      ${kpi(`${tr(methodName(sig.method))}: ${tr("closed trades")}`, String(s.trades), ok(s.winRate) ? `${pct(s.winRate, 0, false)} ${tr("profitable")}` : "")}
      ${kpi("Average trade", `<span class="${tone(s.avgRet)}">${pct(s.avgRet)}</span>`, ok(s.best) ? `${tr("best")} ${pct(s.best)} · ${tr("worst")} ${pct(s.worst)}` : "")}
      ${kpi("All trades together", `<span class="${tone(s.total)}">${pct(s.total)}</span>`, `${tr("buy and hold")} ${pct(s.buyHold)}`)}
      ${kpi("Profit factor", s.profitFactor === Infinity ? "∞" : num(s.profitFactor, 2), "gains ÷ losses")}
      ${kpi("Open trade", open ? `<span class="${tone(open.ret)}">${pct(open.ret)}</span>` : "–",
        open ? `${tr("bought")} ${esc(open.entry)} ${tr("at")} ${dp(open.entryPrice)} · ${tr("stop")} ${dp(sig.res.state.stop)} · ${tr("target")} ${dp(open.target)}` : tr("no position now"))}
    </div>
    <details><summary>${esc(tr("Recent trades and every method compared on this stock"))}</summary>
    <div class="grid g2">
      <div>${table([{ h: "Bought", f: (t) => `${esc(t.entry)} · ${dp(t.entryPrice)}` }, { h: "Sold", f: (t) => `${esc(t.exit)} · ${dp(t.exitPrice)}` },
        { h: "Profit", r: 1, f: (t) => `<span class="${tone(t.ret)}">${pct(t.ret)}</span>` }, { h: "Why sold", f: (t) => esc(tr(t.reason === "stop" ? "stop" : "sell signal")) },
        { h: "Target reached", f: (t) => (t.hitTarget ? icon("check") : "–") }], last, { empty: "No closed trade in this history." })}</div>
      <div>${table([{ h: "Method", f: (x) => `${esc(tr(x.m.name))}${x.m.likes ? ` <span class="muted">${esc(x.m.likes)} ♥</span>` : ""}` },
        { h: "Trades", r: 1, f: (x) => String(x.r.stats.trades) }, { h: "Won", r: 1, f: (x) => pct(x.r.stats.winRate, 0, false) },
        { h: "Avg", r: 1, f: (x) => `<span class="${tone(x.r.stats.avgRet)}">${pct(x.r.stats.avgRet)}</span>` },
        { h: "Together", r: 1, f: (x) => `<span class="${tone(x.r.stats.total)}">${pct(x.r.stats.total)}</span>` }], all,
      { rowClass: (x) => (x.m.id === sig.method ? "on" : "") })}</div>
    </div>
    <p class="caption">Each trade buys at the signal day's close and sells at the close of the sell signal or when the price closes under the chandelier stop
      (highest high since entry − 3 ATR). The target is twice the distance from entry to the first stop (2:1), shown for reference: trades aren't
      closed at it. No costs, dividends or slippage; about two years of candles. ♥ = likes on TradingView. Past results on one stock say little about the next trade.</p>
    </details>`;
}
/** Price chart with the selected indicators. d = {time, open?, high?, low?, close, volume?} over the
 * full history (indicators warm up on it), drawn from `span`. extra(x) adds traces on the price axis. */
function indicatorChart(el, d, span, { candles = false, height = 560, extra = null, rangebreaks = false, shapes = [] } = {}) {
  const c = pal();
  const start = span === "All" ? d.time[0] : startFor(d.time[d.time.length - 1], span);
  const i0 = Math.max(0, d.time.findIndex((t) => t >= start));
  const sl = (a) => (a ? a.slice(i0) : []);
  const x = sl(d.time), active = Q.INDICATORS.filter((i) => S_IND.has(i.id) && Q.indicatorFits(i, d) && !i.intraday);
  const panes = [...(S_IND.has("volume") && d.volume ? [PANE_VOLUME] : []), ...active.filter((i) => i.kind === "pane")];
  const traces = [];
  if (candles) {
    traces.push({ type: "candlestick", x, open: sl(d.open), high: sl(d.high), low: sl(d.low), close: sl(d.close), name: "Price",
      increasing: { line: { color: c.up, width: 1 }, fillcolor: c.up }, decreasing: { line: { color: c.down, width: 1 }, fillcolor: c.down } });
  } else traces.push({ x, y: sl(d.close), name: "Close", line: { color: c.ink, width: 1.5 }, hovertemplate: "%{y:,.4~f}" });
  for (const ind of active.filter((i) => i.kind === "overlay")) {
    const out = ind.calc(d), order = out.fill ? [out.fill[0], out.fill[1], ...out.lines.keys()].filter((k, j, a) => a.indexOf(k) === j) : [...out.lines.keys()];
    for (const k of order) {
      const ln = out.lines[k], col = colorOf(ln.color);
      const t = { x, y: sl(ln.values), name: ln.name, legendgroup: ind.id, line: { color: col, width: 1.5, dash: ln.dash ? "dot" : "solid" }, hovertemplate: "%{y:,.4~f}" };
      if (ln.dots) Object.assign(t, { mode: "markers", marker: { size: 3.5, color: col } });
      if (out.fill && k === out.fill[1]) Object.assign(t, { fill: "tonexty", fillcolor: withAlpha(col.startsWith("#") ? col : "#6d828f", 0.08) });
      traces.push(t);
    }
  }
  if (extra) traces.push(...extra(x));
  const sig = candles && S_IND.has("csig") && d.open && d.high && d.low ? signalOverlay(d, x[0], x[x.length - 1]) : null;
  if (sig) traces.push(...sig.traces);
  const n = panes.length, paneH = n ? Math.min(0.2, 0.56 / n) : 0, total = paneH * n;
  const lay = { xaxis: dateAxis({ rangeslider: { visible: false }, ...(rangebreaks ? { rangebreaks: [{ bounds: ["sat", "mon"] }, { values: missingWeekdays(x) }] } : {}) }),
    yaxis: yaxis({ domain: [total + (n ? 0.03 : 0), 1] }), shapes: [...shapes] };
  if (candles) {
    const lows = sl(d.low).filter(ok), highs = sl(d.high).filter(ok);
    lay.yaxis.range = [Math.min(...lows) * 0.95, Math.max(...highs) * 1.06];
  }
  panes.forEach((p, j) => {
    const ax = `y${j + 2}`, key = `yaxis${j + 2}`, top = total - j * paneH, bottom = top - paneH;
    lay[key] = yaxis({ domain: [bottom + 0.012, top - 0.006], title: { text: p.id === "volume" ? "Volume" : p.name.split(" ")[0], font: { size: 10 } } });
    if (p.id === "volume") {
      const o = sl(d.open || d.close), cl = sl(d.close);
      traces.push({ type: "bar", x, y: sl(d.volume), yaxis: ax, name: "Volume", showlegend: false, hovertemplate: "%{y:,.0f}",
        marker: { color: cl.map((v, i) => (v >= o[i] ? c.up : c.down)), opacity: 0.5 } });
      return;
    }
    const out = p.calc(d);
    if (out.hist) traces.push({ type: "bar", x, y: sl(out.hist), yaxis: ax, name: `${p.name.split(" ")[0]} histogram`, showlegend: false,
      marker: { color: sl(out.hist).map((v) => (v >= 0 ? withAlpha(c.up, 0.55) : withAlpha(c.down, 0.55))) }, hovertemplate: "%{y:.3f}" });
    out.lines.forEach((ln) => traces.push({ x, y: sl(ln.values), yaxis: ax, name: ln.name, legendgroup: p.id, line: { color: colorOf(ln.color), width: 1.5 }, hovertemplate: "%{y:.2f}" }));
    if (out.range) lay[key].range = out.range;
    (out.levels || []).forEach((lv) => lay.shapes.push({ type: "line", xref: "paper", x0: 0, x1: 1, yref: ax, y0: lv, y1: lv, line: { color: c.axis, width: 1, dash: "dot" } }));
  });
  if (sig) {
    lay.shapes.push(...sig.shapes); lay.annotations = sig.annotations; lay.margin = { l: 8, r: 150, t: 36, b: 28 };
    lay.xaxis.range = [x[0], x[x.length - 1]];  // labels sit in the right margin; the dates stop at the last candle
  }
  plot(el, traces, layout(height + 95 * Math.max(0, n - 1), lay));
  if (sig) signalSummary(el, d, sig);
  else if (el.nextElementSibling && el.nextElementSibling.classList.contains("sig-summary")) el.nextElementSibling.remove();
}

// ====================================================================================================
// Markets (with the customizable watchlist)
// ====================================================================================================
const M = { span: new Set(["1Y"]), scope: new Set(["All"]) };

async function viewMarkets(view) {
  const p = pageParams();
  if (p.span) setOne(M.span, Util.oneOf(p.span, ["6M", "1Y", "2Y", "10Y"], "1Y"));
  if (p.news) setOne(M.scope, Util.oneOf(p.news, ["All", "Watchlist", "Market-wide"], "All"));
  indicatorsFromUrl(p);
  const toUrl = () => setPageParams("markets", { span: [...M.span][0], news: [...M.scope][0] === "All" ? "" : [...M.scope][0], ind: indicatorsParam() });
  shareIndicators = toUrl;
  const spxLoad = priceHistory("^GSPC").catch((e) => ({ error: e.message }));
  const m = await load("market.json");
  let spx = null;  // the daily S&P 500 bars, once they arrive
  const reg = m.regime;
  const stanceClass = { "Risk-On": "good", Neutral: "warn", "Risk-Off": "bad" }[reg.stance] || "";
  const tiles = m.fred.map((t) => {
    if (!ok(t.value)) return kpi(t.label, "–");
    const deltaUnit = t.unit === "%" ? "pp" : t.unit;
    const dcls = !ok(t.delta) || !t.inverse ? "muted" : t.delta > 0 ? "neg" : t.delta < 0 ? "pos" : "muted";
    return `<div class="card kpi tile" title="${esc(t.help)} · latest ${esc(t.date)}"><div class="label">${esc(t.label)}</div>
      <div class="value">${num(t.value, t.digits)}${esc(t.unit)}</div>
      <div class="sub ${dcls}">${ok(t.delta) ? `${num(t.delta, t.digits, true)}${esc(deltaUnit)} vs 1M ago` : ""}</div>
      <div class="spark">${spark(t.spark, 200, 34, pal().series[0])}</div></div>`;
  }).join("");
  view.innerHTML = `
    <h1>Market Overview</h1>
    <div class="grid g2">
      <div><div class="grid g3">
        ${kpi("Market regime", esc(reg.label), "", "S&P 500 trend (50/200-day MA, 20% drawdown rule) + VIX level", "market-regime")}
        ${kpi("Stance", esc(reg.stance), `<span class="badge ${stanceClass}">${esc(reg.stance)} · as of ${esc(reg.as_of)}</span>`, "From the 0-1 risk score: trend, volatility, credit, labour, curve, inflation", "stance")}
        ${kpi("Risk score", num(reg.risk_score, 2), "0 = benign · 1 = stressed", "Risk-On < 0.33, Risk-Off > 0.6", "risk-score")}
      </div>${riskNote()}</div>
      <div class="card"><h2 class="h3">Why${fresh("deep-prices", "fred")}</h2><ul class="reasons">${(reg.reasons || []).map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>
    </div>
    <h2>Your watchlist${fresh("scores", "yahoo-prices")}</h2>
    <div class="controls" style="margin-top:0">
      <div class="control" style="width:min(360px,100%)"><span class="label">Add a stock, ETF, coin or index</span><div id="w-add">${searchBox("Search to add (e.g. 005930.KS, BTC, ^N225)")}</div></div>
      <button class="btn" id="w-reset" type="button">Reset to default</button>
      <span class="caption">Saved in this browser. The star on the screener adds names too.</span>
    </div>
    <div id="w-table"></div>
    <div class="controls"><div class="control"><span class="label">Range</span>${chips("span", [["6M", "6M"], ["1Y", "1Y"], ["2Y", "2Y"], ["10Y", "10Y (weekly)"]], M.span, false)}</div></div>
    <div class="controls" style="margin-top:0" id="m-ind">${indicatorChipsHtml(ANY_BARS)}</div>
    <div class="chart-title">S&amp;P 500 with regime stance ${mq("stance")}<span id="m-px-fresh"></span></div>
    <div class="chart" id="m-spx" style="min-height:400px"><div class="loading">Loading prices…</div></div>
    <p class="caption">Prices load in your browser from CNBC: daily bars for two years, weekly bars for ten (indicator lengths then count weeks).</p>
    <h2>Economic indicators (FRED) ${mq("fred-tiles")}${fresh("fred")}</h2>
    <div class="grid g5" id="m-fred">${tiles}</div>
    <h2>Breaking news${fresh("news")}</h2><div class="controls" style="margin-top:0">${chips("scope", [["All", "All"], ["Watchlist", "Watchlist"], ["Market-wide", "Market-wide"]], M.scope, false)}</div><div id="m-news"></div>
    <h2 data-nofresh>Sector news brief</h2><div id="m-brief"><div class="loading small">Loading the sector news brief…</div></div>`;

  const drawSpx = async () => {
    toUrl();
    const span = [...M.span][0], el = $("#m-spx");
    if (!spx || !el) return;
    let h = spx;
    if (span === "10Y") try { h = await priceHistory("^GSPC", { weekly: true }); } catch (e) { h = { error: e.message }; }
    if (h.error) { el.innerHTML = errorBox(h.error); return; }
    const d = ohlcv(h), start = startFor(d.time[d.time.length - 1], span);
    const i0 = Math.max(0, d.time.findIndex((t) => t >= start));
    const x = d.time.slice(i0);
    const shapes = m.stance_runs.filter(([, end]) => end >= x[0]).map(([s, e, stance]) => ({
      type: "rect", xref: "x", yref: "paper", x0: s < x[0] ? x[0] : s, x1: e, y0: 0, y1: 1, line: { width: 0 },
      fillcolor: STANCE[stance], opacity: 0.1, layer: "below" }));
    const legend = Object.entries(STANCE).map(([s, col]) => ({ x: [x[x.length - 1]], y: [null], mode: "markers", name: `${s} (shading)`,
      hoverinfo: "skip", marker: { symbol: "square", size: 10, color: col, opacity: 0.4 } }));
    indicatorChart(el, d, span, { height: 400, extra: () => legend, shapes });
  };
  const drawNews = () => {
    toUrl();
    const scope = [...M.scope][0];
    const news = m.news.filter((n) => scope === "All" || (scope === "Watchlist" ? n.ticker : !n.ticker)).slice(0, 40);
    $("#m-news").innerHTML = table([
      { h: "Time (ET)", f: (n) => esc(n.t.slice(5)) },
      { h: "Ticker", f: (n) => (n.ticker ? routeLink("stock", n.ticker) : "Market") },
      { h: "Headline", cls: "wrap-text", f: (n) => link(n.url, n.title, true) },
      { h: "Source", cls: "clip", f: (n) => raw(n.src || "") },
      { h: "Tone", f: (n) => toneMark[n.tone] || "–" },
      { h: "FinBERT", r: 1, f: (n) => num(n.score, 2, true) },
    ], news, { tall: true, empty: "No headlines." });
  };
  bindSearch($("#w-add", view), async (sym) => {
    if (!(await rowFor(sym))) { alert(tr(`${sym} isn't in the platform's universe, so there is no data to show for it.`)); return; }
    setWatchlist([...(await watchlist()), sym]); drawWatchlist();
  });
  $("#w-reset", view).addEventListener("click", async () => {
    store.del("watchlist"); store.del("saved"); watchCache = null; await watchlist(); drawWatchlist();
  });
  csvFor($("#m-fred", view), () => ({ cols: ["series", "label", "value", "unit", "date", "change_vs_1m"],
    rows: m.fred.map((t) => [t.id, t.label, t.value, t.unit, t.date, t.delta]) }));
  bindChips(view, "span", M.span, false, drawSpx);
  bindIndicatorChips(view, drawSpx);
  bindChips(view, "scope", M.scope, false, drawNews);
  drawNews();
  load("sector-news.json").then(drawSectorNews, () => drawSectorNews(null));
  drawWatchlist().then(() => { if (screener) screenerExtra().then(() => drawWatchlist()); });  // bucket rows carry sparklines already
  spx = await spxLoad;
  const ind = $("#m-ind", view), badge = $("#m-px-fresh", view);
  if (!ind || !ind.isConnected) return;  // the visitor moved on
  ind.innerHTML = indicatorChipsHtml(spx.error ? { close: [] } : ohlcv(spx));
  bindIndicatorChips(ind, drawSpx);
  badge.innerHTML = fresh(pxSrc(spx), "deep-prices");
  if (spx.error) $("#m-spx", view).innerHTML = errorBox(spx.error);
  else drawSpx();
}

/** The research agent's sector digest (data/sector-news.json, checked by quant/web/digest.py before it's
 * published): plain-text summaries with https links. Hidden once it is two days old. */
const BRIEF_MAX_HOURS = 48;
function drawSectorNews(b, now = Date.now()) {
  const el = $("#m-brief");
  if (!el) return;
  const written = b ? Date.parse(b.generated_at) : NaN;
  if (!b || !Array.isArray(b.sectors) || !b.sectors.length || !(now - written < BRIEF_MAX_HOURS * 36e5)) {
    el.innerHTML = '<p class="caption">No recent sector news brief. It is written about every 3 hours; this panel stays empty when the latest is more than two days old.</p>';
    return;
  }
  const stamp = new Date(written).toISOString().slice(0, 16).replace("T", " ");
  el.innerHTML = `<div class="grid g2">${b.sectors.map((s) => `<div class="card"><h3 class="h3">${esc(tr(s.sector))}</h3>
      <p>${raw(s.summary)}</p>
      <ul class="reasons">${s.items.map((i) => `<li>${link(i.url, i.title, true)} <span class="muted">· ${raw(i.src)}${i.date ? ` · ${esc(i.date)}` : ""}</span></li>`).join("")}</ul></div>`).join("")}</div>
    <p class="caption">Written by an AI research agent (Claude) from public news, about every 3 hours; this one at <b>${esc(stamp)} UTC</b>. Summaries can be wrong or incomplete, so check the linked articles.</p>`;
}

async function drawWatchlist() {
  const list = await watchlist();
  const pending = $("#w-table");
  if (pending && !pending.innerHTML) pending.innerHTML = '<div class="loading small">Loading your watchlist…</div>';
  const rows = await Promise.all(list.map(async (s) => (await rowFor(s)) || { s, n: "(no longer in the universe)", missing: true }));
  const el = $("#w-table");
  if (!el) return;
  el.innerHTML = table([
    { h: "Symbol", f: (r) => routeLink("stock", r.s) },
    { h: "Name", cls: "clip", f: (r) => raw(r.n || "") },
    { h: "Class", f: (r) => esc(CLASS_NAME[r.a] || "–") },
    { h: "Last", r: 1, f: (r) => num(r.px, r.px >= 1000 ? 0 : 2) },
    { h: "1D", r: 1, f: (r) => signed(r.r1d, 1) },
    { h: "1M", r: 1, f: (r) => signed(r.r1m, 1) },
    { h: "YTD", r: 1, f: (r) => signed(r.ytd, 1) },
    { h: "vs 200d", r: 1, f: (r) => (ok(r.d200) ? `${r.d200 > 0 ? "▲" : "▼"} ${pct(r.d200, 1)}` : "–") },
    { h: "RSI", r: 1, f: (r) => num(r.rsi, 0) },
    { h: "Score", f: (r) => bar(r.sc) },
    { h: "Signal", f: (r) => `<span class="sig-${esc(r.sig)}">${SIGNAL[r.sig] || "–"}</span>` },
    { h: "6M", cls: "spark-cell", f: (r) => spark(r.sp) },
    { h: "", f: (r) => `<button class="btn" data-remove="${esc(r.s)}" title="Remove from watchlist" aria-label="Remove ${esc(r.s)}">${icon("close")}</button>` },
  ], rows, { empty: "Your watchlist is empty. Search above to add names." });
  el.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", async () => {
    setWatchlist((await watchlist()).filter((s) => s !== b.dataset.remove)); drawWatchlist();
  }));
}

// ====================================================================================================
// Stock pages: full deep dive for deep-tier names, data-driven deep dive for every other symbol
// ====================================================================================================
const S = { span: new Set(["6M"]), layers: new Set(["News", "Unusual moves"]) };

/** "Market · sector · industry · exchange · currency": market and sector are translated, the rest is data. */
const assetSub = (r, info) => [...[r.m, r.sec || CLASS_NAME[r.a]].filter(Boolean).map((s) => `<span>${esc(s)}</span>`),
  ...[info.ind, info.ex, r.cur].filter(Boolean).map(raw)].join(" · ");
function assetHeader(sym, name, sub, route) {
  return `
    <div class="asset-head"><h1>${esc(sym)}</h1><span class="soft" translate="no">${esc(name || "")}</span></div>
    <p class="caption">${sub}</p>
    <div class="asset-actions">
      <div style="width:min(320px,100%)" id="asset-search">${searchBox(route === "financials" ? "Research another ticker" : "Open another ticker")}</div>
      <button class="btn${inWatch(sym) ? " on" : ""}" id="watch-btn" type="button">${watchLabel(inWatch(sym))}</button>
      ${route === "financials" ? `<a class="btn" href="#/stock/${encodeURIComponent(sym)}">Stock page</a>` : `<a class="btn" href="#/financials/${encodeURIComponent(sym)}">Research</a>`}
      ${liveSymbolFor(sym) ? `<a class="btn" href="#/live/${encodeURIComponent(liveSymbolFor(sym))}">Live chart</a>` : ""}
    </div>`;
}
function bindAssetHeader(view, sym, route) {
  bindSearch($("#asset-search", view), (s) => { location.hash = `#/${route}/${encodeURIComponent(s)}`; });
  $("#watch-btn", view).addEventListener("click", async () => {
    const on = await toggleWatch(sym), b = $("#watch-btn", view);
    b.classList.toggle("on", on); b.innerHTML = watchLabel(on);
  });
}
/** Every symbol has a Live page: TradingView's real-time chart where its free widget carries the
 * market, Binance for coins, and the nightly daily bars elsewhere (live.js decides). */
const liveSymbolFor = (sym) => sym;

async function viewStock(view, arg) {
  const meta = await load("meta.json");
  await watchlist();
  const sym = arg || store.get("ticker", meta.deep[0].ticker);
  store.set("ticker", sym);
  indicatorsFromUrl(pageParams());
  if (meta.deep.some((t) => t.ticker === sym)) await viewStockDeep(view, sym);
  else {
    const row = await rowFor(sym);
    if (!row) return viewUnknown(view, sym, "stock");
    await viewStockUniverse(view, sym, row);
  }
  if (!view.isConnected || NOW.route !== "stock" || !$("#s-chart, #u-chart", view)) return;  // the visitor moved on
  await need("signals");  // the live buy / sell signal list, under the stock's own sections
  if (view.isConnected && NOW.route === "stock" && !$("#signals-short", view)) window.SIGNALS.section(view);
}

const LAYER_KEYS = { News: "news", "Unusual moves": "moves" };
async function viewStockDeep(view, ticker) {
  const p = pageParams();
  if (p.span) setOne(S.span, Util.oneOf(p.span, ["3M", "6M", "1Y", "All"], "6M"));
  if (p.layers !== undefined) { S.layers.clear(); Object.entries(LAYER_KEYS).forEach(([k, v]) => { if (Util.listParam(p.layers).includes(v)) S.layers.add(k); }); }
  const toUrl = () => setPageParams("stock", { span: [...S.span][0], layers: [...S.layers].map((k) => LAYER_KEYS[k]).join(",") || "none", ind: indicatorsParam() }, ticker);
  shareIndicators = toUrl;
  const pxLoad = priceHistory(ticker).catch((e) => ({ error: e.message }));
  const d = await load(`deep/${ticker.replace("^", "_")}.json`);
  Object.assign(d, { d: [], o: [], h: [], l: [], c: [], v: null });
  let h = null;  // the browser-loaded daily bars, once they arrive
  const snap = d.snapshot;
  const rsi = snap.rsi_14;
  view.innerHTML = `
    ${assetHeader(ticker, d.name, `${raw(d.sic || "")}${d.exchange ? " · " + raw(d.exchange) : ""} · <span>deep tier: candlesticks, news and explained moves</span>`, "stock")}
    <div class="grid g5" id="s-tiles">
      ${kpi("Close", num(snap.close, 2), `<span id="s-chg"></span>${esc(snap.date)}`)}
      ${kpi("Forecast risk", '<span id="s-fv">–</span>', "price swing a year, next month's forecast", "", "forecast-risk")}
      ${kpi("RSI (14)", num(rsi, 0), rsi >= 70 ? "overbought" : rsi <= 30 ? "oversold" : "neutral", "", "indicators")}
      ${kpi("Momentum 12-1", d.score ? pct(d.score.momentum_12_1, 0) : "–", "", "Return from 12 months to 1 month ago (Jegadeesh & Titman 1993)", "deep-scores")}
      ${kpi("Factor score", d.score ? `${num(d.score.composite, 0)}/100` : "–", d.score ? `rank ${d.score.rank} of ${d.score.of}` : "", "", "deep-scores")}
    </div>
    <div id="s-plain"></div>
    ${riskNote()}
    <div class="controls">
      <div class="control"><span class="label">Range</span>${chips("span", ["3M", "6M", "1Y", "All"].map((s) => [s, s]), S.span, false)}</div>
      <div class="control"><span class="label">Annotations</span>${chips("layers", ["News", "Unusual moves"].map((s) => [s, s]), S.layers)}</div>
    </div>
    <details class="chart-tools"${narrow() ? "" : " open"}><summary>Indicators and signals</summary><div class="controls" style="margin-top:0" id="s-ind">${indicatorChipsHtml(ANY_BARS)}</div></details>
    <div class="chart-title" id="s-title" data-nofresh></div>
    <div class="chart" id="s-chart" style="min-height:640px"><div class="loading">Loading prices…</div></div>
    <p class="caption" id="s-cap">Candles: blue up, orange down. ▲ / ▼ / ● news markers = bullish / bearish / neutral FinBERT average of on-topic headlines,
      placed on the session they first affected. Star = unusual move; hover for the explanation. <span id="s-src"></span></p>
    <div id="s-risk"></div>
    <details><summary>Indicator readings ${mq("indicators")}</summary><ul class="reasons">${(snap.readings || []).map((r) => `<li>${esc(r)}</li>`).join("")}</ul></details>
    <div>
      <div><h2>Unusual moves ${mq("explained-moves")}${fresh("deep-prices", "news")}</h2>${table([
        { h: "When", f: (m) => esc(m.d) },
        { h: "Move", r: 1, f: (m) => signed(m.ret, 1) },
        { h: "z", r: 1, f: (m) => num(m.z, 1) },
        { h: "Driver", f: (m) => esc(m.driver) },
        { h: "Explanation", cls: "wrap-text", f: (m) => esc(m.why) },
        { h: "Catalyst", f: (m) => link(m.url) },
      ], [...d.moves].reverse(), { tall: true, empty: "No unusual moves in the last three years." })}</div>
      <div><h2>Headlines ${mq("news-sentiment")}${fresh("news")}</h2>${table([
        { h: "Time (ET)", f: (h) => esc(h.t.slice(5)) },
        { h: "Headline", cls: "wrap-text", f: (h) => link(h.url, h.title, true) },
        { h: "Source", cls: "clip", f: (h) => raw(h.src || "") },
        { h: "Tone", f: (h) => toneMark[h.tone] || "–" },
        { h: "FinBERT", r: 1, f: (h) => num(h.score, 2, true) },
        { h: "1h reaction", r: 1, f: (h) => pct(h.react, 2) },
      ], d.news, { tall: true, empty: "No on-topic headlines for this ticker yet." })}</div>
    </div>`;
  bindAssetHeader(view, ticker, "stock");
  rowFor(ticker).then((r) => { const box = $("#s-risk", view); if (r && $("#s-fv", view)) $("#s-fv", view).innerHTML = riskChip(r.fv); if (r && $("#s-plain", view)) $("#s-plain", view).innerHTML = plainRead(r); if (box && r) { box.innerHTML = riskPanel(ticker, snap.close, r.fv, r.cur, r.er); bindRiskPanel(view, Object.assign({ s: ticker }, r)); } }).catch(() => {});
  const draw = () => { toUrl(); if (h && !h.error && $("#s-chart")) drawStockChart(d); };
  bindChips(view, "span", S.span, false, draw);
  bindChips(view, "layers", S.layers, true, draw);
  bindIndicatorChips(view, draw);
  h = await pxLoad;
  const ind = $("#s-ind", view);
  if (!ind || !ind.isConnected) return;  // the visitor moved on
  if (h.error) { $("#s-cap", view).hidden = true; $("#s-chart", view).style.minHeight = "0"; $("#s-chart", view).innerHTML = nightlyChart(ticker, await rowFor(ticker).catch(() => null), h.error); ind.innerHTML = indicatorChipsHtml({ close: [] }); return; }
  Object.assign(d, { d: h.dates, o: h.open, h: h.high, l: h.low, c: h.close, v: h.volume, src: h.source });
  const n = d.c.length;
  if (n > 1) $("#s-chg", view).innerHTML = `${signed(d.c[n - 1] / d.c[n - 2] - 1, 2)} · `;
  $("#s-src", view).textContent = `About two years of daily bars, loaded in your browser from ${h.source}.`;
  ind.innerHTML = indicatorChipsHtml(deepSeries(d));
  bindIndicatorChips(ind, draw);
  draw();
}

const deepSeries = (d) => ({ time: d.d, open: d.o, high: d.h, low: d.l, close: d.c, volume: d.v });
function drawStockChart(d) {
  const c = pal(), span = [...S.span][0];
  const extra = (x) => {
    const i0 = d.d.indexOf(x[0]), hi = d.h.slice(i0), lo = d.l.slice(i0);
    const inRange = new Set(x), at = new Map(x.map((v, i) => [v, i])), out = [];
    if (S.layers.has("News")) {
      const pts = d.markers.filter((m) => inRange.has(m.d));
      for (const [label, symbol, color] of [["bullish", "triangle-up", c.up], ["bearish", "triangle-down", c.down], ["neutral", "circle", c.muted]]) {
        const p = pts.filter((m) => m.tone === label);
        if (!p.length) continue;
        out.push({ x: p.map((m) => m.d), y: p.map((m) => hi[at.get(m.d)] * 1.02), mode: "markers", name: `News: ${label}`,
          marker: { symbol, size: 11, color, line: { color: c.surface, width: 2 } },
          customdata: p.map((m) => [m.n, ok(m.score) ? m.score.toFixed(2) : "–", m.titles.map((t) => "• " + esc(t).slice(0, 90)).join("<br>")]),
          hovertemplate: "%{customdata[0]} headline(s), FinBERT %{customdata[1]}<br>%{customdata[2]}<extra></extra>" });
      }
    }
    if (S.layers.has("Unusual moves")) {
      const mv = d.moves.filter((m) => inRange.has(m.d));
      if (mv.length) out.push({ x: mv.map((m) => m.d), y: mv.map((m) => (m.ret > 0 ? hi[at.get(m.d)] * 1.045 : lo[at.get(m.d)] * 0.96)),
        mode: "markers", name: "Unusual move", marker: { symbol: "star", size: 14, color: c.ink, line: { color: c.surface, width: 2 } },
        customdata: mv.map((m) => (m.why || "").replace(/(.{1,70})(\s|$)/g, "$1<br>")), hovertemplate: "%{customdata}<extra></extra>" });
    }
    return out;
  };
  $("#s-title").innerHTML = `${esc(d.ticker)} · ${esc(span)} daily${fresh(pxSrc({ source: d.src, dates: d.d }), "news", "deep-prices")}`;
  indicatorChart($("#s-chart"), deepSeries(d), span, { candles: true, height: 560, extra, rangebreaks: true });
}

const U = { span: new Set(["1Y"]), bollinger: new Set() };
const whyNote = (row) => (row.why ? `<div class="note"><b>Why ${SIGNAL[row.sig] || ""}:</b> <span>${esc(row.why)}</span> <span class="muted">${SIGNAL_NOTE}</span></div>` : "");
async function viewStockUniverse(view, sym, row) {
  const p = pageParams();
  if (p.span) setOne(U.span, Util.oneOf(p.span, ["3M", "6M", "1Y", "All"], "1Y"));
  const toUrl = () => setPageParams("stock", { span: [...U.span][0], ind: indicatorsParam() }, sym);
  shareIndicators = toUrl;
  const pxLoad = priceHistory(sym).catch((e) => ({ error: e.message }));
  const sd = await symbolData(sym);
  const info = (sd && sd.info) || {};
  /** The headline tiles: from the browser-loaded bars once they arrive, from tonight's screener row until then. */
  const tiles = (px) => {
    const vals = px && !px.error ? px.close : [], n = vals.length;
    const rsiAll = Q.rsi(vals, 14);
    const last = n ? vals[n - 1] : null, chg = n > 1 ? vals[n - 1] / vals[n - 2] - 1 : null;
    const rsi = n ? rsiAll[n - 1] : row.rsi;
    return `${kpi("Last close", num(last ?? row.px, (last ?? row.px) >= 1000 ? 0 : 2), `${signed(chg ?? row.r1d, 2)}${n ? " · " + esc(px.dates[n - 1]) : ""}`)}
      ${kpi("Forecast risk", riskChip(info.fv ?? row.fv), "price swing a year, next month's forecast", "", "forecast-risk")}
      ${kpi("RSI (14)", num(rsi, 0), ok(rsi) ? (rsi >= 70 ? "overbought" : rsi <= 30 ? "oversold" : "neutral") : "", "", "indicators")}
      ${kpi("Momentum 12-1", pct(row.m121, 0), "", "Return from 12 months to 1 month ago", "momentum")}
      ${kpi("Composite score", ok(row.sc) ? `${num(row.sc, 0)}/100` : "–", `<span class="sig-${esc(row.sig)}">${SIGNAL[row.sig] || "–"}</span>`)}`;
  };
  const sub = assetSub(row, info);
  view.innerHTML = `
    ${assetHeader(sym, row.n, sub, "stock")}
    <div class="grid g5" id="u-tiles">${tiles(null)}</div>
    ${plainRead(row)}
    ${riskNote()}
    <div class="controls">
      <div class="control"><span class="label">Range</span>${chips("uspan", ["3M", "6M", "1Y", "All"].map((s) => [s, s]), U.span, false)}</div>
    </div>
    <details class="chart-tools"${narrow() ? "" : " open"}><summary>Indicators and signals</summary><div class="controls" style="margin-top:0" id="u-ind">${indicatorChipsHtml(ANY_BARS)}</div></details>
    <div class="chart-title" id="u-title">${esc(sym)} · daily</div>
    <div class="chart" id="u-chart" style="min-height:460px"><div class="loading">Loading prices…</div></div>
    ${riskPanel(sym, row.px, info.fv ?? row.fv, row.cur, row.er)}
    ${dqNote(row.dq)}
    <div id="why-note">${whyNote(row)}</div>
    <div class="grid g2">
      <div><h2>Returns and risk ${mq("returns")}${fresh("scores", "yahoo-prices")}</h2>${table([{ h: "Measure", f: (x) => esc(x[0]) + (x[2] ? mq(x[2]) : "") }, { h: "Figure", r: 1, f: (x) => x[1] }], [
        ["1 day", signed(row.r1d, 2)], ["1 week", signed(row.r1w, 2)], ["1 month", signed(row.r1m, 1)], ["3 months", signed(row.r3m, 1)],
        ["Year to date", signed(row.ytd, 1)], ["52 weeks", ok(info.w52) ? signed(info.w52 / 100, 1) : "–"], ["Momentum 12-1", pct(row.m121, 1), "momentum"],
        ["Momentum 6-1", pct(info.m61, 1), "momentum"], ["Distance to 200-day MA", pct(row.d200, 1), "moving-averages"],
        ["Volatility (60-day, annualised)", pct(info.vol ?? row.vol, 1, false), "volatility"],
        ["Max drawdown (1y)", pct(info.mdd ?? row.mdd, 1), "max-drawdown"], ["Last MA cross", info.cross ? `${esc(info.cross)} cross, ${info.cross_ago} sessions ago` : "–", "moving-averages"],
      ])}</div>
      <div><h2>Peer percentiles ${mq("pillars")}${fresh("scores")}</h2>${row.a === "i" ? '<div class="empty">Indices are not scored.</div>' : table([{ h: "Pillar", f: (x) => esc(x[0]) }, { h: "Percentile among peers", f: (x) => bar(x[1]) }], [
        ["Composite", row.sc], ["Trend", row.t], ["Momentum", row.mo], ["Safety (steadier than peers)", row.r], ["Value", row.v], ["Quality", row.q],
        ["Analysts", row.an], ...(row.a === "e" ? [["Cost", row.co]] : []),
      ])}
      <p class="caption">${await isDeep(sym) ? "" : "News markers and explained unusual moves are kept for the deep-tier names; add this one to the deep tier from the local dashboard to get them."}</p></div>
    </div>`;
  bindAssetHeader(view, sym, "stock");
  bindRiskPanel(view, Object.assign({ s: sym }, row));
  if (row.why === undefined) screenerExtra().then(() => { const n = $("#why-note", view); if (n) n.innerHTML = whyNote(row); });
  let px = null;  // the browser-loaded daily bars, once they arrive
  const draw = () => { toUrl(); if (px && !px.error && $("#u-chart")) indicatorChart($("#u-chart"), ohlcv(px), [...U.span][0], { candles: true, height: 460, rangebreaks: row.a !== "c" }); };
  bindChips(view, "uspan", U.span, false, draw);
  bindIndicatorChips(view, draw);
  px = await pxLoad;
  const ind = $("#u-ind", view);
  if (!ind || !ind.isConnected) return;  // the visitor moved on
  ind.innerHTML = indicatorChipsHtml(px.error ? { close: [] } : ohlcv(px));
  bindIndicatorChips(ind, draw);
  $("#u-tiles", view).innerHTML = tiles(px);
  $("#u-title", view).innerHTML = `${esc(sym)} · daily${px.error ? "" : ` · ${esc(px.source)}, loaded in your browser`}${fresh(pxSrc(px))}`;
  if (px.error) $("#u-chart", view).style.minHeight = "0", $("#u-chart", view).innerHTML = nightlyChart(sym, row, px.error);
  else draw();
}

/** A US listing the screener leaves out: what the nightly scan knows about it (name, last close, forecast risk) and where its chart is. */
function viewSmall(view, sym, [name, px, fv, otc], asOf) {
  const tv = tradingViewUrl(sym), row = { s: sym, a: "s", m: "US", px, cap: null, fv };
  view.innerHTML = `<div class="asset-head"><h1>${esc(sym)}</h1></div>
    <p class="soft" style="margin-top:0">${raw(name)}${otc ? ` · <span class="badge warn" title="${esc(tr("Traded over the counter: fewer rules on what the company must publish, and often few trades"))}">OTC</span>` : ""}</p>
    <div class="grid g3">${kpi("Last close", `${num(px, px < 1 ? 4 : 2)} USD`, asOf)}${kpi("Forecast risk", riskChip(fv), "a year")}</div>
    <p class="controls"><a class="btn" href="#/live/${encodeURIComponent(sym)}">Live chart and signals</a>${tv ? `<a class="btn" href="${esc(tv)}" target="_blank" rel="noopener noreferrer"><span>Open on TradingView</span>&nbsp;${icon("out")}</a>` : ""}</p>
    ${riskPanel(sym, px, fv, "USD", null)}
    <p class="note">The screener leaves this listing out, so there are no scores, fundamentals or news for it here. Most such companies are worth under about $1 billion; some are US listings of foreign companies the screener covers on their home market. Small stocks can be hard to sell at the price shown.</p>${riskNote()}`;
  bindRiskPanel(view, row);
}

/** A ticker outside the universe: suggestions, plus a live lookup when a Finnhub key is set. */
async function viewUnknown(view, sym, route) {
  const small = route === "stock" && await load("small.json").catch(() => null), it = small && small.s[sym];
  if (it) { viewSmall(view, sym, it, small.as_of); return; }
  const sugg = matchSymbols(await load("symbols.json"), sym.split(/[.\-]/)[0]).slice(0, 8);
  view.innerHTML = `
    <div class="asset-head"><h1>${esc(sym)}</h1></div>
    <p class="soft">${esc(sym)} isn't in the platform's universe (stocks ≥ $1B in 21 markets, liquid US-listed ETFs, the top 250 coins and the main indices).</p>
    <div style="width:min(360px,100%)" id="asset-search">${searchBox("Search the universe")}</div>
    ${sugg.length ? `<h3 style="margin-top:20px">Did you mean</h3><p>${sugg.map((s) => `${routeLink(route, s[0])} <span class="muted">${esc(s[1] || "")}</span>`).join(" · ")}</p>` : ""}
    <div id="fh-lookup"></div>`;
  bindSearch($("#asset-search", view), (s) => { location.hash = `#/${route}/${encodeURIComponent(s)}`; });
  const box = $("#fh-lookup", view);
  if (!usTicker(sym)) return;
  if (!FH.key()) { box.innerHTML = `<div class="note">For a US-listed ticker outside the universe, add a free Finnhub key in the settings to look it up live.</div>`; return; }
  box.innerHTML = '<div class="loading">Looking it up on Finnhub…</div>';
  try {
    const [q, prof, met] = await Promise.all([FH.get("quote", { symbol: sym }), FH.get("stock/profile2", { symbol: sym }), FH.get("stock/metric", { symbol: sym, metric: "all" })]);
    if (!q || !q.c) { box.innerHTML = `<div class="empty">Finnhub has no quote for ${esc(sym)}.</div>`; return; }
    const m = (met && met.metric) || {};
    box.innerHTML = `<h2>Live lookup · Finnhub</h2>
      <p class="caption">${esc(prof.name || sym)}${prof.exchange ? " · " + esc(prof.exchange) : ""}${prof.finnhubIndustry ? " · " + esc(prof.finnhubIndustry) : ""}</p>
      <div class="grid g6">${kpi("Price", num(q.c, 2), `${signed(q.dp / 100, 2)} today`)}${kpi("Market cap", money((prof.marketCapitalization || NaN) * 1e6))}
        ${kpi("52-week high", num(m["52WeekHigh"], 2))}${kpi("52-week low", num(m["52WeekLow"], 2))}${kpi("Beta", num(m.beta, 2))}${kpi("P/E (TTM)", num(m.peTTM ?? m.peBasicExclExtraTTM, 1))}</div>
      <p><a class="btn" href="#/live/${encodeURIComponent(sym)}">Live chart</a></p>`;
  } catch (e) { box.innerHTML = errorBox(e.message); }
}

// ====================================================================================================
// Financials & Research (any ticker)
// ====================================================================================================
const F = { model: new Set(["FF3"]) };
const FACTOR = { mkt_rf: "Market β", smb: "Size β (SMB)", smb5: "Size β (SMB)", hml: "Value β (HML)", mom: "Momentum β",
  rmw: "Profitability β (RMW)", cma: "Investment β (CMA)" };
const MODEL_HELP = "FF3: Fama & French (1993) market, size and value. Carhart (1997) adds momentum. FF5: Fama & French (2015) add profitability (RMW) and investment (CMA).";

async function viewFinancials(view, arg) {
  const meta = await load("meta.json");
  await watchlist();
  const sym = arg || store.get("ticker", meta.deep[0].ticker);
  store.set("ticker", sym);
  const p = pageParams();
  if (p.model) setOne(F.model, Util.oneOf(p.model, ["FF3", "Carhart", "FF5"], "FF3"));
  setPageParams("financials", { model: [...F.model][0] }, sym);
  const row = await rowFor(sym);
  const deep = meta.deep.some((t) => t.ticker === sym);
  if (!row && !deep) return viewUnknown(view, sym, "financials");
  const [sd, research] = [await symbolData(sym), await load("research.json")];
  const d = deep ? await load(`deep/${sym.replace("^", "_")}.json`) : null;
  const info = (sd && sd.info) || {}, r = row || {};
  const name = (d && d.name) || r.n || sym;
  const sub = assetSub(r, info);
  const model = [...F.model][0];

  view.innerHTML = `
    ${assetHeader(sym, name, sub, "financials")}
    <div class="grid g6">
      ${kpi("Last", num(r.px, r.px >= 1000 ? 0 : 2), `${signed(r.r1d, 2)} 1D · ${esc(r.cur || "")}`)}
      ${kpi("Market cap", ok(r.cap) ? money(r.cap * 1e9) : "–")}
      ${kpi("Signal", `<span class="sig-${esc(r.sig)}">${SIGNAL[r.sig] || "–"}</span>`, ok(r.sc) ? `composite ${num(r.sc, 0)}/100` : "", "", "signal")}
      ${kpi("Year to date", signed(r.ytd, 1))}
      ${kpi("Momentum 12-1", pct(r.m121, 0), "", "", "momentum")}
      ${kpi("Volatility (60-day)", pct(info.vol, 0, false), "", "", "volatility")}
    </div>
    ${dqNote(r.dq || info.dq)}
    <h2>Fundamentals${r.a === "c" ? fresh("coingecko") : r.a === "i" ? fresh("scores") : fresh({ provider: "Yahoo Finance quote summary", label: "This symbol's fundamentals",
      asOf: info.fa, expect: 7, error: info.fa ? null : "not read yet by the rolling refresh" })}</h2>${fundamentalsHtml(r, info)}
    <div class="grid g2">
      <div><h2>Analysts ${mq("pillars")}${fresh("scores")}</h2>${analystHtml(r, sym)}<div id="fh-reco"></div></div>
      <div><h2>Peers${fresh("scores")}</h2><div id="peers"><div class="loading">Loading peers…</div></div></div>
    </div>
    <h2>Financial statements ${mq("sec-financials")}${d && d.fin ? fresh("sec") : usTicker(sym) && FH.key() ? fresh({ provider: "Finnhub", label: "Reported statements, loaded with your key", live: true }) : fresh({ provider: "SEC EDGAR", label: "Statements", error: "kept for the deep tier only" })}</h2><div id="statements"></div>
    <h2 data-nofresh id="ff-title">Factor model ${mq("factor-model")}</h2>
    <div class="controls" style="margin-top:0"><div class="control"><span class="label" title="${esc(MODEL_HELP)}">Model</span>
      ${chips("model", [["FF3", "FF3"], ["Carhart", "Carhart"], ["FF5", "FF5"]], F.model, false)}</div></div>
    <div id="ff"><div class="loading">Running the regression…</div></div>
    <details${deep ? " open" : ""}><summary>Watchlist research: factor exposures, composite scores and strategy backtests</summary><div id="wl-research"></div></details>`;
  bindAssetHeader(view, sym, "financials");
  bindChips(view, "model", F.model, false, () => { NOW.params = { model: [...F.model][0] }; viewFinancials(view, sym); });

  peersHtml(sym, r).then((h) => { const el = $("#peers"); if (el) el.innerHTML = h; });
  // Financial statements: SEC filings for the deep tier, Finnhub's reported statements otherwise.
  const st = $("#statements");
  if (d && d.fin) {
    st.innerHTML = secHtml(d);
    drawSecCharts(d.fin);
  } else if (usTicker(sym) && FH.key()) {
    st.innerHTML = '<div class="loading">Loading reported statements from Finnhub…</div>';
    const statements = () => finnhubStatements(sym).then((h) => { st.innerHTML = h; }).catch((e) => { st.innerHTML = errorBox(e.message, statements); });
    statements();
  } else {
    const yahooFin = `https://finance.yahoo.com/quote/${encodeURIComponent(sym)}/financials`;
    st.innerHTML = `<div class="note">Full statements are stored for the deep-tier names (SEC 10-K / 10-Q).
      ${usTicker(sym) ? "For this US-listed company, add a free Finnhub key in the settings to load its reported income statement, balance sheet and cash flow here, or open " : "Open "}
      ${link(yahooFin, "Yahoo Finance's financials")}${usTicker(sym) ? ` or ${link(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(sym)}&type=10-K`, "SEC EDGAR")}` : ""}.</div>`;
  }
  if (usTicker(sym) && FH.key()) finnhubReco(sym).then((h) => { const el = $("#fh-reco"); if (el) el.innerHTML = h; }).catch(() => {});
  drawFactorModel(sym, r, model).catch((e) => {
    const el = $("#ff"), title = $("#ff-title");
    if (title && !title.querySelector(".fresh")) title.insertAdjacentHTML("beforeend", fresh(e.dataPath ? "french" : { provider: "Factor model", error: e.message }));
    if (el) el.innerHTML = e.dataPath ? `<div class="unavail"><span class="state red">missing</span> <code>data/${esc(e.dataPath)}</code> isn't in the published site, so the
      regression isn't drawn. <a href="#/status">Data status</a></div>` : errorBox(e.message, () => drawFactorModel(sym, r, model));
  });
  $("#wl-research").innerHTML = watchlistResearchHtml(research, model);
}

function fundamentalsHtml(r, i) {
  const pctPoints = (x) => (ok(x) ? num(x, 2) + "%" : "–");  // Yahoo reports dividend yield in percent
  if (r.a === "c") return `<div class="grid g4">${kpi("Market cap", ok(r.cap) ? money(r.cap * 1e9) : "–")}${kpi("Market-cap rank", i.rank ? "#" + i.rank : "–")}
    ${kpi("Max drawdown (1y)", pct(i.mdd, 0))}${kpi("Avg daily volume", money(i.adv))}</div>
    <p class="caption">Coins have no financial statements. Ranks and caps from CoinGecko.</p>`;
  if (r.a === "i") return '<div class="empty">Indices have no fundamentals.</div>';
  if (r.a === "e") return `<div class="grid g4">${kpi("Expense ratio", ok(i.er) ? num(i.er, 2) + "%" : "–")}${kpi("Assets (AUM)", money(i.aum))}
    ${kpi("Category", esc(i.cat || "–"))}${kpi("Dividend yield", pctPoints(i.dy ?? r.dy))}</div>`;
  return `<div class="grid g5">
    ${kpi("Forward P/E", num(i.fpe ?? r.fpe, 1))}${kpi("Trailing P/E", num(i.tpe, 1))}${kpi("Price / book", num(i.pb, 2))}
    ${kpi("EV / EBITDA", num(i.eve, 1))}${kpi("Dividend yield", pctPoints(i.dy ?? r.dy))}
    ${kpi("Return on equity", pct(i.roe ?? r.roe, 1, false))}${kpi("Profit margin", pct(i.pm, 1, false))}${kpi("Revenue growth", pct(i.rg, 1))}
    ${kpi("Earnings growth", pct(i.eg, 1))}${kpi("Debt / equity", ok(i.de) ? num(i.de / 100, 2) : "–", "", "Yahoo reports debt/equity in percent; shown here as a ratio")}
  </div><p class="caption">From Yahoo Finance's quote summary, refreshed on a rolling basis (a few days old at most once the backlog clears). Blank tiles: not reported yet.</p>`;
}

/** Analyst ratings are licensed data, so the site shows only the calculated Analysts pillar (the
 * consensus ranked against peers) and, with the visitor's own Finnhub key, Finnhub's trends. */
function analystHtml(r, sym) {
  const fh = usTicker(sym) && FH.key();
  return `<div class="card">${ok(r.an)
    ? `<div class="kpi"><div class="label">Analysts pillar</div><div class="value">${num(r.an, 0)}/100</div>
        <div class="sub">The analyst consensus, as a percentile among peers (100 = most favourable)</div></div>`
    : '<div class="empty">No analyst coverage for this name.</div>'}
    <p class="caption">Individual analyst ratings are licensed by data providers, so the site publishes only the calculated Analysts pillar.
      ${fh ? "Recommendation trends from your Finnhub key are below." : "With a free Finnhub key, US stocks also show Finnhub's recommendation trends."}</p></div>`;
}

async function peersHtml(sym, r) {
  if (!r.a || r.a === "i") return '<div class="empty">No peer group.</div>';
  const rows = await screenerRows();
  const peers = rows.filter((x) => x.a === r.a && x.m === r.m && (r.a !== "s" || x.sec === r.sec) && ok(x.cap))
    .sort((a, b) => b.cap - a.cap);
  const top = peers.slice(0, 12);
  if (!top.some((x) => x.s === sym)) top.push(r);
  const med = (k) => { const v = peers.map((x) => x[k]).filter(ok).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
  return table([
    { h: "Star", f: (x) => starBtn(x.s) }, { h: "Symbol", f: (x) => routeLink("financials", x.s) }, { h: "Name", cls: "clip", f: (x) => raw(x.n || "") },
    { h: "Mkt cap $B", r: 1, f: (x) => num(x.cap, x.cap >= 100 ? 0 : 1) }, { h: "Fwd P/E", r: 1, f: (x) => num(x.fpe, 1) },
    { h: "ROE", r: 1, f: (x) => pct(x.roe, 0, false) }, { h: "YTD", r: 1, f: (x) => signed(x.ytd, 0) }, { h: "Score", f: (x) => bar(x.sc) },
  ], top, { rowClass: (x) => (x.s === sym ? "me" : "") }) +
    `<p class="caption">${peers.length} peers in <span>${esc(r.m)}</span>${r.a === "s" ? " · <span>" + esc(r.sec || "") + "</span>" : ""}, largest first. Peer medians: forward P/E ${num(med("fpe"), 1)}, ROE ${pct(med("roe"), 0, false)}, YTD ${pct(med("ytd"), 0)}.</p>`;
}

function secHtml(d) {
  const fin = d.fin, t = fin.ttm, gr = fin.growth || {};
  return `
    <p class="caption">SEC filings · latest: ${link(fin.latest.url, `${fin.latest.form} for the period ended ${fin.latest.period}`)}, filed ${esc(fin.latest.filed)}
      · CIK ${esc(d.cik || "–")}. Trailing-twelve-month figures use ${esc(fin.basis || "n/a")} (Q4 = annual − Q1–Q3).</p>
    <div class="grid g6">
      ${kpi("Revenue (TTM)", money(t.revenue), ok(gr.revenue_yoy) ? `${signed(gr.revenue_yoy, 0)} y/y latest qtr` : "")}
      ${kpi("Net income (TTM)", money(t.net_income), ok(gr.net_income_yoy) ? `${signed(gr.net_income_yoy, 0)} y/y latest qtr` : "")}
      ${kpi("Net margin", ok(t.revenue) && t.revenue ? pct(t.net_income / t.revenue, 1, false) : "–")}
      ${kpi("Free cash flow (TTM)", money(t.fcf), "", "Operating cash flow − capex")}
      ${kpi("EPS (TTM, diluted)", num(t.eps, 2))}
      ${kpi("Debt / equity", num(t.de, 2))}
    </div>
    <div class="grid g2">
      <div><div class="chart-title">Quarterly revenue and net income${fresh("sec")}</div><div class="chart" id="f-rev"></div></div>
      <div><div class="chart-title">Quarterly margins${fresh("sec")}</div><div class="chart" id="f-margin"></div></div>
    </div>
    <details><summary>Filings (10-K / 10-Q)</summary>${table([
      { h: "Form", f: (r) => esc(r.form) }, { h: "Period end", f: (r) => esc(r.period) }, { h: "Filed", f: (r) => esc(r.filed) },
      { h: "Revenue", r: 1, f: (r) => money(r.revenue) }, { h: "Net income", r: 1, f: (r) => money(r.net_income) },
      { h: "EPS (diluted)", r: 1, f: (r) => num(r.eps, 2) }, { h: "Debt/equity", r: 1, f: (r) => num(r.de, 2) },
      { h: "Operating CF", r: 1, f: (r) => money(r.ocf) }, { h: "CF period (days)", r: 1, f: (r) => esc(r.cf_days ?? "–") },
      { h: "Filing", f: (r) => link(r.url, "SEC") },
    ], fin.filings, { tall: true })}</details>`;
}
function drawSecCharts(fin) {
  const c = pal(), q = fin.quarters;
  plot($("#f-rev"), [
    { type: "bar", x: q.labels, y: q.revenue.map((v) => (ok(v) ? v / 1e9 : null)), name: "Revenue", marker: { color: c.series[0] },
      customdata: q.revenue.map((v) => money(v)), hovertemplate: "%{x}: %{customdata}<extra>Revenue</extra>" },
    { type: "bar", x: q.labels, y: q.net_income.map((v) => (ok(v) ? v / 1e9 : null)), name: "Net income", marker: { color: c.series[1] },
      customdata: q.net_income.map((v) => money(v)), hovertemplate: "%{x}: %{customdata}<extra>Net income</extra>" },
  ], layout(330, { barmode: "group", bargap: 0.3, bargroupgap: 0.08, hovermode: "closest", yaxis: yaxis({ tickprefix: "$", ticksuffix: "B", tickformat: ",.0f" }) }));
  const margin = q.revenue.map((r, i) => (ok(r) && ok(q.net_income[i]) && r ? q.net_income[i] / r : null));
  const fcf = q.revenue.map((r, i) => (ok(r) && ok(q.ocf[i]) && ok(q.capex[i]) && r ? (q.ocf[i] - q.capex[i]) / r : null));
  plot($("#f-margin"), [
    { x: q.labels, y: margin, name: "Net margin", mode: "lines+markers", line: { color: c.series[0], width: 2 }, marker: { size: 8 } },
    { x: q.labels, y: fcf, name: "Free-cash-flow margin", mode: "lines+markers", line: { color: c.series[1], width: 2 }, marker: { size: 8 } },
  ], layout(330, { yaxis: yaxis({ tickformat: ".0%" }), shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: 0, y1: 0, line: { color: c.axis, width: 1 } }] }));
}

async function finnhubStatements(sym) {
  const res = await FH.get("stock/financials-reported", { symbol: sym, freq: "annual" });
  const reports = (res.data || []).filter((x) => x.report).sort((a, b) => b.year - a.year).slice(0, 4);
  if (!reports.length) return `<div class="empty">Finnhub has no reported statements for ${esc(sym)}.</div>`;
  const section = (key, title) => {
    const base = reports[0].report[key] || [];
    if (!base.length) return "";
    const years = reports.map((r) => r.year);
    const rows = base.slice(0, 40).map((line) => ({ label: line.label || line.concept, unit: line.unit || "",
      vals: reports.map((r) => ((r.report[key] || []).find((x) => x.concept === line.concept) || {}).value) }));
    const fmt = (v, unit) => (!ok(v) ? "–" : /share/i.test(unit) ? num(v, 2) : money(v));
    return `<h3 style="margin-top:18px">${title}</h3>` + table([{ h: "Line item", cls: "wrap-text", f: (x) => esc(x.label) },
      ...years.map((y, k) => ({ h: `FY${y}`, r: 1, f: (x) => fmt(x.vals[k], x.unit) }))], rows, { tall: true });
  };
  return `<p class="caption">As reported to the SEC (via Finnhub, annual filings ${esc(reports[reports.length - 1].year)}–${esc(reports[0].year)}).
    ${link(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(sym)}&type=10-K`, "Filings on SEC EDGAR")}</p>`
    + section("ic", "Income statement") + section("bs", "Balance sheet") + section("cf", "Cash flow");
}
async function finnhubReco(sym) {
  const reco = (await FH.get("stock/recommendation", { symbol: sym })) || [];
  if (!reco.length) return "";
  const rows = [...reco].sort((a, b) => (a.period < b.period ? -1 : 1)).slice(-6);
  setTimeout(() => {
    const c = pal(), x = rows.map((r) => r.period.slice(0, 7));
    const parts = [["strongBuy", "Strong buy", c.good], ["buy", "Buy", "#8bc34a"], ["hold", "Hold", c.muted], ["sell", "Sell", "#f0a23b"], ["strongSell", "Strong sell", c.bad]];
    plot($("#reco-chart"), parts.map(([k, name, color]) => ({ type: "bar", x, y: rows.map((r) => r[k] || 0), name, marker: { color } })),
      layout(260, { barmode: "stack", hovermode: "x unified" }));
  });
  return `<div class="chart-title">Recommendation trends (Finnhub)</div><div class="chart" id="reco-chart"></div>`;
}

let factorData = null;
async function drawFactorModel(sym, r, model) {
  const el = $("#ff");
  if (!el) return;
  if (r.a === "c" || r.a === "i") { el.innerHTML = '<div class="empty">Factor models describe stock returns; they are not estimated for coins and indices.</div>'; return; }
  let hist;
  const title0 = $("#ff-title");
  try { hist = await priceHistory(sym); } catch (e) {
    if (title0) title0.insertAdjacentHTML("beforeend", fresh("french", pxSrc({ error: e.message })));
    el.innerHTML = errorBox(e.message, () => drawFactorModel(sym, r, F.model.values().next().value)); return;
  }
  const factors = factorData || (factorData = await load("factors.json"));
  const fb = fresh("french", pxSrc(hist)), title = $("#ff-title");
  if (title && !title.querySelector(".fresh")) title.insertAdjacentHTML("beforeend", fb);
  const stock = { dates: hist.dates, returns: Q.returns(hist.values) };
  const e = Q.factorRegression(stock, factors, model);
  const roll = Q.rollingExposures(stock, factors, model, { window: Math.min(Q.TD, Math.floor(e.n_obs / 2)) });
  const cols = Q.MODELS[model];
  const nonUS = r.m && !["US", "US ETFs"].includes(r.m);
  el.innerHTML = `
    <p class="caption">Daily excess returns on the ${esc(model)} factors from Kenneth French's library, ${esc(e.start)} to ${esc(e.end)} (${e.n_obs} days;
      the library lags 1-2 months). About two years of daily prices, loaded in your browser from ${esc(hist.source)}; they may not be adjusted for
      dividends, which lowers alpha by about the dividend yield. Newey-West (5-lag) t-statistics, computed in your browser with the same method as
      the Python models. |t| ≥ 2 is significant.</p>
    ${nonUS ? '<div class="note">These are US factors. For a non-US stock the loadings mix in currency and local-market effects, and markets that close before New York opens show muted same-day betas, so read them as approximate.</div>' : ""}
    <div class="grid g6">${kpi("Alpha / year", pct(e.alpha_annual), `t = ${num(e.alpha_t, 1)}${Math.abs(e.alpha_t) >= 2 ? " · significant" : ""}`, "Return not explained by the factors")}
      ${cols.map((f) => kpi(FACTOR[f], num(e.betas[f], 2), `t = ${num(e.t_stats[f], 1)}${Math.abs(e.t_stats[f]) >= 2 ? " · significant" : ""}`)).join("")}
      ${kpi("R²", num(e.r_squared, 2), `driven by ${esc(e.dominant_driver)}`)}</div>
    ${e.tilts.length ? `<p><b>Reading:</b> <span translate="no">${esc(e.tilts.map((x) => tr(x)).join(", "))}</span>.</p>` : ""}
    <div class="grid g2">
      <div><div class="chart-title">Factor loadings with 95% confidence intervals${fb}</div><div class="chart" id="f-coef"></div></div>
      <div><div class="chart-title">Where the annual return came from${fb}</div><div class="chart" id="f-waterfall"></div>
        <p class="caption">Annualised: risk-free rate + β × each factor's average premium + alpha.</p></div>
    </div>
    <div class="chart-title">Rolling betas (${roll.d.length ? Math.min(Q.TD, Math.floor(e.n_obs / 2)) : 0}-day window, monthly steps)${fb}</div><div class="chart" id="f-rolling"></div>`;
  const c = pal();
  const labels = cols.map((f) => FACTOR[f]);
  plot($("#f-coef"), [{ type: "scatter", mode: "markers", y: labels, x: cols.map((f) => e.betas[f]), name: "β",
    marker: { size: 11, color: cols.map((f) => (Math.abs(e.t_stats[f]) >= 2 ? c.up : c.muted)) },
    error_x: { type: "data", array: cols.map((f) => 1.96 * e.se[f]), color: c.ink2, thickness: 1.5, width: 6 },
    customdata: cols.map((f) => [e.t_stats[f], 1.96 * e.se[f]]), hovertemplate: "%{y}: %{x:.2f} ± %{customdata[1]:.2f} (t = %{customdata[0]:.1f})<extra></extra>" }],
  layout(300, { showlegend: false, hovermode: "closest", margin: { l: 8, r: 24, t: 16, b: 28 }, yaxis: yaxis({ autorange: "reversed", showgrid: false }),
    shapes: [0, 1].map((x0) => ({ type: "line", xref: "x", x0, x1: x0, yref: "paper", y0: 0, y1: 1, line: { color: x0 ? c.grid : c.axis, width: 1, dash: x0 ? "dot" : "solid" } })) }));
  const attr = e.return_attribution;
  const steps = [["Risk-free", attr.risk_free], ...cols.map((f) => [FACTOR[f].split(" ")[0], attr[f]]), ["Alpha", attr.alpha]];
  const total = steps.reduce((s, [, v]) => s + (v || 0), 0);
  plot($("#f-waterfall"), [{ type: "waterfall", x: [...steps.map((s) => s[0]), "Total"], y: [...steps.map((s) => s[1]), total],
    measure: [...steps.map(() => "relative"), "total"], increasing: { marker: { color: c.up } }, decreasing: { marker: { color: c.down } },
    totals: { marker: { color: c.ink2 } }, connector: { line: { color: c.axis, width: 1 } }, texttemplate: "%{y:+.1%}", textposition: "outside", cliponaxis: false,
    hovertemplate: "%{x}: %{y:+.2%}<extra></extra>" }], layout(300, { showlegend: false, hovermode: "closest", margin: { l: 8, r: 24, t: 24, b: 28 }, yaxis: yaxis({ tickformat: ".0%" }) }));
  plot($("#f-rolling"), cols.map((f, i) => ({ x: roll.d, y: roll[f], name: FACTOR[f], line: { color: c.series[i], width: 2 }, hovertemplate: "%{y:.2f}" })),
    layout(320, { xaxis: dateAxis(), shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: 0, y1: 0, line: { color: c.axis, width: 1 } }] }));
}

function watchlistResearchHtml(research, model) {
  const exps = research.exposures[model] || [];
  const cols = Q.MODELS[model];
  return `<h3 style="margin-top:12px">Deep-tier factor exposures (${esc(model)}, Python) ${mq("factor-model")}${fresh("deep-prices", "french")}</h3>${table([
      { h: "Ticker", f: (x) => routeLink("financials", x.ticker) },
      { h: "Alpha/yr", r: 1, f: (x) => pct(x.alpha_annual) }, { h: "Alpha t", r: 1, f: (x) => num(x.alpha_t, 1) },
      ...cols.map((f) => ({ h: FACTOR[f], r: 1, f: (x) => num(x.betas[f], 2) })),
      { h: "R²", r: 1, f: (x) => num(x.r_squared, 2) },
      { h: "Stock-specific variance", f: (x) => bar(100 * (x.variance_share?.idiosyncratic ?? NaN)) },
      { h: "Tilts", cls: "wrap-text", f: (x) => raw((x.tilts || []).map((y) => tr(y)).join(", ")) },
    ], exps)}
    <h3 style="margin-top:18px">Composite factor scores ${mq("deep-scores")}${fresh("deep-prices", "sec")}</h3>
    <p class="caption">Each metric is ranked across the deep tier (0 = worst, 100 = best) and averaged into pillars: Value (E/P, FCF/P, B/M, S/P),
      Quality (ROE, cash ROA, low leverage, low accruals), Momentum (12-1, 6-1).</p>
    ${table([
      { h: "Rank", r: 1, f: (s) => esc(s.rank ?? "–") }, { h: "Ticker", f: (s) => routeLink("financials", s.ticker) },
      { h: "Composite", f: (s) => bar(s.composite) }, { h: "Value", f: (s) => bar(s.value) }, { h: "Quality", f: (s) => bar(s.quality) },
      { h: "Momentum", f: (s) => bar(s.momentum) }, { h: "E/P", r: 1, f: (s) => pct(s.ep, 1, false) }, { h: "FCF/P", r: 1, f: (s) => pct(s.fcfp, 1, false) },
      { h: "B/M", r: 1, f: (s) => num(s.bm, 2) }, { h: "ROE", r: 1, f: (s) => pct(s.roe, 0, false) }, { h: "D/E", r: 1, f: (s) => num(s.de, 2) },
      { h: "Mom 12-1", r: 1, f: (s) => pct(s.m121, 0) },
    ], research.scores)}
    <h3 style="margin-top:18px">Academic strategy backtests ${mq("strategy-backtests")}${fresh("deep-prices", "french")}</h3>${table([
      { h: "Strategy", f: (s) => esc(s.strategy) }, { h: "Paper", cls: "clip", f: (s) => esc(s.paper) },
      { h: "CAGR", r: 1, f: (s) => pct(s.cagr, 1, false) }, { h: "Vol", r: 1, f: (s) => pct(s.vol, 1, false) },
      { h: "Sharpe", r: 1, f: (s) => num(s.sharpe, 2) }, { h: "Max drawdown", r: 1, f: (s) => pct(s.mdd, 1, false) },
      { h: "Turnover/yr", r: 1, f: (s) => num(s.turnover, 1) + "x" }, { h: "Carhart alpha", r: 1, f: (s) => pct(s.alpha) },
      { h: "Alpha t", r: 1, f: (s) => num(s.alpha_t, 1) },
    ], research.strategies)}<p class="caption">${esc(research.note)} Net of 5 bps per unit of turnover.</p>`;
}

// ====================================================================================================
// Router and shell
// ====================================================================================================
const ROUTES = { global: viewGlobal, markets: viewMarkets, stock: viewStock, financials: viewFinancials,
  compare: async (view, arg) => { await need("research"); return viewCompare(view, arg); },
  start: async (view, arg) => { await need("risk", "start"); return window.START.view(view, arg); },
  signals: async (view, arg) => { await need("signals"); return window.SIGNALS.view(view, arg); },
  model: async (view, arg) => { await need("risk", "evidence", "model"); return window.MODEL.view(view, arg); },
  "case-study": async (view, arg) => { await need("risk", "evidence"); return window.EVIDENCE.view(view, arg); },
  methodology: async (view, arg) => { await need("methodology"); return window.METHOD.view(view, arg); },
  status: async (view, arg) => { await need("trust"); return window.TRUST.status(view, arg); },
  changelog: async (view, arg) => { await need("trust"); return window.TRUST.changelog(view, arg); },
  "track-record": async (view, arg) => { await need("trust"); return window.TRUST.trackRecord(view, arg); },
  quantum: async (view, arg) => { await need("research", "quantum"); return window.QUANTUM.view(view, arg); },  // the portfolio lab uses research.js's correlation panel
  live: async (view, arg) => { await need("live"); return window.LIVE.view(view, arg); },
  pairs: async (view, arg) => { await need("pairs"); return window.PAIRS.view(view, arg); },
  portfolio: async (view, arg) => { await need("portfolio", "holdings"); return window.PORTFOLIO.view(view, arg); },
  credit: async (view, arg) => { await need("credit"); return window.CREDIT.view(view, arg); } };
const MOVED = { bot: "#/global", screener: "#/global", lab: "#/model", privacy: "privacy.html" };  // retired routes: old links land somewhere useful
// Each page's title and description (quant/web/export.py writes the same ones into the static entry pages
// /global/, /markets/, ... that search engines index). {sym} is the ticker or tickers in the address.
const ROUTE_META = {
  start: ["Today", "Tonight's risk forecast for 12 broad funds, the portfolio lab, market regimes, and search across 11,000 stocks, ETFs and coins."],
  signals: ["Chart signals", "Tonight's chart signals from seven popular methods, with each method's real results after costs beside the market."],
  model: ["Portfolio lab", "19 ways to share money between twelve broad funds, tested on years they had not seen, with the weights and forecast risk of 60/40, equal weight and the tested rule."],
  "case-study": ["Case study", "A forecasting and allocation test with rules fixed in advance: what was tried, what failed and what the site uses."],
  global: ["Global stock screener", "Screen about 11,000 stocks, ETFs and coins in 21 markets by trend, momentum, value, quality and forecast risk."],
  markets: ["Market overview", "The market regime, risk score and stance, the S&P 500 shaded by regime, FRED economic indicators and breaking news."],
  stock: ["Stock chart and signals", "{sym}: price chart with indicators, returns and risk, peer percentiles and the reason behind its signal."],
  financials: ["Financials and factor model", "{sym}: fundamentals, peers, financial statements and a Fama-French factor regression computed in your browser."],
  compare: ["Compare", "{sym} side by side: returns, risk, Sharpe and Sortino, factor exposures, margins and correlation."],
  quantum: ["Quantum computing for investors", "How quantum algorithms work, from zero, and what they could do for option pricing, risk and portfolios, next to the classical methods."],
  live: ["Live chart", "{sym}: a TradingView-style live chart with indicators, drawing tools and price alerts."],
  pairs: ["Pairs trading lab", "{sym}: a walk-forward pairs-trading backtest (distance or cointegration) against buy and hold."],
  portfolio: ["Portfolio tracker", "Log your holdings and see their live value, profit and loss, allocation, sector exposure and risk, saved only in your browser."],
  credit: ["Credit analysis", "Korean companies' OpenDART statements turned into leverage, interest cover, EBITDA margin and debt / EBITDA, an indicative grade and a five-year trend."],
  methodology: ["Methodology", "How every score, signal and metric on the site is calculated, with the formula, the inputs, the limits and the code."],
  status: ["Data status", "What the nightly job loaded, from where, how fresh it is, and what its data-quality checks found."],
  "track-record": ["Signal track record", "How the positive / neutral / negative signal labels did over the next 5, 20 and 60 trading days, from an append-only log."],
  changelog: ["Changelog", "Every feature and fix, from the repository's commit messages, with methodology changes highlighted."],
};
function setRouteMeta(route, arg) {
  const [title, desc] = ROUTE_META[route] || ROUTE_META.global;
  const sym = arg ? String(arg).split(",").join(", ") : "";
  const name = tr(title);
  document.title = `${sym && route !== "methodology" && route !== "quantum" ? `${sym} · ` : ""}${name} · Free Quant Platform`;
  const meta = document.querySelector('meta[name="description"]');
  if (meta) meta.setAttribute("content", tr(desc).replace("{sym}", sym || tr("Any ticker")));
}
/** On a static entry page (/markets/ and so on, which have no hash yet) the route comes from the path. */
function routeFromPath() {
  const m = location.pathname.match(/\/([a-z-]+)\/(?:index\.html)?$/);
  return m && ROUTES[m[1]] ? `#/${m[1]}` : "";
}
// --- page state in the URL (util.js parseHash / buildHash): a copied link reproduces the view --------
const NOW = { route: "start", params: {} };
/** The "?key=value" state of the link that opened this page. */
const pageParams = () => NOW.params;
/** Write a view's state into the address bar (no reload, no history entry). Ignored when the visitor has
 * already moved to another route, so a slow page can't overwrite the next page's link. */
function setPageParams(route, params, arg) {
  if ((Util.parseHash(location.hash || routeFromPath()).route || "start") !== route && !(route === "start" && !location.hash.replace(/^#\/?/, ""))) return;
  NOW.params = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v === undefined || v === null ? "" : String(v)]).filter(([, v]) => v !== ""));
  const h = Util.buildHash(route, arg, params);
  if (h !== location.hash) history.replaceState(null, "", h);
}
/** Indicator chips from a link (?ind=sma,rsi; "none" = all off); a link never changes the visitor's saved choice. */
function indicatorsFromUrl(p) {
  if (p.ind === undefined) return;
  const known = new Set(["volume", "csig", ...Q.INDICATORS.map((i) => i.id)]);
  S_IND.clear();
  Util.listParam(p.ind).filter((id) => known.has(id)).forEach((id) => S_IND.add(id));
}
const indicatorsParam = () => [...S_IND].join(",") || "none";
function setOne(set, value) { set.clear(); set.add(value); }
let cleanup = null;
window.onRouteCleanup = (fn) => { cleanup = fn; };

async function render() {
  const parsed = Util.parseHash(location.hash || routeFromPath()), name = parsed.route || "start", arg = parsed.arg;
  if (parsed.rejected) toast("Part of this link wasn't valid (only tickers, numbers and the page's own settings are accepted), so it was ignored.");
  if (MOVED[name]) { location.replace(MOVED[name]); return; }
  const route = ROUTES[name] ? name : "start";
  Object.assign(NOW, { route, params: parsed.params });
  shareIndicators = () => {};
  setRouteMeta(route, arg);
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  closeDrawer();
  await dataStatus();
  pageSources = PAGE_SOURCES[route] === undefined ? null : PAGE_SOURCES[route];
  markNav(route);
  const view = $("#view");
  if (NOW.shown !== `${route}/${arg || ""}`) window.scrollTo(0, 0);  // a new page starts at its top; redrawing the same one stays put
  NOW.shown = `${route}/${arg || ""}`;
  view.innerHTML = '<div class="loading">Loading…</div>';
  try {
    await ROUTES[route](view, arg);
  } catch (e) {
    console.error(e);
    view.innerHTML = `<h1>Data not available</h1>${e.dataPath
      ? `<div class="unavail"><span class="state red">missing</span> <code>data/${esc(e.dataPath)}</code> isn't in the published site (${esc(e.message)}),
          so this page shows nothing rather than a partial chart. <a href="#/status">Data status</a> shows which nightly source or export step failed.</div>`
      : errorBox(e.dataPath ? "Part of tonight's data couldn't be loaded." : `This page couldn't load: ${e.message}`)}
      <p class="soft">The site is refreshed once a day; if this persists, the latest export may not have been published.</p>`;
  }
}

/** Copy the address (the view's state included) to the clipboard, with a fallback for older browsers. */
async function copyLink() {
  const url = location.href;
  let done = false;
  try { await navigator.clipboard.writeText(url); done = true; } catch (e) {
    const ta = Object.assign(document.createElement("textarea"), { value: url });
    document.body.appendChild(ta); ta.select();
    try { done = document.execCommand("copy"); } catch (e2) { done = false; }
    ta.remove();
  }
  toast(done ? "Link copied: it opens this exact view." : `Copy this link: ${url}`);
}
function toast(text) {
  let t = $("#toast");
  if (!t) { t = Object.assign(document.createElement("div"), { id: "toast", className: "toast" }); t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = tr(text); t.classList.add("show");
  clearTimeout(t.timer); t.timer = setTimeout(() => t.classList.remove("show"), 3200);
}

function settingsDialog() {
  const back = $("#settings-back"), input = $("#fh-key"), status = $("#fh-status"), remember = $("#fh-remember");
  const where = () => (FH.remembered() ? "saved on this device until you remove it" : "kept until you close this tab");
  const open = () => {
    input.value = FH.key(); remember.checked = FH.remembered();
    status.textContent = FH.key() ? `A key is ${where()}.` : "No key saved.";
    back.classList.add("open"); input.focus();
  };
  const close = () => back.classList.remove("open");
  $("#settings").addEventListener("click", open);
  $("#settings-close").addEventListener("click", close);
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  $("#fh-remove").addEventListener("click", () => { FH.forget(); input.value = ""; remember.checked = false; status.textContent = "Key removed from this browser."; });
  remember.addEventListener("change", () => { if (FH.key()) { FH.save(FH.key(), remember.checked); status.textContent = `The key is ${where()}.`; } });
  $("#fh-save").addEventListener("click", async () => {
    const key = input.value.trim();
    if (!key) { status.textContent = "Paste a key first."; return; }
    FH.save(key, remember.checked);
    status.textContent = "Testing…";
    try {
      const q = await FH.get("quote", { symbol: "AAPL" });
      status.textContent = q && q.c ? `Works: AAPL ${q.c}. The key is ${where()}.` : `The test quote came back empty. The key is ${where()}.`;
    } catch (e) { status.textContent = `${e.message}. The key is ${where()}; remove it if it's wrong.`; }
  });
}

/** The menu: which page is open, and the group it belongs to. */
function markNav(route) {
  document.querySelectorAll("nav.tabs a[data-route]").forEach((a) => {
    const on = a.dataset.route === route;
    a.classList.toggle("on", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  document.querySelectorAll("nav.tabs .menu").forEach((m) => m.classList.toggle("on", !!m.querySelector("a.on")));
}
/** Group menus open on click, close on Escape, an outside click, focus leaving them, or a choice. */
function bindNav() {
  const nav = $("#nav"), btn = $("#menu"), menus = [...nav.querySelectorAll(".menu")];
  const set = (m, open) => { m.classList.toggle("open", open); m.querySelector("button").setAttribute("aria-expanded", String(open)); m.querySelector(".menu-list").hidden = !open; };
  const closeAll = (but) => menus.forEach((m) => { if (m !== but) set(m, false); });
  const drawer = (open) => { nav.classList.toggle("open", open); btn.setAttribute("aria-expanded", String(open)); if (!open) closeAll(); };
  menus.forEach((m) => {
    m.querySelector("button").addEventListener("click", () => { closeAll(m); set(m, !m.classList.contains("open")); });
    m.addEventListener("focusout", (e) => { if (e.relatedTarget && !m.contains(e.relatedTarget)) set(m, false); });
  });
  btn.addEventListener("click", () => drawer(!nav.classList.contains("open")));
  nav.addEventListener("click", (e) => { if (e.target.closest("a")) drawer(false); });
  document.addEventListener("click", (e) => { if (!e.target.closest(".menu")) closeAll(); if (!e.target.closest("header.top")) drawer(false); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const open = menus.find((m) => m.classList.contains("open"));
    if (open) { set(open, false); open.querySelector("button").focus(); } else if (nav.classList.contains("open")) { drawer(false); btn.focus(); }
  });
}

async function shell() {
  bindNav();
  try {
    const meta = await load("meta.json");
    const updated = new Date(meta.generated_at);
    $("#asof").textContent = `Prices ${meta.prices_as_of} · updated ${updated.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  } catch (e) { /* the page shows its own error */ }
  $("#hsearch").innerHTML = searchBox("Search ticker or company");
  bindSearch($("#hsearch"), (sym) => { location.hash = `#/stock/${encodeURIComponent(sym)}`; });
  settingsDialog();
  $("#share").addEventListener("click", copyLink);
  $("#theme").addEventListener("click", () => {
    const next = isDark() ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem(NS + "theme", next); } catch (e) { /* ignore */ }
    render();
  });
  window.addEventListener("hashchange", render);
  watchPanels();
  // Price alerts are checked on every page while the tab is open; their code comes with live.js.
  if ((store.get("alerts", []) || []).some((a) => a && a.state === "armed")) need("live").catch(() => {});
  render();
}
// Deferred scripts (quant.js, app.js, live.js) all run before DOMContentLoaded, so every route exists by then.
if (document.readyState === "complete") shell(); else window.addEventListener("DOMContentLoaded", shell);
