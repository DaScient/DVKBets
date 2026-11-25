import type {
  ArbOpportunity,
  BookKey,
  BookQuote,
  CrossBookEventAnalysis,
  CrossVenueMarket,
  EvaluatedPlayerProp,
  JurisdictionRule,
  LiveGameState,
  MiddleOpportunity,
  NearArbOpportunity,
  NewsCatalystAttribution,
  PlayerPropQuote,
  QuarantinedQuoteRecord,
  SgpEvaluation,
  SgpLegInput,
  SharpBenchmark,
  SharpRetailEdge,
} from '../src/types/sports.ts';
import type { WeatherContext } from '../src/types/prediction.ts';
import { evaluateMiddleEconomics } from '../src/lib/spec/arb.ts';
import { lostTruePrice } from '../src/lib/spec/clv.ts';
import { devigAuto } from '../src/lib/spec/devig.ts';
import { toDecimal } from '../src/lib/spec/oddsMath.ts';
import { checkMoneylineSpreadSignSanity } from './teamMatching.ts';

/**
 * Pure, unit-testable quantitative models, latency validators, SGP correlation engine,
 * news-to-line-move attribution, cross-venue futures analyzer, and US state compliance engine.
 */

export const QUANT_CONSTANTS = {
  PURE_ARB_IMPLIED_SUM_MAX: 0.996,
  CORRUPT_ML_IMPLIED_SUM_MIN: 0.88,
  /** Extreme alt-line / blowout quote guardrail for arb & middle pairing ([-500, +500]). */
  MAX_PAIR_AMERICAN_ODDS: 500,
  /** Maximum plausible point gap between full-game lines across books (blocks team-total/1H leaks). */
  MAX_SPREAD_MIDDLE_GAP_PTS: 8.0,
  MAX_TOTAL_MIDDLE_GAP_PTS: 12.0,
  PALP_RISK_ROI_PCT: 8.5,
  STALE_QUOTE_AGE_MS: 10 * 60_000, // 10 minutes
  LIVE_STALE_AGE_MS: 20_000, // 20 seconds
  LIVE_PLAY_LAG_THRESHOLD_MS: -5_000, // odds updated >5s before last play
  PACE_TOTAL_DIVERGENCE_FLAG_PTS: 3.5,
  ADVERSE_WIND_KPH: 24,
  ADVERSE_PRECIP_MM: 2.0,
  CROSS_VENUE_DIVERGENCE_PTS: 4.0,
  CROSS_VENUE_MIN_LIQUIDITY_USD: 10_000,
} as const;

export const VERIFIED_SHARP_BOOKS: ReadonlySet<BookKey> = new Set([
  'pinnacle_mirror',
  'sgo_fair',
]);

export function isVerifiedSharpBook(book: BookKey | string | null | undefined): boolean {
  return Boolean(book && VERIFIED_SHARP_BOOKS.has(book as BookKey));
}

/** Reject extreme alt-line / palp artifacts (worse than -500 or +500) before arb/middle pairing. */
export function isWithinPairOddsBounds(american: number | null | undefined): boolean {
  if (american == null || !Number.isFinite(american) || american === 0) return false;
  return Math.abs(american) <= QUANT_CONSTANTS.MAX_PAIR_AMERICAN_ODDS && Math.abs(american) >= 100;
}

export interface NormalizedMarketKey {
  marketType?: string | null;
  period?: string | null;
  participant?: string | null;
}

function normMarketMeta(meta?: NormalizedMarketKey | null): {
  marketType: string;
  period: string;
  participant: string;
} {
  return {
    marketType: String(meta?.marketType || 'full_game').trim().toLowerCase(),
    period: String(meta?.period || 'full_game').trim().toLowerCase(),
    participant: String(meta?.participant || 'all').trim().toLowerCase(),
  };
}

/** Exact market-key matching: market_type, period, and participant must match identically. */
export function marketsMatchExactly(
  a?: NormalizedMarketKey | null,
  b?: NormalizedMarketKey | null
): boolean {
  const ma = normMarketMeta(a);
  const mb = normMarketMeta(b);
  return (
    ma.marketType === mb.marketType &&
    ma.period === mb.period &&
    ma.participant === mb.participant
  );
}

function maxMiddleGapForDomain(domain: string, market: 'spread' | 'total'): number {
  const d = (domain || '').toLowerCase();
  if (market === 'spread') {
    if (d === 'nhl' || d === 'mlb' || d === 'soccer') return 2.5;
    return QUANT_CONSTANTS.MAX_SPREAD_MIDDLE_GAP_PTS;
  }
  if (d === 'nhl' || d === 'mlb' || d === 'soccer') return 2.5;
  if (d === 'nfl' || d === 'ncaaf') return 7.5;
  return QUANT_CONSTANTS.MAX_TOTAL_MIDDLE_GAP_PTS;
}

const SHARP_BOOK_LABELS: Record<string, string> = {
  fanduel: 'FanDuel',
  draftkings: 'DraftKings',
  fanatics: 'Fanatics',
  betmgm: 'BetMGM',
  caesars: 'Caesars',
  pinnacle_mirror: 'Pinnacle',
  sgo_fair: 'SGO Fair',
  espn: 'ESPN Scoreboard Consensus',
  prizepicks: 'PrizePicks',
  underdog: 'Underdog',
};

const NFL_MARGIN_HIT_PCT: Record<number, number> = {
  1: 4.2,
  2: 2.8,
  3: 15.0,
  4: 4.8,
  5: 3.2,
  6: 5.2,
  7: 9.2,
  8: 3.0,
  9: 2.3,
  10: 5.5,
  11: 2.2,
  12: 2.0,
  13: 2.0,
  14: 4.5,
  17: 3.2,
};

function computeMiddleFeasibilityScore(params: {
  domain: string;
  market: 'spread' | 'total';
  lineA: number;
  lineB: number;
  windowType: 'double_win' | 'win_push';
  breakevenWindowProbPct: number;
}): number {
  const d = (params.domain || '').toLowerCase();
  const isFootball = d === 'nfl' || d === 'ncaaf';
  const lowBound =
    params.market === 'spread'
      ? Math.min(-params.lineA, params.lineB)
      : Math.min(params.lineA, params.lineB);
  const highBound =
    params.market === 'spread'
      ? Math.max(-params.lineA, params.lineB)
      : Math.max(params.lineA, params.lineB);

  let estWindowHitPct = 0;
  const startInt = Math.ceil(lowBound);
  const endInt = Math.floor(highBound);
  for (let m = startInt; m <= endInt; m++) {
    const isStrictInterior = m > lowBound + 1e-6 && m < highBound - 1e-6;
    const isPushBoundary =
      Math.abs(m - lowBound) < 1e-6 || Math.abs(m - highBound) < 1e-6;
    if (!isStrictInterior && !(params.windowType === 'win_push' && isPushBoundary)) {
      continue;
    }
    if (params.market === 'spread' && isFootball) {
      const absM = Math.abs(m);
      const base = NFL_MARGIN_HIT_PCT[absM] ?? (absM <= 21 ? 1.8 : 0.9);
      estWindowHitPct += d === 'ncaaf' ? base * 0.85 : base;
    } else if (params.market === 'total' && isFootball) {
      const nflKeyTotals = new Set([37, 40, 41, 43, 44, 45, 47, 48, 51, 54]);
      estWindowHitPct += nflKeyTotals.has(m) ? 3.8 : 2.6;
    } else if (d === 'nhl' || d === 'mlb' || d === 'soccer') {
      estWindowHitPct += 11.0;
    } else {
      estWindowHitPct += 3.1;
    }
  }

  return Number((estWindowHitPct - params.breakevenWindowProbPct).toFixed(2));
}

/**
 * Quarantine check for corrupted two-way moneyline pairs (e.g., team-prefix outcome
 * collision copying +2200 onto both sides, or severe PALP with impliedSum < 0.88).
 */
export function isCorruptTwoWayMoneyline(
  priceA: number | null | undefined,
  priceB: number | null | undefined
): { corrupt: boolean; reason: string | null; impliedSum: number | null } {
  const decA = americanToDecimal(priceA);
  const decB = americanToDecimal(priceB);
  if (!decA || !decB || priceA == null || priceB == null) {
    return { corrupt: false, reason: null, impliedSum: null };
  }
  const impliedSum = Number((1 / decA + 1 / decB).toFixed(4));
  if (priceA > 0 && priceB > 0 && priceA === priceB) {
    return {
      corrupt: true,
      reason: `Identical underdog prices on both sides (+${priceA} / +${priceB})`,
      impliedSum,
    };
  }
  if (impliedSum < QUANT_CONSTANTS.CORRUPT_ML_IMPLIED_SUM_MIN) {
    return {
      corrupt: true,
      reason: `Corrupt two-way moneyline impliedSum ${impliedSum.toFixed(4)} < ${QUANT_CONSTANTS.CORRUPT_ML_IMPLIED_SUM_MIN}`,
      impliedSum,
    };
  }
  return { corrupt: false, reason: null, impliedSum };
}

export function americanToDecimal(american: number | null | undefined): number | null {
  if (american == null || !Number.isFinite(american) || american === 0) return null;
  if (american > 0) return Number((1 + american / 100).toFixed(4));
  return Number((1 + 100 / Math.abs(american)).toFixed(4));
}

export function decimalToAmerican(decimal: number | null | undefined): string | null {
  if (decimal == null || !Number.isFinite(decimal) || decimal <= 1.0005) return null;
  if (decimal >= 2.0) return `+${Math.round((decimal - 1) * 100)}`;
  return `${Math.round(-100 / (decimal - 1))}`;
}

/**
 * Retail vig share of a claimed edge, in points. De-vigging the *retail* pair is
 * the only way to know whether the gap to the sharp no-vig prob is mispricing or
 * the book's margin; a null means the pair was incomplete.
 */
function vigSharePts(homeAmerican: number | null, awayAmerican: number | null): number | null {
  const home = toDecimal(homeAmerican ?? null, 'american');
  const away = toDecimal(awayAmerican ?? null, 'american');
  const yardstick = lostTruePrice(home, away);
  if (yardstick.vig === 0) return null;
  return Number((yardstick.edgeLeftOnTable * 100).toFixed(2));
}

export function americanToRawImplied(american: number | null | undefined): number | null {
  if (american == null || !Number.isFinite(american) || american === 0) return null;
  if (american > 0) return 100 / (american + 100);
  const abs = Math.abs(american);
  return abs / (abs + 100);
}

export function devigTwoWay(
  priceA: number | null | undefined,
  priceB: number | null | undefined
): {
  probA: number;
  probB: number;
  vigPct: number;
  overround: number;
  method: 'shin' | 'power' | 'multiplicative' | 'additive';
} | null {
  const decA = americanToDecimal(priceA);
  const decB = americanToDecimal(priceB);
  if (decA == null || decB == null || decA <= 1 || decB <= 1) return null;
  const dv = devigAuto([decA, decB]);
  if (!dv || dv.probs.length < 2) return null;
  const overround = 1 + dv.overround;
  return {
    probA: Number(dv.probs[0].toFixed(4)),
    probB: Number(dv.probs[1].toFixed(4)),
    vigPct: Number((Math.max(0, dv.overround) * 100).toFixed(2)),
    overround: Number(overround.toFixed(4)),
    method: dv.method,
  };
}

/**
 * Integer-rounded $100 stake split across two opposite outcomes with decimal odds decA and decB.
 * Guarantees stakeA + stakeB === 100.
 */
export function computeStakeSplit100(
  decA: number,
  decB: number
): { stakeA: number; stakeB: number; impliedSum: number; roiPct: number; expectedProfit100: number } {
  const invA = 1 / decA;
  const invB = 1 / decB;
  const impliedSum = invA + invB;
  const rawStakeA = (invA / impliedSum) * 100;
  const stakeA = Math.min(99, Math.max(1, Math.round(rawStakeA)));
  const stakeB = 100 - stakeA;
  const payoutA = stakeA * decA;
  const payoutB = stakeB * decB;
  const minPayout = Math.min(payoutA, payoutB);
  const expectedProfit100 = Number((minPayout - 100).toFixed(2));
  const roiPct = Number((((1 / impliedSum) - 1) * 100).toFixed(2));
  return {
    stakeA,
    stakeB,
    impliedSum: Number(impliedSum.toFixed(4)),
    roiPct,
    expectedProfit100,
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

// ============================================================================
// 1. CROSS-BOOK LINE SHOPPING, SHARP DE-VIG, ARBITRAGE & MIDDLES
// ============================================================================

export function analyzeCrossBookEfficiency(params: {
  eventId: string;
  eventName: string;
  domain: string;
  league: string;
  start: string;
  startLocal?: string | null;
  status?: 'scheduled' | 'in_progress' | 'final';
  isLive?: boolean;
  neutralSite?: boolean;
  homeName: string;
  awayName: string;
  quotes: BookQuote[];
  nowMs?: number;
}): CrossBookEventAnalysis {
  const nowMs = params.nowMs ?? Date.now();
  const rawQuotes = params.quotes.filter(Boolean);

  // Quarantine corrupted single-book two-way moneylines (+X / +X or impliedSum < 0.88)
  // so they NEVER pollute sharp consensus or generate fake top-board arbs.
  const quarantinedQuotes: QuarantinedQuoteRecord[] = [];
  const quotes: BookQuote[] = rawQuotes.map((q) => {
    if (q.moneyline?.homePrice != null && q.moneyline.awayPrice != null) {
      const check = isCorruptTwoWayMoneyline(q.moneyline.homePrice, q.moneyline.awayPrice);
      if (check.corrupt) {
        quarantinedQuotes.push({
          book: q.book,
          market: 'moneyline',
          homePrice: q.moneyline.homePrice,
          awayPrice: q.moneyline.awayPrice,
          impliedSum: check.impliedSum,
          reason: check.reason || 'Corrupt two-way moneyline quote',
        });
        return { ...q, moneyline: null };
      }
    }
    return q;
  });

  // Collect all valid (non-quarantined) two-way moneyline de-vigged entries
  interface DeviggedMlEntry {
    book: BookKey;
    probHome: number;
    probAway: number;
    vigPct: number;
    method: 'shin' | 'power' | 'multiplicative' | 'additive';
    homePrice: number;
    awayPrice: number;
    updatedAt: number;
  }

  const validMlEntries: DeviggedMlEntry[] = [];
  const spreads: number[] = [];
  const totals: number[] = [];
  let latestTs = 0;

  for (const q of quotes) {
    latestTs = Math.max(latestTs, q.updatedAt || 0);
    if (
      q.spread?.homePoint != null &&
      marketsMatchExactly(q.spread, { marketType: 'full_game', period: 'full_game', participant: 'all' })
    ) {
      spreads.push(q.spread.homePoint);
    }
    if (
      q.total?.point != null &&
      marketsMatchExactly(q.total, { marketType: 'full_game', period: 'full_game', participant: 'all' })
    ) {
      totals.push(q.total.point);
    }
    if (
      q.moneyline?.homePrice != null &&
      q.moneyline.awayPrice != null &&
      marketsMatchExactly(q.moneyline, { marketType: 'full_game', period: 'full_game', participant: 'all' })
    ) {
      const dv = devigTwoWay(q.moneyline.homePrice, q.moneyline.awayPrice);
      if (dv) {
        validMlEntries.push({
          book: q.book,
          probHome: dv.probA,
          probAway: dv.probB,
          vigPct: dv.vigPct,
          method: dv.method,
          homePrice: q.moneyline.homePrice,
          awayPrice: q.moneyline.awayPrice,
          updatedAt: q.updatedAt,
        });
      }
    }
  }

  // Build sharp benchmark strictly prioritizing verified sharp anchors (Pinnacle Mirror, then SGO Fair).
  // Soft retail books (DraftKings, FanDuel, ESPN BET, BetMGM, etc.) are NEVER marked verifiedSharp
  // and NEVER serve as the fair-value denominator in +EV calculations.
  let sharpBenchmark: SharpBenchmark | null = null;
  const pinny = quotes.find((q) => q.book === 'pinnacle_mirror');
  const pinnyMl = validMlEntries.find((e) => e.book === 'pinnacle_mirror');
  const sgoFair = quotes.find((q) => q.book === 'sgo_fair');
  const sgoFairMl = validMlEntries.find((e) => e.book === 'sgo_fair');
  const verifiedAnchorQuote = pinnyMl ? pinny : sgoFairMl ? sgoFair : null;
  const verifiedAnchorMl = pinnyMl ?? sgoFairMl ?? null;

  if (verifiedAnchorQuote && verifiedAnchorMl) {
    const ltp = lostTruePrice(
      toDecimal(verifiedAnchorMl.homePrice, 'american'),
      toDecimal(verifiedAnchorMl.awayPrice, 'american'),
      verifiedAnchorMl.method
    );
    sharpBenchmark = {
      anchorBook: verifiedAnchorMl.book,
      sourceType: verifiedAnchorMl.book === 'pinnacle_mirror' ? 'pinnacle_mirror' : 'sgo_fair',
      verifiedSharp: true,
      devigMethod: verifiedAnchorMl.method,
      neutralSite: Boolean(params.neutralSite),
      homeNoVigProb: verifiedAnchorMl.probHome,
      awayNoVigProb: verifiedAnchorMl.probAway,
      vigPct: verifiedAnchorMl.vigPct,
      spreadPoint: verifiedAnchorQuote.spread?.homePoint ?? null,
      totalPoint: verifiedAnchorQuote.total?.point ?? null,
      // Single consistent fair probability across both homeNoVigProb and lostTruePrice
      lostTruePrice: {
        trueProbHome: verifiedAnchorMl.probHome,
        trueProbAway: verifiedAnchorMl.probAway,
        edgeLeftOnTable: ltp.edgeLeftOnTable,
        vig: ltp.vig,
      },
      updatedAt: verifiedAnchorMl.updatedAt,
    };
  } else if (validMlEntries.length > 0) {
    // Informational retail consensus ONLY (verifiedSharp: false; never used as +EV sharp denominator)
    const medHome = median(validMlEntries.map((e) => e.probHome));
    const medAway = median(validMlEntries.map((e) => e.probAway));
    if (medHome != null && medAway != null && medHome + medAway > 0) {
      const norm = medHome + medAway;
      const rep = validMlEntries[0];
      const normHome = Number((medHome / norm).toFixed(4));
      const normAway = Number((medAway / norm).toFixed(4));
      const medVig = median(validMlEntries.map((e) => e.vigPct));
      sharpBenchmark = {
        anchorBook: rep.book,
        sourceType: validMlEntries.length >= 2 ? 'consensus_devig' : 'single_book',
        verifiedSharp: false,
        devigMethod: rep.method,
        neutralSite: Boolean(params.neutralSite),
        homeNoVigProb: normHome,
        awayNoVigProb: normAway,
        vigPct: medVig != null ? Number(medVig.toFixed(2)) : null,
        spreadPoint: median(spreads),
        totalPoint: median(totals),
        // Standardize de-vigged fair prob so lostTruePrice never contradicts homeNoVigProb
        lostTruePrice: {
          trueProbHome: normHome,
          trueProbAway: normAway,
          edgeLeftOnTable: medVig != null ? Number((medVig / 200).toFixed(4)) : 0,
          vig: medVig != null ? Number((medVig / 100).toFixed(4)) : 0,
        },
        updatedAt: latestTs || nowMs,
      };
    }
  }

  // Pre-calibration Moneyline-to-Spread Sign Sanity Check across all ingested book quotes:
  // If consensus moneyline favorite/underdog polarity contradicts a book's spread sign,
  // immediately quarantine that spread as SIGN_MISMATCH so it is never scored as arb/value/+EV.
  const consensusHomeMl =
    pinnyMl?.homePrice ??
    (validMlEntries.length > 0 ? median(validMlEntries.map((e) => e.homePrice)) : null);
  const consensusAwayMl =
    pinnyMl?.awayPrice ??
    (validMlEntries.length > 0 ? median(validMlEntries.map((e) => e.awayPrice)) : null);

  for (let qi = 0; qi < quotes.length; qi++) {
    const q = quotes[qi];
    if (!q.spread) continue;
    const signCheck = checkMoneylineSpreadSignSanity({
      homeMl: q.moneyline?.homePrice ?? consensusHomeMl,
      awayMl: q.moneyline?.awayPrice ?? consensusAwayMl,
      homeSpread: q.spread.homePoint,
      awaySpread: q.spread.awayPoint,
      homeTeam: params.homeName,
      awayTeam: params.awayName,
    });
    if (!signCheck.ok) {
      quarantinedQuotes.push({
        book: q.book,
        market: 'spread',
        reason: signCheck.reason || 'SIGN_MISMATCH: spread sign contradicts consensus moneyline.',
        homePrice: q.spread.homePrice,
        awayPrice: q.spread.awayPrice,
        impliedSum: null,
      });
      quotes[qi] = { ...q, spread: null };
    }
  }

  const arbs: ArbOpportunity[] = [];
  const quarantinedArbs: ArbOpportunity[] = [];
  const middles: MiddleOpportunity[] = [];
  const nearArbs: NearArbOpportunity[] = [];
  const sharpEdges: SharpRetailEdge[] = [];
  const altLadderFlags: string[] = [];

  // Sharp-vs-Retail Edges & Opening Line Movement:
  // STRICT INVARIANT: Only verified sharp anchors (Pinnacle Mirror or SGO Fair) may serve as the
  // fair-value denominator in +EV calculations. Soft retail books (DraftKings, FanDuel, ESPN BET,
  // BetMGM, Caesars, Fanatics) must NEVER grade one another as "Sharp Consensus".
  if (verifiedAnchorMl) {
    const refHomeProb = verifiedAnchorMl.probHome;
    const refAwayProb = verifiedAnchorMl.probAway;
    const refAnchorBook = verifiedAnchorMl.book;
    const refSourceLabel =
      refAnchorBook === 'pinnacle_mirror' ? 'Pinnacle' : 'SGO Fair';

    for (const q of quotes) {
      if (
        !q.moneyline ||
        (q.moneyline.homePrice == null && q.moneyline.awayPrice == null) ||
        isVerifiedSharpBook(q.book)
      ) {
        continue;
      }
      if (!marketsMatchExactly(q.moneyline, verifiedAnchorQuote?.moneyline)) {
        continue;
      }

    if (q.moneyline.homePrice != null) {
      const rawHome = americanToRawImplied(q.moneyline.homePrice);
      if (rawHome != null) {
        const edgePts = Number(((rawHome - refHomeProb) * 100).toFixed(2));
        const openMove =
          q.openLine?.homeMl != null
            ? Number((q.moneyline.homePrice - q.openLine.homeMl).toFixed(1))
            : null;
        sharpEdges.push({
          eventId: params.eventId,
          eventName: params.eventName,
          domain: params.domain,
          league: params.league,
          market: 'moneyline',
          sideLabel: `${params.homeName} ML`,
          retailBook: q.book,
          retailPrice: q.moneyline.homePrice,
          retailImpliedProb: Number(rawHome.toFixed(4)),
          sharpAnchorBook: refAnchorBook,
          sharpSourceLabel: refSourceLabel,
          sharpNoVigProb: refHomeProb,
          edgeVsSharpPts: edgePts,
          vigComponentPts: vigSharePts(q.moneyline.homePrice, q.moneyline.awayPrice),
          openMovement: openMove,
          isLive: params.isLive,
          startLocal: params.startLocal ?? null,
        });
      }
    }
    if (q.moneyline.awayPrice != null) {
      const rawAway = americanToRawImplied(q.moneyline.awayPrice);
      if (rawAway != null) {
        const edgePts = Number(((rawAway - refAwayProb) * 100).toFixed(2));
        const openMove =
          q.openLine?.awayMl != null
            ? Number((q.moneyline.awayPrice - q.openLine.awayMl).toFixed(1))
            : null;
        sharpEdges.push({
          eventId: params.eventId,
          eventName: params.eventName,
          domain: params.domain,
          league: params.league,
          market: 'moneyline',
          sideLabel: `${params.awayName} ML`,
          retailBook: q.book,
          retailPrice: q.moneyline.awayPrice,
          retailImpliedProb: Number(rawAway.toFixed(4)),
          sharpAnchorBook: refAnchorBook,
          sharpSourceLabel: refSourceLabel,
          sharpNoVigProb: refAwayProb,
          edgeVsSharpPts: edgePts,
          vigComponentPts: vigSharePts(q.moneyline.homePrice, q.moneyline.awayPrice),
          openMovement: openMove,
          isLive: params.isLive,
          startLocal: params.startLocal ?? null,
        });
      }
    }
    }
  }

  // Helper to evaluate two-way cross-book pair on exact matching lines with odds-bounds guard
  const evaluateExactPair = (pair: {
    market: 'moneyline' | 'spread' | 'total';
    line: number | null;
    sideALabel: string;
    bookA: BookKey;
    priceA: number;
    updatedA: number;
    sideBLabel: string;
    bookB: BookKey;
    priceB: number;
    updatedB: number;
  }) => {
    if (pair.bookA === pair.bookB) return;
    // Filter out extreme alt-line / blowout / palp quotes (worse than -500 or +500)
    if (!isWithinPairOddsBounds(pair.priceA) || !isWithinPairOddsBounds(pair.priceB)) return;
    const decA = americanToDecimal(pair.priceA);
    const decB = americanToDecimal(pair.priceB);
    if (!decA || !decB) return;

    const split = computeStakeSplit100(decA, decB);
    const maxQuoteAgeMs = Math.max(
      0,
      nowMs - Math.min(pair.updatedA || nowMs, pair.updatedB || nowMs)
    );

    // Quarantine corrupt two-way moneyline pairs (+X / +X or impliedSum < 0.88)
    if (pair.market === 'moneyline') {
      const corruptCheck = isCorruptTwoWayMoneyline(pair.priceA, pair.priceB);
      if (corruptCheck.corrupt) {
        quarantinedArbs.push({
          id: `quarantine-${params.eventId}-${pair.market}-${pair.bookA}-${pair.bookB}-${pair.line ?? 'ml'}`,
          eventId: params.eventId,
          eventName: params.eventName,
          domain: params.domain,
          league: params.league,
          start: params.start,
          startLocal: params.startLocal ?? null,
          status: params.status,
          isLive: params.isLive,
          market: pair.market,
          line: pair.line,
          sideALabel: pair.sideALabel,
          bookA: pair.bookA,
          priceA: pair.priceA,
          decimalA: decA,
          sideBLabel: pair.sideBLabel,
          bookB: pair.bookB,
          priceB: pair.priceB,
          decimalB: decB,
          impliedSum: split.impliedSum,
          roiPct: split.roiPct,
          stakeA100: split.stakeA,
          stakeB100: split.stakeB,
          expectedProfit100: split.expectedProfit100,
          palpRisk: true,
          staleWarning: maxQuoteAgeMs > QUANT_CONSTANTS.STALE_QUOTE_AGE_MS,
          maxQuoteAgeMs,
          quarantined: true,
          quarantineReason: corruptCheck.reason,
          updatedAt: Math.min(pair.updatedA || nowMs, pair.updatedB || nowMs),
        });
        return;
      }
    }

    if (split.impliedSum < QUANT_CONSTANTS.PURE_ARB_IMPLIED_SUM_MAX) {
      arbs.push({
        id: `arb-${params.eventId}-${pair.market}-${pair.bookA}-${pair.bookB}-${pair.line ?? 'ml'}`,
        eventId: params.eventId,
        eventName: params.eventName,
        domain: params.domain,
        league: params.league,
        start: params.start,
        startLocal: params.startLocal ?? null,
        status: params.status,
        isLive: params.isLive,
        market: pair.market,
        line: pair.line,
        sideALabel: pair.sideALabel,
        bookA: pair.bookA,
        priceA: pair.priceA,
        decimalA: decA,
        sideBLabel: pair.sideBLabel,
        bookB: pair.bookB,
        priceB: pair.priceB,
        decimalB: decB,
        impliedSum: split.impliedSum,
        roiPct: split.roiPct,
        stakeA100: split.stakeA,
        stakeB100: split.stakeB,
        expectedProfit100: split.expectedProfit100,
        palpRisk: split.roiPct > QUANT_CONSTANTS.PALP_RISK_ROI_PCT,
        staleWarning: maxQuoteAgeMs > QUANT_CONSTANTS.STALE_QUOTE_AGE_MS,
        maxQuoteAgeMs,
        updatedAt: Math.min(pair.updatedA || nowMs, pair.updatedB || nowMs),
      });
    } else if (split.impliedSum <= 1.06) {
      nearArbs.push({
        id: `near-${params.eventId}-${pair.market}-${pair.bookA}-${pair.bookB}-${pair.line ?? 'ml'}`,
        eventId: params.eventId,
        eventName: params.eventName,
        domain: params.domain,
        league: params.league,
        market: pair.market,
        line: pair.line,
        sideALabel: pair.sideALabel,
        bookA: pair.bookA,
        priceA: pair.priceA,
        sideBLabel: pair.sideBLabel,
        bookB: pair.bookB,
        priceB: pair.priceB,
        impliedSum: split.impliedSum,
        holdPct: Number(((split.impliedSum - 1) * 100).toFixed(2)),
        stakeA100: split.stakeA,
        stakeB100: split.stakeB,
      });
    }
  };

  // Cross-book pairwise comparisons (Moneyline, Spread, Total)
  for (let i = 0; i < quotes.length; i++) {
    for (let j = i + 1; j < quotes.length; j++) {
      const a = quotes[i];
      const b = quotes[j];
      if (a.book === b.book || a.book === 'sgo_fair' || b.book === 'sgo_fair') continue;

      // 1. Moneyline (both orientations — exact marketType/period/participant match required)
      if (marketsMatchExactly(a.moneyline, b.moneyline)) {
        if (a.moneyline?.homePrice != null && b.moneyline?.awayPrice != null) {
          evaluateExactPair({
            market: 'moneyline',
            line: null,
            sideALabel: `${params.homeName} ML`,
            bookA: a.book,
            priceA: a.moneyline.homePrice,
            updatedA: a.updatedAt,
            sideBLabel: `${params.awayName} ML`,
            bookB: b.book,
            priceB: b.moneyline.awayPrice,
            updatedB: b.updatedAt,
          });
        }
        if (b.moneyline?.homePrice != null && a.moneyline?.awayPrice != null) {
          evaluateExactPair({
            market: 'moneyline',
            line: null,
            sideALabel: `${params.homeName} ML`,
            bookA: b.book,
            priceA: b.moneyline.homePrice,
            updatedA: b.updatedAt,
            sideBLabel: `${params.awayName} ML`,
            bookB: a.book,
            priceB: a.moneyline.awayPrice,
            updatedB: a.updatedAt,
          });
        }
      }

      // 2. Spread: exact market_type/period/participant + odds bounds [-500, +500] required
      const maxSpreadGap = maxMiddleGapForDomain(params.domain, 'spread');
      if (
        a.spread &&
        b.spread &&
        marketsMatchExactly(a.spread, b.spread)
      ) {
        if (
          a.spread.homePoint != null &&
          b.spread.awayPoint != null &&
          a.spread.homePrice != null &&
          b.spread.awayPrice != null
        ) {
          const homePt = a.spread.homePoint;
          const awayPt = b.spread.awayPoint;
          if (Math.abs(homePt + awayPt) < 0.001) {
            evaluateExactPair({
              market: 'spread',
              line: homePt,
              sideALabel: `${params.homeName} ${homePt > 0 ? `+${homePt}` : homePt}`,
              bookA: a.book,
              priceA: a.spread.homePrice,
              updatedA: a.updatedAt,
              sideBLabel: `${params.awayName} ${awayPt > 0 ? `+${awayPt}` : awayPt}`,
              bookB: b.book,
              priceB: b.spread.awayPrice,
              updatedB: b.updatedAt,
            });
          } else if (
            homePt + awayPt > 0 &&
            homePt + awayPt <= maxSpreadGap &&
            isWithinPairOddsBounds(a.spread.homePrice) &&
            isWithinPairOddsBounds(b.spread.awayPrice)
          ) {
            const gapPoints = Number((homePt + awayPt).toFixed(2));
            const decA = americanToDecimal(a.spread.homePrice);
            const decB = americanToDecimal(b.spread.awayPrice);
            if (decA && decB) {
              const split = computeStakeSplit100(decA, decB);
              const pushLeg =
                Math.abs(homePt % 1) < 1e-6 && Math.abs(awayPt % 1) > 1e-6
                  ? 'A'
                  : Math.abs(awayPt % 1) < 1e-6 && Math.abs(homePt % 1) > 1e-6
                    ? 'B'
                    : null;
              const econ = evaluateMiddleEconomics({
                decimalA: decA,
                decimalB: decB,
                gapPoints,
                pushLeg,
              });
              const feasibilityScore = econ
                ? computeMiddleFeasibilityScore({
                    domain: params.domain,
                    market: 'spread',
                    lineA: homePt,
                    lineB: awayPt,
                    windowType: econ.windowType,
                    breakevenWindowProbPct: econ.breakevenWindowProbPct,
                  })
                : undefined;
              middles.push({
                id: `mid-sp-${params.eventId}-${a.book}-${b.book}-${homePt}-${awayPt}`,
                eventId: params.eventId,
                eventName: params.eventName,
                domain: params.domain,
                league: params.league,
                start: params.start,
                market: 'spread',
                sideALabel: `${params.homeName} ${homePt > 0 ? `+${homePt}` : homePt}`,
                bookA: a.book,
                lineA: homePt,
                priceA: a.spread.homePrice,
                sideBLabel: `${params.awayName} ${awayPt > 0 ? `+${awayPt}` : awayPt}`,
                bookB: b.book,
                lineB: awayPt,
                priceB: b.spread.awayPrice,
                gapPoints,
                holdCostPct: Number(((split.impliedSum - 1) * 100).toFixed(2)),
                stakeA100: econ ? econ.stakeA100 : split.stakeA,
                stakeB100: econ ? econ.stakeB100 : split.stakeB,
                ...(econ
                  ? {
                      windowType: econ.windowType,
                      missLossWorst: econ.missLossWorst,
                      windowNetProfit: econ.windowNetProfit,
                      breakevenWindowProbPct: econ.breakevenWindowProbPct,
                      feasibilityScore,
                    }
                  : {}),
                middleWindowText: `${gapPoints} pt spread middle (${params.homeName} ${homePt > 0 ? `+${homePt}` : homePt} vs ${params.awayName} ${awayPt > 0 ? `+${awayPt}` : awayPt})`,
              });
            }
          }
        }

        if (
          b.spread.homePoint != null &&
          a.spread.awayPoint != null &&
          b.spread.homePrice != null &&
          a.spread.awayPrice != null
        ) {
          const homePt = b.spread.homePoint;
          const awayPt = a.spread.awayPoint;
          if (Math.abs(homePt + awayPt) < 0.001) {
            evaluateExactPair({
              market: 'spread',
              line: homePt,
              sideALabel: `${params.homeName} ${homePt > 0 ? `+${homePt}` : homePt}`,
              bookA: b.book,
              priceA: b.spread.homePrice,
              updatedA: b.updatedAt,
              sideBLabel: `${params.awayName} ${awayPt > 0 ? `+${awayPt}` : awayPt}`,
              bookB: a.book,
              priceB: a.spread.awayPrice,
              updatedB: a.updatedAt,
            });
          } else if (
            homePt + awayPt > 0 &&
            homePt + awayPt <= maxSpreadGap &&
            isWithinPairOddsBounds(b.spread.homePrice) &&
            isWithinPairOddsBounds(a.spread.awayPrice)
          ) {
            const gapPoints = Number((homePt + awayPt).toFixed(2));
            const decA = americanToDecimal(b.spread.homePrice);
            const decB = americanToDecimal(a.spread.awayPrice);
            if (decA && decB) {
              const split = computeStakeSplit100(decA, decB);
              const pushLeg =
                Math.abs(homePt % 1) < 1e-6 && Math.abs(awayPt % 1) > 1e-6
                  ? 'A'
                  : Math.abs(awayPt % 1) < 1e-6 && Math.abs(homePt % 1) > 1e-6
                    ? 'B'
                    : null;
              const econ = evaluateMiddleEconomics({
                decimalA: decA,
                decimalB: decB,
                gapPoints,
                pushLeg,
              });
              const feasibilityScore = econ
                ? computeMiddleFeasibilityScore({
                    domain: params.domain,
                    market: 'spread',
                    lineA: homePt,
                    lineB: awayPt,
                    windowType: econ.windowType,
                    breakevenWindowProbPct: econ.breakevenWindowProbPct,
                  })
                : undefined;
              middles.push({
                id: `mid-sp-${params.eventId}-${b.book}-${a.book}-${homePt}-${awayPt}`,
                eventId: params.eventId,
                eventName: params.eventName,
                domain: params.domain,
                league: params.league,
                start: params.start,
                market: 'spread',
                sideALabel: `${params.homeName} ${homePt > 0 ? `+${homePt}` : homePt}`,
                bookA: b.book,
                lineA: homePt,
                priceA: b.spread.homePrice,
                sideBLabel: `${params.awayName} ${awayPt > 0 ? `+${awayPt}` : awayPt}`,
                bookB: a.book,
                lineB: awayPt,
                priceB: a.spread.awayPrice,
                gapPoints,
                holdCostPct: Number(((split.impliedSum - 1) * 100).toFixed(2)),
                stakeA100: econ ? econ.stakeA100 : split.stakeA,
                stakeB100: econ ? econ.stakeB100 : split.stakeB,
                ...(econ
                  ? {
                      windowType: econ.windowType,
                      missLossWorst: econ.missLossWorst,
                      windowNetProfit: econ.windowNetProfit,
                      breakevenWindowProbPct: econ.breakevenWindowProbPct,
                      feasibilityScore,
                    }
                  : {}),
                middleWindowText: `${gapPoints} pt spread middle (${params.homeName} ${homePt > 0 ? `+${homePt}` : homePt} vs ${params.awayName} ${awayPt > 0 ? `+${awayPt}` : awayPt})`,
              });
            }
          }
        }
      }

      // 3. Totals: exact market_type/period/participant + odds bounds [-500, +500] + gap sanity cap
      const maxTotalGap = maxMiddleGapForDomain(params.domain, 'total');
      if (
        a.total?.point != null &&
        b.total?.point != null &&
        marketsMatchExactly(a.total, b.total)
      ) {
        const ptA = a.total.point;
        const ptB = b.total.point;
        if (Math.abs(ptA - ptB) < 0.001) {
          if (a.total.overPrice != null && b.total.underPrice != null) {
            evaluateExactPair({
              market: 'total',
              line: ptA,
              sideALabel: `Over ${ptA}`,
              bookA: a.book,
              priceA: a.total.overPrice,
              updatedA: a.updatedAt,
              sideBLabel: `Under ${ptB}`,
              bookB: b.book,
              priceB: b.total.underPrice,
              updatedB: b.updatedAt,
            });
          }
          if (b.total.overPrice != null && a.total.underPrice != null) {
            evaluateExactPair({
              market: 'total',
              line: ptA,
              sideALabel: `Over ${ptB}`,
              bookA: b.book,
              priceA: b.total.overPrice,
              updatedA: b.updatedAt,
              sideBLabel: `Under ${ptA}`,
              bookB: a.book,
              priceB: a.total.underPrice,
              updatedB: a.updatedAt,
            });
          }
        } else {
          // Check Over at lower total vs Under at higher total
          const low = ptA < ptB ? a : b;
          const high = ptA < ptB ? b : a;
          const lowPt = Math.min(ptA, ptB);
          const highPt = Math.max(ptA, ptB);
          if (
            low.total?.overPrice != null &&
            high.total?.underPrice != null &&
            isWithinPairOddsBounds(low.total.overPrice) &&
            isWithinPairOddsBounds(high.total.underPrice)
          ) {
            const gapPoints = Number((highPt - lowPt).toFixed(2));
            const decA = americanToDecimal(low.total.overPrice);
            const decB = americanToDecimal(high.total.underPrice);
            if (gapPoints > 0 && gapPoints <= maxTotalGap && decA && decB) {
              const split = computeStakeSplit100(decA, decB);
              const pushLeg =
                Math.abs(lowPt % 1) < 1e-6 && Math.abs(highPt % 1) > 1e-6
                  ? 'A'
                  : Math.abs(highPt % 1) < 1e-6 && Math.abs(lowPt % 1) > 1e-6
                    ? 'B'
                    : null;
              const econ = evaluateMiddleEconomics({
                decimalA: decA,
                decimalB: decB,
                gapPoints,
                pushLeg,
              });
              const feasibilityScore = econ
                ? computeMiddleFeasibilityScore({
                    domain: params.domain,
                    market: 'total',
                    lineA: lowPt,
                    lineB: highPt,
                    windowType: econ.windowType,
                    breakevenWindowProbPct: econ.breakevenWindowProbPct,
                  })
                : undefined;
              middles.push({
                id: `mid-tot-${params.eventId}-${low.book}-${high.book}-${lowPt}-${highPt}`,
                eventId: params.eventId,
                eventName: params.eventName,
                domain: params.domain,
                league: params.league,
                start: params.start,
                market: 'total',
                sideALabel: `Over ${lowPt}`,
                bookA: low.book,
                lineA: lowPt,
                priceA: low.total.overPrice,
                sideBLabel: `Under ${highPt}`,
                bookB: high.book,
                lineB: highPt,
                priceB: high.total.underPrice,
                gapPoints,
                holdCostPct: Number(((split.impliedSum - 1) * 100).toFixed(2)),
                stakeA100: econ ? econ.stakeA100 : split.stakeA,
                stakeB100: econ ? econ.stakeB100 : split.stakeB,
                ...(econ
                  ? {
                      windowType: econ.windowType,
                      missLossWorst: econ.missLossWorst,
                      windowNetProfit: econ.windowNetProfit,
                      breakevenWindowProbPct: econ.breakevenWindowProbPct,
                      feasibilityScore,
                    }
                  : {}),
                middleWindowText: `${gapPoints} pt total middle (Over ${lowPt} vs Under ${highPt})`,
              });
            }
          }
        }
      }
    }
  }

  // 4. Alternate Ladder Consistency checks (higher total threshold should have lower Over implied prob)
  for (const q of quotes) {
    if (Array.isArray(q.altTotals) && q.altTotals.length >= 2) {
      const sorted = [...q.altTotals].sort((x, y) => x.point - y.point);
      for (let k = 1; k < sorted.length; k++) {
        const prevImp = americanToRawImplied(sorted[k - 1].sideAPrice);
        const currImp = americanToRawImplied(sorted[k].sideAPrice);
        if (prevImp != null && currImp != null && currImp > prevImp + 0.005) {
          altLadderFlags.push(
            `${q.book}: Alt total Over ${sorted[k].point} (${sorted[k].sideAPrice}) implies higher prob than Over ${sorted[k - 1].point} (${sorted[k - 1].sideAPrice}).`
          );
        }
      }
    }
  }

  arbs.sort((x, y) => y.roiPct - x.roiPct);
  middles.sort(
    (x, y) =>
      (y.feasibilityScore ?? -999) - (x.feasibilityScore ?? -999) ||
      y.gapPoints - x.gapPoints ||
      x.holdCostPct - y.holdCostPct
  );
  nearArbs.sort((x, y) => x.impliedSum - y.impliedSum);
  sharpEdges.sort((x, y) => x.edgeVsSharpPts - y.edgeVsSharpPts);

  return {
    eventId: params.eventId,
    eventName: params.eventName,
    homeName: params.homeName,
    awayName: params.awayName,
    domain: params.domain,
    league: params.league,
    start: params.start,
    startLocal: params.startLocal ?? null,
    status: params.status,
    isLive: params.isLive,
    neutralSite: Boolean(params.neutralSite),
    books: quotes,
    sharpBenchmark,
    arbs,
    middles,
    nearArbs: nearArbs.slice(0, 6),
    sharpEdges: sharpEdges.slice(0, 6),
    altLadderFlags,
    quarantinedQuotes,
    quarantinedArbs,
  };
}

// ============================================================================
// 2. LIVE GAME STATE & LATENCY VALIDATOR
// ============================================================================

function parseClockSeconds(clock: string | null | undefined): number | null {
  if (!clock) return null;
  const match = clock.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function estimateElapsedFraction(
  domain: string | undefined,
  period: number | null | undefined,
  clock: string | null | undefined
): number | null {
  if (!period || period <= 0) return null;
  const d = (domain || '').toLowerCase();
  const remSec = parseClockSeconds(clock);

  if (d === 'nfl' || d === 'ncaaf') {
    const periodLen = 15 * 60;
    const totalLen = 60 * 60;
    const elapsedInPeriod = remSec != null ? Math.max(0, periodLen - remSec) : periodLen * 0.5;
    const elapsed = Math.min(totalLen, (Math.min(period, 4) - 1) * periodLen + elapsedInPeriod);
    return Number(Math.max(0.02, Math.min(0.99, elapsed / totalLen)).toFixed(4));
  }
  if (d === 'nba' || d === 'wnba') {
    const periodLen = d === 'wnba' ? 10 * 60 : 12 * 60;
    const totalLen = periodLen * 4;
    const elapsedInPeriod = remSec != null ? Math.max(0, periodLen - remSec) : periodLen * 0.5;
    const elapsed = Math.min(totalLen, (Math.min(period, 4) - 1) * periodLen + elapsedInPeriod);
    return Number(Math.max(0.02, Math.min(0.99, elapsed / totalLen)).toFixed(4));
  }
  if (d === 'ncaab') {
    const periodLen = 20 * 60;
    const totalLen = 40 * 60;
    const elapsedInPeriod = remSec != null ? Math.max(0, periodLen - remSec) : periodLen * 0.5;
    const elapsed = Math.min(totalLen, (Math.min(period, 2) - 1) * periodLen + elapsedInPeriod);
    return Number(Math.max(0.02, Math.min(0.99, elapsed / totalLen)).toFixed(4));
  }
  if (d === 'nhl') {
    const periodLen = 20 * 60;
    const totalLen = 60 * 60;
    const elapsedInPeriod = remSec != null ? Math.max(0, periodLen - remSec) : periodLen * 0.5;
    const elapsed = Math.min(totalLen, (Math.min(period, 3) - 1) * periodLen + elapsedInPeriod);
    return Number(Math.max(0.02, Math.min(0.99, elapsed / totalLen)).toFixed(4));
  }
  if (d === 'mlb') {
    return Number(Math.max(0.05, Math.min(0.98, (period - 0.5) / 9)).toFixed(4));
  }
  if (d === 'soccer') {
    const mins = clock ? Number(clock.replace(/[^0-9]/g, '')) : NaN;
    if (Number.isFinite(mins) && mins > 0) {
      return Number(Math.max(0.02, Math.min(0.99, mins / 90)).toFixed(4));
    }
    return period === 1 ? 0.25 : 0.72;
  }
  return null;
}

export function analyzeLiveState(
  liveState: LiveGameState,
  bookQuote: BookQuote | null | undefined,
  options?: {
    pregameTotal?: number | null;
    liveTotal?: number | null;
    nowMs?: number;
  }
): LiveGameState {
  const nowMs = options?.nowMs ?? Date.now();
  const quoteTs =
    bookQuote && bookQuote.timestampVerified !== false && bookQuote.updatedAt > 0
      ? bookQuote.updatedAt
      : null;
  const oddsUpdatedAt =
    quoteTs ??
    (liveState.oddsUpdatedAt != null && liveState.oddsUpdatedAt > 0
      ? liveState.oddsUpdatedAt
      : null);
  const oddsLatencyMs =
    oddsUpdatedAt != null && liveState.lastPlayTs != null
      ? oddsUpdatedAt - liveState.lastPlayTs
      : null;

  const ageMs = oddsUpdatedAt != null ? nowMs - oddsUpdatedAt : null;
  const missingTimestampOrLag =
    oddsUpdatedAt == null || oddsLatencyMs == null;
  const lagsBehindPlay =
    oddsLatencyMs != null && oddsLatencyMs < QUANT_CONSTANTS.LIVE_PLAY_LAG_THRESHOLD_MS;
  const exceedsFreshnessWindow =
    ageMs != null && ageMs > QUANT_CONSTANTS.LIVE_STALE_AGE_MS;

  // FAIL-CLOSED INVARIANT: On any live/in-play event, missing oddsUpdatedAt or uncomputable
  // oddsLatencyMs (Odds lag: N/A) MUST mark staleLiveLine = true and verified = false.
  const staleLiveLine = Boolean(
    liveState.state === 'in' &&
      (missingTimestampOrLag || lagsBehindPlay || exceedsFreshnessWindow)
  );
  const verified =
    liveState.state === 'in' ? !staleLiveLine : oddsUpdatedAt != null;

  let latencyWarning: string | null = null;
  if (liveState.state === 'in') {
    if (oddsUpdatedAt == null) {
      latencyWarning =
        'STALE / UNVERIFIED LIVE ODDS: Missing upstream oddsUpdatedAt timestamp (Odds lag: N/A); live +EV and arb alerts suppressed.';
    } else if (oddsLatencyMs == null) {
      latencyWarning =
        'STALE / UNVERIFIED LIVE ODDS: Play-by-play latency cannot be verified (Odds lag: N/A); live +EV and arb alerts suppressed.';
    } else if (lagsBehindPlay) {
      const lagSec = (Math.abs(oddsLatencyMs) / 1000).toFixed(1);
      latencyWarning = `STALE LIVE ODDS: Odds feed lags ${lagSec}s behind the latest ESPN play-by-play event${liveState.isRedZone ? ' (RED ZONE)' : ''}; quoted live price may be stale or suspended.`;
    } else if (exceedsFreshnessWindow && ageMs != null) {
      const ageSec = (ageMs / 1000).toFixed(1);
      latencyWarning = `STALE LIVE ODDS: Odds quote is ${ageSec}s old (>20s live threshold); verify live book before execution.`;
    }
  }

  const pregameTotal = options?.pregameTotal ?? liveState.pregameTotal ?? bookQuote?.openLine?.total ?? null;
  // Pregame events must NEVER populate liveTotal or totalDivergencePts so line-shopping deltas never masquerade as in-play swings
  const liveTotal =
    liveState.state === 'in'
      ? (options?.liveTotal ?? liveState.liveTotal ?? bookQuote?.total?.point ?? null)
      : null;

  let paceAdjustedTotal: number | null = null;
  let totalDivergencePts: number | null = null;
  let totalDivergenceFlag = false;

  if (
    liveState.state === 'in' &&
    liveState.homeScore != null &&
    liveState.awayScore != null &&
    pregameTotal != null &&
    pregameTotal > 0
  ) {
    const currentScore = liveState.homeScore + liveState.awayScore;
    const elapsedFrac = estimateElapsedFraction(
      liveState.domain,
      liveState.period,
      liveState.clock
    );
    if (elapsedFrac != null && elapsedFrac > 0 && elapsedFrac < 1) {
      const remainingFrac = 1 - elapsedFrac;
      const observedRate = currentScore / elapsedFrac;
      // Blend observed pace with pre-game prior weighted by elapsed fraction (Bayesian pace stabilization)
      const paceWeight = Math.min(0.7, elapsedFrac * 0.85);
      const blendedScoringRate = paceWeight * observedRate + (1 - paceWeight) * pregameTotal;
      paceAdjustedTotal = Number((currentScore + remainingFrac * blendedScoringRate).toFixed(1));
      if (liveTotal != null) {
        totalDivergencePts = Number((paceAdjustedTotal - liveTotal).toFixed(1));
        totalDivergenceFlag =
          Math.abs(totalDivergencePts) > QUANT_CONSTANTS.PACE_TOTAL_DIVERGENCE_FLAG_PTS;
      }
    }
  }

  return {
    ...liveState,
    oddsUpdatedAt,
    oddsLatencyMs,
    staleLiveLine,
    verified,
    latencyWarning,
    pregameTotal,
    liveTotal,
    paceAdjustedTotal,
    totalDivergencePts,
    totalDivergenceFlag,
  };
}

// ============================================================================
// 3. PLAYER PROP & SGP CORRELATION ENGINE
// ============================================================================

export function evaluatePlayerProps(
  props: PlayerPropQuote[],
  weather?: WeatherContext | null
): EvaluatedPlayerProp[] {
  const highWind = weather?.windKph != null && weather.windKph > QUANT_CONSTANTS.ADVERSE_WIND_KPH;
  const heavyPrecip =
    weather?.precipMm != null && weather.precipMm >= QUANT_CONSTANTS.ADVERSE_PRECIP_MM;
  const hasWeatherRisk = Boolean(highWind || heavyPrecip);

  return props.map((prop) => {
    const dv = devigTwoWay(prop.overPrice, prop.underPrice);
    const riskFlags: string[] = [];
    const ladderAnomalies: string[] = [];

    const voidUsageRisk =
      prop.injuryStatus !== 'ACTIVE' && prop.injuryStatus !== 'PROBABLE';
    if (prop.injuryStatus === 'OUT') {
      riskFlags.push('VOID RISK: Player listed OUT on injury report (0-snap pre-game inactives void prop legs per house rules).');
    } else if (prop.injuryStatus === 'DOUBTFUL') {
      riskFlags.push('VOID/USAGE RISK: Player listed DOUBTFUL (0 snaps voids prop; >=1 snap settles Overs as loss on exit).');
    } else if (prop.injuryStatus === 'QUESTIONABLE') {
      riskFlags.push('USAGE RISK: Player listed QUESTIONABLE (active >=1 snap settles Overs as loss on early injury exit; pre-game inactive 0 snaps voids).');
    }

    const weatherSensitiveMarket = /passing|receiving|receptions|kick|fg/i.test(prop.marketType);
    const weatherRisk = hasWeatherRisk && weatherSensitiveMarket;
    if (weatherRisk) {
      const parts: string[] = [];
      if (highWind && weather?.windKph != null) parts.push(`wind ${Math.round(weather.windKph)} kph (>24 kph)`);
      if (heavyPrecip && weather?.precipMm != null) parts.push(`precip ${weather.precipMm} mm`);
      riskFlags.push(`WEATHER RISK: Adverse conditions (${parts.join(', ')}) impact aerial volume.`);
    }

    // Weighted projection from seasonAvg (45%) & last5Avg (55%) adjusted for injury & weather
    let blendedProjection: number | null = null;
    if (prop.seasonAvg != null && prop.last5Avg != null) {
      blendedProjection = 0.45 * prop.seasonAvg + 0.55 * prop.last5Avg;
    } else if (prop.last5Avg != null) {
      blendedProjection = prop.last5Avg;
    } else if (prop.seasonAvg != null) {
      blendedProjection = prop.seasonAvg;
    }

    if (blendedProjection != null) {
      if (prop.injuryStatus === 'QUESTIONABLE') blendedProjection *= 0.92;
      if (prop.injuryStatus === 'DOUBTFUL') blendedProjection *= 0.5;
      if (prop.injuryStatus === 'OUT') blendedProjection = 0;
      if (weatherRisk) blendedProjection *= 0.93;
      blendedProjection = Number(blendedProjection.toFixed(1));
    }

    const lineDelta =
      blendedProjection != null ? Number((blendedProjection - prop.line).toFixed(1)) : null;

    // Check milestone ladders for monotonic implied-probability decay
    const sortedLadders = [...(prop.ladders || [])]
      .sort((a, b) => a.threshold - b.threshold)
      .map((rung) => ({
        ...rung,
        impliedProb:
          americanToRawImplied(rung.overPrice) != null
            ? Number((americanToRawImplied(rung.overPrice)! * 100).toFixed(1))
            : undefined,
        monotonicViolation: false,
      }));

    for (let i = 1; i < sortedLadders.length; i++) {
      const prev = sortedLadders[i - 1];
      const curr = sortedLadders[i];
      if (
        prev.impliedProb != null &&
        curr.impliedProb != null &&
        curr.impliedProb > prev.impliedProb + 0.2
      ) {
        curr.monotonicViolation = true;
        ladderAnomalies.push(
          `Non-monotonic rung: ${curr.threshold}+ (${curr.overPrice}, ${curr.impliedProb}%) implies higher prob than ${prev.threshold}+ (${prev.overPrice}, ${prev.impliedProb}%).`
        );
      }
    }

    let edgeDirection: 'over' | 'under' | 'neutral' = 'neutral';
    if (lineDelta != null && Math.abs(lineDelta) >= Math.max(1.5, prop.line * 0.06)) {
      edgeDirection = lineDelta > 0 ? 'over' : 'under';
    }

    return {
      ...prop,
      ladders: sortedLadders,
      blendedProjection,
      lineDelta,
      overNoVigProb: dv?.probA ?? null,
      underNoVigProb: dv?.probB ?? null,
      voidUsageRisk,
      weatherRisk,
      riskFlags,
      ladderAnomalies,
      edgeDirection,
    };
  });
}

function classifyLegTag(leg: SgpLegInput): {
  role: 'qb_pass' | 'wr_rec' | 'rb_rush' | 'td' | 'total_over' | 'total_under' | 'team_win' | 'team_trail' | 'other';
  direction: 'over' | 'under' | 'yes' | 'no';
} {
  const txt = `${leg.label} ${leg.marketType || ''}`.toLowerCase();
  const isUnder = /\bunder\b/.test(txt) || leg.side === 'under';
  const direction: 'over' | 'under' | 'yes' | 'no' = isUnder ? 'under' : 'over';

  if (/passing|pass yds|pass yards|qb/.test(txt)) return { role: 'qb_pass', direction };
  if (/receiving|rec yds|receptions|wr|te\b/.test(txt)) return { role: 'wr_rec', direction };
  if (/rushing|rush yds|rush yards|rb\b/.test(txt)) return { role: 'rb_rush', direction };
  if (/anytime td|touchdown|\btd\b/.test(txt)) return { role: 'td', direction };
  if (/\bgame total\b|\btotal\b|\bo\/u\b|over \d+\.5|under \d+\.5/.test(txt)) {
    return { role: isUnder ? 'total_under' : 'total_over', direction };
  }
  if (/-\d+\.5|moneyline|\bml\b|win\b/.test(txt)) return { role: 'team_win', direction: 'yes' };
  if (/\+\d+\.5|trail/.test(txt)) return { role: 'team_trail', direction: 'yes' };
  return { role: 'other', direction };
}

export function evaluatePropsAndSgp(params: {
  props?: PlayerPropQuote[];
  weather?: WeatherContext | null;
  sgpLegs?: SgpLegInput[];
  quotedSgpDecimal?: number | null;
}): {
  evaluatedProps: EvaluatedPlayerProp[];
  sgp: SgpEvaluation | null;
} {
  const evaluatedProps = evaluatePlayerProps(params.props || [], params.weather);
  const sgpLegs = params.sgpLegs || [];

  if (sgpLegs.length < 2) {
    return { evaluatedProps, sgp: null };
  }

  const voidAndWeatherFlags: string[] = [];
  if (
    params.weather?.windKph != null &&
    params.weather.windKph > QUANT_CONSTANTS.ADVERSE_WIND_KPH
  ) {
    voidAndWeatherFlags.push(
      `Weather alert: ${Math.round(params.weather.windKph)} kph wind (>24 kph) elevates passing/receiving variance.`
    );
  }
  if (
    params.weather?.precipMm != null &&
    params.weather.precipMm >= QUANT_CONSTANTS.ADVERSE_PRECIP_MM
  ) {
    voidAndWeatherFlags.push(
      `Weather alert: ${params.weather.precipMm} mm precipitation increases fumble/efficiency variance.`
    );
  }

  let uncorrelatedCombinedDecimal = 1;
  const unpricedLegs: string[] = [];
  const annotatedLegs = sgpLegs.map((leg) => {
    const dec = americanToDecimal(leg.odds);
    const unpriced = dec == null;
    if (unpriced) {
      unpricedLegs.push(leg.label);
    } else {
      uncorrelatedCombinedDecimal *= dec;
    }
    let riskFlag = leg.riskFlag;
    if (leg.injuryStatus && leg.injuryStatus !== 'ACTIVE' && leg.injuryStatus !== 'PROBABLE') {
      riskFlag = `${leg.injuryStatus} injury status (void/usage risk)`;
      voidAndWeatherFlags.push(`${leg.label}: player listed ${leg.injuryStatus}.`);
    }
    if (unpriced) {
      riskFlag = riskFlag ? `${riskFlag} · Unpriced leg` : 'Unpriced leg (no live book odds)';
    }
    return {
      label: leg.label,
      odds: unpriced ? null : leg.odds,
      decimalOdds: dec != null ? Number(dec.toFixed(3)) : null,
      unpriced,
      riskFlag,
    };
  });

  // Pairwise SGP Correlation Matrix
  const correlationNotes: string[] = [];
  let positiveScore = 0;
  let negativeScore = 0;

  for (let i = 0; i < sgpLegs.length; i++) {
    for (let j = i + 1; j < sgpLegs.length; j++) {
      const a = sgpLegs[i];
      const b = sgpLegs[j];
      const ta = classifyLegTag(a);
      const tb = classifyLegTag(b);
      const sameTeam =
        Boolean(a.team && b.team && a.team.toLowerCase() === b.team.toLowerCase()) ||
        (!a.team && !b.team);

      // QB Passing Over + WR Receiving Over (same team) => Strong Positive Correlation
      if (
        sameTeam &&
        ((ta.role === 'qb_pass' && tb.role === 'wr_rec') ||
          (tb.role === 'qb_pass' && ta.role === 'wr_rec'))
      ) {
        if (ta.direction === tb.direction) {
          positiveScore += 0.16;
          correlationNotes.push(
            `Positive correlation (${a.label} + ${b.label}): QB passing volume directly drives WR receiving yardage; sportsbooks apply a heavier SGP correlation haircut.`
          );
        } else {
          negativeScore += 0.14;
          correlationNotes.push(
            `Negative correlation (${a.label} + ${b.label}): opposing QB/WR passing directions rarely co-occur.`
          );
        }
      }

      // RB Rushing Over + Team Trail Script => Negative Correlation
      if (
        (ta.role === 'rb_rush' && ta.direction === 'over' && tb.role === 'team_trail') ||
        (tb.role === 'rb_rush' && tb.direction === 'over' && ta.role === 'team_trail')
      ) {
        negativeScore += 0.12;
        correlationNotes.push(
          `Negative correlation (${a.label} + ${b.label}): trailing game scripts reduce rushing attempts in favor of pass volume.`
        );
      }

      // RB Rushing Over + Team Win/Cover => Positive Correlation
      if (
        sameTeam &&
        ((ta.role === 'rb_rush' && ta.direction === 'over' && tb.role === 'team_win') ||
          (tb.role === 'rb_rush' && tb.direction === 'over' && ta.role === 'team_win'))
      ) {
        positiveScore += 0.11;
        correlationNotes.push(
          `Positive correlation (${a.label} + ${b.label}): winning scripts increase late-game clock-killing carries.`
        );
      }

      // Over Total + Passing/Receiving/TD Over => Positive Correlation
      if (
        (ta.role === 'total_over' &&
          (tb.role === 'qb_pass' || tb.role === 'wr_rec' || tb.role === 'td') &&
          tb.direction === 'over') ||
        (tb.role === 'total_over' &&
          (ta.role === 'qb_pass' || ta.role === 'wr_rec' || ta.role === 'td') &&
          ta.direction === 'over')
      ) {
        positiveScore += 0.12;
        correlationNotes.push(
          `Positive correlation (${a.label} + ${b.label}): higher scoring environments lift passing and touchdown overs.`
        );
      }

      // Under Total + Passing/TD Over => Negative Correlation
      if (
        (ta.role === 'total_under' &&
          (tb.role === 'qb_pass' || tb.role === 'wr_rec' || tb.role === 'td') &&
          tb.direction === 'over') ||
        (tb.role === 'total_under' &&
          (ta.role === 'qb_pass' || ta.role === 'wr_rec' || ta.role === 'td') &&
          ta.direction === 'over')
      ) {
        negativeScore += 0.12;
        correlationNotes.push(
          `Negative correlation (${a.label} + ${b.label}): low-scoring game totals compress player scoring and yardage ceilings.`
        );
      }

      // Two WRs on same team both Over => mild target cannibalization
      if (sameTeam && ta.role === 'wr_rec' && tb.role === 'wr_rec' && ta.direction === 'over' && tb.direction === 'over') {
        negativeScore += 0.05;
        correlationNotes.push(
          `Mild negative correlation (${a.label} + ${b.label}): same-team receivers share finite target distribution unless total explodes.`
        );
      }

      // Same-team RB1 + RB2 Anytime TD => touch-competing goal-line cannibalization
      if (sameTeam && ta.role === 'td' && tb.role === 'td' && ta.direction !== 'under' && tb.direction !== 'under') {
        negativeScore += 0.06;
        correlationNotes.push(
          `Mild negative correlation (${a.label} + ${b.label}): same-team Anytime TD pairs compete for finite red-zone carries and goal-line touches.`
        );
      }
    }
  }

  if (correlationNotes.length === 0) {
    correlationNotes.push(
      'No strong directional correlation pair detected between legs; compare live SGP payout against independent leg product before staking.'
    );
  }

  const netDelta = positiveScore - negativeScore;
  const netCorrelation: SgpEvaluation['netCorrelation'] =
    positiveScore > 0 && negativeScore > 0
      ? 'mixed'
      : netDelta > 0.03
        ? 'positive'
        : netDelta < -0.03
          ? 'negative'
          : 'neutral';

  // HONEST SGP TAX INVARIANT: Never apply a static heuristic correlation tax when any leg lacks live prices.
  if (unpricedLegs.length > 0) {
    voidAndWeatherFlags.push(
      `SGP tax suppressed: ${unpricedLegs.length} constituent leg(s) lack live sportsbook prices (${unpricedLegs.join(', ')}).`
    );
    return {
      evaluatedProps,
      sgp: {
        legs: annotatedLegs,
        uncorrelatedCombinedDecimal: null,
        uncorrelatedAmericanOdds: null,
        quotedSgpDecimal: undefined,
        quotedSgpAmerican: null,
        estimatedTrueJointDecimal: null,
        correlationTaxPct: null,
        taxMethod: 'suppressed_unpriced',
        unpriced: true,
        unpricedLegs,
        netCorrelation,
        correlationNotes,
        voidAndWeatherFlags,
      },
    };
  }

  // Estimate fair correlation-adjusted decimal odds (all legs confirmed live-priced)
  const corrMultiplier = Math.max(0.62, Math.min(1.35, 1 - netDelta));
  const estimatedTrueJointDecimal = Number(
    Math.max(1.1, uncorrelatedCombinedDecimal * corrMultiplier).toFixed(3)
  );

  const quotedSgpDecimal =
    params.quotedSgpDecimal && params.quotedSgpDecimal > 1.01
      ? Number(params.quotedSgpDecimal.toFixed(3))
      : undefined;

  const naturalCompressionPct = Number(
    Math.max(0, ((uncorrelatedCombinedDecimal - estimatedTrueJointDecimal) / uncorrelatedCombinedDecimal) * 100).toFixed(1)
  );
  let correlationTaxPct: number;
  let taxMethod: SgpEvaluation['taxMethod'];
  if (quotedSgpDecimal != null) {
    correlationTaxPct = Number(
      (((uncorrelatedCombinedDecimal - quotedSgpDecimal) / uncorrelatedCombinedDecimal) * 100).toFixed(1)
    );
    taxMethod = 'live_book_vig';
    if (netDelta > 0.03) {
      const excessBookHoldPct = Number((correlationTaxPct - naturalCompressionPct).toFixed(1));
      correlationNotes.push(
        `Price decomposition: positive correlation compresses fair joint odds from ${uncorrelatedCombinedDecimal.toFixed(2)}x to ${estimatedTrueJointDecimal.toFixed(2)}x (~${naturalCompressionPct}% fair compression because P(A∩B) > P(A)·P(B)), leaving ${excessBookHoldPct}% excess sportsbook SGP hold vs. quoted ${quotedSgpDecimal.toFixed(2)}x.`
      );
    }
  } else {
    // Explicit heuristic correlation haircut estimate (never represented as live-quoted book vig)
    const directionalHaircutPct = Math.max(0, (1 - corrMultiplier) * 100);
    correlationTaxPct = Number(directionalHaircutPct.toFixed(1));
    taxMethod = 'heuristic_estimate';
    correlationNotes.push(
      netDelta > 0.03
        ? `Fair positive-correlation compression (~${naturalCompressionPct}% reduction from independent ${uncorrelatedCombinedDecimal.toFixed(2)}x to fair ${estimatedTrueJointDecimal.toFixed(2)}x because P(A∩B) > P(A)·P(B)) — supply the book's quoted SGP odds to measure excess sportsbook SGP hold/tax.`
        : 'Heuristic correlation estimate only (no live SGP slip price supplied); supply live SGP decimal odds to measure true book hold/vig.'
    );
  }

  voidAndWeatherFlags.push(
    'Settlement mechanics: pre-game inactives (0 snaps) void that leg and reprice/void the SGP per house rules, whereas active players taking >=1 snap settle Overs/Milestones as losses on in-game injury exits.'
  );

  return {
    evaluatedProps,
    sgp: {
      legs: annotatedLegs,
      uncorrelatedCombinedDecimal: Number(uncorrelatedCombinedDecimal.toFixed(3)),
      uncorrelatedAmericanOdds: decimalToAmerican(uncorrelatedCombinedDecimal) || '+100',
      quotedSgpDecimal,
      quotedSgpAmerican: quotedSgpDecimal ? decimalToAmerican(quotedSgpDecimal) : null,
      estimatedTrueJointDecimal,
      correlationTaxPct,
      taxMethod,
      unpriced: false,
      netCorrelation,
      correlationNotes,
      voidAndWeatherFlags,
    },
  };
}

// ============================================================================
// 4. NEWS-TO-LINE-MOVE ATTRIBUTION
// ============================================================================

// Ambiguous city/generic/shared-mascot words that must NEVER trigger single-token cross-game/cross-sport news matches
const AMBIGUOUS_NEWS_TOKENS = new Set([
  'new', 'york', 'los', 'angeles', 'san', 'saint', 'city', 'united', 'state', 'real', 'inter',
  'sporting', 'athletic', 'club', 'team', 'game', 'live', 'open', 'north', 'south', 'east', 'west',
  'central', 'northern', 'southern', 'eastern', 'western', 'tech', 'college', 'university',
  'miami', 'boston', 'chicago', 'dallas', 'houston', 'phoenix', 'detroit', 'atlanta', 'denver',
  'seattle', 'cleveland', 'minnesota', 'philadelphia', 'washington', 'pittsburgh', 'baltimore',
  'charlotte', 'orlando', 'indiana', 'utah', 'portland', 'sacramento', 'memphis', 'toronto',
  'tampa', 'carolina', 'arizona', 'texas', 'california', 'florida', 'georgia', 'michigan',
  'ohio', 'illinois', 'kansas', 'missouri', 'oklahoma', 'oregon', 'colorado', 'nevada',
  'iowa', 'wisconsin', 'alabama', 'tennessee', 'kentucky', 'arkansas', 'mississippi', 'louisiana',
  'golden', 'bay', 'metro', 'fc', 'sc', 'afc', 'cf', 'ac', 'as', 'bc',
  'red', 'blue', 'black', 'white', 'green', 'orange', 'purple', 'crimson', 'scarlet', 'gold',
  'raiders', 'cardinals', 'tigers', 'wildcats', 'eagles', 'bulldogs', 'bears', 'lions', 'hawks',
  'knights', 'warriors', 'aggies', 'cougars', 'panthers', 'wolves', 'huskies', 'rebels', 'braves',
  'mustangs', 'pirates', 'rams', 'spartans', 'trojans', 'vikings', 'falcons', 'owls',
  'bruins', 'gators', 'devils', 'saints', 'giants', 'kings', 'jets', 'sharks', 'stars',
]);

export const CATALYST_RECENCY_TTL_DAYS = 14;
export const CATALYST_RECENCY_TTL_MS = CATALYST_RECENCY_TTL_DAYS * 24 * 60 * 60 * 1000;

const SEASON_ENDING_ROSTER_RX =
  /\b(season[\s-]?ending|out for (the )?(rest of (the )?)?season|miss(es|ing)? (the )?(rest of (the )?)?season|torn acl|torn achilles|redshirt(ing|ed)? for (the )?season|ruled out for (the )?season)\b/i;

export function isSeasonEndingRosterUpdate(input: {
  headline?: string | null;
  summary?: string | null;
  description?: string | null;
  tags?: string[] | null;
  seasonEnding?: boolean;
}): boolean {
  if (input.seasonEnding === true) return true;
  if (Array.isArray(input.tags) && input.tags.some((t) => /season[\s_-]?ending/i.test(String(t)))) {
    return true;
  }
  const combined = `${input.headline || ''} ${input.summary || ''} ${input.description || ''}`;
  return SEASON_ENDING_ROSTER_RX.test(combined);
}

export function isWithinCatalystRecencyTtl(
  publishedAtMs: number | string | null | undefined,
  referenceTsMs: number | null | undefined,
  options?: { isSeasonEnding?: boolean; maxAgeDays?: number }
): boolean {
  if (options?.isSeasonEnding) return true;
  const parsedPub =
    typeof publishedAtMs === 'number'
      ? publishedAtMs
      : typeof publishedAtMs === 'string' && publishedAtMs.trim()
        ? Date.parse(publishedAtMs)
        : NaN;
  if (!Number.isFinite(parsedPub)) return true;
  if (referenceTsMs == null || !Number.isFinite(referenceTsMs)) return true;
  const maxAgeMs = (options?.maxAgeDays ?? CATALYST_RECENCY_TTL_DAYS) * 24 * 60 * 60 * 1000;
  return referenceTsMs - parsedPub <= maxAgeMs;
}

function inferHeadlineDomain(text: string, source: string, explicitDomain?: string | null): string | null {
  const exp = (explicitDomain || '').trim().toLowerCase();
  if (exp && exp !== 'all') return exp;
  const hay = `${source} ${text}`.toLowerCase();
  if (/\bncaab\b|college basketball|march madness|sweet 16|elite eight|final four|bracketology|red raiders|louisville cardinals|jayhawks|tar heels|blue devils/.test(hay)) {
    return 'ncaab';
  }
  if (/\bncaaf\b|college football|cfp|bowl game/.test(hay)) {
    return 'ncaaf';
  }
  if (/\bnba\b|wnba|lakers|celtics|nuggets|warriors|bucks|knicks|76ers|sixers|suns|mavericks|cavaliers|thunder|timberwolves|pacers|pelicans|grizzlies|clippers|rockets|spurs|pistons|hornets|raptors|wizards|blazers|kings|magic|hawks|nets|bulls|jazz|heat\b|three-pointer|triple-double|dunk|tip-off/.test(hay)) {
    return /\bwnba\b/.test(hay) ? 'wnba' : 'nba';
  }
  if (/\bnfl\b|quarterback|wide receiver|running back|touchdown|chiefs|eagles|cowboys|49ers|ravens|bengals|packers|vikings|steelers|seahawks|broncos|raiders|chargers|texans|colts|jaguars|titans|commanders|buccaneers|falcons|saints|panthers|browns|bears|lions|patriots|dolphins|bills|jets|giants|cardinals|rams/.test(hay)) {
    return 'nfl';
  }
  if (/\bnhl\b|goalie|power play|stanley cup|bruins|maple leafs|canadiens|oilers|avalanche|golden knights|rangers|islanders|devils|flyers|penguins|capitals|hurricanes|panthers|lightning|red wings|blackhawks|blues|stars|wild|jets|flames|canucks|kraken|sharks|ducks|sabres|senators|predators|blue jackets|mammoth/.test(hay)) {
    return 'nhl';
  }
  if (/\bmlb\b|pitcher|bullpen|inning|home run|yankees|dodgers|astros|braves|phillies|mets|padres|cubs|cardinals|red sox|white sox|orioles|blue jays|rays|guardians|twins|tigers|royals|mariners|rangers|angels|athletics|giants|diamondbacks|rockies|brewers|reds|pirates|marlins|nationals/.test(hay)) {
    return 'mlb';
  }
  if (/premier league|champions league|la liga|serie a|bundesliga|ligue 1|\bmls\b|fa cup|sky sports football|arsenal|chelsea|liverpool|manchester|tottenham|newcastle|aston villa|west ham|everton|barcelona|real madrid|atletico|juventus|bayern|dortmund|psg|inter miami|messi|ronaldo|mbappe|haaland|manager|striker|goalkeeper|red card|penalty kick/.test(hay)) {
    return 'soccer';
  }
  if (/\bufc\b|\bmma\b|octagon|heavyweight|welterweight|lightweight|featherweight|bantamweight|middleweight|fight night/.test(hay)) {
    return 'mma';
  }
  if (/\batp\b|\bwta\b|wimbledon|roland garros|australian open|us open tennis|grand slam/.test(hay)) {
    return 'tennis';
  }
  return null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesTeamOrPlayerStrictly(hlLower: string, teams: string[], playerHints?: string[]): boolean {
  const cleanHay = hlLower.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const team of teams) {
    const clean = team.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    // 1. Exact full team name phrase match (word boundaries)
    if (clean.length >= 4 && new RegExp(`\\b${escapeRegExp(clean)}\\b`).test(cleanHay)) {
      return true;
    }
    const rawWords = clean.split(' ').filter(Boolean);
    // 2. Multi-word school/franchise prefix (e.g., "texas tech", "north carolina", "st bonaventure")
    if (rawWords.length >= 2) {
      const twoWordPrefix = `${rawWords[0]} ${rawWords[1]}`;
      if (twoWordPrefix.length >= 6 && new RegExp(`\\b${escapeRegExp(twoWordPrefix)}\\b`).test(cleanHay)) {
        return true;
      }
    }
    // 3. Distinctive non-ambiguous school or franchise token (e.g., "louisville", "celtics", "suns", "chiefs")
    // Generic mascots/states ("raiders", "cardinals", "tech", "state", "texas") are excluded via AMBIGUOUS_NEWS_TOKENS.
    const distinctiveTokens = rawWords.filter((w) => w.length >= 5 && !AMBIGUOUS_NEWS_TOKENS.has(w));
    for (const tok of distinctiveTokens) {
      if (new RegExp(`\\b${escapeRegExp(tok)}\\b`).test(cleanHay)) {
        return true;
      }
    }
  }
  if (playerHints && playerHints.length > 0) {
    for (const p of playerHints) {
      const cleanP = p.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      if (cleanP.length >= 6 && new RegExp(`\\b${escapeRegExp(cleanP)}\\b`).test(cleanHay)) {
        return true;
      }
    }
  }
  return false;
}

export function attributeNewsCatalysts(
  headlines: Array<{
    id?: string;
    headline: string;
    source: string;
    domain?: string | null;
    publishedAt?: number | string | null;
    url?: string | null;
    teamHints?: string[];
    teamIds?: string[];
    tags?: string[];
    seasonEnding?: boolean;
  }>,
  lineMovements: Array<{
    eventId: string;
    eventName: string;
    domain?: string | null;
    teams: string[];
    teamIds?: string[];
    players?: string[];
    moveTs: number | null;
    startTs?: number | null;
    moveSummary?: string;
  }>,
  options?: {
    referenceNowMs?: number | null;
    maxAgeDays?: number;
    dropUnmatched?: boolean;
    dropStale?: boolean;
  }
): NewsCatalystAttribution[] {
  const maxAgeDays = options?.maxAgeDays ?? CATALYST_RECENCY_TTL_DAYS;
  const dropStale = options?.dropStale !== false;
  const dropUnmatched = options?.dropUnmatched === true;

  const out: NewsCatalystAttribution[] = [];

  for (let idx = 0; idx < headlines.length; idx += 1) {
    const item = headlines[idx];
    const srcLower = (item.source || '').toLowerCase();
    const hlLower = (item.headline || '').toLowerCase();
    const headlineDomain = inferHeadlineDomain(item.headline || '', item.source || '', item.domain);

    let sourceType: NewsCatalystAttribution['sourceType'] = 'rss_media';
    let confirmed = false;
    if (/nfl\.com|nba\.com|nhl\.com|mlb\.com|official|league injury/i.test(srcLower)) {
      sourceType = 'official_league';
      confirmed = true;
    } else if (/espn/i.test(srcLower)) {
      sourceType = 'espn';
      confirmed = true;
    } else if (/intel|worker/i.test(srcLower)) {
      sourceType = 'intel_worker';
      confirmed = /official|confirmed|espn|reuters|ap\b/i.test(hlLower);
    } else if (/twitter|x\.com|rumor|social|beat|reddit/i.test(srcLower) || /rumor|reportedly|sources say/i.test(hlLower)) {
      sourceType = 'social_unconfirmed';
      confirmed = false;
    } else if (/athletic|sky sports|reuters|associated press|yahoo|cbs sports/i.test(srcLower)) {
      sourceType = 'rss_media';
      confirmed = /ruled out|activated|placed on ir|official|starts/i.test(hlLower);
    }

    let catalystCategory: NewsCatalystAttribution['catalystCategory'] = 'market_news';
    if (/injur|questionable|doubtful|ruled out|concussion|hamstring|knee|ankle|ir\b|il\b|scratch|torn acl|achilles|season[\s-]?ending/i.test(hlLower)) {
      catalystCategory = 'injury';
    } else if (/weather|wind|rain|snow|storm|postponed/i.test(hlLower)) {
      catalystCategory = 'weather';
    } else if (/starting|lineup|qb1|benched|goalie|starter/i.test(hlLower)) {
      catalystCategory = 'lineup';
    } else if (/steam|line move|sharp|odds shift|betting/i.test(hlLower)) {
      catalystCategory = 'sharp_steam';
    }

    // STRICT ENTITY-LINKING: Validate league/domain compatibility AND exact participating team ID / name match.
    let matched: (typeof lineMovements)[number] | undefined;
    for (const mv of lineMovements) {
      const mvDomain = (mv.domain || '').trim().toLowerCase() || null;
      if (headlineDomain && mvDomain && headlineDomain !== mvDomain) {
        continue;
      }
      if (!headlineDomain && /sky sports/i.test(srcLower) && mvDomain && mvDomain !== 'soccer') {
        continue;
      }
      const idMatch =
        Array.isArray(item.teamIds) &&
        item.teamIds.length > 0 &&
        Array.isArray(mv.teamIds) &&
        mv.teamIds.length > 0 &&
        item.teamIds.some((tid) => mv.teamIds!.includes(String(tid)));
      if (Array.isArray(item.teamIds) && item.teamIds.length > 0 && Array.isArray(mv.teamIds) && mv.teamIds.length > 0) {
        if (idMatch) {
          matched = mv;
          break;
        }
        continue;
      }
      if (matchesTeamOrPlayerStrictly(hlLower, mv.teams, mv.players)) {
        matched = mv;
        break;
      }
    }

    if (dropUnmatched && !matched) {
      continue;
    }

    const rawPub = item.publishedAt;
    const publishedAt: number | null =
      typeof rawPub === 'number' && Number.isFinite(rawPub)
        ? rawPub
        : typeof rawPub === 'string' && rawPub.trim() && Number.isFinite(Date.parse(rawPub))
          ? Date.parse(rawPub)
          : null;
    const seasonEnding = isSeasonEndingRosterUpdate({
      headline: item.headline,
      tags: item.tags,
      seasonEnding: item.seasonEnding,
    });
    const recencyRefTs = matched?.startTs ?? matched?.moveTs ?? options?.referenceNowMs ?? null;
    if (
      dropStale &&
      recencyRefTs != null &&
      !isWithinCatalystRecencyTtl(publishedAt, recencyRefTs, {
        isSeasonEnding: seasonEnding,
        maxAgeDays,
      })
    ) {
      continue;
    }

    const rawMoveTs = matched?.moveTs ?? null;
    let lineMoveTs: number | null = null;
    let reactionSeconds: number | null = null;
    if (publishedAt != null && rawMoveTs != null && rawMoveTs > publishedAt) {
      const deltaSec = Math.round((rawMoveTs - publishedAt) / 1000);
      if (deltaSec > 0 && deltaSec <= 48 * 3600) {
        lineMoveTs = rawMoveTs;
        reactionSeconds = deltaSec;
      }
    }

    const statusTag = confirmed
      ? 'Confirmed official/ESPN report'
      : 'Unconfirmed media/beat alert (await official league injury sheet)';
    const lagNote =
      reactionSeconds != null
        ? reactionSeconds >= 0
          ? `Book updated ${reactionSeconds}s after publication.`
          : `Line moved ${Math.abs(reactionSeconds)}s before public headline (possible sharp/early steam).`
        : 'No matched opening-to-current move timestamp.';

    out.push({
      id: item.id || `cat-${idx}-${Date.now()}`,
      headline: item.headline,
      source: item.source,
      sourceType,
      confirmed,
      publishedAt,
      url: item.url ?? null,
      matchedEventId: matched?.eventId ?? null,
      matchedEventName: matched?.eventName ?? null,
      domain: matched?.domain ?? headlineDomain,
      lineMoveTs,
      reactionSeconds,
      catalystCategory,
      summary: `${statusTag}. ${lagNote}`,
    });
  }

  return out;
}

/**
 * Strictly filters news/injury catalysts for a specific target event BEFORE passing them
 * to DeepSeek/Gemini reasoning or rendering in event briefings:
 * 1. Enforces 14-day recency TTL relative to event start time (or nowMs) unless season-ending roster update.
 * 2. Requires exact participating team ID or strict canonical team-name match for the target eventId;
 *    discards all unmatched or cross-game items upstream.
 */
export function filterEventCatalysts<
  T extends {
    headline?: string | null;
    summary?: string | null;
    description?: string | null;
    source?: string | null;
    publishedAt?: number | string | null;
    published?: string | number | null;
    matchedEventId?: string | null;
    domain?: string | null;
    teamId?: string | null;
    teamIds?: string[] | null;
    tags?: string[] | null;
    seasonEnding?: boolean;
  }
>(
  items: T[],
  target: {
    eventId?: string | null;
    homeTeam: string;
    awayTeam: string;
    homeTeamId?: string | null;
    awayTeamId?: string | null;
    players?: string[];
    domain?: string | null;
    startTs?: number | null;
    start?: string | null;
    nowMs?: number;
    maxAgeDays?: number;
  }
): T[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const parsedStartTs =
    target.startTs != null && Number.isFinite(target.startTs)
      ? target.startTs
      : target.start
        ? Date.parse(target.start)
        : NaN;
  const refTs = Number.isFinite(parsedStartTs) && parsedStartTs > 0 ? parsedStartTs : (target.nowMs ?? Date.now());
  const maxAgeDays = target.maxAgeDays ?? CATALYST_RECENCY_TTL_DAYS;
  const participatingTeams = [target.homeTeam, target.awayTeam].filter(Boolean);
  const participatingIds = [target.homeTeamId, target.awayTeamId]
    .filter((id): id is string => Boolean(id && String(id).trim()))
    .map((id) => String(id).trim());
  const targetDomain = (target.domain || '').trim().toLowerCase() || null;

  return items.filter((item) => {
    if (!item) return false;
    const headline = String(item.headline || '').trim();
    const body = `${headline} ${item.summary || ''} ${item.description || ''}`.trim();
    if (!body) return false;

    // 1. Reject cross-event matched items explicitly bound to a different eventId
    if (
      target.eventId &&
      item.matchedEventId &&
      item.matchedEventId !== target.eventId
    ) {
      return false;
    }

    // 2. Reject cross-domain headlines (e.g. NFL/MLB/Soccer leaking into NCAAB)
    const itemDomain = inferHeadlineDomain(headline, String(item.source || ''), item.domain);
    if (targetDomain && targetDomain !== 'all' && itemDomain && itemDomain !== targetDomain) {
      return false;
    }

    // 3. Enforce 14-day recency TTL relative to startTs unless explicitly a season-ending roster update
    const rawPub = item.publishedAt ?? item.published ?? null;
    const pubTs =
      typeof rawPub === 'number' && Number.isFinite(rawPub)
        ? rawPub
        : typeof rawPub === 'string' && rawPub.trim()
          ? Date.parse(rawPub)
          : null;
    const seasonEnding = isSeasonEndingRosterUpdate({
      headline,
      summary: item.summary,
      description: item.description,
      tags: item.tags,
      seasonEnding: item.seasonEnding,
    });
    if (
      pubTs != null &&
      Number.isFinite(pubTs) &&
      !isWithinCatalystRecencyTtl(pubTs, refTs, { isSeasonEnding: seasonEnding, maxAgeDays })
    ) {
      return false;
    }

    // 4. Require strict participating team ID or canonical participating team name match
    const itemTeamIds = Array.isArray(item.teamIds)
      ? item.teamIds.map(String)
      : item.teamId
        ? [String(item.teamId)]
        : [];
    if (itemTeamIds.length > 0 && participatingIds.length > 0) {
      return itemTeamIds.some((tid) => participatingIds.includes(tid));
    }

    return matchesTeamOrPlayerStrictly(body.toLowerCase(), participatingTeams, target.players);
  });
}

// ============================================================================
// 5. CROSS-VENUE FUTURES & PREDICTION MARKET DIVERGENCE
// ============================================================================

export function analyzeCrossVenueFutures(
  inputs: Array<{
    id: string;
    eventTitle: string;
    category: string;
    sportsbookBook: BookKey | null;
    sportsbookOdds: number | null;
    sportsbookProb: number | null;
    polymarketProb?: number;
    polymarketLiquidityUsd?: number;
    polymarketUrl?: string | null;
    kalshiProb?: number;
    kalshiLiquidityUsd?: number;
    kalshiUrl?: string | null;
    updatedAt?: number;
  }>
): CrossVenueMarket[] {
  const now = Date.now();
  return inputs
    .map((m) => {
      const hasPoly = m.polymarketProb != null && Number.isFinite(m.polymarketProb);
      const hasKalshi = m.kalshiProb != null && Number.isFinite(m.kalshiProb);

      let venueProb: number | null = null;
      let predictionVenueUsed: CrossVenueMarket['predictionVenueUsed'] = 'none';
      if (hasPoly && hasKalshi) {
        venueProb = (m.polymarketProb! + m.kalshiProb!) / 2;
        predictionVenueUsed = 'both';
      } else if (hasPoly) {
        venueProb = m.polymarketProb!;
        predictionVenueUsed = 'polymarket';
      } else if (hasKalshi) {
        venueProb = m.kalshiProb!;
        predictionVenueUsed = 'kalshi';
      }

      // Assert mathematical parity between verified sportsbook outright odds and implied probability.
      const rawOddsImplied = americanToRawImplied(m.sportsbookOdds);
      const hasValidSportsbookMatch =
        m.sportsbookOdds != null &&
        m.sportsbookProb != null &&
        Number.isFinite(m.sportsbookProb) &&
        m.sportsbookProb > 0 &&
        m.sportsbookProb < 1 &&
        rawOddsImplied != null &&
        Math.abs(rawOddsImplied - m.sportsbookProb) <= 0.03;

      const cleanBook: BookKey | null = hasValidSportsbookMatch ? m.sportsbookBook : null;
      const cleanBookOdds: number | null = hasValidSportsbookMatch ? m.sportsbookOdds : null;
      const cleanBookProb: number | null = hasValidSportsbookMatch
        ? Number(m.sportsbookProb!.toFixed(4))
        : null;

      const liquidityUsd = Math.round(
        (m.polymarketLiquidityUsd || 0) + (m.kalshiLiquidityUsd || 0)
      );
      const divergencePts =
        hasValidSportsbookMatch && cleanBookProb != null && venueProb != null
          ? Number(((venueProb - cleanBookProb) * 100).toFixed(2))
          : null;
      const flaggedDivergence =
        hasValidSportsbookMatch &&
        divergencePts != null &&
        predictionVenueUsed !== 'none' &&
        Math.abs(divergencePts) >= QUANT_CONSTANTS.CROSS_VENUE_DIVERGENCE_PTS &&
        liquidityUsd >= QUANT_CONSTANTS.CROSS_VENUE_MIN_LIQUIDITY_USD;

      const arbAvailable =
        hasValidSportsbookMatch &&
        divergencePts != null &&
        predictionVenueUsed !== 'none' &&
        Math.abs(divergencePts) >= 4.5 &&
        liquidityUsd >= QUANT_CONSTANTS.CROSS_VENUE_MIN_LIQUIDITY_USD;

      const feeParts: string[] = [
        'Sportsbook: embedded multi-way outright overround (12%–25%) & ~10%–20% early cash-out haircuts under state gaming commissions (e.g., ADG)',
      ];
      if (hasKalshi) {
        feeParts.push(
          'Kalshi: CFTC federal event-contract quadratic taker fees (~0.63%–3.5% of stake via ceil(0.07×C×P×(1−P)), $0 settlement/ACH)'
        );
      }
      if (hasPoly) {
        feeParts.push(
          'Polymarket: Polymarket US CFTC-regulated USD rails (tiered quadratic taker fees + maker rebates) vs. Polymarket international Polygon USDC CLOB (~0% maker / low spread + gas/FX; verify order-book exit liquidity prior to resolution)'
        );
      }

      const settlementNote =
        'Regulatory & settlement split: US sportsbooks settle under state gaming commission rules (e.g., ADG) with house dead-heat/void rules and early cash-out haircuts, whereas Kalshi & Polymarket US operate under federal CFTC event-contract jurisdiction resolving strictly on official championship oracle criteria.';

      return {
        id: m.id,
        eventTitle: m.eventTitle,
        category: m.category,
        sportsbookBook: cleanBook,
        sportsbookOdds: cleanBookOdds,
        sportsbookProb: cleanBookProb,
        polymarketProb: hasPoly ? Number(m.polymarketProb!.toFixed(4)) : undefined,
        polymarketLiquidityUsd: m.polymarketLiquidityUsd,
        polymarketUrl: m.polymarketUrl ?? null,
        kalshiProb: hasKalshi ? Number(m.kalshiProb!.toFixed(4)) : undefined,
        kalshiLiquidityUsd: m.kalshiLiquidityUsd,
        kalshiUrl: m.kalshiUrl ?? null,
        predictionVenueUsed,
        divergencePts,
        liquidityUsd,
        arbAvailable,
        flaggedDivergence,
        feeStructureNote: feeParts.join(' · '),
        settlementNote,
        updatedAt: m.updatedAt ?? now,
      };
    })
    .sort((a, b) => {
      const da = a.divergencePts != null ? Math.abs(a.divergencePts) : -1;
      const db = b.divergencePts != null ? Math.abs(b.divergencePts) : -1;
      if (db !== da) return db - da;
      return b.liquidityUsd - a.liquidityUsd;
    });
}

// ============================================================================
// 6. JURISDICTION & COMPLIANCE ENGINE
// ============================================================================

export const US_JURISDICTION_RULES: Record<string, JurisdictionRule> = {
  CA: {
    stateCode: 'CA',
    stateName: 'California',
    sportsbookLegal: false,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: false,
    sgpAllowed: false,
    predictionMarketsNote:
      'CFTC-regulated federally overseen event contracts (e.g., Kalshi) may be accessible where permitted by federal rules; traditional online sportsbooks (FanDuel/DraftKings/Fanatics) are NOT regulated in CA.',
    notes:
      'Online sportsbooks are not regulated in California. All sportsbook prices are informational/analytical only — do not recommend regulated sportsbook execution in CA.',
  },
  TX: {
    stateCode: 'TX',
    stateName: 'Texas',
    sportsbookLegal: false,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: false,
    sgpAllowed: false,
    predictionMarketsNote: 'Federal CFTC-regulated event contracts follow federal rules; state-regulated online sportsbooks are not legal in TX.',
    notes: 'Online sportsbooks are not regulated in Texas. Sportsbook odds are informational only.',
  },
  NY: {
    stateCode: 'NY',
    stateName: 'New York',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'CFTC-regulated prediction markets operate separately from NYSGC-licensed sportsbooks.',
    notes:
      'Regulated mobile sportsbooks (FanDuel, DraftKings, Fanatics, BetMGM, ESPN BET). College player props and wagering on NY-based college teams are prohibited.',
  },
  OH: {
    stateCode: 'OH',
    stateName: 'Ohio',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'Federal event exchanges are separate from Ohio Casino Control Commission sportsbooks.',
    notes:
      'Regulated mobile sportsbooks active. Individual college player props are banned in Ohio (team spreads/totals/moneylines remain legal).',
  },
  MA: {
    stateCode: 'MA',
    stateName: 'Massachusetts',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'CFTC-regulated markets operate outside MGC sportsbook rules.',
    notes:
      'Regulated mobile sportsbooks active. Individual college player props are prohibited, and wagering on in-state MA college teams is restricted outside major tournaments.',
  },
  PA: {
    stateCode: 'PA',
    stateName: 'Pennsylvania',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'PGCB regulates sportsbooks; federal exchanges operate under CFTC oversight.',
    notes:
      'Regulated mobile sportsbooks active (FD, DK, Fanatics, BetMGM, ESPN BET). College player prop bets are prohibited in Pennsylvania.',
  },
  VA: {
    stateCode: 'VA',
    stateName: 'Virginia',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'Virginia Lottery oversees sportsbooks separately from federal event exchanges.',
    notes:
      'Regulated mobile sportsbooks active. Wagering on Virginia-based college teams and college player props is prohibited.',
  },
  IL: {
    stateCode: 'IL',
    stateName: 'Illinois',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'Illinois Gaming Board oversees sportsbooks separately from federal event exchanges.',
    notes:
      'Regulated mobile sportsbooks active. Individual college player props are prohibited; in-state college team wagering has retail-only Tier 1 restrictions.',
  },
  NJ: {
    stateCode: 'NJ',
    stateName: 'New Jersey',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'NJDGE oversees sportsbooks separately from federal event exchanges.',
    notes:
      'Regulated mobile sportsbooks active. College player props and wagers on NJ-based college teams or college events hosted in NJ are prohibited.',
  },
  CO: {
    stateCode: 'CO',
    stateName: 'Colorado',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'Colorado Division of Gaming oversees sportsbooks.',
    notes:
      'Regulated mobile sportsbooks active. College player prop bets are prohibited; pro player props and SGPs are permitted.',
  },
  MI: {
    stateCode: 'MI',
    stateName: 'Michigan',
    sportsbookLegal: true,
    collegePropsAllowed: true,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'MGCB regulates mobile sportsbooks.',
    notes:
      'Regulated mobile sportsbooks active. Both pro and college markets (including standard college props where offered by operators) are permitted.',
  },
  AZ: {
    stateCode: 'AZ',
    stateName: 'Arizona',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'ADG regulates mobile sportsbooks.',
    notes: 'Regulated mobile sportsbooks active. College player props are prohibited.',
  },
  FL: {
    stateCode: 'FL',
    stateName: 'Florida',
    sportsbookLegal: true,
    collegePropsAllowed: true,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'Hard Rock Bet holds the state compact monopoly; FD/DK/Fanatics are not licensed in FL.',
    notes:
      'Single-operator regulated market (Hard Rock Bet only). Multi-book arbitrage across FanDuel/DraftKings/Fanatics is not executable inside Florida.',
  },
  NV: {
    stateCode: 'NV',
    stateName: 'Nevada',
    sportsbookLegal: true,
    collegePropsAllowed: true,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'NGC regulates retail and in-person-registered mobile books; FD/DK/Fanatics online sportsbooks do not operate in NV.',
    notes:
      'Regulated sportsbooks with in-person registration requirement; FanDuel/DraftKings/Fanatics online books are unavailable in Nevada.',
  },
  MD: {
    stateCode: 'MD',
    stateName: 'Maryland',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'MLGCA oversees sportsbooks.',
    notes: 'Regulated mobile sportsbooks active. College player props are banned in Maryland.',
  },
  LA: {
    stateCode: 'LA',
    stateName: 'Louisiana',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'LGCB regulates mobile sportsbooks across 55 participating parishes.',
    notes: 'Regulated mobile sportsbooks active in participating parishes. College player props are banned.',
  },
  NC: {
    stateCode: 'NC',
    stateName: 'North Carolina',
    sportsbookLegal: true,
    collegePropsAllowed: true,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'North Carolina State Lottery Commission regulates mobile sportsbooks.',
    notes: 'Regulated mobile sportsbooks active (FD, DK, Fanatics, BetMGM, ESPN BET).',
  },
  IN: {
    stateCode: 'IN',
    stateName: 'Indiana',
    sportsbookLegal: true,
    collegePropsAllowed: true,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'IGC regulates mobile sportsbooks.',
    notes: 'Regulated mobile sportsbooks active with broad pro and college markets.',
  },
  TN: {
    stateCode: 'TN',
    stateName: 'Tennessee',
    sportsbookLegal: true,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: true,
    sgpAllowed: true,
    predictionMarketsNote: 'SWC regulates online-only sportsbooks.',
    notes: 'Regulated online-only sportsbooks active. In-game college player props are prohibited.',
  },
};

const IANA_TIMEZONE_TO_STATE: Record<string, string> = {
  'America/Phoenix': 'AZ',
  'US/Arizona': 'AZ',
  'America/Denver': 'CO',
  'America/Detroit': 'MI',
  'America/Indiana/Indianapolis': 'IN',
  'America/Indiana/Knox': 'IN',
  'America/Indiana/Marengo': 'IN',
  'America/Indiana/Petersburg': 'IN',
  'America/Indiana/Tell_City': 'IN',
  'America/Indiana/Vevay': 'IN',
  'America/Indiana/Vincennes': 'IN',
  'America/Indiana/Winamac': 'IN',
  'America/Kentucky/Louisville': 'KY',
  'America/Kentucky/Monticello': 'KY',
  'America/Boise': 'ID',
  'America/Anchorage': 'AK',
  'America/Juneau': 'AK',
  'America/Nome': 'AK',
  'Pacific/Honolulu': 'HI',
  'America/Chicago': 'IL',
  'America/New_York': 'NY',
  'America/Los_Angeles': 'CA',
};

export function inferStateFromTimeZone(timeZone?: string | null): string | null {
  const tz = (timeZone || '').trim();
  if (!tz) return null;
  return IANA_TIMEZONE_TO_STATE[tz] || null;
}

export function resolveEffectiveUserState(options: {
  explicitState?: string | null;
  geoRegion?: string | null;
  clientTimeZone?: string | null;
  envDefault?: string | null;
}): string {
  const clean = (v?: string | null): string | null => {
    const raw = (v || '').trim();
    if (!raw) return null;
    const upper = raw.toUpperCase();
    if (/^[A-Z]{2}$/.test(upper)) return upper;
    // Handle full state names from CDN geo headers (e.g., "Arizona" -> "AZ")
    const lower = raw.toLowerCase();
    for (const [code, rule] of Object.entries(US_JURISDICTION_RULES)) {
      if (rule.stateName.toLowerCase() === lower) return code;
    }
    return null;
  };
  return (
    clean(options.explicitState) ||
    clean(options.geoRegion) ||
    clean(inferStateFromTimeZone(options.clientTimeZone)) ||
    clean(options.envDefault) ||
    clean(process.env.USER_DEFAULT_STATE) ||
    'US'
  );
}

export function checkJurisdictionCompliance(
  stateCode?: string | null,
  options?: { clientTimeZone?: string | null; geoRegion?: string | null }
): JurisdictionRule {
  const normalized = resolveEffectiveUserState({
    explicitState: stateCode,
    geoRegion: options?.geoRegion,
    clientTimeZone: options?.clientTimeZone,
  });
  if (US_JURISDICTION_RULES[normalized]) {
    return US_JURISDICTION_RULES[normalized];
  }
  return {
    stateCode: normalized || 'US',
    stateName: normalized === 'US' ? 'United States (Unselected State)' : normalized || 'Unknown Jurisdiction',
    sportsbookLegal: false,
    collegePropsAllowed: false,
    liveMicroBetsAllowed: false,
    sgpAllowed: false,
    predictionMarketsNote:
      'Select your US state in Jurisdiction settings or check your state gaming commission before execution.',
    notes:
      'Jurisdiction not explicitly verified in local state matrix. Treat all sportsbook pricing as informational until local licensing and college-prop restrictions are verified.',
  };
}

export function assertComplianceStateMatchesSelection(
  selectedDropdownState: string | null | undefined,
  auditorComplianceStateCode: string | null | undefined
): void {
  const expected = (selectedDropdownState || '').trim().toUpperCase();
  if (!expected || !/^[A-Z]{2}$/.test(expected) || expected === 'US') {
    return;
  }
  const actual = (auditorComplianceStateCode || '').trim().toUpperCase();
  if (actual !== expected) {
    throw new Error(
      `COMPLIANCE_STATE_MISMATCH: Selected jurisdiction dropdown state "${expected}" does not match auditor compliance state "${actual || 'UNSET'}". Prompt-text state inference is prohibited.`
    );
  }
}

export function listAllJurisdictionRules(): JurisdictionRule[] {
  return Object.values(US_JURISDICTION_RULES).sort((a, b) =>
    a.stateCode.localeCompare(b.stateCode)
  );
}
