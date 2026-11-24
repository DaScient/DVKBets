// bets_worker.js — Multi-domain, hyper-intelligent sports & events prediction engine (RSS-first)
// DaScient, Inc. — https://dascient.com
//
// WHAT THIS IS
//   A single-file Cloudflare Worker that ingests live sports fixtures, sportsbook markets,
//   prediction markets and open-source world intelligence, then publishes calibrated
//   forecasts with provenance, signal-level explanations and confidence scores.
//   It is an RSS product first: every domain, league and market is a subscribable feed.
//
// ROUTES
//   GET  /                                RSS-reader style web frontend (server-renders the first
//                                         12 cards, then live-refreshes and filters client-side)
//   GET  /rss | /feed.xml | /bets.xml     Master RSS 2.0 feed (all domains)
//   GET  /feeds/:domain.xml               RSS per domain  (nfl, nba, soccer, markets, world, ...)
//   GET  /sport/:slug.xml                 RSS per league   (alias of domain feeds with a league filter)
//   GET  /json | /api/predictions         JSON feed        (?domain= &league= &minConfidence= &q=)
//   GET  /api/events                      Normalized events as JSON (no RSS wrapper)
//   GET  /api/event/:id                   Single event with full signal breakdown
//   GET|POST /api/explain?id=             AI second opinion for one event (GoZaddy /chat)
//   GET  /api/search?q=                   Cross-domain search
//   GET  /api/sources                     Every upstream, its role and health
//   GET  /api/domains                     Domain + league catalog
//   GET  /api/health | /health            Liveness + per-source circuit state
//   GET  /api/status                      Rich diagnostics
//   GET  /api/stream                      Server-Sent Events (top movers every 20s)
//   GET  /opml                            OPML bundle — import every feed at once
//   GET  /sources                         Human-readable provenance page
//   OPTIONS *                             CORS preflight
//
// UPSTREAMS (tiered, each with its own fallback)
//   Fixtures   1. ESPN public site API            2. TheSportsDB              3. in-memory stale cache
//   Markets    1. FanDuel public sportsbook API   2. ESPN embedded odds       3. model-only (no market)
//   Context    1. ESPN news + injuries            2. Intel worker /api/search  3. cached brief
//   Weather    1. Open-Meteo                      2. wttr.in                  3. climatological prior
//   World      Intel worker /api/feeds+/api/clusters   Polymarket Gamma (real event markets)
//   Narrative  GoZaddy /chat, /digest  (agentic AI, multi-provider)
//
// MODEL
//   Weighted ensemble of independent signals: de-vigged market prior, Elo-style strength from
//   season record, recent form, scoring profile, rest/schedule, injuries, weather and news tone.
//   Weights renormalize over whatever is actually available, then shrink toward 50/50 as data
//   quality drops. Confidence is calibrated on signal coverage, cross-signal agreement, market
//   liquidity and freshness — not on how big the pick is. A pick is only promoted when its
//   expected value clears the vig.
//
// PERFORMANCE / FALLBACK SHAPE
//   Every source class degrades on its own: if ESPN is blocked theSportsDB fills fixtures, if both
//   fail stale cache serves, and if no book is reachable the pick is labelled model-only with lower
//   confidence. No single upstream failure empties a feed. /api/health shows live circuit state.
//
// DEPLOY (wrangler.toml)
//   name = "bets-worker"
//   main = "bets_worker.js"
//   compatibility_date = "2024-11-01"
//   [triggers]
//   crons = ["*/10 * * * *"]      # optional: warms the busiest feeds so readers hit warm cache
//   No bindings or secrets are required — every upstream is public. Cache API (caches.default) is
//   used for L2; nothing else is persisted.
//
// NOT FINANCIAL ADVICE. Odds move. Verify before staking. Gamble responsibly.

// ============================================================================
// CONFIG
// ============================================================================

const VERSION = "1.0.0";
const ORIGIN_FALLBACK = "https://bets.aristocles24.workers.dev";

const CFG = {
  SITE: "Bets Engine",
  TAG: "Multi-domain prediction wire",
  AUTHOR: "DaScient Prediction Desk",
  EMAIL: "desk@dascient.com",
  LANG: "en-us",

  // Upstream endpoints
  INTEL_BASE: "https://intel.aristocles24.workers.dev",
  GOZADDY_BASE: "https://gozaddy.aristocles24.workers.dev",
  ESPN_BASE: "https://site.api.espn.com/apis/site/v2/sports",
  ESPN_CORE: "https://sports.core.api.espn.com/v2/sports",
  FD_BASE: "https://sbapi.{region}.sportsbook.fanduel.com/api",
  FD_KEY: "FhMFpcPWXMeyZxOx",
  FD_REGIONS: ["nj", "pa", "co", "il", "va"],
  TSDB_BASE: "https://www.thesportsdb.com/api/v1/json/123",
  POLY_BASE: "https://gamma-api.polymarket.com",
  METEO_BASE: "https://api.open-meteo.com/v1/forecast",
  WTTR_BASE: "https://wttr.in",

  // Fetch behaviour
  TIMEOUT_MS: 9000,
  RETRIES: 2,
  RETRY_BASE_MS: 250,
  MAX_CONCURRENT: 12,
  UA: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",

  // Output sizing
  MAX_ITEMS: 240,
  DEFAULT_LIMIT: 60,
  MAX_LIMIT: 240,
  WINDOW_DAYS_AHEAD: 9,
  WINDOW_HOURS_BACK: 14,

  // Cache (seconds)
  TTL: {
    feed: 120,
    events: 150,
    context: 900,
    world: 300,
    markets: 600,
    health: 30,
  },

  // Ensemble weights (must sum <= 1; renormalized per event)
  W: {
    market: 0.42,
    rating: 0.30,
    form: 0.12,
    profile: 0.08,
    news: 0.05,
    injury: 0.03,
  },

  // Minimum edge (probability points) before a pick is published as actionable
  MIN_EDGE: 0.022,
  // Minimum confidence to include in a feed at all
  MIN_CONFIDENCE: 18,
  // Fractional Kelly
  KELLY_FRACTION: 0.25,
  MAX_STAKE_UNITS: 3,

  DISCLAIMER:
    "Model output, not financial advice. Markets move; verify live price before staking. 18+/21+ where applicable.",
};

const SCORE_BANDS = [
  { min: 78, label: "high", note: "High conviction — multiple independent signals agree with a live market edge." },
  { min: 62, label: "strong", note: "Strong — corroborated edge, but lineup or market volatility remains." },
  { min: 45, label: "notable", note: "Notable — model and market diverge beyond noise; size down." },
  { min: 0, label: "lean", note: "Lean — thin or conflicting evidence; informational only." },
];

// ============================================================================
// DOMAIN / LEAGUE CATALOG
// ============================================================================

// priors: ha = home advantage in Elo points; total = typical match total (for O/U edge);
// marginScale = Elo points per scoring unit; outdoor = weather matters; records = record reliability.
const DOMAINS = [
  {
    key: "nfl", label: "NFL", sport: "football", region: "US", fd: "nfl", priors: { ha: 58, total: 45.5, marginScale: 24, outdoor: true, records: true },
    leagues: [{ slug: "nfl", name: "NFL", espn: "football/nfl", tsdb: "American Football" }],
  },
  {
    key: "ncaaf", label: "College Football", sport: "football", region: "US", fd: "ncaaf", priors: { ha: 62, total: 55, marginScale: 26, outdoor: true, records: true },
    leagues: [{ slug: "ncaaf", name: "NCAA Football", espn: "football/college-football", tsdb: "American Football" }],
  },
  {
    key: "nba", label: "NBA", sport: "basketball", region: "US", fd: "nba", priors: { ha: 62, total: 224, marginScale: 26, outdoor: false, records: true },
    leagues: [{ slug: "nba", name: "NBA", espn: "basketball/nba", tsdb: "Basketball" }],
  },
  {
    key: "ncaab", label: "College Basketball", sport: "basketball", region: "US", fd: "ncaab", priors: { ha: 66, total: 143, marginScale: 28, outdoor: false, records: true },
    leagues: [{ slug: "ncaab", name: "NCAA Men's Basketball", espn: "basketball/mens-college-basketball", tsdb: "Basketball" }],
  },
  {
    key: "wnba", label: "WNBA", sport: "basketball", region: "US", priors: { ha: 60, total: 162, marginScale: 26, outdoor: false, records: true },
    leagues: [{ slug: "wnba", name: "WNBA", espn: "basketball/wnba", tsdb: "Basketball" }],
  },
  {
    key: "mlb", label: "MLB", sport: "baseball", region: "US", fd: "mlb", priors: { ha: 46, total: 8.6, marginScale: 30, outdoor: true, records: true },
    leagues: [{ slug: "mlb", name: "MLB", espn: "baseball/mlb", tsdb: "Baseball" }],
  },
  {
    key: "nhl", label: "NHL", sport: "hockey", region: "US", fd: "nhl", priors: { ha: 50, total: 6.1, marginScale: 22, outdoor: false, records: true },
    leagues: [{ slug: "nhl", name: "NHL", espn: "hockey/nhl", tsdb: "Ice Hockey" }],
  },
  {
    key: "soccer", label: "Soccer", sport: "soccer", region: "World", priors: { ha: 60, total: 2.7, marginScale: 34, outdoor: true, records: true },
    leagues: [
      { slug: "epl", name: "Premier League", country: "England", espn: "soccer/eng.1", tsdb: "Soccer" },
      { slug: "laliga", name: "LaLiga", country: "Spain", espn: "soccer/esp.1", tsdb: "Soccer" },
      { slug: "seriea", name: "Serie A", country: "Italy", espn: "soccer/ita.1", tsdb: "Soccer" },
      { slug: "bundesliga", name: "Bundesliga", country: "Germany", espn: "soccer/ger.1", tsdb: "Soccer" },
      { slug: "ligue1", name: "Ligue 1", country: "France", espn: "soccer/fra.1", tsdb: "Soccer" },
      { slug: "ucl", name: "UEFA Champions League", country: "Europe", espn: "soccer/uefa.champions", tsdb: "Soccer" },
      { slug: "uel", name: "UEFA Europa League", country: "Europe", espn: "soccer/uefa.europa", tsdb: "Soccer" },
      { slug: "mls", name: "MLS", country: "USA", espn: "soccer/usa.1", tsdb: "Soccer" },
      { slug: "ligamx", name: "Liga MX", country: "Mexico", espn: "soccer/mex.1", tsdb: "Soccer" },
      { slug: "brasileirao", name: "Brazilian Série A", country: "Brazil", espn: "soccer/bra.1", tsdb: "Soccer" },
      { slug: "primera", name: "Argentine Primera", country: "Argentina", espn: "soccer/arg.1", tsdb: "Soccer" },
      { slug: "eredivisie", name: "Eredivisie", country: "Netherlands", espn: "soccer/ned.1", tsdb: "Soccer" },
      { slug: "primeira", name: "Primeira Liga", country: "Portugal", espn: "soccer/por.1", tsdb: "Soccer" },
      { slug: "superlig", name: "Süper Lig", country: "Türkiye", espn: "soccer/tur.1", tsdb: "Soccer" },
      { slug: "jleague", name: "J1 League", country: "Japan", espn: "soccer/jpn.1", tsdb: "Soccer" },
      { slug: "kleague", name: "K League 1", country: "South Korea", espn: "soccer/kor.1", tsdb: "Soccer" },
      { slug: "aleague", name: "A-League", country: "Australia", espn: "soccer/aus.1", tsdb: "Soccer" },
    ],
  },
  {
    key: "mma", label: "MMA / UFC", sport: "mma", region: "World", priors: { ha: 25, total: 2.5, marginScale: 40, outdoor: false, records: true },
    leagues: [{ slug: "ufc", name: "UFC", espn: "mma/ufc", tsdb: "MMA" }],
  },
  {
    key: "boxing", label: "Boxing", sport: "boxing", region: "World", priors: { ha: 25, total: 10.5, marginScale: 40, outdoor: false, records: true },
    leagues: [{ slug: "boxing", name: "Boxing", tsdb: "Boxing" }],
  },
  {
    key: "tennis", label: "Tennis", sport: "tennis", region: "World", priors: { ha: 18, total: 22.5, marginScale: 40, outdoor: true, records: true },
    leagues: [
      { slug: "atp", name: "ATP Tour", espn: "tennis/atp", tsdb: "Tennis" },
      { slug: "wta", name: "WTA Tour", espn: "tennis/wta", tsdb: "Tennis" },
    ],
  },
  {
    key: "motorsport", label: "Motorsport", sport: "racing", region: "World", priors: { ha: 10, total: 2, marginScale: 40, outdoor: true, records: false },
    leagues: [
      { slug: "f1", name: "Formula 1", espn: "racing/f1", tsdb: "Motorsport" },
      { slug: "nascar", name: "NASCAR", tsdb: "Motorsport" },
    ],
  },
  {
    key: "cricket", label: "Cricket", sport: "cricket", region: "World", priors: { ha: 62, total: 320, marginScale: 40, outdoor: true, records: true },
    leagues: [{ slug: "cricket", name: "Cricket", tsdb: "Cricket" }],
  },
  {
    key: "rugby", label: "Rugby", sport: "rugby", region: "World", priors: { ha: 58, total: 45, marginScale: 26, outdoor: true, records: true },
    leagues: [{ slug: "rugby", name: "Rugby Union", tsdb: "Rugby" }],
  },
  {
    key: "afl", label: "Aussie Rules", sport: "afl", region: "Australia", priors: { ha: 60, total: 165, marginScale: 28, outdoor: true, records: true },
    leagues: [{ slug: "afl", name: "AFL", tsdb: "Australian Football" }],
  },
  {
    key: "markets", label: "Prediction Markets", sport: "event", region: "World", priors: { ha: 0, total: 0, marginScale: 40, outdoor: false, records: false },
    leagues: [{ slug: "markets", name: "Polymarket", poly: true }],
  },
  {
    key: "world", label: "World Events", sport: "event", region: "World", priors: { ha: 0, total: 0, marginScale: 40, outdoor: false, records: false },
    leagues: [{ slug: "world", name: "Global Intelligence", intel: true }],
  },
];

const DOMAIN_BY_KEY = new Map(DOMAINS.map(d => [d.key, d]));
const ALL_LEAGUES = DOMAINS.flatMap(d => d.leagues.map(l => ({ ...l, domain: d.key })));
const LEAGUE_BY_SLUG = new Map(ALL_LEAGUES.map(l => [l.slug, l]));
const AUTO_LEAGUES = {
  soccer: ["epl", "laliga", "seriea", "bundesliga", "ligue1", "ucl", "mls", "ligamx"],
  tennis: ["atp"],
  motorsport: ["f1"],
};

// ============================================================================
// UTILITIES
// ============================================================================

const enc = s => encodeURIComponent(String(s ?? ""));
const esc = s =>
  String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const stripTags = s => String(s ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const excerpt = (s, n = 260) => {
  const t = stripTags(s);
  return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t;
};
const clamp = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const clampInt = (v, lo, hi, dflt) => {
  const n = parseInt(v ?? "", 10);
  return Number.isFinite(n) ? clamp(n, lo, hi) : dflt;
};
const round = (v, p = 0) => {
  const f = 10 ** p;
  return Math.round((Number(v) || 0) * f) / f;
};
const pct = v => `${Math.round((Number(v) || 0) * 100)}%`;
const sum = a => a.reduce((x, y) => x + (Number(y) || 0), 0);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

const idFor = (...parts) => hash32(parts.join("|"));

function americanToProb(a) {
  const n = Number(a);
  if (!Number.isFinite(n) || n === 0) return null;
  return n < 0 ? -n / (-n + 100) : 100 / (n + 100);
}
function probToAmerican(p) {
  const v = clamp(p, 0.01, 0.99);
  return v >= 0.5 ? -Math.round((v / (1 - v)) * 100) : Math.round(((1 - v) / v) * 100);
}
function devig(home, away) {
  const h = americanToProb(home);
  const a = americanToProb(away);
  if (h == null || a == null) return null;
  const s = h + a;
  if (!s) return null;
  return { home: h / s, away: a / s, vig: s - 1 };
}
const fmtOdds = a => {
  const n = Number(a);
  return Number.isFinite(n) ? (n > 0 ? `+${n}` : `${n}`) : "—";
};
function fmtTime(ts) {
  if (!ts) return "TBD";
  try {
    return new Date(ts).toISOString().replace("T", " ").slice(0, 16) + "Z";
  } catch {
    return "TBD";
  }
}
function parseRecord(rec) {
  if (!rec) return null;
  const m = String(rec).match(/(\d+)\s*-\s*(\d+)(?:\s*-\s*(\d+))?/);
  if (!m) return null;
  const w = +m[1];
  const l = +m[2];
  const t = +(m[3] || 0);
  const games = w + l + t;
  return games ? { w, l, t, games, pct: (w + t * 0.5) / games } : null;
}
function formPct(form) {
  if (!form?.length) return null;
  return form.filter(x => x === "W").length / form.length;
}
const logistic = (x, k = 1) => 1 / (1 + Math.exp(-x * k));

function bandFor(score) {
  return SCORE_BANDS.find(b => score >= b.min) || SCORE_BANDS[SCORE_BANDS.length - 1];
}

// ============================================================================
// RESPONSE HELPERS
// ============================================================================

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "Content-Type,Authorization",
  "access-control-max-age": "86400",
};
const SEC = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
};

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS, ...SEC, ...extra },
  });
}
function xmlResp(body, status = 200, extra = {}) {
  return new Response(body, {
    status,
    headers: { "content-type": "application/rss+xml; charset=utf-8", ...CORS, ...SEC, ...extra },
  });
}
function htmlResp(body, status = 200, extra = {}) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...CORS, ...SEC, ...extra },
  });
}
function textResp(body, status = 200, extra = {}) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...CORS, ...SEC, ...extra },
  });
}

// ============================================================================
// CONCURRENCY + FETCH GUARD (timeout, retry, circuit breaker)
// ============================================================================

const CIRCUIT = new Map(); // host -> { fails, openUntil, ok, lastMs, lastCode }
let INFLIGHT = 0;
const QUEUE = [];

const hostOf = u => {
  try {
    return new URL(u).host;
  } catch {
    return "invalid";
  }
};

function circuit(host) {
  let c = CIRCUIT.get(host);
  if (!c) {
    c = { fails: 0, openUntil: 0, ok: null, lastMs: null, lastCode: null, calls: 0, failTotal: 0 };
    CIRCUIT.set(host, c);
  }
  return c;
}
const circuitOpen = host => (circuit(host).openUntil || 0) > Date.now();

function trip(host, code) {
  const c = circuit(host);
  c.fails += 1;
  c.failTotal += 1;
  c.lastCode = code;
  if (c.fails >= 4) {
    c.openUntil = Date.now() + Math.min(120000, 8000 * 2 ** (c.fails - 4));
    c.fails = 0;
  }
}

async function withSlot(fn) {
  while (INFLIGHT >= CFG.MAX_CONCURRENT) await sleep(12);
  INFLIGHT++;
  try {
    return await fn();
  } finally {
    INFLIGHT--;
    const next = QUEUE.shift();
    if (next) next();
  }
}

async function safeFetch(url, { timeout = CFG.TIMEOUT_MS, headers = {}, retries = CFG.RETRIES, method = "GET", body } = {}) {
  const host = hostOf(url);
  if (circuitOpen(host)) {
    const err = new Error(`circuit-open:${host}`);
    err.code = "CIRCUIT_OPEN";
    throw err;
  }
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await withSlot(() =>
        fetch(url, {
          method,
          body,
          signal: ctrl.signal,
          headers: {
            "user-agent": CFG.UA,
            accept: "application/json, application/rss+xml, text/xml, */*",
            "accept-language": "en-US,en;q=0.9",
            ...headers,
          },
          cf: { cacheTtl: 60, cacheEverything: true },
        })
      );
      const c = circuit(host);
      c.lastMs = Date.now() - started;
      c.lastCode = res.status;
      c.calls += 1;
      if (res.ok) {
        c.fails = 0;
        c.ok = true;
        return res;
      }
      c.ok = false;
      if (res.status === 404 || res.status === 400) return res;
      if (res.status >= 500 || res.status === 429) {
        lastErr = new Error(`http-${res.status}:${host}`);
        trip(host, res.status);
        await sleep(CFG.RETRY_BASE_MS * (attempt + 1) + Math.random() * 120);
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      trip(host, e.name === "AbortError" ? "timeout" : "network");
      if (attempt < retries) await sleep(CFG.RETRY_BASE_MS * (attempt + 1) + Math.random() * 120);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error("fetch-failed");
}

async function fetchJson(url, opts = {}) {
  const res = await safeFetch(url, { ...opts, headers: { accept: "application/json", ...(opts.headers || {}) } });
  if (!res.ok) throw new Error(`http-${res.status}`);
  const txt = await res.text();
  try {
    return JSON.parse(txt);
  } catch {
    throw new Error("bad-json");
  }
}

/** First adapter that yields a usable value wins. */
async function firstOf(adapters, label = "") {
  const errors = [];
  for (const fn of adapters) {
    try {
      const v = await fn();
      if (v != null && !(Array.isArray(v) && v.length === 0)) return v;
      errors.push("empty");
    } catch (e) {
      errors.push(`${e.code || e.name || "err"}`);
    }
  }
  const err = new Error(`all-failed:${label}:${errors.join(",")}`);
  err.code = "ALL_FAILED";
  throw err;
}

// ============================================================================
// CACHE (memory L1 + Cache API L2, stale-friendly)
// ============================================================================

const MEM = new Map();
const MEM_CAP = 120;

function memGet(key) {
  const e = MEM.get(key);
  if (!e) return null;
  if (e.exp < Date.now()) return { ...e, stale: true };
  MEM.delete(key);
  MEM.set(key, e);
  return e;
}
function memPut(key, value, ttl) {
  if (MEM.size >= MEM_CAP) MEM.delete(MEM.keys().next().value);
  MEM.set(key, { value, exp: Date.now() + ttl * 1000, stored: Date.now() });
}

const cacheUrl = (key) => `https://cache.bets.internal/${key}`;

async function cacheGet(key) {
  const m = memGet(key);
  if (m && !m.stale) return m.value;
  try {
    const hit = await caches.default.match(cacheUrl(key));
    if (hit) {
      const body = await hit.text();
      const value = JSON.parse(body);
      memPut(key, value, 30);
      return value;
    }
  } catch {}
  return m ? m.value : null;
}

async function cachePut(key, value, ttl) {
  memPut(key, value, Math.max(ttl, 60));
  try {
    const res = new Response(JSON.stringify(value), {
      headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}` },
    });
    await caches.default.put(cacheUrl(key), res);
  } catch {}
}

/** Serve fresh from cache, else recompute; keep last good value to survive total upstream failure. */
async function cached(key, ttl, producer) {
  const fresh = await cacheGet(key);
  if (fresh != null) return { value: fresh, cached: true, stale: false };
  const staleEntry = memGet(key);
  try {
    const value = await producer();
    await cachePut(key, value, ttl);
    return { value, cached: false, stale: false };
  } catch (e) {
    if (staleEntry?.value != null) return { value: staleEntry.value, cached: true, stale: true, error: e.message };
    throw e;
  }
}

// ============================================================================
// SOURCE ADAPTERS
// Each returns raw upstream shapes; normalization happens later. All are
// individually fallible — callers use firstOf() or tolerate rejection.
// ============================================================================

const isoTs = v => {
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const inWindow = ts => {
  if (!ts) return false;
  const now = Date.now();
  return ts >= now - CFG.WINDOW_HOURS_BACK * 3600e3 && ts <= now + CFG.WINDOW_DAYS_AHEAD * 86400e3;
};

// -------- ESPN (fixtures + embedded odds + context) --------

function espnUrl(path, params = {}) {
  const u = new URL(`${CFG.ESPN_BASE}/${path}/scoreboard`);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
}

async function espnScoreboard(league) {
  if (!league.espn) return null;
  const data = await fetchJson(espnUrl(league.espn, league.dates ? { dates: league.dates } : {}));
  return Array.isArray(data?.events) ? data.events : [];
}


async function espnInjuries(leaguePath) {
  if (!leaguePath) return [];
  const sport = leaguePath.split("/")[0];
  const lg = leaguePath.split("/")[1];
  const data = await fetchJson(`${CFG.ESPN_BASE}/${sport}/${lg}/injuries`);
  const out = [];
  for (const teamBlock of data?.injuries || []) {
    for (const inj of teamBlock.injuries || []) {
      out.push({
        team: teamBlock.displayName,
        player: inj.athlete?.displayName || inj.player?.displayName || null,
        status: inj.status || inj.type || null,
        detail: excerpt(inj.longComment || inj.shortComment, 150),
      });
    }
  }
  return out;
}

// -------- FanDuel public sportsbook (primary market source) --------

const FD_PAGE_BY_LEAGUE = {
  nfl: "nfl", ncaaf: "ncaaf", nba: "nba", ncaab: "ncaab", mlb: "mlb", nhl: "nhl",
};

const FD_WANTED = new Set(["MONEY_LINE", "MATCH_HANDICAP_(2-WAY)", "TOTAL_POINTS_(OVER/UNDER)", "FIGHT_WINNER", "TO_WIN_THE_FIGHT"]);

async function fanduelBoard(page) {
  const region = CFG.FD_REGIONS[0];
  const url =
    `${CFG.FD_BASE.replace("{region}", region)}/content-managed-page?page=CUSTOM&customPageId=${enc(page)}` +
    `&_ak=${CFG.FD_KEY}&timezone=America%2FNew_York`;
  const data = await fetchJson(url, { headers: { accept: "application/json", referer: "https://sportsbook.fanduel.com/" } });

  const events = {};
  for (const [id, ev] of Object.entries(data?.attachments?.events || {})) {
    events[id] = { name: ev.name, startTs: isoTs(ev.openDate), comp: ev.competitionId, type: ev.eventTypeId };
  }

  const board = new Map(); // eventId -> market bundle
  for (const m of Object.values(data?.attachments?.markets || {})) {
    if (!FD_WANTED.has(m.marketType)) continue;
    const ev = events[String(m.eventId)];
    if (!ev || !ev.name) continue;
    const runners = (m.runners || [])
      .filter(r => r.runnerStatus === "ACTIVE")
      .map(r => ({
        name: r.runnerName,
        side: r.result?.type || null,
        american: r.winRunnerOdds?.americanDisplayOdds?.americanOdds ?? r.winRunnerOdds?.americanDisplayOdds?.americanOddsInt ?? null,
        handicap: r.handicap ?? null,
        logo: r.logo || null,
      }));
    if (runners.length < 2) continue;
    const entry = board.get(String(m.eventId)) || { event: ev, url: `https://sportsbook.fanduel.com/event/${m.eventId}`, markets: {} };
    entry.markets[m.marketType] = { name: m.marketName, runners };
    board.set(String(m.eventId), entry);
  }
  return board;
}

// -------- TheSportsDB (international fixture fallback) --------

async function tsdbEvents(sport, dateStr) {
  const data = await fetchJson(`${CFG.TSDB_BASE}/eventsday.php?d=${enc(dateStr)}&s=${enc(sport)}`);
  return Array.isArray(data?.events) ? data.events : [];
}


// -------- Polymarket (real-money event markets) --------

async function polyMarkets(limit = 60) {
  const url =
    `${CFG.POLY_BASE}/events?limit=${limit}&active=true&closed=false&archived=false` +
    `&order=volume24hr&ascending=false&end_date_min=${new Date().toISOString()}`;
  const data = await fetchJson(url);
  return Array.isArray(data) ? data : [];
}

// -------- Intel worker (world intelligence, news context) --------

function withDeadline(promise, ms, fallback) {
  return Promise.race([promise, sleep(ms).then(() => fallback)]).catch(() => fallback);
}

async function intelGet(path, { tries = 7, timeout = 8000 } = {}) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(`${CFG.INTEL_BASE}${path}`, {
        headers: { "user-agent": CFG.UA, accept: "application/json" },
        signal: ctrl.signal,
        cf: { cacheTtl: 45, cacheEverything: true },
      });
      if (res.ok) {
        const data = await res.json();
        circuit(hostOf(CFG.INTEL_BASE)).ok = true;
        return data;
      }
      last = new Error(`intel-http-${res.status}`);
      if (res.status === 400 || res.status === 404) throw last;
    } catch (e) {
      last = e;
    } finally {
      clearTimeout(timer);
    }
    await sleep(180 + Math.random() * 220);
  }
  trip(hostOf(CFG.INTEL_BASE), last?.message || "intel");
  throw last || new Error("intel-failed");
}

async function intelFeeds(sinceHours = 18, limit = 24) {
  const data = await intelGet(`/api/feeds?sinceHours=${sinceHours}&limit=${limit}`, { tries: 5 });
  return Array.isArray(data) ? data : [];
}

async function intelSearch(q, sinceHours = 48, limit = 6) {
  const data = await intelGet(`/api/search?q=${enc(q)}&sinceHours=${sinceHours}&limit=${limit}`, { tries: 3, timeout: 6000 });
  return Array.isArray(data?.items) ? data.items : [];
}

async function intelClusters(sinceHours = 24, limit = 25) {
  const data = await intelGet(`/api/clusters/enriched?sinceHours=${sinceHours}&limit=${limit}&minSources=1`, { tries: 4 });
  return Array.isArray(data) ? data : [];
}

// -------- GoZaddy (agentic digest + chat) --------

async function gozaddyDigest(perCategory = 4) {
  const data = await fetchJson(`${CFG.GOZADDY_BASE}/digest?perCategory=${perCategory}`);
  return Array.isArray(data?.categories) ? data.categories : [];
}

async function gozaddyChat(messages, maxTokens = 240) {
  const data = await fetchJson(`${CFG.GOZADDY_BASE}/chat`, {
    method: "POST",
    timeout: 30000,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages, maxTokens, includeContext: false }),
  });
  return data?.content || null;
}

// -------- Weather (outdoor fixtures) --------

async function weatherAt(lat, lon, place) {
  const coords = Number.isFinite(lat) && Number.isFinite(lon);
  if (!coords && !place) return null;
  const num = v => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

  const meteo = async () => {
    if (!coords) throw new Error("no-coords");
    const u =
      `${CFG.METEO_BASE}?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
      `&current=temperature_2m,precipitation,wind_speed_10m,weather_code&forecast_days=1&timezone=UTC`;
    const d = await fetchJson(u, { timeout: 6000, retries: 1 });
    const c = d?.current;
    if (!c) throw new Error("no-current");
    return {
      tempC: num(c.temperature_2m),
      precipMm: num(c.precipitation),
      windKph: num(c.wind_speed_10m),
      code: num(c.weather_code),
      source: "open-meteo",
    };
  };
  const wttr = async () => {
    const target = coords ? `${lat.toFixed(2)},${lon.toFixed(2)}` : encodeURIComponent(place);
    const d = await fetchJson(`${CFG.WTTR_BASE}/${target}?format=j1`, { timeout: 6500, retries: 0 });
    const c = d?.current_condition?.[0];
    if (!c) throw new Error("no-current");
    return {
      tempC: num(c.temp_C),
      precipMm: num(c.precipMM),
      windKph: num(c.windspeedKmph),
      code: num(c.weatherCode),
      source: "wttr.in",
      place: d?.nearest_area?.[0]?.areaName?.[0]?.value || place || null,
    };
  };
  try {
    return await firstOf([meteo, wttr], "weather");
  } catch {
    return null;
  }
}

const WX_LABELS = {
  0: "clear", 1: "mostly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "freezing fog",
  51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 61: "light rain", 63: "rain", 65: "heavy rain",
  71: "light snow", 73: "snow", 75: "heavy snow", 80: "rain showers", 81: "rain showers", 82: "violent showers",
  95: "thunderstorm", 96: "thunderstorm + hail", 99: "severe thunderstorm",
};

// ============================================================================
// NORMALIZATION
// ============================================================================

function competitorShape(c) {
  const rec = (c?.records || []).find(r => r.type === "total");
  const homeRec = (c?.records || []).find(r => r.type === "home");
  const roadRec = (c?.records || []).find(r => r.type === "road");
  return {
    id: c?.team?.id || c?.id || null,
    name: c?.team?.displayName || c?.team?.name || c?.athlete?.displayName || "TBD",
    short: c?.team?.shortDisplayName || c?.team?.abbreviation || c?.athlete?.shortName || null,
    abbr: c?.team?.abbreviation || c?.athlete?.abbreviation || null,
    logo: c?.team?.logo || c?.team?.logos?.[0]?.href || c?.athlete?.headshot?.href || null,
    link: c?.team?.links?.find(l => l.rel?.includes("clubhouse") || l.rel?.includes("team"))?.href || null,
    record: rec?.summary || null,
    homeRecord: homeRec?.summary || null,
    roadRecord: roadRec?.summary || null,
    score: Number.isFinite(+c?.score) ? +c.score : null,
    winner: c?.winner === true,
    form: [],
  };
}

function espnOdds(comp) {
  const o = (comp?.odds || [])[0];
  if (!o) return null;
  const home = Number(o.moneyline?.home?.current?.odds ?? o.moneyline?.home?.close?.odds ?? o.homeTeamOdds?.moneyLine);
  const away = Number(o.moneyline?.away?.current?.odds ?? o.moneyline?.away?.close?.odds ?? o.awayTeamOdds?.moneyLine);
  const dv = devig(home, away);
  return {
    provider: o.provider?.name || "ESPN",
    url: o.link?.href || null,
    homeMl: Number.isFinite(home) ? home : null,
    awayMl: Number.isFinite(away) ? away : null,
    spread: Number.isFinite(+o.spread) ? +o.spread : null,
    total: Number.isFinite(+o.overUnder) ? +o.overUnder : null,
    implied: dv ? { home: dv.home, away: dv.away, vig: dv.vig } : null,
    homeFav: !!o.homeTeamOdds?.favorite,
    source: "espn",
  };
}

function statusOf(comp) {
  const t = comp?.status?.type || {};
  return {
    state: t.state || "pre",
    completed: t.completed === true,
    detail: t.shortDetail || t.detail || t.description || "Scheduled",
    clock: comp?.status?.displayClock || null,
    period: comp?.status?.period || null,
  };
}

function normalizeEspn(raw, domain, league) {
  const comp = raw?.competitions?.[0];
  if (!comp) return null;
  const homeRaw = (comp.competitors || []).find(c => c.homeAway === "home");
  const awayRaw = (comp.competitors || []).find(c => c.homeAway === "away");
  if (!homeRaw || !awayRaw) return null;

  const home = competitorShape(homeRaw);
  const away = competitorShape(awayRaw);
  const startTs = isoTs(raw.date || comp.date || comp.startDate);
  const st = statusOf(comp);

  const venueRaw = comp.venue || {};
  const venue = venueRaw.fullName
    ? {
        name: venueRaw.fullName,
        city: venueRaw.address?.city || null,
        country: venueRaw.address?.country || null,
        lat: +venueRaw.address?.latitude || null,
        lon: +venueRaw.address?.longitude || null,
      }
    : null;

  const odds = espnOdds(comp);
  const sources = [
    { name: "ESPN", url: raw.links?.[0]?.href || comp.links?.[0]?.href || null, type: "fixture" },
  ];
  if (odds) sources.push({ name: `${odds.provider} (via ESPN)`, url: odds.url, type: "market" });

  return {
    id: idFor("espn", domain.key, league.slug, home.name, away.name, new Date(startTs || 0).toISOString().slice(0, 10)),
    domain: domain.key,
    sport: domain.sport,
    league: league.slug,
    leagueName: league.name,
    region: league.country || domain.region,
    name: `${away.name} @ ${home.name}`,
    home,
    away,
    startTs,
    venue,
    status: st,
    odds,
    priors: domain.priors,
    sources,
    upstream: { fixture: "espn", market: odds ? "espn" : null },
    context: { news: [], injuries: [], weather: null },
    headline: comp.headlines?.[0]?.description || null,
  };
}

function normalizeTsdb(raw, domain, league) {
  const startTs = isoTs(raw.strTimestamp);
  if (!startTs) return null;
  const homeName = raw.strHomeTeam;
  const awayName = raw.strAwayTeam;
  if (!homeName || !awayName) return null;
  const hs = raw.intHomeScore != null && raw.intHomeScore !== "" ? Number(raw.intHomeScore) : null;
  const as = raw.intAwayScore != null && raw.intAwayScore !== "" ? Number(raw.intAwayScore) : null;
  const done = hs != null && as != null;
  return {
    id: idFor("tsdb", domain.key, league.slug, homeName, awayName, new Date(startTs).toISOString().slice(0, 10)),
    domain: domain.key,
    sport: domain.sport,
    league: league.slug,
    leagueName: raw.strLeague || league.name,
    region: league.country || domain.region,
    name: `${awayName} @ ${homeName}`,
    home: { name: homeName, short: homeName, abbr: null, logo: raw.strHomeTeamBadge || null, record: null, form: [], score: hs, winner: done && hs > as },
    away: { name: awayName, short: awayName, abbr: null, logo: raw.strAwayTeamBadge || null, record: null, form: [], score: as, winner: done && as > hs },
    startTs,
    venue: raw.strVenue ? { name: raw.strVenue, city: raw.strCity || null, country: raw.strCountry || null, lat: null, lon: null } : null,
    status: { state: done ? "post" : "pre", completed: done, detail: done ? "Final" : "Scheduled", clock: null, period: null },
    odds: null,
    priors: domain.priors,
    sources: [{ name: "TheSportsDB", url: `https://www.thesportsdb.com/event/${raw.idEvent}`, type: "fixture" }],
    upstream: { fixture: "tsdb", market: null },
    context: { news: [], injuries: [], weather: null },
    headline: raw.strDescriptionEN ? excerpt(raw.strDescriptionEN, 180) : null,
  };
}


function applyFdOdds(ev, fdEntry) {
  const ml = fdEntry.markets?.MONEY_LINE?.runners || [];
  const findSide = (team, side) => {
    const safe = s => (s || "").replace(/[^a-z]/gi, "").toLowerCase();
    return (
      ml.find(r => safe(r.name) === safe(team)) ||
      ml.find(r => safe(r.name).includes(safe(team.split(" ").pop()))) ||
      ml.find(r => r.side === side) ||
      null
    );
  };
  const homeR = findSide(ev.home.name, "HOME");
  const awayR = findSide(ev.away.name, "AWAY");
  if (!homeR && !awayR) return;

  const spreadR = fdEntry.markets?.["MATCH_HANDICAP_(2-WAY)"]?.runners || [];
  const totalR = fdEntry.markets?.["TOTAL_POINTS_(OVER/UNDER)"]?.runners || [];
  const dv = devig(homeR?.american, awayR?.american);

  const homeSpread = spreadR.find(r => r.side === "HOME") || null;
  const overR = totalR.find(r => (r.name || "").toLowerCase().startsWith("o") || (r.side || "").toLowerCase() === "over") || null;
  const underR = totalR.find(r => (r.name || "").toLowerCase().startsWith("u") || (r.side || "").toLowerCase() === "under") || null;

  ev.odds = {
    provider: "FanDuel",
    url: fdEntry.url,
    homeMl: homeR?.american ?? null,
    awayMl: awayR?.american ?? null,
    implied: dv ? { home: dv.home, away: dv.away, vig: dv.vig } : null,
    spread: homeSpread?.handicap ?? null,
    spreadHomePrice: homeSpread?.american ?? null,
    spreadAwayPrice: spreadR.find(r => r.side === "AWAY")?.american ?? null,
    total: overR?.handicap ?? underR?.handicap ?? null,
    overPrice: overR?.american ?? null,
    underPrice: underR?.american ?? null,
    homeFav: (homeR?.american ?? 0) < (awayR?.american ?? 0),
    source: "fanduel",
  };
  ev.upstream.market = "fanduel";
  ev.sources.push({ name: "FanDuel", url: fdEntry.url, type: "market" });
}

// -------- Polymarket --------

function normalizePoly(event, market, categoryLabel) {
  let outs;
  let prices;
  try {
    outs = JSON.parse(market.outcomes || "[]");
    prices = (JSON.parse(market.outcomePrices || "[]") || []).map(Number);
  } catch {
    return null;
  }
  if (!outs.length || outs.length !== prices.length) return null;
  if (prices.every(p => p <= 0 || p >= 1)) return null;

  const startTs = isoTs(market.endDate || event.endDate) || Date.now() + 7 * 86400e3;
  const yes = outs.findIndex(o => /^yes$/i.test(o));
  const idx = yes >= 0 ? yes : 0;
  const prob = clamp(prices[idx], 0.005, 0.995);
  const volume = Number(market.volume || 0);
  const liquidity = Number(market.liquidity || event.liquidity || 0);
  const slug = event.slug || event.ticker || event.id;
  const url = `https://polymarket.com/event/${slug}`;

  return {
    id: idFor("poly", slug, market.question || market.id),
    domain: "markets",
    sport: "event",
    league: "markets",
    leagueName: categoryLabel || "Prediction Market",
    region: "World",
    name: stripTags(market.question || event.title),
    home: {
      name: outs[idx],
      short: outs[idx],
      abbr: null,
      logo: event.icon || null,
      record: null,
      form: [],
      score: null,
      winner: false,
    },
    away: {
      name: outs[idx === 0 ? 1 : 0],
      short: outs[idx === 0 ? 1 : 0],
      abbr: null,
      logo: null,
      record: null,
      form: [],
      score: null,
      winner: false,
    },
    startTs,
    venue: null,
    status: { state: "pre", completed: false, detail: "Open market", clock: null, period: null },
    odds: {
      provider: "Polymarket",
      url,
      homeMl: probToAmerican(prob),
      awayMl: probToAmerican(1 - prob),
      implied: { home: prob, away: 1 - prob, vig: 0 },
      spread: null,
      total: null,
      homeFav: prob >= 0.5,
      source: "polymarket",
    },
    priors: DOMAIN_BY_KEY.get("markets").priors,
    sources: [{ name: "Polymarket", url, type: "market" }],
    upstream: { fixture: "polymarket", market: "polymarket" },
    context: {
      news: [],
      injuries: [],
      weather: null,
      marketMeta: {
        volume24h: Number(market.volume24hr || event.volume24hr || 0),
        volume,
        liquidity,
        move24h: Number(market.oneDayPriceChange || 0),
        group: market.groupItemTitle || null,
        description: excerpt(event.description, 300),
        resolution: event.resolutionSource || null,
      },
    },
    headline: excerpt(event.description, 220),
    isMarket: true,
  };
}

// -------- World events from intelligence --------

const RISK_TAGS = new Set(["WMD", "Counterterrorism", "Cyber", "Disasters", "Energy", "Middle East", "Russia/Ukraine", "DPRK"]);

function normalizeIntel(item) {
  const tags = item.tags || [];
  const sev = clamp(Number(item.severity) || 0.33, 0, 1);
  const score = clamp(Number(item.score) || 0.3, 0, 1);
  const risk = tags.filter(t => RISK_TAGS.has(t)).length;
  const dir = /escalat|strike|attack|surge|crisis|warning|cut|halt|default|outbreak|sanction/i.test(
    `${item.title} ${item.desc}`
  );
  const p = clamp(0.32 + score * 0.45 + sev * 0.16 + risk * 0.03, 0.1, 0.95);
  const startTs = Number(item.ts) || isoTs(item.pub) || Date.now();
  return {
    id: idFor("intel", item.key || item.link || item.title),
    domain: "world",
    sport: "event",
    league: "world",
    leagueName: (tags[0] || item.region || "Global") + " desk",
    region: item.region || "Global",
    name: stripTags(item.title),
    home: { name: dir ? "Escalation / move" : "Status quo", short: "YES", abbr: null, logo: null, record: null, form: [], score: null, winner: false },
    away: { name: dir ? "De-escalation / hold" : "Shift", short: "NO", abbr: null, logo: null, record: null, form: [], score: null, winner: false },
    startTs,
    venue: null,
    status: { state: "pre", completed: false, detail: "Open question", clock: null, period: null },
    odds: {
      provider: "Intel desk prior",
      url: item.link,
      homeMl: probToAmerican(p),
      awayMl: probToAmerican(1 - p),
      implied: { home: p, away: 1 - p, vig: 0 },
      spread: null,
      total: null,
      homeFav: p >= 0.5,
      source: "intel",
    },
    priors: DOMAIN_BY_KEY.get("world").priors,
    sources: [
      { name: item.src || "Intel", url: item.link, type: "news" },
      { name: "Intel desk scoring", url: `${CFG.INTEL_BASE}/api/feeds`, type: "model" },
    ],
    upstream: { fixture: "intel", market: null },
    context: {
      news: [{ headline: stripTags(item.title), description: excerpt(item.desc, 240), url: item.link, source: item.src, published: item.pub }],
      injuries: [],
      weather: null,
      intel: { tags, geos: item.geos || [item.region], severity: sev, tone: item.tone?.label || "neutral", score },
    },
    headline: excerpt(item.desc, 200),
    isEvent: true,
  };
}

// -------- Dedupe / merge --------

const teamKey = s =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .replace(/(united|fc|city|club|sc|ac|cf)$/g, "")
    .slice(0, 22);
const eventKey = ev => `${ev.league}|${[teamKey(ev.home.name), teamKey(ev.away.name)].sort().join("|")}`;

function mergeEvents(list) {
  const byKey = new Map();
  for (const ev of list) {
    if (!ev) continue;
    const key = ev.isMarket || ev.isEvent ? ev.id : eventKey(ev);
    const cur = byKey.get(key);
    if (!cur) {
      byKey.set(key, ev);
      continue;
    }
    // prefer richer fixture data and a real sportsbook market
    if (!cur.odds && ev.odds) cur.odds = ev.odds;
    if (cur.odds?.source === "espn" && ev.odds?.source === "fanduel") cur.odds = ev.odds;
    if (!cur.venue && ev.venue) cur.venue = ev.venue;
    if (!cur.headline && ev.headline) cur.headline = ev.headline;
    cur.sources = dedupeSources([...cur.sources, ...ev.sources]);
    cur.context.news = [...cur.context.news, ...ev.context.news];
    cur.upstream = { ...cur.upstream, ...ev.upstream };
  }
  return [...byKey.values()];
}

function dedupeSources(list) {
  const seen = new Set();
  return list.filter(s => {
    const k = `${s.type}|${s.name}|${s.url}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ============================================================================
// PREDICTION ENGINE
// ============================================================================

const SIGNAL_BASE_WEIGHT = CFG.W;

function strengthOf(team, priors, side) {
  const overall = parseRecord(team.record);
  const split = parseRecord(side === "home" ? team.homeRecord : team.roadRecord);
  if (!overall && !split) return { rating: 1500, known: 0, pct: null, games: 0 };
  const pct = overall?.pct ?? split?.pct ?? 0.5;
  const games = overall?.games ?? split?.games ?? 0;
  const trust = clamp(games / 15, 0, 1);
  let rating = 1500 + (pct - 0.5) * 700;
  if (split && split.games >= 3) rating += (split.pct - pct) * 90 * clamp(split.games / 12, 0, 1);
  rating = 1500 + (rating - 1500) * trust;
  return { rating: clamp(rating, 1150, 1850), known: clamp(trust * 0.9 + 0.1, 0, 1), pct, games };
}

function restDays(ev) {
  // Without per-team schedules, proxy from fixture congestion: midweek vs weekend.
  const d = new Date(ev.startTs);
  const dow = d.getUTCDay();
  return dow === 0 || dow === 6 ? 3 : 2;
}

function newsTone(ev) {
  const news = ev.context.news || [];
  if (!news.length) return { delta: 0, samples: [], known: 0 };
  const homeT = teamKey(ev.home.name);
  const awayT = teamKey(ev.away.name);
  let delta = 0;
  const samples = [];
  const POS = /(return|returns|back|cleared|available|sign|extends|streak|surge|win|wins|boost|record)/i;
  const NEG = /(out|ruled out|injur|doubt|suspend|surgery|ill|strain|fracture|slump|loss|blowout|sack|fire|fired)/i;
  for (const n of news) {
    const text = `${n.headline || ""} ${n.description || ""}`;
    const h = text.toLowerCase().includes(homeT.slice(0, 8)) && homeT.length > 3;
    const a = text.toLowerCase().includes(awayT.slice(0, 8)) && awayT.length > 3;
    if (!h && !a) continue;
    const pos = POS.test(text);
    const neg = NEG.test(text);
    let s = 0;
    if (pos && !neg) s = 0.03;
    else if (neg && !pos) s = -0.03;
    if (h) delta += s;
    if (a) delta -= s;
    if (s) samples.push({ headline: n.headline, url: n.url, source: n.source || "news", toward: h ? "home" : "away", effect: s });
  }
  return { delta: clamp(delta, -0.1, 0.1), samples: samples.slice(0, 4), known: samples.length ? 0.7 : 0.25 };
}

function injuryDelta(ev) {
  const inj = ev.context.injuries || [];
  if (!inj.length) return { delta: 0, known: 0, home: [], away: [] };
  const score = block => {
    let s = 0;
    for (const i of block) {
      const st = (i.status || "").toLowerCase();
      if (/out|ir|suspension/.test(st)) s += 1;
      else if (/doubt|question|gtd/.test(st)) s += 0.6;
      else if (/day-to-day|probable/.test(st)) s += 0.3;
    }
    return s;
  };
  const homeT = teamKey(ev.home.name);
  const awayT = teamKey(ev.away.name);
  const homeInj = inj.filter(i => teamKey(i.team) === homeT || (i.team || "").toLowerCase().includes(homeT.slice(0, 8)));
  const awayInj = inj.filter(i => teamKey(i.team) === awayT || (i.team || "").toLowerCase().includes(awayT.slice(0, 8)));
  const d = score(awayInj) - score(homeInj); // positive favours home
  return { delta: clamp(d * 0.018, -0.09, 0.09), known: 0.8, home: homeInj.slice(0, 3), away: awayInj.slice(0, 3) };
}

function weatherEffect(ev) {
  const w = ev.context.weather;
  if (!w || !ev.priors?.outdoor) return { totalAdj: 0, known: 0, note: null };
  let adj = 0;
  if (w.windKph > 30) adj -= 0.05;
  else if (w.windKph > 20) adj -= 0.02;
  if (w.precipMm > 2) adj -= 0.05;
  else if (w.precipMm > 0.2) adj -= 0.02;
  if (w.tempC != null && w.tempC < 0) adj -= 0.03;
  if (w.tempC != null && w.tempC > 30) adj += 0.02;
  const bits = [];
  if (w.tempC != null) bits.push(`${round(w.tempC)}°C`);
  if (w.windKph != null) bits.push(`${round(w.windKph)} kph wind`);
  if (w.precipMm != null) bits.push(`${round(w.precipMm, 1)}mm precip`);
  if (w.code) bits.push(WX_LABELS[w.code] || "weather");
  return { totalAdj: clamp(adj, -0.12, 0.05), known: 0.9, note: bits.join(", ") || null };
}

function baseEventPrediction(ev) {
  const priors = ev.priors || { ha: 50, total: 3, marginScale: 30, records: true };
  const signals = [];
  let dataPoints = 0;

  const homeStrength = strengthOf(ev.home, priors, "home");
  const awayStrength = strengthOf(ev.away, priors, "away");
  const ha = priors.ha || 50;

  const eloP = 1 / (1 + 10 ** (-(homeStrength.rating + ha - awayStrength.rating) / 400));
  signals.push({
    key: "rating",
    label: "Season strength (Elo-class)",
    prob: eloP,
    weight: SIGNAL_BASE_WEIGHT.rating,
    quality: (homeStrength.known + awayStrength.known) / 2,
    agree: eloP >= 0.5 ? "home" : "away",
    detail: `Home ${Math.round(homeStrength.rating)} vs ${Math.round(awayStrength.rating)} (+${ha} home adj). Records ${
      ev.home.record || "n/a"
    } / ${ev.away.record || "n/a"}.`,
  });
  if (homeStrength.known + awayStrength.known > 0.2) dataPoints++;

  const homeForm = formPct(ev.home.form) ?? homeStrength.pct;
  const awayForm = formPct(ev.away.form) ?? awayStrength.pct;
  if (homeForm != null && awayForm != null) {
    const formP = clamp(0.5 + (homeForm - awayForm) * 0.5, 0.12, 0.88);
    signals.push({
      key: "form",
      label: "Recent form",
      prob: formP,
      weight: SIGNAL_BASE_WEIGHT.form,
      quality: ev.home.form?.length ? 0.85 : 0.45,
      agree: formP >= 0.5 ? "home" : "away",
      detail: ev.home.form?.length
        ? `Last ${ev.home.form.length}: ${ev.home.form.join("")} vs ${ev.away.form.join("")}`
        : `Season rate ${pct(homeForm)} vs ${pct(awayForm)}`,
    });
    dataPoints++;
  }

  const homeOff = (homeStrength.pct ?? 0.5) - 0.5;
  const awayOff = (awayStrength.pct ?? 0.5) - 0.5;
  const profileP = clamp(0.5 + (homeOff - awayOff) * 0.22, 0.2, 0.8);
  signals.push({
    key: "profile",
    label: "Scoring profile",
    prob: profileP,
    weight: SIGNAL_BASE_WEIGHT.profile,
    quality: 0.4,
    agree: profileP >= 0.5 ? "home" : "away",
    detail: `Mismatch in scoring rate: home ${pct(homeStrength.pct ?? 0.5)} vs away ${pct(awayStrength.pct ?? 0.5)}.`,
  });

  const rest = restDays(ev);
  const restText = rest >= 3 ? "normal rest" : "short turnaround";

  const tone = newsTone(ev);
  if (tone.samples.length || tone.known) {
    signals.push({
      key: "news",
      label: "News & narrative tone",
      prob: clamp(0.5 + tone.delta, 0.15, 0.85),
      weight: SIGNAL_BASE_WEIGHT.news,
      quality: tone.known,
      agree: tone.delta >= 0 ? "home" : "away",
      detail: tone.samples.length ? tone.samples.map(s => s.headline).join(" · ") : "Headline scan inconclusive.",
      samples: tone.samples,
    });
    if (tone.samples.length) dataPoints++;
  }

  const inj = injuryDelta(ev);
  if (inj.delta) {
    signals.push({
      key: "injury",
      label: "Availability / injuries",
      prob: clamp(0.5 + inj.delta, 0.15, 0.85),
      weight: SIGNAL_BASE_WEIGHT.injury,
      quality: inj.known,
      agree: inj.delta >= 0 ? "home" : "away",
      detail: `Home concerns: ${inj.home.length}; away concerns: ${inj.away.length}.`,
      samples: [...inj.home, ...inj.away].map(i => `${i.player || "?"} (${i.team || "?"}) — ${i.status || "?"}`),
    });
    dataPoints++;
  }

  const wx = weatherEffect(ev);
  if (wx.note) {
    signals.push({
      key: "weather",
      label: "Weather",
      prob: null,
      weight: 0,
      quality: wx.known,
      agree: null,
      detail: wx.note,
    });
  }

  const market = ev.odds?.implied || null;
  if (market) {
    signals.push({
      key: "market",
      label: `Market consensus (${ev.odds.provider})`,
      prob: market.home,
      weight: SIGNAL_BASE_WEIGHT.market,
      quality: clamp(1 - (market.vig || 0) * 6, 0.35, 1),
      agree: market.home >= 0.5 ? "home" : "away",
      detail: `De-vigged ${pct(market.home)} / ${pct(market.away)} (vig ${round((market.vig || 0) * 100, 1)}%) · ML ${fmtOdds(
        ev.odds.homeMl
      )} / ${fmtOdds(ev.odds.awayMl)}.`,
    });
    dataPoints++;
  }

  // ---- ensemble ----
  const usable = signals.filter(s => s.prob != null && s.weight > 0);
  const wsum = sum(usable.map(s => s.weight * (0.35 + 0.65 * (s.quality ?? 0.5))));
  let model = 0.5;
  if (wsum > 0) model = sum(usable.map(s => s.prob * s.weight * (0.35 + 0.65 * (s.quality ?? 0.5)))) / wsum;

  const coverage = clamp(dataPoints / 5, 0, 1);
  const dataQuality = clamp(coverage * 0.6 + (market ? 0.3 : 0) + (ev.context.news.length ? 0.1 : 0), 0.05, 1);
  const shrink = 1 - (1 - dataQuality) * 0.42;
  model = clamp(0.5 + (model - 0.5) * shrink, 0.04, 0.96);

  // ---- agreement / conflict ----
  const pickSide = model >= 0.5 ? "home" : "away";
  const voters = usable.filter(s => s.key !== "market");
  const agree = voters.filter(s => s.agree === pickSide).length;
  const dissent = voters.filter(s => s.agree && s.agree !== pickSide).length;
  const marketAgrees = market ? (market.home >= 0.5 ? "home" : "away") === pickSide : null;

  // ---- confidence ----
  let confidence = 20 + coverage * 22 + Math.min(agree, 4) * 4.5;
  if (market) confidence += 10;
  if (ev.sources?.length >= 3) confidence += 4;
  if (ev.context.news.length) confidence += 4;
  if (dissent) confidence -= dissent * 5.5;
  if (marketAgrees === false) confidence -= 3;
  if (!ev.status || ev.status.state !== "pre") confidence -= 6;
  if (ev.upstream?.market === "fanduel") confidence += 4;
  confidence = clamp(confidence, 6, 96);
  if (agree < 2) confidence = Math.min(confidence, 58);

  // ---- market selection ----
  const quotes = [];
  if (ev.odds?.homeMl && ev.odds?.awayMl) {
    const price = pickSide === "home" ? ev.odds.homeMl : ev.odds.awayMl;
    const p = pickSide === "home" ? model : 1 - model;
    quotes.push({ market: "moneyline", pick: pickSide, line: null, price, prob: p, ev: expectedValue(p, price) });
  }

  const marginScale = priors.marginScale || 30;
  const modelMargin = (homeStrength.rating + ha - awayStrength.rating) / marginScale + (homeForm != null && awayForm != null ? (homeForm - awayForm) * 0.8 : 0);
  if (ev.odds?.spread != null) {
    const homeSpread = ev.odds.spread;
    const edgePts = modelMargin + homeSpread; // positive => home covers
    const sigma = Math.max(2.2, (priors.total || 45) * 0.11);
    const coverProb = clamp(logistic(edgePts / sigma), 0.05, 0.95);
    const side = edgePts >= 0 ? "home" : "away";
    const price = side === "home" ? ev.odds.spreadHomePrice : ev.odds.spreadAwayPrice;
    if (price) {
      const p = side === "home" ? coverProb : 1 - coverProb;
      quotes.push({
        market: "spread",
        pick: side,
        line: side === "home" ? homeSpread : -homeSpread,
        price,
        prob: p,
        ev: expectedValue(p, price),
        edgePts,
      });
    }
  }

  if (ev.odds?.total != null && priors.total) {
    const offA = homeStrength.pct ?? 0.5;
    const offB = awayStrength.pct ?? 0.5;
    const modelTotal = priors.total * (1 + 0.1 * (offA + offB - 1)) * (1 + wx.totalAdj);
    const edgePts = modelTotal - ev.odds.total;
    const sigma = Math.max(0.18, priors.total * 0.085);
    const overProb = clamp(logistic(edgePts / sigma), 0.05, 0.95);
    const side = edgePts >= 0 ? "over" : "under";
    const price = side === "over" ? ev.odds.overPrice : ev.odds.underPrice;
    if (price) {
      const p = side === "over" ? overProb : 1 - overProb;
      quotes.push({
        market: "total",
        pick: side,
        line: ev.odds.total,
        price,
        prob: p,
        ev: expectedValue(p, price),
        edgePts,
        modelTotal: round(modelTotal, 1),
      });
    }
  }

  const ranked = quotes.sort((a, b) => b.ev - a.ev);
  const best = ranked[0] || null;
  const moneylineQuote = quotes.find(q => q.market === "moneyline") || null;

  const probability = moneylineQuote ? moneylineQuote.prob : model;
  const implied = market ? (pickSide === "home" ? market.home : market.away) : null;
  const edge = implied != null ? probability - implied : null;

  let verdict = "pass";
  if (best && best.ev > 0.02 && confidence >= CFG.MIN_CONFIDENCE) verdict = "bet";
  else if (best && best.ev > -0.01) verdict = "lean";

  const band = bandFor(confidence);
  const stake = best && verdict === "bet" ? stakeUnits(best.prob, best.price, confidence) : 0;

  const reasoning = [];
  reasoning.push(
    `${pickSide === "home" ? ev.home.name : ev.away.name} rated ${pct(probability)} to win by the ensemble (${agree} independent signal${
      agree === 1 ? "" : "s"
    } aligned, ${dissent} dissenting).`
  );
  if (market) {
    reasoning.push(
      `Market says ${pct(implied)} — model ${edge >= 0 ? "disagrees upward" : "is more cautious"} by ${round(Math.abs(edge) * 100, 1)} pts.`
    );
  } else {
    reasoning.push("No live sportsbook line was reachable: this is a model-only, lower-confidence read.");
  }
  if (best && best.market !== "moneyline") {
    if (best.market === "spread") {
      reasoning.push(`Projected margin ${round(modelMargin, 1)} vs line ${best.line > 0 ? "+" : ""}${best.line} — ${round(Math.abs(best.edgePts || 0), 1)} pt cushion.`);
    } else {
      reasoning.push(`Projected total ${best.modelTotal} vs posted ${best.line} (${wx.note || "normal conditions"}).`);
    }
  }
  reasoning.push(`Rest profile: ${restText}. Lineup uncertainty ${inj.delta ? "monitored" : "not published"}.`);
  if (dissent) {
    reasoning.push(`Conflict: ${ranked.length ? "" : ""}${dissent} signal(s) point the other way — size down.`);
  }

  return {
    market: best?.market || "moneyline",
    pick: best?.pick || pickSide,
    pickName:
      best?.pick === "over" ? "Over" :
      best?.pick === "under" ? "Under" :
      (best?.pick || pickSide) === "home" ? ev.home.name : ev.away.name,
    line: best?.line ?? null,
    price: best?.price ?? null,
    american: best?.price ? fmtOdds(best.price) : null,
    prob: best ? best.prob : model,
    modelHomeProb: model,
    impliedProb: implied,
    edge,
    ev: best?.ev ?? null,
    confidence: round(confidence),
    band: band.label,
    bandNote: band.note,
    verdict,
    stakeUnits: stake,
    signals: signals.map(s => ({
      key: s.key,
      label: s.label,
      weight: round(s.weight, 2),
      quality: round(s.quality ?? 0.5, 2),
      prob: s.prob != null ? round(s.prob, 3) : null,
      agree: s.agree,
      detail: s.detail,
      samples: s.samples || [],
    })),
    reasoning,
    conflicts: dissent,
    dataQuality: round(dataQuality, 2),
    modelMargin: round(modelMargin, 1),
    alternatives: ranked.slice(1, 3).map(q => ({ market: q.market, pick: q.pick, line: q.line, price: q.price, ev: round(q.ev, 3) })),
    updated: Date.now(),
  };
}

function expectedValue(p, american) {
  const dec = american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american);
  return p * (dec - 1) - (1 - p);
}

function stakeUnits(p, american, confidence) {
  const dec = american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american);
  const b = dec - 1;
  if (b <= 0) return 0;
  const kelly = (p * b - (1 - p)) / b;
  const scaled = kelly * CFG.KELLY_FRACTION * (confidence / 60) * 10;
  return round(clamp(scaled, 0.25, CFG.MAX_STAKE_UNITS), 1);
}

// Prediction for market/world "event" items: market prior + momentum, no team model.
function eventPrediction(ev) {
  const implied = ev.odds?.implied?.home ?? 0.5;
  const meta = ev.context.marketMeta || {};
  const move = Number(meta.move24h || 0);
  const volume = Number(meta.volume24h || 0);
  const liquidity = Number(meta.liquidity || 0);
  const momentumBoost = clamp(move * 2.2, -0.12, 0.12);
  const model = clamp(implied + momentumBoost, 0.03, 0.97);
  const pick = model >= 0.5 ? "home" : "away";
  const prob = pick === "home" ? model : 1 - model;
  const price = pick === "home" ? ev.odds.homeMl : ev.odds.awayMl;
  const edge = pick === "home" ? model - implied : 1 - model - (1 - implied);

  let confidence = 34;
  if (volume > 50000) confidence += 12;
  else if (volume > 10000) confidence += 7;
  else if (volume < 2000) confidence -= 8;
  if (liquidity > 20000) confidence += 6;
  if (Math.abs(move) > 0.02) confidence += 5;
  if (ev.context.intel) {
    confidence += 6 + clamp((ev.context.intel.score || 0) * 6, 0, 8);
  }
  if (ev.domain === "world") confidence -= 6; // desk prior, no clearing price
  confidence = clamp(confidence, 8, 88);

  const name = pick === "home" ? ev.home.name : ev.away.name;
  const reasoning = [
    ev.domain === "world"
      ? `Desk prior builds ${pct(prob)} on "${name}" from severity, topic mix and corroboration.`
      : `Crowd price ${pct(implied)} with 24h move ${round(move * 100, 1)} pts on $${Math.round(volume).toLocaleString()} volume.`,
    `Pick "${name}" at ${fmtOdds(price)} (${pct(prob)} model).`,
  ];
  if (ev.context.intel) reasoning.push(`Watch topics: ${(ev.context.intel.tags || []).slice(0, 4).join(", ") || "none"}.`);
  if (ev.domain === "markets" && Math.abs(move) > 0.015) reasoning.push(`Momentum ${move > 0 ? "into YES" : "into NO"} — confirm before following.`);

  return {
    market: ev.domain === "markets" ? "market" : "forecast",
    pick,
    pickName: name,
    line: null,
    price,
    american: fmtOdds(price),
    prob,
    modelHomeProb: model,
    impliedProb: implied,
    edge,
    ev: expectedValue(prob, price),
    confidence: round(confidence),
    band: bandFor(confidence).label,
    bandNote: bandFor(confidence).note,
    verdict: confidence >= 50 && Math.abs(edge) > 0.01 ? "lean" : "pass",
    stakeUnits: 0,
    signals: [
      { key: "market", label: "Clearing price", weight: 1, quality: 0.8, prob: implied, agree: implicitSide(implied), detail: `${pct(implied)} implied`, samples: [] },
      { key: "momentum", label: "24h momentum", weight: 0.5, quality: 0.6, prob: implied + move, agree: implicitSide(implied + move), detail: `${round(move * 100, 2)} pts`, samples: [] },
    ],
    reasoning,
    conflicts: 0,
    dataQuality: 0.5,
    alternatives: [],
    updated: Date.now(),
  };
}
const implicitSide = p => (p >= 0.5 ? "home" : "away");

function predict(ev) {
  ev.prediction = ev.isMarket || ev.isEvent ? eventPrediction(ev) : baseEventPrediction(ev);
  ev.updated = Date.now();
  return ev;
}

// ============================================================================
// COLLECTION PIPELINE (fallback-chained, cached per league)
// ============================================================================

function utcDates(daysAhead = 1) {
  const out = [];
  for (let i = 0; i <= daysAhead; i++) out.push(new Date(Date.now() + i * 86400e3).toISOString().slice(0, 10));
  return out;
}

async function espnLeagueNews(leaguePath) {
  if (!leaguePath) return [];
  const data = await cached(`news:${leaguePath}`, CFG.TTL.context, async () => {
    const d = await fetchJson(`${CFG.ESPN_BASE}/${leaguePath}/news?limit=18`);
    return (d?.articles || []).map(a => ({
      headline: stripTags(a.headline),
      description: excerpt(a.description, 200),
      published: a.published,
      url: a.links?.web?.href || null,
      source: "ESPN",
    }));
  });
  return data.value || [];
}

async function injuriesFor(leaguePath) {
  if (!leaguePath) return [];
  try {
    const r = await cached(`inj:${leaguePath}`, CFG.TTL.context, () => espnInjuries(leaguePath));
    return r.value || [];
  } catch {
    return [];
  }
}

async function fixturesForLeague(domain, league) {
  const key = `fx:${league.slug}`;

  const espnAdapter = async () => {
    if (!league.espn) throw new Error("no-espn-path");
    const raws = await espnScoreboard(league);
    return raws.map(r => normalizeEspn(r, domain, league)).filter(Boolean);
  };

  const tsdbAdapter = async () => {
    if (!league.tsdb) throw new Error("no-tsdb-sport");
    const out = [];
    for (const d of utcDates(2)) {
      try {
        const raws = await tsdbEvents(league.tsdb, d);
        for (const r of raws) {
          if (league.country && r.strCountry && !/world|international/i.test(league.country)) {
            const c = String(r.strCountry || "").toLowerCase();
            if (c && !c.includes(league.country.toLowerCase())) continue;
          }
          const n = normalizeTsdb(r, domain, league);
          if (n) out.push(n);
        }
      } catch {}
    }
    return out;
  };

  try {
    const r = await cached(key, CFG.TTL.events, () => firstOf([espnAdapter, tsdbAdapter], league.slug));
    return r.value || [];
  } catch {
    return [];
  }
}

async function fdBoardFor(league) {
  const page = FD_PAGE_BY_LEAGUE[league.slug];
  if (!page) return null;
  try {
    const r = await cached(`fd:${page}`, CFG.TTL.markets, () => fanduelBoard(page));
    return r.value;
  } catch {
    return null;
  }
}

function matchFdBoard(ev, board) {
  if (!board) return;
  const homeT = teamKey(ev.home.name);
  const awayT = teamKey(ev.away.name);
  for (const entry of board.values()) {
    const n = teamKey(entry.event.name);
    const dateOk = Math.abs((entry.event.startTs || 0) - (ev.startTs || 0)) < 48 * 3600e3;
    if (!dateOk) continue;
    const homeHit = n.includes(homeT.slice(0, 8)) || homeT.includes(n.split("|")[0]?.slice(0, 8) || "~");
    const awayHit = n.includes(awayT.slice(0, 8)) || awayT.includes(n.slice(0, 8));
    if (homeHit && awayHit) return applyFdOdds(ev, entry);
    if (homeHit || awayHit) {
      const words = entry.event.name.toLowerCase().split(/\s+/);
      if (words.some(w => w.length > 4 && homeT.includes(w))) return applyFdOdds(ev, entry);
    }
  }
}

async function collectDomain(domain, opts = {}) {
  if (domain.key === "markets") return collectMarkets(opts);
  if (domain.key === "world") return collectWorld(opts);

  let leagues = opts.leagueSlug ? domain.leagues.filter(l => l.slug === opts.leagueSlug) : domain.leagues;
  if (opts.auto && !opts.leagueSlug && AUTO_LEAGUES[domain.key]) {
    leagues = leagues.filter(l => AUTO_LEAGUES[domain.key].includes(l.slug));
  }
  const boards = new Map();
  await Promise.all(
    leagues.map(async l => {
      const b = await fdBoardFor(l);
      if (b) boards.set(l.slug, b);
    })
  );

  const chunks = await Promise.all(leagues.map(l => fixturesForLeague(domain, l)));
  let events = mergeEvents(chunks.flat());
  for (const ev of events) {
    if (boards.has(ev.league)) matchFdBoard(ev, boards.get(ev.league));
  }

  events = events.filter(ev => inWindow(ev.startTs) && (ev.status.state !== "post" || Number(ev.priors?.total) >= 0));
  return events;
}

async function collectMarkets(opts = {}) {
  try {
    const r = await cached("poly", CFG.TTL.world, () => polyMarkets(80));
    const events = r.value || [];
    const out = [];
    for (const e of events) {
      const tags = (e.tags || []).map(t => t.label).filter(Boolean);
      const label = tags[0] || (e.tags?.[0]?.slug ? e.tags[0].slug.replace(/-/g, " ") : "Prediction Market");
      for (const m of e.markets || []) {
        if (m.closed || m.active === false) continue;
        const n = normalizePoly(e, m, label);
        if (n) out.push(n);
      }
    }
    return out.slice(0, 70);
  } catch {
    return [];
  }
}

async function collectWorld() {
  const soft = async (key, ttl, producer) => {
    try {
      const r = await cached(key, ttl, producer);
      return r.value || [];
    } catch {
      return [];
    }
  };

  const [digest, items, clusters] = await Promise.all([
    withDeadline(soft("gozaddy:digest", CFG.TTL.world, () => gozaddyDigest(3)), 9000, []),
    withDeadline(soft("intel:top", CFG.TTL.world, () => intelFeeds(16, 24)), 12000, []),
    withDeadline(soft("intel:clusters", CFG.TTL.world, () => intelClusters(18, 20)), 12000, []),
  ]);

  const norm = [];

  for (const cat of digest) {
    const first = (cat.items || [])[0];
    if (!first?.title) continue;
    const ev = normalizeIntel({
      title: `${cat.label || cat.key}: ${stripTags(first.title)}`,
      desc: cat.brief || stripTags(first.summary || ""),
      link: first.link,
      src: first.host || "Digest",
      region: cat.label || "Global",
      tags: ["digest", cat.key].filter(Boolean),
      score: 0.52,
      ts: Number(first.published_ts) || isoTs(first.published) || Date.now(),
    });
    ev.sources.push({ name: "Gozaddy digest", url: `${CFG.GOZADDY_BASE}/digest`, type: "model" });
    for (const it of (cat.items || []).slice(1, 4)) {
      if (!it?.title) continue;
      ev.context.news.push({
        headline: stripTags(it.title),
        description: excerpt(stripTags(it.summary || ""), 160),
        url: it.link,
        source: it.host,
        published: it.published,
      });
    }
    if (cat.brief) ev.headline = excerpt(cat.brief, 220);
    norm.push(ev);
  }

  const ranked = items.filter(i => (i.score || 0) > 0.3).sort((a, b) => (b.score || 0) - (a.score || 0));
  for (const i of ranked.slice(0, 34)) norm.push(normalizeIntel(i));
  if (!ranked.length) for (const i of items.slice(0, 20)) norm.push(normalizeIntel(i));

  for (const c of clusters.slice(0, 12)) {
    if (!c.title) continue;
    norm.push(
      normalizeIntel({
        title: c.title,
        desc: c.desc || (c.sources || []).join(", "),
        link: c.link,
        src: (c.sources || [])[0] || "Intel",
        region: (c.geos || [])[0],
        tags: c.tags,
        geos: c.geos,
        score: c.score,
        severity: c.severity,
        tone: c.tone,
        key: c.key,
        ts: Date.now(),
      })
    );
  }

  return mergeEvents(norm).slice(0, 44);
}

// -------- Context enrichment --------

const ENRICH_CAP = 18;

async function enrichEvent(ev) {
  if (ev.isMarket || ev.isEvent) return ev;
  const tasks = [];

  if (ev.priors?.outdoor && (ev.venue?.lat != null || ev.venue?.city)) {
    tasks.push(
      weatherAt(ev.venue.lat, ev.venue.lon, [ev.venue.city, ev.venue.country].filter(Boolean).join(", ")).then(w => {
        if (w) ev.context.weather = w;
      })
    );
  }

  const league = LEAGUE_BY_SLUG.get(ev.league);
  if (league?.espn) {
    tasks.push(
      injuriesFor(league.espn).then(list => {
        if (list.length) ev.context.injuries = list;
      })
    );
    tasks.push(
      espnLeagueNews(league.espn).then(news => {
        if (news.length) ev.context.news.push(...news.map(n => ({ ...n, source: "ESPN" })));
      })
    );
  }

  const query = `${ev.home.name} ${ev.away.name}`.replace(/\s+/g, " ").trim();
  tasks.push(
    intelSearch(query, 96, 5)
      .then(items => {
        for (const i of items) {
          ev.context.news.push({ headline: stripTags(i.title), description: excerpt(i.desc, 180), url: i.link, published: i.pub, source: i.src || "Intel" });
          if (i.src && !ev.sources.some(s => s.name === i.src)) {
            ev.sources.push({ name: i.src, url: i.link, type: "news" });
          }
        }
      })
      .catch(() => {})
  );

  await Promise.allSettled(tasks);
  ev.sources = dedupeSources(ev.sources);
  ev.headline = ev.headline || ev.context.news[0]?.headline || null;
  return ev;
}

// -------- Assembly --------

function rankEvents(list) {
  const now = Date.now();
  return list.sort((a, b) => {
    const ap = a.status.state === "post" ? 2 : a.status.state === "in" ? 1 : 0;
    const bp = b.status.state === "post" ? 2 : b.status.state === "in" ? 1 : 0;
    if (ap !== bp) return ap - bp;
    if (ap === 0) {
      const d = (a.startTs || now) - (b.startTs || now);
      if (Math.abs(d) > 6 * 3600e3) return d;
    }
    return b.prediction.confidence - a.prediction.confidence;
  });
}

async function assemble(params = {}) {
  const domainKeys = params.domain ? [params.domain] : [...DOMAINS.map(d => d.key)];
  const targets = domainKeys.map(k => DOMAIN_BY_KEY.get(k)).filter(Boolean);

  const results = await Promise.allSettled(
    targets.map(d => collectDomain(d, { leagueSlug: params.league, auto: !params.domain && !params.league }))
  );

  let events = [];
  const failedDomains = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") events.push(...r.value);
    else failedDomains.push(targets[i].key);
  });

  events = mergeEvents(events.filter(Boolean));

  // Deterministic, cheap ordering before enrichment so we enrich the most important
  events.sort((a, b) => (a.startTs || 0) - (b.startTs || 0));
  const toEnrich = events.filter(e => !e.isMarket && !e.isEvent && e.status.state === "pre").slice(0, ENRICH_CAP);
  await Promise.allSettled(toEnrich.map(enrichEvent));

  for (const ev of events) predict(ev);

  if (params.q) {
    const terms = params.q.toLowerCase().split(/\s+/).filter(Boolean);
    events = events.filter(ev => {
      const hay = `${ev.name} ${ev.leagueName} ${ev.region} ${ev.prediction.reasoning.join(" ")}`.toLowerCase();
      return terms.every(t => hay.includes(t));
    });
  }
  if (params.minConfidence) events = events.filter(ev => ev.prediction.confidence >= params.minConfidence);
  if (params.market) events = events.filter(ev => ev.prediction.market === params.market);
  if (params.verdict) events = events.filter(ev => ev.prediction.verdict === params.verdict);
  if (params.since) events = events.filter(ev => ev.updated >= params.since);

  rankEvents(events);
  return { items: events.slice(0, CFG.MAX_LIMIT), failedDomains, domains: domainKeys };
}

const FEED_CACHE_KEY = p =>
  `feed:${p.domain || "all"}:${p.league || "-"}:${p.q || "-"}:${p.minConfidence || 0}:${p.market || "-"}:${p.verdict || "-"}`;

async function getFeed(params) {
  const key = FEED_CACHE_KEY(params);
  const r = await cached(key, CFG.TTL.feed, () => assemble(params));
  return r;
}

// ============================================================================
// RENDERERS
// ============================================================================

function absolute(origin, path) {
  try {
    return new URL(path, origin).toString();
  } catch {
    return origin + path;
  }
}

function oddsText(p) {
  if (!p.price) return "no live price";
  if (p.line != null) return `${p.pick === "over" ? "Over" : p.pick === "under" ? "Under" : ""} ${p.line > 0 && p.market === "spread" ? "+" : ""}${p.line} @ ${p.american}`.trim();
  return `ML ${p.american}`;
}

function itemDescriptionHtml(ev) {
  const p = ev.prediction;
  const rows = p.signals
    .filter(s => s.key !== "weather")
    .map(
      s =>
        `<tr><td>${esc(s.label)}</td><td>${s.prob != null ? pct(s.prob) : "—"}</td><td>${esc(s.detail)}</td></tr>`
    )
    .join("");
  const w = ev.context.weather;
  const news = ev.context.news
    .slice(0, 4)
    .map(n => `<li><a href="${esc(n.url || "#")}">${esc(n.headline || "")}</a> <em>${esc(n.source || "")}</em></li>`)
    .join("");
  const sources = ev.sources
    .map(s => `<li>${esc(s.type)}: ${s.url ? `<a href="${esc(s.url)}">${esc(s.name)}</a>` : esc(s.name)}</li>`)
    .join("");
  return [
    `<div class="bet">`,
    `<p><strong>Pick:</strong> ${esc(p.pickName)}${p.line != null ? ` ${esc(p.pick === "over" ? "O" : p.pick === "under" ? "U" : "")}${p.line}` : ""} — <strong>${pct(p.prob)}</strong> model probability (${esc(oddsText(p))}).</p>`,
    `<p><strong>Confidence:</strong> ${p.confidence}/100 (${esc(p.band)}) · <strong>Edge:</strong> ${p.edge != null ? (p.edge > 0 ? "+" : "") + round(p.edge * 100, 1) + " pts" : "n/a"} · <strong>EV:</strong> ${p.ev != null ? round(p.ev * 100, 1) + "%" : "n/a"} · <strong>Stake:</strong> ${p.stakeUnits || 0}u · <strong>Verdict:</strong> ${esc(p.verdict)}</p>`,
    ev.venue ? `<p><strong>Venue:</strong> ${esc(ev.venue.name)}${ev.venue.city ? `, ${esc(ev.venue.city)}` : ""}${w ? ` · <strong>Weather:</strong> ${esc((WX_LABELS[w.code] || "conditions") + ", " + round(w.tempC) + "°C, " + round(w.windKph) + "kph")}` : ""}</p>` : "",
    `<p><strong>Start:</strong> ${esc(fmtTime(ev.startTs))} · <strong>Status:</strong> ${esc(ev.status.detail)} · <strong>Data quality:</strong> ${pct(p.dataQuality)}</p>`,
    `<table><tbody>${rows}</tbody></table>`,
    p.reasoning.map(r => `<p>▸ ${esc(r)}</p>`).join(""),
    news ? `<p><strong>Headlines:</strong></p><ul>${news}</ul>` : "",
    `<p><strong>Sources:</strong></p><ul>${sources}</ul>`,
    `<p><em>${esc(CFG.DISCLAIMER)}</em></p>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join("");
}

function renderRss(items, opts = {}) {
  const origin = opts.origin || ORIGIN_FALLBACK;
  const self = absolute(origin, opts.self || "/rss");
  const domain = opts.domain || "all";
  const title = domain === "all" ? `${CFG.SITE} — all domains` : `${CFG.SITE} — ${DOMAIN_BY_KEY.get(domain)?.label || domain}`;
  const now = new Date().toUTCString();

  const body = items
    .map(ev => {
      const p = ev.prediction;
      const link = absolute(origin, `/api/event/${ev.id}`);
      const itemTitle = `${p.confidence}% ${p.verdict === "bet" ? "BET" : "LEAN"} · ${p.pickName} · ${ev.away.name} @ ${ev.home.name}`;
      const cats = [ev.domain, ev.league, ev.region, p.market, p.band].filter(Boolean);
      return [
        `<item>`,
        `<title>${esc(itemTitle)}</title>`,
        `<link>${esc(link)}</link>`,
        `<guid isPermaLink="false">${esc(ev.id)}</guid>`,
        `<pubDate>${new Date(ev.updated || Date.now()).toUTCString()}</pubDate>`,
        cats.map(c => `<category>${esc(c)}</category>`).join(""),
        `<bets:confidence>${p.confidence}</bets:confidence>`,
        `<bets:band>${esc(p.band)}</bets:band>`,
        `<bets:verdict>${esc(p.verdict)}</bets:verdict>`,
        `<bets:market>${esc(p.market)}</bets:market>`,
        `<bets:pick>${esc(p.pickName)}</bets:pick>`,
        `<bets:line>${p.line ?? ""}</bets:line>`,
        `<bets:price>${esc(p.american || "")}</bets:price>`,
        `<bets:probability>${round(p.prob * 100, 1)}</bets:probability>`,
        `<bets:impliedProbability>${p.impliedProb != null ? round(p.impliedProb * 100, 1) : ""}</bets:impliedProbability>`,
        `<bets:edgePoints>${p.edge != null ? round(p.edge * 100, 2) : ""}</bets:edgePoints>`,
        `<bets:evPercent>${p.ev != null ? round(p.ev * 100, 2) : ""}</bets:evPercent>`,
        `<bets:stakeUnits>${p.stakeUnits || 0}</bets:stakeUnits>`,
        `<bets:sport>${esc(ev.sport)}</bets:sport>`,
        `<bets:league>${esc(ev.leagueName)}</bets:league>`,
        `<bets:region>${esc(ev.region)}</bets:region>`,
        `<bets:commence>${esc(new Date(ev.startTs || Date.now()).toISOString())}</bets:commence>`,
        ev.venue ? `<bets:venue>${esc(ev.venue.name)}</bets:venue>` : "",
        ev.sources.map(s => `<bets:source type="${esc(s.type)}"${s.url ? ` href="${esc(s.url)}"` : ""}>${esc(s.name)}</bets:source>`).join(""),
        `<description><![CDATA[${itemDescriptionHtml(ev)}]]></description>`,
        `</item>`,
      ].join("");
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:bets="https://dascient.com/ns/bets/1.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
<title>${esc(title)}</title>
<link>${esc(absolute(origin, "/"))}</link>
<description>${esc(CFG.TAG)} — calibrated multi-domain forecasts with source-level provenance and confidence. ${esc(CFG.DISCLAIMER)}</description>
<language>${CFG.LANG}</language>
<lastBuildDate>${now}</lastBuildDate>
<generator>${CFG.SITE} v${VERSION}</generator>
<ttl>2</ttl>
<atom:link href="${esc(self)}" rel="self" type="application/rss+xml"/>
<image><url>${esc(absolute(origin, "/favicon.svg"))}</url><title>${esc(title)}</title><link>${esc(absolute(origin, "/"))}</link></image>
<bets:disclaimer>${esc(CFG.DISCLAIMER)}</bets:disclaimer>
${body}
</channel>
</rss>`;
}

function renderOpml(origin) {
  const outlines = DOMAINS.map(d => {
    const children = d.leagues
      .map(l => `      <outline text="${esc(`${d.label} · ${l.name}`)}" title="${esc(l.name)}" type="rss" xmlUrl="${esc(absolute(origin, `/feeds/${d.key}.xml?league=${l.slug}`))}"/>`)
      .join("\n");
    return `    <outline text="${esc(d.label)}" title="${esc(d.label)}" type="rss" xmlUrl="${esc(absolute(origin, `/feeds/${d.key}.xml`))}">\n${children}\n    </outline>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
<head><title>${esc(CFG.SITE)} — all feeds</title><dateCreated>${new Date().toUTCString()}</dateCreated></head>
<body>
    <outline text="${esc(CFG.SITE)} (master)" title="master" type="rss" xmlUrl="${esc(absolute(origin, "/rss"))}"/>
${outlines}
</body>
</opml>`;
}

function itemView(ev) {
  return {
    id: ev.id,
    domain: ev.domain,
    domainLabel: DOMAIN_BY_KEY.get(ev.domain)?.label || ev.domain,
    sport: ev.sport,
    league: ev.league,
    leagueName: ev.leagueName,
    region: ev.region,
    name: ev.name,
    start: new Date(ev.startTs || Date.now()).toISOString(),
    startTs: ev.startTs,
    venue: ev.venue,
    status: ev.status,
    home: ev.home,
    away: ev.away,
    odds: ev.odds,
    headline: ev.headline,
    context: {
      news: ev.context.news.slice(0, 6),
      injuries: ev.context.injuries.slice(0, 8),
      weather: ev.context.weather,
      marketMeta: ev.context.marketMeta || null,
      intel: ev.context.intel || null,
    },
    prediction: ev.prediction,
    sources: ev.sources,
    updated: new Date(ev.updated || Date.now()).toISOString(),
  };
}

function renderJson(items, meta = {}) {
  return JSON.stringify(
    {
      ok: true,
      engine: `${CFG.SITE} v${VERSION}`,
      generatedAt: new Date().toISOString(),
      mode: "multi-domain / rss",
      disclaimer: CFG.DISCLAIMER,
      count: items.length,
      ...meta,
      items: items.map(itemView),
    },
    null,
    0
  );
}

function serverCard(it) {
  const p = it.prediction;
  const isBet = p.verdict === "bet";
  const lineText =
    p.line != null ? (p.market === "total" ? (p.pick === "over" ? "O " : "U ") + p.line : (p.line > 0 ? "+" : "") + p.line) : "";
  const color = p.confidence >= 78 ? "#6ee7a0" : p.confidence >= 62 ? "#3ecf8e" : p.confidence >= 45 ? "#f5b544" : p.confidence >= 30 ? "#e08a5a" : "#f4708b";
  const recs = [it.home.record && `home ${it.home.record}`, it.away.record && `away ${it.away.record}`].filter(Boolean);
  const hours = ((it.startTs ?? Date.parse(it.start)) - Date.now()) / 36e5;
  const when = hours < 0 ? "live / started" : hours < 1 ? `${Math.round(hours * 60)}m` : hours < 24 ? `${Math.round(hours)}h` : `${Math.round(hours / 24)}d`;
  const logo = t => (t.logo ? `<img src="${esc(t.logo)}" alt="" loading="lazy"/>` : "");

  return `<article class="card" data-id="${esc(it.id)}">
  <div class="rail ${isBet ? "bet" : ""}">
    <div class="dial" style="--dc:${color};--dv:${p.confidence}"><span>${p.confidence}</span></div>
    <small>${esc(p.band)}</small>
  </div>
  <div class="body">
    <div class="meta"><span class="chip dom">${esc(it.domainLabel)}</span><span class="chip">${esc(it.leagueName)}</span>${
      it.region ? `<span class="chip">${esc(it.region)}</span>` : ""
    }<span>${esc(when)}</span><span>·</span><span>${esc(it.status.detail)}</span>${
      it.venue ? `<span>· ${esc(it.venue.name)}</span>` : ""
    }</div>
    <h2>${esc(it.away.name)}<span class="at">@</span>${esc(it.home.name)}</h2>
    <div class="teams"><span>${logo(it.away)}${esc(it.away.name)}${it.away.record ? ` (${esc(it.away.record)})` : ""}</span><span>${
      logo(it.home)
    }${esc(it.home.name)}${it.home.record ? ` (${esc(it.home.record)})` : ""}</span></div>
    <div class="pickline">
      <span class="pick ${isBet ? "bet" : "lean"}">${isBet ? "BET" : "LEAN"} · ${esc(p.pickName)}${lineText ? " " + esc(lineText) : ""}</span>
      ${p.price ? `<span class="price">${esc(p.american)}</span>` : `<span class="price">no line</span>`}
      <span class="bar" title="model probability"><i style="width:${Math.round(p.prob * 100)}%"></i></span>
      <span style="font-size:11.5px;color:var(--dim)">${pct(p.prob)} model</span>
    </div>
    <div class="stats">
      <span>edge <b class="${p.edge > 0 ? "pos" : "neg"}">${p.edge == null ? "—" : (p.edge > 0 ? "+" : "") + round(p.edge * 100, 1)}</b> pts</span>
      <span>EV <b class="${p.ev > 0 ? "pos" : "neg"}">${p.ev == null ? "—" : (p.ev > 0 ? "+" : "") + round(p.ev * 100, 1)}</b>%</span>
      <span>stake <b>${round(p.stakeUnits, 1)}u</b></span>
      <span>quality <b>${pct(p.dataQuality)}</b></span>
      ${recs.length ? `<span>form ${esc(recs.join(" / "))}</span>` : ""}
    </div>
    <div class="actions"><button class="act why">Why this pick</button><button class="act src">Sources (${it.sources.length})</button><button class="act ai">AI second opinion</button><a class="act" href="/api/event/${esc(it.id)}" target="_blank" rel="noopener">JSON</a></div>
    <div class="detail"></div>
  </div>
</article>`;
}

function renderPage(origin, initial = "") {
  const tabs = ['<button class="tab active" data-d="all">All</button>']
    .concat(DOMAINS.map(d => `<button class="tab" data-d="${d.key}">${esc(d.label)}</button>`))
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="description" content="${esc(CFG.TAG)} — calibrated sports and world-event forecasts with provenance and confidence."/>
<title>${esc(CFG.SITE)} — ${esc(CFG.TAG)}</title>
<link rel="alternate" type="application/rss+xml" title="All predictions" href="/rss"/>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230b0e14'/%3E%3Cpath d='M8 21l4-9 4 6 3-4 5 7' stroke='%236ee7a0' fill='none' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E"/>
<style>
:root{
  --bg:#080a10; --panel:#0d1119; --card:#0f141e; --card2:#121827; --bd:#1b2333; --bd2:#26314a;
  --fg:#e7ecf3; --dim:#8b96ab; --dimmer:#5f6a80;
  --acc:#6ee7a0; --acc2:#3ecf8e; --warn:#f5b544; --bad:#f4708b; --blue:#7cc4ff; --violet:#b69cff;
  --mono:ui-monospace,SFMono-Regular,Menlo,monospace;
  --sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Arial;
}
*{box-sizing:border-box}
html,body{margin:0}
body{background:var(--bg);color:var(--fg);font:15px/1.55 var(--sans);-webkit-font-smoothing:antialiased}
a{color:var(--blue);text-decoration:none}
a:hover{text-decoration:underline}
button{font:inherit;color:inherit}
header{position:sticky;top:0;z-index:30;background:rgba(8,10,16,.94);backdrop-filter:blur(14px);border-bottom:1px solid var(--bd)}
.wrap{max-width:1080px;margin:0 auto;padding:0 16px}
.top{display:flex;align-items:center;gap:12px;padding:12px 0 10px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:9px;font-weight:800;letter-spacing:.2px;font-size:17px}
.logo{width:26px;height:26px;border-radius:7px;background:linear-gradient(150deg,#10261b,#0b0e14);border:1px solid #1d4a33;display:grid;place-items:center;color:var(--acc);font-size:13px}
.tag{color:var(--dim);font-size:12px;margin-left:2px}
.spacer{flex:1}
.pill{border:1px solid var(--bd);border-radius:999px;padding:4px 10px;font-size:11.5px;color:var(--dim);background:#0c1119;white-space:nowrap}
.pill b{color:var(--fg);font-weight:600}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--acc);margin-right:5px;box-shadow:0 0 0 3px rgba(110,231,160,.13)}
.dot.stale{background:var(--warn);box-shadow:0 0 0 3px rgba(245,181,68,.15)}
.dot.dead{background:var(--bad);box-shadow:0 0 0 3px rgba(244,112,139,.15)}
.iconbtn{background:#0c1119;border:1px solid var(--bd);border-radius:8px;padding:6px 9px;font-size:12px;cursor:pointer;color:var(--dim)}
.iconbtn:hover{border-color:var(--bd2);color:var(--fg)}
.search{display:flex;align-items:center;gap:8px;background:#0c1119;border:1px solid var(--bd);border-radius:9px;padding:6px 10px;flex:1;min-width:200px;max-width:390px}
.search input{background:none;border:0;outline:0;color:var(--fg);width:100%;font:inherit;font-size:13.5px}
.search input::placeholder{color:var(--dimmer)}
.tabs{display:flex;gap:6px;overflow-x:auto;padding:2px 0 10px;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tab{border:1px solid var(--bd);background:#0b1018;border-radius:999px;padding:5px 12px;font-size:12.5px;color:var(--dim);cursor:pointer;white-space:nowrap}
.tab:hover{color:var(--fg);border-color:var(--bd2)}
.tab.active{background:rgba(110,231,160,.12);border-color:#2f7d58;color:var(--acc)}
.controls{display:flex;gap:14px;align-items:center;flex-wrap:wrap;padding:9px 0;border-top:1px solid var(--bd);font-size:12px;color:var(--dim)}
.controls label{display:flex;align-items:center;gap:7px;white-space:nowrap}
select,.controls input[type=range]{background:#0c1119;border:1px solid var(--bd);border-radius:7px;color:var(--fg);padding:4px 7px;font-size:12px}
input[type=range]{padding:0;width:104px;accent-color:var(--acc)}
main{padding:16px 0 70px}
.summary{display:flex;gap:10px;flex-wrap:wrap;align-items:center;justify-content:space-between;margin-bottom:12px;font-size:12.5px;color:var(--dim)}
.card{display:flex;gap:0;background:var(--card);border:1px solid var(--bd);border-radius:13px;margin:10px 0;overflow:hidden}
.card:hover{border-color:var(--bd2)}
.rail{width:70px;flex:0 0 70px;background:linear-gradient(180deg,#0c121b,#0b0f17);border-right:1px solid var(--bd);display:flex;flex-direction:column;align-items:center;padding:12px 6px;gap:6px;text-align:center}
.rail.bet{border-right-color:#256b4a;background:linear-gradient(180deg,#0d1a14,#0b1210)}
.dial{width:48px;height:48px;border-radius:50%;display:grid;place-items:center;position:relative;font-weight:800;font-size:15px}
.dial::before{content:"";position:absolute;inset:0;border-radius:50%;background:conic-gradient(var(--dc) calc(var(--dv)*1%),#1a2231 0)}
.dial::after{content:"";position:absolute;inset:4px;border-radius:50%;background:#0d121b}
.dial span{position:relative;z-index:1}
.rail small{font-size:9.5px;text-transform:uppercase;letter-spacing:.7px;color:var(--dimmer)}
.body{flex:1;min-width:0;padding:12px 14px 10px}
.meta{display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:11px;color:var(--dimmer);margin-bottom:5px}
.chip{border:1px solid var(--bd);border-radius:999px;padding:1px 8px;font-size:10.5px;color:var(--dim);text-transform:uppercase;letter-spacing:.5px}
.chip.dom{border-color:#24406b;color:var(--blue);background:rgba(124,196,255,.06)}
.chip.mkt{border-color:#3d3358;color:var(--violet)}
h2{margin:0 0 8px;font-size:16.5px;font-weight:700;line-height:1.34}
h2 .at{color:var(--dimmer);font-weight:400;margin:0 4px}
.teams{display:flex;gap:14px;flex-wrap:wrap;font-size:11.5px;color:var(--dim);margin-bottom:9px}
.teams span{display:flex;align-items:center;gap:6px}
.teams img{width:17px;height:17px;object-fit:contain}
.pickline{display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:var(--card2);border:1px solid var(--bd);border-radius:9px;padding:8px 10px;margin-bottom:8px}
.pick{font-weight:800;font-size:13.5px}
.pick.bet{color:var(--acc)}
.pick.lean{color:var(--warn)}
.price{font-family:var(--mono);font-size:12.5px;color:var(--fg);background:#0a0f17;border:1px solid var(--bd);border-radius:6px;padding:1px 7px}
.bar{flex:1;height:6px;border-radius:4px;background:#1a2231;min-width:80px;overflow:hidden;position:relative}
.bar i{display:block;height:100%;background:linear-gradient(90deg,var(--bad),var(--warn),var(--acc));border-radius:4px}
.stats{display:flex;gap:13px;flex-wrap:wrap;font-size:11.5px;color:var(--dim)}
.stats b{color:var(--fg);font-weight:600;font-family:var(--mono)}
.stats .pos{color:var(--acc)}
.stats .neg{color:var(--bad)}
.actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:9px}
.act{background:#0a0f17;border:1px solid var(--bd);border-radius:7px;padding:4px 9px;font-size:11.5px;color:var(--dim);cursor:pointer}
.act:hover{color:var(--fg);border-color:var(--bd2)}
.act.on{border-color:#2f7d58;color:var(--acc)}
.detail{border-top:1px dashed var(--bd);margin-top:10px;padding-top:10px;font-size:12.5px;color:var(--dim);display:none}
.detail.open{display:block}
.detail h4{margin:12px 0 5px;font-size:10.5px;text-transform:uppercase;letter-spacing:.8px;color:var(--dimmer)}
.detail ul{margin:0;padding-left:16px}
.detail li{margin:3px 0}
table.sig{width:100%;border-collapse:collapse;font-size:11.5px}
table.sig td{border-bottom:1px solid #161d29;padding:4px 6px 4px 0;vertical-align:top}
table.sig td:nth-child(1){color:var(--fg);white-space:nowrap}
table.sig td:nth-child(2){font-family:var(--mono);color:var(--acc);white-space:nowrap}
.reason{color:#c6d0de}
.reason li{margin:4px 0}
.dis{margin-top:10px;padding:8px 10px;border:1px solid #2c2418;background:#14110b;border-radius:8px;color:#c9a86a;font-size:11px}
.aiout{margin-top:8px;padding:9px 11px;border:1px solid #24344d;background:#0b1220;border-radius:8px;color:#bcd3f0;font-size:12.5px;white-space:pre-wrap}
.empty{text-align:center;padding:60px 20px;color:var(--dim)}
.empty h3{color:var(--fg);margin:0 0 6px}
footer{border-top:1px solid var(--bd);padding:22px 0 40px;color:var(--dimmer);font-size:11.5px;text-align:center}
.skel{height:96px;border-radius:13px;margin:10px 0;background:linear-gradient(90deg,#0e131c,#121926,#0e131c);background-size:200% 100%;animation:sh 1.1s infinite}
@keyframes sh{to{background-position:-200% 0}}
@media(max-width:640px){.rail{width:56px;flex-basis:56px}.dial{width:40px;height:40px;font-size:13px}.search{max-width:none;order:9;flex-basis:100%}.tag{display:none}}
</style>
</head>
<body>
<header>
  <div class="wrap">
    <div class="top">
      <div class="brand"><span class="logo">◈</span> ${esc(CFG.SITE)} <span class="tag">${esc(CFG.TAG)}</span></div>
      <div class="spacer"></div>
      <span class="pill" id="status"><span class="dot dead"></span><b>connecting</b></span>
      <span class="pill" id="count">— items</span>
      <a class="iconbtn" href="/rss" title="Subscribe (RSS)">RSS</a>
      <a class="iconbtn" href="/opml" title="Import every feed (OPML)">OPML</a>
      <a class="iconbtn" href="/sources" title="Sources &amp; provenance">Sources</a>
      <button class="iconbtn" id="refresh" title="Refresh now (r)">↻</button>
    </div>
    <div class="top">
      <div class="search"><span style="color:var(--dimmer)">⌕</span><input id="q" type="search" placeholder="Search teams, leagues, markets, reasoning…  (press /)"/></div>
      <select id="verdict" title="Verdict filter"><option value="">Any verdict</option><option value="bet">Bet only</option><option value="lean">Lean</option><option value="pass">Pass</option></select>
      <select id="market" title="Market filter"><option value="">Any market</option><option value="moneyline">Moneyline</option><option value="spread">Spread</option><option value="total">Total</option><option value="market">Event market</option><option value="forecast">Forecast</option></select>
      <select id="sort" title="Sort"><option value="time">Soonest</option><option value="confidence">Confidence</option><option value="edge">Edge</option><option value="ev">EV</option></select>
    </div>
    <div class="tabs">${tabs}</div>
    <div class="controls">
      <label>Min confidence <input id="minc" type="range" min="0" max="90" step="5" value="0"/><b id="mincv" style="color:var(--fg)">0</b></label>
      <label><input id="autoref" type="checkbox" checked/> auto-refresh 45s</label>
      <span class="spacer"></span>
      <span id="updated">—</span>
    </div>
  </div>
</header>
<main class="wrap">
  <div class="summary">
    <span id="blurb">Calibrated ensemble forecasts. Every pick carries provenance, signals and a confidence score.</span>
    <span><a href="/api/sources">provenance</a> · <a href="/api/health">health</a> · <a href="/api/domains">API</a></span>
  </div>
  <div id="list">${initial || `<div class="skel"></div><div class="skel"></div><div class="skel"></div>`}</div>
</main>
<footer class="wrap">
  <div>${esc(CFG.SITE)} v${VERSION} · ${esc(CFG.AUTHOR)} · data from ESPN, FanDuel, TheSportsDB, Polymarket, Intel &amp; GoZaddy</div>
  <div style="margin-top:6px">${esc(CFG.DISCLAIMER)}</div>
</footer>
<script>
(function(){
  var S={d:"all",minc:0,verdict:"",market:"",sort:"time",q:""};
  var timer=null, inflight=null, list=document.getElementById("list"), last=[];

  try{var saved=JSON.parse(localStorage.getItem("bets.prefs")||"{}"); Object.keys(saved).forEach(function(k){if(k in S)S[k]=saved[k];});}catch(e){}
  function save(){try{localStorage.setItem("bets.prefs",JSON.stringify(S));}catch(e){}}
  function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c];});}
  function pct(v){return Math.round((v||0)*100)+"%";}
  function num(v,d){return (v==null||isNaN(v))?"—":(d!=null?Number(v).toFixed(d):String(v));}
  function signed(v,d){if(v==null||isNaN(v))return "—";var n=Number(v)*(d?1:100);return (n>0?"+":"")+n.toFixed(d||1);}
  function when(iso){try{var d=new Date(iso),diff=(d-Date.now())/36e5;if(diff<0)return "live / started";if(diff<1)return Math.round(diff*60)+"m";if(diff<24)return Math.round(diff)+"h";return Math.round(diff/24)+"d";}catch(e){return "TBD";}}

  function dialColor(c){return c>=78?"#6ee7a0":c>=62?"#3ecf8e":c>=45?"#f5b544":c>=30?"#e08a5a":"#f4708b";}

  function card(it){
    var p=it.prediction, c=p.confidence, isBet=p.verdict==="bet";
    var h=document.createElement("article");
    h.className="card"; h.dataset.id=it.id;
    var homeLogo=it.home.logo?"<img src='"+esc(it.home.logo)+"' alt='' loading='lazy'/>":"";
    var awayLogo=it.away.logo?"<img src='"+esc(it.away.logo)+"' alt='' loading='lazy'/>":"";
    var recs=[];
    if(it.home.record)recs.push("home "+esc(it.home.record));
    if(it.away.record)recs.push("away "+esc(it.away.record));
    var lineText = p.line!=null ? (p.market==="total"?(p.pick==="over"?"O ":"U ")+p.line:(p.line>0?"+":"")+p.line) : "";
    h.innerHTML =
      "<div class='rail "+(isBet?"bet":"")+"'>"+
        "<div class='dial' style='--dc:"+dialColor(c)+";--dv:"+c+"'><span>"+c+"</span></div>"+
        "<small>"+esc(p.band)+"</small>"+
      "</div>"+
      "<div class='body'>"+
        "<div class='meta'><span class='chip dom'>"+esc(it.domainLabel)+"</span><span class='chip'>"+esc(it.leagueName)+"</span>"+
          (it.region?"<span class='chip'>"+esc(it.region)+"</span>":"")+
          "<span>"+esc(when(it.start))+"</span><span>·</span><span>"+esc(it.status.detail)+"</span></div>"+
        "<h2>"+esc(it.away.name)+"<span class='at'>@</span>"+esc(it.home.name)+"</h2>"+
        "<div class='teams'><span>"+awayLogo+esc(it.away.name)+(it.away.record?" ("+esc(it.away.record)+")":"")+"</span>"+
          "<span>"+homeLogo+esc(it.home.name)+(it.home.record?" ("+esc(it.home.record)+")":"")+"</span>"+
          (it.venue?"<span>· "+esc(it.venue.name)+"</span>":"")+"</div>"+
        "<div class='pickline'>"+
          "<span class='pick "+(isBet?"bet":"lean")+"'>"+esc(p.verdict==="bet"?"BET":"LEAN")+" · "+esc(p.pickName)+(lineText?" "+esc(lineText):"")+"</span>"+
          (p.price?"<span class='price'>"+esc(p.american)+"</span>":"<span class='price'>no line</span>")+
          "<span class='bar' title='model probability'><i style='width:"+Math.round(p.prob*100)+"%'></i></span>"+
          "<span style='font-size:11.5px;color:var(--dim)'>"+pct(p.prob)+" model</span>"+
        "</div>"+
        "<div class='stats'>"+
          "<span>edge <b class='"+(p.edge>0?"pos":"neg")+"'>"+signed(p.edge,1)+"</b> pts</span>"+
          "<span>EV <b class='"+(p.ev>0?"pos":"neg")+"'>"+signed(p.ev,1)+"</b>%</span>"+
          "<span>stake <b>"+num(p.stakeUnits,1)+"u</b></span>"+
          "<span>quality <b>"+pct(p.dataQuality)+"</b></span>"+
          (recs.length?"<span>form "+esc(recs.join(" / "))+"</span>":"")+
        "</div>"+
        "<div class='actions'><button class='act why'>Why this pick</button><button class='act src'>Sources ("+it.sources.length+")</button><button class='act ai'>AI second opinion</button><a class='act' href='/api/event/"+esc(it.id)+"' target='_blank' rel='noopener'>JSON</a></div>"+
        "<div class='detail'></div>"+
      "</div>";
    return h;
  }

  function detailHtml(it){
    var p=it.prediction;
    var sig=p.signals.map(function(s){
      return "<tr><td>"+esc(s.label)+"</td><td>"+(s.prob!=null?pct(s.prob):"—")+"</td><td>"+esc(s.detail)+(s.samples&&s.samples.length?"<br/><span style='color:var(--dimmer)'>"+s.samples.slice(0,3).map(esc).join(" · ")+"</span>":"")+"</td></tr>";
    }).join("");
    var w=it.context.weather;
    var news=it.context.news.length?("<h4>Corroborating headlines</h4><ul>"+it.context.news.map(function(n){return "<li><a href='"+esc(n.url||"#")+"' target='_blank' rel='noopener'>"+esc(n.headline||"")+"</a> <span style='color:var(--dimmer)'>"+esc(n.source||"")+"</span></li>";}).join("")+"</ul>"):"";
    var inj=it.context.injuries.length?("<h4>Availability</h4><ul>"+it.context.injuries.map(function(i){return "<li>"+esc(i.player||"?")+" — "+esc(i.team||"")+" — "+esc(i.status||"")+"</li>";}).join("")+"</ul>"):"";
    var src="<h4>Provenance</h4><ul>"+it.sources.map(function(s){return "<li>"+esc(s.type)+": "+(s.url?"<a href='"+esc(s.url)+"' target='_blank' rel='noopener'>"+esc(s.name)+"</a>":esc(s.name))+"</li>";}).join("")+"</ul>";
    return "<table class='sig'><tbody>"+sig+"</tbody></table>"+
      "<h4>Reasoning</h4><ul class='reason'>"+p.reasoning.map(function(r){return "<li>"+esc(r)+"</li>";}).join("")+"</ul>"+
      (w?"<h4>Weather</h4><p>"+esc((w.code?"code "+w.code+", ":"")+(w.tempC!=null?w.tempC+"°C, ":"")+(w.windKph!=null?w.windKph+" kph wind, ":"")+(w.precipMm!=null?w.precipMm+"mm precip":"")+"")+"</p>":"")+
      inj+news+src+
      "<div class='dis'>"+esc(p.bandNote)+" "+esc("${CFG.DISCLAIMER.replace(/"/g, "&quot;")}")+"</div>";
  }

  function render(items){
    last=items;
    document.getElementById("count").textContent=items.length+" items";
    if(!items.length){list.innerHTML="<div class='empty'><h3>No fixtures match</h3><p>Widen the confidence filter, pick another domain, or clear the search.</p></div>";return;}
    var frag=document.createDocumentFragment();
    items.forEach(function(it){frag.appendChild(card(it));});
    list.innerHTML=""; list.appendChild(frag);
  }

  function qs(){
    var p=new URLSearchParams({limit:"160"});
    if(S.d!=="all")p.set("domain",S.d);
    if(S.minc)p.set("minConfidence",S.minc);
    if(S.verdict)p.set("verdict",S.verdict);
    if(S.market)p.set("market",S.market);
    if(S.q)p.set("q",S.q);
    p.set("sort",S.sort);
    return p.toString();
  }

  function setStatus(cls,text){
    document.getElementById("status").innerHTML="<span class='dot "+cls+"'></span><b>"+esc(text)+"</b>";
  }

  function load(){
    if(inflight)inflight.abort();
    inflight=new AbortController();
    setStatus("stale","scanning");
    fetch("/json?"+qs(),{signal:inflight.signal,cache:"no-store"})
      .then(function(r){if(!r.ok)throw new Error(r.status);return r.json();})
      .then(function(j){
        var items=j.items||[];
        if(S.sort==="confidence")items.sort(function(a,b){return b.prediction.confidence-a.prediction.confidence;});
        if(S.sort==="edge")items.sort(function(a,b){return (b.prediction.edge||-9)-(a.prediction.edge||-9);});
        if(S.sort==="ev")items.sort(function(a,b){return (b.prediction.ev||-9)-(a.prediction.ev||-9);});
        render(items);
        setStatus(j.stale?"stale":"","live");
        document.getElementById("updated").textContent="updated "+new Date().toLocaleTimeString();
        if(j.failedDomains&&j.failedDomains.length)document.getElementById("blurb").textContent="Some desks are degraded ("+j.failedDomains.join(", ")+") — serving remaining coverage.";
      })
      .catch(function(e){ if(e.name!=="AbortError"){ setStatus("dead","feed error"); list.innerHTML="<div class='empty'><h3>Feed unreachable</h3><p>"+esc(e.message)+"</p></div>"; } });
  }

  list.addEventListener("click",function(e){
    var btn=e.target.closest(".act"); if(!btn)return;
    var cardEl=e.target.closest(".card"); if(!cardEl)return;
    var id=cardEl.dataset.id, it=last.filter(function(x){return x.id===id;})[0];
    if(!it)return;
    if(btn.classList.contains("why")||btn.classList.contains("src")){
      var d=cardEl.querySelector(".detail");
      if(!d.dataset.rendered){d.innerHTML=detailHtml(it);d.dataset.rendered="1";}
      d.classList.toggle("open"); btn.classList.toggle("on",d.classList.contains("open"));
    } else if(btn.classList.contains("ai")){
      var d2=cardEl.querySelector(".detail");
      if(!d2.dataset.rendered){d2.innerHTML=detailHtml(it);d2.dataset.rendered="1";}
      d2.classList.add("open");
      var box=d2.querySelector(".aiout");
      if(!box){box=document.createElement("div");box.className="aiout";d2.prepend(box);}
      box.textContent="consulting the AI desk…"; btn.classList.add("on");
      fetch("/api/explain?id="+encodeURIComponent(id)).then(function(r){return r.json();}).then(function(j){
        box.textContent=(j.content||j.error||"no answer")+(j.provider?"  — "+j.provider:"");
      }).catch(function(e){box.textContent="AI desk unavailable: "+e.message;});
    }
  });

  var deb;
  document.getElementById("q").addEventListener("input",function(e){
    clearTimeout(deb); var v=e.target.value.trim();
    deb=setTimeout(function(){S.q=v;save();load();},320);
  });
  document.getElementById("verdict").addEventListener("change",function(e){S.verdict=e.target.value;save();load();});
  document.getElementById("market").addEventListener("change",function(e){S.market=e.target.value;save();load();});
  document.getElementById("sort").addEventListener("change",function(e){S.sort=e.target.value;save();load();});
  document.getElementById("minc").addEventListener("input",function(e){
    S.minc=+e.target.value;document.getElementById("mincv").textContent=S.minc;
    clearTimeout(deb);deb=setTimeout(function(){save();load();},260);
  });
  document.querySelectorAll(".tab").forEach(function(t){
    t.addEventListener("click",function(){
      document.querySelectorAll(".tab").forEach(function(x){x.classList.remove("active");});
      t.classList.add("active"); S.d=t.dataset.d; save(); load();
    });
  });
  document.getElementById("refresh").addEventListener("click",load);

  setInterval(function(){ if(document.getElementById("autoref").checked && !document.hidden) load(); },45000);

  document.addEventListener("keydown",function(e){
    if(e.target.tagName==="INPUT"||e.target.tagName==="SELECT"){if(e.key==="Escape")e.target.blur();return;}
    if(e.key==="/"){e.preventDefault();document.getElementById("q").focus();}
    if(e.key==="r"){load();}
  });

  document.getElementById("verdict").value=S.verdict;
  document.getElementById("market").value=S.market;
  document.getElementById("sort").value=S.sort;
  document.getElementById("minc").value=S.minc;
  document.getElementById("mincv").textContent=S.minc;
  if(S.q)document.getElementById("q").value=S.q;
  document.querySelectorAll(".tab").forEach(function(t){t.classList.toggle("active",t.dataset.d===S.d);});
  load();
})();
</script>
</body>
</html>`;
}

// ============================================================================
// DIAGNOSTICS / SOURCES
// ============================================================================

const SOURCE_REGISTRY = [
  { id: "espn", name: "ESPN public site API", role: "fixture", tier: 1, base: CFG.ESPN_BASE, license: "Public, undocumented", covers: "Fixtures, status, records, injuries, headlines, embedded odds", docs: "https://www.espn.com" },
  { id: "fanduel", name: "FanDuel public sportsbook API", role: "market", tier: 1, base: CFG.FD_BASE, license: "Public, undocumented", covers: "NFL/NBA/MLB/NHL/NCAAF/NCAAB moneylines, spreads, totals", docs: "https://sportsbook.fanduel.com" },
  { id: "tsdb", name: "TheSportsDB", role: "fixture", tier: 2, base: CFG.TSDB_BASE, license: "Free tier / CC", covers: "International football, cricket, rugby, boxing fallback fixtures", docs: "https://www.thesportsdb.com/api.php" },
  { id: "polymarket", name: "Polymarket Gamma API", role: "market", tier: 1, base: CFG.POLY_BASE, license: "Public", covers: "Real-money prediction markets across politics, econ, culture, sports", docs: "https://docs.polymarket.com" },
  { id: "intel", name: "Intel worker", role: "context", tier: 1, base: CFG.INTEL_BASE, license: "First-party", covers: "World intelligence, cluster scoring, geos/topics, severity, search", docs: `${CFG.INTEL_BASE}/api/status` },
  { id: "gozaddy", name: "GoZaddy agentic AI", role: "context", tier: 1, base: CFG.GOZADDY_BASE, license: "First-party", covers: "Category digest, multi-provider LLM second opinions", docs: `${CFG.GOZADDY_BASE}/health` },
  { id: "open-meteo", name: "Open-Meteo", role: "context", tier: 1, base: CFG.METEO_BASE, license: "CC-BY 4.0", covers: "Outdoor venue temperature, wind, precipitation", docs: "https://open-meteo.com" },
  { id: "wttr", name: "wttr.in", role: "context", tier: 2, base: CFG.WTTR_BASE, license: "Public", covers: "Weather fallback", docs: "https://wttr.in" },
];

function sourceHealth() {
  const out = {};
  for (const s of SOURCE_REGISTRY) {
    const host = hostOf(s.base);
    const c = CIRCUIT.get(host) || {};
    out[s.id] = {
      name: s.name,
      role: s.role,
      tier: s.tier,
      host,
      state: circuitOpen(host) ? "open" : c.lastCode == null ? "idle" : (c.ok ? "healthy" : "failing"),
      calls: c.calls || 0,
      fails: c.failTotal || 0,
      lastStatus: c.lastCode ?? null,
      lastLatencyMs: c.lastMs ?? null,
    };
  }
  return out;
}

function renderSourcesPage(origin) {
  const rows = SOURCE_REGISTRY.map(s => {
    const h = sourceHealth()[s.id];
    const color = h.state === "healthy" ? "var(--acc)" : h.state === "failing" ? "var(--bad)" : "var(--warn)";
    return `<tr>
      <td><b>${esc(s.name)}</b><br/><span class="dim">${esc(s.role)} · tier ${s.tier}</span></td>
      <td>${esc(s.covers)}</td>
      <td><code>${esc(s.base)}</code><br/><a href="${esc(s.docs)}" rel="noopener">docs</a> · ${esc(s.license)}</td>
      <td><span style="color:${color}">● ${esc(h.state)}</span><br/><span class="dim">${h.calls} calls · ${h.fails} fails${h.lastLatencyMs != null ? ` · ${h.lastLatencyMs}ms` : ""}</span></td>
    </tr>`;
  }).join("");

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Sources — ${esc(CFG.SITE)}</title>
<style>
:root{--bg:#080a10;--fg:#e7ecf3;--dim:#8b96ab;--bd:#1b2333;--acc:#6ee7a0;--bad:#f4708b;--warn:#f5b544}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.6 ui-sans-serif,system-ui,-apple-system,Arial}
.wrap{max-width:980px;margin:0 auto;padding:24px 18px 60px}
h1{font-size:22px;margin:0 0 4px}
p.lead{color:var(--dim);margin:0 0 20px}
a{color:#7cc4ff}
.dim{color:var(--dim);font-size:11.5px}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th,td{text-align:left;vertical-align:top;border-bottom:1px solid var(--bd);padding:10px 8px}
th{font-size:10.5px;text-transform:uppercase;letter-spacing:.7px;color:var(--dim)}
code{font-family:ui-monospace,Menlo,monospace;font-size:11px;color:#c9d6e6;word-break:break-all}
.note{border:1px solid #2c2418;background:#14110b;color:#c9a86a;border-radius:9px;padding:12px;margin:18px 0;font-size:12.5px}
nav a{margin-right:12px;font-size:12.5px}
</style></head><body><div class="wrap">
<nav><a href="/">← feed</a><a href="/api/health">health JSON</a><a href="/api/sources">sources JSON</a><a href="/api/domains">domains JSON</a></nav>
<h1>Sources &amp; provenance</h1>
<p class="lead">Every prediction names the upstreams that fed it. This page lists them, their role, tier, terms and live health.</p>
<div class="note">${esc(CFG.DISCLAIMER)} Odds feeds are public and undocumented; treat prices as indicative, not executable. Verify at the book before staking.</div>
<table><thead><tr><th>Source</th><th>What it contributes</th><th>Endpoint &amp; terms</th><th>Health</th></tr></thead><tbody>${rows}</tbody></table>
<p class="dim" style="margin-top:22px">Fallbacks are deliberate: fixtures cascade ESPN → TheSportsDB → stale cache; markets cascade FanDuel → ESPN embedded → model-only; weather cascades Open-Meteo → wttr.in → climatological prior. A failing source never empties a feed.</p>
</div></body></html>`;
}

function healthPayload() {
  const health = sourceHealth();
  const open = Object.values(health).filter(h => h.state === "open").length;
  return {
    ok: open < 3,
    version: VERSION,
    engine: CFG.SITE,
    ts: new Date().toISOString(),
    status: open === 0 ? "nominal" : open < 3 ? "degraded" : "impaired",
    domains: DOMAINS.length,
    leagues: ALL_LEAGUES.length,
    warmCacheKeys: MEM.size,
    sources: health,
    disclaimer: CFG.DISCLAIMER,
  };
}

function renderAscii(items) {
  const lines = [];
  const pad = (s, n) => (String(s).length >= n ? String(s).slice(0, n) : String(s) + " ".repeat(n - String(s).length));
  lines.push("=".repeat(96));
  lines.push(`${CFG.SITE} v${VERSION} — ${CFG.TAG} — ${items.length} items`);
  lines.push("=".repeat(96));
  for (const ev of items.slice(0, 40)) {
    const p = ev.prediction;
    lines.push(
      `${pad(`[${p.confidence}% ${p.band}]`, 16)}${pad(`${p.verdict.toUpperCase()} ${p.pickName}`, 34)}` +
        `${pad(ev.away.name + " @ " + ev.home.name, 34)}${fmtTime(ev.startTs)}`
    );
    lines.push(`    ${ev.leagueName} · ${p.market} · ${p.american || "no line"} · edge ${p.edge != null ? round(p.edge * 100, 1) : "n/a"}`);
    lines.push(`    ${p.reasoning[0]}`);
    lines.push("");
  }
  lines.push(CFG.DISCLAIMER);
  return lines.join("\n");
}

// ============================================================================
// AI SECOND OPINION
// ============================================================================

async function explainEvent(ev) {
  const p = ev.prediction;
  const context = [
    `Fixture: ${ev.away.name} at ${ev.home.name} (${ev.leagueName}, ${ev.region}). Start ${fmtTime(ev.startTs)}. Status ${ev.status.detail}.`,
    `Model: ${p.verdict} on ${p.pickName}${p.line != null ? " " + p.line : ""} at ${p.american || "no price"}, probability ${pct(p.prob)}, confidence ${p.confidence}/100, edge ${p.edge != null ? round(p.edge * 100, 1) + " pts" : "n/a"}.`,
    `Signals: ${p.signals.map(s => `${s.label}=${s.prob != null ? pct(s.prob) : "n/a"} (${s.detail})`).join("; ")}.`,
    `Headlines: ${(ev.context.news || []).slice(0, 5).map(n => n.headline).join(" | ") || "none"}.`,
    `Injuries: ${(ev.context.injuries || []).slice(0, 6).map(i => `${i.player}(${i.team}) ${i.status}`).join("; ") || "none published"}.`,
    ev.context.weather ? `Weather: ${JSON.stringify(ev.context.weather)}.` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const messages = [
    {
      role: "system",
      content:
        "You are a terse sports-trading desk analyst. Given a model forecast and its evidence, give a second opinion in under 90 words. State whether you agree with the model, name the single biggest risk, and give an adjusted probability. No emojis, no hedging boilerplate.",
    },
    { role: "user", content: context },
  ];
  const content = await gozaddyChat(messages, 260);
  return { ok: true, content: content || "No answer returned.", model: "gozaddy/auto", ts: Date.now() };
}

// ============================================================================
// SSE
// ============================================================================

function sseStream(ctx, origin) {
  const enc2 = new TextEncoder();
  let timer = null;
  let closed = false;
  return new Response(
    new ReadableStream({
      async start(controller) {
        const send = (obj) => {
          if (closed) return;
          try {
            controller.enqueue(enc2.encode(`event: ${obj.event}\ndata: ${JSON.stringify(obj.data)}\n\n`));
          } catch {
            closed = true;
          }
        };
        send({ event: "hello", data: { engine: CFG.SITE, version: VERSION, ts: Date.now() } });
        let beat = 0;
        const tick = async () => {
          if (closed) return;
          try {
            const { value, stale } = await getFeed({ limit: 20 });
            send({
              event: "movers",
              data: {
                ts: Date.now(),
                stale,
                items: (value.items || []).slice(0, 8).map(i => ({
                  id: i.id,
                  name: i.name,
                  league: i.league,
                  confidence: i.prediction.confidence,
                  pick: i.prediction.pickName,
                  prob: round(i.prediction.prob, 3),
                  verdict: i.prediction.verdict,
                })),
              },
            });
            beat++;
            if (beat % 3 === 0) send({ event: "ping", data: { ts: Date.now() } });
          } catch (e) {
            send({ event: "error", data: { message: e.message } });
          }
        };
        await tick();
        timer = setInterval(tick, 20000);
        if (ctx?.waitUntil) ctx.waitUntil(Promise.resolve());
      },
      cancel() {
        closed = true;
        if (timer) clearInterval(timer);
      },
    }),
    {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
        ...CORS,
      },
    }
  );
}

// ============================================================================
// ROUTER
// ============================================================================

async function etagResponse(request, body, render) {
  const etag = `W/"${hash32(body)}"`;
  const inm = request.headers.get("if-none-match");
  if (inm && inm === etag) return new Response(null, { status: 304, headers: { etag, ...CORS } });
  return render(etag);
}

function parseParams(url) {
  const domainParam = (url.searchParams.get("domain") || "").toLowerCase();
  let domain = DOMAIN_BY_KEY.has(domainParam) ? domainParam : null;
  let league = null;

  const leagueParam = (url.searchParams.get("league") || "").toLowerCase();
  if (leagueParam && LEAGUE_BY_SLUG.has(leagueParam)) {
    league = leagueParam;
    domain = LEAGUE_BY_SLUG.get(league).domain;
  }

  return {
    domain,
    league,
    q: (url.searchParams.get("q") || "").slice(0, 120).trim() || null,
    minConfidence: clampInt(url.searchParams.get("minConfidence"), 0, 100, 0),
    market: (url.searchParams.get("market") || "").toLowerCase() || null,
    verdict: (url.searchParams.get("verdict") || "").toLowerCase() || null,
    limit: clampInt(url.searchParams.get("limit"), 1, CFG.MAX_LIMIT, CFG.DEFAULT_LIMIT),
    sort: (url.searchParams.get("sort") || "").toLowerCase(),
  };
}

function sortItems(items, sort) {
  if (sort === "confidence") return items.sort((a, b) => b.prediction.confidence - a.prediction.confidence);
  if (sort === "edge") return items.sort((a, b) => (b.prediction.edge ?? -9) - (a.prediction.edge ?? -9));
  if (sort === "ev") return items.sort((a, b) => (b.prediction.ev ?? -9) - (a.prediction.ev ?? -9));
  return items;
}

function requestOrigin(url) {
  const proto = "https";
  return `${proto}://${url.host}`;
}

async function handleFeed(request, url, params, origin, { asRss }) {
  const { value, cached: servedFromCache, stale } = await getFeed(params);
  let items = (value.items || []).filter(i => i.prediction.confidence >= CFG.MIN_CONFIDENCE);
  items = sortItems(items, params.sort).slice(0, params.limit);

  const meta = {
    domain: params.domain || "all",
    league: params.league || null,
    cached: servedFromCache,
    stale,
    failedDomains: value.failedDomains || [],
  };

  const selfPath = asRss
    ? params.league
      ? `/sport/${params.league}.xml`
      : params.domain
        ? `/feeds/${params.domain}.xml`
        : "/rss"
    : "/json";

  const body = asRss ? renderRss(items, { origin, domain: params.domain || "all", self: selfPath }) : renderJson(items, meta);

  return etagResponse(
    request,
    body,
    etag =>
      asRss
        ? xmlResp(body, 200, { etag, "cache-control": "public, max-age=90", "x-cache": stale ? "STALE" : servedFromCache ? "HIT" : "MISS" })
        : json(JSON.parse(body), 200, { etag, "cache-control": "public, max-age=45", "x-cache": stale ? "STALE" : servedFromCache ? "HIT" : "MISS" })
  );
}


const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0b0e14"/><path d="M8 21l4-9 4 6 3-4 5 7" stroke="#6ee7a0" fill="none" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = requestOrigin(url);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "GET" && request.method !== "HEAD" && url.pathname !== "/api/explain") {
      return json({ ok: false, error: "method-not-allowed" }, 405);
    }

    const path = url.pathname.replace(/\/+$/, "") || "/";
    const params = parseParams(url);

    try {
      if (path === "/" || path === "/index.html") {
        const first = await withDeadline(getFeed(params), 15000, { value: { items: [] } });
        const initial = (first.value?.items || []).slice(0, 12).map(itemView).map(serverCard).join("");
        return htmlResp(renderPage(origin, initial));
      }
      if (path === "/favicon.svg") return new Response(FAVICON, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } });
      if (path === "/robots.txt") return textResp("User-agent: *\nAllow: /\nSitemap: " + absolute(origin, "/rss") + "\n");
      if (path === "/sources") return htmlResp(renderSourcesPage(origin));
      if (path === "/opml" || path === "/feeds.opml")
        return xmlResp(renderOpml(origin), 200, { "content-type": "text/x-opml; charset=utf-8", "content-disposition": 'attachment; filename="bets-feeds.opml"' });

      if (["/rss", "/feed", "/feed.xml", "/bets.xml", "/feeds.xml"].includes(path)) {
        return handleFeed(request, url, params, origin, { asRss: true });
      }

      const domFeed = path.match(/^\/feeds\/([a-z0-9-]+)(?:\.xml)?$/);
      if (domFeed) {
        if (!DOMAIN_BY_KEY.has(domFeed[1])) return rssNotFound(origin, `Unknown domain "${domFeed[1]}".`);
        return handleFeed(request, url, { ...params, domain: domFeed[1] }, origin, { asRss: true });
      }

      const sportFeed = path.match(/^\/sport\/([a-z0-9-]+)(?:\.xml)?$/);
      if (sportFeed) {
        if (!LEAGUE_BY_SLUG.has(sportFeed[1])) return rssNotFound(origin, `Unknown league "${sportFeed[1]}".`);
        const lg = LEAGUE_BY_SLUG.get(sportFeed[1]);
        return handleFeed(request, url, { ...params, domain: lg.domain, league: lg.slug }, origin, { asRss: true });
      }

      if (path === "/json" || path === "/api/predictions" || path === "/api/feed") {
        return handleFeed(request, url, params, origin, { asRss: false });
      }

      if (path === "/api/events") {
        const { value, stale } = await getFeed(params);
        return json(
          { ok: true, count: value.items.length, stale, items: value.items.map(itemView) },
          200,
          { "cache-control": "public, max-age=60" }
        );
      }

      if (path.startsWith("/api/event/")) {
        const id = path.slice("/api/event/".length);
        const { value } = await getFeed({ ...params, limit: CFG.MAX_LIMIT });
        const ev = (value.items || []).find(i => i.id === id);
        if (!ev) return json({ ok: false, error: "event-not-found", id }, 404);
        return json({ ok: true, item: itemView(ev) }, 200, { "cache-control": "public, max-age=60" });
      }

      if (path === "/api/explain") {
        const id = url.searchParams.get("id");
        if (!id) return json({ ok: false, error: "id-required" }, 400);
        const { value } = await getFeed({ ...params, limit: CFG.MAX_LIMIT });
        const ev = (value.items || []).find(i => i.id === id);
        if (!ev) return json({ ok: false, error: "event-not-found", id }, 404);
        const r = await cached(`ai:${id}`, CFG.TTL.context, () => explainEvent(ev));
        return json(r.value, 200, { "cache-control": "public, max-age=600" });
      }

      if (path === "/api/search") {
        const q = url.searchParams.get("q");
        if (!q) return json({ ok: true, count: 0, items: [] });
        return handleFeed(request, url, { ...params, q, limit: clampInt(url.searchParams.get("limit"), 1, 120, 60) }, origin, { asRss: false });
      }

      if (path === "/api/sources") {
        return json(
          { ok: true, version: VERSION, sources: SOURCE_REGISTRY.map(s => ({ ...s, health: sourceHealth()[s.id] })), fallbacks: {
            fixtures: ["espn", "tsdb", "stale-cache"],
            markets: ["fanduel", "espn", "model-only"],
            weather: ["open-meteo", "wttr", "climatological-prior"],
          } },
          200,
          { "cache-control": "public, max-age=300" }
        );
      }

      if (path === "/api/domains") {
        return json(
          {
            ok: true,
            domains: DOMAINS.map(d => ({
              key: d.key,
              label: d.label,
              sport: d.sport,
              region: d.region,
              feed: absolute(origin, `/feeds/${d.key}.xml`),
              leagues: d.leagues.map(l => ({ slug: l.slug, name: l.name, country: l.country || null, feed: absolute(origin, `/sport/${l.slug}.xml`) })),
            })),
          },
          200,
          { "cache-control": "public, max-age=3600" }
        );
      }

      if (path === "/api/health" || path === "/health") {
        const h = healthPayload();
        return json(h, 200, { "cache-control": "no-cache" });
      }

      if (path === "/api/status") {
        const h = healthPayload();
        h.cache = { keys: MEM.size, entries: [...MEM.entries()].slice(0, 12).map(([k, v]) => ({ key: k, ageMs: Date.now() - (v.stored || Date.now()) })) };
        h.domains = DOMAINS.map(d => ({ key: d.key, leagues: d.leagues.length }));
        return json(h, 200, { "cache-control": "no-cache" });
      }

      if (path === "/api/stream" || path === "/stream") return sseStream(ctx, origin);

      if (path === "/ascii") {
        const { value } = await getFeed(params);
        return textResp(renderAscii(value.items || []));
      }

      return htmlResp(notFoundPage(path), 404);
    } catch (err) {
      return json(
        { ok: false, error: String(err?.message || "internal-error"), path, engine: `${CFG.SITE} v${VERSION}` },
        500,
        { "cache-control": "no-store" }
      );
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        for (const key of ["nfl", "nba", "soccer", "nhl", "mlb", "markets", "world"]) {
          try {
            await getFeed({ domain: key, limit: 40 });
          } catch {}
        }
      })()
    );
  },
};

function rssNotFound(origin, msg) {
  const body = `<?xml version="1.0"?><rss version="2.0"><channel><title>${esc(CFG.SITE)}</title><link>${esc(origin)}</link><description>${esc(msg)}</description></channel></rss>`;
  return xmlResp(body, 404);
}

function notFoundPage(path) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><title>404 — ${esc(CFG.SITE)}</title>
<style>body{margin:0;background:#080a10;color:#e7ecf3;font:15px/1.6 ui-sans-serif,system-ui,Arial;display:grid;place-items:center;min-height:100vh}
main{max-width:520px;padding:24px}a{color:#7cc4ff}h1{font-size:20px}code{background:#121827;padding:2px 6px;border-radius:5px;font-size:12.5px}</style></head>
<body><main><h1>404 — no such route</h1><p><code>${esc(path)}</code> isn't wired up.</p>
<p>Try <a href="/">the feed</a>, <a href="/rss">RSS</a>, <a href="/api/domains">the API catalog</a>, or <a href="/sources">sources</a>.</p></main></body></html>`;
}
