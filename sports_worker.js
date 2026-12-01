// bets_worker.js — Multi-domain, hyper-intelligent sports & events prediction engine (RSS-first)
// DaScient, Inc. — https://dascient.com
//
// MIRRORED FILE
//   sports_worker.js is byte-identical to this file. Change this file, then re-copy:
//     cp bets_worker.js sports_worker.js
//   `npm test` fails on drift (tests/parity.test.js). Secrets are per-worker; see
//   `node scripts/secrets.js --help`.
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
//   GET  /chat                            Chat desk UI (calibrated best bets + parlays)
//   GET|POST /api/chat                    Chat desk API (?q= or {message}; spec §4-§10 gates)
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
// BINDINGS
//   none mandatory. No Durable Object, Queue, KV or D1 is used by this baseline.
//   OPTIONAL secrets (invariant N9) — every one is degraded, never required:
//     ODDS_API_KEY      The Odds API, second-book quotes          (COST.oddsApi, 1 credit/req)
//     GETODDS_API_KEY   GetOdds, SGP leg pricing                  (declared, unwired)
//     PROPLINE_KEY      prop lines                                (declared, unwired)
//     REALTIME_SPORTS_KEY  live state                             (declared, unwired — WebSocket)
//     SPORTSGAMEODDS_KEY   live odds                              (declared, unwired — [CF: DO])
//     GEMINI_API_KEY / DEEPSEEK_API_KEY  /api/explain backends    (declared, fallback order only)
//   Optional plain vars, per deployment (bets_worker.js and sports_worker.js are one file):
//     ORIGIN — canonical origin: pins every absolute link (OPML, feeds, JSON next links) and
//              overrides the inbound host, so a proxy or custom domain cannot rewrite them
//     SITE   — display name, so one source can front two products (default "Bets Engine")
//   Both are vars, not secrets, and both are set per deployment in the wrangler config:
//     bets_worker.js   → ORIGIN=https://bets.aristocles24.workers.dev, SITE="Bets Engine"
//     sports_worker.js → its own origin, SITE="Sports Wire"
//   Both are read at the top of fetch() and are inert when absent. tests/identity.test.js fails
//   if either override stops applying.
//   With no secret set the worker is byte-identical in behaviour to the public baseline.
//   The subrequest budget (CFG.BUDGET_ENRICH, BUDGET.ceiling) is tuned for the paid tier (1000).
//   On the free tier (50) set BUDGET.ceiling to 40 and CFG.BUDGET_ENRICH to 12; enrichment then
//   thins out first and fixture coverage is preserved.
//
// NOT FINANCIAL ADVICE. Odds move. Verify before staking. Gamble responsibly.

// ============================================================================
// CONFIG
// ============================================================================

const VERSION = "1.0.0";
let ORIGIN_FALLBACK = "https://bets.aristocles24.workers.dev"; // env.ORIGIN overrides per deployment
let ORIGIN_PINNED = false; // true once env.ORIGIN arrives — links then ignore the inbound host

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
  // CATALOG_V1 §1,§9 — post-fixture allowances (invariant N3: bounded, never unbounded).
  BUDGET_ENRICH: 34,
  BUDGET_SETTLE: 6,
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
    // CATALOG_V1 §5 — league-scoped aggregate news; 300s sits above the 150s props
    // floor and matches the world TTL, because these feeds move slower than lines (N5).
    news: 300,
  },

  // Hard pre-game cutoff buffer (60s before commence_time)
  PREGAME_CUTOFF_MS: 60_000,
  // Canonical cross-provider start-time matching window (±15 minutes)
  CANONICAL_TIME_WINDOW_MS: 15 * 60_000,

  // Audited base-model ensemble weights (calibrated in log-odds space against closing lines
  // so the post-hoc shrinkage layer refines a calibrated base rather than masking 10-25pp overconfidence).
  W: {
    market: 0.72,
    rating: 0.10,
    form: 0.04,
    profile: 0.03,
    news: 0.03,
    injury: 0.02,
    divergence: 0.10, // CATALOG_V1 §1 — second book, cross-venue line disagreement
    crossVenue: 0.04, // CATALOG_V1 §6 — prediction venue vs sportsbook, capped below a book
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
    key: "nfl", label: "NFL", sport: "football", region: "US", fd: "nfl", priors: { ha: 58, total: 45.5, marginScale: 24, spreadScale: 7.5, totalScale: 7.5, outdoor: true, records: true },
    leagues: [{ slug: "nfl", name: "NFL", espn: "football/nfl", tsdb: "American Football" }],
  },
  {
    key: "ncaaf", label: "College Football", sport: "football", region: "US", fd: "ncaaf", priors: { ha: 62, total: 55, marginScale: 26, spreadScale: 9.0, totalScale: 9.0, outdoor: true, records: true },
    leagues: [{ slug: "ncaaf", name: "NCAA Football", espn: "football/college-football", tsdb: "American Football" }],
  },
  {
    key: "nba", label: "NBA", sport: "basketball", region: "US", fd: "nba", priors: { ha: 62, total: 224, marginScale: 26, spreadScale: 7.0, totalScale: 11.0, outdoor: false, records: true },
    leagues: [{ slug: "nba", name: "NBA", espn: "basketball/nba", tsdb: "Basketball" }],
  },
  {
    key: "ncaab", label: "College Basketball", sport: "basketball", region: "US", fd: "ncaab", priors: { ha: 66, total: 143, marginScale: 28, spreadScale: 6.5, totalScale: 9.5, outdoor: false, records: true },
    leagues: [{ slug: "ncaab", name: "NCAA Men's Basketball", espn: "basketball/mens-college-basketball", tsdb: "Basketball" }],
  },
  {
    key: "wnba", label: "WNBA", sport: "basketball", region: "US", priors: { ha: 60, total: 162, marginScale: 26, outdoor: false, records: true },
    leagues: [{ slug: "wnba", name: "WNBA", espn: "basketball/wnba", tsdb: "Basketball" }],
  },
  {
    key: "mlb", label: "MLB", sport: "baseball", region: "US", fd: "mlb", priors: { ha: 46, total: 8.6, marginScale: 30, spreadScale: 2.1, totalScale: 2.3, outdoor: true, records: true },
    leagues: [{ slug: "mlb", name: "MLB", espn: "baseball/mlb", tsdb: "Baseball" }],
  },
  {
    key: "nhl", label: "NHL", sport: "hockey", region: "US", fd: "nhl", priors: { ha: 50, total: 6.1, marginScale: 22, spreadScale: 1.5, totalScale: 1.4, outdoor: false, records: true },
    leagues: [{ slug: "nhl", name: "NHL", espn: "hockey/nhl", tsdb: "Ice Hockey" }],
  },
  {
    key: "soccer", label: "Soccer", sport: "soccer", region: "World", priors: { ha: 60, total: 2.7, marginScale: 185, spreadScale: 1.15, totalScale: 1.1, outdoor: true, records: true },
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

function parseAmericanSafe(a) {
  if (a == null || a === "") return null;
  if (typeof a === "string") {
    const u = a.trim().toUpperCase();
    if (u === "EVEN" || u === "EV" || u === "PK" || u === "PICK") return 100;
    const cleaned = u.replace(/[^0-9.+-]/g, "");
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) && n !== 0 ? n : null;
  }
  const n = Number(a);
  return Number.isFinite(n) && n !== 0 ? n : null;
}
function americanToDec(a) {
  const n = parseAmericanSafe(a);
  if (n == null) return null;
  return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
}
function americanToProb(a) {
  const d = americanToDec(a);
  return d != null && d > 1 ? 1 / d : null;
}
function probToAmerican(p) {
  const v = clamp(p, 0.01, 0.99);
  return v >= 0.5 ? -Math.round((v / (1 - v)) * 100) : Math.round(((1 - v) / v) * 100);
}
function assertDevigSanityWorker(decimals, probs, overround) {
  if (!Array.isArray(decimals) || !Array.isArray(probs) || decimals.length < 2 || decimals.length !== probs.length) return false;
  if (!Number.isFinite(overround) || overround < 0.99) return false;
  const pSum = probs.reduce((acc, v) => acc + v, 0);
  if (!Number.isFinite(pSum) || Math.abs(pSum - 1) > 1e-4) return false;
  if (overround > 1 + 1e-9) {
    for (let i = 0; i < decimals.length; i++) {
      const be = 1 / decimals[i];
      if (!Number.isFinite(probs[i]) || probs[i] <= 0 || probs[i] >= be - 1e-9) return false;
    }
  }
  return true;
}
function shinDevigWorker(decimals) {
  if (!Array.isArray(decimals) || decimals.length < 2) return null;
  if (decimals.some(d => !Number.isFinite(d) || d <= 1.0001)) return null;
  const raw = decimals.map(d => 1 / d);
  const booked = raw.reduce((acc, v) => acc + v, 0);
  if (!Number.isFinite(booked) || booked < 0.99) return null;
  if (booked <= 1 + 1e-9) {
    const probs = raw.map(v => v / booked);
    return assertDevigSanityWorker(decimals, probs, booked)
      ? { probs, overround: booked, vig: Math.max(0, booked - 1), method: "shin" }
      : null;
  }
  const evalProbs = z => {
    const denom = 2 * (1 - z);
    if (denom <= 1e-9) return raw.map(v => v / booked);
    return raw.map(pi => {
      const disc = z * z + (4 * (1 - z) * pi * pi) / booked;
      return Math.max(0, (Math.sqrt(disc) - z) / denom);
    });
  };
  let lo = 0;
  let hi = 0.999999;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const s = evalProbs(mid).reduce((acc, v) => acc + v, 0);
    if (s > 1) lo = mid;
    else hi = mid;
    if (Math.abs(s - 1) < 1e-12) break;
  }
  const solved = evalProbs((lo + hi) / 2);
  const s = solved.reduce((acc, v) => acc + v, 0);
  const probs = s > 0 ? solved.map(p => p / s) : raw.map(p => p / booked);
  if (!assertDevigSanityWorker(decimals, probs, booked)) return null;
  return { probs, overround: booked, vig: Math.max(0, booked - 1), method: "shin" };
}
function devig(home, away) {
  const dH = americanToDec(home);
  const dA = americanToDec(away);
  if (dH == null || dA == null) return null;
  const h = 1 / dH;
  const a = 1 / dA;
  const s = h + a;
  // Reject incomplete books (e.g. 3-way soccer missing Draw where 1/dH + 1/dA < 0.99)
  if (!Number.isFinite(s) || s < 0.99) return null;
  const ratio = Math.max(dH, dA) / Math.min(dH, dA);
  if (s - 1 > 0.06 || ratio >= 3.0) {
    const sh = shinDevigWorker([dH, dA]);
    if (sh) return { home: sh.probs[0], away: sh.probs[1], vig: sh.vig, method: "shin" };
  }
  const pH = h / s;
  const pA = a / s;
  if (!assertDevigSanityWorker([dH, dA], [pH, pA], s)) return null;
  return { home: pH, away: pA, vig: Math.max(0, s - 1), method: "multiplicative" };
}
function devigThreeWay(home, draw, away) {
  const dH = americanToDec(home);
  const dD = americanToDec(draw);
  const dA = americanToDec(away);
  if (dH == null || dD == null || dA == null) return null;
  const sh = shinDevigWorker([dH, dD, dA]);
  if (!sh) return null;
  return {
    home: sh.probs[0],
    draw: sh.probs[1],
    away: sh.probs[2],
    vig: sh.vig,
    overround: sh.overround,
    method: "shin",
  };
}
function logitWorker(p) {
  const c = clamp(p, 0.005, 0.995);
  return Math.log(c / (1 - c));
}
function sigmoidWorker(x) {
  return 1 / (1 + Math.exp(-x));
}
function tempScaleProbWorker(p, temp = 1.08) {
  return clamp(sigmoidWorker(logitWorker(p) / temp), 0.01, 0.99);
}
function tempScaleThreeWayWorker(probs, temp = 1.08) {
  const invT = 1 / temp;
  const scaled = probs.map(p => Math.max(1e-6, p) ** invT);
  const s = scaled[0] + scaled[1] + scaled[2];
  return [scaled[0] / s, scaled[1] / s, scaled[2] / s];
}
function blendLogOddsWorker(modelProb, marketProb, lambda) {
  const w = clamp(lambda, 0, 1);
  return clamp(sigmoidWorker((1 - w) * logitWorker(marketProb) + w * logitWorker(modelProb)), 0.01, 0.99);
}
function poissonPmfWorker(lambda, k) {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let logFact = 0;
  for (let i = 2; i <= k; i++) logFact += Math.log(i);
  return Math.exp(-lambda + k * Math.log(lambda) - logFact);
}
/** Dixon-Coles bivariate Poisson (rho = -0.11) matching src/lib/spec/sportModels.ts */
function dixonColesSoccerGrid(lambdaHome, lambdaAway, rho = -0.11, maxGoals = 10) {
  const lh = clamp(lambdaHome, 0.25, 4.5);
  const la = clamp(lambdaAway, 0.25, 4.5);
  const grid = [];
  let norm = 0;
  for (let h = 0; h <= maxGoals; h++) {
    const pH = poissonPmfWorker(lh, h);
    for (let a = 0; a <= maxGoals; a++) {
      let tau = 1;
      if (h === 0 && a === 0) tau = 1 - lh * la * rho;
      else if (h === 0 && a === 1) tau = 1 + lh * rho;
      else if (h === 1 && a === 0) tau = 1 + la * rho;
      else if (h === 1 && a === 1) tau = 1 - rho;
      const p = Math.max(0, pH * poissonPmfWorker(la, a) * tau);
      grid.push({ h, a, p });
      norm += p;
    }
  }
  const inv = norm > 0 ? 1 / norm : 1;
  let home = 0;
  let draw = 0;
  let away = 0;
  for (const cell of grid) {
    cell.p *= inv;
    if (cell.h > cell.a) home += cell.p;
    else if (cell.h === cell.a) draw += cell.p;
    else away += cell.p;
  }
  return { home, draw, away, grid };
}
const fmtOdds = a => {
  const n = parseAmericanSafe(a);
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

// CATALOG_V1 §1,§9 — subrequest ceiling is a hard CF constraint (50 free / 1000 paid).
// invariant N3 — exhaustion degrades by rejection; every caller already swallows or
// stale-serves, so the top-level handler never 500s on budget alone.
// Ceiling sits below the free-tier 50 so fixture collection keeps headroom to finish.
const BUDGET = {
  ceiling: 100,   // paid-tier 1000 with wide margin; free tier: drop to 40 (see BINDINGS)
  used: 0,
  peak: 0,
  exhausted: false,
  requests: 0,
  // Enrichment/settlement run after fixture collection but must not starve it of
  // headroom for domains that have not collected yet: each post-fixture phase gets
  // its own sub-allowance, and the phase name is exposed for telemetry.
  phase: null, // "enrich" | "settle" | null
  phaseLeft: null, // null = no post-fixture phase active
};
// Requests can overlap inside one isolate, so the pool is shared per isolate and reset
// only when the outermost request starts. That over-counts rather than under-counts.
let ACTIVE_REQUESTS = 0;

function beginRequest() {
  ACTIVE_REQUESTS += 1;
  if (ACTIVE_REQUESTS === 1) {
    BUDGET.used = 0;
    BUDGET.exhausted = false;
    BUDGET.phase = null;
    BUDGET.phaseLeft = null;
    BUDGET.requests += 1;
    NEWS_LEAGUES = new Map();
    VENUE_LEAGUES = new Map();
    SECOND_BOOK_LEAGUES = new Map();
  }
}
function endRequest() {
  ACTIVE_REQUESTS = Math.max(0, ACTIVE_REQUESTS - 1);
}
const budgetLeft = () => Math.max(0, BUDGET.ceiling - BUDGET.used);

/** Charge one subrequest and record the peak for /api/status. Throws on exhaustion. */
function chargeSubrequest() {
  if (BUDGET.phaseLeft != null) {
    if (BUDGET.phaseLeft <= 0) {
      BUDGET.exhausted = true;
      const err = new Error("budget-exhausted");
      err.code = "BUDGET_EXHAUSTED";
      throw err;
    }
    BUDGET.phaseLeft -= 1;
  }
  // Unphased charges (fixtures, world) leave an enrichment reserve untouched, so the
  // post-fixture phases keep headroom even when every domain collects. Without this the
  // phase allowance is nominal: a drained global ceiling kills news before it starts.
  if (BUDGET.phaseLeft == null && budgetLeft() <= CFG.BUDGET_ENRICH + CFG.BUDGET_SETTLE) {
    BUDGET.exhausted = true;
    const err = new Error("budget-reserved");
    err.code = "BUDGET_EXHAUSTED";
    throw err;
  }
  if (budgetLeft() <= 0) {
    BUDGET.exhausted = true;
    const err = new Error("budget-exhausted");
    err.code = "BUDGET_EXHAUSTED";
    throw err;
  }
  BUDGET.used += 1;
  if (BUDGET.used > BUDGET.peak) BUDGET.peak = BUDGET.used;
}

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

function trip(host, code, immediate = false) {
  const c = circuit(host);
  c.fails += 1;
  c.failTotal += 1;
  c.lastCode = code;
  if (immediate || code === 402 || c.fails >= 3) {
    const cooldownMs = code === 402 ? 120000 : Math.min(120000, 12000 * 2 ** Math.max(0, c.fails - 3));
    c.openUntil = Date.now() + cooldownMs;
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
    chargeSubrequest(); // CATALOG_V1 §9 — a retry is a second subrequest, not a free replay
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
      if (res.status === 402) {
        trip(host, 402, true);
        throw new Error(`http-402-billing:${host}`);
      }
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

const ESPN_COMPETITION_MAP = {
  "uefa.champions": "ucl",
  "775": "ucl",
  "uefa.europa": "uel",
  "776": "uel",
  "eng.1": "epl",
  "esp.1": "laliga",
  "ita.1": "seriea",
  "ger.1": "bundesliga",
  "fra.1": "ligue1",
  "usa.1": "mls",
  "mex.1": "ligamx",
  "bra.1": "brasileirao",
  "arg.1": "primera",
  "ned.1": "eredivisie",
  "por.1": "primeira",
  "tur.1": "superlig",
  "jpn.1": "jleague",
  "kor.1": "kleague",
  "aus.1": "aleague",
};

async function espnScoreboard(league) {
  if (!league.espn) return null;
  const data = await fetchJson(espnUrl(league.espn, league.dates ? { dates: league.dates } : {}));
  const events = Array.isArray(data?.events) ? data.events : [];
  const meta = data?.leagues?.[0] || null;
  if (meta) {
    for (const ev of events) {
      ev._espnLeagueMeta = { id: meta.id ? String(meta.id) : null, slug: meta.slug || null, name: meta.name || null };
    }
  }
  return events;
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

const FD_WANTED = new Set([
  "MONEY_LINE",
  "MATCH_BETTING",
  "WIN-DRAW-WIN",
  "3_WAY_MONEYLINE",
  "MATCH_HANDICAP_(2-WAY)",
  "TOTAL_POINTS_(OVER/UNDER)",
  "OVER_UNDER_25_GOALS",
  "FIGHT_WINNER",
  "TO_WIN_THE_FIGHT",
]);

// CATALOG_V1 §3 — player prop surface. Same request, same host, same cache as the
// moneyline board, so no extra subrequest and no new circuit entry (invariant N2).
// CATALOG_V1 §3 — TD market family. ATTD is verified on the live board; the
// FIRST/LAST/MULTI variants are matched by pattern so a naming tweak on FanDuel's
// side cannot silently drop the market. [unverified: exact type strings for
// FIRST/LAST/MULTI — none were present on the slate at integration time]
const FD_PROP_BUCKETS = [
  [/^ANY_TIME_TOUCHDOWN_SCORER$/, "attd"],
  [/^FIRST_[A-Z_]*TOUCHDOWN/, "firstTd"],
  [/^LAST_[A-Z_]*TOUCHDOWN/, "lastTd"],
  [/(\d+)_OR_MORE_TOUCHDOWN/, "multiTd"],
  [/^PLAYER_X_ALT_PASSING_YARDS_HIGH$/, "passYdsAlt"],
  [/^PLAYER_X_ALT_RECEIVING_YARDS_HIGH$/, "recYdsAlt"],
];
const PROP_BUCKETS = FD_PROP_BUCKETS.map(([, k]) => k);

function propBucket(marketType) {
  const t = String(marketType || "");
  for (const [re, key] of FD_PROP_BUCKETS) if (re.test(t)) return key;
  return null;
}

/** FanDuel multi-TD types carry their threshold in the type (`..._2_OR_MORE_...`). */
function propThreshold(marketType) {
  const m = String(marketType || "").match(/(\d+)_OR_MORE_TOUCHDOWN/);
  return m ? Number(m[1]) : null;
}
const FD_PROP_CAP = 80; // per market, bounds memory on deep ATTD boards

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

  const board = new Map(); // eventId -> { event, url, markets, props }
  for (const m of Object.values(data?.attachments?.markets || {})) {
    const propKey = propBucket(m.marketType);
    if (!propKey && !FD_WANTED.has(m.marketType)) continue;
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
        team: r.teamAbbr || null,
        // CATALOG_V1 §4 — FanDuel's own fair decimal, when published, beats the
        // displayed american for combining legs.
        fair: r.winRunnerOdds?.trueOdds?.decimalOdds?.decimalOdds ?? null,
      }));
    if (runners.length < 2) continue;
    const entry = board.get(String(m.eventId)) || {
      event: ev,
      url: `https://sportsbook.fanduel.com/event/${m.eventId}`,
      markets: {},
      props: {},
    };
    // CATALOG_V1 §3 — props live beside markets, keyed by raw type so the exact
    // market survives into settlement; applyFdProps buckets them by family.
    // CATALOG_V1 §4 — `sgmMarket` is a market-level flag; it decides SGP eligibility.
    if (propKey) {
      entry.props[m.marketType] ||= { sgm: m.sgmMarket === true, runners: [] };
      entry.props[m.marketType].runners.push(...runners.slice(0, FD_PROP_CAP));
    }
    else entry.markets[m.marketType] = { name: m.marketName, runners };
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

// -------- The Odds API (second sportsbook) — CATALOG_V1 §1, gap "additional odds" --------
// Paid: COST.oddsApi = 1 credit per request, one request prices a whole league, cached
// 600 s. Without ODDS_API_KEY every function here short-circuits to empty (invariant N9).

const ODDS_API_BASE = "https://api.the-odds-api.com/v4";
const ODDS_SPORTS = {
  nfl: "americanfootball_nfl",
  ncaaf: "americanfootball_ncaaf",
  nba: "basketball_nba",
  mlb: "baseball_mlb",
  nhl: "icehockey_nhl",
  epl: "soccer_epl",
  ucl: "soccer_uefa_champs_league",
  uel: "soccer_uefa_europa_league",
  laliga: "soccer_spain_la_liga",
  seriea: "soccer_italy_serie_a",
  bundesliga: "soccer_germany_bundesliga",
  ligue1: "soccer_france_ligue_one",
  mls: "soccer_usa_mls",
  eredivisie: "soccer_netherlands_eredivisie",
  primeira: "soccer_portugal_primeira_liga",
};
const BOOK_PREF = ["pinnacle", "draftkings", "betmgm"]; // sharp first (Pinnacle lives in eu region)
const SECOND_BOOK_CAP = 4; // leagues priced per invocation
let SECOND_BOOK_LEAGUES = new Map(); // reset per request in beginRequest()

const pairKey = (home, away) => `${String(home).toLowerCase().trim()}|${String(away).toLowerCase().trim()}`;

/**
 * Pre-calibration Moneyline-to-Spread Sign Sanity Check.
 * Quarantines any line where consensus ML favorite/underdog polarity contradicts spread sign.
 */
function checkSpreadMoneylineSignSanityWorker({ homeMl, awayMl, homeSpread, awaySpread, homeTeam, awayTeam }) {
  const hLabel = homeTeam || "Home";
  const aLabel = awayTeam || "Away";
  const hasHS = typeof homeSpread === "number" && Number.isFinite(homeSpread);
  const hasAS = typeof awaySpread === "number" && Number.isFinite(awaySpread);
  if (hasHS && hasAS && Math.abs(homeSpread + awaySpread) > 0.01) {
    return { ok: false, reason: `SIGN_MISMATCH: opposing spreads do not sum to zero (${homeSpread} vs ${awaySpread}).` };
  }
  const effSpread = hasHS ? homeSpread : hasAS ? -awaySpread : null;
  if (effSpread == null) return { ok: true, reason: null };
  const hasH = typeof homeMl === "number" && Number.isFinite(homeMl) && homeMl !== 0;
  const hasA = typeof awayMl === "number" && Number.isFinite(awayMl) && awayMl !== 0;
  if (hasH && hasA) {
    const homeFav = (homeMl <= -105 && awayMl >= 100) || (homeMl <= -125 && homeMl < awayMl);
    const awayFav = (awayMl <= -105 && homeMl >= 100) || (awayMl <= -125 && awayMl < homeMl);
    if (homeFav && effSpread >= 0.5) {
      return { ok: false, reason: `SIGN_MISMATCH: ${hLabel} ML favorite (${homeMl}) contradicts underdog spread (+${effSpread}).` };
    }
    if (awayFav && effSpread <= -0.5) {
      return { ok: false, reason: `SIGN_MISMATCH: ${aLabel} ML favorite (${awayMl}) contradicts ${hLabel} favorite spread (${effSpread}).` };
    }
  } else if (hasH) {
    if (homeMl <= -120 && effSpread >= 0.5) return { ok: false, reason: `SIGN_MISMATCH: ${hLabel} ML ${homeMl} contradicts +${effSpread}.` };
    if (homeMl >= 120 && effSpread <= -0.5) return { ok: false, reason: `SIGN_MISMATCH: ${hLabel} ML +${homeMl} contradicts ${effSpread}.` };
  } else if (hasA) {
    if (awayMl <= -120 && effSpread <= -0.5) return { ok: false, reason: `SIGN_MISMATCH: ${aLabel} ML ${awayMl} contradicts ${hLabel} ${effSpread}.` };
    if (awayMl >= 120 && effSpread >= 0.5) return { ok: false, reason: `SIGN_MISMATCH: ${aLabel} ML +${awayMl} contradicts ${hLabel} +${effSpread}.` };
  }
  return { ok: true, reason: null };
}

function isExpiredForPregameWorker(ev, now = Date.now()) {
  if (!ev || ev.isMarket || ev.isEvent || ev.domain === "markets" || ev.domain === "world") return false;
  const st = String(ev.status?.state || "").toLowerCase();
  if (st && st !== "pre") return true;
  if (typeof ev.startTs === "number" && Number.isFinite(ev.startTs) && ev.startTs > 0) {
    return now >= ev.startTs - CFG.PREGAME_CUTOFF_MS;
  }
  return false;
}

/** One league, cached. Returns array of canonicalized second-book quotes with commenceTs. */
async function secondBookBoard(slug) {
  const sport = ODDS_SPORTS[slug];
  if (!sport || budgetLeft() <= 0 || !keyed("oddsApi") || !checkBudget("oddsApi", 1)) return [];
  const isSoccerSport = sport.startsWith("soccer_");
  const r = await cached(`secondbook:${slug}:v3`, CFG.TTL.markets, async () => {
    const url = `${ODDS_API_BASE}/sports/${sport}/odds/?regions=us,eu&markets=h2h&oddsFormat=american&bookmakers=${BOOK_PREF.join(",")}&apiKey=${keyFor("oddsApi")}`;
    const data = await fetchJson(url);
    const out = [];
    for (const ev of Array.isArray(data) ? data : []) {
      for (const want of BOOK_PREF) {
        const bm = (ev.bookmakers || []).find(b => b.key === want);
        const h2h = bm?.markets?.find(m => m.key === "h2h");
        if (!h2h) continue;
        const outcomes = h2h.outcomes || [];
        const drawOut = outcomes.find(o => /^(draw|tie|x)$/i.test(String(o.name || "").trim())) || null;
        const nonDraw = drawOut ? outcomes.filter(o => o !== drawOut) : outcomes;
        const pair = bindTwoWayOutcomes(nonDraw, ev.home_team, ev.away_team, o => o.name);
        const homeMl = parseAmericanSafe(pair?.home?.price);
        const awayMl = parseAmericanSafe(pair?.away?.price);
        const drawMl = drawOut ? parseAmericanSafe(drawOut.price) : null;
        if (homeMl == null || awayMl == null) continue;
        if (isSoccerSport && drawMl == null) continue; // refuse incomplete 3-way soccer feed
        out.push({
          key: pairKey(ev.home_team, ev.away_team),
          homeTeam: ev.home_team,
          awayTeam: ev.away_team,
          commenceTs: isoTs(ev.commence_time) || null,
          book: bm.title || want,
          homeMl,
          drawMl,
          awayMl,
        });
        break;
      }
    }
    return out;
  });
  return Array.isArray(r.value) ? r.value : [];
}

/** Attach the sharp second book as the divergence prior using canonical ±15m + neutral-site swap matching. */
async function secondBookQuote(ev) {
  const slug = ev.league;
  if (!ODDS_SPORTS[slug] || !ev.odds?.implied) return;
  if (!SECOND_BOOK_LEAGUES.has(slug)) {
    if (SECOND_BOOK_LEAGUES.size >= SECOND_BOOK_CAP) return;
    SECOND_BOOK_LEAGUES.set(slug, secondBookBoard(slug).catch(() => []));
  }
  const board = await SECOND_BOOK_LEAGUES.get(slug);
  if (!Array.isArray(board) || !board.length) return;

  let hit = null;
  let swapped = false;
  const evHomeKey = teamKey(ev.home?.name);
  const evAwayKey = teamKey(ev.away?.name);

  for (const row of board) {
    if (ev.startTs && row.commenceTs && Math.abs(ev.startTs - row.commenceTs) > CFG.CANONICAL_TIME_WINDOW_MS) {
      continue;
    }
    const rHomeKey = teamKey(row.homeTeam);
    const rAwayKey = teamKey(row.awayTeam);
    const direct =
      (rHomeKey && evHomeKey && (rHomeKey === evHomeKey || rHomeKey.includes(evHomeKey) || evHomeKey.includes(rHomeKey))) &&
      (rAwayKey && evAwayKey && (rAwayKey === evAwayKey || rAwayKey.includes(evAwayKey) || evAwayKey.includes(rAwayKey)));
    if (direct) {
      hit = row;
      swapped = false;
      break;
    }
    const rev =
      (rHomeKey && evAwayKey && (rHomeKey === evAwayKey || rHomeKey.includes(evAwayKey) || evAwayKey.includes(rHomeKey))) &&
      (rAwayKey && evHomeKey && (rAwayKey === evHomeKey || rAwayKey.includes(evHomeKey) || evHomeKey.includes(rAwayKey)));
    if (rev) {
      hit = row;
      swapped = true;
      break;
    }
  }
  if (!hit) return;
  if (String(hit.book).toLowerCase().includes(String(ev.odds?.provider || "").toLowerCase())) return; // same book is not divergence
  const orientedHomeMl = swapped ? hit.awayMl : hit.homeMl;
  const orientedAwayMl = swapped ? hit.homeMl : hit.awayMl;
  const dv =
    hit.drawMl != null
      ? devigThreeWay(orientedHomeMl, hit.drawMl, orientedAwayMl)
      : ev.domain === "soccer"
        ? null
        : devig(orientedHomeMl, orientedAwayMl);
  if (!dv) return;
  const existing = ev.odds.prior;
  const priorObj = {
    provider: hit.book,
    homeMl: orientedHomeMl,
    drawMl: hit.drawMl ?? null,
    awayMl: orientedAwayMl,
    implied: dv,
  };
  // keep the sharper quote: prefer Pinnacle/DraftKings/BetMGM over any syndicated prior already present
  if (existing && !BOOK_PREF.some(b => String(existing.provider || "").toLowerCase().includes(b))) {
    ev.odds.prior = priorObj;
  } else if (!existing) {
    ev.odds.prior = priorObj;
  }
}

// -------- Kalshi (second prediction venue) — CATALOG_V1 §6, priority P7 --------

// Series tickers probed live 2026-11-22. Keyed by league slug because the two soccer
// competitions are separate series; a league without a series simply never matches.
const KALSHI_BASE = "https://api.elections.kalshi.com/trade-api/v2";
const KALSHI_SERIES = { nfl: "KXNFLGAME", nba: "KXNBAGAME", mlb: "KXMLBGAME", nhl: "KXNHLGAME", epl: "KXEPLGAME", ucl: "KXUCLGAME" };
const VENUE_SPORTS = 3; // series fetched per request cycle
let VENUE_LEAGUES = new Map(); // reset per request in beginRequest()

const midOf = m => {
  const bid = Number(m.yes_bid_dollars);
  const ask = Number(m.yes_ask_dollars);
  if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) return null;
  if (ask < bid) return null;
  return { mid: (bid + ask) / 2, spread: ask - bid };
};

/** One series, cached. Returns eventTicker -> { sides, spread, away, home }.
 *  Tickers concatenate league abbreviations (KXNBAGAME-26NOV27DALPHX), which do not line
 *  up with ESPN's, so the event list is read for its `title` ("Dallas vs Phoenix" — away
 *  first) and sides are matched on the team name instead (invariant N10: no guessing). */
async function kalshiBoard(slug) {
  const series = KALSHI_SERIES[slug];
  if (!series || budgetLeft() <= 0 || !checkBudget("kalshi")) return new Map();
  const r = await cached(`venue:kalshi:${series}:v4`, CFG.TTL.markets, async () => {
    const events = await fetchJson(`${KALSHI_BASE}/events?series_ticker=${series}&status=open&limit=200`);
    const titles = {};
    for (const e of events?.events || []) {
      const [away, home] = String(e.title || "").split(/\s+vs\.?\s+/i);
      if (away && home) titles[e.event_ticker] = { away: away.trim(), home: home.trim() };
    }
    if (!Object.keys(titles).length) return {};
    const data = await fetchJson(`${KALSHI_BASE}/markets?series_ticker=${series}&status=open&limit=1000`);
    const out = {};
    for (const m of data?.markets || []) {
      if (m.status !== "active") continue;
      const q = midOf(m);
      // Kalshi is thin by construction (25-38 pt spreads are the norm here), so the spread is
      // carried out rather than used to drop: the signal decays on it and cuts at 0.35.
      if (!q || q.spread > 0.45) continue;
      const teams = titles[m.event_ticker];
      if (!teams) continue;
      const slot = (out[m.event_ticker] ||= { sides: {}, spread: q.spread, ...teams });
      const label = String(m.yes_sub_title || "").trim().toLowerCase();
      if (label === "tie" || label === "draw") slot.sides.draw = q.mid;
      else if (label) slot.sides[label] = q.mid;
    }
    return out;
  });
  return new Map(Object.entries(r.value || {}));
}

/** Team codes are concatenated after the date in the ticker: KXNFLGAME-26NOV30CARTB. */
const tickerPair = ticker => (String(ticker).split("-")[1] || "").replace(/^\d{2}[A-Z]{3}\d{2}/, "");

const WORKER_QUALIFIERS = new Set([
  "state", "tech", "am", "st", "north", "south", "east", "west",
  "northern", "southern", "eastern", "western", "central", "coastal",
  "atlantic", "pacific", "international", "poly", "christian", "methodist",
]);

const normTeamTokens = s =>
  String(s || "")
    .toLowerCase()
    .replace(/\ba\s*&\s*m\b/g, " am ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(w => w.length >= 2 && w !== "the" && w !== "of" && w !== "university");

const qualifiersClashWorker = (ta, tb) => {
  const qa = ta.filter(t => WORKER_QUALIFIERS.has(t));
  const qb = tb.filter(t => WORKER_QUALIFIERS.has(t));
  return qa.some(q => !qb.includes(q)) || qb.some(q => !qa.includes(q));
};

/** Qualifier-safe team matcher: prevents base names ("Georgia", "Arizona", "Michigan")
 *  from colliding with suffixed rivals ("Georgia Tech", "Arizona State", "Michigan State"). */
const nameMatch = (fullName, label) => {
  const full = normTeamTokens(fullName).join(" ");
  const lab = normTeamTokens(label).join(" ");
  if (!full || !lab) return false;
  if (full === lab) return true;
  const tf = full.split(" ");
  const tl = lab.split(" ");
  if (qualifiersClashWorker(tf, tl)) return false;
  const shorter = tf.length <= tl.length ? tf : tl;
  const longer = tf.length <= tl.length ? tl : tf;
  if (shorter.every((t, idx) => longer[idx] === t)) return true;
  const off = longer.length - shorter.length;
  if (shorter.every((t, idx) => longer[off + idx] === t) && shorter.every(t => !WORKER_QUALIFIERS.has(t))) {
    return shorter.length >= 2 || (shorter[0] && shorter[0].length >= 4);
  }
  return false;
};

/** Bind two-way outcomes in descending team-name length order and enforce distinct runners. */
function bindTwoWayOutcomes(outcomes, homeTeam, awayTeam, getLabel, getSide) {
  if (!Array.isArray(outcomes) || outcomes.length < 2) return null;
  let homeIdx = -1;
  let awayIdx = -1;
  const used = new Set();
  const cands = [
    { side: "home", name: homeTeam, len: normTeamTokens(homeTeam).join(" ").length },
    { side: "away", name: awayTeam, len: normTeamTokens(awayTeam).join(" ").length },
  ].sort((a, b) => b.len - a.len);

  for (const c of cands) {
    const target = normTeamTokens(c.name).join(" ");
    if (!target) continue;
    for (let i = 0; i < outcomes.length; i++) {
      if (used.has(i)) continue;
      if (normTeamTokens(getLabel(outcomes[i])).join(" ") === target) {
        if (c.side === "home" && homeIdx === -1) { homeIdx = i; used.add(i); break; }
        if (c.side === "away" && awayIdx === -1) { awayIdx = i; used.add(i); break; }
      }
    }
  }
  for (const c of cands) {
    if ((c.side === "home" && homeIdx !== -1) || (c.side === "away" && awayIdx !== -1)) continue;
    for (let i = 0; i < outcomes.length; i++) {
      if (used.has(i)) continue;
      if (nameMatch(getLabel(outcomes[i]), c.name)) {
        if (c.side === "home") { homeIdx = i; used.add(i); break; }
        if (c.side === "away") { awayIdx = i; used.add(i); break; }
      }
    }
  }
  if ((homeIdx === -1 || awayIdx === -1) && getSide) {
    for (let i = 0; i < outcomes.length; i++) {
      if (used.has(i)) continue;
      const s = getSide(outcomes[i]);
      if (s === "HOME" && homeIdx === -1) { homeIdx = i; used.add(i); }
      else if (s === "AWAY" && awayIdx === -1) { awayIdx = i; used.add(i); }
    }
  }
  if (homeIdx === -1 || awayIdx === -1 || homeIdx === awayIdx) return null;
  return { home: outcomes[homeIdx], away: outcomes[awayIdx] };
}

function venueFor(ev, board) {
  for (const [ticker, slot] of board) {
    if (!nameMatch(ev.home?.name, slot.home) || !nameMatch(ev.away?.name, slot.away)) continue;
    const homeMid = slot.sides[String(slot.home).toLowerCase()];
    const awayMid = slot.sides[String(slot.away).toLowerCase()];
    if (!Number.isFinite(homeMid) || !Number.isFinite(awayMid)) continue;
    return { venue: "kalshi", ticker, home: homeMid, away: awayMid, spread: slot.spread };
  }
  return null;
}

async function venueAttach(ev) {
  const slug = ev.league;
  if (!KALSHI_SERIES[slug]) return;
  if (!VENUE_LEAGUES.has(slug)) {
    if (VENUE_LEAGUES.size >= VENUE_SPORTS) return;
    VENUE_LEAGUES.set(slug, kalshiBoard(slug).catch(() => new Map()));
  }
  const board = await VENUE_LEAGUES.get(slug);
  const hit = venueFor(ev, board);
  if (hit) ev.context.venue = hit;
}

// -------- Intel worker (world intelligence, news context) --------

function withDeadline(promise, ms, fallback) {
  return Promise.race([promise, sleep(ms).then(() => fallback)]).catch(() => fallback);
}

async function intelGet(path, { tries = 3, timeout = 6500 } = {}) {
  // invariant N2 — this adapter bypasses safeFetch, so it must honour the breaker itself.
  const host = hostOf(CFG.INTEL_BASE);
  if (circuitOpen(host)) {
    const err = new Error(`circuit-open:${host}`);
    err.code = "CIRCUIT_OPEN";
    throw err;
  }
  let last = null;
  for (let i = 0; i < tries; i++) {
    chargeSubrequest(); // invariant N3 — each retry is a subrequest
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(`${CFG.INTEL_BASE}${path}`, {
        headers: { "user-agent": CFG.UA, accept: "application/json" },
        signal: ctrl.signal,
        cf: { cacheTtl: 45, cacheEverything: true },
      });
      const c = circuit(host);
      c.calls += 1;
      c.lastCode = res.status;
      if (res.ok) {
        const data = await res.json();
        c.ok = true;
        c.fails = 0;
        return data;
      }
      c.ok = false;
      last = new Error(`intel-http-${res.status}`);
      if (res.status === 402) {
        trip(host, 402, true);
        throw last;
      }
      if (res.status === 400 || res.status === 404) throw last;
      if (res.status >= 500 || res.status === 429) trip(host, res.status);
    } catch (e) {
      last = e;
      trip(host, e.name === "AbortError" ? "timeout" : e.message || "intel");
    } finally {
      clearTimeout(timer);
    }
    await sleep(180 + Math.random() * 220);
  }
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

function parseLineNum(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const cleaned = String(v).trim().replace(/^[ou]/i, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseEspnDetailsSpread(details, home, away) {
  if (!details || typeof details !== "string") return null;
  const m = details.trim().match(/^([A-Za-z0-9.&'\-\s]{2,28})\s+([+-]?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const label = m[1].trim().toLowerCase();
  const val = Number(m[2]);
  if (!Number.isFinite(val)) return null;
  const matchesTeam = (team) => {
    if (!team) return false;
    const candidates = [team.abbr, team.short, team.name]
      .filter(Boolean)
      .map((s) => String(s).trim().toLowerCase());
    return candidates.some((c) => c === label || (c.length >= 4 && (c.includes(label) || label.includes(c))));
  };
  const isHome = matchesTeam(home);
  const isAway = matchesTeam(away);
  if (isHome && !isAway) return val;
  if (isAway && !isHome) return -val;
  return null;
}

function formatVenueNameWorker(venue) {
  if (!venue) return null;
  if (typeof venue === "string") return venue.trim() || null;
  const parts = [venue.name || venue.fullName, venue.city, venue.state].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

function espnOdds(comp, domainKey, homeTeamInfo, awayTeamInfo) {
  const oddsList = Array.isArray(comp?.odds) ? comp.odds.filter(Boolean) : [];
  if (!oddsList.length) return null;

  let provider = null;
  let url = null;
  let home = null;
  let away = null;
  let draw = null;
  let rawSpread = null;
  let rawAwaySpread = null;
  let spreadHomePrice = null;
  let spreadAwayPrice = null;
  let total = null;
  let overPrice = null;
  let underPrice = null;
  let trackingLeagueSlug = null;
  let homeFavFlag = null;

  for (const o of oddsList) {
    if (!provider && o.provider?.name) provider = o.provider.name;
    if (!url && o.link?.href) url = o.link.href;

    const hMl = parseAmericanSafe(
      o.moneyline?.home?.current?.odds ??
      o.moneyline?.home?.close?.odds ??
      o.moneyline?.home?.open?.odds ??
      o.homeTeamOdds?.moneyLine ??
      o.homeTeamOdds?.current?.moneyLine
    );
    const aMl = parseAmericanSafe(
      o.moneyline?.away?.current?.odds ??
      o.moneyline?.away?.close?.odds ??
      o.moneyline?.away?.open?.odds ??
      o.awayTeamOdds?.moneyLine ??
      o.awayTeamOdds?.current?.moneyLine
    );
    const dMl = parseAmericanSafe(
      o.moneyline?.draw?.current?.odds ??
      o.moneyline?.draw?.close?.odds ??
      o.drawOdds?.moneyLine
    );
    if (home == null && hMl != null) home = hMl;
    if (away == null && aMl != null) away = aMl;
    if (draw == null && dMl != null) draw = dMl;

    const candAwaySpread = parseLineNum(
      o.pointSpread?.away?.current?.line ??
      o.pointSpread?.away?.close?.line ??
      o.pointSpread?.away?.open?.line ??
      o.awayTeamOdds?.spread ??
      o.awayTeamOdds?.current?.pointSpread?.alternateDisplayValue
    );
    let candHomeSpread = parseLineNum(
      o.pointSpread?.home?.current?.line ??
      o.pointSpread?.home?.close?.line ??
      o.pointSpread?.home?.open?.line ??
      o.spread ??
      o.homeTeamOdds?.spread ??
      o.homeTeamOdds?.current?.pointSpread?.alternateDisplayValue
    );
    if (candHomeSpread == null && candAwaySpread != null) {
      candHomeSpread = -candAwaySpread;
    }
    if (candHomeSpread == null && typeof o.details === "string") {
      candHomeSpread = parseEspnDetailsSpread(o.details, homeTeamInfo, awayTeamInfo);
    }
    if (rawSpread == null && candHomeSpread != null) {
      rawSpread = candHomeSpread;
      if (rawAwaySpread == null) rawAwaySpread = candAwaySpread != null ? candAwaySpread : -candHomeSpread;
    }
    if (spreadHomePrice == null) {
      spreadHomePrice = parseAmericanSafe(
        o.pointSpread?.home?.current?.odds ??
        o.pointSpread?.home?.close?.odds ??
        o.pointSpread?.home?.open?.odds ??
        o.homeTeamOdds?.spreadOdds
      );
    }
    if (spreadAwayPrice == null) {
      spreadAwayPrice = parseAmericanSafe(
        o.pointSpread?.away?.current?.odds ??
        o.pointSpread?.away?.close?.odds ??
        o.pointSpread?.away?.open?.odds ??
        o.awayTeamOdds?.spreadOdds
      );
    }

    if (total == null) {
      total = parseLineNum(
        o.overUnder ??
        o.total?.over?.current?.line ??
        o.total?.over?.close?.line ??
        o.total?.over?.open?.line
      );
    }
    if (overPrice == null) {
      overPrice = parseAmericanSafe(o.total?.over?.current?.odds ?? o.total?.over?.close?.odds ?? o.overOdds);
    }
    if (underPrice == null) {
      underPrice = parseAmericanSafe(o.total?.under?.current?.odds ?? o.total?.under?.close?.odds ?? o.underOdds);
    }
    if (!trackingLeagueSlug) {
      trackingLeagueSlug =
        o.moneyline?.home?.close?.link?.tracking?.tags?.league ??
        o.moneyline?.home?.current?.link?.tracking?.tags?.league ??
        o.total?.over?.close?.link?.tracking?.tags?.league ??
        null;
    }
    if (homeFavFlag == null && o.homeTeamOdds?.favorite != null) {
      homeFavFlag = Boolean(o.homeTeamOdds.favorite);
    }
  }

  // If spread exists without explicit spread prices, default standard -110/-110 only if book omitted juice
  if (rawSpread != null && spreadHomePrice == null && spreadAwayPrice == null) {
    spreadHomePrice = -110;
    spreadAwayPrice = -110;
  }

  const signCheck = checkSpreadMoneylineSignSanityWorker({
    homeMl: home,
    awayMl: away,
    homeSpread: rawSpread,
    awaySpread: rawAwaySpread,
    homeTeam: homeTeamInfo?.name,
    awayTeam: awayTeamInfo?.name,
  });
  const spread = signCheck.ok ? rawSpread : null;
  const signMismatch = signCheck.ok ? null : signCheck.reason;

  const isSoccer = domainKey === "soccer";
  let dv = null;
  let incompleteThreeWay = false;
  if (draw != null && home != null && away != null) {
    dv = devigThreeWay(home, draw, away);
  } else if (isSoccer) {
    // Never 2-way normalize a 3-way soccer book missing Draw!
    incompleteThreeWay = home != null && away != null;
    dv = null;
  } else if (home != null && away != null) {
    dv = devig(home, away);
  }

  return {
    provider: provider || "ESPN",
    url,
    homeMl: home,
    drawMl: draw,
    awayMl: away,
    spread,
    spreadHomePrice: signCheck.ok ? spreadHomePrice : null,
    spreadAwayPrice: signCheck.ok ? spreadAwayPrice : null,
    signMismatch,
    total,
    overPrice,
    underPrice,
    implied: dv
      ? {
          home: dv.home,
          ...(dv.draw != null ? { draw: dv.draw } : {}),
          away: dv.away,
          vig: dv.vig,
          method: dv.method,
        }
      : null,
    incompleteThreeWay,
    trackingLeagueSlug,
    homeFav: homeFavFlag != null ? homeFavFlag : (home != null && away != null ? home < away : rawSpread != null ? rawSpread < 0 : false),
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
        state: venueRaw.address?.state || null,
        country: venueRaw.address?.country || null,
        lat: +venueRaw.address?.latitude || null,
        lon: +venueRaw.address?.longitude || null,
      }
    : null;
  const venueName = formatVenueNameWorker(venue);

  const odds = espnOdds(comp, domain.key, home, away);

  // Authoritative competition ID verification (prevents UCL <-> UEL cross-labeling)
  const metaSlug =
    odds?.trackingLeagueSlug ||
    raw?._espnLeagueMeta?.slug ||
    raw?._espnLeagueMeta?.id ||
    null;
  const mappedSlug = metaSlug ? ESPN_COMPETITION_MAP[String(metaSlug).toLowerCase()] : null;
  const resolvedLeague = (mappedSlug && LEAGUE_BY_SLUG.get(mappedSlug)) || league;

  const sources = [
    { name: "ESPN", url: raw.links?.[0]?.href || comp.links?.[0]?.href || null, type: "fixture" },
  ];
  if (odds) sources.push({ name: `${odds.provider} (via ESPN)`, url: odds.url, type: "market" });

  const neutralSite = Boolean(comp.neutralSite);
  return {
    id: idFor("espn", domain.key, resolvedLeague.slug, home.name, away.name, new Date(startTs || 0).toISOString().slice(0, 10)),
    domain: domain.key,
    sport: domain.sport,
    league: resolvedLeague.slug,
    leagueName: resolvedLeague.name,
    region: resolvedLeague.country || domain.region,
    name: neutralSite ? `${away.name} vs ${home.name}` : `${away.name} @ ${home.name}`,
    neutralSite,
    venueName,
    home,
    away,
    startTs,
    venue,
    status: st,
    odds,
    priors: domain.priors,
    sources,
    // CATALOG_V1 §9 — raw ESPN id is the settlement address; additive to upstream (N1)
    upstream: { fixture: "espn", market: odds ? "espn" : null, eventId: raw.id || null },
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
  const mlRaw =
    fdEntry.markets?.MATCH_BETTING?.runners ||
    fdEntry.markets?.["WIN-DRAW-WIN"]?.runners ||
    fdEntry.markets?.["3_WAY_MONEYLINE"]?.runners ||
    fdEntry.markets?.MONEY_LINE?.runners ||
    [];
  const drawR = mlRaw.find(r => /^(draw|tie|x)$/i.test(String(r.name || "").trim()) || String(r.side || "").toUpperCase() === "DRAW") || null;
  const mlNonDraw = drawR ? mlRaw.filter(r => r !== drawR) : mlRaw;
  const mlPair = bindTwoWayOutcomes(mlNonDraw, ev.home.name, ev.away.name, r => r.name, r => r.side);
  const homeR = mlPair?.home || null;
  const awayR = mlPair?.away || null;
  if (!homeR && !awayR) return;

  const spreadR = fdEntry.markets?.["MATCH_HANDICAP_(2-WAY)"]?.runners || [];
  const totalR =
    fdEntry.markets?.["TOTAL_POINTS_(OVER/UNDER)"]?.runners ||
    fdEntry.markets?.OVER_UNDER_25_GOALS?.runners ||
    [];

  const homeMl = parseAmericanSafe(homeR?.american);
  const drawMl = parseAmericanSafe(drawR?.american);
  const awayMl = parseAmericanSafe(awayR?.american);

  let dv = null;
  let incompleteThreeWay = false;
  if (drawMl != null && homeMl != null && awayMl != null) {
    dv = devigThreeWay(homeMl, drawMl, awayMl);
  } else if (ev.domain === "soccer") {
    incompleteThreeWay = homeMl != null && awayMl != null;
    dv = null;
  } else {
    dv = devig(homeMl, awayMl);
  }

  // CRITICAL: Bind spread runners strictly by canonical outcome.name (NEVER positional r.side === "HOME"/"AWAY"),
  // preventing favorite/underdog inversions on neutral-site events where FanDuel swaps home/away vs ESPN.
  const spreadPair = bindTwoWayOutcomes(spreadR, ev.home.name, ev.away.name, r => r.name);
  const homeSpreadR = spreadPair?.home || null;
  const awaySpreadR = spreadPair?.away || null;
  const rawHomeSpread = parseLineNum(homeSpreadR?.handicap);
  const rawAwaySpread = parseLineNum(awaySpreadR?.handicap);
  const fdSignCheck = checkSpreadMoneylineSignSanityWorker({
    homeMl,
    awayMl,
    homeSpread: rawHomeSpread,
    awaySpread: rawAwaySpread,
    homeTeam: ev.home.name,
    awayTeam: ev.away.name,
  });

  const overR = totalR.find(r => (r.name || "").toLowerCase().startsWith("o") || (r.side || "").toLowerCase() === "over") || null;
  const underR = totalR.find(r => (r.name || "").toLowerCase().startsWith("u") || (r.side || "").toLowerCase() === "under") || null;

  // CATALOG_V1 §1 — keep the quote already on the event so a second book survives the
  // overwrite (invariant N1). ESPN sometimes syndicates FanDuel's own line, and two
  // copies of one book are not divergence, so a same-book prior is discarded.
  const prev = ev.odds;
  const sameBook = String(prev?.provider || "").toLowerCase().includes("fanduel");
  const keep = prev?.implied && !sameBook ? prev : prev?.prior && !String(prev.prior.provider || "").toLowerCase().includes("fanduel") ? prev.prior : null;
  const prior = keep
    ? {
        provider: keep.provider,
        homeMl: keep.homeMl,
        drawMl: keep.drawMl ?? null,
        awayMl: keep.awayMl,
        implied: keep.implied,
      }
    : null;

  ev.odds = {
    provider: "FanDuel",
    url: fdEntry.url,
    homeMl,
    drawMl,
    awayMl,
    implied: dv
      ? {
          home: dv.home,
          ...(dv.draw != null ? { draw: dv.draw } : {}),
          away: dv.away,
          vig: dv.vig,
          method: dv.method,
        }
      : null,
    incompleteThreeWay,
    spread: fdSignCheck.ok ? rawHomeSpread : null,
    spreadHomePrice: fdSignCheck.ok ? parseAmericanSafe(homeSpreadR?.american) : null,
    spreadAwayPrice: fdSignCheck.ok ? parseAmericanSafe(awaySpreadR?.american) : null,
    signMismatch: fdSignCheck.ok ? null : fdSignCheck.reason,
    total: overR?.handicap ?? underR?.handicap ?? null,
    overPrice: parseAmericanSafe(overR?.american),
    underPrice: parseAmericanSafe(underR?.american),
    homeFav: (homeMl ?? 0) < (awayMl ?? 0),
    source: "fanduel",
    prior,
  };
  ev.upstream.market = "fanduel";
  ev.sources.push({ name: "FanDuel", url: fdEntry.url, type: "market" });
}

// CATALOG_V1 §3,§7 — props are captured from the same FanDuel entry the odds layer
// already resolved. invariant N4: the settlement layer is named up front
// (espn:boxscore) and every row stays `pending` until P3 grades it.
function applyFdProps(ev, fdEntry) {
  const propMarkets = fdEntry?.props;
  if (!propMarkets || !Object.keys(propMarkets).length) return null;
  const bundle = ev.props || {
    book: "fanduel",
    capturedAt: new Date().toISOString(),
    settlement: { state: "pending", authority: "espn:boxscore", gradedAt: null },
    ...Object.fromEntries(PROP_BUCKETS.map(b => [b, []])),
  };

  let added = 0;
  for (const [marketType, market] of Object.entries(propMarkets)) {
    const key = propBucket(marketType);
    if (!key) continue;
    const threshold = propThreshold(marketType);
    const sgmEligible = market.sgm === true;
    for (const r of market.runners || []) {
      const implied = americanToProb(r.american);
      if (implied == null || !r.name) continue;
      // A market can republish a runner across pages; keep the first quote.
      if (bundle[key].some(x => x.player === r.name && x.marketType === marketType)) continue;
      // One-sided markets (ATTD) cannot be de-vigged, so `twoSided` gates any
      // downstream use of `implied` as a fair price.
      bundle[key].push({
        player: r.name,
        american: r.american ?? null,
        implied,
        twoSided: false,
        line: threshold ?? (r.handicap || null), // FanDuel sends 0 for one-sided markets (ATTD)
        book: "fanduel",
        marketType,
        sgm: sgmEligible,
        team: r.team || null,
        fair: r.fair ?? null,
        settlement: "pending",
      });
      added += 1;
    }
  }
  if (!added) return null;
  bundle.updated = new Date().toISOString();
  if (!ev.context.disputes) ev.context.disputes = [];
  ev.props = bundle;
  if (!ev.sources.some(s => s.name === "FanDuel" && s.type === "prop")) {
    ev.sources.push({ name: "FanDuel props", url: fdEntry.url, type: "prop" });
  }
  return bundle;
}

// CATALOG_V1 §1,§9 — invariant N3. Every paid or rate-limited source must register
// here and call checkBudget() before its first safeFetch. Free sources still register
// so /api/status enumerates the full spend surface.
const COST = {
  fanduel: { credits: 0, limit: "none", note: "public unauthenticated board; props ride the same request" },
  espn: { credits: 0, limit: "none", note: "public site API; settlement summary rides the fixture host" },
  sleeper: { credits: 0, limit: "none", note: "public board per CATALOG_V1 §3; endpoint unresolved [unverified]" },
  googleNews: { credits: 0, limit: "none", note: "public RSS per CATALOG_V1 §5; unofficial, no key" },
  skyNews: { credits: 0, limit: "none", note: "public RSS per CATALOG_V1 §5; unofficial, no key" },
  kalshi: { credits: 0, limit: "none", note: "public read-only trade API per CATALOG_V1 §6; no key, no order entry" },
  oddsApi: { credits: 1, limit: "500/month [unverified]", note: "CATALOG_V1 §1 second sportsbook; one request prices a whole league" },
};

// BINDINGS — secret names only; values are never logged or serialised. `ENV` is set once
// per invocation from the platform binding object and falls back to process.env so the
// replay harness and the record script can run outside workerd (invariant N9).
const KEYS = {
  oddsApi: { env: "ODDS_API_KEY", source: "oddsApi", note: "CATALOG_V1 §1 second book" },
  getOdds: { env: "GETODDS_API_KEY", source: "getodds", note: "CATALOG_V1 §4 SGP pricing" },
  propline: { env: "PROPLINE_KEY", source: "propline", note: "CATALOG_V1 §3 props" },
  realtime: { env: "REALTIME_SPORTS_KEY", source: "realtime", note: "CATALOG_V1 §2 live state" },
  sgo: { env: "SPORTSGAMEODDS_KEY", source: "sportsgameodds", note: "CATALOG_V1 §1 live odds" },
  gemini: { env: "GEMINI_API_KEY", source: "gemini", note: "CATALOG_V1 §8 explain" },
  deepseek: { env: "DEEPSEEK_API_KEY", source: "deepseek", note: "CATALOG_V1 §8 explain" },
};
let ENV = {};
const keyFor = id => {
  const name = KEYS[id]?.env;
  if (!name) return null;
  const v = ENV?.[name] || (typeof process !== "undefined" ? process.env?.[name] : null);
  return v ? String(v) : null;
};
const keyed = id => Boolean(keyFor(id));

function checkBudget(source, units = 1) {
  const c = COST[source];
  if (!c) return true; // unregistered sources are never silently blocked
  if (c.credits === 0) return true;
  return budgetLeft() >= units;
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
// Strict entity tokens so generic college/pro mascots ("Raiders", "Cardinals", "Tech", "State",
// "Texas", "Wildcats", "Tigers", "Eagles") NEVER cross-match unrelated games (e.g. Wright State Raiders
// attaching to Texas Tech Red Raiders).
const TEAM_STOPWORDS = new Set([
  "city", "club", "the", "team", "state", "tech", "college", "university", "united", "athletic",
  "north", "south", "east", "west", "central", "northern", "southern", "eastern", "western",
  "blue", "red", "gold", "golden", "black", "white", "green", "orange", "purple", "crimson", "scarlet",
  "raiders", "cardinals", "tigers", "wildcats", "eagles", "bulldogs", "bears", "lions", "hawks",
  "knights", "warriors", "aggies", "cougars", "panthers", "wolves", "huskies", "rebels", "braves",
  "mustangs", "pirates", "rams", "spartans", "trojans", "vikings", "falcons", "wolves", "owls",
  "bruins", "gators", "horns", "devils", "saints", "giants", "kings", "jets", "sharks", "stars",
  "texas", "florida", "california", "georgia", "virginia", "carolina", "michigan", "ohio",
  "indiana", "illinois", "kansas", "missouri", "oklahoma", "oregon", "washington", "arizona",
  "colorado", "utah", "nevada", "iowa", "minnesota", "wisconsin", "alabama", "tennessee",
  "kentucky", "arkansas", "mississippi", "louisiana", "maryland", "pennsylvania", "new", "york",
]);
const teamName = t => (typeof t === "string" ? t : t?.name || t?.short || t?.displayName || "");
const teamTokens = name => {
  const words = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const out = new Set();
  if (!words.length) return [];
  // Always include the full normalized team name phrase
  out.add(words.join(" "));
  // Include 2-word prefixes (e.g. "texas tech", "wright state", "north carolina", "st bonaventure")
  if (words.length >= 2) {
    out.add(`${words[0]} ${words[1]}`);
  }
  // Include 3-word prefix if present (e.g. "texas tech red")
  if (words.length >= 3) {
    out.add(`${words[0]} ${words[1]} ${words[2]}`);
  }
  // Only allow a single word if it is distinctive (>= 5 chars, not a generic state/mascot/direction word)
  for (const w of words) {
    if (w.length >= 5 && !TEAM_STOPWORDS.has(w)) {
      out.add(w);
    }
  }
  return [...out];
};
function matchesEventTeam(text, ...names) {
  const padded = ` ${String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  if (padded.trim().length === 0) return false;
  return names.some(name => {
    const resolved = teamName(name);
    if (!resolved) return false;
    return teamTokens(resolved).some(tok => tok && padded.includes(` ${tok} `));
  });
}

const CATALYST_RECENCY_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const SEASON_ENDING_ROSTER_RX =
  /\b(season[\s-]?ending|out for (the )?(rest of (the )?)?season|miss(es|ing)? (the )?(rest of (the )?)?season|torn acl|torn achilles|redshirt(ing|ed)? for (the )?season|ruled out for (the )?season)\b/i;

function isSeasonEndingRosterUpdateWorker(item) {
  if (!item) return false;
  if (item.seasonEnding === true || item.season_ending === true) return true;
  if (Array.isArray(item.tags) && item.tags.some(t => /season[\s_-]?ending/i.test(String(t)))) return true;
  const text = `${item.headline || item.title || ""} ${item.description || item.summary || ""}`;
  return SEASON_ENDING_ROSTER_RX.test(text);
}

function parseNewsPublishedTsWorker(item) {
  const raw = item?.publishedAt ?? item?.published ?? item?.pub ?? null;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const ts = Date.parse(raw);
    if (Number.isFinite(ts) && ts > 0) return ts;
  }
  return null;
}

function filterEventNewsWorker(newsList, ev, nowMs = Date.now(), maxAgeDays = 14) {
  if (!Array.isArray(newsList) || !newsList.length || !ev) return [];
  const refTs = Number.isFinite(ev.startTs) && ev.startTs > 0 ? ev.startTs : nowMs;
  const ttlMs = maxAgeDays * 24 * 60 * 60 * 1000;
  const homeId = ev.home?.id ? String(ev.home.id) : null;
  const awayId = ev.away?.id ? String(ev.away.id) : null;

  return newsList.filter((item) => {
    if (!item) return false;
    const text = `${item.headline || item.title || ""} ${item.description || item.summary || ""}`.trim();
    if (!text) return false;

    // 1) Strict recency TTL (14 days prior to event start, unless explicitly season-ending roster update)
    const seasonEnding = isSeasonEndingRosterUpdateWorker(item);
    const pubTs = parseNewsPublishedTsWorker(item);
    if (!seasonEnding && pubTs != null && refTs - pubTs > ttlMs) {
      return false;
    }

    // 2) Strict entity matching against exact participating team IDs or canonical team names
    const itemTeamIds = Array.isArray(item.teamIds)
      ? item.teamIds.map(String)
      : item.teamId
        ? [String(item.teamId)]
        : [];
    const matchedById =
      itemTeamIds.length > 0 &&
      ((homeId && itemTeamIds.includes(homeId)) || (awayId && itemTeamIds.includes(awayId)));
    const matchedByName = matchesEventTeam(text, ev.home, ev.away);
    if (itemTeamIds.length > 0 && !matchedById) return false;
    return matchedById || matchedByName;
  });
}

// Structured team-id comparison for injury rows, where both sides are full names and
// same-city clubs ("New York Mets" / "New York Yankees") share every prose token.
const sameTeam = (candidate, name) => {
  const c = teamKey(candidate);
  const n = teamKey(name);
  if (!c || !n) return false;
  return c === n || c.endsWith(n) || n.endsWith(c);
};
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
  let delta = 0;
  const samples = [];
  const POS = /(return|returns|back|cleared|available|sign|extends|streak|surge|win|wins|boost|record)/i;
  const NEG = /(out|ruled out|injur|doubt|suspend|surgery|ill|strain|fracture|slump|loss|blowout|sack|fire|fired)/i;
  for (const n of news) {
    const text = `${n.headline || ""} ${n.description || ""}`;
    const h = matchesEventTeam(text, teamName(ev.home));
    const a = matchesEventTeam(text, teamName(ev.away));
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
  if (!inj.length) return { delta: 0, known: 0, home: [], away: [], totalLoad: 0, totalAdj: 0 };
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
  const homeInj = inj.filter(i => sameTeam(i.team, teamName(ev.home)));
  const awayInj = inj.filter(i => sameTeam(i.team, teamName(ev.away)));
  const homeScore = score(homeInj);
  const awayScore = score(awayInj);
  const d = awayScore - homeScore; // positive favours home
  const totalLoad = homeScore + awayScore;
  // Combined availability loss also trims scoring, bounded at 4%: two depleted rosters
  // push the total down even when the two side deltas cancel exactly.
  const totalAdj = -clamp(totalLoad * 0.005, 0, 0.04);
  return { delta: clamp(d * 0.018, -0.09, 0.09), known: 0.8, home: homeInj.slice(0, 3), away: awayInj.slice(0, 3), totalLoad, totalAdj };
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
  const isNeutral = Boolean(ev.neutralSite);
  const ha = isNeutral ? 0 : (priors.ha || 50);

  const eloP = 1 / (1 + 10 ** (-(homeStrength.rating + ha - awayStrength.rating) / 400));
  signals.push({
    key: "rating",
    label: "Season strength (Elo-class)",
    prob: eloP,
    weight: SIGNAL_BASE_WEIGHT.rating,
    quality: (homeStrength.known + awayStrength.known) / 2,
    agree: eloP >= 0.5 ? "home" : "away",
    detail: isNeutral
      ? `Neutral site ${Math.round(homeStrength.rating)} vs ${Math.round(awayStrength.rating)} (0 home adj). Records ${
          ev.home.record || "n/a"
        } / ${ev.away.record || "n/a"}.`
      : `Home ${Math.round(homeStrength.rating)} vs ${Math.round(awayStrength.rating)} (+${ha} home adj). Records ${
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
  const isThreeWaySoccer = ev.domain === "soccer" || ev.odds?.drawMl != null;
  if (market) {
    const is3w = market.draw != null;
    const marketAgree = is3w
      ? (market.home >= market.away && market.home >= market.draw ? "home" : market.away >= market.draw ? "away" : "draw")
      : (market.home >= 0.5 ? "home" : "away");
    signals.push({
      key: "market",
      label: `Market consensus (${ev.odds.provider}${is3w ? ", Shin 3-way" : ""})`,
      prob: is3w ? clamp(market.home / Math.max(0.05, market.home + market.away), 0.04, 0.96) : market.home,
      weight: SIGNAL_BASE_WEIGHT.market,
      quality: clamp(1 - (market.vig || 0) * 5, 0.35, 1),
      agree: marketAgree,
      detail: is3w
        ? `Shin 3-way de-vig ${pct(market.home)} / ${pct(market.draw)} / ${pct(market.away)} (vig ${round((market.vig || 0) * 100, 1)}%) · 1X2 ${fmtOdds(ev.odds.homeMl)} / ${fmtOdds(ev.odds.drawMl)} / ${fmtOdds(ev.odds.awayMl)}.`
        : `De-vigged ${pct(market.home)} / ${pct(market.away)} (vig ${round((market.vig || 0) * 100, 1)}%) · ML ${fmtOdds(ev.odds.homeMl)} / ${fmtOdds(ev.odds.awayMl)}.`,
    });
    dataPoints++;
  }

  // CATALOG_V1 §1 — cross-venue divergence. The prior quote is a *different* book on
  // the same event; where both de-vig to a side, disagreement is a second, independent
  // market read. Quality decays with the gap and the signal is dropped past the floor,
  // at which point the raw market signal stands alone (invariant N1).
  const prior = ev.odds?.prior?.implied || null;
  let divergenceGap = null;
  if (market && prior && Number.isFinite(prior.home)) {
    divergenceGap = Math.abs(prior.home - market.home);
    if (divergenceGap <= 0.12) {
      signals.push({
        key: "divergence",
        label: `Second book (${ev.odds.prior.provider})`,
        prob: prior.draw != null ? clamp(prior.home / Math.max(0.05, prior.home + prior.away), 0.04, 0.96) : clamp(prior.home, 0.04, 0.96),
        weight: SIGNAL_BASE_WEIGHT.divergence,
        quality: clamp(1 - divergenceGap * 5, 0.2, 1),
        agree: prior.home >= prior.away ? "home" : "away",
        detail: `${ev.odds.prior.provider} de-vig ${pct(prior.home)}${prior.draw != null ? ` / ${pct(prior.draw)} / ${pct(prior.away)}` : ""} vs ${ev.odds.provider} ${pct(market.home)} (gap ${round(
          divergenceGap * 100,
          1
        )} pts) · ${fmtOdds(ev.odds.prior.homeMl)}${ev.odds.prior.drawMl != null ? ` / ${fmtOdds(ev.odds.prior.drawMl)}` : ""} / ${fmtOdds(ev.odds.prior.awayMl)}.`,
        samples: [],
      });
      dataPoints++;
    }
  }

  // CATALOG_V1 §6 — a prediction venue is a different *instrument*, not another book:
  // no vig, capped liquidity. It is weighted below any sportsbook and dropped past a
  // wide gate, because a stale series can price a different matchup entirely (N1).
  const venue = ev.context?.venue || null;
  let crossGap = null;
  if (market && venue && Number.isFinite(venue.home) && Number.isFinite(venue.away)) {
    crossGap = Math.abs(venue.home - market.home);
    if (crossGap <= 0.2 && (venue.spread || 0) <= 0.35) {
      signals.push({
        key: "crossVenue",
        label: `Prediction venue (${venue.venue})`,
        prob: clamp(venue.home, 0.03, 0.97),
        weight: SIGNAL_BASE_WEIGHT.crossVenue,
        quality: clamp(1 - crossGap * 3 - (venue.spread || 0) * 4, 0.15, 1),
        agree: venue.home >= 0.5 ? "home" : "away",
        detail: `${venue.venue} ${pct(venue.home)} vs book ${pct(market.home)} (gap ${round(crossGap * 100, 1)} pts, book spread ${round(
          (venue.spread || 0) * 100,
          1
        )} pts) · ${venue.ticker}.`,
        samples: [],
      });
      dataPoints++;
      // invariant N7 — a wide venue/book split is recorded, never silently averaged away
      if (crossGap > 0.12 && ev.context && !(ev.context.disputes || []).some(d => d.source_b === venue.venue)) {
        ev.context.disputes = ev.context.disputes || [];
        ev.context.disputes.push({
          source_a: ev.odds?.provider || "book",
          source_b: venue.venue,
          rule_applied: "cross-venue-price-gap>12pts",
          resolved: false,
        });
      }
    }
  }

  // ---- ensemble (calibrated log-odds pooling) ----
  // Pool signals in log-odds space rather than linear probability space so heavy favorites
  // are not systematically compressed toward 0.50 (which previously created 10-25pp phantom edges
  // on heavy underdogs). When dataQuality < 1 and a market prior exists, shrink toward the
  // de-vigged market prior instead of shrinking toward 0.50.
  const usable = signals.filter(s => s.prob != null && s.weight > 0);
  const wsum = sum(usable.map(s => s.weight * (0.35 + 0.65 * (s.quality ?? 0.5))));
  let model = market ? clamp(market.home, 0.04, 0.96) : 0.5;
  if (wsum > 0) {
    const weightedLogOdds =
      sum(usable.map(s => logitWorker(clamp(s.prob, 0.03, 0.97)) * s.weight * (0.35 + 0.65 * (s.quality ?? 0.5)))) / wsum;
    model = clamp(sigmoidWorker(weightedLogOdds), 0.03, 0.97);
  }

  // Honest signal-completeness Data Quality score:
  // Complete primary odds (+0.30) + totals/spread anchor (+0.18) + season strength (+0.18)
  // + recent form/profile (+0.14) + sharp 2nd book / venue (+0.12) + lineup/injury/news/wx (+0.08)
  const hasCompletePrimaryOdds = Boolean(market && (!isThreeWaySoccer || market.draw != null));
  const hasTotalsOrSpreadAnchor = Boolean(ev.odds?.total != null || ev.odds?.spread != null);
  const hasStrengthRecords = homeStrength.known + awayStrength.known > 0.2;
  const hasFormData = homeForm != null && awayForm != null;
  const hasSecondBookOrVenue = Boolean(prior || venue);
  const hasContextFeed = Boolean(tone.samples.length || inj.delta || wx.note);
  const dqScore =
    (hasCompletePrimaryOdds ? 0.30 : 0) +
    (hasTotalsOrSpreadAnchor ? 0.18 : 0) +
    (hasStrengthRecords ? 0.18 : 0) +
    (hasFormData ? 0.14 : 0) +
    (hasSecondBookOrVenue ? 0.12 : 0) +
    (hasContextFeed ? 0.08 : 0);
  const coverage = clamp(dataPoints / 5, 0, 1);
  const dataQuality = clamp(round(dqScore, 2), 0.05, 1);
  const shrink = 1 - (1 - dataQuality) * 0.42;
  if (market && Number.isFinite(market.home)) {
    const marketAnchor = market.draw != null
      ? clamp(market.home / Math.max(0.05, market.home + market.away), 0.04, 0.96)
      : clamp(market.home, 0.04, 0.96);
    model = blendLogOddsWorker(model, marketAnchor, shrink);
  } else {
    model = clamp(0.5 + (model - 0.5) * shrink, 0.04, 0.96);
  }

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
  // CATALOG_V1 §5 — aggregate items must not pay the same flat bonus as an authority
  // item, or every enriched fixture gains identically and the signal stops ranking.
  if (tone.samples.length) {
    if (ev.context.news.some(n => n.tier !== "aggregate")) confidence += 4;
    else confidence += 1;
  }
  if (dissent) confidence -= dissent * 5.5;
  if (marketAgrees === false) confidence -= 3;
  if (divergenceGap != null && divergenceGap > 0.06) confidence -= 4; // books disagree
  if (crossGap != null && crossGap > 0.12) confidence -= 2; // instrument models split
  if (!ev.status || ev.status.state !== "pre") confidence -= 6;
  if (ev.upstream?.market === "fanduel") confidence += 4;
  confidence = clamp(confidence, 6, 96);
  if (agree < 2) confidence = Math.min(confidence, 58);

  // Every market builds its own self-contained metrics, de-vigged implied probability,
  // scoped signals, and rationale — never sharing or overwriting fields across markets.
  const normalizeSig = (s, marketType) => ({
    key: s.key,
    label: s.label,
    weight: round(s.weight, 2),
    quality: round(s.quality ?? 0.5, 2),
    prob: s.prob != null ? round(s.prob, 3) : null,
    agree: s.agree,
    scope: marketType,
    market_type: marketType,
    detail: s.detail,
    samples: s.samples || [],
  });

  const scoringUnitForDomain = (domainKey) => {
    const d = String(domainKey || "").toLowerCase();
    if (d === "nhl" || d === "soccer" || d === "football") return "goals";
    if (d === "mlb" || d === "baseball") return "runs";
    if (d === "tennis") return "games";
    if (d === "mma" || d === "ufc" || d === "boxing") return "rounds";
    return "pts";
  };
  const sportUnit = scoringUnitForDomain(ev.domain || ev.sport);

  const isHalfPointLineWorker = (lineVal) => {
    if (lineVal == null || !Number.isFinite(Number(lineVal))) return false;
    const frac = Math.abs(Math.abs(Number(lineVal)) % 1);
    return Math.abs(frac - 0.5) < 1e-6;
  };

  const validateMarketEntry = (entry) => {
    const reasons = [];
    const lineVal = entry.posted_line != null ? Number(entry.posted_line) : null;
    const isHalfPoint = lineVal != null && isHalfPointLineWorker(lineVal);
    // Deterministic half-point (.5) hook rule: push is mathematically impossible.
    // Hardcode can_push = false, push_prob = 0, and exact break-even = 1 / decimalOdds.
    if (isHalfPoint) {
      entry.can_push = false;
      entry.push_prob = 0;
    } else if (entry.market_type === "moneyline" || entry.market_type === "1x2") {
      entry.can_push = false;
      entry.push_prob = 0;
    } else if (lineVal != null && Math.abs(lineVal - Math.round(lineVal)) < 1e-6) {
      entry.can_push = true;
    }
    const pushProb =
      isHalfPoint
        ? 0
        : entry.push_prob != null && Number.isFinite(entry.push_prob) && entry.push_prob > 0
          ? Math.min(0.45, entry.push_prob)
          : 0;
    const dec = americanToDec(entry.odds);
    const breakEven = dec != null && dec > 1 ? (isHalfPoint ? 1 / dec : (1 - pushProb) / dec) : null;
    if (
      pushProb === 0 &&
      breakEven != null &&
      entry.market_devigged_prob != null &&
      entry.market_devigged_prob >= breakEven - 1e-6
    ) {
      reasons.push(
        `De-vig invariant violation: devig_prob (${(entry.market_devigged_prob * 100).toFixed(2)}%) >= break-even (${(breakEven * 100).toFixed(2)}%) — market feed rejected.`
      );
    }
    if (breakEven != null && entry.ev_pct != null) {
      if (entry.ev_pct > 0 && entry.model_prob <= breakEven + 1e-6) {
        reasons.push(
          `EV sign conflict: +${entry.ev_pct.toFixed(1)}% EV requires model probability > ${(breakEven * 100).toFixed(2)}% break-even at ${entry.american || entry.odds}, got ${(entry.model_prob * 100).toFixed(2)}%.`
        );
      } else if (entry.ev_pct < -0.05 && entry.model_prob > breakEven + 0.001) {
        reasons.push(
          `EV sign conflict: ${entry.ev_pct.toFixed(1)}% EV contradicts model probability ${(entry.model_prob * 100).toFixed(2)}% > ${(breakEven * 100).toFixed(2)}% break-even.`
        );
      }
    }
    if ((ev.status?.state === "in" || ev.status?.state === "post") && (entry.stake_units || 0) > 0) {
      reasons.push(`Pre-game Kelly stake halted because event state is ${String(ev.status.state).toUpperCase()}.`);
    }
    const passed = reasons.length === 0;
    const validation = {
      passed,
      flagged_for_review: !passed,
      block_strong_conviction: !passed,
      card_market_type: entry.market_type,
      bar_market_type: entry.market_type,
      rationale_market_type: entry.market_type,
      can_push: Boolean(entry.can_push),
      push_prob: pushProb,
      break_even_prob: breakEven != null ? round(breakEven, 4) : null,
      reasons,
    };
    if (!passed) {
      entry.band = entry.band === "strong" || entry.band === "high" ? "review" : entry.band;
      entry.verdict = "pass";
      entry.stake_units = 0;
    }
    entry.validation = validation;
    return entry;
  };

  // Sport-specific integer push probability & key-number mass helper
  const estimateIntegerPushProb = (domainKey, lineVal, meanVal, sigmaVal, kind) => {
    if (lineVal == null || Math.abs(lineVal - Math.round(lineVal)) > 1e-6) return 0;
    const d = String(domainKey || "").toLowerCase();
    const z = (lineVal - meanVal) / Math.max(0.5, sigmaVal);
    const baseDensity = (1 / Math.sqrt(2 * Math.PI)) * Math.exp(-0.5 * z * z) / Math.max(0.5, sigmaVal);
    if (d === "nfl" || d === "ncaaf") {
      const absL = Math.abs(Math.round(lineVal));
      if (kind === "spread") {
        const boost = absL === 3 ? 2.35 : absL === 7 ? 1.85 : absL === 6 ? 1.2 : absL === 10 ? 1.4 : absL === 14 ? 1.3 : 1.0;
        return clamp(baseDensity * boost, 0.015, 0.17);
      }
      const totBoost = [37, 41, 44, 47, 51].includes(absL) ? 1.45 : 1.0;
      return clamp(baseDensity * totBoost, 0.01, 0.08);
    }
    if (d === "nhl" || d === "soccer" || d === "mlb") {
      return clamp(baseDensity * 1.15, 0.02, 0.24);
    }
    return clamp(baseDensity, 0.005, 0.06);
  };

  // ---- market-scoped quotes & self-contained market dictionary ----
  const quotes = [];
  const markets = {};
  let soccerDc = null;

  if (isThreeWaySoccer) {
    // 1) Soccer 3-way 1x2 market via Dixon-Coles Bivariate Poisson (rho = -0.11).
    // Strictly outputs Win / Draw / Loss summing to 1.0000 and evaluates against 3-way Shin de-vig.
    const totalAnchor = ev.odds?.total != null && ev.odds.total > 0.5 && ev.odds.total < 7.5 ? ev.odds.total : (priors.total || 2.7);
    const muTotal = clamp(totalAnchor * (1 + (wx.totalAdj || 0) + (inj.totalAdj || 0)), 1.4, 5.2);
    // Calibrated expected goal share mapping conditional strength onto Poisson goal intensities
    const homeGoalShare = clamp(0.5 + (model - 0.5) * 0.68, 0.22, 0.78);
    const lambdaHome = muTotal * homeGoalShare;
    const lambdaAway = muTotal * (1 - homeGoalShare);
    const dc = dixonColesSoccerGrid(lambdaHome, lambdaAway, -0.11, 10);
    soccerDc = { ...dc, lambdaHome, lambdaAway, muTotal };
    const p3 = {
      home: round(dc.home, 4),
      draw: round(dc.draw, 4),
      away: round(Math.max(0.0001, 1 - round(dc.home, 4) - round(dc.draw, 4)), 4),
    };

    const hasComplete3w = Boolean(
      ev.odds?.homeMl != null &&
      ev.odds?.drawMl != null &&
      ev.odds?.awayMl != null &&
      market &&
      market.draw != null
    );

    const sides3w = [
      {
        side: "home",
        selection: ev.home.name,
        prob: p3.home,
        price: ev.odds?.homeMl ?? null,
        implied: hasComplete3w ? market.home : null,
      },
      {
        side: "draw",
        selection: "Draw (90m)",
        prob: p3.draw,
        price: ev.odds?.drawMl ?? null,
        implied: hasComplete3w ? market.draw : null,
      },
      {
        side: "away",
        selection: ev.away.name,
        prob: p3.away,
        price: ev.odds?.awayMl ?? null,
        implied: hasComplete3w ? market.away : null,
      },
    ].map(s => {
      const evVal = hasComplete3w && s.price != null ? expectedValue(s.prob, s.price, 0) : null;
      const edgeVal = s.implied != null ? s.prob - s.implied : null;
      return { ...s, ev: evVal, edge: edgeVal };
    });

    // Pick highest EV outcome when complete 3-way odds exist, otherwise highest probability outcome
    const best3w = hasComplete3w
      ? [...sides3w].sort((a, b) => (b.ev ?? -99) - (a.ev ?? -99))[0]
      : [...sides3w].sort((a, b) => b.prob - a.prob)[0];

    const mlBaseSignals = signals
      .filter(s => s.key !== "weather")
      .map(s => normalizeSig(s, "1x2"));
    const c1x2 = round(confidence);
    const is1x2PregameActive = !isExpiredForPregameWorker(ev);
    let verdict1x2 = "pass";
    if (is1x2PregameActive && hasComplete3w && best3w.ev != null && best3w.ev > 0.02 && dataQuality >= 0.80 && c1x2 >= CFG.MIN_CONFIDENCE) {
      verdict1x2 = "bet";
    } else if (is1x2PregameActive && hasComplete3w && best3w.ev != null && best3w.ev > -0.01) {
      verdict1x2 = "lean";
    }
    const band1x2 = bandFor(c1x2);
    const stake1x2 =
      is1x2PregameActive && hasComplete3w && best3w.price != null && verdict1x2 === "bet"
        ? stakeUnits(best3w.prob, best3w.price, c1x2, 0)
        : 0;

    const rationale1x2 = [
      `Dixon-Coles 90m 3-way model (λH=${round(muTotal * homeGoalShare, 2)}, λA=${round(muTotal * (1 - homeGoalShare), 2)} goals): Home ${pct(p3.home)} · Draw ${pct(p3.draw)} · Away ${pct(p3.away)}.`,
    ];
    if (hasComplete3w && best3w.implied != null) {
      rationale1x2.push(
        `Shin 3-way de-vig implies ${pct(best3w.implied)} for ${best3w.selection} at ${fmtOdds(best3w.price)} — edge ${best3w.edge >= 0 ? "+" : ""}${round(best3w.edge * 100, 1)}%` +
          (best3w.ev != null ? ` (EV ${best3w.ev > 0 ? "+" : ""}${round(best3w.ev * 100, 1)}%).` : ".")
      );
    } else if (ev.odds?.incompleteThreeWay) {
      rationale1x2.push("3-way market feed missing Draw price: 2-way normalization refused to prevent devig_prob >= break-even distortion.");
    } else {
      rationale1x2.push("No complete 3-way 1x2 sportsbook odds reachable: model-only projection.");
    }
    rationale1x2.push(`Rest profile: ${restText}. Lineup uncertainty ${inj.home.length || inj.away.length ? "monitored" : "not published"}.`);

    markets["1x2"] = validateMarketEntry({
      market_type: "1x2",
      sport_key: ev.domain || ev.sport || "soccer",
      period: "regulation_90m",
      scoring_unit: sportUnit,
      selection: best3w.selection,
      selection_side: best3w.side,
      pick: best3w.side,
      odds: hasComplete3w ? best3w.price : null,
      american: hasComplete3w && best3w.price != null ? fmtOdds(best3w.price) : null,
      model_prob: round(best3w.prob, 4),
      three_way_probs: p3,
      push_prob: 0,
      market_devigged_prob: best3w.implied != null ? round(best3w.implied, 4) : null,
      edge_pct: best3w.edge != null ? round(best3w.edge * 100, 1) : null,
      ev_pct: best3w.ev != null ? round(best3w.ev * 100, 1) : null,
      stake_units: stake1x2,
      confidence: c1x2,
      band: band1x2.label,
      band_note: band1x2.note,
      verdict: verdict1x2,
      conflicts: dissent,
      data_quality: round(dataQuality, 2),
      signals: mlBaseSignals,
      rationale: rationale1x2,
    });

    if (hasComplete3w && best3w.price != null && best3w.ev != null) {
      quotes.push({
        market: "1x2",
        pick: best3w.side,
        line: null,
        price: best3w.price,
        prob: best3w.prob,
        pushProb: 0,
        implied: best3w.implied,
        ev: best3w.ev,
      });
    }
  } else {
    // 1) 2-way Moneyline market (strictly Elo, win rates/form, de-vigged ML odds, cross-book/venue ML)
    const mlBaseSignals = signals
      .filter(s => s.key !== "weather")
      .map(s => normalizeSig(s, "moneyline"));
    const mlProb = pickSide === "home" ? model : 1 - model;
    const mlPrice = ev.odds?.homeMl && ev.odds?.awayMl ? (pickSide === "home" ? ev.odds.homeMl : ev.odds.awayMl) : null;
    const mlImplied = market ? (pickSide === "home" ? market.home : market.away) : null;
    const mlEdge = mlImplied != null ? mlProb - mlImplied : null;
    const mlEv = mlPrice != null ? expectedValue(mlProb, mlPrice, 0) : null;
    const mlConfidence = round(confidence);
    const isMlPregameActive = !isExpiredForPregameWorker(ev);
    let mlVerdict = "pass";
    if (isMlPregameActive && mlEv != null && mlEv > 0.02 && dataQuality >= 0.80 && mlConfidence >= CFG.MIN_CONFIDENCE) mlVerdict = "bet";
    else if (isMlPregameActive && mlEv != null && mlEv > -0.01) mlVerdict = "lean";
    const mlBand = bandFor(mlConfidence);
    const mlStake = isMlPregameActive && mlPrice != null && mlVerdict === "bet" ? stakeUnits(mlProb, mlPrice, mlConfidence, 0) : 0;
    const mlSelection = pickSide === "home" ? ev.home.name : ev.away.name;
    const mlRationale = [
      `${mlSelection} rated ${pct(mlProb)} to win by the moneyline ensemble (${agree} independent signal${agree === 1 ? "" : "s"} aligned, ${dissent} dissenting).`,
    ];
    if (mlImplied != null) {
      mlRationale.push(
        `De-vigged moneyline says ${pct(mlImplied)} — model ${mlEdge >= 0 ? "disagrees upward" : "is more cautious"} by ${round(Math.abs(mlEdge) * 100, 1)}%` +
          (mlEv != null ? ` (EV ${mlEv > 0 ? "+" : ""}${round(mlEv * 100, 1)}%).` : ".")
      );
    } else {
      mlRationale.push("No live sportsbook moneyline was reachable: this is a model-only, lower-confidence read.");
    }
    mlRationale.push(`Rest profile: ${restText}. Lineup uncertainty ${inj.home.length || inj.away.length ? "monitored" : "not published"}.`);
    if (dissent) mlRationale.push(`Conflict: ${dissent} moneyline signal(s) point the other way — size down.`);

    markets.moneyline = validateMarketEntry({
      market_type: "moneyline",
      sport_key: ev.domain || ev.sport || "unknown",
      period: "full_game",
      scoring_unit: sportUnit,
      selection: mlSelection,
      selection_side: pickSide,
      pick: pickSide,
      odds: mlPrice,
      american: mlPrice != null ? fmtOdds(mlPrice) : null,
      model_prob: round(mlProb, 4),
      push_prob: 0,
      market_devigged_prob: mlImplied != null ? round(mlImplied, 4) : null,
      edge_pct: mlEdge != null ? round(mlEdge * 100, 1) : null,
      ev_pct: mlEv != null ? round(mlEv * 100, 1) : null,
      stake_units: mlStake,
      confidence: mlConfidence,
      band: mlBand.label,
      band_note: mlBand.note,
      verdict: mlVerdict,
      conflicts: dissent,
      data_quality: round(dataQuality, 2),
      signals: mlBaseSignals,
      rationale: mlRationale,
    });

    if (mlPrice != null) {
      quotes.push({
        market: "moneyline",
        pick: pickSide,
        line: null,
        price: mlPrice,
        prob: mlProb,
        pushProb: 0,
        implied: mlImplied,
        ev: mlEv,
      });
    }
  }

  // 2) Spread market (strictly margin projection, posted spread, spread de-vig, side margin drivers)
  // Base-model calibration fix (Item 5): raw W-L% Elo compresses toward 0 on double-digit
  // blowouts and early-season records (trust = games/15). Only apply the Elo/record residual
  // when both teams have >= 10 games played, tighten slope (0.10 * DQ) and cap (±0.25 * sigma),
  // and further damp inward pull toward zero on blowout spreads (|marketMargin| >= 1.25 * sigma).
  const marginScale = priors.marginScale || 30;
  const spreadSigma = priors.spreadScale || Math.max(2.2, (priors.total || 45) * 0.16);
  const rawStrengthMargin =
    (homeStrength.rating + ha - awayStrength.rating) / marginScale +
    (homeForm != null && awayForm != null ? (homeForm - awayForm) * 0.8 : 0) +
    (inj.delta ? inj.delta * spreadSigma * 1.4 : 0);
  const marketAnchorMargin =
    ev.odds?.spread != null && !ev.odds?.signMismatch
      ? -ev.odds.spread
      : market && Number.isFinite(market.home)
        ? logitWorker(clamp(market.home, 0.04, 0.96)) * spreadSigma * 0.58
        : null;
  const hasReliableRecordSample = homeStrength.games >= 10 && awayStrength.games >= 10;
  const isBlowoutInwardPull =
    marketAnchorMargin != null &&
    Math.abs(marketAnchorMargin) >= 1.25 * spreadSigma &&
    Math.abs(rawStrengthMargin) < Math.abs(marketAnchorMargin);
  const residualSlope = isBlowoutInwardPull ? 0.05 * dataQuality : 0.10 * dataQuality;
  const boundedResidual =
    marketAnchorMargin != null && hasReliableRecordSample
      ? clamp((rawStrengthMargin - marketAnchorMargin) * residualSlope, -0.25 * spreadSigma, 0.25 * spreadSigma)
      : marketAnchorMargin != null && inj.delta
        ? clamp(inj.delta * spreadSigma * 0.65, -0.20 * spreadSigma, 0.20 * spreadSigma)
        : 0;
  const modelMargin = soccerDc
    ? soccerDc.lambdaHome - soccerDc.lambdaAway
    : marketAnchorMargin != null
      ? marketAnchorMargin + boundedResidual
      : rawStrengthMargin;

  const spreadSignCheck = checkSpreadMoneylineSignSanityWorker({
    homeMl: ev.odds?.homeMl,
    awayMl: ev.odds?.awayMl,
    homeSpread: ev.odds?.spread,
    homeTeam: ev.home?.name,
    awayTeam: ev.away?.name,
  });
  if (ev.odds?.spread != null && !ev.odds?.signMismatch && spreadSignCheck.ok) {
    const homeSpread = ev.odds.spread;
    const isSpreadHalfPoint = isHalfPointLineWorker(homeSpread);
    const rawHomeEdgePts = modelMargin + homeSpread; // positive => home covers
    let spreadPushProb = 0;
    let homeWinCover = 0.5;
    let awayWinCover = 0.5;
    if (soccerDc) {
      let hw = 0, aw = 0, pu = 0;
      for (const cell of soccerDc.grid) {
        const diff = cell.h - cell.a + homeSpread;
        if (diff > 1e-9) hw += cell.p;
        else if (diff < -1e-9) aw += cell.p;
        else pu += cell.p;
      }
      homeWinCover = clamp(hw, 0.02, 0.96);
      awayWinCover = clamp(aw, 0.02, 0.96);
      spreadPushProb = isSpreadHalfPoint ? 0 : clamp(pu, 0, 0.35);
    } else {
      const sigma = spreadSigma;
      spreadPushProb = isSpreadHalfPoint
        ? 0
        : estimateIntegerPushProb(ev.domain || ev.sport, -homeSpread, modelMargin, sigma, "spread");
      const rawHomeCover = clamp(logistic(rawHomeEdgePts / sigma), 0.05, 0.95);
      homeWinCover = rawHomeCover * (1 - spreadPushProb);
      awayWinCover = (1 - rawHomeCover) * (1 - spreadPushProb);
    }
    const side = homeWinCover >= awayWinCover ? "home" : "away";
    const price = side === "home" ? ev.odds.spreadHomePrice : ev.odds.spreadAwayPrice;
    const spreadDv = devig(ev.odds.spreadHomePrice, ev.odds.spreadAwayPrice);
    if (price) {
      const p = side === "home" ? homeWinCover : awayWinCover;
      const spreadLine = side === "home" ? homeSpread : -homeSpread;
      // Standardized UI copy convention: projected margin is ALWAYS expressed from the
      // selected team's perspective (-X.X = projected loss by X.X, +X.X = projected win by X.X),
      // guaranteeing selectedProjectedMargin + postedLine === spreadEdgePts for both Home & Away.
      const selectedMargin = round(side === "home" ? modelMargin : -modelMargin, 1);
      const spreadImplied = spreadDv ? (side === "home" ? spreadDv.home : spreadDv.away) : null;
      const spreadEv = expectedValue(p, price, spreadPushProb);
      const spreadEdgePts = round(selectedMargin + spreadLine, 1);
      const spreadEdgePct = spreadImplied != null ? round((p / Math.max(0.01, 1 - spreadPushProb) - spreadImplied) * 100, 1) : null;
      const spreadConfidence = round(confidence);
      const isPregameActive = !isExpiredForPregameWorker(ev);
      let spreadVerdict = "pass";
      if (isPregameActive && spreadEv > 0.02 && spreadConfidence >= CFG.MIN_CONFIDENCE) spreadVerdict = "bet";
      else if (isPregameActive && spreadEv > -0.01) spreadVerdict = "lean";
      const spreadBand = bandFor(spreadConfidence);
      const spreadStake = spreadVerdict === "bet" && isPregameActive ? stakeUnits(p, price, spreadConfidence, spreadPushProb) : 0;
      const spreadTeam = side === "home" ? ev.home.name : ev.away.name;
      const spreadSignedLine = spreadLine > 0 ? `+${spreadLine}` : `${spreadLine}`;
      const spreadSelection = `${spreadTeam} ${spreadSignedLine}`;
      const marginSigned = `${selectedMargin > 0 ? "+" : ""}${selectedMargin}`;
      const marginDesc =
        selectedMargin < 0
          ? `projected loss by ${Math.abs(selectedMargin).toFixed(1)} ${sportUnit}`
          : selectedMargin > 0
            ? `projected win by ${selectedMargin.toFixed(1)} ${sportUnit}`
            : `projected pick'em`;

      const spreadSignals = [];
      if (spreadDv) {
        spreadSignals.push(normalizeSig({
          key: "spreadAnchor",
          label: `Spread market (${ev.odds.provider})`,
          prob: clamp(side === "home" ? spreadDv.home : spreadDv.away, 0.05, 0.95),
          weight: 0.5,
          quality: clamp(1 - (spreadDv.vig || 0) * 6, 0.35, 1),
          agree: side,
          detail: `De-vigged ${ev.home.name} ${homeSpread > 0 ? "+" : ""}${homeSpread} (${pct(spreadDv.home)}) / ${ev.away.name} ${-homeSpread > 0 ? "+" : ""}${-homeSpread} (${pct(spreadDv.away)}) · vig ${round((spreadDv.vig || 0) * 100, 1)}%.`,
          samples: [],
        }, "spread"));
      }
      spreadSignals.push(normalizeSig({
        key: "marginProjection",
        label: "Projected margin vs spread",
        prob: round(p, 3),
        weight: 0.35,
        quality: round(dataQuality, 2),
        agree: side,
        detail: `${spreadTeam} projected margin ${marginSigned} ${sportUnit} (${marginDesc}) vs line ${spreadSignedLine} (${spreadEdgePts > 0 ? "+" : ""}${spreadEdgePts} ${sportUnit} cushion${spreadPushProb > 0 ? `, push ${(spreadPushProb * 100).toFixed(1)}%` : ""}).`,
        samples: [],
      }, "spread"));
      for (const s of signals) {
        if (["rating", "form", "profile", "injury", "news"].includes(s.key)) {
          spreadSignals.push(normalizeSig(s, "spread"));
        }
      }

      const spreadRationale = [
        `${spreadTeam} projected margin ${marginSigned} ${sportUnit} (${marginDesc}) vs posted ${spreadSelection} (${spreadEdgePts > 0 ? "+" : ""}${spreadEdgePts} ${sportUnit} cushion${spreadPushProb > 0 ? `, push ${(spreadPushProb * 100).toFixed(1)}%` : ""}).`,
      ];
      if (spreadImplied != null) {
        spreadRationale.push(
          `Spread de-vig implies ${pct(spreadImplied)} at ${fmtOdds(price)} vs model ${pct(p)} (EV ${spreadEv > 0 ? "+" : ""}${round(spreadEv * 100, 1)}%).`
        );
      }
      spreadRationale.push(`Rest profile: ${restText}. Lineup availability ${inj.home.length || inj.away.length ? "factored into margin" : "no major exclusions"}.`);
      if (dissent) spreadRationale.push(`Conflict: ${dissent} side-margin signal(s) point the other way — size down.`);

      markets.spread = validateMarketEntry({
        market_type: "spread",
        sport_key: ev.domain || ev.sport || "unknown",
        period: "full_game",
        scoring_unit: sportUnit,
        selection: spreadSelection,
        selection_side: side,
        pick: side,
        odds: price,
        american: fmtOdds(price),
        projected_value: selectedMargin,
        posted_line: spreadLine,
        model_prob: round(p, 4),
        push_prob: round(spreadPushProb, 4),
        market_devigged_prob: spreadImplied != null ? round(spreadImplied, 4) : null,
        edge_pts: spreadEdgePts,
        edge_pct: spreadEdgePct,
        ev_pct: round(spreadEv * 100, 1),
        stake_units: spreadStake,
        confidence: spreadConfidence,
        band: spreadBand.label,
        band_note: spreadBand.note,
        verdict: spreadVerdict,
        conflicts: dissent,
        data_quality: round(dataQuality, 2),
        signals: spreadSignals,
        rationale: spreadRationale,
      });

      quotes.push({
        market: "spread",
        pick: side,
        line: spreadLine,
        price,
        prob: p,
        pushProb: spreadPushProb,
        implied: spreadImplied,
        ev: spreadEv,
        edgePts: spreadEdgePts,
      });
    }
  }

  // 3) Total market (strictly total projection, pace/scoring prior, weather scoring impact, combined injury load, de-vigged O/U odds)
  if (ev.odds?.total != null && priors.total) {
    // Win% is not an offensive rate: it says who wins, not how much is scored, so the
    // posted total is the anchor and only weather/injury load + a damped prior move it.
    const isTotalHalfPoint = isHalfPointLineWorker(ev.odds.total);
    const anchorTotal = ev.odds.total * 0.88 + priors.total * 0.12;
    const modelTotal = soccerDc ? soccerDc.muTotal : anchorTotal * (1 + wx.totalAdj + (inj.totalAdj || 0));
    const rawOverEdgePts = modelTotal - ev.odds.total;
    let totalPushProb = 0;
    let overWinProb = 0.5;
    let underWinProb = 0.5;
    if (soccerDc) {
      let ov = 0, un = 0, pu = 0;
      for (const cell of soccerDc.grid) {
        const tot = cell.h + cell.a;
        if (tot > ev.odds.total + 1e-9) ov += cell.p;
        else if (tot < ev.odds.total - 1e-9) un += cell.p;
        else pu += cell.p;
      }
      overWinProb = clamp(ov, 0.04, 0.94);
      underWinProb = clamp(un, 0.04, 0.94);
      totalPushProb = isTotalHalfPoint ? 0 : clamp(pu, 0, 0.35);
    } else {
      const sigma = priors.totalScale || Math.max(0.9, (priors.total || 45) * 0.165);
      totalPushProb = isTotalHalfPoint
        ? 0
        : estimateIntegerPushProb(ev.domain || ev.sport, ev.odds.total, modelTotal, sigma, "total");
      const rawOverProb = clamp(logistic(rawOverEdgePts / sigma), 0.1, 0.9);
      overWinProb = rawOverProb * (1 - totalPushProb);
      underWinProb = (1 - rawOverProb) * (1 - totalPushProb);
    }
    const side = overWinProb >= underWinProb ? "over" : "under";
    const price = side === "over" ? ev.odds.overPrice : ev.odds.underPrice;
    const totalDv = devig(ev.odds.overPrice, ev.odds.underPrice);
    if (price) {
      const p = side === "over" ? overWinProb : underWinProb;
      const totalImplied = totalDv ? (side === "over" ? totalDv.home : totalDv.away) : null;
      const totalEv = expectedValue(p, price, totalPushProb);
      const projectedTotal = round(modelTotal, 1);
      const postedTotal = ev.odds.total;
      const totalEdgePts = round(side === "over" ? projectedTotal - postedTotal : postedTotal - projectedTotal, 1);
      const totalEdgePct = totalImplied != null ? round((p / Math.max(0.01, 1 - totalPushProb) - totalImplied) * 100, 1) : null;
      const totalSelection = `${side === "over" ? "Over" : "Under"} ${postedTotal}`;

      const totalSignals = [];
      if (totalDv) {
        totalSignals.push(normalizeSig({
          key: "totalAnchor",
          label: "Total market anchor",
          prob: clamp(side === "over" ? totalDv.home : totalDv.away, 0.1, 0.9),
          weight: 0.5,
          quality: 0.9,
          agree: totalDv.home > 0.5 ? "over" : totalDv.home < 0.5 ? "under" : side,
          detail: `De-vigged over ${pct(totalDv.home)} / under ${pct(totalDv.away)} at ${postedTotal} (vig ${round((totalDv.vig || 0) * 100, 1)}%) · O/U ${fmtOdds(ev.odds.overPrice)} / ${fmtOdds(ev.odds.underPrice)}.`,
          samples: [],
        }, "total"));
      }
      totalSignals.push(normalizeSig({
        key: "totalProjection",
        label: "Total projection & pace baseline",
        prob: round(p, 3),
        weight: 0.3,
        quality: 0.75,
        agree: side,
        detail: `Projected total ${projectedTotal} ${sportUnit} vs posted ${postedTotal} (${totalEdgePts > 0 ? "+" : ""}${totalEdgePts} ${sportUnit} toward ${side === "over" ? "Over" : "Under"}; league prior ${priors.total}${totalPushProb > 0 ? `, push ${(totalPushProb * 100).toFixed(1)}%` : ""}).`,
        samples: [],
      }, "total"));
      if (wx.totalAdj || wx.note) {
        totalSignals.push(normalizeSig({
          key: "weatherTotal",
          label: "Weather (scoring impact)",
          prob: wx.totalAdj ? clamp(0.5 + (side === "over" ? wx.totalAdj : -wx.totalAdj), 0.1, 0.9) : null,
          weight: wx.totalAdj ? 0.1 : 0,
          quality: wx.known,
          agree: wx.totalAdj < 0 ? "under" : wx.totalAdj > 0 ? "over" : null,
          detail: `${wx.note || "conditions"}${wx.totalAdj ? ` — ${round(wx.totalAdj * 100, 1)}% scoring adjustment` : " — neutral scoring impact"}.`,
          samples: [],
        }, "total"));
      }
      if (inj.totalLoad) {
        totalSignals.push(normalizeSig({
          key: "injuryTotal",
          label: "Combined offensive/roster availability",
          prob: clamp(0.5 + (side === "over" ? (inj.totalAdj || 0) : -(inj.totalAdj || 0)), 0.1, 0.9),
          weight: 0.1,
          quality: inj.known,
          agree: (inj.totalAdj || 0) < 0 ? "under" : "over",
          detail: `${round(inj.totalLoad, 1)} combined availability points across both rosters (${round((inj.totalAdj || 0) * 100, 2)}% scoring adjustment).`,
          samples: [...inj.home, ...inj.away].map(i => `${i.player || "?"} (${i.team || "?"}) — ${i.status || "?"}`),
        }, "total"));
      }

      const totalVoters = totalSignals.filter(s => s.key !== "totalAnchor" && s.prob != null);
      const totalConflicts = totalVoters.filter(s => s.agree && s.agree !== side).length;
      const totalConfidence = round(Math.min(confidence, 55));
      const isTotalPregameActive = !isExpiredForPregameWorker(ev);
      let totalVerdict = "pass";
      if (isTotalPregameActive && totalEv > 0.02 && totalConfidence >= CFG.MIN_CONFIDENCE) totalVerdict = "bet";
      else if (isTotalPregameActive && totalEv > -0.01) totalVerdict = "lean";
      const totalBand = bandFor(totalConfidence);
      const totalStake = isTotalPregameActive && totalVerdict === "bet" ? stakeUnits(p, price, totalConfidence, totalPushProb) : 0;

      const totalRationale = [
        `Projected total ${projectedTotal} ${sportUnit} vs posted ${postedTotal} (${totalEdgePts > 0 ? "+" : ""}${totalEdgePts} ${sportUnit} toward ${side === "over" ? "Over" : "Under"}${totalPushProb > 0 ? `, push ${(totalPushProb * 100).toFixed(1)}%` : ""}).`,
      ];
      if (totalImplied != null) {
        totalRationale.push(
          `De-vigged total market implies ${pct(totalImplied)} for ${totalSelection} at ${fmtOdds(price)} vs model ${pct(p)} (EV ${totalEv > 0 ? "+" : ""}${round(totalEv * 100, 1)}%).`
        );
      }
      if (wx.note) {
        totalRationale.push(`Weather conditions: ${wx.note}${wx.totalAdj ? ` (${round(wx.totalAdj * 100, 1)}% scoring adjustment)` : ""}.`);
      }
      if (inj.totalLoad) {
        totalRationale.push(`Combined roster absences (${round(inj.totalLoad, 1)} availability pts) trim projected scoring by ${round(Math.abs(inj.totalAdj || 0) * 100, 1)}%.`);
      }
      if (totalConflicts) {
        totalRationale.push(`Conflict: ${totalConflicts} total-scoped signal(s) lean the opposite direction — size down.`);
      }

      markets.total = validateMarketEntry({
        market_type: "total",
        sport_key: ev.domain || ev.sport || "unknown",
        period: "full_game",
        scoring_unit: sportUnit,
        selection: totalSelection,
        selection_side: side,
        pick: side,
        odds: price,
        american: fmtOdds(price),
        projected_value: projectedTotal,
        posted_line: postedTotal,
        model_prob: round(p, 4),
        push_prob: round(totalPushProb, 4),
        market_devigged_prob: totalImplied != null ? round(totalImplied, 4) : null,
        edge_pts: totalEdgePts,
        edge_pct: totalEdgePct,
        ev_pct: round(totalEv * 100, 1),
        stake_units: totalStake,
        confidence: totalConfidence,
        band: totalBand.label,
        band_note: totalBand.note,
        verdict: totalVerdict,
        conflicts: totalConflicts,
        data_quality: round(dataQuality, 2),
        signals: totalSignals,
        rationale: totalRationale,
      });

      quotes.push({
        market: "total",
        pick: side,
        line: postedTotal,
        price,
        prob: p,
        pushProb: totalPushProb,
        implied: totalImplied,
        ev: totalEv,
        edgePts: totalEdgePts,
        modelTotal: projectedTotal,
      });
    }
  }

  const ranked = quotes.sort((a, b) => b.ev - a.ev);
  const best = ranked[0] || null;
  const fallbackPrimary = isThreeWaySoccer ? "1x2" : "moneyline";
  const selectedMarketType = best?.market || fallbackPrimary;
  const activeMarket = markets[selectedMarketType] || markets[fallbackPrimary] || markets.moneyline;
  const selected_pick = {
    market_type: selectedMarketType,
    selection: activeMarket.selection,
    period: activeMarket.period || (selectedMarketType === "1x2" ? "regulation_90m" : "full_game"),
    line_value: activeMarket.posted_line ?? null,
    selection_side: activeMarket.selection_side || activeMarket.pick,
  };
  const chosenEdgeProb =
    activeMarket.market_devigged_prob != null
      ? round(activeMarket.model_prob - activeMarket.market_devigged_prob, 4)
      : null;

  return {
    selected_pick,
    markets,
    prediction: {
      market: activeMarket.market_type,
      pick: activeMarket.pick,
      pickName:
        activeMarket.pick === "over" ? "Over" :
        activeMarket.pick === "under" ? "Under" :
        activeMarket.pick === "draw" ? "Draw (90m)" :
        activeMarket.pick === "home" ? ev.home.name : ev.away.name,
      line: activeMarket.posted_line ?? null,
      price: activeMarket.odds,
      american: activeMarket.american,
      prob: activeMarket.model_prob,
      modelHomeProb: isThreeWaySoccer && markets["1x2"]?.three_way_probs ? markets["1x2"].three_way_probs.home : model,
      impliedProb: activeMarket.market_devigged_prob,
      edge: chosenEdgeProb,
      edgePts: activeMarket.edge_pts ?? null,
      projectedValue: activeMarket.projected_value ?? null,
      ev: activeMarket.ev_pct != null ? round(activeMarket.ev_pct / 100, 4) : null,
      confidence: activeMarket.confidence,
      band: activeMarket.band,
      bandNote: activeMarket.band_note,
      verdict: activeMarket.verdict,
      stakeUnits: activeMarket.stake_units,
      signals: activeMarket.signals,
      marketSignals: selectedMarketType === "total" ? activeMarket.signals.map(s => s.key) : null,
      reasoning: activeMarket.rationale,
      conflicts: activeMarket.conflicts,
      divergencePts: (selectedMarketType === "moneyline" || selectedMarketType === "1x2") && divergenceGap != null ? round(divergenceGap * 100, 1) : null,
      crossVenuePts: (selectedMarketType === "moneyline" || selectedMarketType === "1x2") && crossGap != null ? round(crossGap * 100, 1) : null,
      dataQuality: activeMarket.data_quality,
      modelMargin: round(modelMargin, 1),
      alternatives: ranked.slice(1, 3).map(q => ({ market: q.market, pick: q.pick, line: q.line, price: q.price, implied: q.implied ?? null, ev: round(q.ev, 3) })),
      validation: activeMarket.validation,
      updated: Date.now(),
    },
  };
}

function expectedValue(p, american, pushProb = 0) {
  const dec = american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american);
  const pPush = Math.max(0, Math.min(0.5, pushProb || 0));
  const lose = Math.max(0, 1 - p - pPush);
  return p * (dec - 1) - lose;
}

function stakeUnits(p, american, confidence, pushProb = 0) {
  const dec = american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american);
  const b = dec - 1;
  if (b <= 0) return 0;
  const pPush = Math.max(0, Math.min(0.5, pushProb || 0));
  const lose = Math.max(0, 1 - p - pPush);
  const kelly = (p * b - lose) / b;
  if (!Number.isFinite(kelly) || kelly <= 0) return 0;
  const scaled = kelly * CFG.KELLY_FRACTION * (confidence / 60) * 10;
  return round(clamp(scaled, 0, CFG.MAX_STAKE_UNITS), 1);
}

// Prediction for market/world "event" items: market prior + momentum, no team model.
function eventPrediction(ev) {
  const impliedHome = ev.odds?.implied?.home ?? 0.5;
  const meta = ev.context.marketMeta || {};
  const move = Number(meta.move24h || 0);
  const volume = Number(meta.volume24h || 0);
  const liquidity = Number(meta.liquidity || 0);
  const momentumBoost = clamp(move * 2.2, -0.12, 0.12);
  const model = clamp(impliedHome + momentumBoost, 0.03, 0.97);
  const pick = model >= 0.5 ? "home" : "away";
  const prob = pick === "home" ? model : 1 - model;
  const implied = pick === "home" ? impliedHome : 1 - impliedHome;
  const price = pick === "home" ? ev.odds.homeMl : ev.odds.awayMl;
  const edge = prob - implied;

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

  const marketType = ev.domain === "markets" ? "market" : "forecast";
  const name = pick === "home" ? ev.home.name : ev.away.name;
  const reasoning = [
    ev.domain === "world"
      ? `Desk prior builds ${pct(prob)} on "${name}" from severity, topic mix and corroboration.`
      : `Crowd price ${pct(implied)} with 24h move ${round(move * 100, 1)}% on $${Math.round(volume).toLocaleString()} volume.`,
    `Pick "${name}" at ${fmtOdds(price)} (${pct(prob)} model vs ${pct(implied)} implied).`,
  ];
  if (ev.context.intel) reasoning.push(`Watch topics: ${(ev.context.intel.tags || []).slice(0, 4).join(", ") || "none"}.`);
  if (ev.domain === "markets" && Math.abs(move) > 0.015) reasoning.push(`Momentum ${move > 0 ? "into YES" : "into NO"} — confirm before following.`);

  const evVal = price != null ? expectedValue(prob, price) : null;
  const band = bandFor(confidence);
  const signals = [
    { key: "market", label: "Clearing price", weight: 1, quality: 0.8, prob: round(implied, 3), agree: pick, scope: marketType, market_type: marketType, detail: `${pct(implied)} implied`, samples: [] },
    { key: "momentum", label: "24h momentum", weight: 0.5, quality: 0.6, prob: round(clamp(implied + (pick === "home" ? move : -move), 0.02, 0.98), 3), agree: implicitSide(impliedHome + move), scope: marketType, market_type: marketType, detail: `${round(move * 100, 2)}%`, samples: [] },
  ];

  const marketEntry = {
    market_type: marketType,
    selection: name,
    pick,
    odds: price ?? null,
    american: price != null ? fmtOdds(price) : null,
    model_prob: round(prob, 4),
    market_devigged_prob: round(implied, 4),
    edge_pct: round(edge * 100, 1),
    ev_pct: evVal != null ? round(evVal * 100, 1) : null,
    stake_units: 0,
    confidence: round(confidence),
    band: band.label,
    band_note: band.note,
    verdict: confidence >= 50 && Math.abs(edge) > 0.01 ? "lean" : "pass",
    conflicts: 0,
    data_quality: 0.5,
    signals,
    rationale: reasoning,
  };

  return {
    selected_pick: {
      market_type: marketType,
      selection: name,
    },
    markets: {
      [marketType]: marketEntry,
    },
    prediction: {
      market: marketType,
      pick,
      pickName: name,
      line: null,
      price,
      american: fmtOdds(price),
      prob: round(prob, 4),
      modelHomeProb: model,
      impliedProb: round(implied, 4),
      edge: round(edge, 4),
      ev: evVal != null ? round(evVal, 4) : null,
      confidence: round(confidence),
      band: band.label,
      bandNote: band.note,
      verdict: marketEntry.verdict,
      stakeUnits: 0,
      signals,
      reasoning,
      conflicts: 0,
      dataQuality: 0.5,
      alternatives: [],
      updated: Date.now(),
    },
  };
}
const implicitSide = p => (p >= 0.5 ? "home" : "away");

function predict(ev) {
  const result = ev.isMarket || ev.isEvent ? eventPrediction(ev) : baseEventPrediction(ev);
  ev.event_id = ev.id;
  ev.selected_pick = result.selected_pick;
  ev.markets = result.markets;
  ev.prediction = result.prediction;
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

// ============================================================================
// NEWS EXPANSION — CATALOG_V1 §5, priority P6
//   Two aggregate sources join the existing authority feeds. League-scoped and
//   memoized: N fixtures in one league cost one fetch per source, never one per
//   event, which is what keeps this inside BUDGET_ENRICH (N3).
//   Sky feed ids were probed live 2026-11-22; unknown sports fall to Google only.
// ============================================================================

const NEWS_CAP = 4;    // distinct leagues per request cycle, hard stop (4 x 2 sources)
const NEWS_ITEMS = 4;  // items retained per source per league
let NEWS_LEAGUES = new Map();
// Sky keys by its own sport taxonomy; American football only exists as the NFL feed.
// League records carry `domain` (never `sport`), so that is the discriminator.
const SKY_FEEDS = { soccer: 11661, rugby: 12332 };
const skyIdFor = league => (league?.domain === "nfl" ? 12118 : SKY_FEEDS[league?.domain] ?? null);

async function fetchText(url, opts = {}) {
  const res = await safeFetch(url, {
    ...opts,
    headers: { accept: "application/rss+xml, application/xml, text/xml", ...(opts.headers || {}) },
  });
  if (!res.ok) throw new Error(`http-${res.status}`);
  return res.text();
}

const cdata = s => String(s ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
// Google ships escaped HTML in <description>; decode before stripTags, else the tags
// survive as literal text and the excerpt cuts mid-entity.
const decodeEntities = s =>
  String(s ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }[e.toLowerCase()]));

/** Minimal RSS 2.0 / Atom reader — bounded slice, no XML dependency (CF CPU, N9). */
function rssItems(xml, limit = NEWS_ITEMS) {
  const out = [];
  const blocks = String(xml || "").match(/<(?:item|entry)\b[\s\S]*?<\/(?:item|entry)>/gi) || [];
  for (const b of blocks.slice(0, limit)) {
    const pick = tag => {
      const m = b.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
      // Google double-encodes, so one decode pass leaves literal "&amp;nbsp;" behind.
      return m ? stripTags(decodeEntities(decodeEntities(cdata(m[1])))) : null;
    };
    const link = (b.match(/<link\b[^>]*href="([^"]+)"/i) || b.match(/<link>([\s\S]*?)<\/link>/i))?.[1];
    const headline = pick("title");
    if (!headline || !link) continue;
    const raw = pick("pubDate") || pick("updated") || pick("published");
    const ts = raw ? Date.parse(raw) : NaN;
    out.push({
      headline,
      description: pick("description") || pick("summary") || null,
      url: cdata(link).trim(),
      published: Number.isNaN(ts) ? null : new Date(ts).toISOString(),
    });
  }
  return out;
}

async function googleNews(league, query) {
  if (budgetLeft() <= 0) return [];
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const r = await cached(`news:google:${league}:v1`, CFG.TTL.news, async () => {
    const xml = await fetchText(url);
    // Google appends " - Publisher" to every headline; split it out so the item is
    // attributable instead of wearing a mashed title.
    return rssItems(xml).map(it => {
      let headline = it.headline;
      let source = "Google News";
      // peel the trailing " - Publisher" (twice: titles are sometimes double-suffixed)
      for (let k = 0; k < 2; k++) {
        const m = headline.match(/^(.*?)\s[-\u2013]\s([^-\u2013]{2,40})$/);
        if (!m) break;
        headline = m[1];
        if (source === "Google News") source = m[2];
      }
      return { ...it, headline, source, tier: "aggregate" };
    });
  });
  return r.value || [];
}

async function skyNews(league) {
  const id = skyIdFor(league);
  if (!id || budgetLeft() <= 0) return [];
  const r = await cached(`news:sky:${id}:v1`, CFG.TTL.news, async () => {
    const xml = await fetchText(`https://www.skysports.com/rss/${id}`);
    return rssItems(xml).map(it => ({ ...it, source: "Sky Sports", tier: "aggregate" }));
  });
  return r.value || [];
}

/** One memoized promise per league, capped; exhaustion drops the league silently (N3). */
function newsFor(league) {
  const key = league.slug || league.name;
  if (!key) return Promise.resolve([]);
  if (NEWS_LEAGUES.has(key)) return NEWS_LEAGUES.get(key);
  if (NEWS_LEAGUES.size >= NEWS_CAP) return Promise.resolve([]);
  const promise = Promise.allSettled([googleNews(key, `"${league.name}" ${league.domain || ""}`.trim()), skyNews(league)])
    .then(rs => rs.flatMap(r => (r.status === "fulfilled" ? r.value : [])))
    // url alone would collapse two outlets syndicating the same story; keep the
    // attribution, drop only the true duplicate.
    .then(items => items.filter((it, i) => items.findIndex(x => x.source === it.source && x.url === it.url) === i));
  NEWS_LEAGUES.set(key, promise);
  return promise;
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
    const targetLeagueLow = String(league.name || "").toLowerCase();
    for (const d of utcDates(2)) {
      try {
        const raws = await tsdbEvents(league.tsdb, d);
        for (const r of raws) {
          // Strict competition ID / league-name guard so UCL and UEL never cross-contaminate on TSDB fallback
          const strLg = String(r.strLeague || "").toLowerCase();
          if (league.slug === "ucl") {
            if (!strLg.includes("champions league") || strLg.includes("europa")) continue;
          } else if (league.slug === "uel") {
            if (!strLg.includes("europa league") || strLg.includes("champions") || strLg.includes("conference")) continue;
          } else if (strLg && targetLeagueLow && !strLg.includes(targetLeagueLow) && !targetLeagueLow.includes(strLg)) {
            if (league.country && r.strCountry && !/world|international/i.test(league.country)) {
              const c = String(r.strCountry || "").toLowerCase();
              if (!c.includes(league.country.toLowerCase())) continue;
            } else {
              continue;
            }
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
  let fallbackEntry = null;
  for (const entry of board.values()) {
    const n = teamKey(entry.event.name);
    const diffMs = Math.abs((entry.event.startTs || 0) - (ev.startTs || 0));
    if (diffMs >= 48 * 3600e3) continue;
    const homeHit = n.includes(homeT.slice(0, 8)) || homeT.includes(n.split("|")[0]?.slice(0, 8) || "~");
    const awayHit = n.includes(awayT.slice(0, 8)) || awayT.includes(n.slice(0, 8));
    // Prefer canonical ±15-minute start-time match with both teams matched
    if (homeHit && awayHit && diffMs <= CFG.CANONICAL_TIME_WINDOW_MS) {
      applyFdOdds(ev, entry);
      return applyFdProps(ev, entry);
    }
    if (homeHit && awayHit && !fallbackEntry) {
      fallbackEntry = entry;
    } else if ((homeHit || awayHit) && !fallbackEntry) {
      const words = entry.event.name.toLowerCase().split(/\s+/);
      if (words.some(w => w.length > 4 && homeT.includes(w))) {
        fallbackEntry = entry;
      }
    }
  }
  if (fallbackEntry) {
    applyFdOdds(ev, fallbackEntry);
    return applyFdProps(ev, fallbackEntry);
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
        // The league payload is every team's report; only keep the two playing.
        const rel = list.filter(i => sameTeam(i.team, teamName(ev.home)) || sameTeam(i.team, teamName(ev.away)));
        if (rel.length) ev.context.injuries = rel;
      })
    );
    tasks.push(
      espnLeagueNews(league.espn).then(news => {
        const rel = filterEventNewsWorker(news, ev);
        if (rel.length) ev.context.news.push(...rel.map(n => ({ ...n, source: "ESPN" })));
      })
    );
  }

  const query = `${ev.home.name} ${ev.away.name}`.replace(/\s+/g, " ").trim();
  tasks.push(
    intelSearch(query, 96, 5)
      .then(items => {
        const mapped = items.map(i => ({
          headline: stripTags(i.title),
          description: excerpt(i.desc, 180),
          url: i.link,
          published: i.pub,
          source: i.src || "Intel",
        }));
        const rel = filterEventNewsWorker(mapped, ev);
        for (const item of rel) {
          ev.context.news.push(item);
          if (item.source && !ev.sources.some(s => s.name === item.source)) {
            ev.sources.push({ name: item.source, url: item.url, type: "news" });
          }
        }
      })
      .catch(() => {})
  );

  tasks.push(venueAttach(ev).catch(() => {}));
  tasks.push(secondBookQuote(ev).catch(() => {}));

  // Order inside `tasks` is only a charge order, but it decides who wins a slot when the
  // phase allowance runs short: per-event sources (intel) go before the league-memoized
  // aggregate news, which the pre-pass has usually already paid for (N3).
  if (league) {
    tasks.push(
      newsFor(league)
        .then(items => {
          const rel = filterEventNewsWorker(items, ev);
          for (const i of rel) {
            ev.context.news.push({ headline: i.headline, description: excerpt(i.description, 180), url: i.url, published: i.published, source: i.source, tier: i.tier });
            if (!ev.sources.some(s => s.name === i.source)) ev.sources.push({ name: i.source, url: i.url, type: "news" });
          }
        })
        .catch(() => {})
    );
  }

  await Promise.allSettled(tasks);
  ev.context.news = filterEventNewsWorker(ev.context.news, ev);
  ev.sources = dedupeSources(ev.sources);
  ev.headline = ev.headline || ev.context.news[0]?.headline || null;
  return ev;
}

// ============================================================================
// REPLAY / BACKTEST — CATALOG_V1 §3,§9, priority P9
//   Purely offline: a fixture is a JSON snapshot of events + book prices + (optionally)
//   final scores. No upstream call is made, so a replay is deterministic and free.
//   Predictions are produced by the same `baseEventPrediction` the live pipeline uses —
//   a replay that re-implemented the model would grade a different model.
// ============================================================================

// Seeded by `node scripts/record.js <name> <domain> [limit]`, which appends the capture
// here. Empty by default so the worker stays self-contained.
const REPLAY_FIXTURES = {"demo-mixed":{"name":"demo-mixed","league":"nfl","capturedAt":"2026-11-23T03:58:28.515Z","source":"http://127.0.0.1:8787/api/events?domain=nfl&limit=40 http://127.0.0.1:8787/api/events?domain=nba&limit=40 http://127.0.0.1:8787/api/events?domain=mlb&limit=40 http://127.0.0.1:8787/api/events?domain=nhl&limit=40 http://127.0.0.1:8787/api/events?domain=epl&limit=40 http://127.0.0.1:8787/api/events?domain=ucl&limit=40","note":"NYC-free snapshot; `book` is the priced provider at capture time","events":[{"league":"nfl","home":{"name":"Washington Commanders","record":"3-5-1","form":[]},"away":{"name":"Cincinnati Bengals","record":"7-2","form":[]},"startTs":1795482900000,"homeMl":235,"awayMl":-290,"book":"FanDuel","spread":5.5,"total":54.5,"venue":{"venue":"kalshi","ticker":"KXNFLGAME-26NOV23CINWAS","home":0.275,"away":0.725,"spread":0.010000000000000009}},{"league":"nba","home":{"name":"Golden State Warriors","record":"8-8","form":[]},"away":{"name":"Boston Celtics","record":"11-5","form":[]},"startTs":1795397400000,"homeMl":-180,"awayMl":140,"book":"FanDuel","spread":null,"total":null,"venue":null},{"league":"nba","home":{"name":"New York Knicks","record":"11-6","form":[]},"away":{"name":"Indiana Pacers","record":"5-12","form":[]},"startTs":1795395600000,"homeMl":-265,"awayMl":-265,"book":"FanDuel","spread":3.5,"total":105.5,"venue":null,"actual":{"homeScore":113,"awayScore":106}},{"league":"ucl","home":{"name":"Como","record":"3-0-1","form":[]},"away":{"name":"AEK Athens","record":"1-0-3","form":[]},"startTs":1795550400000,"homeMl":-360,"awayMl":850,"book":"DraftKings","spread":null,"total":3.5,"venue":null},{"league":"ucl","home":{"name":"Manchester City","record":"3-0-1","form":[]},"away":{"name":"Napoli","record":"1-0-3","form":[]},"startTs":1795550400000,"homeMl":-380,"awayMl":900,"book":"DraftKings","spread":null,"total":3.5,"venue":null},{"league":"ucl","home":{"name":"Real Madrid","record":"4-0-0","form":[]},"away":{"name":"PSV Eindhoven","record":"1-1-2","form":[]},"startTs":1795550400000,"homeMl":-525,"awayMl":1000,"book":"DraftKings","spread":null,"total":4.5,"venue":null},{"league":"ucl","home":{"name":"RB Leipzig","record":"1-0-3","form":[]},"away":{"name":"Lens","record":"1-0-3","form":[]},"startTs":1795550400000,"homeMl":-250,"awayMl":500,"book":"DraftKings","spread":null,"total":3.5,"venue":null},{"league":"ucl","home":{"name":"Arsenal","record":"3-1-0","form":[]},"away":{"name":"Borussia Dortmund","record":"3-0-1","form":[]},"startTs":1795550400000,"homeMl":-260,"awayMl":700,"book":"DraftKings","spread":null,"total":2.5,"venue":null},{"league":"ucl","home":{"name":"Feyenoord Rotterdam","record":"1-0-3","form":[]},"away":{"name":"FC Porto","record":"1-0-3","form":[]},"startTs":1795550400000,"homeMl":175,"awayMl":145,"book":"DraftKings","spread":null,"total":2.5,"venue":null},{"league":"ucl","home":{"name":"Galatasaray","record":"2-0-2","form":[]},"away":{"name":"Aston Villa","record":"3-0-1","form":[]},"startTs":1795542300000,"homeMl":165,"awayMl":135,"book":"DraftKings","spread":null,"total":3.5,"venue":null},{"league":"ucl","home":{"name":"Slovan Bratislava","record":"0-0-4","form":[]},"away":{"name":"Real Betis","record":"3-0-1","form":[]},"startTs":1795550400000,"homeMl":950,"awayMl":-425,"book":"DraftKings","spread":null,"total":3.5,"venue":null},{"league":"ucl","home":{"name":"Bodo/Glimt","record":"1-1-2","form":[]},"away":{"name":"LASK Linz","record":"2-0-2","form":[]},"startTs":1795542300000,"homeMl":-185,"awayMl":400,"book":"DraftKings","spread":null,"total":3.5,"venue":null}]}};

const REPLAY_MAX = 200; // events per fixture

/** Rebuild the minimum normalised event the ensemble reads. Nothing here fetches. */
function replayEvent(raw, fallbackLeague) {
  const slug = LEAGUE_BY_SLUG.has(raw.league) ? raw.league : fallbackLeague;
  const league = LEAGUE_BY_SLUG.get(slug);
  if (!league || !raw.home?.name || !raw.away?.name) return null;
  const implied = raw.homeMl != null && raw.awayMl != null ? devig(raw.homeMl, raw.awayMl) : null;
  const ev = {
    id: `replay-${slug}-${raw.home.name}-${raw.away.name}`.replace(/\s+/g, "-").toLowerCase(),
    domain: league.domain,
    sport: league.sport,
    league: slug,
    leagueName: league.name,
    name: `${raw.away.name} @ ${raw.home.name}`,
    home: { name: raw.home.name, short: raw.home.name, abbr: null, record: raw.home.record || null, form: raw.home.form || [], score: null, winner: false },
    away: { name: raw.away.name, short: raw.away.name, abbr: null, record: raw.away.record || null, form: raw.away.form || [], score: null, winner: false },
    startTs: raw.startTs || null,
    status: { state: "pre", detail: "replay" },
    priors: league.priors,
    odds: {
      provider: raw.book || "FanDuel",
      homeMl: raw.homeMl ?? null,
      awayMl: raw.awayMl ?? null,
      implied: implied ? { home: implied.home, away: implied.away, vig: implied.vig } : null,
      spread: raw.spread ?? null,
      total: raw.total ?? null,
      source: "replay",
    },
    context: { news: [], injuries: [], disputes: [] },
    sources: [{ name: raw.book || "FanDuel", url: null, type: "market" }],
  };
  // a venue quote replays through the same gate as live (invariant N1)
  if (raw.venue) ev.context.venue = raw.venue;
  return ev;
}

/** Score one row. moneyline only: it is the market every fixture can carry, and the only
 *  one that grades from a final score without a second authority (invariant N4). */
function replayRow(ev, actual) {
  const res = baseEventPrediction(ev);
  const p = res?.prediction || res;
  const pickHome = p.pick === "home";
  const homeWon = actual ? Number(actual.homeScore) > Number(actual.awayScore) : null;
  const probHome = clamp(
    Number.isFinite(p.modelHomeProb) ? p.modelHomeProb : pickHome ? p.prob : 1 - p.prob,
    0.001,
    0.999
  );
  return {
    event: ev.name,
    league: ev.league,
    pick: p.pickName,
    prob: round(p.prob, 4),
    probHome: round(probHome, 4),
    confidence: p.confidence,
    band: p.band,
    stakeUnits: p.stakeUnits,
    verdict: p.verdict,
    actual: actual ? `${actual.homeScore}-${actual.awayScore}` : null,
    hit: actual ? pickHome === homeWon : null,
    brier: actual ? round((probHome - (homeWon ? 1 : 0)) ** 2, 4) : null,
    homeWon,
  };
}

function replayMetrics(rows) {
  const graded = rows.filter(r => r.actual != null);
  const hits = graded.filter(r => r.hit).length;
  const stakes = graded.reduce((a, r) => a + (r.stakeUnits || 0), 0);
  const bands = {};
  for (const r of graded) {
    const b = (bands[r.band] ||= { n: 0, hits: 0 });
    b.n++;
    if (r.hit) b.hits++;
  }
  return {
    n: rows.length,
    graded: graded.length,
    hits,
    hitRate: graded.length ? round(hits / graded.length, 4) : null,
    brier: graded.length ? round(graded.reduce((a, r) => a + r.brier, 0) / graded.length, 4) : null,
    meanConfidence: graded.length ? round(graded.reduce((a, r) => a + r.confidence, 0) / graded.length, 1) : null,
    stakeUnits: round(stakes, 2),
    bands: Object.fromEntries(Object.entries(bands).map(([k, v]) => [k, { n: v.n, hitRate: round(v.hits / v.n, 4) }])),
    // mean probHome vs the observed home rate is the calibration check; a gap over ~0.06 on
    // a graded set this small is a warning, not a verdict.
    meanProbHome: graded.length ? round(graded.reduce((a, r) => a + r.probHome, 0) / graded.length, 4) : null,
    homeRate: graded.length ? round(graded.filter(r => r.homeWon).length / graded.length, 4) : null,
  };
}

/** Run a fixture. `name` is echoed; `events` may carry `actual` per row. */
// P9b — grading half of the capture→grade loop. The scoreboard is the same host and
// authority family settlement uses (invariants N2/N4); a row that cannot be matched by
// normalized name is left null instead of guessed (invariant N10).
const GRADE_MAX = 40;

const normalizeName = s =>
  String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

const dayOf = ts => {
  const d = new Date(Number(ts));
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10).replace(/-/g, "");
};

const shiftDay = (day, n) => {
  const d = new Date(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
};

async function gradeReplayRows(rows) {
  const stat = { graded: 0, kept: 0, live: 0, unmatched: 0, noBoard: 0 };
  if (!checkBudget("espn", 1)) return stat; // invariant N3
  for (const row of rows.slice(0, GRADE_MAX)) {
    if (row.actual) {
      stat.kept += 1;
      continue;
    }
    const league = LEAGUE_BY_SLUG.get(row.league);
    const day = dayOf(row.startTs);
    if (!league?.espn || !day) {
      stat.noBoard += 1;
      continue;
    }
    const want = [normalizeName(row.home?.name), normalizeName(row.away?.name)];
    let hit = null;
    let flipped = false;
    for (const d of [shiftDay(day, -1), day, shiftDay(day, 1)]) {
      // evening-ET starts land on the next UTC day; one UTC day is all `dates=` takes
      let value = [];
      try {
        ({ value } = await cached(`replay:board:${row.league}:${d}:v1`, CFG.TTL.markets, () =>
          espnScoreboard({ ...league, dates: d }).then(x => x || [])
        ));
      } catch {
        value = []; // upstream blowup grades nothing; the row stays null (invariant N10)
      }
      const events = Array.isArray(value) ? value : [];
      for (const ev of events) {
        const comp = ev.competitions?.[0];
        const h = (comp?.competitors || []).find(c => c.homeAway === "home");
        const a = (comp?.competitors || []).find(c => c.homeAway === "away");
        if (!h || !a) continue;
        const nh = normalizeName(h.team?.displayName);
        const na = normalizeName(a.team?.displayName);
        if (nh === want[0] && na === want[1]) {
          hit = { comp, h, a };
          break;
        }
        if (na === want[0] && nh === want[1]) {
          // the capture oriented the sides the other way; scores are swapped back
          hit = { comp, h: a, a: h };
          flipped = true;
          break;
        }
      }
      if (hit) break;
    }
    if (!hit) {
      stat.unmatched += 1;
      continue;
    }
    if (hit.comp.status?.type?.state !== "post") {
      stat.live += 1;
      continue;
    }
    const hs = Number(hit.h.score);
    const as = Number(hit.a.score);
    if (!Number.isFinite(hs) || !Number.isFinite(as)) {
      stat.live += 1;
      continue;
    }
    row.actual = { homeScore: hs, awayScore: as, source: "espn:scoreboard", flipped, gradedAt: new Date().toISOString() };
    stat.graded += 1;
  }
  return stat;
}

function replayRun(fixture) {
  const fx = typeof fixture === "string" ? REPLAY_FIXTURES[fixture] : fixture;
  if (!fx) return { ok: false, error: "fixture-not-found" };
  const raws = (fx.events || []).slice(0, REPLAY_MAX);
  const rows = [];
  for (const raw of raws) {
    const ev = replayEvent(raw, fx.league);
    if (!ev) continue;
    if (!ev.odds.implied) continue; // ungraded inference is not a backtest
    rows.push(replayRow(ev, raw.actual || null));
  }
  return {
    ok: true,
    fixture: typeof fixture === "string" ? fixture : fx.name || "inline",
    capturedAt: fx.capturedAt || null,
    dryRun: true,
    metrics: replayMetrics(rows),
    rows,
  };
}

// ============================================================================
// SETTLEMENT — CATALOG_V1 §9 (two-layer rule), invariant N4
//   authority    ESPN box score, same host as fixtures, already circuit-registered
//   tie-break    box score attributes the player; scoring-play TD count is the
//                reconciliation check; disagreement writes a dispute, never resolves
//   latency      SETTLE_CAP events, 6s deadline each, result cached 900s (final = immutable)
//   void rule    player absent from the box score -> `unresolved` + dispute, never `miss`
// ============================================================================

const SETTLE_CAP = 4;
const TD_CATEGORIES = new Set(["rushing", "receiving", "kickReturns", "puntReturns", "interceptions"]);

// Suffixes straddle feeds ("Marvin Harrison Jr." vs "Marvin Harrison"), and a crossed
// name costs a row to `unresolved`, so they are stripped before matching.
const normPlayer = s =>
  String(s || "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, "")
    .replace(/[^a-z0-9]+/g, "");

function boxIndex(summary) {
  const tds = new Map();
  const passYds = new Map();
  const recYds = new Map();
  const seen = new Set();
  let tdTotal = 0;
  for (const group of summary?.boxscore?.players || []) {
    for (const cat of group.statistics || []) {
      const labels = (cat.labels || []).map(l => String(l).toUpperCase());
      const tdIdx = labels.indexOf("TD");
      const ydsIdx = labels.indexOf("YDS");
      for (const a of cat.athletes || []) {
        const name = a?.athlete?.displayName;
        if (!name) continue;
        const key = normPlayer(name);
        seen.add(key);
        const stats = a.stats || [];
        if (ydsIdx >= 0) {
          if (cat.name === "passing") passYds.set(key, Number(stats[ydsIdx]) || 0);
          if (cat.name === "receiving") recYds.set(key, Number(stats[ydsIdx]) || 0);
        }
        // A QB pass TD does not score an ATTD: the passing category is excluded here.
        if (TD_CATEGORIES.has(cat.name) && tdIdx >= 0) {
          const n = Number(stats[tdIdx]) || 0;
          if (n) {
            tds.set(key, (tds.get(key) || 0) + n);
            tdTotal += n;
          }
        }
      }
    }
  }
  return { tds, passYds, recYds, seen, tdTotal, order: scorerOrderFromPlays(summary?.scoringPlays) };
}

/**
 * ESPN nulls `scoringPlays[].participants`, but the play text still leads with the
 * scorer ("George Kittle 17 Yd pass from Brock Purdy"). FIRST/LAST TD have no other
 * player-level oracle, so the order is parsed from text and reconciled against the
 * box score; disagreement writes a dispute rather than a settled row (invariant N7).
 */
function scorerOrderFromPlays(plays) {
  const out = [];
  for (const p of plays || []) {
    if (p?.scoringType?.abbreviation !== "TD") continue;
    const name = String(p.text || "").split(/\s\d+\s?Yd/)[0].trim();
    if (name) out.push(normPlayer(name));
  }
  return out;
}

function gradeRow(row, box) {
  const key = normPlayer(row.player);
  if (row.marketType === "ANY_TIME_TOUCHDOWN_SCORER") {
    if (!box.seen.has(key)) return "unresolved";
    return (box.tds.get(key) || 0) > 0 ? "hit" : "miss";
  }
  const family = propBucket(row.marketType);
  if (family === "firstTd" || family === "lastTd") {
    if (!box.order.length || !box.seen.has(key)) return "unresolved";
    const target = family === "firstTd" ? box.order[0] : box.order[box.order.length - 1];
    return key === target ? "hit" : "miss";
  }
  if (family === "multiTd") {
    if (!box.seen.has(key)) return "unresolved";
    return (box.tds.get(key) || 0) >= (row.line ?? 2) ? "hit" : "miss";
  }
  const table = row.marketType.includes("PASSING") ? box.passYds : row.marketType.includes("RECEIVING") ? box.recYds : null;
  if (!table) return "unresolved";
  const value = table.get(key);
  if (value == null || row.line == null) return "unresolved";
  // FanDuel `_HIGH` alt lines are over-only, so a tie is a loss.
  return value > row.line ? "hit" : "miss";
}

async function settleEvent(ev) {
  const league = LEAGUE_BY_SLUG.get(ev.league);
  const eventId = ev.upstream?.eventId;
  if (!league?.espn || !eventId || !ev.props) return null;

  const key = `settle:espn:${eventId}:v1`; // invariant N5 — a final result is immutable
  const { value: summary } = await cached(key, CFG.TTL.context, () =>
    fetchJson(`${CFG.ESPN_BASE}/${league.espn}/summary?event=${enc(eventId)}`, { retries: 1 })
  );
  if (!summary?.boxscore) throw new Error("settle-no-boxscore");
  const comp = summary?.header?.competitions?.[0];
  if (comp?.status?.type?.completed === false) return null;

  const box = boxIndex(summary);
  const rows = PROP_BUCKETS.flatMap(b => ev.props[b] || []);
  const disputes = (ev.context.disputes ||= []);
  const at = new Date().toISOString();
  let unresolved = 0;

  for (const row of rows) {
    const result = gradeRow(row, box);
    row.result = result;
    row.settlement = result === "unresolved" ? "unresolved" : "graded";
    if (result === "unresolved") unresolved += 1;
  }

  const scoringTds = (summary.scoringPlays || []).filter(p => p.scoringType?.abbreviation === "TD").length;
  if (scoringTds !== box.tdTotal) {
    // invariant N7 — the two ESPN structures disagree; record, do not silently pick one.
    disputes.push({
      source_a: "espn:boxscore",
      source_b: "espn:scoringPlays",
      rule_applied: "boxscore-attribute-td-sum",
      resolved: false,
      detail: `td-count mismatch box=${box.tdTotal} plays=${scoringTds}`,
      at,
    });
  }
  const orderDoubt = [...new Set(box.order)].filter(name => !box.tds.has(name));
  for (const name of orderDoubt) {
    // The play text names a scorer the box score does not credit; FIRST/LAST rows
    // resting on that order are not trustworthy.
    disputes.push({
      source_a: "espn:scoringPlays",
      source_b: "espn:boxscore",
      rule_applied: "scorer-order-attribution",
      resolved: false,
      player: name,
      at,
    });
  }
  for (const row of rows.filter(r => r.settlement === "unresolved").slice(0, 20)) {
    disputes.push({
      source_a: "fanduel",
      source_b: "espn:boxscore",
      rule_applied: "player-or-line-not-found",
      resolved: false,
      player: row.player,
      at,
    });
  }

  ev.props.settlement = {
    state: unresolved === 0 && scoringTds === box.tdTotal && !orderDoubt.length ? "graded" : "partial",
    authority: "espn:boxscore",
    reconcile: { boxscoreTd: box.tdTotal, scoringPlayTd: scoringTds },
    gradedAt: at,
  };
  return ev.props.settlement;
}

// CATALOG_V1 §3 — Sleeper Picks is named as a props source but CATALOG_V1 gives no
// path. Invariant N10: ship the call signature and a `not_configured` path rather
// than guess a URL. Free, so no budget gate; still registered in COST for the ledger.
const SLEEPER_PICKS_URL = null; // VERIFIED N10: docs.sleeper.com/v1 exposes fantasy only (no public Picks/props endpoint)

async function sleeperPicks(league) {
  if (!SLEEPER_PICKS_URL) return { configured: false, reason: "not_configured", rows: [] };
  const url = SLEEPER_PICKS_URL.replace("{league}", enc(league || "nfl"));
  try {
    const res = await safeFetch(url, { headers: { accept: "application/json" }, timeout: 6000, retries: 1 });
    if (!res.ok) return { configured: true, reason: `http_${res.status}`, rows: [] };
    const data = await res.json();
    const rows = (data.picks || []).map(p => ({
      player: p.player_name ?? p.player ?? null,
      market: p.market ?? "attd",
      american: p.american ?? null,
      book: "sleeper",
    })).filter(r => r.player);
    return { configured: true, reason: rows.length ? "ok" : "empty", rows };
  } catch {
    return { configured: true, reason: "error", rows: [] };
  }
}

// ============================================================================
// SGP — CATALOG_V1 §4, invariant N1 (new route, nothing renamed)
//   FanDuel publishes `sgmMarket` per market, so eligibility comes from the book
//   rather than from us guessing. It publishes no correlation matrix on this
//   surface, so the correlation lift is a declared table [unverified] and is
//   capped. Priced off the book's own `trueOdds` fair decimal where present.
// ============================================================================

const SGP_LIFT_CAP = 0.25;
const SGP_RULES = [
  { note: "same player, two markets", lift: 0.12, match: (a, b) => a.playerKey === b.playerKey },
  {
    note: "same team, both to score",
    lift: 0.07,
    match: (a, b) => a.family === "attd" && b.family === "attd" && !!a.team && a.team === b.team,
  },
  { note: "same team, shared game script", lift: 0.04, match: (a, b) => !!a.team && a.team === b.team },
  { note: "same game", lift: 0.02, match: () => true },
];

const americanFromDecimal = d => (d >= 2 ? Math.round((d - 1) * 100) : Math.round(-100 / (d - 1)));
const decimalOf = row => (Number.isFinite(row.fair) && row.fair > 1 ? row.fair : americanToProb(row.american) ? 1 / americanToProb(row.american) : null);

function buildSgp(ev, legSpecs) {
  const legs = [];
  const problems = [];
  for (const spec of legSpecs) {
    const cut = spec.indexOf(":");
    const family = cut > 0 ? spec.slice(0, cut).trim() : "";
    const player = cut > 0 ? spec.slice(cut + 1).trim() : "";
    if (!family || !player) {
      problems.push({ leg: spec, reason: "malformed-leg" });
      continue;
    }
    if (!PROP_BUCKETS.includes(family)) {
      problems.push({ leg: spec, reason: "unknown-market" });
      continue;
    }
    const row = (ev.props?.[family] || []).find(r => normPlayer(r.player) === normPlayer(player));
    if (!row) {
      problems.push({ leg: spec, reason: "leg-not-found" });
      continue;
    }
    if (!row.sgm) {
      // invariant N4 — the book has not declared the market SGP-eligible.
      problems.push({ leg: spec, reason: "not-sgp-eligible" });
      continue;
    }
    const dec = decimalOf(row);
    if (!dec) {
      problems.push({ leg: spec, reason: "no-price" });
      continue;
    }
    legs.push({
      spec,
      family,
      player: row.player,
      playerKey: normPlayer(row.player),
      team: row.team || null,
      line: row.line ?? null,
      american: row.american ?? null,
      decimal: round(dec, 3),
      prob: round(1 / dec, 4),
      fair: row.fair != null,
    });
  }

  if (legs.length < 2) problems.push({ leg: null, reason: "need-two-legs" });
  if (problems.length) return { ok: false, eventId: ev.id, legs, problems, notes: [] };

  const indepProb = legs.reduce((p, l) => p * (1 / l.decimal), 1);
  const notes = [];
  let lift = 0;
  for (let i = 0; i < legs.length; i++) {
    for (let j = i + 1; j < legs.length; j++) {
      const rule = SGP_RULES.find(r => r.match(legs[i], legs[j]));
      lift += rule.lift;
      notes.push(rule.note);
    }
  }
  lift = Math.min(lift, SGP_LIFT_CAP);
  const corrProb = Math.min(0.9994, indepProb * (1 + lift));
  const price = prob => {
    const dec = round(1 / prob, 3);
    return { decimal: dec, american: americanFromDecimal(dec), prob: round(prob, 4) };
  };

  return {
    ok: true,
    eventId: ev.id,
    name: ev.name,
    legs,
    independent: price(indepProb),
    correlated: price(corrProb),
    lift: round(lift, 3),
    notes: [...new Set(notes)],
    basis: legs.every(l => l.fair) ? "book-fair-decimal" : "displayed-price",
  };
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
  BUDGET.phase = "enrich";
  BUDGET.phaseLeft = CFG.BUDGET_ENRICH; // invariant N3 — context may not starve later fixtures
  // Aggregate news is league-scoped, so it is paid once per league rather than once per
  // fixture. Run it as a bounded pre-pass: it then cannot consume a slot that belongs to
  // a per-event source, and the `< NEWS_CAP` stop is the degradation path (N3).
  // CATALOG_V1 §6 — the venue board is league-scoped exactly like aggregate news: fetch it
  // once ahead of the per-fixture tasks and cap the leagues (invariant N3).
  const venueLeagues = [...new Set(toEnrich.map(e => e.league))].filter(sl => KALSHI_SERIES[sl]).slice(0, VENUE_SPORTS);
  await Promise.allSettled(
    venueLeagues.map(sl => {
      const p = kalshiBoard(sl).catch(() => new Map());
      VENUE_LEAGUES.set(sl, p);
      return p;
    })
  );
  // CATALOG_V1 §1 — the second book is paid, so it is warmed once per league in the same
  // bounded pre-pass as the free venue board (invariant N3).
  const priced = [...new Set(toEnrich.map(e => e.league))].filter(sl => ODDS_SPORTS[sl] && keyed("oddsApi")).slice(0, SECOND_BOOK_CAP);
  await Promise.allSettled(
    priced.map(sl => {
      const p = secondBookBoard(sl).catch(() => new Map());
      SECOND_BOOK_LEAGUES.set(sl, p);
      return p;
    })
  );
  const newsLeagues = new Map();
  for (const e of toEnrich) {
    const l = LEAGUE_BY_SLUG.get(e.league);
    if (l?.slug) newsLeagues.set(l.slug, l);
    if (newsLeagues.size >= NEWS_CAP) break;
  }
  await Promise.allSettled([...newsLeagues.values()].map(l => newsFor(l)));
  try {
    await Promise.allSettled(toEnrich.map(enrichEvent));
  } finally {
    BUDGET.phase = null;
    BUDGET.phaseLeft = null;
  }

  for (const ev of events) predict(ev);

  // CATALOG_V1 §9 — grade only final games that actually carry props (invariant N4).
  const toSettle = events
    .filter(e => e.props && e.status?.state === "post" && e.upstream?.eventId)
    .slice(0, SETTLE_CAP);
  if (toSettle.length && budgetLeft() > 0) {
    BUDGET.phase = "settle";
    BUDGET.phaseLeft = CFG.BUDGET_SETTLE;
    try {
      await Promise.allSettled(toSettle.map(ev => withDeadline(settleEvent(ev), 6000, null)));
    } finally {
      BUDGET.phase = null;
      BUDGET.phaseLeft = null;
    }
  }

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

function enforceStartTimeCutoffOnItems(items, now = Date.now()) {
  if (!Array.isArray(items)) return [];
  return items.map(ev => {
    if (!isExpiredForPregameWorker(ev, now)) return ev;
    const nextStatus =
      ev.status?.state === "pre"
        ? { ...ev.status, state: "in", detail: "LIVE / EXPIRED (cutoff reached)" }
        : ev.status;
    let nextMarkets = ev.markets;
    if (ev.markets && typeof ev.markets === "object") {
      nextMarkets = {};
      for (const [k, m] of Object.entries(ev.markets)) {
        nextMarkets[k] = m ? { ...m, verdict: "pass", stake_units: 0 } : m;
      }
    }
    return {
      ...ev,
      status: nextStatus,
      ...(nextMarkets ? { markets: nextMarkets } : {}),
      prediction: ev.prediction
        ? {
            ...ev.prediction,
            verdict: "pass",
            stakeUnits: 0,
          }
        : ev.prediction,
    };
  });
}

async function getFeed(params) {
  const key = FEED_CACHE_KEY(params);
  const r = await cached(key, CFG.TTL.feed, () => assemble(params));
  // Enforce hard 60s start-time cutoff even on cached responses (prevents 120s/600s TTL leakage)
  if (r?.value?.items) {
    let items = enforceStartTimeCutoffOnItems(r.value.items, Date.now());
    if (params?.verdict) {
      items = items.filter(ev => ev.prediction?.verdict === params.verdict);
    }
    r.value = {
      ...r.value,
      items,
    };
  }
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
        // invariant N6 — new namespaced elements only; old readers ignore unknown tags
        ev.props?.settlement
          ? `<bets:settlement state="${esc(ev.props.settlement.state)}" authority="${esc(ev.props.settlement.authority || "")}"/>`
          : "",
        // CATALOG_V1 §3 — one element per market family; the family is the attribute,
        // so adding a family never renames an existing element (invariant N6).
        PROP_BUCKETS.flatMap(family =>
          (ev.props?.[family] || []).slice(0, 6).map(
            pr =>
              `<bets:prop market="${family}" player="${esc(pr.player)}"${pr.line != null ? ` line="${esc(pr.line)}"` : ""} price="${esc(pr.american ?? "")}" book="${esc(pr.book)}" settlement="${esc(pr.settlement)}"${pr.result ? ` result="${esc(pr.result)}"` : ""}/>`
          )
        ).join(""),
        // CATALOG_V1 §6 — second prediction venue, additive attribute-only element (N6)
        ev.context?.venue
          ? `<bets:venueQuote source="${esc(ev.context.venue.venue)}" ticker="${esc(ev.context.venue.ticker)}" home="${round(
              ev.context.venue.home * 100,
              1
            )}" away="${round(ev.context.venue.away * 100, 1)}" spread="${round((ev.context.venue.spread || 0) * 100, 1)}"/>
          `
          : "",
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
    event_id: ev.event_id || ev.id,
    domain: ev.domain,
    domainLabel: DOMAIN_BY_KEY.get(ev.domain)?.label || ev.domain,
    sport: ev.sport,
    league: ev.league,
    leagueName: ev.leagueName,
    region: ev.region,
    name: ev.name,
    neutralSite: Boolean(ev.neutralSite),
    venueName: ev.venueName || formatVenueNameWorker(ev.venue),
    start: new Date(ev.startTs || Date.now()).toISOString(),
    startTs: ev.startTs,
    venue: ev.venue,
    status: ev.status,
    home: ev.home,
    away: ev.away,
    odds: ev.odds,
    headline: ev.headline,
    context: {
      news: ev.context.news.slice(0, 8),
      injuries: ev.context.injuries.slice(0, 8),
      weather: ev.context.weather,
      marketMeta: ev.context.marketMeta || null,
      intel: ev.context.intel || null,
      // invariant N7 — settlement conflicts surface here, never silently resolved
      disputes: ev.context.disputes || [],
      // CATALOG_V1 §6 — second prediction venue quote, null when no series matched
      venue: ev.context.venue || null,
    },
    // CATALOG_V1 §3 — additive; absent on every non-FanDuel fixture (invariant N1)
    props: ev.props || null,
    selected_pick: ev.selected_pick || null,
    markets: ev.markets || null,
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
      <a class="iconbtn" href="/chat" title="Ask the calibrated desk">Chat</a>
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
  { id: "kalshi", name: "Kalshi Trade API (read)", role: "market", tier: 1, base: KALSHI_BASE, license: "Public", covers: "Real-money prediction venue, second price for the same matchup", docs: "https://docs.kalshi.com", note: "CATALOG_V1 §6; api.elections.kalshi.com [unverified uptime]" },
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
<nav><a href="/">← feed</a><a href="/chat">chat desk</a><a href="/api/health">health JSON</a><a href="/api/sources">sources JSON</a><a href="/api/domains">domains JSON</a></nav>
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
  const contextFeedKeys = ["tsdb", "intel", "gozaddy"];
  const degradedContextFeeds = contextFeedKeys.filter(k => {
    const st = health[k]?.state;
    return st === "open" || st === "failing";
  });
  return {
    ok: open < 3,
    version: VERSION,
    engine: CFG.SITE,
    ts: new Date().toISOString(),
    status: open === 0 ? "nominal" : open < 3 ? "degraded" : "impaired",
    domains: DOMAINS.length,
    leagues: ALL_LEAGUES.length,
    warmCacheKeys: MEM.size,
    contextCircuitOpen: degradedContextFeeds.length > 0,
    degradedContextFeeds,
    // invariant N9 — presence only; the values never leave the worker
    keys: Object.fromEntries(Object.keys(KEYS).map(k => [k, keyed(k)])),
    subrequests: {
      ceiling: BUDGET.ceiling,
      used: BUDGET.used,
      left: budgetLeft(),
      peak: BUDGET.peak,
      exhausted: BUDGET.exhausted,
      phase: BUDGET.phase,
      phaseLeft: BUDGET.phaseLeft,
      requests: BUDGET.requests,
      activeRequests: ACTIVE_REQUESTS,
    },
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
  const selectedType = ev.selected_pick?.market_type || p.market || "moneyline";
  const activeMarket = ev.markets?.[selectedType] || null;
  const isLineMarket = selectedType === "total" || selectedType === "spread";
  const edgeLabel = isLineMarket
    ? (activeMarket?.edge_pts != null ? `${activeMarket.edge_pts > 0 ? "+" : ""}${activeMarket.edge_pts} pts` : "n/a")
    : (activeMarket?.edge_pct != null ? `${activeMarket.edge_pct > 0 ? "+" : ""}${activeMarket.edge_pct}%` : "n/a");
  const scopedSignals = activeMarket?.signals || p.signals || [];
  const context = [
    `Fixture: ${ev.away.name} at ${ev.home.name} (${ev.leagueName}, ${ev.region}). Start ${fmtTime(ev.startTs)}. Status ${ev.status.detail}.`,
    `Active Market (${selectedType}): ${activeMarket?.verdict || p.verdict} on ${activeMarket?.selection || p.pickName} at ${activeMarket?.american || p.american || "no price"}, model prob ${pct(activeMarket?.model_prob ?? p.prob)}, de-vigged market prob ${activeMarket?.market_devigged_prob != null ? pct(activeMarket.market_devigged_prob) : "n/a"}, edge ${edgeLabel}, EV ${activeMarket?.ev_pct != null ? `${activeMarket.ev_pct > 0 ? "+" : ""}${activeMarket.ev_pct}%` : "n/a"}, confidence ${activeMarket?.confidence ?? p.confidence}/100.`,
    isLineMarket && activeMarket?.projected_value != null && activeMarket?.posted_line != null
      ? `Line comparison (${selectedType}): projected ${activeMarket.projected_value} vs posted ${activeMarket.posted_line}.`
      : "",
    `Market-scoped signals (${selectedType} ONLY): ${scopedSignals.map(s => `${s.label}=${s.prob != null ? pct(s.prob) : "n/a"} (${s.detail})`).join("; ")}.`,
    selectedType === "total" && ev.context.weather ? `Weather (scoring context): ${JSON.stringify(ev.context.weather)}.` : "",
    `Injuries: ${(ev.context.injuries || []).slice(0, 6).map(i => `${i.player}(${i.team}) ${i.status}`).join("; ") || "none published"}.`,
    selectedType !== "total" ? `Headlines: ${(ev.context.news || []).slice(0, 5).map(n => n.headline).join(" | ") || "none"}.` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const messages = [
    {
      role: "system",
      content:
        `You are a terse sports-trading desk analyst evaluating ONLY the ${selectedType} market. Never cite moneyline win probabilities when evaluating a total or spread, and never cite total projections when evaluating a moneyline. Give a second opinion in under 90 words: state whether you agree, name the single biggest risk, and give an adjusted probability. No emojis, no hedging boilerplate.`,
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
            const { value, stale } = await getFeed({ limit: 30 });
            const now = Date.now();
            const calibratedMovers = (value.items || [])
              .filter(i => !isExpiredForPregameWorker(i, now))
              .slice(0, 8)
              .map(i => {
                const c = calibrate(i);
                return {
                  id: i.id,
                  name: i.name,
                  league: i.league,
                  confidence: i.prediction.confidence,
                  pick: i.prediction.pickName,
                  prob: round(c.probCal, 3),
                  ev: c.evCal,
                  edge: c.edgeCal,
                  market: c.market,
                  american: c.american,
                  startTs: i.startTs ?? null,
                  verdict: c.actionable && c.refused.length === 0 ? "bet" : "pass",
                  auditedStatus: c.actionable && c.refused.length === 0 ? "qualifies" : "pass",
                  refusalGates: c.refused,
                };
              });
            send({
              event: "movers",
              data: {
                ts: now,
                stale,
                items: calibratedMovers,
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
  if (ORIGIN_PINNED) return ORIGIN_FALLBACK; // canonical origin wins over a proxy host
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
    if (env) ENV = env; // invariant N9 — secrets are optional and read, never required
    if (env?.ORIGIN) { ORIGIN_FALLBACK = String(env.ORIGIN).replace(/\/+$/, ""); ORIGIN_PINNED = true; } // same program, two deployments
    if (env?.SITE) CFG.SITE = String(env.SITE);
    beginRequest(); // invariant N3 — budget is scoped to one invocation
    const url = new URL(request.url);
    const origin = requestOrigin(url);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (!["GET", "HEAD", "POST"].includes(request.method) && url.pathname !== "/api/explain") {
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

      if (path === "/chat") return htmlResp(renderChatPage(origin));

      if (path === "/api/chat") return handleChat(request, url, origin);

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

      // CATALOG_V1 §9 — offline backtest. No upstream call: fixtures in, predictions out.
      if (path === "/api/replay") {
        const named = url.searchParams.get("fixture");
        const grade = url.searchParams.get("grade") === "1" && BUDGET.used < BUDGET.ceiling - 4; // invariant N3 — never starve context
        if (request.method === "POST") {
          const body = await request.json().catch(() => null);
          if (!body) return json({ ok: false, error: "invalid-json-body", shape: { league: "nfl", events: [] } }, 400);
          const graded = grade ? await gradeReplayRows(body.events || []) : null;
          const run = replayRun(body);
          if (graded) run.grading = graded;
          return json(run, run.ok ? 200 : 400, { "cache-control": "no-store" });
        }
        if (!named) return json({ ok: false, error: "fixture-required", available: Object.keys(REPLAY_FIXTURES), usage: "GET /api/replay?fixture=<name> or POST a fixture body" }, 400);
        // named fixtures are embedded constants, so grading mutates a structural clone
        const fixture = grade ? structuredClone(REPLAY_FIXTURES[named]) : null;
        const graded = fixture ? await gradeReplayRows(fixture.events || []) : null;
        const run = replayRun(fixture || named);
        if (graded) run.grading = graded;
        return json(run, run.ok ? 200 : 404, { "cache-control": "no-store" });
      }
      if (path === "/api/sgp") {
        const eventId = url.searchParams.get("event");
        const legsParam = url.searchParams.get("legs") || "";
        if (!eventId || !legsParam) {
          return json({ ok: false, error: "event-and-legs-required", usage: "/api/sgp?event=<id>&legs=attd:Player,passYdsAlt:Player" }, 400);
        }
        const specs = legsParam.split(",").map(x => x.trim()).filter(Boolean).slice(0, 8); // invariant N3 — bounded legs
        const domain = url.searchParams.get("domain") || "nfl";
        const { value } = await cached(`sgp:${domain}:${eventId}:${specs.join("|")}:v1`, CFG.TTL.events, async () => {
          const feed = await getFeed({ ...params, domain, limit: 120 });
          const ev = (feed.value.items || []).find(i => i.id === eventId);
          return ev ? buildSgp(ev, specs) : { ok: false, error: "event-not-found", eventId };
        });
        return json(value, value.error ? 404 : 200, { "cache-control": "public, max-age=120" });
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
    } finally {
      endRequest();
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

// ============================================================================
// CHAT DESK — /api/chat consumption protocol (see predictions_spec §4–§10)
// ============================================================================
// Every number the chat desk quotes goes through the spec's calibration layer:
// shrink toward the de-vigged market, gate on single-book edge width, refuse on
// thin data / internal conflict / no live price. Pipelines: pick a best bet,
// build a bounded parlay, or answer a free-form question with citations.

const CAL = {
  // Shrinkage is market-specific: a win-probability ensemble can be trusted further
  // from the price than a heuristic total that has no scoring-rate feed behind it.
  LAMBDA_BY_MARKET: {
    moneyline: { fanduel: 0.55, espn: 0.45, none: 0.3 },
    "1x2": { fanduel: 0.5, espn: 0.4, none: 0.28 },
    draw_no_bet: { fanduel: 0.5, espn: 0.4, none: 0.28 },
    spread: { fanduel: 0.45, espn: 0.35, none: 0.25 },
    total: { fanduel: 0.3, espn: 0.25, none: 0.2 },
  },
  MODEL_TEMP: 1.02, // calibrated standalone out-of-sample temperature scaling (Item 5)
  MAX_PLAUSIBLE_EDGE: 0.085, // >8.5 pts calibrated edge -> palp/model-error flag
  MAX_PLAUSIBLE_EV: 0.12, // >12% calibrated EV on the main line -> refuse/flag
  LAMBDA: { fanduel: 0.75, espn: 0.6, none: 0.4 },
  EDGE_GATE: { fanduel: 0.025, espn: 0.035 },
  MIN_DATA_QUALITY: 0.80,
  PARLAY_HAIRCUT: 0.03,
  PARLAY_MARGIN: 0.96,
  PARLAY_KELLY: 0.15,
  PARLAY_MAX_UNITS: 2,
  MIN_CONFIDENCE: 45,
  MAX_BRIEF: 14,
};

const DOMAIN_WORDS = {
  nfl: /\bnfl\b|football sunday|monday night|thursday night/i,
  ncaaf: /college football|ncaaf|cfb/i,
  nba: /\bnba\b|basketball/i,
  ncaab: /college basketball|ncaab|cbb/i,
  wnba: /\bwnba\b/i,
  mlb: /\bmlb\b|baseball/i,
  nhl: /\bnhl\b|hockey/i,
  soccer: /\bsoccer\b|\bepl\b|premier league|champions league|europa league|la liga|serie a|bundesliga|ligue 1|\bmls\b|world cup/i,
  mma: /\bufc\b|\bmma\b|mixed martial/i,
  boxing: /\bboxing\b|\bboxer\b/i,
  tennis: /\btennis\b|\batp\b|\bwta\b/i,
  motorsport: /\bf1\b|formula 1|nascar|motogp/i,
  cricket: /\bcricket\b|\bipl\b|\bt20\b/i,
  rugby: /\brugby\b/i,
  afl: /\bafl\b|aussie rules/i,
  markets: /polymarket|prediction market|bitcoin|crypto|election|fed |rate cut/i,
  world: /geopolitic|world event|conflict|election result/i,
};

const americanToDecimal = a => americanToDec(a);

function calibrate(ev) {
  const p = ev.prediction;
  const source = ev.odds?.source === "fanduel" ? "fanduel" : ev.odds?.source === "espn" ? "espn" : null;
  const rawMarket = String(p.market || "").trim().toLowerCase();
  const isOverUnderMisclassified =
    ev.domain !== "markets" &&
    ev.domain !== "world" &&
    (rawMarket === "market" || /^(totals?|over[/_ -]?under|o\/u|game_total|total_points)$/i.test(rawMarket)) &&
    (p.pick === "over" || p.pick === "under" || /\b(over|under|o\/u|total)\b/i.test(String(p.pickName || "")) || /^(totals?|over[/_ -]?under|o\/u|game_total|total_points)$/i.test(rawMarket));
  const normalizedMarket = isOverUnderMisclassified ? "total" : rawMarket || p.market;
  const isThreeWayTarget = normalizedMarket === "1x2" || (normalizedMarket === "moneyline" && (ev.domain === "soccer" || ev.odds?.drawMl != null));
  const marketKey = isThreeWayTarget ? "1x2" : normalizedMarket;
  const lambda = CAL.LAMBDA_BY_MARKET[marketKey]?.[source || "none"] ?? CAL.LAMBDA[source || "none"];
  const implied = p.impliedProb ?? null;
  const decimal = p.price != null ? americanToDecimal(p.price) : null;
  const breakEven = decimal && decimal > 1 ? 1 / decimal : null;

  // Hard sanity check: devig_prob MUST be strictly below break-even on a positive-vig book
  const devigInvalid =
    (isThreeWayTarget && ev.odds?.drawMl == null) ||
    (implied != null && breakEven != null && implied >= breakEven - 1e-6);

  // Step 1: Standalone out-of-sample temperature calibration
  const rawThreeWay = ev.markets?.["1x2"]?.three_way_probs || null;
  let tempCalProb = tempScaleProbWorker(p.prob, CAL.MODEL_TEMP);
  let modelSpaceInvalid = false;
  if (isThreeWayTarget) {
    if (
      rawThreeWay &&
      Math.abs(rawThreeWay.home + rawThreeWay.draw + rawThreeWay.away - 1) <= 0.005
    ) {
      const [ch, cd, ca] = tempScaleThreeWayWorker([rawThreeWay.home, rawThreeWay.draw, rawThreeWay.away], CAL.MODEL_TEMP);
      tempCalProb = p.pick === "home" ? ch : p.pick === "draw" ? cd : ca;
    } else {
      modelSpaceInvalid = true;
    }
  }

  // Step 2: Log-odds pooling ONLY after verified matched probability space & devig < BE
  const probCal =
    implied != null && !devigInvalid && !modelSpaceInvalid
      ? blendLogOddsWorker(tempCalProb, implied, lambda)
      : tempCalProb;
  const evCal = decimal && !devigInvalid && !modelSpaceInvalid ? probCal * (decimal - 1) - (1 - probCal) : null;
  const edgeCal = implied != null && !devigInvalid ? probCal - implied : null;

  // Totals are not a side question: compare over/under and count only total-scoped
  // voters. Side signals, and the ML-shaped modelHomeProb, must not grade them.
  const isTotal = marketKey === "total" || marketKey === "team_total";
  const pickSide = isTotal ? p.pick : p.pick || (p.modelHomeProb >= 0.5 ? "home" : "away");
  const nonMarket = (p.signals || []).filter(s => s.key !== "market" && s.prob != null && (!isTotal || s.scope === "total" || s.scope === "team_total"));
  const aligned = nonMarket.filter(s => s.agree === pickSide).length;
  const dissent = isTotal ? nonMarket.filter(s => s.agree && s.agree !== pickSide).length : p.conflicts || nonMarket.filter(s => s.agree && s.agree !== pickSide).length;
  const netAgreement = nonMarket.length ? round((aligned - dissent) / nonMarket.length, 2) : null;

  const signCheck = checkSpreadMoneylineSignSanityWorker({
    homeMl: ev.odds?.homeMl,
    awayMl: ev.odds?.awayMl,
    homeSpread: ev.odds?.spread,
    homeTeam: ev.home?.name,
    awayTeam: ev.away?.name,
  });

  const refused = [];
  if (ev.odds?.signMismatch || !signCheck.ok) refused.push("sign-mismatch");
  if (devigInvalid) refused.push("devig-invariant-violation");
  if (modelSpaceInvalid) refused.push("model-space-mismatch");
  if (evCal != null && evCal > 0 && edgeCal != null && edgeCal <= 0) refused.push("devig-invariant-violation");
  if (!source) refused.push("model-only");
  if ((p.dataQuality ?? 0) < CAL.MIN_DATA_QUALITY) refused.push("thin-data");
  if (isTotal && nonMarket.length === 0) refused.push("no-total-signals");
  if (dissent > aligned) refused.push("internal-conflict");
  if (evCal != null && evCal <= 0) refused.push("negative-ev");
  if (source && (edgeCal ?? -1) < CAL.EDGE_GATE[source]) refused.push("weak-edge");
  if ((edgeCal != null && edgeCal > CAL.MAX_PLAUSIBLE_EDGE) || (evCal != null && evCal > CAL.MAX_PLAUSIBLE_EV)) {
    refused.push("palp-or-model-outlier");
  }
  if (isExpiredForPregameWorker(ev)) refused.push("live-or-expired");
  if (sourceHealth().fanduel?.state === "open") refused.push("market-circuit-open");

  return {
    id: ev.id,
    name: ev.name,
    league: ev.leagueName,
    startTs: ev.startTs,
    pick: p.pickName,
    market: marketKey,
    line: p.line,
    american: p.american,
    decimal: decimal ? round(decimal, 3) : null,
    prob: round(p.prob, 3),
    probCal: round(probCal, 3),
    impliedProb: implied != null && !devigInvalid ? round(implied, 3) : null,
    edgeCal: edgeCal != null ? round(edgeCal, 4) : null,
    ev: p.ev,
    evCal: evCal != null ? round(evCal, 4) : null,
    confidence: p.confidence,
    band: p.band,
    verdict: refused.length === 0 ? p.verdict : "pass",
    stakeUnits: refused.length === 0 ? p.stakeUnits : 0,
    dataQuality: p.dataQuality,
    aligned,
    dissent,
    netAgreement,
    source: source || "model",
    riskAdjusted: evCal != null ? round(evCal * (p.dataQuality ?? 0.5), 4) : -1,
    refused,
    actionable: refused.length === 0,
  };
}

function parseIntent(message, url) {
  const text = String(message || "");
  const lower = text.toLowerCase();
  let domain = null;
  for (const [key, re] of Object.entries(DOMAIN_WORDS)) if (re.test(text)) { domain = key; break; }
  const wanted = url.searchParams.get("domain");
  if (wanted && DOMAIN_BY_KEY.has(wanted)) domain = wanted;

  const leagueParam = url.searchParams.get("league");
  const league = leagueParam && LEAGUE_BY_SLUG.has(leagueParam) ? leagueParam : null;
  if (league) domain = LEAGUE_BY_SLUG.get(league).domain;

  const legMatch = lower.match(/(\d)\s*[- ]?\s*(?:leg|legs|team|game)/);
  const parlay = /\bparlay|\baccumulator|\bacca\b|same game parlay|\bsgp\b|\bmulti\b/.test(lower) || Boolean(legMatch);
  const legs = legMatch ? clamp(parseInt(legMatch[1], 10), 2, 6) : 3;

  const mode = /best bet|top pick|banker|what should i bet/.test(lower) ? "best" : parlay ? "parlay" : "qa";

  const now = Date.now();
  const window = /\btomorrow\b/.test(lower) ? [now, now + 40 * 36e5] : /\btoday\b|tonight/.test(lower) ? [now, now + 24 * 36e5] : [now - 3 * 36e5, now + 12 * 864e5];

  return {
    message: text.slice(0, 1200),
    domain,
    league,
    mode,
    legs,
    minConfidence: clampInt(url.searchParams.get("minConfidence"), 0, 100, CAL.MIN_CONFIDENCE),
    from: window[0],
    to: window[1],
    propAsked: /player prop|prop bet|points|rebounds|assists|strikeouts|touchdowns|anytime/i.test(text),
    bankroll: clampInt(url.searchParams.get("bankroll"), 10, 1e7, 0),
    parlayAsked: parlay,
  };
}

const sliceRows = (items, from, to) =>
  items
    .filter(ev => ev.startTs >= from && ev.startTs <= to && ev.status?.state !== "post")
    .map(ev => ({ ev, cal: calibrate(ev) }))
    .sort((a, b) => b.cal.riskAdjusted - a.cal.riskAdjusted);

async function briefRows(intent) {
  const wide = [Date.now() - 6 * 36e5, Date.now() + 96 * 36e5];
  const load = async (minConfidence, domain, league) => {
    const r = await getFeed({ domain, league, minConfidence, limit: CFG.MAX_LIMIT });
    let rows = sliceRows(r.value.items || [], intent.from, intent.to);
    if (rows.length < 3) rows = sliceRows(r.value.items || [], wide[0], wide[1]);
    return { rows, stale: r.stale, failedDomains: r.value.failedDomains || [] };
  };

  let feed = await load(intent.minConfidence, intent.domain, intent.league);
  let domainFallback = false;
  let confidenceRelaxed = false;

  if (feed.rows.length < 2 && (intent.domain || intent.league)) {
    const wider = await load(intent.minConfidence, null, null);
    feed = { rows: wider.rows, stale: wider.stale || feed.stale, failedDomains: wider.failedDomains };
    domainFallback = true;
  }
  if (feed.rows.length === 0 && intent.minConfidence > 0) {
    const relaxed = await load(0, domainFallback ? null : intent.domain, domainFallback ? null : intent.league);
    feed = { rows: relaxed.rows, stale: relaxed.stale || feed.stale, failedDomains: relaxed.failedDomains };
    confidenceRelaxed = true;
  }

  return { ...feed, domainFallback, confidenceRelaxed };
}

function lineOf(c) {
  return `${c.pick}${c.line != null ? " " + c.line : ""}`;
}

function briefText(rows, limit = CAL.MAX_BRIEF) {
  const block = rows
    .slice(0, limit)
    .map(({ ev, cal }, i) => {
      const bits = [
        `[${i + 1}] id=${cal.id} · ${ev.away.name} @ ${ev.home.name} · ${cal.league} · starts ${fmtTime(cal.startTs)}`,
        `pick ${lineOf(cal)}${cal.american ? ` @ ${cal.american}` : " (no price)"} · model ${pct(cal.prob)} → calibrated ${pct(cal.probCal)} · implied ${cal.impliedProb != null ? pct(cal.impliedProb) : "n/a"} · edge ${cal.edgeCal != null ? round(cal.edgeCal * 100, 1) : "n/a"} pts · EV_cal ${cal.evCal != null ? round(cal.evCal * 100, 1) + "%" : "n/a"} · confidence ${cal.confidence}/100 (${cal.band}, strength-of-signal) · quality ${pct(cal.dataQuality)} · agree ${cal.aligned}/disagree ${cal.dissent} · market source ${cal.source}`,
        `why: ${ev.prediction.reasoning.slice(0, 2).join(" ")}`,
        `risks: ${[
          ...(ev.context.injuries || []).slice(0, 2).map(x => `${x.player} ${x.status}`),
          ev.context.weather ? `weather ${WX_LABELS[ev.context.weather.code] || "conditions"} ${round(ev.context.weather.tempC)}C/${round(ev.context.weather.windKph)}kph` : "",
          cal.refused.length ? `gates: ${cal.refused.join(", ")}` : "",
        ].filter(Boolean).join("; ") || "none flagged"}`,
      ];
      return bits.join("\n");
    });
  const live = rows.slice(0, limit).map((r, i) => ({ i, ok: r.cal.actionable })).filter(x => x.ok).map(x => block[x.i]);
  const gated = rows.slice(0, limit).map((r, i) => ({ i, ok: r.cal.actionable })).filter(x => !x.ok).map(x => block[x.i]);
  return [`QUALIFYING (${live.length}):`, live.join("\n\n") || "none", "", `GATED — context only, never actionable (${gated.length}):`, gated.join("\n\n") || "none"].join("\n");
}

function buildParlay(rows, wanted) {
  const want = clamp(wanted, 2, 6);
  const pool = rows.filter(r => r.cal.actionable && r.cal.verdict === "bet");
  const seen = new Set();
  const legs = [];
  for (const r of pool) {
    if (legs.length >= want) break;
    if (seen.has(r.cal.id)) continue;
    seen.add(r.cal.id);
    legs.push(r);
  }
  for (const r of pool) {
    if (legs.length >= want) break;
    if (!legs.includes(r)) legs.push(r);
  }
  if (legs.length < 2) {
    return { legs, ok: false, why: `only ${legs.length} qualifying leg${legs.length === 1 ? "" : "s"} passed the gates` };
  }

  const groups = new Map();
  for (const l of legs) groups.set(l.cal.id, (groups.get(l.cal.id) || 0) + 1);
  const sameGame = [...groups.values()].some(n => n > 1);
  const correlation = sameGame
    ? "same-game legs present — true correlation is positive, so the product overstates joint probability; treat the price as a floor"
    : "cross-game — independence assumed, haircut applied";

  const joint = legs.reduce((acc, l) => acc * l.cal.probCal, 1) * (1 - CAL.PARLAY_HAIRCUT * legs.length);
  const parlayDecimal = legs.reduce((acc, l) => acc * l.cal.decimal, 1) * CAL.PARLAY_MARGIN;
  const evParlay = joint * (parlayDecimal - 1) - (1 - joint);
  const kelly = ((joint * (parlayDecimal - 1) - (1 - joint)) / (parlayDecimal - 1)) * CAL.PARLAY_KELLY;
  const stake = evParlay > 0 ? round(clamp(kelly * 100, 0.1, CAL.PARLAY_MAX_UNITS), 1) : 0;

  return {
    legs,
    ok: evParlay > 0 && legs.length >= 2,
    joint: round(joint, 4),
    parlayDecimal: round(parlayDecimal, 3),
    parlayAmerican: Math.round(parlayDecimal >= 2 ? (parlayDecimal - 1) * 100 : -100 / (parlayDecimal - 1)),
    evParlay: round(evParlay, 4),
    stake,
    correlation,
    sameGame,
    why: evParlay > 0 ? "joint EV positive after correlation haircut and parlay margin" : "joint EV negative after haircut and parlay pricing margin",
  };
}

function legLine(c) {
  return `${lineOf(c)} @ ${c.american || "n/a"} (calibrated ${pct(c.probCal)}, EV_cal ${round((c.evCal || 0) * 100, 1)}%)`;
}

function composeLocal(rows, parlay, intent, meta) {
  const out = [];
  if (parlay && parlay.legs.length) {
    const money = (u) => (intent.bankroll ? ` (${round(u * intent.bankroll * 0.01, 2)} of ${intent.bankroll})` : "");
    out.push(
      parlay.ok
        ? `**Parlay (${parlay.legs.length} legs)** — joint ${pct(parlay.joint)} at ${parlay.parlayAmerican > 0 ? "+" : ""}${parlay.parlayAmerican}, EV ${round(parlay.evParlay * 100, 1)}%, stake ${parlay.stake}u${money(parlay.stake)}.`
        : `**No qualifying parlay** — ${parlay.why}.`
    );
    parlay.legs.forEach((l, i) => out.push(`${i + 1}. ${l.cal.name} — ${legLine(l.cal)}`));
    out.push(`Correlation: ${parlay.correlation}. Sized at 0.15 Kelly, capped ${CAL.PARLAY_MAX_UNITS}u.`);
  }

  const best = rows.filter(r => r.cal.actionable)[0];
  if (!parlay || !parlay.ok) {
    if (best) {
      out.push(`**Top single:** ${best.cal.name} — ${legLine(best.cal)} · confidence ${best.cal.confidence}/100 (${best.cal.band}, strength-of-signal, not a probability) · quality ${pct(best.cal.dataQuality)}.`);
      out.push(`Why: ${best.ev.prediction.reasoning.slice(0, 2).join(" ")}`);
      out.push(`Runner-up: ${(() => {
        const r = rows.filter(x => x.cal.actionable)[1];
        return r ? `${r.cal.name} (${lineOf(r.cal)}, EV_cal ${round((r.cal.evCal || 0) * 100, 1)}%)` : "none passed the gates";
      })()}.`);
    } else {
      const near = rows[0];
      out.push(`**No actionable bet this window.** ${near ? `Closest: ${near.cal.name} — ${near.cal.refused.join(", ")}.` : "No fixtures matched."}`);
    }
  }

  if (intent.propAsked) {
    out.push("Note: player props are agent-side estimates — the worker models moneyline, spread and total only. Prop numbers below are derived, not worker output.");
  }
  if (meta.stale) out.push("Feed is served from stale cache this cycle.");
  if (meta.domainFallback) out.push("Requested domain had fewer than 2 upcoming fixtures — this is the wider board.");
  if (meta.confidenceRelaxed) out.push("Nothing cleared the confidence floor; it was relaxed to 0.");
  if (meta.failedDomains.length) out.push(`Degraded desks: ${meta.failedDomains.join(", ")}.`);
  out.push("Probabilities are shrunk toward the de-vigged market; edge is measured on a single-book de-vig, not sharp consensus. Not financial advice.");
  return out.join("\n\n");
}

async function composeAi(rows, parlay, intent, meta) {
  const system = [
    "You are the Bets Engine trading desk. Answer from the briefing only — never invent fixtures, prices or probabilities.",
    "Rules you must obey:",
    "1. `probCal` is the model probability already shrunk toward the de-vigged market (lambda: fanduel .75, espn .6, none .4). Quote probCal, never the raw model prob, for any stake or EV claim.",
    "2. `confidence` is strength-of-signal, NOT a probability. Label it as such if you cite it.",
    "3. Edge is measured against a single-book de-vig; require |edge| >= 0.025 (fanduel) or 0.035 (ESPN-only). Anything under is a lean at best.",
    "4. Hard refusals: `gates:` list non-empty (model-only, thin-data, internal-conflict, negative-ev, weak-edge, already-started, market-circuit-open) => not actionable; say what failed.",
    "5. Parlays: cross-game legs may be multiplied with a 2-5% haircut; same-game legs are a bound, not an estimate, and you must say which direction the bias runs. Size parlays at 0.15 Kelly, max 2u, and pass if EV_parlay <= 0.",
    "6. The worker has no player-prop model. Any prop leg must be labelled agent-side, built minutes-first with recency-weighted rates and a count distribution.",
    "7. Odds move; markets cache 600s. Always state the quote is indicative.",
    "8. If nothing passes, say so plainly and name the best near-miss and its gates — do not manufacture a bet.",
    "9. The briefing is split: QUALIFYING entries passed every gate, GATED entries did not. Only QUALIFYING legs may go in a parlay. Bracketed numbers are stable briefing indexes; use them exactly as given when citing.",
    "Format: under 200 words, terse desk voice, no emojis. Give pick, price, calibrated probability, de-vigged implied, calibrated edge, EV, confidence band (labelled as strength-of-signal), stake in units, and the top risks. No financial-advice boilerplate beyond one closing line.",
  ].join(" ");

  const legIdx = parlay?.legs?.length
    ? `Parlay legs in order (all QUALIFYING): ${parlay.legs.map((l, i) => `${i + 1}) [${rows.findIndex(r => r.cal.id === l.cal.id) + 1}] ${l.cal.name} — ${lineOf(l.cal)} @ ${l.cal.american}`).join(" · ")}`
    : "";

  const brief = [
    `Question: ${intent.message}`,
    `Mode: ${intent.mode}${intent.parlayAsked ? ` (${intent.legs} legs requested)` : ""} · window ${new Date(intent.from).toISOString()} → ${new Date(intent.to).toISOString()} · min confidence ${intent.minConfidence}`,
    meta.stale ? "Feed: STALE CACHE" : "Feed: live this cycle",
    meta.failedDomains.length ? `Degraded desks: ${meta.failedDomains.join(", ")}` : "All desks responding",
    meta.domainFallback ? `Requested domain had fewer than 2 upcoming fixtures — briefing is the wider board.` : "",
    meta.confidenceRelaxed ? `No fixture met the confidence floor of ${intent.minConfidence} — floor relaxed to 0, thin signals included.` : "",
    legIdx,
    parlay && parlay.legs.length ? `Pre-computed parlay: ${parlay.ok ? "QUALIFIES" : "DOES NOT QUALIFY"} (${parlay.why}); joint ${parlay.joint}, price ${parlay.parlayAmerican}, EV ${parlay.evParlay}, stake ${parlay.stake}u; ${parlay.correlation}` : "No pre-computed parlay",
    "Briefing:",
    briefText(rows) || "No fixtures in window.",
  ].join("\n");

  const content = await gozaddyChat(
    [
      { role: "system", content: system },
      { role: "user", content: brief },
    ],
    420
  );
  return content;
}

function chatPayload(rows, parlay, intent, meta, answer, mode) {
  return {
    ok: true,
    mode,
    answer,
    intent: { domain: intent.domain, league: intent.league, mode: intent.mode, legs: intent.parlayAsked ? intent.legs : null, window: { from: new Date(intent.from).toISOString(), to: new Date(intent.to).toISOString() } },
    bankroll: intent.bankroll || null,
    unit: intent.bankroll ? round(intent.bankroll * 0.01, 2) : null,
    legs: (parlay?.legs || []).map(l => ({ ...l.cal, price: l.cal.american, stakeCurrency: intent.bankroll ? round((l.cal.stakeUnits || 0) * intent.bankroll * 0.01, 2) : null })),
    parlay: parlay
      ? { ok: parlay.ok, joint: parlay.joint, price: parlay.parlayAmerican, ev: parlay.evParlay, stake: parlay.stake, stakeCurrency: intent.bankroll ? round(parlay.stake * intent.bankroll * 0.01, 2) : null, correlation: parlay.correlation, sameGame: parlay.sameGame, why: parlay.why }
      : null,
    candidates: rows.slice(0, 8).map(r => ({
      id: r.cal.id,
      name: r.cal.name,
      pick: lineOf(r.cal),
      american: r.cal.american,
      probCal: r.cal.probCal,
      impliedProb: r.cal.impliedProb,
      edgeCal: r.cal.edgeCal,
      evCal: r.cal.evCal,
      confidence: r.cal.confidence,
      band: r.cal.band,
      dataQuality: r.cal.dataQuality,
      actionable: r.cal.actionable,
      gates: r.cal.refused,
      event: `/api/event/${r.cal.id}`,
    })),
    health: { stale: Boolean(meta.stale), failedDomains: meta.failedDomains, domainFallback: Boolean(meta.domainFallback), confidenceRelaxed: Boolean(meta.confidenceRelaxed), marketCircuit: sourceHealth().fanduel?.state || "idle" },
    disclosures: [
      "probCal shrinks the model toward the de-vigged market; the de-vig is single-book, not sharp consensus.",
      "confidence is strength-of-signal, not a hit rate.",
      "Player props are agent-side estimates; the worker models moneyline, spread and total only.",
      "Odds are indicative (markets cache 600s). Not financial advice.",
    ],
    ts: Date.now(),
  };
}

async function handleChat(request, url, origin) {
  let body = {};
  if (request.method === "POST") {
    const raw = await request.text();
    if (raw.length > 20000) return json({ ok: false, error: "body-too-large" }, 413);
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      return json({ ok: false, error: "bad-json" }, 400);
    }
  }

  const message = String(body.message ?? body.q ?? url.searchParams.get("q") ?? "").trim();
  if (!message) return json({ ok: false, error: "message-required", hint: "POST {message} or GET /api/chat?q=" }, 400);

  const intent = parseIntent(message, url);
  if (body.domain && DOMAIN_BY_KEY.has(body.domain)) intent.domain = body.domain;
  if (body.mode === "parlay") intent.mode = "parlay";
  if (body.legs) intent.legs = clamp(parseInt(body.legs, 10) || 3, 2, 6);
  if (intent.mode === "parlay") intent.parlayAsked = true;
  if (body.bankroll) intent.bankroll = clampInt(body.bankroll, 10, 1e7, 0);

  const cacheKey = `chat:${hash32(`${intent.message}|${intent.domain}|${intent.legs}|${intent.mode}`)}`;
  const cachedAnswer = await cached(cacheKey, CFG.TTL.feed, async () => {
    const { rows, stale, failedDomains, domainFallback, confidenceRelaxed } = await briefRows(intent);
    const meta = { stale, failedDomains, domainFallback, confidenceRelaxed };
    const parlay = intent.parlayAsked || intent.mode === "parlay" ? buildParlay(rows.slice(0, CAL.MAX_BRIEF), intent.legs) : null;

    let answer = null;
    let used = "ai";
    try {
      answer = await composeAi(rows, parlay, intent, meta);
    } catch {}
    if (!answer) {
      answer = composeLocal(rows, parlay, intent, meta);
      used = "local";
    }
    return chatPayload(rows, parlay, intent, meta, answer, used);
  });

  return json({ ...cachedAnswer.value, cached: Boolean(cachedAnswer.cached), origin }, 200, { "cache-control": "public, max-age=60" });
}

const CHAT_SUGGESTIONS = [
  "Best bet of the day",
  "3-leg parlay tomorrow, cross-game only",
  "Anything in the NBA worth a lean?",
  "Build me an NFL moneyline + total 2-legger",
  "What's the model-only risk in tonight's NHL slate?",
];

function renderChatPage(origin) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Chat desk — ${esc(CFG.SITE)}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"/>
<meta name="description" content="Ask the prediction desk for a calibrated best bet or a bounded parlay."/>
<style>
  :root{--bg:#080a10;--panel:#0e131d;--panel2:#131a27;--fg:#e8edf5;--dim:#8b98ad;--dimmer:#5d6879;--line:#1d2635;--acc:#6ee7a0;--acc2:#7cc4ff;--warn:#f5b544;--bad:#f4708b}
  *{box-sizing:border-box}
  body{margin:0;background:linear-gradient(180deg,#070910,#0a0e16 42%,#070a10);color:var(--fg);font:15px/1.62 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Arial}
  a{color:var(--acc2);text-decoration:none}
  header{border-bottom:1px solid var(--line);background:rgba(9,12,18,.9);backdrop-filter:blur(9px);position:sticky;top:0;z-index:5}
  .wrap{max-width:900px;margin:0 auto;padding:0 16px}
  .bar{display:flex;align-items:center;gap:12px;padding:12px 0}
  .brand{font-weight:800;letter-spacing:.4px}
  .brand span{color:var(--acc)}
  .bar .spacer{flex:1}
  .pill{border:1px solid var(--line);border-radius:999px;padding:4px 11px;font-size:11.5px;color:var(--dim)}
  main{padding:22px 0 40px}
  .chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px}
  .chip{background:var(--panel);border:1px solid var(--line);border-radius:999px;padding:6px 12px;font-size:12px;color:var(--dim);cursor:pointer}
  .chip:hover{border-color:var(--acc);color:var(--fg)}
  #log{display:flex;flex-direction:column;gap:14px;min-height:120px}
  .msg{border:1px solid var(--line);border-radius:14px;padding:12px 14px;background:var(--panel);white-space:pre-wrap;word-break:break-word}
  .me{background:var(--panel2);border-color:#25314a;align-self:flex-end;max-width:88%}
  .ai{border-color:#1e2c24}
  .ai b{color:var(--acc)}
  .meta{color:var(--dimmer);font-size:11.5px;margin-top:8px}
  .legs{margin-top:10px;display:flex;flex-direction:column;gap:6px}
  .leg{background:var(--panel2);border:1px solid var(--line);border-radius:9px;padding:8px 10px;font-size:12.5px;display:flex;gap:8px;justify-content:space-between}
  .leg .bad{color:var(--bad)}
  .leg .ok{color:var(--acc)}
  .warnbox{border:1px solid #4a3a18;background:#1a1508;color:#f0d18a;border-radius:10px;padding:8px 11px;font-size:12.5px;margin-top:10px}
  form{position:sticky;bottom:0;background:linear-gradient(180deg,transparent,#080a10 40%);padding:14px 0 20px;display:flex;gap:9px}
  textarea{flex:1;min-height:52px;max-height:170px;resize:vertical;background:var(--panel);color:var(--fg);border:1px solid var(--line);border-radius:12px;padding:12px 13px;font:inherit}
  textarea:focus{outline:none;border-color:var(--acc)}
  button{border:0;border-radius:12px;padding:0 20px;font-weight:700;background:var(--acc);color:#04150c;cursor:pointer}
  button:disabled{opacity:.5;cursor:progress}
  .skel{height:13px;border-radius:6px;background:linear-gradient(90deg,#101725,#17202f,#101725);background-size:200% 100%;animation:sh 1.1s linear infinite;margin:7px 0}
  @keyframes sh{to{background-position:-200% 0}}
  footer{color:var(--dimmer);font-size:11.5px;border-top:1px solid var(--line);padding:14px 0 30px;margin-top:10px}
</style></head>
<body>
<header><div class="wrap bar">
  <div class="brand">Bets<span>Engine</span> · chat desk</div>
  <span class="spacer"></span>
  <a class="pill" href="/">feeds</a>
  <a class="pill" href="/rss">RSS</a>
  <a class="pill" href="/api/sources">provenance</a>
</div></header>
<main class="wrap">
  <div class="chips" id="chips">${CHAT_SUGGESTIONS.map(s => `<button class="chip" type="button">${esc(s)}</button>`).join("")}</div>
  <div id="log"><div class="msg ai">Ask for a best bet, a parlay, or a read on a slate. Every number comes back calibrated: model probabilities shrunk toward the de-vigged market, edge gated for single-book noise, and a plain refusal when nothing survives.<div class="meta">confidence is strength-of-signal, not a probability · player props are agent-side</div></div></div>
  <form id="f"><textarea id="q" placeholder="e.g. best bet in the NBA tonight, or a 2-leg NFL parlay" rows="2"></textarea><button id="send" type="submit">Ask</button></form>
  <footer>${esc(CFG.DISCLAIMER)} · <a href="/api/chat?q=best%20bet%20of%20the%20day">API</a> · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/responsible-gaming">Responsible Gaming</a> · <a href="mailto:support@dvkbets.com">Support</a> · <a href="mailto:affiliates@dvkbets.com">Affiliates</a></footer>
</main>
<script>
(function(){
  var log=document.getElementById("log"), q=document.getElementById("q"), send=document.getElementById("send"), f=document.getElementById("f");
  function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c];});}
  function pct(v){return v==null?"—":Math.round(v*100)+"%";}
  function add(cls,html){var d=document.createElement("div");d.className="msg "+cls;d.innerHTML=html;log.appendChild(d);d.scrollIntoView({block:"end",behavior:"smooth"});return d;}
  function md(t){return esc(t).replace(/\\*\\*([^*]+)\\*\\*/g,"<b>$1</b>").replace(/\\n/g,"<br/>");}
  document.getElementById("chips").addEventListener("click",function(e){if(e.target.tagName!=="BUTTON")return;q.value=e.target.textContent;ask();});
  f.addEventListener("submit",function(e){e.preventDefault();ask();});
  q.addEventListener("keydown",function(e){if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();ask();}});
  function ask(){
    var text=q.value.trim(); if(!text)return;
    q.value=""; add("me",esc(text));
    var box=add("ai",'<div class="skel" style="width:70%"></div><div class="skel" style="width:45%"></div>');
    send.disabled=true;
    fetch("/api/chat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({message:text})})
      .then(function(r){return r.json();})
      .then(function(j){
        if(!j.ok){box.innerHTML="<b>Desk error</b><br/>"+esc(j.error||"unknown")+" "+(j.hint?esc(j.hint):"");return;}
        var html=md(j.answer||"");
        if(j.parlay){
          html+='<div class="legs">'+j.legs.map(function(l,i){
            return '<div class="leg"><span>'+(i+1)+'. '+esc(l.name)+' — '+esc(l.pick)+' @ '+esc(l.american||"n/a")+'</span><span class="'+(l.evCal>0?"ok":"bad")+'">'+pct(l.probCal)+'</span></div>';
          }).join("")+'</div>';
          html+='<div class="meta">parlay '+(j.parlay.ok?'qualifies':'does not qualify')+' · joint '+pct(j.parlay.joint)+' · EV '+pct(j.parlay.ev)+' · stake '+j.parlay.stake+'u · '+esc(j.parlay.correlation)+'</div>';
        }
        if(j.health&&j.health.stale)html+='<div class="warnbox">stale cache this cycle'+(j.health.failedDomains&&j.health.failedDomains.length?' · degraded: '+esc(j.health.failedDomains.join(", ")):'')+'</div>';
        html+='<div class="meta">'+esc((j.disclosures||[]).join(" · "))+'</div>';
        box.innerHTML=html;
        log.appendChild(box);box.scrollIntoView({block:"end",behavior:"smooth"});
      })
      .catch(function(e){box.innerHTML="<b>Feed unreachable</b><br/>"+esc(e.message);})
      .finally(function(){send.disabled=false;});
  }
})();
</script>
</body></html>`;
}

// Deterministic spread-hook, push, and sign-inversion validator exported on BetsWorker™
function isHalfPointLineTopLevel(line) {
  if (line == null || !Number.isFinite(Number(line))) return false;
  const frac = Math.abs(Math.abs(Number(line)) % 1);
  return Math.abs(frac - 0.5) < 1e-6;
}

function evaluateSpreadHookAndPushWorker(input) {
  const line = Number(input?.line);
  const americanOdds = Number(input?.americanOdds ?? -110);
  const dec = americanToDec(americanOdds);
  const isHalfPoint = Number.isFinite(line) && isHalfPointLineTopLevel(line);
  const isInteger = Number.isFinite(line) && Math.abs(line - Math.round(line)) < 1e-6;

  // Deterministic rule: any .5 spread or total can NEVER push; break-even is strictly 1 / decimalOdds.
  const canPush = isHalfPoint ? false : isInteger;
  const pushProb = isHalfPoint
    ? 0
    : canPush && Number.isFinite(Number(input?.integerPushProb))
      ? clamp(Number(input.integerPushProb), 0, 0.45)
      : 0;
  const breakEvenProb = dec != null && dec > 1 ? round((1 - pushProb) / dec, 6) : null;

  let invertedSign = false;
  let signMismatchCode = null;
  let signMismatchReason = null;
  let consensusTeamSpread = null;
  let consensusFavorite = null;

  const homeTeam = input?.consensusHomeTeam || null;
  const awayTeam = input?.consensusAwayTeam || null;
  const homeSpread = input?.consensusHomeSpread != null && Number.isFinite(Number(input.consensusHomeSpread))
    ? Number(input.consensusHomeSpread)
    : null;
  const homeMl = input?.consensusHomeMl != null && Number.isFinite(Number(input.consensusHomeMl))
    ? Number(input.consensusHomeMl)
    : null;
  const awayMl = input?.consensusAwayMl != null && Number.isFinite(Number(input.consensusAwayMl))
    ? Number(input.consensusAwayMl)
    : null;

  if (homeSpread != null && homeSpread !== 0) {
    consensusFavorite = homeSpread < 0 ? homeTeam : awayTeam;
  } else if (homeMl != null && awayMl != null && homeMl !== awayMl) {
    consensusFavorite = homeMl < awayMl ? homeTeam : awayTeam;
  }

  const targetTeam = input?.teamName || null;
  if (targetTeam && Number.isFinite(line) && line !== 0) {
    const isHome = homeTeam ? sameTeam(targetTeam, homeTeam) || matchesEventTeam(targetTeam, homeTeam) : false;
    const isAway = awayTeam ? sameTeam(targetTeam, awayTeam) || matchesEventTeam(targetTeam, awayTeam) : false;
    if (isHome !== isAway) {
      consensusTeamSpread = homeSpread != null ? (isHome ? homeSpread : -homeSpread) : null;
      const teamMl = isHome ? homeMl : awayMl;
      const oppMl = isHome ? awayMl : homeMl;
      const teamIsConsensusFav =
        (consensusTeamSpread != null && consensusTeamSpread < 0) ||
        (teamMl != null && oppMl != null && teamMl < 0 && oppMl > 0) ||
        (teamMl != null && oppMl != null && teamMl < oppMl - 15);
      const teamIsConsensusDog =
        (consensusTeamSpread != null && consensusTeamSpread > 0) ||
        (teamMl != null && oppMl != null && teamMl > 0 && oppMl < 0) ||
        (teamMl != null && oppMl != null && teamMl > oppMl + 15);

      if (teamIsConsensusFav && line > 0) {
        invertedSign = true;
        signMismatchCode = "SIGN_MISMATCH";
        signMismatchReason = `Inverted spread sign: ${targetTeam} is quoted at +${line} (underdog), but consensus prices ${targetTeam} as favorite${consensusTeamSpread != null ? ` (${consensusTeamSpread})` : ""}${teamMl != null ? ` (ML ${fmtOdds(teamMl)})` : ""}.`;
      } else if (teamIsConsensusDog && line < 0) {
        invertedSign = true;
        signMismatchCode = "SIGN_MISMATCH";
        signMismatchReason = `Inverted spread sign: ${targetTeam} is quoted at ${line} (favorite), but consensus prices ${targetTeam} as underdog${consensusTeamSpread != null ? ` (+${consensusTeamSpread})` : ""}${teamMl != null ? ` (ML ${fmtOdds(teamMl)})` : ""}.`;
      }
    }
  }

  return {
    line: Number.isFinite(line) ? line : null,
    americanOdds: Number.isFinite(americanOdds) ? americanOdds : null,
    decimalOdds: dec != null ? round(dec, 6) : null,
    isHalfPoint,
    canPush,
    pushProb,
    pushProbability: pushProb,
    breakEvenProb,
    breakEvenPct: breakEvenProb != null ? round(breakEvenProb * 100, 2) : null,
    invertedSign,
    signMismatch: invertedSign,
    signMismatchCode,
    signMismatchReason,
    consensusTeamSpread,
    consensusFavorite,
    hookNote: isHalfPoint
      ? `Half-point (${line > 0 ? `+${line}` : line}) hook: canPush=false, pushProb=0; exact break-even=${breakEvenProb != null ? `${(breakEvenProb * 100).toFixed(2)}%` : "n/a"} directly from ${fmtOdds(americanOdds)}.`
      : canPush
        ? `Integer line (${line > 0 ? `+${line}` : line}): push is possible on exact margin ${Math.abs(line)}.`
        : "No spread hook.",
  };
}

// Test surface only — additive named export, no runtime effect (invariant N1).
export const __internals = {
  BUDGET, beginRequest, endRequest, budgetLeft, chargeSubrequest, safeFetch, intelGet,
  trip, circuitOpen, hostOf, CFG, CIRCUIT,
  sleeperPicks,
  rssItems,
  newsFor,
  googleNews,
  skyIdFor,
  skyNews, settleEvent, propBucket, propThreshold, COST,
  baseEventPrediction, matchesEventTeam, teamTokens, enrichEvent, calibrate,
  espnOdds, normalizeEspn, formatVenueNameWorker, itemView,
  isHalfPointLineWorker: isHalfPointLineTopLevel,
  evaluateSpreadHookAndPushWorker,
  filterEventNewsWorker,
  isSeasonEndingRosterUpdateWorker,
  enforceStartTimeCutoffOnItems, isExpiredForPregameWorker,
  midOf, nameMatch, tickerPair, venueFor, kalshiBoard, venueAttach, VENUE_LEAGUES,
  KEYS, keyFor, keyed, secondBookBoard, replayRun, replayMetrics, replayEvent, REPLAY_FIXTURES, bookPref: BOOK_PREF, secondBookQuote, pairKey, SECOND_BOOK_LEAGUES,
  setVenueLeagues(m) { VENUE_LEAGUES = m; },
  setEnv(e) { ENV = e || {}; },
  gradeReplayRows,
  clearCache: () => MEM.clear(),
  resetCircuits: () => CIRCUIT.clear(),
  espnUrlFor: slug => (LEAGUE_BY_SLUG.get(slug)?.espn ? espnUrl(LEAGUE_BY_SLUG.get(slug).espn) : null),
  getEnv() { return ENV; },
  /** Test-only: zero every counter so file-scoped state cannot leak between cases. */
  resetBudget() { BUDGET.used = 0; BUDGET.exhausted = false; BUDGET.phase = null; BUDGET.phaseLeft = null; ACTIVE_REQUESTS = 0; },
};
