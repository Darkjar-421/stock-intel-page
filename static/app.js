const $ = id => document.getElementById(id);
const PILLARS = {fundamentals: "Fundamentals", news: "News", macro: "Economy", smart_money: "Smart money", congress: "Congress"};
const ICON = {Buy: "▲", Watch: "●", Sell: "▼", "No rating": "?"};
const TICKER = /^[A-Z][A-Z0-9.\-]{0,9}$/;

// Headlines and filer names come from third parties, so text only ever goes in through append().
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in n ? n[k] = v : n.setAttribute(k, v);
  n.append(...kids.flat().filter(k => k != null));
  return n;
}
const fill = (id, ...kids) => $(id).replaceChildren(...kids.flat().filter(k => k != null));  // replaceChildren alone would print "null"
const usd = v => v == null ? "Data unavailable" : v.toLocaleString("en-US", {style: "currency", currency: "USD"});
const when = s => new Date(s).toLocaleString([], {dateStyle: "medium", timeStyle: "short"});
const compact = v => "$" + v.toLocaleString("en-US", {notation: "compact", maximumFractionDigits: 1});
const day = s => new Date(s + "T12:00:00").toLocaleDateString([], {month: "short", day: "numeric", year: "numeric"});
const list = items => el("ul", {}, items.map(t => el("li", {}, t)));
const none = (text = "Data unavailable") => el("p", {className: "gap"}, ...[text].flat());
const gapsOf = gaps => gaps.map(g => none("Gap: " + g));

/* Where the data comes from: the local server, or the locked file on the GitHub page */

let status = {}, heads = [], reports = [], runToken = "";

const server = {
  async api(path, opts) {
    const r = await fetch("api" + path, opts);
    if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).detail?.toString() || r.statusText), {code: r.status});
    return r.json();
  },
  async load() {
    [status, heads, reports] = await Promise.all(["/status", "/briefings", "/scans"].map(p => this.api(p)));
  },
  briefing(id) { return this.api("/briefings/" + id); },
  symbols() { return this.api("/symbols"); },
  async file() { return null; },
  async send(path, method, body) {
    if (status.token_required && !runToken) runToken = prompt("Run token") || "";
    const headers = {"X-Stock-Intel": "1", "X-Run-Token": runToken, "Content-Type": "application/json"};
    try { return await this.api(path, {method, headers, body: body && JSON.stringify(body)}); } catch (e) {
      if (e.code === 401) runToken = "";
      throw e;
    }
  },
  async act(verb, ticker) {
    if (verb === "Run") await this.send("/runs", "POST");
    if (verb === "Report") await this.send("/scans", "POST", {ticker});
    if (verb === "Add") await this.send("/watchlist", "POST", {ticker});
    if (verb === "Remove") await this.send("/watchlist/" + ticker, "DELETE");
    await refresh();
    if (verb === "Add" || verb === "Remove") say(`${ticker} ${verb === "Add" ? "added to" : "removed from"} the watchlist. This takes effect in the next briefing.`);
  },
};

// Everything on the GitHub page is read from its own locked files. It never sends anything, so a search needs no account or token.
const github = {
  passcode: null, iv: null, checked: 0, keys: {}, files: {}, versions: {},
  async key(file) {  // slow on purpose, so kept for the other files, which share the salt
    return this.keys[file.salt] ??= (async () => {
      const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(this.passcode), "PBKDF2", false, ["deriveKey"]);
      return crypto.subtle.deriveKey({name: "PBKDF2", hash: "SHA-256", salt: bytes(file.salt), iterations: file.iterations},
        base, {name: "AES-GCM", length: 256}, false, ["decrypt"]);
    })();
  },
  async open(name, iv) {  // null when the file is still the one we have
    const want = this.versions[name];
    if (!want || want === iv) return null;
    const get = async cache => {
      const r = await fetch(`${name}.json?v=${encodeURIComponent(want)}`, {cache});
      if (!r.ok) throw new Error(`The page answered with error ${r.status}`);
      return r.json();
    };
    let file = await get("force-cache");  // the address names the version, so a copy on this phone is as good
    if (file.iv !== want) file = await get("reload");
    if (file.iv !== want) throw new Error("the page is being updated. Try again in a minute.");
    const plain = await crypto.subtle.decrypt({name: "AES-GCM", iv: bytes(file.iv)}, await this.key(file), bytes(file.data));
    const text = await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
    return {iv: file.iv, data: JSON.parse(text)};
  },
  async load() {
    const r = await fetch("versions.json", {cache: "no-cache"});
    if (!r.ok) throw new Error(`The page answered with error ${r.status}`);
    this.versions = await r.json();
    const got = await this.open("data", this.iv);
    this.checked = Date.now();
    if (!got) return;
    ({status, reports, briefings: heads} = got.data);
    this.iv = got.iv;
  },
  async briefing(id) { return heads.find(b => id === "latest" || b.run_id === id); },
  async symbols() { return (await fetch(`symbols.json?v=${this.versions.symbols}`, {cache: "force-cache"})).json(); },
  async file(name) {  // the stocks and news files, opened when first needed
    const got = await this.open(name, this.files[name]?.iv);
    if (got) this.files[name] = got;
    return this.files[name]?.data ?? null;
  },
};
const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const source = document.documentElement.dataset.mode === "github" ? github : server;

const say = (...parts) => fill("message", ...parts);
const fail = e => say(`That did not work: ${e.message}`);
const act = (verb, ticker) => { if ($("panel").open) closePanel(); scrollTo(0, 0); return source.act(verb, ticker).catch(fail); };
function button(text, onclick, className = "") { return el("button", {type: "button", className, onclick}, ...[text].flat()); }

/* Shared pieces */

// Claude's own words. It copies dates from the evidence, such as 2027-02-04
const words = s => s.replace(/\b20\d\d-\d\d-\d\d\b/g, d => day(d));
const takeOf = t => market?.view?.takes[Object.keys(market.view.takes).find(k => same(k) === same(t))];
const LEAN = {more_positive: ["Buy", "▲ Claude is more positive"], more_careful: ["Watch", "! Claude is more careful"]};
const leaning = x => LEAN[x?.lean] ? el("span", {className: `pill ${LEAN[x.lean][0]}`}, LEAN[x.lean][1]) : null;
const cited = all => el("ul", {className: "stories"}, all.map(s => el("li", {}, link(s.title, s.url), el("span", {className: "sub"}, `${s.publisher}, ${day(s.date)}`))));
// A row with a colored mark, a title and the start of the text. A tap shows all of it
const opener = ([colour, icon, meaning], title, text, ...rest) => el("details", {className: "opener"}, el("summary", {}, el("i", {className: colour, role: "img", ariaLabel: meaning}, icon),
  el("span", {}, el("b", {}, title), el("span", {className: "start"}, text))), el("div", {}, ...rest));
const spark = text => el("span", {className: "kicker"}, el("span", {ariaHidden: "true"}, "✦ "), text);

// A star adds a stock to My stocks or takes it off. All stars for a stock change together
function star(t, words = false) {
  if (source === server) return null;
  const b = button("", () => mine.flip(t), words ? "" : "star");
  b.dataset.star = t;
  if (words) b.dataset.words = "yes"; else b.ariaLabel = `${t} in My stocks`;
  return paint(b);
}
function paint(b) {
  const on = mine.has(b.dataset.star);
  if (b.dataset.words) b.textContent = on ? "★ Remove from My stocks" : "☆ Add to My stocks";
  else { b.textContent = on ? "★" : "☆"; b.ariaPressed = String(on); }
  return b;
}
// Company names as the SEC files them are often in capitals, with a state at the end. For display only
const neat = (name, ticker) => (name || "").replace(/\s*\/[A-Z ]{2,}\/?$/, "").replace(/[A-Z][A-Z'’]{3,}/g, w => w === ticker ? w : w[0] + w.slice(1).toLowerCase()).replace(/\bINC\b/g, "Inc");
const fold = (title, note, ...kids) => el("details", {}, el("summary", {}, el("span", {}, title), el("span", {className: "note"}, note)), el("div", {}, ...kids));
const mark = k => el("span", {className: `pill ${k}`}, el("span", {ariaHidden: "true"}, ICON[k]), k);
// A ticker to tap, with its rating when there is one
const tag = t => { const r = entryOf(t); return button([t, r && r.rating !== "No rating" ? el("span", {className: `dot ${r.rating}`, title: r.rating}, ICON[r.rating]) : null, mine.has(t) ? el("span", {className: "dot Watch", title: "In My stocks"}, "★") : null], () => lookup(t), "tick"); };
const tick = t => el("span", {className: "tickbox"}, button(t, () => lookup(t), "tick"), star(t));

const toastBox = el("div", {id: "toast", role: "status"});
let toastTimer;
function toast(text, undo) {
  ($("panel").open ? $("panel") : document.body).append(toastBox);  // an open report blocks everything outside it
  const hide = () => toastBox.replaceChildren();
  toastBox.replaceChildren(el("span", {}, text), ...undo ? [button("Undo", () => { undo(); hide(); })] : []);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, 7000);
}

// Below the 200-day average the levels are a price to wait for, not one to buy at
function zone(r) {
  const l = r.levels;
  if (l.entry_low == null) return ["Entry zone", "Data unavailable", "Needs 200 days of prices"];
  if (r.price < l.entry_low) return ["Wait for a move above", usd(l.entry_low), "Its 200-day average"];
  return ["Entry zone", `${usd(l.entry_low)} to ${usd(l.entry_high)}`, `Risk trigger ${usd(l.risk_trigger)}`];
}

const rating = (r, score) => el("span", {className: `pill ${r.rating}`}, el("span", {ariaHidden: "true"}, ICON[r.rating]),
  r.rating + (score && r.rating !== "No rating" ? ` ${r.composite.toFixed(1)}` : ""));

function bar(score, colour = "") {
  const fill = el("i", {className: colour});
  fill.style.width = `${score ?? 0}%`;
  return el("div", {className: "bar", ariaHidden: "true"}, fill);
}

function cite(e) {
  const label = [e.source, e.as_of].filter(Boolean).join(", ");
  return /^https?:\/\//.test(e.url || "") ? el("a", {href: e.url, target: "_blank", rel: "noopener noreferrer"}, label) : label;
}

function change(r) {
  if (r.change_pct == null) return null;
  return el("span", {className: "num " + (r.change_pct < 0 ? "down" : "up")}, `${r.change_pct > 0 ? "+" : ""}${r.change_pct.toFixed(2)}%`);
}

function daysTo(date) {
  const n = Math.round((new Date(date + "T12:00:00") - new Date().setHours(12, 0, 0, 0)) / 864e5);
  return n < 0 ? null : n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
}

function earnings(r) {
  if (!r.earnings) return ["Data unavailable"];
  return [day(r.earnings.date), el("span", {className: "sub"}, [daysTo(r.earnings.date), r.earnings.when, "unconfirmed"].filter(Boolean).join(", "))];
}

const dealRow = (d, withTicker) => el("li", {}, el("span", {}, withTicker ? el("b", {}, d.ticker + " ") : null, d.title),
  el("span", {}, d.value || "Value not found"),
  el("span", {className: "sub"}, `${d.status[0].toUpperCase()}${d.status.slice(1)}, `, cite({source: d.source, as_of: day(d.date), url: d.url})));

/* Extras from other projects' files. Shown for information, never scored */

const NOT_SCORED = "For information only. Not part of the score.";
const link = (text, url) => cite({source: text, url});

function memberRow(t, ticker) {
  const what = `${t.count > 1 ? t.count + " " : ""}${t.options ? "option " : ""}${t.action.toLowerCase()}${t.count > 1 ? "s" : ""}`;
  const size = t.low == null ? "amount not given" : t.high == null ? `over ${dollars(t.low)}` : `${dollars(t.low)} to ${dollars(t.high)}`;
  const account = t.account && (t.account === "several" ? "several accounts, " : `${t.account}${t.account === "joint" ? "" : "'s"} account, `);
  return el("li", {},
    el("span", {}, ticker ? el("b", {}, ticker + " ") : null, `${t.name} (${[[t.party, t.state].filter(Boolean).join("-"), t.chamber].filter(Boolean).join(", ")})`),
    el("span", {className: t.action === "Purchase" ? "up" : "down"}, t.action === "Purchase" ? "▲ Bought" : "▼ Sold"),
    el("span", {className: "sub"}, `${capital(what)}, ${size}`),
    el("span", {className: "sub"}, capital(`${account || ""}traded ${span(t.first_traded, t.last_traded)}, `), link(`filed ${day(t.filed)}`, t.url), t.days > 45 ? `, ${t.first_traded === t.last_traded ? "" : "up to "}${t.days} days later (late)` : ""));
}
const capital = s => s[0].toUpperCase() + s.slice(1);
const span = (a, b) => a === b ? day(a) : `${day(a)} to ${day(b)}`;
const dollars = v => "$" + v.toLocaleString("en-US");

function congressBlock(r) {
  if (r.congress_trades == null && !r.congress_note) return null;  // saved before this existed
  if (r.congress_trades == null) return fold("Congress trades", "No data", none(`Data unavailable. ${r.congress_note}`));
  const said = r.congress_note?.match(/^(\d+) purchases? and (\d+) sales?/), sum = k => r.congress_trades.filter(t => (t.action === "Purchase") === k).reduce((n, t) => n + t.count, 0);
  return fold("Congress trades, past 180 days", r.congress_trades.length ? `${said ? said[1] : sum(true)} bought, ${said ? said[2] : sum(false)} sold` : "None found",
    r.congress_trades.length ? el("ul", {className: "items"}, r.congress_trades.map(t => memberRow(t))) : none("None found."),
    r.congress_note ? none(r.congress_note) : null, none("Compiled by Congress Trading Monitor from official filings. Some option trades and scanned forms can be missing."));
}

function fundBlock(r) {
  const f = r.fund_counts;
  if (!f && !r.fund_note) return null;
  if (!f) return fold("Big funds", "No data", none(r.fund_note.startsWith("Not among") ? r.fund_note : `Data unavailable. ${r.fund_note}`));
  return fold("Big funds", f.opened == null ? `${f.holding} hold it` : `${f.opened} bought in, ${f.exited} sold out`, el("p", {}, `${f.holding} large funds held it on ${day(f.period)}. ` + (f.opened == null
    ? "Changes in the quarter: Data unavailable, because of a split or a new listing."
    : `In that quarter ${f.opened} bought in, ${f.added} added, ${f.trimmed} trimmed and ${f.exited} sold out.`)),
    none(["Source: ", link("HoldingsIntel", f.url), ", from 13F filings (CC BY 4.0)."]));
}

function analystBlock(r) {
  const a = r.analysts;
  if (!a && !r.analyst_note) return null;  // saved before this existed
  if (!a) return fold("Wall Street analysts", "No data", none(r.analyst_note.startsWith("This source") ? r.analyst_note : `Data unavailable. ${r.analyst_note}`));
  const groups = [["Buy", a.strong_buy + a.buy], ["Hold", a.hold], ["Sell", a.sell + a.strong_sell]], all = groups.reduce((n, g) => n + g[1], 0);
  return fold("Wall Street analysts", `${groups[0][1]} of ${all} say Buy`, el("div", {className: "pbars"}, groups.map(([label, n]) =>
      el("div", {}, el("span", {}, label), bar(100 * n / all), el("span", {className: "num"}, n)))),
    el("p", {className: "after"}, `${all} analyst${all === 1 ? "" : "s"}. Strong Buy: ${a.strong_buy}. Strong Sell: ${a.strong_sell}. Both are included above.`),
    none(["Analysts rate far more stocks Buy than Sell. Source: ", link("deanfi-data", a.url), `, from Finnhub, ${new Date(a.period + "T12:00:00").toLocaleDateString("en-US", {month: "long", year: "numeric"})}.`]));
}

/* Price chart. The library and the prices load with the first report opened */

const RANGES = {"1M": 1, "3M": 3, "6M": 6, "1Y": 12};
let range = "6M", library;
let charts, chartsFor;
function chartFile() {  // once for each morning's scan
  if (!charts || chartsFor !== market?.created_at) {
    chartsFor = market?.created_at;
    charts = source.file("charts").catch(e => { charts = null; throw e; });
  }
  return charts;
}
const chartLibrary = () => library ??= new Promise((done, fail) => {
  document.head.append(el("script", {src: "static/vendor/lightweight-charts.js?v=5.4.0", onload: () => done(window.LightweightCharts), onerror: () => { library = null; fail(new Error("the chart could not be loaded")); }}));
});

function chartBlock(t) {
  if (source === server) return null;
  const box = el("div", {className: "chart", role: "img"}), said = el("p", {className: "said"}, "Loading…"), pick = el("div");
  let chart, series, points;
  const show = (at, price, from) => {
    const pct = from ? 100 * (price / from - 1) : null;
    said.replaceChildren(...[el("b", {className: "num"}, usd(price)), " ", from ? move(pct) : null, el("span", {className: "sub"}, at)].filter(Boolean));
  };
  const draw = k => {
    range = k;
    pick.replaceChildren(filters(Object.fromEntries(Object.keys(RANGES).map(x => [x, x])), k, draw));
    const start = new Date(points.at(-1).time + "T12:00:00Z");
    start.setUTCMonth(start.getUTCMonth() - RANGES[k]);
    const rows = points.filter(p => p.time >= start.toISOString().slice(0, 10)), prices = rows.map(p => p.value);
    const since = points[0].time > start.toISOString().slice(0, 10) ? "since its first price here" : `over ${{"1M": "1 month", "3M": "3 months", "6M": "6 months", "1Y": "1 year"}[k]}`;
    const rest = () => show(`${since}, to ${day(rows.at(-1).time)}`, prices.at(-1), prices[0]);
    series.setData(rows);
    chart.timeScale().fitContent();
    chart.hover = p => { const x = p.time && p.seriesData.get(series); if (x) show(`on ${day(p.time)}`, x.value); else rest(); };
    box.ariaLabel = `Daily closing prices of ${t} ${since}: from ${usd(prices[0])} to ${usd(prices.at(-1))}, lowest ${usd(Math.min(...prices))}, highest ${usd(Math.max(...prices))}`;
    ends.textContent = `Lowest close ${usd(Math.min(...prices))}, highest ${usd(Math.max(...prices))} in this period.`;
    rest();
  };
  const ends = none("");
  (async () => {
    const x = entryOf(t), f = x?.smaller ? await source.file(`smaller-${x.part}`) : await chartFile(), key = f && Object.keys(f.closes).find(x => same(x) === same(t));
    if (!key) return said.replaceChildren("Data unavailable. There is no price history for this one.");
    const [first, ...closes] = f.closes[key];
    points = closes.map((value, i) => ({time: f.dates[first + i], value})).filter(p => p.value != null);
    const L = await chartLibrary();
    if (!box.isConnected) return;  // closed while loading
    chart = L.createChart(box, {autoSize: true, handleScroll: false, handleScale: false,
      layout: {background: {color: "transparent"}, textColor: "#94a3b8", fontSize: 12, attributionLogo: false},  // credited in words below
      grid: {vertLines: {visible: false}, horzLines: {color: "#1e293b"}}, rightPriceScale: {borderVisible: false}, timeScale: {borderVisible: false},
      crosshair: {horzLine: {visible: false, labelVisible: false}, vertLine: {color: "#64748b", labelVisible: false}},
      localization: {priceFormatter: v => v.toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 2})}});
    series = chart.addSeries(L.AreaSeries, {lineColor: "#38bdf8", topColor: "rgba(56, 189, 248, .22)", bottomColor: "rgba(56, 189, 248, 0)", lineWidth: 2, priceLineVisible: false, lastValueVisible: false});
    chart.subscribeCrosshairMove(p => chart.hover?.(p));
    let down = 0;  // a tap on a phone: the library swallows its click, and a swipe is for scrolling the report
    box.addEventListener("pointerdown", e => { down = e.clientX + e.clientY; }, true);
    box.addEventListener("pointerup", e => {
      if (Math.abs(e.clientX + e.clientY - down) > 10) return;
      const time = chart.timeScale().coordinateToTime(e.clientX - box.getBoundingClientRect().left), x = points.find(p => p.time === time);
      if (x) setTimeout(() => { chart.setCrosshairPosition(x.value, time, series); show(`on ${day(time)}`, x.value); }, 30);
    }, true);
    draw(range);
    chartNow = chart;
  })().catch(e => said.replaceChildren(`Data unavailable: ${e.message}`));
  return el("section", {}, el("h3", {}, "Price chart"), said, box, pick, ends,
    none(["Tap the chart for a day's price. Daily closing prices from Yahoo Finance, adjusted for splits but not dividends. Charts by ", link("TradingView", "https://www.tradingview.com/"), " Lightweight Charts™, © 2025 TradingView, Inc."]));
}
let chartNow = null;
const dropChart = () => { chartNow?.remove(); chartNow = null; };

const RADAR = {clusters: "Insiders", breakouts: "Breaking out", fund_buys: "Funds"};
function radar(b, pick = "clusters") {
  const r = b.radar;
  if (!r) return fill("radar", el("section", {className: "card"}, head("Market radar"), el("p", {}, "This fills in with the next briefing.")));
  // The rating sits beside each find, because a signal on its own says little
  const find = (x, value, ...rest) => { const e = entryOf(x.ticker); return el("li", {}, el("span", {}, tick(x.ticker), " " + neat(x.company, x.ticker)), el("span", {className: "rated"}, value, e ? rating(e, true) : null), ...rest); };
  const [title, text, row, note] = {
    clusters: ["Insiders buying together", "Three or more executives or directors bought within 30 days. Each one is confirmed in the SEC filings.", c =>
      find(c, el("span", {className: "num"}, (c.complete ? "" : "over ") + compact(c.value)),
        el("span", {className: "sub"}, `${c.insiders} insiders, ${span(c.first, c.last)}, `, link(`newest filed ${day(c.filed)}`, c.url))),
      "Some buys can be part of a share offering, not the open market." + (r.unread ? ` ${r.unread} more could not be checked with the SEC and are left out.` : "")],
    breakouts: ["Breaking out", "Closed within 2% of its highest close in a year, on above-average volume, and stronger than at least 80% of US stocks. $2 billion and up.", x =>
      find(x, el("span", {className: "num"}, usd(x.price)),
        el("span", {className: "sub"}, `${x.below_high < 0.05 ? "At its highest close" : x.below_high.toFixed(1) + "% below its highest close"}, ${x.volume.toFixed(1)}x usual volume, stronger than ${x.strength}% of stocks`),
        el("span", {className: "sub"}, x.industry ? x.industry + ", " : "", link(`Stock Screener, ${day(x.as_of)} close`, x.url)))],
    fund_buys: ["Funds are buying in", "Stocks that the most active funds newly bought last quarter, after taking off the funds that sold out.", x =>
      find(x, el("span", {className: "up"}, `▲ ${x.opened} bought in`),
        el("span", {className: "sub"}, `${x.exited} sold out, ${x.holding} hold it, `, link(`HoldingsIntel, ${day(x.period)}`, x.url))),
      "13F filings show a quarter's end, so these can be months old. Data by HoldingsIntel, CC BY 4.0."]}[pick];
  fill("radar", filters(RADAR, pick, k => radar(b, k)), el("section", {className: "card"}, head(title), none(text),
    !r[pick] ? el("p", {}, "Data unavailable.") : r[pick].length ? el("ul", {className: "items"}, r[pick].map(row)) : el("p", {}, "None found."),
    r.gaps[pick] ? none(r.gaps[pick]) : null, note ? none(note) : null, none("The signals here are for information only and are not part of the score. The rating beside a stock is its own score.")));
  radarNow = () => radar(b, pick);
}
let radarNow = null;

function filters(names, pick, onpick) {
  return el("div", {className: "filters"}, Object.entries(names).map(([k, label]) =>
    el("button", {type: "button", ariaPressed: String(k === pick), onclick: () => onpick(k)}, label)));
}
const head = (title, ...rest) => el("div", {className: "head"}, el("h2", {}, title), ...rest);

/* Claude's view of the day */

const MOOD = {upbeat: ["Buy", "▲ Upbeat"], mixed: ["Watch", "● Mixed"], nervous: ["Sell", "▼ Nervous"], quiet: ["", "Quiet"]}, TONE = {good: ["Buy", "▲", "Good for stocks"], bad: ["Sell", "▼", "Bad for stocks"], mixed: ["Watch", "●", "Mixed for stocks"]};
function view() {
  const v = market?.view, d = v?.day;
  if (!market) return fill("view", );
  if (!d) return fill("view", spark("Claude's view"), el("p", {}, "Data unavailable. Claude writes this with the morning and after-close reports."));
  fill("view", el("div", {className: "head"}, spark("Claude's view"), el("span", {className: `pill ${MOOD[d.mood][0]}`}, MOOD[d.mood][1])),
    el("h2", {}, words(d.headline)), el("p", {className: "lead"}, words(d.summary)),
    el("div", {className: "rows"}, d.points.map(p => opener(TONE[p.tone], words(p.title), words(p.text), p.tickers.length ? el("span", {className: "tags"}, p.tickers.map(tag)) : null, cited(p.stories)))),
    d.watch.length ? el("div", {className: "look"}, el("h3", {}, "Look out for"), list(d.watch.map(words))) : null,
    none(`Written by Claude ${when(v.at)} from ${d.read} headlines, not the full stories. Not advice.`));
}

/* My sectors: groups of stocks from config.yaml */

let fieldPick = null;
const averages = g => [["Latest day", g.day], ["Past month", g.month]].filter(([, v]) => v != null);
function fields() {
  const all = (market?.sectors || []).filter(g => g.stocks.length);
  if (!all.length) return ["fields", "field"].forEach(id => fill(id, ));
  const go = name => { fieldPick = name; fields(); tab("stocks"); $("field").scrollIntoView(); };
  fill("fields", head("My sectors"), el("div", {className: "rows"}, all.map(g => {
    const x = market.view?.sectors?.[g.name];
    return button([el("span", {}, el("b", {}, g.name), el("span", {className: "sub"}, `${g.up} of ${g.of} stocks up`)),
      el("span", {className: "right"}, g.day == null ? "No price" : el("span", {className: "num " + (g.day < 0 ? "down" : "up")}, signed(g.day)), el("span", {className: "sub"}, "Latest day")),
      x ? el("span", {className: "says"}, words(x.line)) : null].filter(Boolean), () => go(g.name), "sector");
  })), none("Averages in which every stock counts the same. Tap a sector to see its stocks."));
  const g = all.find(x => x.name === fieldPick) || all[0], x = market.view?.sectors?.[g.name], score = t => { const r = entryOf(t); return !r || r.rating === "No rating" ? -1 : r.composite; };
  fill("field", head("My sectors"), filters(Object.fromEntries(all.map(s => [s.name, s.name])), g.name, k => { fieldPick = k; fields(); }),
    el("div", {className: "facts"}, averages(g).map(([label, v]) => fact(label, el("b", {className: "big num " + (v < 0 ? "down" : "up")}, signed(v)))), fact("Stocks up", el("b", {className: "big num"}, `${g.up} of ${g.of}`))),
    x ? el("div", {className: "look"}, spark("Claude's view"), el("p", {}, words(x.summary)), el("p", {}, el("b", {}, "Watch for: "), words(x.watch)),
      x.stories.length ? el("details", {className: "after"}, el("summary", {}, "Sources", el("span", {className: "note"}, x.stories.length)), el("div", {}, cited(x.stories))) : null) : null,
    el("ul", {className: "stocks"}, [...g.stocks].sort((a, b) => score(b) - score(a)).map(t => stockRow(t, true))),
    none(["Highest score first. ", g.missing.length ? `Data unavailable for ${g.missing.join(", ")}. ` : "", market.view ? `Claude's words were written ${when(market.view.at)} from headlines and figures, and change no score.` : ""]));
}

function takeBlock(r) {
  const x = takeOf(r.ticker);
  if (!x) return null;
  const line = (kind, label, text) => el("li", {className: kind}, el("b", {}, label), words(text));
  return el("section", {className: "card take"}, el("div", {className: "head"}, spark("Claude's take"), leaning(x)), el("p", {className: "line"}, words(x.line)),
    el("ul", {className: "items sides"}, line("Buy", "Best point", x.good), line("Sell", "Biggest worry", x.bad), line("Watch", "Watch for", x.watch)),
    x.stories.length ? cited(x.stories) : null, none(`Written ${when(market.view.at)}. It does not change the score.`));
}

/* Full report */

/* The reasons behind a score, in plain words. The filed number always stays beside them */

const PLAIN = [
  [/^(Forward|Trailing) P\/E (-?[\d.,]+)$/, (m, up) => [m[2].startsWith("-") ? m[1] === "Forward" ? "Expected to lose money" : "Lost money over the past year" : up >= 4 ? "Low price for its profits" : up > 0 ? "Fair price for its profits" : "High price for its profits", `${m[1]} P/E ${m[2]}`]],
  [/^Revenue growth (-?)([\d.,]+%) YoY$/, m => [`Sales ${m[1] ? "down" : "up"} ${m[2]}`, "Past year against the year before"]],
  [/^EPS growth (-?)([\d.,]+%) YoY$/, m => [`Profit per share ${m[1] ? "down" : "up"} ${m[2]}`, "Past year against the year before"]],
  [/^Net margin (-?)([\d.,]+%)$/, m => m[1] ? ["Loses money on its sales", `Net margin -${m[2]}`] : [`Keeps ${m[2]} of sales as profit`, "Net margin"]],
  [/^Price to free cash flow ([\d.,]+)$/, m => ["Low price for the cash it brings in", `Price to free cash flow ${m[1]}`]],
  [/^Price (above|below) (50|200)-day average$/, m => [`${m[2] === "50" ? "Short" : "Long"}-term price trend is ${m[1] === "above" ? "up" : "down"}`, m[0]]],
  [/^At (\d+%) of 52-week range$/, (m, up) => [`Price is near its 1-year ${up > 0 ? "high" : "low"}`, m[0]]],
  [/^Average sentiment (\S+) over (\d+) relevant headlines$/, (m, up) => [`News leans ${up > 0 ? "positive" : "negative"}`, `${m[2]} headlines, average ${m[1]} on a scale of -1 to +1`]],
  [/^Unplanned insider sales total (.+)$/, m => [`Insiders sold ${m[1]}`, "Past 90 days, not part of a preset plan"]],
  [/^Cluster buying: (\d+) insiders within 30 days$/, m => [`${m[1]} insiders bought within 30 days`, "Open-market purchases"]],
  [/^(\d+) insider\(s\) bought on the open market$/, m => [`${m[1]} insider${m[1] === "1" ? "" : "s"} bought shares`, "Past 90 days, on the open market"]],
  [/^Insider purchases total (.+)$/, m => [`Insiders bought ${m[1]}`, "Total over the past 90 days"]],
  [/^VIX at (.+)$/, (m, up) => [up > 0 ? "The market is calm" : "The market is nervous", m[0]]],
  [/^High-yield spread/, (m, up) => [up > 0 ? "Lenders are more relaxed" : "Lenders are more cautious", m.input]],
  [/^(Fed funds|10-year yield) /, (m, up) => [`Interest rates ${up > 0 ? "help" : "weigh on"} this industry`, m.input]],
  [/^Policy: (.+)$/, m => [m[1], "Government policy"]],
];
function plainly(c) {
  for (const [at, say] of PLAIN) { const m = c.reason.match(at); if (m) return say(m, c.points); }
  return [c.reason, / (opened a new position|sold out|added \d+%|cut \d+%)$/.test(c.reason) ? "From its latest quarterly 13F filing" : ""];
}

const MOST_REASONS = 4;
function reasons(r) {
  // Strongest first: what each reason adds to or takes off the whole score
  const all = Object.entries(r.pillars).filter(([, p]) => p.score != null).flatMap(([k, p]) => p.contributions.filter(c => c.points).map(c => ({...c, weight: c.points * status.weights[k]}))).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
  const side = (title, kind, rows, empty) => el("div", {className: `side ${kind}`}, el("h3", {}, title), rows.length
    ? el("ul", {}, rows.slice(0, MOST_REASONS).map(c => { const [say, detail] = plainly(c); return el("li", {}, el("b", {}, say), detail ? el("span", {className: "sub"}, detail) : null); })) : none(empty),
    rows.length > MOST_REASONS ? none(`And ${rows.length - MOST_REASONS} smaller, under Score by area.`) : null);
  return el("section", {className: "card reasons"}, side("▲ In its favor", "Buy", all.filter(c => c.points > 0), "Nothing in the available data."), side("▼ Against it", "Sell", all.filter(c => c.points < 0), "Nothing in the available data. That is not the same as low risk."));
}

const TESTS = {debt: ["Low debt", "Buffett, Ackman"], steady: ["Steady profits", "Buffett, Graham"], return: ["Good return on its money", "Buffett"],
  cash: ["Brings in spare cash", "Ackman"], price: ["Fair price", "Graham"], growth: ["Good value for its growth", "Lynch"]};
const RESULT = {pass: ["Buy", "✓", "Pass"], between: ["Watch", "~", "In between"], fail: ["Sell", "✕", "Fail"], none: ["", "?", "Data unavailable"], skip: ["", "–", "Not used here"]};
function investorBlock(r) {
  const x = r.investor_checks;
  if (!x) return null;  // a report made before these existed
  const done = x.tests.filter(t => !["none", "skip"].includes(t.result)), passed = done.filter(t => t.result === "pass").length;
  return el("section", {className: "card investors"}, el("div", {className: "head"}, el("h3", {}, "Big investor checks"), el("span", {className: "note"}, done.length ? `${passed} of ${done.length} passed` : "Data unavailable")),
    el("ul", {}, x.tests.map(t => { const [colour, icon, word] = RESULT[t.result], [name, who] = TESTS[t.key];
      return el("li", {}, el("i", {className: colour, ariaHidden: "true"}, icon), el("div", {}, el("div", {className: "test"}, el("b", {}, name), el("span", {className: colour}, word)), el("span", {className: "sub"}, t.text + " ", el("span", {className: "who"}, `(${who})`)))); })),
    none(["Simple tests based on what these investors say they look for. The names show whose idea each one is. They have not reviewed this stock, and the limits are rules of thumb. Not part of the score. ",
      x.as_of ? `Company figures to ${day(x.as_of)}, ` : "", x.as_of ? link("SEC filings", x.url) : null, x.as_of ? "." : ""].filter(Boolean)));
}

function verdict(r) {
  const {buy, sell} = status.ratings, c = r.composite, rated = r.rating !== "No rating", better = rank(r);
  const at = el("i", {className: "at"}), low = el("i", {className: "Sell"}), mid = el("i", {className: "Watch"}), high = el("i", {className: "Buy"});
  low.style.width = `${sell}%`; mid.style.width = `${buy - sell}%`; high.style.width = `${100 - buy}%`; at.style.left = `${c}%`;
  const next = c >= buy ? `${(c - buy).toFixed(1)} points inside Buy, which starts at ${buy}.` : c < sell ? `Sell means below ${sell}.` : `${(buy - c).toFixed(1)} points below Buy, ${(c - sell).toFixed(1)} above Sell.`;
  return el("section", {className: `card verdict ${rated ? r.rating : ""}`},
    el("div", {className: "said"}, el("div", {}, el("h3", {}, "Rating"), el("b", {className: "big"}, `${ICON[r.rating]} ${r.rating}`)),
      el("div", {className: "right"}, el("h3", {}, "Price"), el("b", {className: "big num"}, r.price == null ? "No price" : usd(r.price)), el("span", {className: "sub"}, change(r), r.price_as_of ? ` ${words(r.price_as_of)}` : ""))),
    rated ? [el("div", {className: "scale", role: "img", ariaLabel: `Score ${c.toFixed(1)} of 100`}, low, mid, high, at),
      el("p", {}, el("b", {className: "num"}, `${c.toFixed(1)} of 100. `), next, better == null ? "" : better === 0 ? " Among the lowest of the main list." : ` Higher than ${better}% of the main list.`)]
      : el("p", {}, "Too much data is missing for a fair rating. What is known is below."));
}

function cautions(r) {
  const days = awayFrom(r), gaps = Object.values(r.pillars).flatMap(p => p.gaps), missing = Object.entries(r.pillars).filter(([k, p]) => p.score == null && k !== "congress").map(([k]) => PILLARS[k].toLowerCase());
  const odd = gaps.filter(g => /suspicious/.test(g));
  const rows = [
    days != null && days >= 0 && days <= 14 ? `Earnings ${daysTo(r.earnings.date)}, ${day(r.earnings.date)} (unconfirmed). The price can jump or drop sharply.` : null,
    ...odd, missing.length ? `No data for: ${missing.join(", ")}. Only ${Math.round(r.coverage * 100)}% of the score's inputs were available.` : null].filter(Boolean);
  return rows.length ? el("section", {className: "card caution"}, el("h3", {}, "Before you decide"), list(rows)) : null;
}

// Where the price stands between the levels. All of them come from its own averages
function levelsBlock(r) {
  const l = r.levels, p = r.price;
  if (l.entry_low == null || p == null) return el("section", {className: "card"}, el("h3", {}, "Price levels"), none("Data unavailable. This needs 200 days of prices."));
  const wait = p < l.entry_low, points = [p, l.entry_low, l.entry_high, ...wait ? [] : [l.risk_trigger]];
  const min = Math.min(...points), max = Math.max(...points), at = v => 6 + 88 * (v - min) / (max - min || 1);
  const entry = el("i", {className: "zone"}), now = el("i", {className: "at"}), stop = wait ? null : el("i", {className: "stop"});
  entry.style.left = `${at(l.entry_low)}%`; entry.style.width = `${at(l.entry_high) - at(l.entry_low)}%`; now.style.left = `${at(p)}%`; if (stop) stop.style.left = `${at(l.risk_trigger)}%`;
  const gap = v => `${Math.abs(100 * (v / p - 1)).toFixed(1)}%`;
  const say = wait ? `Below its long-term average. These rules wait for a close above ${usd(l.entry_low)}, ${gap(l.entry_low)} higher.`
    : p <= l.entry_high ? "Inside the entry zone now." : `Above the entry zone. It would have to fall ${gap(l.entry_high)} to reach it.`;
  const line = (kind, label, value) => el("li", {}, el("i", {className: kind}), el("span", {}, label), el("span", {className: "num"}, value));
  return el("section", {className: "card levels"}, el("h3", {}, "Price levels"), el("p", {}, el("b", {}, say)),
    el("div", {className: "track", ariaHidden: "true"}, entry, stop, now),
    el("ul", {}, line("at", "Price now", usd(p)), wait ? line("zone", "Wait for a close above", usd(l.entry_low)) : line("zone", "Entry zone", `${usd(l.entry_low)} to ${usd(l.entry_high)}`),
      wait ? null : line("stop", "Risk trigger, a close below", `${usd(l.risk_trigger)} (${gap(l.risk_trigger)} lower)`)),
    none(`${l.basis}. Reference levels from past prices, not a forecast.`));
}

function pillar(key, p, weight, shown) {
  return el("details", {}, el("summary", {className: "area"}, el("span", {}, PILLARS[key]), bar(p.score), el("span", {className: "num"}, p.score == null ? shown ? "Not scored" : "No data" : p.score.toFixed(0))),
    el("div", {}, none(`${Math.round(weight * 100)}% of the score. Starts at 50, and each reason below adds or takes off points.`),
      p.contributions.length ? list(p.contributions.map(c => el("span", {}, el("b", {className: "num " + (c.points < 0 ? "down" : "up")}, (c.points > 0 ? "+" : "") + Math.round(c.points * 10) / 10), " " + c.reason))) : null,
      p.evidence.length ? el("ul", {className: "ev"}, p.evidence.map(e => el("li", {}, el("span", {className: "sub"}, e.label), e.value, el("span", {className: "sub"}, cite(e))))) : null,
      gapsOf(p.gaps)));
}

const fact = (label, ...value) => el("div", {}, el("h3", {}, label), ...value);
const block = (title, ...kids) => el("section", {}, el("h3", {}, title), ...kids.flat());

function openPanel(title, sub, ...body) {
  dropChart();
  fill("panel", el("div", {className: "phead"}, el("div", {}, el("h2", {id: "panelTitle"}, title), el("span", {className: "sub"}, sub)),
    el("div", {className: "pick"}, star(title), button("Close", closePanel))), el("div", {className: "stack"}, ...body));
  if (!$("panel").open) {
    $("panel").showModal();
    history.pushState({panel: true}, "");  // so the phone's back button closes it
  }
  $("panel").scrollTop = 0;
}

function openReport(r, at = r.created_at) {
  const watched = status.watchlist.includes(r.ticker);
  const verb = watched ? "Remove" : "Add";
  openPanel(r.ticker, neat(r.company, r.ticker),
      verdict(r), takeBlock(r), cautions(r), reasons(r), investorBlock(r), levelsBlock(r),
      el("section", {className: "card"}, el("div", {className: "next"}, el("h3", {}, "Next earnings"), el("div", {className: "right"}, ...earnings(r)))),
      chartBlock(r.ticker),
      r.thesis_author === "claude" ? el("section", {className: "card"}, block("Why now", list(r.thesis)), block("Risks and bear case", list(r.risks))) : null,
      headlines(r.ticker),
      block("Score by area", el("div", {className: "pbars"}, Object.entries(r.pillars).map(([k, p]) => pillar(k, p, status.weights[k], k === "congress" && r.congress_trades))),
        none([r.coverage < 0.999 ? `Based on ${Math.round(r.coverage * 100)}% of the score's inputs. The rest had no data or is not scored. ` : "", r.pillars.news.gaps.some(g => /keyword matching/.test(g)) ? "News was judged by matching words in headlines, not by reading the stories." : ""])),
      block("More information", none(NOT_SCORED), el("div", {className: "folds"}, analystBlock(r), congressBlock(r), fundBlock(r),
        fold("Acquisitions, past 12 months", r.deals.length || "None found", r.deals.length ? el("ul", {className: "items"}, r.deals.map(d => dealRow(d))) : none("None found."), ...gapsOf(r.deal_gaps)),
        r.catalysts.length ? fold("Upcoming events", r.catalysts.length, list(r.catalysts.map(c => `${day(c.date)}: ${c.event}`))) : null)),
      at ? none(`Checked ${when(at)}.`) : null,
      none(r.thesis_author === "claude" ? "Written by Claude from the evidence above. Its figures were checked against that evidence."
        : "The reasons come straight from the score, without Claude."),
      el("div", {className: "filters"}, source === github ? star(r.ticker, true) : [button(verb === "Add" ? "Add to watchlist" : "Remove from watchlist", () => act(verb, r.ticker)),
        button("Get a fresh report", () => act("Report", r.ticker))]));
}
const closePanel = () => { $("panel").close(); if (history.state?.panel) history.back(); };
addEventListener("popstate", () => $("panel").close());
$("panel").addEventListener("close", () => document.body.append(toastBox));
$("panel").addEventListener("cancel", e => { e.preventDefault(); closePanel(); });
$("panel").onclick = e => { if (e.target === $("panel") && e.offsetX < 0) closePanel(); };

/* Tabs */

function brief(b) {
  const pick = el("select", {ariaLabel: "Briefing date", onchange: e => show(e.target.value).catch(fail)},
    heads.map(h => el("option", {value: h.run_id, selected: h.run_id === b.run_id}, when(h.created_at))));
  const busy = status.job === "briefing";
  const run = button(busy ? "Running…" : "Run now", () => act("Run"));
  run.disabled = busy || !!status.running;
  fill("summary", el("div", {className: "head"}, el("span", {className: "kicker"}, "Daily briefing"),
    el("div", {className: "filters"}, heads.length > 1 ? pick : null, source === server ? run : null)),
    el("h2", {}, b.summary[0]), ...b.summary.slice(1).concat(b.errors).map(t => el("p", {}, t)));
  counts(b.reports);
}

function counts(all) {
  const go = k => { if (source === server) return; browse = {...browse, rating: k, sort: k === "Sell" ? "low" : "score", shown: 25}; drawStocks(); tab("stocks"); $("browse").scrollIntoView(); };
  const unrated = all.filter(r => r.rating === "No rating").length;
  fill("counts", head("Ratings today"), el("div", {className: "tiles"}, ["Buy", "Watch", "Sell"].map(k => button([el("b", {}, all.filter(r => r.rating === k).length), el("span", {}, `${ICON[k]} ${k}`)], () => go(k), `tile ${k}`))),
    none(`${all.length} stocks scored by fixed rules` + (unrated ? `, ${unrated} with too little data for a rating.` : ".")));
}

function idea(r) {
  return el("div", {className: "card idea"},
    el("div", {className: "top"}, el("span", {}, el("b", {}, r.ticker), el("span", {className: "sub"}, r.company)), rating(r, true)),
    el("p", {}, r.thesis[0]), el("p", {}, el("b", {}, "Risk: "), r.risks[0]),
    el("dl", {},
      el("div", {}, el("dt", {}, zone(r)[0]), el("dd", {className: "num"}, zone(r)[1])),
      el("div", {}, el("dt", {}, "Next earnings"), el("dd", {}, r.earnings ? day(r.earnings.date) : "Data unavailable"))),
    button("Open report", () => openReport(r)));
}

function suggestions(b) {
  fill("suggestions", head("Rated Buy today",
    el("p", {}, `Top Buy ratings from your watchlist and ${b.screened} other stock${b.screened === 1 ? "" : "s"} the tracked investors newly bought.`)),
    b.suggestions.length ? el("div", {className: "ideas"}, b.suggestions.map(idea)) : el("p", {}, "Nothing here today."));
  fill("checked", ...reports.length ? [head("Stocks you checked"), el("div", {className: "chips"}, reports.map(r =>
    el("button", {type: "button", onclick: () => openReport(r)}, r.ticker, rating(r))))] : []);
}

function row(r) {
  const cell = (cls, label, ...kids) => el("div", {className: cls}, el("span", {className: "lab"}, label), ...kids);
  const latest = [...r.deals].sort((x, y) => y.date.localeCompare(x.date))[0];
  const was = r.previous_rating && r.previous_rating !== r.rating ? el("span", {className: "sub"}, `was ${r.previous_rating}`) : null;
  return el("li", {}, el("div", {}, el("b", {}, r.ticker), el("span", {className: "sub"}, r.company)),
    cell("right num", "Price", r.price == null ? "No price" : usd(r.price)),
    cell("right c-chg", "Day change", change(r) || "No data"),
    cell("", "Next earnings", ...earnings(r)),
    cell("deal c-deal", "Latest acquisition", latest ? [latest.title, el("span", {className: "sub"}, latest.value || "Value not found")] : r.deal_gaps.length ? "Data unavailable" : "None found"),
    cell("c-score", "Score", el("div", {className: "score"}, bar(r.rating === "No rating" ? null : r.composite, r.rating), el("b", {className: "num"}, r.rating === "No rating" ? "–" : r.composite.toFixed(1))),
      r.coverage < 0.999 ? el("span", {className: "sub"}, `${Math.round(r.coverage * 100)}% of data`) : null),
    el("div", {className: "c-rate"}, rating(r), was),
    el("div", {className: "right c-open"}, el("button", {type: "button", ariaLabel: `Open report on ${r.ticker}`, onclick: () => openReport(r)}, "Report")));
}

const RATINGS = {All: "All", Buy: "Buy", Watch: "Watch", Sell: "Sell"};
function ratings(b, pick = "All") {
  const rows = b.reports.filter(r => pick === "All" || r.rating === pick);
  const cols = ["Stock", "Price", "Day", "Next earnings", "Latest acquisition", "Score", "Rating", ""];
  fill("ratings", head("Your watchlist, in depth", filters(RATINGS, pick, k => ratings(b, k))),
    el("ul", {className: "grid"}, el("li", {className: "cols", ariaHidden: "true"}, cols.map((c, i) => el("span", {className: i === 1 || i === 2 ? "right" : ""}, c))),
      rows.length ? rows.map(row) : el("li", {}, `Nothing rated ${pick}.`)));
}

function watchlist() {
  if (source === github) return;  // there, My stocks takes its place
  const box = el("input", {ariaLabel: "Company or ticker to add", placeholder: "Company or ticker", maxLength: 60, autocomplete: "off", autocapitalize: "off", spellcheck: false, required: true});
  const form = el("form", {className: "addrow"}, box, el("button", {}, "Add"));
  finder(form, box, t => status.watchlist.some(w => plain(w) === plain(t)) ? say(`${t} is already on your watchlist.`) : act("Add", t));
  fill("watchlist", head("Your watchlist", el("p", {}, "Tap a stock to remove it.")),
    el("div", {className: "chips"}, status.watchlist.map(t => el("button", {type: "button", ariaLabel: `Remove ${t}`,
      onclick: () => confirm(`Remove ${t} from your watchlist?`) && act("Remove", t)}, t, el("span", {ariaHidden: "true"}, "×")))), form);
}

function deals(b) {
  const all = b.reports.flatMap(r => r.deals).sort((x, y) => y.date.localeCompare(x.date));
  const gaps = b.reports.filter(r => r.deal_gaps.length).map(r => r.ticker);
  fill("deals", el("section", {className: "card"}, head("Major acquisitions", el("p", {}, "By your watchlist companies, past 12 months.")),
    all.length ? el("ul", {className: "items"}, all.map(d => dealRow(d, true))) : el("p", {}, "None found."),
    gaps.length ? none(`Some sources were missing for ${gaps.join(", ")}. Open the stock for details.`) : null));
}

// Filings already gathered for each stock's score, listed together
function filings(b, key, labels) {
  const rows = b.reports.flatMap(r => r.pillars[key].evidence.filter(e => labels.includes(e.label)).map(e => ({...e, ticker: r.ticker})));
  return rows.sort((x, y) => (y.as_of || "").slice(6, 16).localeCompare((x.as_of || "").slice(6, 16)));  // "filed YYYY-MM-DD"
}
function filingRow(e) {
  const buy = /purchase/i.test(e.label);
  return el("li", {}, el("span", {}, el("b", {}, e.ticker + " "), e.value), el("span", {className: buy ? "up" : "down"}, buy ? "▲ Bought" : "▼ Sold"), el("span", {className: "sub"}, cite(e)));
}

function moves(b, pick = "All") {
  const rows = b.moves.filter(m => pick === "All" || m.action === pick), inside = filings(b, "smart_money", ["Form 4 purchase", "Form 4 sale"]);
  const missing = b.reports.filter(r => r.pillars.smart_money.gaps.some(g => g.startsWith("Form 4"))).map(r => r.ticker);
  fill("moves", 
    el("section", {className: "card"}, head("Big investor moves", filters({All: "All", New: "New buys", Exit: "Exits"}, pick, k => moves(b, k))),
      none("Each tracked investor's largest new buys and full exits, from 13F filings."),
      rows.length ? el("ul", {className: "items"}, rows.map(m => el("li", {},
        el("span", {}, el("b", {}, m.ticker || m.issuer), m.ticker ? ` ${m.issuer}` : ""),
        el("span", {}, el("span", {className: m.action === "New" ? "up" : "down"}, m.action === "New" ? "▲ New buy" : "▼ Exit"), `, ${m.action === "New" ? "" : "was "}${compact(m.value)}`),
        el("span", {className: "sub"}, `${m.manager}, ${m.amended ? "filing later amended, " : ""}`,
          cite({source: `value at ${day(m.held)}`, as_of: `filed ${day(m.filed)}`, url: m.url}))))) : el("p", {}, "None found."), gapsOf(b.move_gaps)),
    el("section", {className: "card"}, head("Insider trades", el("p", {}, "Open-market trades by executives and directors of your watchlist companies.")),
      inside.length ? el("ul", {className: "items"}, inside.map(filingRow)) : el("p", {}, missing.length === b.reports.length ? "Data unavailable." : "None found."),
      missing.length ? none(`Some Form 4 filings could not be read for ${missing.join(", ")}.`) : null));
}

function congress(b, pick = "All") {
  const scored = filings(b, "congress", ["Purchase", "Sale"]);
  const rows = b.reports.filter(r => r.pillars.congress.score == null && r.congress_trades).flatMap(r => r.congress_trades.map(t => ({...t, ticker: r.ticker})))
    .sort((x, y) => y.filed.localeCompare(x.filed)), names = [...new Set(rows.map(t => t.ticker))].sort();
  const shown = rows.filter(t => pick === "All" || t.ticker === pick).slice(0, MOST);
  const missing = b.reports.filter(r => r.pillars.congress.score == null && !r.congress_trades).map(r => r.ticker);
  fill("congress", el("section", {className: "card"},
    head("Congressional trades", names.length > 1 ? filters({All: "All", ...Object.fromEntries(names.map(t => [t, t]))}, pick, t => congress(b, t)) : null),
    none("In your watchlist companies over the past 180 days, from STOCK Act filings." + (rows.length ? " " + NOT_SCORED : "")),
    scored.length || shown.length ? el("ul", {className: "items"}, scored.map(filingRow), shown.map(t => memberRow(t, t.ticker)))
      : el("p", {}, missing.length === b.reports.length ? "Data unavailable." : "None found."),
    pick === "All" && rows.length > MOST ? none(`Showing the newest ${MOST}. Pick a stock to see more.`) : null,
    rows.length ? none("Compiled by Congress Trading Monitor from official filings. Members report ranges, not exact amounts. Some option trades and scanned forms can be missing.") : null,
    missing.length ? none(`Data unavailable for ${missing.join(", ")}.`) : null));
}
const MOST = 20;

const ECONOMY = {"Fed funds target (upper)": "Fed interest rate, upper limit", "10-year Treasury yield": "10-year government bond yield", VIX: "VIX, how nervous the market is", "High-yield credit spread": "Extra interest risky companies pay"};
function macro(b) {
  fill("macro", el("div", {className: "tiles"}, b.macro.evidence.map(e =>
    el("div", {className: "tile"}, el("b", {}, e.value), el("span", {}, `${ECONOMY[e.label] || e.label}, ${day(e.as_of)}`)))), ...gapsOf(b.macro.gaps));
}

function tab(id) {
  if (id === "news") news();
  for (const t of document.querySelectorAll("[role=tab]")) {
    const on = t.id === "tab-" + id;
    t.ariaSelected = String(on);
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute("aria-controls")).hidden = !on;
  }
  scrollTo(0, 0);
}
const tabs = [...document.querySelectorAll("[role=tab]")];
tabs.forEach((t, i) => {
  t.onclick = () => tab(t.getAttribute("aria-controls"));
  t.onkeydown = e => {
    const step = {ArrowRight: 1, ArrowLeft: -1}[e.key];
    if (step) { const n = tabs[(i + step + tabs.length) % tabs.length]; n.focus(); n.click(); }
  };
});

const FILINGS = {deals: "Acquisitions", moves: "Investors", congress: "Congress"};
function filing(pick) {
  fill("kinds", filters(FILINGS, pick, filing));
  for (const k of Object.keys(FILINGS)) $(k).hidden = k !== pick;
}

/* Every stock: scored reports for the largest companies, a price and basic facts for the rest */

let market = null;  // {created_at, as_of, listed, reports: Map of short entries, rank: Map}
const same = t => plain(t);  // BRK.B and BRK-B are one stock

async function loadMarket() {
  if (source === server) return;
  const f = await source.file("stocks");
  if (f && f.created_at !== market?.created_at) {
    const reports = new Map(f.list.map(x => [same(x.ticker), x])), b = await source.briefing("latest");
    // The watchlist's own reports are the fuller ones, until a scan hours later has newer prices
    if (b && new Date(f.created_at) - new Date(b.created_at) < 4 * 36e5) for (const r of b.reports) reports.set(same(r.ticker), {...reports.get(same(r.ticker)), ...r, created_at: r.created_at || b.created_at});
    market = {...f, reports, rank: ranks([...reports.values()])};
  }
  drawStocks();
}

// The share of scored stocks with a lower score, in percent
function ranks(all) {
  const scored = all.filter(r => r.rating !== "No rating").map(r => r.composite).sort((a, b) => a - b), below = new Map();
  scored.forEach((c, i) => { if (!below.has(c)) below.set(c, Math.floor(100 * i / scored.length)); });
  return below;
}
const rank = r => r.rating === "No rating" || !market ? null : market.rank.get(r.composite) ?? Math.max(0, ...[...market.rank].filter(([c]) => c < r.composite).map(([, share]) => share));

// The full report behind a short entry
async function full(r) {
  if (r.pillars) return r;
  const f = await source.file(`${r.smaller ? "smaller" : "reports"}-${r.part}`), found = f?.reports.find(x => same(x.ticker) === same(r.ticker));
  if (!found) throw new Error("the report is being updated. Try again in a minute.");
  return found;
}

// The companies below the main list. They are opened only when one is needed
let smaller = null;  // {created_at, from, reports: Map of short entries}
async function smallerOf(t) {
  const f = await source.file("smaller");
  if (f && f.created_at !== smaller?.created_at) smaller = {...f, reports: new Map(f.list.map(x => [same(x.ticker), {...x, smaller: true}]))};
  return smaller?.reports.get(same(t));
}
const entryOf = t => market?.reports.get(same(t)) || smaller?.reports.get(same(t));

// Prices and facts of the thousands of stocks without a score. Opened only when one is needed
let basics, basicsFor;
async function basicsOf(t) {
  if (basicsFor !== market?.created_at) {
    const f = await source.file("basics");
    if (!f) return null;
    basics = new Map(f.rows.map(row => { const x = Object.fromEntries(f.columns.map((c, i) => [c, row[i]])); return [same(x.symbol), x]; }));
    basicsFor = market?.created_at;
  }
  return basics.get(same(t));
}

// Saved on this device only
const mine = {
  get list() { try { return JSON.parse(localStorage.getItem(MINE)) || status.watchlist; } catch { return status.watchlist; } },
  has(t) { return this.list.some(x => same(x) === same(t)); },
  save(list) {
    localStorage.setItem(MINE, JSON.stringify(list));
    document.querySelectorAll("[data-star]").forEach(paint);
    drawMine();
    soon();
    if (newsPick === "mine" && $("news").hasChildNodes()) news();
  },
  flip(t) {
    const before = this.list, had = this.has(t);
    this.save(had ? before.filter(x => same(x) !== same(t)) : [...before, t]);
    toast(`${t} ${had ? "removed from" : "added to"} My stocks`, () => this.save(before));
  },
  add(t) { if (this.has(t)) toast(`${t} is already in My stocks`); else this.flip(t); },
};
const MINE = "stock-intel-pro-my-stocks";

const move = v => v == null ? null : el("span", {className: "num " + (v < 0 ? "down" : "up")}, `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);

function stockRow(t, notes = false) {
  const r = entryOf(t), x = basics?.get(same(t)), better = r && rank(r);
  const price = r?.price ?? x?.current_price, day = r ? r.change_pct : x?.price_change_1d;
  const b = button("", () => lookup(t), "stock");
  b.append(el("span", {}, el("b", {}, r?.ticker || t), el("span", {className: "sub"}, neat(r?.company || x?.company_name, r?.ticker))),
    el("span", {className: "right num"}, price == null ? "No price" : usd(price), el("span", {className: "sub"}, move(day) || "")),
    r ? el("span", {className: "rated"}, rating(r, true), better == null ? null : el("span", {className: "sub"}, better >= 75 ? `Top ${Math.max(1, 100 - better)}%` : better >= 50 ? "Upper half" : "Lower half")) : el("span", {className: "pill"}, "Not scored"));
  const x2 = notes && takeOf(t), why = notes && r ? [...notesOf(r), leaning(x2)].filter(Boolean) : [];
  if (x2) b.append(el("span", {className: "says"}, words(x2.line)));
  return el("li", {}, b, star(r?.ticker || t), why.length ? el("span", {className: "notes"}, why) : null);
}

// What makes one of my stocks worth a look today
const awayFrom = r => r.earnings ? Math.round((new Date(r.earnings.date + "T12:00:00") - new Date().setHours(12, 0, 0, 0)) / 864e5) : null;
function notesOf(r) {
  const days = awayFrom(r), was = market?.changes?.ratings?.find(x => same(x.ticker) === same(r.ticker)), short = status.ratings.buy - r.composite;
  return [was ? `Was ${was.from}, now ${was.to}` : null, days != null && days >= 0 && days < 8 ? `Earnings ${daysTo(r.earnings.date)}` : null,
    Math.abs(r.change_pct ?? 0) >= 4 ? "Big price move" : null, r.rating === "Watch" && short > 0 && short <= 3 ? `${short.toFixed(1)} points from Buy` : null]
    .filter(Boolean).map(t => el("span", {className: "notice"}, t));
}

const SORTS = {score: "Highest score", low: "Lowest score", size: "Largest", up: "Up most today", down: "Down most today"};
let browse = {rating: "All", sort: "score", shown: 25};

function sorted(sort, pick = "All") {
  const size = r => r.size ?? 0, rated = r => r.rating === "No rating" ? null : r.composite;
  const by = {score: rated, low: r => rated(r) == null ? null : -rated(r), size, up: r => r.change_pct, down: r => r.change_pct == null ? null : -r.change_pct}[sort];
  return [...market.reports.values()].filter(r => (pick === "All" || r.rating === pick) && by(r) != null).sort((a, b) => by(b) - by(a));
}

let adder;  // made once, so the box keeps what is being typed
function drawMine() {
  if (!adder) {
    const box = el("input", {ariaLabel: "Add a stock by company or ticker", placeholder: "Add a stock", maxLength: 60, autocomplete: "off", autocapitalize: "off", spellcheck: false, required: true});
    adder = el("form", {className: "addrow"}, box, el("button", {}, "Add"));
    finder(adder, box, t => mine.add(t));
  }
  const list = mine.list;
  if (market && basicsFor !== market.created_at && list.some(t => !market.reports.has(same(t)))) {
    Promise.allSettled([smallerOf(""), basicsOf("")]).then(() => basicsFor === market.created_at && drawMine());
  }
  pulse();
  fill("mine", head("My stocks", el("p", {}, "Saved on this phone. Tap a star to add or remove a stock.")), adder,
    list.length ? el("ul", {className: "stocks"}, list.map(t => stockRow(t))) : el("p", {className: "after"}, "Nothing here yet."));
}

// My stocks on the first screen, the ones with something going on first
function pulse() {
  if (!market) return fill("pulse", );
  const list = mine.list.map(t => [t, entryOf(t)]).map(([t, r]) => [t, r ? notesOf(r).length : 0]).sort((a, b) => b[1] - a[1]), busy = list.filter(x => x[1]).length;
  fill("pulse", head("My stocks", button("Add or remove", () => tab("stocks"))),
    list.length ? [el("p", {className: "lead"}, busy ? `${busy} of ${list.length} ${busy === 1 ? "has" : "have"} something to look at.` : "Nothing unusual today."),
      el("ul", {className: "stocks"}, list.slice(0, 8).map(([t]) => stockRow(t, true))), list.length > 8 ? none(`And ${list.length - 8} more under Stocks.`) : null]
      : el("p", {}, "Star a stock and it shows up here each day."));
}

function drawStocks() {
  drawMine();
  view();
  fields();
  ideas();
  changed();
  soon();
  if (!market) {
    fill("browse", head("All stocks"), el("p", {}, "This fills in after the next morning scan."));
    return fill("top", );
  }
  const rows = sorted(browse.sort, browse.rating), set = change => { browse = {...browse, shown: 25, ...change}; drawStocks(); };
  const order = el("select", {ariaLabel: "Sort by", onchange: e => set({sort: e.target.value})},
    Object.entries(SORTS).map(([k, label]) => el("option", {value: k, selected: k === browse.sort}, label)));
  fill("browse", head(`All ${market.reports.size} scored stocks`, order), filters(RATINGS, browse.rating, k => set({rating: k})),
    rows.length ? el("ul", {className: "stocks"}, rows.slice(0, browse.shown).map(r => stockRow(r.ticker))) : el("p", {}, `Nothing rated ${browse.rating} today.`),
    rows.length > browse.shown ? button("Show more", () => { browse.shown += 50; drawStocks(); }) : null,
    none(`Checked ${when(market.created_at)}. The largest US companies plus everything on the radar. Search also has scores for a few thousand smaller companies, and prices for ${market.listed.toLocaleString()} stocks and funds. "Top 8%" means a higher score than 92% of the stocks in this list.`));
  counts([...market.reports.values()]);
  radarNow?.();  // its ratings come with this list
  track();
  fill("top", head("Top of the list", button("See all", () => { set({rating: "All", sort: "score"}); tab("stocks"); $("browse").scrollIntoView(); })),
    el("ul", {className: "stocks"}, sorted("score").slice(0, 5).map(r => stockRow(r.ticker, true))),
    none(`The highest scores out of ${market.reports.size} stocks. A score sums up public data. It does not predict the price.`));
}

/* Today's ideas: predictions for one week, checked afterwards */

const CALL = {up: ["Buy", "▲", "May beat the S&P 500"], down: ["Sell", "▼", "May lag the S&P 500"]};
const AUTHOR = {claude: "Claude", rules: "Simple rules"};
const call = d => el("span", {className: `pill ${CALL[d][0]}`}, el("span", {ariaHidden: "true"}, CALL[d][1]), CALL[d][2]);

function ideas() {
  const d = market?.ideas, f = market?.forecasts;
  if (!d) return fill("ideas", head("Today's ideas"), el("p", {}, "These start with the next morning scan."));
  const soon = i => i.earnings && daysTo(i.earnings) && (new Date(i.earnings) - Date.now()) / 864e5 < 9;
  const row = i => opener([...CALL[i.direction]], [el("span", {className: CALL[i.direction][0]}, `${i.ticker} ${CALL[i.direction][2].toLowerCase().replace("s&p", "S&P")}`)], words(i.why),
    el("p", {}, el("b", {}, "Wrong if: "), words(i.wrong_if)),
    soon(i) ? el("p", {className: "notice"}, `Earnings are expected ${day(i.earnings)}, which can move the price sharply either way.`) : null,
    cited(i.stories), none([neat(i.company, i.ticker), `. ${capital(i.confidence)} confidence. Price when picked: `, el("span", {className: "num"}, usd(i.price))]),
    el("div", {className: "filters"}, button("Open report", () => lookup(i.ticker), "primary"), star(i.ticker, true)));
  const past = (f?.past || []).filter(p => p.date !== d.at.slice(0, 10)), scores = Object.entries(f?.authors || {}).filter(([, a]) => a.count);
  const result = p => !p.done ? "Still open" : p.right == null ? "No price" : p.right ? "✓ Right" : "✗ Wrong";
  fill("ideas", head("Ideas for the next 7 days"),
    el("p", {className: "lead"}, `Picked ${when(d.at)}. ` + (d.author === "claude" ? "Predictions by Claude, checked a week later. Not advice." : "Picked by simple rules that match words in headlines, because Claude was not available.")),
    d.ideas.length ? el("div", {className: "rows"}, d.ideas.map(row)) : el("p", {}, "Nothing stood out today. The evidence was too thin for a prediction."),
    el("p", {className: "after"}, el("b", {}, "Past predictions: "), scores.length ? scores.map(([who, a]) => `${AUTHOR[who]}: ${a.right} of ${a.count} right (${Math.round(100 * a.right / a.count)}%).` + (a.count < 50 ? " Too few to judge yet." : "") + (a.missing ? ` ${a.missing} could not be checked because a price was missing.` : "")).join(" ")
      : f?.next ? `no results yet. The first ones come around ${day(f.next)}.` : "no results yet."),
    past.length ? el("details", {className: "after"}, el("summary", {}, "Earlier predictions", el("span", {className: "note"}, past.length)), el("div", {}, el("ul", {className: "items"}, past.map(p =>
      el("li", {}, el("span", {}, tick(p.ticker), CALL[p.direction][2]), el("span", {}, result(p)),
        el("span", {className: "sub"}, `${day(p.date)}, ${AUTHOR[p.author].toLowerCase().replace("claude", "Claude")}. ` + (p.gap == null ? "No result yet." : `${signed(p.gap)} against the S&P 500${p.done ? "" : " so far"}.`))))))) : null,
    fold("How ideas are picked and checked", "", none(`Chosen from ${d.considered} stocks with fresh news. Results count from the first market close after publishing. Guessing would be right about half the time. Ideas to research, not advice to buy or sell.`)));
}

/* What changed since the last scan, and earnings in the coming week */

const PART = {...PILLARS, fundamentals: "company figures and price trend", news: "news", macro: "the economy", smart_money: "insiders and funds", congress: "Congress trades"};
let changePick = null, changeShown = 4;
function changed() {
  const c = market?.changes;
  if (!c) return fill("changed", );
  const why = x => { const d = x.part_now - x.part_was; return x.part_was == null || !d ? "" : `Mostly ${PART[x.part]}, ${x.part_was.toFixed(0)} to ${x.part_now.toFixed(0)}.`; };
  const told = x => x.story ? el("span", {className: "sub"}, link(x.story.title, x.story.url), ` ${x.story.publisher}, ${day(x.story.date)}`) : null;
  const item = (x, right, ...rest) => { const c = takeOf(x.ticker); return el("li", {}, el("span", {}, tick(x.ticker), neat(x.company, x.ticker)), right, ...rest, c ? el("p", {className: "says"}, words(c.line)) : null, told(x)); };
  const colour = v => "num " + (v < 0 ? "down" : "up"), early = "This fills in once there are two scans to compare.";
  const parts = {
    ratings: ["Ratings", (c.ratings || []).map(x => item(x, mark(x.to), el("span", {className: "sub"}, `Was ${x.from}. Score ${x.was.toFixed(1)} to ${x.now.toFixed(1)}. ${why(x)}`))), c.ratings ? "No rating changed." : early,
      c.gained ? `${c.gained} stock${c.gained === 1 ? " is" : "s are"} left out because data appeared or went missing, so the old and new scores do not compare.` : ""],
    scores: ["Scores", (c.scores || []).map(x => item(x, el("span", {className: colour(x.now - x.was)}, `${x.now > x.was ? "+" : ""}${(x.now - x.was).toFixed(1)}`), el("span", {className: "sub"}, `Score ${x.was.toFixed(1)} to ${x.now.toFixed(1)}. ${why(x)}`))), c.ratings ? "No score moved by 3 points or more." : early, ""],
    moves: ["Prices", c.moves.map(x => item(x, el("span", {className: colour(x.change)}, signed(x.change)), x.story ? null : el("span", {className: "sub"}, "No fresh story found"))), "No scored stock moved 4% or more.",
      c.moves.length ? `Prices: ${c.moves[0].as_of}. A story listed here is about the company, but it may not be the reason for the move.` : ""]};
  const pick = changePick || Object.keys(parts).find(k => parts[k][1].length) || "moves", [, rows, empty, note] = parts[pick];
  fill("changed", head("What changed", el("p", {}, c.ratings ? `Since ${when(c.since)}` : "")),
    filters(Object.fromEntries(Object.entries(parts).map(([k, [label, found]]) => [k, found.length ? `${label} (${found.length})` : label])), pick, k => { changePick = k; changeShown = 4; changed(); }),
    rows.length ? el("ul", {className: "items"}, rows.slice(0, changeShown)) : none(empty),
    rows.length > changeShown ? button("Show more", () => { changeShown += 20; changed(); }) : null, note ? none(note) : null);
}

let soonShown = 4;
function soon() {
  const at = r => (new Date(r.earnings.date + "T12:00:00") - new Date().setHours(12, 0, 0, 0)) / 864e5;
  const rows = [...market?.reports.values() ?? []].filter(r => r.earnings && at(r) > -0.5 && at(r) < 7.5)
    .sort((a, b) => mine.has(b.ticker) - mine.has(a.ticker) || a.earnings.date.localeCompare(b.earnings.date) || (b.size ?? 0) - (a.size ?? 0));
  fill("soon", ...!market ? [] : [head("Earnings in the next 7 days", rows.length ? el("p", {}, `${rows.length} of the scored stocks`) : ""),
    rows.length ? el("ul", {className: "items"}, rows.slice(0, soonShown).map(r => el("li", {}, el("span", {}, tick(r.ticker), neat(r.company, r.ticker)), rating(r),
      el("span", {className: "sub"}, [day(r.earnings.date), daysTo(r.earnings.date), r.earnings.when].filter(Boolean).join(", "))))) : el("p", {}, "None of the scored stocks."),
    rows.length > soonShown ? button("Show more", () => { soonShown += 20; soon(); }) : null,
    none("Your starred stocks come first. Dates are estimates, so confirm them with the company. Prices often jump or drop on these days.")]);
}

/* Track record: how earlier ratings did against the S&P 500 */

const signed = v => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
const EARLY = 20;  // days of ratings before an average says much

function track() {
  const t = market?.track;
  if (!t) return fill("track", el("p", {}, "This starts with the next morning scan."));
  const done = t.horizons.filter(h => h.days), waiting = t.horizons.filter(h => !h.days);
  const gap = g => { const v = g.stock - g.index; return el("span", {className: "num " + (v < 0 ? "down" : "up")}, signed(v)); };
  const group = ([name, g]) => el("li", {}, el("span", {}, name === "All" ? el("b", {}, "All rated stocks") : el("span", {className: `pill ${name}`}, el("span", {ariaHidden: "true"}, ICON[name]), name)), gap(g),
    el("span", {className: "sub"}, `Changed ${signed(g.stock)} on average, S&P 500 ${signed(g.index)}. ${g.beat}% of ${g.count.toLocaleString()} rating${g.count === 1 ? "" : "s"} did better.`));
  const open = x => el("li", {}, el("span", {}, tick(x.ticker), x.stock == null ? "" : ` ${signed(x.stock)}`), x.stock == null ? el("span", {className: "gap"}, "Just started") : gap(x),
    el("span", {className: "sub"}, x.stock == null ? `Rated Buy ${day(x.since)}. Counts from the next market close.` : `From the ${day(x.from)} close. S&P 500 ${signed(x.index)}.`));
  fill("track", none(`${t.days} day${t.days === 1 ? "" : "s"} of ratings saved since ${day(t.since)}.`),
    el("p", {}, "Did the ratings do better or worse than the S&P 500?"),
    ...done.flatMap(h => [el("h3", {className: "gapup"}, `After ${h.name}`), el("ul", {className: "items"}, Object.entries(h.groups).map(group)),
      h.ends ? el("p", {className: "after"}, el("b", {}, "Do higher scores do better? "), `The 50 highest scores changed ${signed(h.ends.high)} on average and the 50 lowest ${signed(h.ends.low)}. The highest did better for ${h.ends.better} of ${h.ends.days} days of ratings.`) : null,
      h.days < EARLY ? none(`Only ${h.days} day${h.days === 1 ? "" : "s"} of ratings so far, which is too few to judge.`) : null,
      h.missing ? none(`${h.missing} rating${h.missing === 1 ? "" : "s"} could not be measured because a price was missing.`) : null].filter(Boolean)),
    done.length ? null : el("p", {className: "after"}, `Too early to tell. First results around ${day(waiting[0].next)}.`),
    ...done.length ? waiting.map(h => none(`After ${h.name}: first results around ${day(h.next)}.`)) : [],
    t.open.length ? el("details", {className: "after"}, el("summary", {}, "Today's Buy ratings so far", el("span", {className: "note"}, t.open.length)), el("div", {}, el("ul", {className: "items"}, t.open.map(open)))) : null,
    fold("How this is measured", "", none("Each rating counts from the first market close after it was published. Colored numbers are the gap to the S&P 500. Dividends are left out on both sides. Ratings on neighboring days overlap, so they are not independent tests. Past results do not predict future ones.")));
}

function openBasics(t, x, name) {
  const at = encodeURIComponent(t.replaceAll(".", "-")), big = x?.market_cap_usd;
  openPanel(t, x?.company_name || name || "", el("p", {}, x
    ? "Not one of the scored companies, so here are the basics. Funds and companies worth less than about $300 million have no score."
    : "Data unavailable. This one is not in this morning's price list. Some funds, foreign shares and very small companies are missing from it."),
    x ? el("div", {className: "facts"},
      fact("Price", el("span", {className: "num"}, usd(x.current_price)), " ", move(x.price_change_1d), el("span", {className: "sub"}, market.as_of ? `${day(market.as_of)} close` : "")),
      fact("Company size", big ? compact(big) : "Data unavailable"),
      fact("Business", x.gics_industry || "Data unavailable"),
      fact("Strength", x.rs_rating == null ? "Data unavailable" : `Stronger than ${Math.round(x.rs_rating)}% of stocks`),
      fact("Below its 1-year high", x.week_52_high_distance == null ? "Data unavailable" : `${Math.abs(x.week_52_high_distance).toFixed(1)}%`)) : null,
    headlines(t),
    el("p", {}, "More: ", link("Yahoo Finance", `https://finance.yahoo.com/quote/${at}`), " and ", link("SEC filings", `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${at}`)),
    x ? none([ "Prices and facts from ", link("Stock Screener", "https://github.com/xang1234/stock-screener"), "."]) : null,
    el("div", {className: "filters"}, star(t, true)));
}

/* News */

let feed = null, newsPick = "news";
const NEWS = {news: "News", mine: "My stocks", release: "Company releases", opinion: "Opinion"};
const ago = s => { const m = Math.max(0, Math.round(Date.now() / 60000 - s / 60)); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const about = (s, t) => s.tickers.some(x => same(x) === same(t));

const story = s => el("li", {}, link(s.title, s.url), el("span", {className: "sub"}, `${s.publisher}, ${ago(s.at)}`),
  s.tickers.length ? el("span", {className: "tags"}, s.tickers.slice(0, 4).map(tag)) : null);

async function news(pick = newsPick, shown = 30) {
  newsPick = pick;
  const list = mine.list, fits = s => pick === "mine" ? list.some(t => about(s, t)) : s.kind === pick;
  const rows = (feed?.stories || []).filter(fits);
  fill("news", el("section", {className: "card"}, head("News", el("p", {}, feed ? `Updated ${when(feed.created_at)}` : "")), filters(NEWS, pick, k => news(k)),
    !feed ? el("p", {}, "This fills in with the next news update.")
      : rows.length ? el("ul", {className: "stories"}, rows.slice(0, shown).map(story)) : el("p", {}, "Nothing in the past three days."),
    rows.length > shown ? button("Show more", () => news(pick, shown + 40)) : null,
    none("Headlines from Yahoo Finance, past three days. Tap one to read it at its source." + (pick === "opinion" ? " Opinion includes stock picks and automated articles." : ""))));
}
async function loadNews() {
  feed = await source.file("news");
  news();
}

function headlines(t) {
  const rows = (feed?.stories || []).filter(s => about(s, t)).sort((a, b) => (a.kind === "opinion") - (b.kind === "opinion") || b.at - a.at).slice(0, 5);
  return rows.length ? block("Latest news", el("ul", {className: "stories"}, rows.map(story))) : null;
}

/* Loading */

async function show(id = "latest") {
  watchlist();
  if (!heads.length) {
    const missing = Object.entries(status.sources).filter(([, ok]) => !ok).map(([k]) => k);
    if (!status.running && !$("message").hasChildNodes()) say(missing.length ? `No briefing yet. Keys still missing: ${missing.join(", ")}.` : "No briefing yet.");
    if (source === server) fill("summary", button("Run the first briefing", () => act("Run"), "primary"));
    suggestionsEmpty();
    return;
  }
  const b = await source.briefing(id);
  $("sample").hidden = !b.sample;
  $("stamp").textContent = `Updated ${when(b.created_at)}`;
  filing("deals");
  for (const draw of [brief, suggestions, ratings, radar, deals, moves, congress, macro]) draw(b);
}
function suggestionsEmpty() {
  suggestions({screened: 0, suggestions: []});
  fill("suggestions", );
}

async function refresh() {
  await source.load();
  $("scanBtn").disabled = !!status.running;
  if (status.running) say(status.job === "briefing" ? "Gathering data. Free API limits make this take several minutes." : `Building a report on ${status.job}…`);
  else say(...status.last_error ? [status.last_error] : []);
  await show();
  if (status.running) {
    const job = status.job;
    setTimeout(() => refresh().then(() => {
      if (job !== "briefing" && !status.running && !status.last_error) openReport(reports.find(r => r.ticker === job));
    }).catch(fail), 1500);
  }
}

/* Search by company or ticker */

let listed;  // [ticker, name, name as plain words], largest companies first
const plain = s => s.toUpperCase().replace(/['’]/g, "").replace(/[^A-Z0-9]+/g, " ").trim();
const ALSO = {GOOGLE: "GOOGL", YOUTUBE: "GOOGL", FACEBOOK: "META", INSTAGRAM: "META", WHATSAPP: "META", TSMC: "TSM"};  // well known under another name

function companies() {
  return listed ??= source.symbols().then(rows => rows.map(([t, name]) => [t, name, plain(name)]), () => { listed = null; return []; });
}

function matches(text, rows) {
  const q = plain(text), found = [], names = new Set();
  if (!q) return found;
  for (const [ticker, name, words] of rows) {
    const t = plain(ticker);
    const rank = t === q || ALSO[q] === ticker ? 0 : (words + " ").startsWith(q + " ") ? 1 : words.startsWith(q) ? 2 : t.startsWith(q) ? 3 : (" " + words).includes(" " + q) ? 4 : 9;
    if (rank < 9) found.push({ticker, name, rank});
  }
  return found.sort((a, b) => a.rank - b.rank)  // keeps the largest first within a rank
    .filter(f => f.rank === 0 || f.rank === 3 || !names.has(f.name) && names.add(f.name));  // one line per company, not one per share class
}

function finder(form, box, pick, stars = false) {
  const out = el("div", {className: "found", hidden: true});
  form.append(out);
  const close = () => { out.hidden = true; };
  const choose = t => { box.value = ""; close(); box.blur(); pick(t); };
  const exactly = (text, found) => {  // funds and new listings are missing from the list, and QQQ must not turn into QQQX
    const t = text.trim().toUpperCase();
    return TICKER.test(t) && t.length < 7 && !found.some(f => f.rank < 3) ? [...found.slice(0, 7), {ticker: t, name: "Look up this exact ticker"}] : found;
  };
  const show = (found, hint) => {
    out.replaceChildren(...hint ? [el("p", {role: "status"}, hint)] : [], ...found.slice(0, 8).map(f => {
      const b = button("", () => choose(f.ticker));
      b.append(el("b", {}, f.ticker), el("span", {}, f.name));
      return el("div", {className: "hit"}, b, stars ? star(f.ticker) : null);
    }));
    out.hidden = !out.hasChildNodes();
  };
  box.onfocus = () => { companies(); if (box.value) box.oninput(); };
  box.oninput = async () => {
    const rows = await companies();
    show(exactly(box.value, matches(box.value, rows)));
  };
  form.onkeydown = e => {
    const step = {ArrowDown: 1, ArrowUp: -1}[e.key], items = [box, ...out.querySelectorAll("button:not(.star)")];
    if (e.key === "Escape") close();
    if (!step || out.hidden) return;
    e.preventDefault();
    items[Math.max(0, Math.min(items.length - 1, items.indexOf(document.activeElement) + step))].focus();
  };
  document.addEventListener("pointerdown", e => { if (!form.contains(e.target)) close(); });
  form.onsubmit = async e => {
    e.preventDefault();
    const text = box.value, t = text.trim().toUpperCase(), found = matches(text, await companies());
    const exact = found.filter(f => f.rank === 0);
    // "ICE" is one stock. "Ford" is a company with several share classes and look-alikes, so ask.
    if (exact.length && !found.some(f => f.rank === 1 && f.name !== exact[0].name)) return choose(exact[0].ticker);
    if (found.length === 1 && found[0].rank < 3) return choose(found[0].ticker);
    if (found.length) return show(exactly(text, found), "Which one do you mean?");
    if (TICKER.test(t) && !(await companies()).length) return choose(t);  // no list to check against
    show(exactly(text, []), "Not in the SEC's company list. Some funds are missing from it, so try the ticker.");
  };
}

// The newest report already on the page, if there is one
async function known(ticker) {
  const b = heads.length ? await source.briefing("latest") : null, m = market?.reports.get(same(ticker)) || (source === github ? await smallerOf(ticker).catch(() => null) : null);
  const all = [...reports.map(r => [r, r.created_at]), ...b ? [...b.reports, ...b.suggestions].map(r => [r, b.created_at]) : [], ...m ? [[m, m.created_at || market.created_at]] : []];
  return all.filter(([r]) => same(r.ticker) === same(ticker)).sort((x, y) => new Date(y[1]) - new Date(x[1]))[0];
}
async function lookup(t) {
  if (source === github && !market) await loadMarket().catch(() => {});
  const have = await known(t).catch(() => null);
  if (have) {
    try { return openReport(await full(have[0]), have[1]); } catch (e) { return toast(navigator.onLine ? `That did not work: ${e.message}` : `${t} is not saved on this phone. Try again with a signal.`); }
  }
  if (source === server) return act("Report", t);
  const name = (await companies()).find(([k]) => same(k) === same(t))?.[1];
  openBasics(t, source === github ? await basicsOf(t).catch(() => null) : null, name);
}
finder($("scan"), $("ticker"), lookup, true);

async function start() {
  tab("home");
  $("more").open = source === server;  // there, the briefing is the main thing
  await refresh();
  $("lock").hidden = true;
  $("app").hidden = false;
  if (source === server) return ["stocks", "news"].forEach(k => { $("tab-" + k).hidden = true; });
  drawStocks();
  if (!navigator.onLine) offline();
  for (const load of [loadMarket, loadNews]) load().catch(e => say(`Some of the page could not be loaded: ${e.message}`));
}

if (source === github) navigator.serviceWorker?.register("sw.js").catch(() => {});  // without it the page works, but only with a signal
addEventListener("online", () => say());
addEventListener("offline", offline);
function offline() { if (source === github) say("No connection. This is the last page saved on this phone."); }

if (source === server) {
  $("app").hidden = false;
  start().catch(fail);
} else {
  const KEY = "stock-intel-pro-passcode";
  for (const old of ["token", "waiting"]) localStorage.removeItem("stock-intel-pro-" + old);  // earlier versions sent requests to GitHub
  const unlock = async (passcode, remember) => {
    source.passcode = passcode;
    try {
      await start();
      if (remember) localStorage.setItem(KEY, passcode);
    } catch (e) {
      $("lock").hidden = false;
      const wrong = e.name === "OperationError";
      if (wrong) localStorage.removeItem(KEY);
      $("lockMessage").textContent = wrong ? "That passcode does not open this page." : `Could not load the page: ${e.message}`;
    }
  };
  $("lock").onsubmit = e => {
    e.preventDefault();
    $("lockMessage").textContent = "";
    unlock($("passcode").value, $("remember").checked);
  };
  const saved = localStorage.getItem(KEY);
  if (saved) unlock(saved, false); else $("lock").hidden = false;
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && source.iv && !$("panel").open && Date.now() - source.checked > 60_000) {
      const before = source.iv;
      source.load().then(() => { if (source.iv !== before) return show(); }).then(() => Promise.all([loadMarket(), loadNews()])).catch(() => {});
    }
  });
}
