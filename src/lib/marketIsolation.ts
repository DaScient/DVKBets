import type {
  MarketDictionary,
  MarketPeriod,
  MarketScopedMetrics,
  MarketScopedPayload,
  MarketType,
  MarketValidationResult,
  PredictionItem,
  PredictionSignal,
  ProvenanceTier,
  SelectedPick,
} from '../types/prediction.ts';
import { assertDevigSanity, shinDevig } from './spec/devig.ts';
import { scoringUnitForSport } from './spec/sportModels.ts';

const VALID_MARKET_TYPES: ReadonlySet<MarketType> = new Set([
  'moneyline',
  '1x2',
  'draw_no_bet',
  'spread',
  'asian_handicap',
  'puck_line',
  'run_line',
  'total',
  'team_total',
  'player_props',
  'market',
  'forecast',
]);

const TOTAL_ONLY_SIGNAL_KEYS = new Set([
  'totalAnchor',
  'totalProjection',
  'scoringPace',
  'weatherTotal',
  'injuryTotal',
]);

const SPREAD_ONLY_SIGNAL_KEYS = new Set([
  'spreadAnchor',
  'marginProjection',
]);

const MONEYLINE_ONLY_SIGNAL_KEYS = new Set([
  'market',
  'divergence',
  'crossVenue',
]);

const TOTAL_ALLOWED_SIGNAL_KEYS = new Set([
  'totalAnchor',
  'totalProjection',
  'scoringPace',
  'weatherTotal',
  'weather',
  'injuryTotal',
]);

const SPREAD_ALLOWED_SIGNAL_KEYS = new Set([
  'spreadAnchor',
  'marginProjection',
  'rating',
  'form',
  'profile',
  'injury',
  'news',
]);

const MONEYLINE_ALLOWED_SIGNAL_KEYS = new Set([
  'rating',
  'form',
  'profile',
  'market',
  'divergence',
  'crossVenue',
  'injury',
  'news',
]);

/** Hard pre-game cutoff buffer (60s before commence_time) shared across server & UI */
export const PREGAME_CUTOFF_BUFFER_MS = 60_000;

export function isPregameCutoffExpired(input: {
  startTs?: number | null;
  start?: string | null;
  statusState?: string | null;
  domain?: string | null;
  nowMs?: number;
}): boolean {
  const dom = String(input.domain || '').trim().toLowerCase();
  // Prediction markets & world geopolitical forecasts don't have a sports kickoff cutoff
  if (dom === 'markets' || dom === 'world') return false;

  const state = String(input.statusState || '').trim().toLowerCase();
  if (state === 'in' || state === 'live' || state === 'in_progress' || state === 'post' || state === 'final') {
    return true;
  }

  const nowMs = input.nowMs ?? Date.now();
  const startMs =
    typeof input.startTs === 'number' && Number.isFinite(input.startTs) && input.startTs > 0
      ? input.startTs
      : input.start
        ? Date.parse(input.start)
        : NaN;

  if (!Number.isFinite(startMs) || startMs <= 0) return false;
  return nowMs >= startMs - PREGAME_CUTOFF_BUFFER_MS;
}

const TOTAL_MARKET_TAXONOMY_RE =
  /\b(over\s*\/?\s*under|o\/u|totals?|total\s+(?:points|goals|runs|score|games)|game\s+total)\b/i;
const OVER_UNDER_PICK_RE = /^\s*(over|under)\b/i;
const SPREAD_MARKET_TAXONOMY_RE =
  /\b(spreads?|point\s+spread|handicaps?|ats|line\s+bet)\b/i;

export function normalizeMarketType(raw: string | null | undefined): MarketType {
  const lower = String(raw || '').trim().toLowerCase();
  if (VALID_MARKET_TYPES.has(lower as MarketType)) {
    return lower as MarketType;
  }
  if (lower === '3way' || lower === '3_way' || lower.includes('three_way') || lower === 'h2h_3_way') return '1x2';
  if (lower === 'dnb' || lower.includes('draw_no_bet') || lower.includes('draw-no-bet')) return 'draw_no_bet';
  if (lower.includes('asian_handicap') || lower.includes('asian-handicap') || lower === 'ah') return 'asian_handicap';
  if (lower.includes('puck_line') || lower.includes('puckline') || lower.includes('puck-line')) return 'puck_line';
  if (lower.includes('run_line') || lower.includes('runline') || lower.includes('run-line')) return 'run_line';
  if (lower.includes('team_total') || lower.includes('team-total')) return 'team_total';
  if (lower.includes('player_prop') || lower.includes('player-prop') || lower === 'props') return 'player_props';
  if (lower.includes('total') || lower === 'ou' || lower === 'o/u' || lower === 'over_under' || lower === 'over/under' || TOTAL_MARKET_TAXONOMY_RE.test(lower)) return 'total';
  if (lower.includes('spread') || lower === 'ats' || lower === 'handicap' || SPREAD_MARKET_TAXONOMY_RE.test(lower)) return 'spread';
  if (lower.includes('forecast')) return 'forecast';
  if (lower.includes('market') || lower.includes('poly') || lower.includes('kalshi')) return 'market';
  return 'moneyline';
}

/**
 * Context-aware market_type taxonomy normalizer applied at ingestion.
 * Repairs providers that mislabel sports Over/Under totals as `market_type: "market"`
 * so totals route exclusively to total-scoped signals and cleanly trigger NO_TOTAL_SIGNALS.
 */
export function normalizeIngestedMarketType(
  raw: string | null | undefined,
  ctx?: {
    pick?: string | null;
    selection?: string | null;
    domain?: string | null;
    line?: number | null;
    hasTotalOdds?: boolean;
  }
): MarketType {
  const base = normalizeMarketType(raw);
  const dom = String(ctx?.domain || '').trim().toLowerCase();
  const isPredictionMarketDomain = dom === 'markets' || dom === 'world';

  // Preserve genuine prediction-market contracts in the markets/world domains
  if (isPredictionMarketDomain) return base;

  const pickLow = String(ctx?.pick || '').trim().toLowerCase();
  const selText = String(ctx?.selection || '').trim();
  const rawText = String(raw || '').trim();

  // Over/Under total misclassified as "market" or generic market type on a sports event
  if (
    base === 'market' ||
    !rawText ||
    TOTAL_MARKET_TAXONOMY_RE.test(rawText)
  ) {
    if (
      pickLow === 'over' ||
      pickLow === 'under' ||
      OVER_UNDER_PICK_RE.test(selText) ||
      TOTAL_MARKET_TAXONOMY_RE.test(selText) ||
      TOTAL_MARKET_TAXONOMY_RE.test(rawText)
    ) {
      return 'total';
    }
    if (SPREAD_MARKET_TAXONOMY_RE.test(selText) || SPREAD_MARKET_TAXONOMY_RE.test(rawText)) {
      return 'spread';
    }
  }

  return base;
}

export function buildCanonicalMarketKey(input: {
  eventId: string;
  sportKey: string;
  marketType: MarketType | string;
  period?: MarketPeriod | string | null;
  lineValue?: number | null;
  selectionSide?: string | null;
}): string {
  const market = normalizeMarketType(input.marketType);
  const period = String(input.period || 'full_game').trim().toLowerCase();
  const line = input.lineValue != null && Number.isFinite(input.lineValue) ? String(input.lineValue) : 'none';
  const side = String(input.selectionSide || 'none').trim().toLowerCase();
  const sport = String(input.sportKey || 'unknown').trim().toLowerCase();
  return `${input.eventId}::${sport}::${market}::${period}::${line}::${side}`;
}

export function isLineDifferentialMarket(marketType: MarketType | string): boolean {
  const m = normalizeMarketType(marketType);
  return (
    m === 'total' ||
    m === 'team_total' ||
    m === 'spread' ||
    m === 'asian_handicap' ||
    m === 'puck_line' ||
    m === 'run_line' ||
    m === 'player_props'
  );
}

export function isHandicapFamilyMarket(marketType: MarketType | string): boolean {
  const m = normalizeMarketType(marketType);
  return m === 'spread' || m === 'asian_handicap' || m === 'puck_line' || m === 'run_line';
}

export function isTotalFamilyMarket(marketType: MarketType | string): boolean {
  const m = normalizeMarketType(marketType);
  return m === 'total' || m === 'team_total';
}

export function americanToDecimalOdds(odds: number | null | undefined): number | null {
  if (odds == null || !Number.isFinite(odds) || odds === 0) return null;
  if (odds > 0) return 1 + odds / 100;
  return 1 + 100 / Math.abs(odds);
}

/**
 * Push-aware break-even unconditional win probability for American odds:
 * P_BE(win) = (1 - P(push)) / d.
 * When pushProb = 0, reduces to standard -110 => 0.5238095...
 */
export function americanBreakEvenProb(
  odds: number | null | undefined,
  pushProb = 0
): number | null {
  if (odds == null || !Number.isFinite(odds) || odds === 0) return null;
  const pPush = Number.isFinite(pushProb) && pushProb > 0 ? Math.min(0.95, pushProb) : 0;
  const dec = americanToDecimalOdds(odds);
  if (dec == null || dec <= 1) return null;
  return (1 - pPush) / dec;
}

export function parseAmericanOdds(raw: number | string | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw !== 0 ? raw : null;
  }
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase();
    if (upper === 'PK' || upper === 'PICK' || upper === 'EVEN' || upper === 'EV') return 100;
    const cleaned = upper.replace(/[^0-9.+-]/g, '');
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed !== 0 ? parsed : null;
  }
  return null;
}

export function formatAmericanOddsValue(odds: number | null | undefined): string | null {
  if (odds == null || !Number.isFinite(odds) || odds === 0) return null;
  const rounded = Math.round(odds);
  if (Math.abs(rounded) === 100) return '+100';
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

export function devigTwoWay(
  priceA: number | null | undefined,
  priceB: number | null | undefined
): { probA: number; probB: number; vig: number } | null {
  const dA = americanToDecimalOdds(priceA);
  const dB = americanToDecimalOdds(priceB);
  if (dA == null || dB == null) return null;
  const impA = 1 / dA;
  const impB = 1 / dB;
  const overround = impA + impB;
  if (!Number.isFinite(overround) || overround < 0.99) return null;
  const probA = impA / overround;
  const probB = impB / overround;
  const sanity = assertDevigSanity([dA, dB], [probA, probB], overround);
  if (!sanity.ok) return null;
  return {
    probA,
    probB,
    vig: Math.max(0, overround - 1),
  };
}

export function devigThreeWay(
  priceHome: number | null | undefined,
  priceDraw: number | null | undefined,
  priceAway: number | null | undefined
): { probHome: number; probDraw: number; probAway: number; vig: number; method: 'shin' | 'multiplicative' } | null {
  const dHome = americanToDecimalOdds(priceHome);
  const dDraw = americanToDecimalOdds(priceDraw);
  const dAway = americanToDecimalOdds(priceAway);
  if (dHome == null || dDraw == null || dAway == null) return null;
  const shin = shinDevig([dHome, dDraw, dAway]);
  if (shin && shin.probs.length === 3) {
    const sanity = assertDevigSanity([dHome, dDraw, dAway], shin.probs, shin.overround);
    if (!sanity.ok) return null;
    return {
      probHome: shin.probs[0],
      probDraw: shin.probs[1],
      probAway: shin.probs[2],
      vig: shin.vig,
      method: 'shin',
    };
  }
  const impH = 1 / dHome;
  const impD = 1 / dDraw;
  const impA = 1 / dAway;
  const sum = impH + impD + impA;
  if (!Number.isFinite(sum) || sum < 0.99) return null;
  const probs = [impH / sum, impD / sum, impA / sum];
  const sanity = assertDevigSanity([dHome, dDraw, dAway], probs, sum);
  if (!sanity.ok) return null;
  return {
    probHome: probs[0],
    probDraw: probs[1],
    probAway: probs[2],
    vig: Math.max(0, sum - 1),
    method: 'multiplicative',
  };
}

function roundTo(val: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

/**
 * Strictly determines whether a signal belongs to the given market_type.
 * Prevents Elo/win-rate/ML-odds signals from contaminating totals, and prevents
 * total/weather-scoring signals from contaminating moneyline or spread markets.
 */
export function isSignalAllowedForMarket(
  signal: Pick<PredictionSignal, 'key' | 'scope' | 'market_type'>,
  marketType: MarketType
): boolean {
  if (signal.market_type) {
    return normalizeMarketType(signal.market_type) === marketType;
  }

  const key = signal.key || '';
  const scope = (signal.scope || '').toLowerCase();

  if (isTotalFamilyMarket(marketType)) {
    if (scope === 'total' || scope === 'team_total') return true;
    if (scope === 'moneyline' || scope === 'spread' || scope === 'side' || scope === '1x2') {
      return TOTAL_ALLOWED_SIGNAL_KEYS.has(key);
    }
    return TOTAL_ALLOWED_SIGNAL_KEYS.has(key);
  }

  if (isHandicapFamilyMarket(marketType)) {
    if (scope === 'total' || TOTAL_ONLY_SIGNAL_KEYS.has(key) || key === 'weather') return false;
    if (scope === 'moneyline' || MONEYLINE_ONLY_SIGNAL_KEYS.has(key)) return false;
    if (scope === 'spread' || scope === marketType) return true;
    return SPREAD_ALLOWED_SIGNAL_KEYS.has(key);
  }

  if (marketType === 'moneyline' || marketType === '1x2' || marketType === 'draw_no_bet') {
    if (scope === 'total' || TOTAL_ONLY_SIGNAL_KEYS.has(key) || key === 'weather') return false;
    if (scope === 'spread' || SPREAD_ONLY_SIGNAL_KEYS.has(key)) return false;
    if (scope === 'moneyline' || scope === marketType) return true;
    return MONEYLINE_ALLOWED_SIGNAL_KEYS.has(key) || scope === 'side' || scope === '';
  }

  if (marketType === 'player_props') {
    if (scope === 'moneyline' || scope === 'spread') return false;
    return true;
  }

  if (marketType === 'market' || marketType === 'forecast') {
    if (scope === 'total' || scope === 'spread') return false;
    return key === 'market' || key === 'momentum' || scope === marketType || scope === '';
  }

  return true;
}

export function filterSignalsForMarket(
  signals: PredictionSignal[] | null | undefined,
  marketType: MarketType
): PredictionSignal[] {
  if (!Array.isArray(signals) || signals.length === 0) return [];
  return signals
    .filter((sig) => isSignalAllowedForMarket(sig, marketType))
    .map((sig) => ({
      ...sig,
      market_type: marketType,
    }));
}

/**
 * Conditional unit formatting:
 * - Spreads / Totals / Handicaps line differentials => sport-specific scoring unit ("pts", "goals", "runs", "games", "sets", "rounds")
 * - Moneyline / 1x2 / DNB / Market / Forecast probability differentials => "%" (e.g., "-5.4%")
 */
export function formatMarketEdge(
  market: Pick<MarketScopedMetrics, 'market_type' | 'edge_pts' | 'edge_pct' | 'scoring_unit' | 'sport_key'> | null | undefined,
  decimals = 1,
  sportKey?: string | null
): string {
  if (!market) return '—';
  if (isLineDifferentialMarket(market.market_type)) {
    const unit = market.scoring_unit || (sportKey || market.sport_key ? scoringUnitForSport(sportKey || market.sport_key) : 'pts');
    if (market.edge_pts != null && Number.isFinite(market.edge_pts)) {
      const sign = market.edge_pts > 0 ? '+' : '';
      return `${sign}${market.edge_pts.toFixed(decimals)} ${unit}`;
    }
    if (market.edge_pct != null && Number.isFinite(market.edge_pct)) {
      const sign = market.edge_pct > 0 ? '+' : '';
      return `${sign}${market.edge_pct.toFixed(decimals)}%`;
    }
    return '—';
  }

  if (market.edge_pct != null && Number.isFinite(market.edge_pct)) {
    const sign = market.edge_pct > 0 ? '+' : '';
    return `${sign}${market.edge_pct.toFixed(decimals)}%`;
  }
  return '—';
}

export function formatSignedPctNumber(
  pctVal: number | null | undefined,
  decimals = 1
): string {
  if (pctVal == null || !Number.isFinite(pctVal)) return '—';
  const sign = pctVal > 0 ? '+' : '';
  return `${sign}${pctVal.toFixed(decimals)}%`;
}

export function formatSignedPtsNumber(
  ptsVal: number | null | undefined,
  decimals = 1,
  unit = 'pts'
): string {
  if (ptsVal == null || !Number.isFinite(ptsVal)) return '—';
  const sign = ptsVal > 0 ? '+' : '';
  return `${sign}${ptsVal.toFixed(decimals)} ${unit}`;
}

export function formatMarketSelection(
  marketType: MarketType,
  pick: string,
  pickName: string,
  line: number | null | undefined
): string {
  if (isTotalFamilyMarket(marketType)) {
    const sideLabel =
      pick === 'over' ? 'Over' : pick === 'under' ? 'Under' : pickName || 'Total';
    return line != null && Number.isFinite(line) ? `${sideLabel} ${line}` : sideLabel;
  }
  if (isHandicapFamilyMarket(marketType)) {
    if (line != null && Number.isFinite(line)) {
      const signed = line > 0 ? `+${line}` : `${line}`;
      return `${pickName} ${signed}`;
    }
    return pickName;
  }
  if (marketType === '1x2' && (pick === 'draw' || pick === 'X')) {
    return 'Draw (90m)';
  }
  if (marketType === 'draw_no_bet') {
    return `${pickName} (DNB)`;
  }
  return pickName;
}

export function isHighOrStrongConvictionBand(band: string | null | undefined): boolean {
  const b = String(band || '').trim().toLowerCase();
  return b === 'strong' || b === 'high';
}

/**
 * Pre-Render / Pre-Publish Assertion Guard.
 *
 * Enforces:
 * 1. card.market_type === bar.market_type === rationale.market_type === market.market_type
 * 2. Zero cross-market signal contamination in market.signals
 * 3. Sign consistency: if ev_pct > 0, model_prob MUST exceed the break-even implied
 *    probability of odds (e.g., > 52.38% at -110). Also checks reverse sign mismatch
 *    and EV-vs-odds coherence.
 *
 * When any check fails, blocks displaying "Strong Conviction" / "High Conviction"
 * and flags the card for review.
 */
export function validatePickCard(input: {
  cardMarketType: MarketType;
  barMarketType: MarketType;
  rationaleMarketType: MarketType;
  market: MarketScopedMetrics;
  expectedMarketType?: MarketType;
  eventState?: 'pre' | 'in' | 'post' | string | null;
}): MarketValidationResult {
  const reasons: string[] = [];
  const { cardMarketType, barMarketType, rationaleMarketType, market, expectedMarketType, eventState } = input;

  // 1. Strict market_type wire alignment
  if (
    cardMarketType !== barMarketType ||
    barMarketType !== rationaleMarketType ||
    cardMarketType !== market.market_type ||
    (expectedMarketType != null && cardMarketType !== expectedMarketType)
  ) {
    reasons.push(
      `Market scope mismatch: card(${cardMarketType}), bar(${barMarketType}), rationale(${rationaleMarketType}), payload(${market.market_type})` +
        (expectedMarketType ? `, expected(${expectedMarketType})` : '') +
        '.'
    );
  }

  // 2. Signal scope isolation check
  const leakedSignals = (market.signals || []).filter(
    (sig) => !isSignalAllowedForMarket(sig, market.market_type)
  );
  if (leakedSignals.length > 0) {
    reasons.push(
      `Cross-market signal contamination in ${market.market_type}: ${leakedSignals
        .map((s) => s.key || s.label)
        .join(', ')}.`
    );
  }

  // 3. Probability bounds & push-aware EV / break-even sign consistency
  const pushProb = market.push_prob != null && Number.isFinite(market.push_prob) && market.push_prob > 0
    ? Math.min(0.5, market.push_prob)
    : 0;
  const breakEvenProb = americanBreakEvenProb(market.odds ?? null, pushProb);
  const decOdds = americanToDecimalOdds(market.odds ?? null);

  if (market.model_prob == null || !Number.isFinite(market.model_prob) || market.model_prob <= 0 || market.model_prob >= 1) {
    reasons.push(`Model probability (${market.model_prob}) is out of valid (0, 1) range.`);
  }
  if (market.model_prob != null && Number.isFinite(market.model_prob) && market.model_prob + pushProb > 1 + 1e-4) {
    reasons.push(`Probability sum violation: P(win)=${market.model_prob.toFixed(4)} + P(push)=${pushProb.toFixed(4)} > 1.`);
  }

  // 3b. Hard de-vig sanity check: devig_prob MUST be strictly below break-even when vig > 0
  if (
    pushProb === 0 &&
    breakEvenProb != null &&
    market.market_devigged_prob != null &&
    Number.isFinite(market.market_devigged_prob) &&
    market.market_type !== 'market' &&
    market.market_type !== 'forecast' &&
    market.market_devigged_prob >= breakEvenProb - 1e-6
  ) {
    reasons.push(
      `De-vig invariant violation: devigged probability (${(market.market_devigged_prob * 100).toFixed(2)}%) >= break-even (${(breakEvenProb * 100).toFixed(2)}%) — incomplete book (e.g. missing 3-way Draw leg) or stale cross-book quote.`
    );
  }

  if (
    breakEvenProb != null &&
    market.model_prob != null &&
    Number.isFinite(market.model_prob) &&
    market.ev_pct != null &&
    Number.isFinite(market.ev_pct)
  ) {
    const breakEvenPct = (breakEvenProb * 100).toFixed(2);
    const modelPct = (market.model_prob * 100).toFixed(2);
    const oddsStr = formatAmericanOddsValue(market.odds) || String(market.odds);

    if (market.ev_pct > 0 && market.model_prob <= breakEvenProb + 1e-6) {
      reasons.push(
        `EV sign conflict: +${market.ev_pct.toFixed(1)}% EV requires model probability > ${breakEvenPct}% break-even at ${oddsStr}` +
          (pushProb > 0 ? ` (with ${(pushProb * 100).toFixed(1)}% push mass)` : '') +
          `, but model is ${modelPct}%.`
      );
    } else if (market.ev_pct < -0.05 && market.model_prob > breakEvenProb + 0.001) {
      reasons.push(
        `EV sign conflict: ${market.ev_pct.toFixed(1)}% EV contradicts model probability ${modelPct}% exceeding ${breakEvenPct}% break-even at ${oddsStr}.`
      );
    }

    if (decOdds != null) {
      const loseProb = Math.max(0, 1 - market.model_prob - pushProb);
      const halfWin = market.half_win_prob ?? 0;
      const halfLoss = market.half_loss_prob ?? 0;
      const expectedEvPct =
        (halfWin > 0 || halfLoss > 0
          ? market.model_prob * (decOdds - 1) + halfWin * 0.5 * (decOdds - 1) - halfLoss * 0.5 - Math.max(0, 1 - market.model_prob - pushProb - halfWin - halfLoss)
          : market.model_prob * (decOdds - 1) - loseProb) * 100;
      if (Math.abs(expectedEvPct - market.ev_pct) > 1.5) {
        reasons.push(
          `EV calculation mismatch: reported ${market.ev_pct > 0 ? '+' : ''}${market.ev_pct.toFixed(1)}% vs odds-implied ${expectedEvPct > 0 ? '+' : ''}${expectedEvPct.toFixed(1)}% at ${oddsStr}.`
        );
      }
    }
  }

  // 4. Provenance & pre-game freshness Kelly halt
  const tier = market.provenance_tier;
  if (
    (tier === 'parity_derived' || tier === 'stale_snapshot' || tier === 'model_only') &&
    (market.stake_units ?? 0) > 0
  ) {
    reasons.push(
      `Provenance sizing violation: ${tier} quote cannot carry positive Kelly stake (${market.stake_units}u); sizing must be 0u.`
    );
  }
  if ((eventState === 'in' || eventState === 'post') && (market.stake_units ?? 0) > 0) {
    reasons.push(
      `Freshness violation: pre-game Kelly stake (${market.stake_units}u) cannot be active when event state is ${eventState.toUpperCase()}.`
    );
  }

  const passed = reasons.length === 0;
  return {
    passed,
    flagged_for_review: !passed,
    block_strong_conviction: !passed,
    card_market_type: cardMarketType,
    bar_market_type: barMarketType,
    rationale_market_type: rationaleMarketType,
    break_even_prob: breakEvenProb != null ? roundTo(breakEvenProb, 4) : null,
    reasons,
  };
}

/**
 * Lightweight push-aware EV/break-even & provenance guard for summary cards (e.g., DVK pick cards)
 * that carry odds, model probability (0..100 or 0..1), and EV%.
 */
export function validateOddsEvConsistency(input: {
  odds: number | string | null | undefined;
  modelProb: number | null | undefined;
  evPct: number | null | undefined;
  marketType?: string | null;
  pushProb?: number | null;
  provenanceTier?: ProvenanceTier | null;
  stakeUnits?: number | null;
  eventState?: 'pre' | 'in' | 'post' | string | null;
}): { passed: boolean; flagged_for_review: boolean; break_even_prob: number | null; reason: string | null } {
  const parsedOdds = parseAmericanOdds(input.odds);
  const pushProb = input.pushProb != null && Number.isFinite(input.pushProb) && input.pushProb > 0 ? input.pushProb : 0;
  const breakEven = americanBreakEvenProb(parsedOdds, pushProb);
  if (
    (input.provenanceTier === 'parity_derived' ||
      input.provenanceTier === 'stale_snapshot' ||
      input.provenanceTier === 'model_only') &&
    (input.stakeUnits ?? 0) > 0
  ) {
    return {
      passed: false,
      flagged_for_review: true,
      break_even_prob: breakEven != null ? roundTo(breakEven, 4) : null,
      reason: `Sizing halted: ${input.provenanceTier} provenance cannot carry ${input.stakeUnits}u stake.`,
    };
  }
  if ((input.eventState === 'in' || input.eventState === 'post') && (input.stakeUnits ?? 0) > 0) {
    return {
      passed: false,
      flagged_for_review: true,
      break_even_prob: breakEven != null ? roundTo(breakEven, 4) : null,
      reason: `Pre-game Kelly stake halted because event is ${input.eventState.toUpperCase()}.`,
    };
  }
  if (breakEven == null || input.modelProb == null || input.evPct == null) {
    return { passed: true, flagged_for_review: false, break_even_prob: breakEven, reason: null };
  }
  const prob = input.modelProb > 1 ? input.modelProb / 100 : input.modelProb;
  if (input.evPct > 0 && prob <= breakEven + 1e-6) {
    return {
      passed: false,
      flagged_for_review: true,
      break_even_prob: roundTo(breakEven, 4),
      reason: `Positive EV (+${input.evPct.toFixed(1)}%) contradicts probability ${(prob * 100).toFixed(2)}% ≤ break-even ${(breakEven * 100).toFixed(2)}% for ${formatAmericanOddsValue(parsedOdds) || input.odds}.`,
    };
  }
  return {
    passed: true,
    flagged_for_review: false,
    break_even_prob: roundTo(breakEven, 4),
    reason: null,
  };
}

function buildFallbackRationale(market: MarketScopedMetrics, item: PredictionItem): string[] {
  const lines: string[] = [];
  const unit = market.scoring_unit || scoringUnitForSport(item.sport || item.league);
  if (isTotalFamilyMarket(market.market_type)) {
    if (market.projected_value != null && market.posted_line != null) {
      const diff = market.edge_pts != null ? formatSignedPtsNumber(market.edge_pts, 1, unit) : '';
      lines.push(
        `Projected total ${market.projected_value} ${unit} vs posted ${market.posted_line}${diff ? ` (${diff} toward ${market.pick === 'over' ? 'Over' : 'Under'})` : ''}.`
      );
    }
    if (market.market_devigged_prob != null && market.model_prob != null) {
      lines.push(
        `${market.selection ?? market.market_type} priced at ${market.american || 'live line'} — model ${(market.model_prob * 100).toFixed(1)}% vs de-vigged ${(market.market_devigged_prob * 100).toFixed(1)}%` +
          (market.push_prob && market.push_prob > 0 ? ` (push ${(market.push_prob * 100).toFixed(1)}%)` : '') +
          (market.ev_pct != null ? ` (EV ${formatSignedPctNumber(market.ev_pct, 1)}).` : '.')
      );
    }
    const wx = item.context?.weather;
    if (wx && (wx.windKph != null || wx.precipMm != null || wx.tempC != null)) {
      const bits = [
        wx.tempC != null ? `${Math.round(wx.tempC)}°C` : null,
        wx.windKph != null ? `${Math.round(wx.windKph)} kph wind` : null,
        wx.precipMm != null ? `${wx.precipMm} mm precip` : null,
      ].filter(Boolean);
      if (bits.length) lines.push(`Scoring environment: ${bits.join(' · ')}.`);
    }
    if (item.context?.injuries?.length) {
      lines.push(`Combined roster availability tracked (${item.context.injuries.length} listed report${item.context.injuries.length === 1 ? '' : 's'}).`);
    }
    return lines;
  }

  if (isHandicapFamilyMarket(market.market_type)) {
    if (market.projected_value != null && market.posted_line != null) {
      const diff = market.edge_pts != null ? formatSignedPtsNumber(market.edge_pts, 1, unit) : '';
      const projStr = `${market.projected_value > 0 ? '+' : ''}${market.projected_value} ${unit}`;
      const outcomeDesc =
        market.projected_value < 0
          ? `projected loss by ${Math.abs(market.projected_value).toFixed(1)} ${unit}`
          : market.projected_value > 0
            ? `projected win by ${market.projected_value.toFixed(1)} ${unit}`
            : `projected pick'em`;
      lines.push(
        `${market.selection ?? market.market_type} projected margin ${projStr} (${outcomeDesc}) vs posted line ${market.posted_line > 0 ? '+' : ''}${market.posted_line}${diff ? ` (${diff} cushion)` : ''}.`
      );
    }
    if (market.market_devigged_prob != null && market.model_prob != null) {
      lines.push(
        `${market.selection ?? market.market_type} cover probability ${(market.model_prob * 100).toFixed(1)}% vs de-vigged ${(market.market_devigged_prob * 100).toFixed(1)}%` +
          (market.push_prob && market.push_prob > 0 ? ` (push ${(market.push_prob * 100).toFixed(1)}%)` : '') +
          (market.ev_pct != null ? ` (EV ${formatSignedPctNumber(market.ev_pct, 1)}).` : '.')
      );
    }
    return lines;
  }

  if (market.market_type === 'moneyline' || market.market_type === '1x2' || market.market_type === 'draw_no_bet') {
    const label = market.market_type === '1x2' ? '90m 3-way model' : market.market_type === 'draw_no_bet' ? 'Draw No Bet model' : 'moneyline ensemble';
    if (market.model_prob != null) {
      lines.push(
        `${market.selection ?? market.market_type} rated ${(market.model_prob * 100).toFixed(1)}% by the ${label}.`
      );
    }
    if (market.market_devigged_prob != null) {
      lines.push(
        `De-vigged ${market.market_type} implies ${(market.market_devigged_prob * 100).toFixed(1)}%` +
          (market.edge_pct != null
            ? ` (probability edge ${formatSignedPctNumber(market.edge_pct, 1)}` +
              (market.ev_pct != null ? `, EV ${formatSignedPctNumber(market.ev_pct, 1)}` : '') +
              ').'
            : '.')
      );
    }
    return lines;
  }

  return item.prediction?.reasoning?.length ? [...item.prediction.reasoning] : [];
}

function isRationaleCleanForMarket(line: string, marketType: MarketType): boolean {
  const lower = line.toLowerCase();
  if (isTotalFamilyMarket(marketType)) {
    if (lower.includes('to win by the side ensemble')) return false;
    if (lower.includes('side read only')) return false;
    if (/^market says \d+/.test(lower)) return false;
    if (lower.includes('projected margin')) return false;
  }
  if (isHandicapFamilyMarket(marketType)) {
    if (lower.includes('to win by the side ensemble')) return false;
    if (lower.includes('side read only')) return false;
    if (/^market says \d+/.test(lower)) return false;
    if (lower.includes('projected total')) return false;
  }
  if (marketType === 'moneyline' || marketType === '1x2' || marketType === 'draw_no_bet') {
    if (lower.includes('projected total')) return false;
    if (lower.includes('projected margin')) return false;
  }
  return true;
}

function sanitizeMarketEntry(
  raw: MarketScopedMetrics,
  item: PredictionItem
): MarketScopedMetrics {
  const marketType = normalizeMarketType(raw.market_type);
  if (raw.locked === true) {
    return {
      locked: true,
      market_type: marketType,
      verdict: raw.verdict || 'pass',
      ...(raw.selection !== undefined ? { selection: raw.selection } : {}),
    };
  }
  const sportKey = raw.sport_key || item.sport || item.league || 'unknown';
  const period = raw.period || (marketType === '1x2' ? 'regulation_90m' : 'full_game');
  const scoringUnit = raw.scoring_unit || scoringUnitForSport(sportKey);
  const canonicalKey =
    raw.canonical_key ||
    buildCanonicalMarketKey({
      eventId: item.event_id || item.id,
      sportKey,
      marketType,
      period,
      lineValue: raw.posted_line ?? null,
      selectionSide: raw.selection_side || raw.pick,
    });

  const filteredSignals = filterSignalsForMarket(raw.signals, marketType);
  const cleanedRationale = (raw.rationale || []).filter((line) =>
    isRationaleCleanForMarket(line, marketType)
  );
  const enrichedRaw: MarketScopedMetrics = {
    ...raw,
    market_type: marketType,
    sport_key: sportKey,
    period,
    canonical_key: canonicalKey,
    selection_side: raw.selection_side || raw.pick,
    scoring_unit: scoringUnit,
  };
  const rationale =
    cleanedRationale.length > 0 ? cleanedRationale : buildFallbackRationale(enrichedRaw, item);

  const entry: MarketScopedMetrics = {
    ...enrichedRaw,
    signals: filteredSignals,
    rationale,
  };

  const validation = validatePickCard({
    cardMarketType: marketType,
    barMarketType: marketType,
    rationaleMarketType: marketType,
    market: entry,
    eventState: item.status?.state ?? null,
  });

  if (!validation.passed) {
    return {
      ...entry,
      band: isHighOrStrongConvictionBand(entry.band) ? 'review' : entry.band,
      verdict: 'pass',
      stake_units: 0,
      validation,
    };
  }

  return {
    ...entry,
    validation,
  };
}

/**
 * Resolves a strict MarketScopedPayload from any PredictionItem.
 * - Uses `item.markets` and `item.selected_pick` when already provided by the API/worker.
 * - Reconstructs isolated per-market objects cleanly for legacy/cached items without
 *   ever sharing or overwriting fields across moneyline, 1x2, spread, puck_line, run_line, and total.
 * - Never falls back to `moneyline` when `selected_pick.market_type === 'total'`.
 */
export function resolveMarketScopedPayload(item: PredictionItem): MarketScopedPayload {
  const eventId = item.event_id || item.id;
  const sportKey = item.sport || item.league || 'unknown';
  const p = item.prediction;
  const rawMarketType = normalizeIngestedMarketType(item.selected_pick?.market_type || p?.market, {
    pick: item.selected_pick?.selection_side || p?.pick,
    selection: item.selected_pick?.selection || p?.pickName,
    domain: item.domain,
    line: item.selected_pick?.line_value ?? p?.line,
    hasTotalOdds: item.odds?.total != null,
  });
  // Never collapse 3-way soccer regulation markets into 2-way moneyline when draw odds exist
  const selectedMarketType: MarketType =
    rawMarketType === 'moneyline' && (item.odds?.drawMl != null || item.domain === 'soccer')
      ? '1x2'
      : rawMarketType;

  if (item.markets && Object.keys(item.markets).length > 0) {
    const sanitizedMarkets: MarketDictionary = {};
    for (const [key, entry] of Object.entries(item.markets)) {
      if (!entry) continue;
      const mType = normalizeIngestedMarketType(key, {
        pick: entry.pick,
        selection: entry.selection,
        domain: item.domain,
        line: entry.posted_line,
        hasTotalOdds: item.odds?.total != null,
      });
      sanitizedMarkets[mType] = sanitizeMarketEntry(
        { ...entry, market_type: mType },
        item
      );
    }

    const active = sanitizedMarkets[selectedMarketType] ?? sanitizedMarkets[rawMarketType];
    const resolvedType = active?.market_type ?? selectedMarketType;
    const selection =
      item.selected_pick?.selection ||
      active?.selection ||
      formatMarketSelection(resolvedType, p.pick, p.pickName, p.line);

    return {
      event_id: eventId,
      selected_pick: {
        market_type: resolvedType,
        selection,
        period: active?.period,
        line_value: active?.posted_line ?? null,
        selection_side: active?.selection_side || active?.pick,
        canonical_key: active?.canonical_key,
      },
      markets: sanitizedMarkets,
    };
  }

  // Never reconstruct alpha markets client-side when server explicitly gated or locked this item
  if (item.meta?.gatedMarkets === true || item.locked === true) {
    const selection =
      item.selected_pick?.selection ||
      formatMarketSelection(selectedMarketType, p?.pick ?? 'home', p?.pickName ?? '', p?.line);
    return {
      event_id: eventId,
      selected_pick: item.selected_pick ?? {
        market_type: selectedMarketType,
        selection,
        line_value: p?.line ?? null,
        selection_side: p?.pick,
      },
      markets: {
        [selectedMarketType]: {
          locked: true,
          market_type: selectedMarketType,
          verdict: p?.verdict ?? 'pass',
        },
      },
    };
  }

  // Legacy / fallback reconstruction: construct isolated per-market entries from item.prediction + item.odds
  const markets: MarketDictionary = {};
  const odds = item.odds;
  const probVal = p?.prob ?? p?.impliedProb ?? 0.5;
  const modelHomeVal = p?.modelHomeProb ?? probVal;

  // Primary selected market
  const primaryDevigProb = (() => {
    if (isTotalFamilyMarket(selectedMarketType) && odds?.overPrice != null && odds?.underPrice != null) {
      const dv = devigTwoWay(odds.overPrice, odds.underPrice);
      if (dv) return p.pick === 'over' ? dv.probA : dv.probB;
    }
    if (isHandicapFamilyMarket(selectedMarketType) && odds?.spreadHomePrice != null && odds?.spreadAwayPrice != null) {
      const dv = devigTwoWay(odds.spreadHomePrice, odds.spreadAwayPrice);
      if (dv) return p.pick === 'home' ? dv.probA : dv.probB;
    }
    if (selectedMarketType === '1x2') {
      if (odds?.homeMl != null && odds?.drawMl != null && odds?.awayMl != null) {
        const dv = devigThreeWay(odds.homeMl, odds.drawMl, odds.awayMl);
        if (dv) return p.pick === 'home' ? dv.probHome : p.pick === 'draw' ? dv.probDraw : dv.probAway;
      }
      // Incomplete 3-way book (Draw missing): refuse 2-way normalization
      return null;
    }
    if ((selectedMarketType === 'moneyline' || selectedMarketType === 'draw_no_bet') && odds?.homeMl != null && odds?.awayMl != null) {
      const dv = devigTwoWay(odds.homeMl, odds.awayMl);
      if (dv) return p.pick === 'home' ? dv.probA : dv.probB;
    }
    return p.impliedProb ?? null;
  })();

  const primaryEdgePct =
    primaryDevigProb != null ? roundTo((probVal - primaryDevigProb) * 100, 1) : null;
  const primaryEvPct = p.ev != null ? roundTo(p.ev * 100, 1) : null;

  // Extract projected total / margin from reasoning if not directly attached
  let projectedValue: number | null = p.projectedValue ?? null;
  let edgePts: number | null = p.edgePts ?? null;

  const resolvedLine: number | null =
    p.line != null
      ? p.line
      : isTotalFamilyMarket(selectedMarketType) && odds?.total != null
        ? odds.total
        : isHandicapFamilyMarket(selectedMarketType) && odds?.spread != null
          ? p.pick === 'away'
            ? -odds.spread
            : odds.spread
          : null;

  if (isTotalFamilyMarket(selectedMarketType) && resolvedLine != null) {
    if (projectedValue == null) {
      const match = (p.reasoning || []).join(' ').match(/Projected total\s+([0-9]+(?:\.[0-9]+)?)/i);
      if (match) projectedValue = Number(match[1]);
    }
    if (edgePts == null && projectedValue != null) {
      edgePts = roundTo(p.pick === 'over' ? projectedValue - resolvedLine : resolvedLine - projectedValue, 1);
    }
  } else if (isHandicapFamilyMarket(selectedMarketType) && resolvedLine != null) {
    // Always express projected margin from the SELECTED team's perspective:
    // -X.X = projected loss by X.X, +X.X = projected win by X.X.
    // Identity: selectedProjectedMargin + postedLine === edge_pts for both Home and Away.
    if (projectedValue == null && p.modelMargin != null) {
      const selectedMargin = p.pick === 'away' ? -p.modelMargin : p.modelMargin;
      projectedValue = roundTo(selectedMargin, 1);
    }
    if (edgePts == null && projectedValue != null) {
      edgePts = roundTo(projectedValue + resolvedLine, 1);
    }
  }

  const primarySelection = formatMarketSelection(selectedMarketType, p.pick, p.pickName, resolvedLine);
  const primaryEntry: MarketScopedMetrics = {
    market_type: selectedMarketType,
    sport_key: sportKey,
    period: selectedMarketType === '1x2' ? 'regulation_90m' : 'full_game',
    selection: primarySelection,
    selection_side: p.pick,
    scoring_unit: scoringUnitForSport(sportKey),
    pick: p.pick,
    odds: p.price,
    american: p.american ?? formatAmericanOddsValue(p.price),
    ...(isLineDifferentialMarket(selectedMarketType)
      ? {
          projected_value: projectedValue,
          posted_line: resolvedLine,
          edge_pts: edgePts,
        }
      : {}),
    model_prob: roundTo(probVal, 4),
    market_devigged_prob: primaryDevigProb != null ? roundTo(primaryDevigProb, 4) : null,
    edge_pct: primaryEdgePct,
    ev_pct: primaryEvPct,
    stake_units: p.stakeUnits ?? 0,
    confidence: p.confidence,
    band: p.band,
    band_note: p.bandNote,
    verdict: p.verdict,
    conflicts: p.conflicts ?? 0,
    data_quality: p.dataQuality,
    signals: filterSignalsForMarket(p.signals, selectedMarketType),
    rationale: (p.reasoning || []).filter((line) => isRationaleCleanForMarket(line, selectedMarketType)),
  };
  markets[selectedMarketType] = sanitizeMarketEntry(primaryEntry, item);

  // Also populate sibling moneyline (or 1x2 when drawMl is present) if odds exist and selected != moneyline/1x2
  const siblingMarket: MarketType = odds?.drawMl != null ? '1x2' : 'moneyline';
  if (selectedMarketType !== siblingMarket && odds?.homeMl != null && odds?.awayMl != null) {
    const mlPick = modelHomeVal >= 0.5 ? 'home' : 'away';
    const mlProb = mlPick === 'home' ? modelHomeVal : 1 - modelHomeVal;
    const mlPrice = mlPick === 'home' ? odds.homeMl : odds.awayMl;
    const mlImplied =
      siblingMarket === '1x2'
        ? (() => {
            const dv3 = devigThreeWay(odds.homeMl, odds.drawMl, odds.awayMl);
            return dv3 ? (mlPick === 'home' ? dv3.probHome : dv3.probAway) : null;
          })()
        : (() => {
            const dv2 = devigTwoWay(odds.homeMl, odds.awayMl);
            return dv2 ? (mlPick === 'home' ? dv2.probA : dv2.probB) : null;
          })();
    const mlDec = americanToDecimalOdds(mlPrice);
    const mlEvPct = mlDec != null ? roundTo((mlProb * (mlDec - 1) - (1 - mlProb)) * 100, 1) : null;
    const mlSelection = mlPick === 'home' ? item.home.name : item.away.name;
    const mlEntry: MarketScopedMetrics = {
      market_type: siblingMarket,
      sport_key: sportKey,
      period: siblingMarket === '1x2' ? 'regulation_90m' : 'full_game',
      selection: mlSelection,
      selection_side: mlPick,
      scoring_unit: scoringUnitForSport(sportKey),
      pick: mlPick,
      odds: mlPrice,
      american: formatAmericanOddsValue(mlPrice),
      model_prob: roundTo(mlProb, 4),
      market_devigged_prob: mlImplied != null ? roundTo(mlImplied, 4) : null,
      edge_pct: mlImplied != null ? roundTo((mlProb - mlImplied) * 100, 1) : null,
      ev_pct: mlEvPct,
      stake_units: 0,
      confidence: p.confidence,
      band: p.band,
      band_note: p.bandNote,
      verdict: mlEvPct != null && mlEvPct > 2 ? 'bet' : mlEvPct != null && mlEvPct > -1 ? 'lean' : 'pass',
      conflicts: p.conflicts ?? 0,
      data_quality: p.dataQuality,
      signals: filterSignalsForMarket(p.signals, siblingMarket),
      rationale: [],
    };
    markets[siblingMarket] = sanitizeMarketEntry(mlEntry, item);
  }

  const activePrimary = markets[selectedMarketType];
  return {
    event_id: eventId,
    selected_pick: {
      market_type: selectedMarketType,
      selection: primarySelection,
      period: activePrimary?.period,
      line_value: activePrimary?.posted_line ?? null,
      selection_side: activePrimary?.selection_side || p.pick,
      canonical_key: activePrimary?.canonical_key,
    },
    markets,
  };
}

/**
 * Strictly retrieves the market object for `marketType`.
 * NEVER falls back to `moneyline` when `marketType === 'total'` or `'spread'`.
 */
export function getMarketByType(
  payload: MarketScopedPayload,
  marketType: MarketType
): MarketScopedMetrics | null {
  return payload.markets[marketType] ?? null;
}

export function getSelectedMarket(item: PredictionItem): {
  payload: MarketScopedPayload;
  selectedPick: SelectedPick;
  market: MarketScopedMetrics | null;
} {
  const payload = resolveMarketScopedPayload(item);
  const market = getMarketByType(payload, payload.selected_pick.market_type);
  return {
    payload,
    selectedPick: payload.selected_pick,
    market,
  };
}

/**
 * Normalizes a PredictionItem in-place (returning a new object) so that:
 * 1. `event_id`, `selected_pick`, and `markets` are always present and isolated.
 * 2. `prediction` mirrors `markets[selected_pick.market_type]` strictly with zero
 *    cross-market signal/rationale bleed and enforced pre-publish guard validation.
 */
export function enforceMarketIsolationOnItem(item: PredictionItem): PredictionItem {
  const payload = resolveMarketScopedPayload(item);
  const active = getMarketByType(payload, payload.selected_pick.market_type);

  if (!active || active.locked === true) {
    return {
      ...item,
      event_id: payload.event_id,
      selected_pick: payload.selected_pick,
      markets: payload.markets,
    };
  }

  const syncedEdge =
    active.model_prob != null && active.market_devigged_prob != null
      ? roundTo(active.model_prob - active.market_devigged_prob, 4)
      : item.prediction.edge;

  return {
    ...item,
    event_id: payload.event_id,
    selected_pick: payload.selected_pick,
    markets: payload.markets,
    prediction: {
      ...item.prediction,
      market: active.market_type,
      pick: active.pick ?? item.prediction.pick,
      line: active.posted_line ?? item.prediction.line,
      price: active.odds ?? item.prediction.price,
      american: active.american ?? item.prediction.american,
      prob: active.model_prob ?? item.prediction.prob,
      impliedProb: active.market_devigged_prob ?? item.prediction.impliedProb,
      edge: syncedEdge,
      edgePts: active.edge_pts ?? null,
      projectedValue: active.projected_value ?? null,
      ev: active.ev_pct != null ? roundTo(active.ev_pct / 100, 4) : null,
      confidence: active.confidence ?? item.prediction.confidence,
      band: active.band ?? item.prediction.band,
      bandNote: active.band_note ?? item.prediction.bandNote,
      verdict: active.verdict,
      stakeUnits: active.stake_units ?? item.prediction.stakeUnits,
      signals: active.signals ?? item.prediction.signals,
      reasoning: active.rationale ?? item.prediction.reasoning,
      validation: active.validation,
    },
  };
}
