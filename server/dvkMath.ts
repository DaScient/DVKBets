import type {
  CalibratedAudit,
  DataQualityDiagnostics,
  MarketSourceType,
  RefusalGateCode,
  SignalAgreementAudit,
  WorkerHealthSummary,
} from '../src/types/dvk.ts';
import type { PredictionItem } from '../src/types/prediction.ts';
import {
  DEFAULT_CALIBRATION_TEMPERATURE,
  MIN_DATA_QUALITY_ACTIONABLE,
  assertDevigSanity,
  blendLogOdds,
  devigValidated,
  shinDevig,
  temperatureScaleProb,
  temperatureScaleThreeWay,
} from '../src/lib/spec/devig.ts';
import {
  breakEvenProb as specBreakEvenProb,
  evPerUnit as specEvPerUnit,
  kellyFraction as specKellyFraction,
  probToAmericanOdds,
} from '../src/lib/spec/oddsMath.ts';
import {
  isPregameCutoffExpired,
  normalizeIngestedMarketType,
} from '../src/lib/marketIsolation.ts';
import { checkMoneylineSpreadSignSanity, teamsMatchStrict } from './teamMatching.ts';

export { probToAmericanOdds };

/**
 * Deterministic quantitative audit engine implementing `predictions_spec.txt`:
 * - §4 Single-book Shin / multiplicative de-vigging & conservative edge thresholds
 * - §5 Calibration shrinkage toward de-vigged market & signal agreement ratio
 * - §6 Push-aware calibrated EV & quarter-Kelly stake sizing with hard caps (3u & 2% bankroll)
 * - §8 Cross-game correlation haircut & 0.15x Kelly parlay sizing
 * - §10 Hard refusal gates & provenance sizing halt
 */

export const SPEC_CONSTANTS = {
  // Market-specific shrinkage mirroring bets_worker.js CAL.LAMBDA_BY_MARKET
  LAMBDA_BY_MARKET: {
    moneyline: { fanduel: 0.55, espn: 0.45, none: 0.3 },
    '1x2': { fanduel: 0.5, espn: 0.4, none: 0.28 },
    draw_no_bet: { fanduel: 0.5, espn: 0.4, none: 0.28 },
    spread: { fanduel: 0.45, espn: 0.35, none: 0.25 },
    asian_handicap: { fanduel: 0.42, espn: 0.34, none: 0.24 },
    puck_line: { fanduel: 0.42, espn: 0.34, none: 0.24 },
    run_line: { fanduel: 0.42, espn: 0.34, none: 0.24 },
    total: { fanduel: 0.3, espn: 0.25, none: 0.2 },
    team_total: { fanduel: 0.28, espn: 0.24, none: 0.18 },
  } as Record<string, { fanduel: number; espn: number; none: number }>,
  MAX_PLAUSIBLE_EDGE: 0.085, // >8.5 pp calibrated edge -> palp/model-error refusal gate
  MAX_PLAUSIBLE_EV: 0.12, // >12% calibrated EV on the main line -> palp/model-error refusal gate
  LAMBDA_FANDUEL: 0.75,
  LAMBDA_POLYMARKET: 0.75,
  LAMBDA_ESPN: 0.6,
  LAMBDA_MODEL_ONLY: 0.4,
  EDGE_THRESHOLD_FANDUEL: 0.025,
  EDGE_THRESHOLD_ESPN: 0.035,
  MIN_DATA_QUALITY_ACTIONABLE: MIN_DATA_QUALITY_ACTIONABLE, // 0.80 actionable DQ gate
  MODEL_CALIBRATION_TEMPERATURE: DEFAULT_CALIBRATION_TEMPERATURE, // 1.02 calibrated standalone OOS temperature scaling (Item 5)
  MIN_NET_AGREEMENT_ACTIONABLE: 0.5,
  SINGLE_KELLY_FRACTION: 0.25,
  PARLAY_KELLY_FRACTION: 0.15,
  MAX_SINGLE_UNITS: 3.0,
  MAX_PARLAY_UNITS: 2.0,
  MAX_BANKROLL_PCT_SINGLE: 0.02,
  MAX_BANKROLL_PCT_PARLAY: 0.015,
  CROSS_GAME_CORRELATION_HAIRCUT: 0.035, // Midpoint of 2%-5% spec range
  DEFAULT_UNIT_PCT_OF_BANKROLL: 0.01,
  DISCLAIMER:
    'Model output, not financial advice. Markets move; verify live price before staking.',
} as const;

export function resolveShrinkageLambda(
  market: string,
  marketSource: MarketSourceType
): number {
  if (marketSource === 'polymarket' || market === 'market') {
    return SPEC_CONSTANTS.LAMBDA_POLYMARKET;
  }
  const sourceKey: 'fanduel' | 'espn' | 'none' =
    marketSource === 'fanduel' ? 'fanduel' : marketSource === 'espn' ? 'espn' : 'none';
  const marketTable = SPEC_CONSTANTS.LAMBDA_BY_MARKET[market];
  if (marketTable) {
    return marketTable[sourceKey];
  }
  if (sourceKey === 'fanduel') return SPEC_CONSTANTS.LAMBDA_FANDUEL;
  if (sourceKey === 'espn') return SPEC_CONSTANTS.LAMBDA_ESPN;
  return SPEC_CONSTANTS.LAMBDA_MODEL_ONLY;
}

export function americanToDecimal(american: number | null | undefined): number | null {
  if (american == null || !Number.isFinite(american) || american === 0) return null;
  if (american > 0) {
    return 1 + american / 100;
  }
  return 1 + 100 / Math.abs(american);
}

export function decimalToAmerican(decimal: number | null | undefined): string | null {
  if (decimal == null || !Number.isFinite(decimal) || decimal <= 1.001) return null;
  if (decimal >= 2.0) {
    return `+${Math.round((decimal - 1) * 100)}`;
  }
  return `${Math.round(-100 / (decimal - 1))}`;
}

export function americanToRawImplied(american: number | null | undefined): number | null {
  if (american == null || !Number.isFinite(american) || american === 0) return null;
  if (american > 0) {
    return 100 / (american + 100);
  }
  const abs = Math.abs(american);
  return abs / (abs + 100);
}

export function multiplicativeDevigTwoWay(
  priceA: number | null | undefined,
  priceB: number | null | undefined
): { probA: number; probB: number; vig: number } | null {
  const rawA = americanToRawImplied(priceA);
  const rawB = americanToRawImplied(priceB);
  if (rawA == null || rawB == null) return null;
  const overround = rawA + rawB;
  if (overround <= 0) return null;
  return {
    probA: rawA / overround,
    probB: rawB / overround,
    vig: Math.max(0, overround - 1),
  };
}

export function detectMarketSource(item: PredictionItem): {
  source: MarketSourceType;
  providerLabel: string;
} {
  const anyItem = item as PredictionItem & {
    upstream?: { market?: string | null; fixture?: string | null };
  };

  const rawSource = (
    anyItem.upstream?.market ??
    item.odds?.source ??
    (item.domain === 'markets' && item.prediction.impliedProb != null ? 'polymarket' : null)
  );

  if (!rawSource) {
    // Also check provenance sources if odds exist
    const marketProv = item.sources?.find((s) => s.type === 'market');
    if (marketProv) {
      const lower = marketProv.name.toLowerCase();
      if (lower.includes('fanduel')) return { source: 'fanduel', providerLabel: 'FanDuel' };
      if (lower.includes('polymarket')) return { source: 'polymarket', providerLabel: 'Polymarket' };
      if (lower.includes('espn')) return { source: 'espn', providerLabel: 'ESPN' };
    }
    return { source: null, providerLabel: 'Model-only (no live book)' };
  }

  const lower = String(rawSource).toLowerCase();
  if (lower.includes('fanduel')) return { source: 'fanduel', providerLabel: item.odds?.provider || 'FanDuel' };
  if (lower.includes('polymarket')) return { source: 'polymarket', providerLabel: 'Polymarket' };
  if (lower.includes('espn')) return { source: 'espn', providerLabel: item.odds?.provider || 'ESPN Odds' };
  return { source: null, providerLabel: 'Model-only (no live book)' };
}

/**
 * Computes exact n-way (Shin for 3-way / soccer / high-vig / skewed markets, Power/multiplicative
 * for 2-way) de-vigged implied probability for the selected market, enforcing the hard sanity
 * check that `devig_prob < breakeven_prob` on every positive-vig book.
 */
export function resolveSelectedMarketDevig(item: PredictionItem): {
  impliedProb: number | null;
  vig: number | null;
  decimalOdds: number | null;
  americanOdds: string | null;
  method: 'shin' | 'power' | 'multiplicative' | 'additive' | 'direct' | null;
  devigViolation: string | null;
  threeWayMarketProbs?: { home: number; draw: number; away: number } | null;
} {
  const p = item.prediction;
  const odds = item.odds;
  const normalizedMarket = normalizeIngestedMarketType(item.selected_pick?.market_type || p.market, {
    pick: item.selected_pick?.selection_side || p.pick,
    selection: item.selected_pick?.selection || p.pickName,
    domain: item.domain,
    line: item.selected_pick?.line_value ?? p.line,
    hasTotalOdds: odds?.total != null,
  });

  // Prediction markets (Polymarket): impliedProb is direct market price, decimal = 1 / impliedProb
  if (normalizedMarket === 'market' || item.domain === 'markets') {
    const implied = p.impliedProb != null && p.impliedProb > 0 && p.impliedProb < 1 ? p.impliedProb : null;
    const decFromPrice = americanToDecimal(p.price);
    const dec = decFromPrice ?? (implied ? 1 / implied : null);
    return {
      impliedProb: implied,
      vig: 0.02, // Polymarket typical spread/fee proxy
      decimalOdds: dec,
      americanOdds: p.american ?? decimalToAmerican(dec),
      method: 'direct',
      devigViolation: null,
    };
  }

  // Total / Team total market (Over / Under)
  if ((normalizedMarket === 'total' || normalizedMarket === 'team_total') && odds && odds.overPrice != null && odds.underPrice != null) {
    const dOver = americanToDecimal(odds.overPrice);
    const dUnder = americanToDecimal(odds.underPrice);
    const isOver = p.pick === 'over' || /\bover\b/i.test(p.pickName || '');
    const sidePrice = p.price ?? (isOver ? odds.overPrice : odds.underPrice);
    const dec = americanToDecimal(sidePrice);
    if (dOver && dUnder) {
      const check = devigValidated([dOver, dUnder], { marketType: normalizedMarket, sport: item.domain });
      if (!check.ok) {
        return {
          impliedProb: null,
          vig: null,
          decimalOdds: dec,
          americanOdds: p.american ?? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`),
          method: null,
          devigViolation: check.reason,
        };
      }
      return {
        impliedProb: isOver ? check.result.probs[0] : check.result.probs[1],
        vig: check.result.vig,
        decimalOdds: dec,
        americanOdds: p.american ?? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`),
        method: check.result.method,
        devigViolation: null,
      };
    }
  }

  // Spread / Asian handicap / Puck line / Run line market (Home / Away)
  if (
    (normalizedMarket === 'spread' || normalizedMarket === 'asian_handicap' || normalizedMarket === 'puck_line' || normalizedMarket === 'run_line') &&
    odds &&
    odds.spreadHomePrice != null &&
    odds.spreadAwayPrice != null
  ) {
    const dHome = americanToDecimal(odds.spreadHomePrice);
    const dAway = americanToDecimal(odds.spreadAwayPrice);
    const isHome = p.pick === 'home';
    const sidePrice = p.price ?? (isHome ? odds.spreadHomePrice : odds.spreadAwayPrice);
    const dec = americanToDecimal(sidePrice);
    if (dHome && dAway) {
      const check = devigValidated([dHome, dAway], { marketType: p.market, sport: item.domain });
      if (!check.ok) {
        return {
          impliedProb: null,
          vig: null,
          decimalOdds: dec,
          americanOdds: p.american ?? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`),
          method: null,
          devigViolation: check.reason,
        };
      }
      return {
        impliedProb: isHome ? check.result.probs[0] : check.result.probs[1],
        vig: check.result.vig,
        decimalOdds: dec,
        americanOdds: p.american ?? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`),
        method: check.result.method,
        devigViolation: null,
      };
    }
  }

  // 3-way 1x2 market (MANDATORY for soccer h2h/1x2 or whenever drawMl is present)
  const isThreeWaySoccer =
    p.market === '1x2' ||
    (p.market === 'moneyline' && (item.domain === 'soccer' || odds?.drawMl != null));

  if (isThreeWaySoccer) {
    const sidePrice =
      p.price ??
      (p.pick === 'home' ? odds?.homeMl : p.pick === 'draw' ? odds?.drawMl : odds?.awayMl) ??
      null;
    const dec = americanToDecimal(sidePrice);
    const americanStr =
      p.american ?? (sidePrice != null ? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`) : null);

    if (!odds || odds.homeMl == null || odds.drawMl == null || odds.awayMl == null) {
      return {
        impliedProb: null,
        vig: null,
        decimalOdds: dec,
        americanOdds: americanStr,
        method: null,
        devigViolation:
          '3-way market feed missing Draw price (home/draw/away required); refusing 2-way normalization that inflates devig_prob above break-even.',
      };
    }

    const dHome = americanToDecimal(odds.homeMl);
    const dDraw = americanToDecimal(odds.drawMl);
    const dAway = americanToDecimal(odds.awayMl);
    if (!dHome || !dDraw || !dAway) {
      return {
        impliedProb: null,
        vig: null,
        decimalOdds: dec,
        americanOdds: americanStr,
        method: null,
        devigViolation: 'Invalid decimal odds on one or more 3-way (Home/Draw/Away) outcomes.',
      };
    }

    const shin = shinDevig([dHome, dDraw, dAway]);
    if (!shin) {
      return {
        impliedProb: null,
        vig: null,
        decimalOdds: dec,
        americanOdds: americanStr,
        method: null,
        devigViolation: 'Shin 3-way de-vig failed to converge.',
      };
    }

    const sanity = assertDevigSanity([dHome, dDraw, dAway], shin.probs, shin.overround);
    if (!sanity.ok) {
      return {
        impliedProb: null,
        vig: shin.vig,
        decimalOdds: dec,
        americanOdds: americanStr,
        method: 'shin',
        devigViolation: sanity.reason || '3-way Shin de-vig failed devig < break-even sanity assertion.',
      };
    }

    const selectedImplied =
      p.pick === 'home' ? shin.probs[0] : p.pick === 'draw' ? shin.probs[1] : shin.probs[2];
    if (dec != null && selectedImplied >= 1 / dec - 1e-6) {
      return {
        impliedProb: null,
        vig: shin.vig,
        decimalOdds: dec,
        americanOdds: americanStr,
        method: 'shin',
        devigViolation: `Selected side devig_prob (${(selectedImplied * 100).toFixed(2)}%) >= break-even (${((1 / dec) * 100).toFixed(2)}%) — feed rejected.`,
      };
    }

    return {
      impliedProb: selectedImplied,
      vig: shin.vig,
      decimalOdds: dec,
      americanOdds: americanStr,
      method: 'shin',
      devigViolation: null,
      threeWayMarketProbs: {
        home: Number(shin.probs[0].toFixed(4)),
        draw: Number(shin.probs[1].toFixed(4)),
        away: Number(shin.probs[2].toFixed(4)),
      },
    };
  }

  // 2-way Moneyline / Draw No Bet market (auto-selects Shin on skewed/high-vig markets like MMA)
  if ((p.market === 'moneyline' || p.market === 'draw_no_bet') && odds && odds.homeMl != null && odds.awayMl != null) {
    const dHome = americanToDecimal(odds.homeMl);
    const dAway = americanToDecimal(odds.awayMl);
    const isHome = p.pick === 'home';
    const sidePrice = p.price ?? (isHome ? odds.homeMl : odds.awayMl);
    const dec = americanToDecimal(sidePrice);
    if (dHome && dAway) {
      const check = devigValidated([dHome, dAway], { marketType: p.market, sport: item.domain });
      if (!check.ok) {
        return {
          impliedProb: null,
          vig: null,
          decimalOdds: dec,
          americanOdds: p.american ?? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`),
          method: null,
          devigViolation: check.reason,
        };
      }
      return {
        impliedProb: isHome ? check.result.probs[0] : check.result.probs[1],
        vig: check.result.vig,
        decimalOdds: dec,
        americanOdds: p.american ?? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`),
        method: check.result.method,
        devigViolation: null,
      };
    }
  }

  // Fallback to worker fields (still enforces devig < break-even when executable odds exist)
  const dec = americanToDecimal(p.price);
  const rawImp = p.price != null ? americanToRawImplied(p.price) : null;
  let implied: number | null = null;
  if (p.market === 'moneyline' && p.impliedProb != null) {
    implied = p.pick === 'away' && odds?.implied?.away != null ? odds.implied.away : p.impliedProb;
  } else if (rawImp != null) {
    // Strip standard ~4.5% two-way vig if opposite side wasn't provided
    implied = Math.min(0.98, Math.max(0.02, rawImp / 1.045));
  } else if (p.impliedProb != null) {
    implied = p.impliedProb;
  }

  let devigViolation: string | null = null;
  if (implied != null && dec != null && dec > 1 && implied >= 1 / dec - 1e-6) {
    devigViolation = `Fallback devig_prob (${(implied * 100).toFixed(2)}%) >= break-even (${((1 / dec) * 100).toFixed(2)}%) — feed rejected.`;
    implied = null;
  }

  const rawMethod = odds?.implied?.method;
  const normalizedMethod: 'shin' | 'power' | 'multiplicative' | 'additive' | 'direct' =
    rawMethod === 'shin' || rawMethod === 'power' || rawMethod === 'additive' || rawMethod === 'direct'
      ? rawMethod
      : 'multiplicative';

  return {
    impliedProb: implied,
    vig: odds?.implied?.vig ?? null,
    decimalOdds: dec,
    americanOdds: p.american ?? (p.price != null ? (p.price > 0 ? `+${p.price}` : `${p.price}`) : null),
    method: normalizedMethod,
    devigViolation,
  };
}

export function formatPickDisplay(item: PredictionItem): string {
  const p = item.prediction;
  if (p.line == null) {
    if (p.market === '1x2' && p.pick === 'draw') return 'Draw (90m)';
    if (p.market === 'draw_no_bet') return `${p.pickName} (DNB)`;
    return `${p.pickName}${p.market === 'moneyline' ? ' ML' : ''}`;
  }
  const resolvedMkt = normalizeIngestedMarketType(item.selected_pick?.market_type || p.market, {
    pick: item.selected_pick?.selection_side || p.pick,
    selection: item.selected_pick?.selection || p.pickName,
    domain: item.domain,
    line: item.selected_pick?.line_value ?? p.line,
    hasTotalOdds: item.odds?.total != null,
  });
  if (resolvedMkt === 'total' || resolvedMkt === 'team_total') {
    const prefix = p.pick === 'over' ? 'Over' : p.pick === 'under' ? 'Under' : p.pickName;
    return `${prefix} ${p.line}`;
  }
  const signedLine = p.line > 0 ? `+${p.line}` : `${p.line}`;
  return `${p.pickName} ${signedLine}`;
}

export function auditSignalAgreement(item: PredictionItem): SignalAgreementAudit {
  const p = item.prediction;
  const resolvedMkt = normalizeIngestedMarketType(item.selected_pick?.market_type || p.market, {
    pick: item.selected_pick?.selection_side || p.pick,
    selection: item.selected_pick?.selection || p.pickName,
    domain: item.domain,
    line: item.selected_pick?.line_value ?? p.line,
    hasTotalOdds: item.odds?.total != null,
  });
  const isTotal = resolvedMkt === 'total' || resolvedMkt === 'team_total';

  // Mirror bets_worker.js calibrate(): totals only count total-scoped voters;
  // side markets (ML/spread) exclude total-scoped voters.
  const nonMarketSignals = (p.signals || []).filter(
    (s) =>
      s.key !== 'market' &&
      s.prob != null &&
      (isTotal ? s.scope === 'total' || s.scope === 'team_total' : s.scope !== 'total' && s.scope !== 'team_total')
  );

  let aligned = 0;
  let conflicts = 0;

  if (isTotal) {
    const pickSide = p.pick;
    aligned = nonMarketSignals.filter((s) => s.agree === pickSide).length;
    conflicts = nonMarketSignals.filter((s) => Boolean(s.agree) && s.agree !== pickSide).length;
  } else if (p.pick === 'home' || p.pick === 'away') {
    const pickSide = p.pick;
    aligned = nonMarketSignals.filter((s) => s.agree === pickSide).length;
    // If agree is null/unspecified, infer from prob relative to 0.5
    if (aligned === 0 && nonMarketSignals.length > 0) {
      aligned = nonMarketSignals.filter((s) => {
        if (s.prob == null) return false;
        return pickSide === 'home' ? s.prob >= 0.5 : s.prob < 0.5;
      }).length;
    }
    const inferredConflicts = nonMarketSignals.filter(
      (s) => Boolean(s.agree) && s.agree !== pickSide
    ).length;
    conflicts = Math.max(0, p.conflicts || inferredConflicts);
  } else {
    // For prediction markets/forecasts/draws, use non-conflicting non-market signals
    conflicts = Math.max(0, p.conflicts || 0);
    aligned = Math.max(0, nonMarketSignals.length - conflicts);
  }

  const totalNonMarket = isTotal
    ? nonMarketSignals.length
    : Math.max(nonMarketSignals.length, aligned + conflicts);
  const netAgreementRatio =
    totalNonMarket > 0 ? (aligned - conflicts) / totalNonMarket : 0;

  return {
    aligned,
    conflicts,
    totalNonMarket,
    netAgreementRatio: Number(netAgreementRatio.toFixed(3)),
    demotedToLean: totalNonMarket > 0 && netAgreementRatio < SPEC_CONSTANTS.MIN_NET_AGREEMENT_ACTIONABLE,
    suppressed: totalNonMarket > 0 && conflicts > aligned,
  };
}

export function auditPredictionItem(
  item: PredictionItem,
  options: {
    quoteTimestamp?: string;
    health?: WorkerHealthSummary | null;
    bankroll?: number | null;
    nowMs?: number;
  } = {}
): CalibratedAudit {
  const p = item.prediction;
  const normalizedMarket = normalizeIngestedMarketType(item.selected_pick?.market_type || p.market, {
    pick: item.selected_pick?.selection_side || p.pick,
    selection: item.selected_pick?.selection || p.pickName,
    domain: item.domain,
    line: item.selected_pick?.line_value ?? p.line,
    hasTotalOdds: item.odds?.total != null,
  });
  const activeMarketEntry =
    item.markets?.[normalizedMarket as keyof typeof item.markets] ??
    item.markets?.[p.market as keyof typeof item.markets] ??
    (normalizedMarket === 'moneyline' && item.domain === 'soccer' ? item.markets?.['1x2'] : undefined);
  const activeLine =
    activeMarketEntry?.posted_line ?? item.selected_pick?.line_value ?? p.line ?? null;
  const isHalfPointHook = activeLine != null && isHalfPointLine(activeLine);
  const isLineMarket =
    normalizedMarket === 'spread' ||
    normalizedMarket === 'asian_handicap' ||
    normalizedMarket === 'puck_line' ||
    normalizedMarket === 'run_line' ||
    normalizedMarket === 'total' ||
    normalizedMarket === 'team_total';
  const canPush =
    normalizedMarket === 'draw_no_bet'
      ? true
      : isHalfPointHook
        ? false
        : isLineMarket && activeLine != null && Math.abs(activeLine - Math.round(activeLine)) < 1e-6;
  // Deterministic .5 hook invariant: half-point spreads & totals can NEVER push (pushProb = 0).
  const pushProb = isHalfPointHook
    ? 0
    : activeMarketEntry?.push_prob != null &&
        Number.isFinite(activeMarketEntry.push_prob) &&
        activeMarketEntry.push_prob > 0
      ? Math.min(0.45, activeMarketEntry.push_prob)
      : 0;
  const provenanceTier = activeMarketEntry?.provenance_tier;

  const { source: marketSource, providerLabel } = detectMarketSource(item);
  const {
    impliedProb,
    vig,
    decimalOdds,
    americanOdds,
    method: devigMethod,
    devigViolation,
  } = resolveSelectedMarketDevig(item);

  const isThreeWayTarget =
    p.market === '1x2' ||
    (p.market === 'moneyline' && (item.domain === 'soccer' || item.odds?.drawMl != null));

  // Verify model output space matches the market arity (3-way Win/Draw/Loss vs 2-way)
  const rawThreeWay = activeMarketEntry?.three_way_probs ?? null;
  let threeWayValid = false;
  let calibratedThreeWay: { home: number; draw: number; away: number } | null = null;
  if (
    rawThreeWay &&
    Number.isFinite(rawThreeWay.home) &&
    Number.isFinite(rawThreeWay.draw) &&
    Number.isFinite(rawThreeWay.away) &&
    rawThreeWay.home > 0 &&
    rawThreeWay.draw > 0 &&
    rawThreeWay.away > 0 &&
    Math.abs(rawThreeWay.home + rawThreeWay.draw + rawThreeWay.away - 1) <= 0.005
  ) {
    threeWayValid = true;
    const [ch, cd, ca] = temperatureScaleThreeWay(
      [rawThreeWay.home, rawThreeWay.draw, rawThreeWay.away],
      SPEC_CONSTANTS.MODEL_CALIBRATION_TEMPERATURE
    );
    calibratedThreeWay = { home: ch, draw: cd, away: ca };
  }

  const modelOutputSpace: CalibratedAudit['modelOutputSpace'] = isThreeWayTarget
    ? threeWayValid
      ? '3way_1x2'
      : '2way'
    : '2way';
  const modelSpaceMismatch = isThreeWayTarget && !threeWayValid;

  const rawProb = Math.min(0.99 - pushProb, Math.max(0.01, p.prob ?? 0.5));

  // Step 1: Standalone out-of-sample calibration (temperature scaling, independent of book odds)
  const temperatureCalibratedProb =
    isThreeWayTarget && calibratedThreeWay
      ? p.pick === 'home'
        ? calibratedThreeWay.home
        : p.pick === 'draw'
        ? calibratedThreeWay.draw
        : calibratedThreeWay.away
      : temperatureScaleProb(rawProb, SPEC_CONSTANTS.MODEL_CALIBRATION_TEMPERATURE);

  // Step 2: Market-blending via log-odds pooling ONLY AFTER both model and de-vigged market
  // are confirmed in the same probability space and satisfy devig < break-even.
  const effectiveMarketKey = isThreeWayTarget ? '1x2' : normalizedMarket;
  const shrinkageLambda = resolveShrinkageLambda(effectiveMarketKey, marketSource);

  const canBlendWithMarket =
    impliedProb != null && devigViolation == null && !modelSpaceMismatch;
  const calibratedProb = canBlendWithMarket
    ? Number(
        Math.min(
          0.99 - pushProb,
          Math.max(0.01, blendLogOdds(temperatureCalibratedProb, impliedProb, shrinkageLambda))
        ).toFixed(4)
      )
    : Number(Math.min(0.99 - pushProb, Math.max(0.01, temperatureCalibratedProb)).toFixed(4));

  // §4 Edge & threshold
  const rawEdge = impliedProb != null ? Number((rawProb - impliedProb).toFixed(4)) : null;
  const calibratedEdge = impliedProb != null ? Number((calibratedProb - impliedProb).toFixed(4)) : null;
  const edgeThreshold =
    marketSource === 'fanduel' || marketSource === 'polymarket'
      ? SPEC_CONSTANTS.EDGE_THRESHOLD_FANDUEL
      : SPEC_CONSTANTS.EDGE_THRESHOLD_ESPN;

  // §6.1 Push-aware break-even probability & calibrated EV directly from executable decimal odds d
  // EV = p_cal * (d - 1) - (1 - p_cal - p_push) = (p_cal * d) - 1 when p_push = 0
  const breakEven =
    decimalOdds != null && decimalOdds > 1
      ? Number(specBreakEvenProb(decimalOdds, pushProb).toFixed(4))
      : null;

  const rawEv =
    decimalOdds != null
      ? Number(specEvPerUnit(rawProb, decimalOdds, pushProb).toFixed(4))
      : p.ev;

  const calibratedEv =
    decimalOdds != null && marketSource !== null && devigViolation == null && !modelSpaceMismatch
      ? Number(specEvPerUnit(calibratedProb, decimalOdds, pushProb).toFixed(4))
      : null;

  const dataQuality = Number(Math.min(1, Math.max(0, p.dataQuality ?? 0)).toFixed(2));
  const riskAdjustedEv =
    calibratedEv != null ? Number((calibratedEv * dataQuality).toFixed(4)) : null;

  // Data-quality diagnostic breakdown (helps explain <80% DQ root causes)
  const hasSharpRef = Boolean(
    item.odds?.prior &&
      (/pinnacle|fanduel|draftkings|sharp/i.test(item.odds.prior.provider || '') ||
        item.odds.prior.implied?.home != null)
  );
  const hasCompleteThreeWay =
    !isThreeWayTarget ||
    (item.odds?.homeMl != null && item.odds?.drawMl != null && item.odds?.awayMl != null);
  const hasTotalsOrSpread = Boolean(item.odds?.total != null || item.odds?.spread != null);
  const hasTeamFormAndProfile = (p.signals || []).some(
    (s) => s.key === 'form' || s.key === 'profile' || s.key === 'rating'
  );
  const hasLineupOrContext = Boolean(
    (item.context?.injuries && item.context.injuries.length > 0) ||
      (item.context?.news && item.context.news.length > 0) ||
      item.context?.weather != null
  );
  const missingFeatures: string[] = [];
  if (!hasSharpRef) missingFeatures.push('sharp reference book (Pinnacle/2nd book)');
  if (!hasCompleteThreeWay) missingFeatures.push('3-way Draw odds');
  if (!hasTotalsOrSpread) missingFeatures.push('totals/spread xG anchor');
  if (!hasTeamFormAndProfile) missingFeatures.push('team form/efficiency stats');
  if (!hasLineupOrContext) missingFeatures.push('lineup/injury/news context');

  const dataQualityDiagnostics: DataQualityDiagnostics = {
    score: dataQuality,
    passesActionableGate: dataQuality >= SPEC_CONSTANTS.MIN_DATA_QUALITY_ACTIONABLE,
    hasSharpReferenceBook: hasSharpRef,
    hasCompleteThreeWayOdds: hasCompleteThreeWay,
    hasTotalsOrSpreadAnchor: hasTotalsOrSpread,
    hasTeamFormAndProfile,
    hasLineupOrContext,
    missingFeatures,
  };

  // §5.3 Signal agreement & conflicts
  const agreement = auditSignalAgreement(item);

  // §10 Hard Refusal Gates
  const refusalGates: RefusalGateCode[] = [];
  const refusalReasons: string[] = [];

  // Pre-calibration Moneyline-to-Spread Sign Sanity Check (quarantine SIGN_MISMATCH)
  // Check both odds.spread AND any posted spread line on prediction.line / markets.spread so an
  // inverted neutral-site spread line can never slip through when odds.spread is absent or divergent.
  const isSpreadLikeMarket =
    p.market === 'spread' ||
    p.market === 'asian_handicap' ||
    p.market === 'puck_line' ||
    p.market === 'run_line';
  const orientedPredictionHomeSpread =
    isSpreadLikeMarket && typeof p.line === 'number' && Number.isFinite(p.line)
      ? p.pick === 'home'
        ? p.line
        : p.pick === 'away'
          ? -p.line
          : null
      : null;
  const scopedSpreadEntry = item.markets?.spread;
  const orientedScopedHomeSpread =
    scopedSpreadEntry && typeof scopedSpreadEntry.posted_line === 'number' && Number.isFinite(scopedSpreadEntry.posted_line)
      ? scopedSpreadEntry.pick === 'home'
        ? scopedSpreadEntry.posted_line
        : scopedSpreadEntry.pick === 'away'
          ? -scopedSpreadEntry.posted_line
          : null
      : null;

  const spreadSignCheck = checkMoneylineSpreadSignSanity({
    homeMl: item.odds?.homeMl,
    awayMl: item.odds?.awayMl,
    homeSpread: item.odds?.spread ?? orientedPredictionHomeSpread ?? orientedScopedHomeSpread,
    homeTeam: item.home?.name,
    awayTeam: item.away?.name,
  });
  const secondarySpreadSignCheck =
    spreadSignCheck.ok && orientedPredictionHomeSpread != null && item.odds?.spread != null
      ? checkMoneylineSpreadSignSanity({
          homeMl: item.odds?.homeMl,
          awayMl: item.odds?.awayMl,
          homeSpread: orientedPredictionHomeSpread,
          homeTeam: item.home?.name,
          awayTeam: item.away?.name,
        })
      : { ok: true, reason: null };

  const signMismatchDetail =
    item.odds?.signMismatch ||
    (!spreadSignCheck.ok ? spreadSignCheck.reason : null) ||
    (!secondarySpreadSignCheck.ok ? secondarySpreadSignCheck.reason : null);
  if (signMismatchDetail) {
    refusalGates.push('SIGN_MISMATCH');
    refusalReasons.push(signMismatchDetail);
  }

  // Hard Start-Time / In-Play Cutoff Gate (now >= commence_time - 60s)
  const isExpiredOrLive = isPregameCutoffExpired({
    startTs: item.startTs,
    start: item.start,
    statusState: item.status?.state,
    domain: item.domain,
    nowMs: options.nowMs,
  });
  if (isExpiredOrLive) {
    refusalGates.push('LIVE_OR_EXPIRED');
    refusalReasons.push(
      'Event is live or within the 60-second pre-game cutoff window — pre-game line is expired and not actionable.'
    );
  }

  if (devigViolation != null) {
    refusalGates.push('DEVIG_INVARIANT_VIOLATION');
    refusalReasons.push(devigViolation);
  }

  if (modelSpaceMismatch) {
    refusalGates.push('MODEL_SPACE_MISMATCH');
    refusalReasons.push(
      'Model emitted 2-way probabilities (excluding Draw) against a 3-way 1x2 market — blocked until 3-way Win/Draw/Loss distribution (sum = 1.0) or Draw No Bet market is used.'
    );
  }

  // Reconcile EV vs Audit Gate consistency: positive EV cannot coexist with negative calibrated edge
  // on the same book when pushProb == 0 (implies devig_prob >= break-even).
  if (
    devigViolation == null &&
    pushProb === 0 &&
    calibratedEv != null &&
    calibratedEv > 0 &&
    calibratedEdge != null &&
    calibratedEdge <= 0
  ) {
    refusalGates.push('DEVIG_INVARIANT_VIOLATION');
    refusalReasons.push(
      `Audit contradiction detected: positive Calib. EV (+${(calibratedEv * 100).toFixed(1)}%) with non-positive calibrated edge (${(calibratedEdge * 100).toFixed(1)} pp) implies devig_prob >= break-even — market feed rejected.`
    );
  }

  if (
    marketSource === null ||
    (impliedProb == null && devigViolation == null) ||
    provenanceTier === 'parity_derived' ||
    provenanceTier === 'stale_snapshot' ||
    provenanceTier === 'model_only'
  ) {
    refusalGates.push('MODEL_ONLY');
    refusalReasons.push(
      provenanceTier === 'parity_derived' || provenanceTier === 'stale_snapshot'
        ? `Provenance gate (${provenanceTier}): synthetic or stale quote cannot be sized with positive Kelly.`
        : 'Model-only: no live sportsbook price available (informational only, never sized).'
    );
  }

  if (marketSource === 'fanduel' && options.health?.fanduelCircuitOpen) {
    refusalGates.push('CIRCUIT_OPEN');
    refusalReasons.push('FanDuel upstream circuit is open/tripped; odds may be stale.');
  } else if (marketSource === 'espn' && options.health?.espnCircuitOpen) {
    refusalGates.push('CIRCUIT_OPEN');
    refusalReasons.push('ESPN upstream circuit is open/tripped; odds may be stale.');
  }

  // Context feed circuit breaker guard: prevent grading blind when context feeds (tsdb/intel/gozaddy) are open AND no roster/news context exists
  if (options.health?.contextCircuitOpen && !hasLineupOrContext && item.domain !== 'markets' && item.domain !== 'world') {
    refusalGates.push('CONTEXT_FEED_DEGRADED');
    refusalReasons.push(
      `Context feed circuit open (${(options.health.degradedContextFeeds || ['context']).join(', ')}) with zero injury/news context — blocked from grading blind.`
    );
  }

  if (dataQuality < SPEC_CONSTANTS.MIN_DATA_QUALITY_ACTIONABLE) {
    refusalGates.push('LOW_DATA_QUALITY');
    refusalReasons.push(
      `Data quality ${(dataQuality * 100).toFixed(0)}% is below the ${Math.round(
        SPEC_CONSTANTS.MIN_DATA_QUALITY_ACTIONABLE * 100
      )}% actionable floor${
        missingFeatures.length ? ` (missing: ${missingFeatures.slice(0, 2).join(', ')})` : ''
      }.`
    );
  }

  if (
    (normalizedMarket === 'total' || normalizedMarket === 'team_total' || p.market === 'total' || p.market === 'team_total') &&
    agreement.totalNonMarket === 0
  ) {
    refusalGates.push('NO_TOTAL_SIGNALS');
    refusalReasons.push(
      'No total-scoped signals available (side-ensemble signals are excluded from totals grading).'
    );
  }

  if (agreement.suppressed) {
    refusalGates.push('SIGNAL_CONFLICT');
    refusalReasons.push(
      `Ensemble divided: ${agreement.conflicts} dissenting signals exceed ${agreement.aligned} aligned signals.`
    );
  }

  if (decimalOdds == null && marketSource !== null) {
    refusalGates.push('MISSING_PRICE');
    refusalReasons.push('Live odds price is missing for the selected market.');
  }

  if (
    calibratedEv != null &&
    (calibratedEv <= 0 || (breakEven != null && calibratedProb <= breakEven))
  ) {
    refusalGates.push('NEGATIVE_CALIBRATED_EV');
    refusalReasons.push(
      `Calibrated EV (${(calibratedEv * 100).toFixed(1)}%) does not clear push-adjusted break-even (${
        breakEven != null ? `${(breakEven * 100).toFixed(1)}%` : 'n/a'
      }) after temperature calibration + log-odds market pooling.`
    );
  }

  if (calibratedEdge != null && calibratedEdge < edgeThreshold) {
    refusalGates.push('BELOW_EDGE_THRESHOLD');
    refusalReasons.push(
      `Calibrated edge (${calibratedEdge >= 0 ? '+' : ''}${(calibratedEdge * 100).toFixed(1)} pp) is below the ${(
        edgeThreshold * 100
      ).toFixed(1)} pp single-book de-vig threshold (${providerLabel}).`
    );
  }

  if (
    marketSource !== null &&
    ((calibratedEdge != null && calibratedEdge > SPEC_CONSTANTS.MAX_PLAUSIBLE_EDGE) ||
      (calibratedEv != null && calibratedEv > SPEC_CONSTANTS.MAX_PLAUSIBLE_EV))
  ) {
    refusalGates.push('PALP_OR_MODEL_OUTLIER');
    refusalReasons.push(
      `Calibrated edge (${calibratedEdge != null ? `+${(calibratedEdge * 100).toFixed(1)} pp` : 'n/a'}) or EV (${
        calibratedEv != null ? `+${(calibratedEv * 100).toFixed(1)}%` : 'n/a'
      }) exceeds main-line ceiling (>8.5 pp edge or >12% EV) — refused as palp or model outlier.`
    );
  }

  // §6.2 Push-aware Quarter-Kelly (0.25x) sizing with hard caps (halted on live/final state or any refusal gate)
  let calibratedStakeUnits = 0;
  let calibratedStakeDollars: number | null = null;
  const isPregame = !isExpiredOrLive && (!item.status?.state || item.status.state === 'pre');
  const hasHardBlocker = refusalGates.length > 0 || !isPregame;

  if (!hasHardBlocker && calibratedEv != null && calibratedEv > 0 && decimalOdds != null && decimalOdds > 1) {
    const fullKelly = specKellyFraction(calibratedProb, decimalOdds, pushProb);
    const quarterKellyFraction = Math.max(0, SPEC_CONSTANTS.SINGLE_KELLY_FRACTION * fullKelly);
    // Convert bankroll fraction to units (1 unit = 1% bankroll baseline, scaled by confidence/60 like worker)
    const confidenceMod = Math.min(1.25, Math.max(0.4, (p.confidence || 45) / 60));
    const kellyUnits = quarterKellyFraction * 100 * confidenceMod;
    const workerStake = p.stakeUnits ?? 0;
    const workerCeiling = workerStake > 0 ? workerStake : SPEC_CONSTANTS.MAX_SINGLE_UNITS;
    // §6.2: min(worker_stakeUnits, agent_kelly_stake, 3)
    let rawUnits = Math.min(workerCeiling, kellyUnits, SPEC_CONSTANTS.MAX_SINGLE_UNITS);
    if (agreement.demotedToLean) {
      rawUnits = Math.min(rawUnits, 0.5);
    }
    calibratedStakeUnits = Number(Math.max(0, rawUnits).toFixed(2));

    if (options.bankroll && options.bankroll > 0) {
      const uncappedDollars = options.bankroll * quarterKellyFraction;
      const cap2Pct = options.bankroll * SPEC_CONSTANTS.MAX_BANKROLL_PCT_SINGLE;
      calibratedStakeDollars = Number(Math.min(uncappedDollars, cap2Pct).toFixed(2));
    }
  }

  // Final status classification
  let auditedStatus: CalibratedAudit['auditedStatus'] = 'pass';
  if (
    refusalGates.includes('SIGN_MISMATCH') ||
    agreement.suppressed ||
    refusalGates.includes('DEVIG_INVARIANT_VIOLATION') ||
    refusalGates.includes('MODEL_SPACE_MISMATCH')
  ) {
    auditedStatus = 'suppressed';
  } else if (refusalGates.includes('LIVE_OR_EXPIRED')) {
    auditedStatus = 'pass';
  } else if (marketSource === null) {
    auditedStatus = 'model_only';
  } else if (!hasHardBlocker && !agreement.demotedToLean && p.confidence >= 45) {
    auditedStatus = 'qualifies';
  } else if (
    !refusalGates.includes('NEGATIVE_CALIBRATED_EV') &&
    !refusalGates.includes('LOW_DATA_QUALITY') &&
    !refusalGates.includes('CIRCUIT_OPEN') &&
    !refusalGates.includes('CONTEXT_FEED_DEGRADED') &&
    !refusalGates.includes('NO_TOTAL_SIGNALS') &&
    !refusalGates.includes('PALP_OR_MODEL_OUTLIER') &&
    calibratedEv != null &&
    calibratedEv > 0
  ) {
    auditedStatus = 'lean';
  } else {
    auditedStatus = 'pass';
  }

  // Collect top contextual risks (§9.1 step 7)
  const topRisks: string[] = [];
  const priorBook = item.odds?.prior;
  if (marketSource === 'espn') {
    topRisks.push(
      priorBook
        ? `ESPN primary odds anchored against ${priorBook.provider || 'second book'}${
            p.divergencePts != null ? ` (${p.divergencePts.toFixed(1)} pt book divergence)` : ''
          }.`
        : 'Single-book ESPN odds only (wider de-vig uncertainty than FanDuel/sharp consensus).'
    );
  } else if (marketSource === 'fanduel') {
    topRisks.push(
      priorBook
        ? `FanDuel primary de-vig cross-checked against ${priorBook.provider || 'second book'}${
            p.divergencePts != null ? ` (${p.divergencePts.toFixed(1)} pt cross-book divergence)` : ''
          }.`
        : 'Single-book FanDuel de-vig (no second independent book quote in worker).'
    );
  } else if (marketSource === null) {
    topRisks.push('No live sportsbook market available (model-only projection).');
  }

  if (item.context?.venue && p.crossVenuePts != null && p.crossVenuePts >= 8) {
    const v = item.context.venue;
    topRisks.push(
      `Cross-venue divergence: ${v.venue} (${v.ticker}) differs by ${p.crossVenuePts.toFixed(1)} pts (spread ${(v.spread * 100).toFixed(1)}%).`
    );
  }

  const unresolvedDisputes = (item.context?.disputes || []).filter((d) => !d.resolved);
  if (unresolvedDisputes.length > 0) {
    const topD = unresolvedDisputes[0];
    topRisks.push(
      `Unresolved data dispute (${topD.source_a} vs ${topD.source_b}, ${topD.rule_applied}): ${topD.detail || topD.player || 'verify live feed'}.`
    );
  }

  if (item.context?.injuries && item.context.injuries.length > 0) {
    const injList = item.context.injuries
      .slice(0, 2)
      .map((inj) => `${inj.player || 'Player'} (${inj.status || 'Listed'})`)
      .join(', ');
    topRisks.push(`Injury report: ${injList}.`);
  }

  if (item.context?.weather) {
    const w = item.context.weather;
    if ((w.windKph != null && w.windKph >= 20) || (w.precipMm != null && w.precipMm > 0)) {
      topRisks.push(
        `Weather factor: ${w.tempC ?? '?'}°C, wind ${w.windKph ?? 0} kph, precip ${w.precipMm ?? 0} mm.`
      );
    }
  }

  if (dataQuality < 0.7) {
    topRisks.push(`Moderate/thin signal coverage (data quality ${(dataQuality * 100).toFixed(0)}%).`);
  }

  if (agreement.conflicts > 0) {
    topRisks.push(
      `${agreement.conflicts} non-market signal${agreement.conflicts > 1 ? 's' : ''} disagree with the pick.`
    );
  }

  if (topRisks.length < 3) {
    topRisks.push('Lines move quickly; worker market cache TTL is 600s—verify live price before staking.');
  }

  // Collect strictly market-scoped evidence drivers supporting the forecast (zero cross-market bleed)
  const isTotalMarket = normalizedMarket === 'total' || normalizedMarket === 'team_total';
  const alignedSignals = (p.signals || []).filter((s) => {
    if (s.key === 'market' || s.prob == null) return false;
    const scopeMatches = isTotalMarket
      ? s.scope === 'total' || s.scope === 'team_total'
      : s.scope !== 'total' && s.scope !== 'team_total';
    if (!scopeMatches) return false;
    if (s.agree) return s.agree === p.pick;
    if (p.pick === 'home') return s.prob >= 0.5;
    if (p.pick === 'away') return s.prob < 0.5;
    return true;
  });

  const evidenceDrivers: string[] = [];
  if (breakEven != null && calibratedProb > breakEven) {
    const beGapPp = (calibratedProb - breakEven) * 100;
    evidenceDrivers.push(
      `Clears break-even by +${beGapPp.toFixed(1)} pp (${(calibratedProb * 100).toFixed(1)}% calibrated vs ${(breakEven * 100).toFixed(1)}% required${
        pushProb > 0.001 ? `, ${(pushProb * 100).toFixed(1)}% push` : ''
      })`
    );
  }
  for (const sig of alignedSignals.slice(0, 3)) {
    const label = sig.label || sig.key;
    const detail = sig.detail ? `: ${sig.detail}` : ` (${(sig.prob! * 100).toFixed(0)}%)`;
    evidenceDrivers.push(`${label}${detail}`);
  }
  if (evidenceDrivers.length < 3 && agreement.totalNonMarket > 0) {
    evidenceDrivers.push(
      `Non-market consensus: ${agreement.aligned}/${agreement.totalNonMarket} aligned (${Math.round(
        agreement.netAgreementRatio * 100
      )}% net)`
    );
  }

  if (options.health?.contextCircuitOpen) {
    topRisks.unshift(
      options.health.contextCircuitWarning ||
        `Context feed circuit open (${(options.health.degradedContextFeeds || []).join(', ')}) — late injury/roster news may be missing.`
    );
  }

  return {
    eventId: item.id,
    eventName: item.name,
    domain: item.domain,
    leagueName: item.leagueName || item.domainLabel,
    start: item.start,
    startTs: item.startTs ?? (Date.parse(item.start) || null),
    pickLabel: formatPickDisplay(item),
    market: normalizedMarket === 'total' ? 'total' : effectiveMarketKey,
    americanOdds,
    decimalOdds: decimalOdds != null ? Number(decimalOdds.toFixed(3)) : null,
    marketSource,
    marketProviderLabel: providerLabel,
    rawProb: Number(rawProb.toFixed(4)),
    temperatureCalibratedProb: Number(temperatureCalibratedProb.toFixed(4)),
    deviggedImpliedProb: impliedProb != null ? Number(impliedProb.toFixed(4)) : null,
    devigMethod,
    modelOutputSpace,
    threeWayProbs: calibratedThreeWay ?? rawThreeWay,
    marketVig: vig != null ? Number(vig.toFixed(4)) : null,
    shrinkageLambda,
    calibratedProb,
    rawEdge,
    calibratedEdge,
    edgeThreshold,
    rawEv: rawEv != null ? Number(rawEv.toFixed(4)) : null,
    calibratedEv,
    riskAdjustedEv,
    confidence: p.confidence,
    band: p.band,
    dataQuality,
    dataQualityDiagnostics,
    workerVerdict: p.verdict,
    workerStakeUnits: p.stakeUnits ?? 0,
    calibratedStakeUnits,
    calibratedStakeDollars,
    agreement,
    auditedStatus,
    refusalGates,
    refusalReasons,
    canPush,
    pushProb: Number(pushProb.toFixed(4)),
    breakEvenProb: breakEven,
    evidenceDrivers: evidenceDrivers.slice(0, 3),
    isExpiredOrLive,
    signMismatchDetail,
    topRisks: topRisks.slice(0, 3),
    quoteTimestamp: options.quoteTimestamp || new Date().toISOString(),
  };
}

/**
 * Projects a CalibratedAudit back onto a PredictionItem so the Live Signal Feed,
 * /api/predictions, /api/event/:id, and SSE Live Movers stream emit the EXACT same
 * post-calibration probabilities, EV, stake sizing, and refusal-gated verdicts as
 * the audited quant table. Never emits a `bet` verdict when any refusal gate fires.
 */
function syncRationaleString(rationale: string[] | undefined, prob: number, edge: number | null, ev: number | null): string[] {
  if (!rationale) return [];
  return rationale.map((str) => {
    let res = str;
    res = res.replace(/vs model \d+(?:\.\d+)?%/, `vs model ${(prob * 100).toFixed(1)}%`);
    if (edge != null) {
      res = res.replace(/— edge [+-]?\d+(?:\.\d+)?%/, `— edge ${edge >= 0 ? '+' : ''}${(edge * 100).toFixed(1)}%`);
    }
    if (ev != null) {
      res = res.replace(/\(EV [+-]?\d+(?:\.\d+)?%\)/, `(EV ${ev >= 0 ? '+' : ''}${(ev * 100).toFixed(1)}%)`);
    }
    return res;
  });
}

export function applyPostGateAuditToItem(
  item: PredictionItem,
  audit: CalibratedAudit
): PredictionItem {
  const gatedVerdict: 'bet' | 'lean' | 'pass' =
    audit.auditedStatus === 'qualifies' && audit.refusalGates.length === 0
      ? 'bet'
      : audit.auditedStatus === 'lean'
        ? 'lean'
        : 'pass';

  const nextStatus =
    audit.isExpiredOrLive && (!item.status?.state || item.status.state === 'pre')
      ? {
          ...item.status,
          state: 'in',
          detail: 'LIVE / EXPIRED (cutoff reached)',
        }
      : item.status;

  const nextBand =
    gatedVerdict === 'pass' && (item.prediction.band === 'high' || item.prediction.band === 'strong')
      ? 'review'
      : item.prediction.band;

  const activeMarketKey = (item.selected_pick?.market_type || audit.market || item.prediction.market) as keyof NonNullable<
    PredictionItem['markets']
  >;
  const gameWideBlock =
    audit.isExpiredOrLive ||
    audit.refusalGates.includes('SIGN_MISMATCH') ||
    audit.refusalGates.includes('LOW_DATA_QUALITY') ||
    audit.refusalGates.includes('LIVE_OR_EXPIRED');
  
  const nextMarkets = item.markets ? { ...item.markets } : undefined;
  if (nextMarkets) {
    if (gameWideBlock) {
      for (const k of Object.keys(nextMarkets) as Array<keyof typeof nextMarkets>) {
        const entry = nextMarkets[k];
        if (entry && entry.verdict === 'bet') {
          nextMarkets[k] = { ...entry, verdict: 'pass', stake_units: 0, band: nextBand };
        }
      }
    }
    
    // Sync numerical fields and rationale text for ALL markets for consistency
    for (const k of Object.keys(nextMarkets) as Array<keyof typeof nextMarkets>) {
      const entry = nextMarkets[k];
      if (!entry) continue;

      let mAudit = audit;
      if (k !== activeMarketKey) {
        // Run audit on alternative market strictly to retrieve calibrated edge/ev/prob
        const mockItem = { 
          ...item, 
          selected_pick: { 
            market_type: k, 
            selection_side: entry.selection_side || item.prediction.pick,
            selection: entry.selection || item.prediction.pickName,
            line_value: entry.posted_line ?? item.prediction.line 
          },
          prediction: {
            ...item.prediction,
            market: k,
            pick: entry.selection_side || item.prediction.pick,
            pickName: entry.selection || item.prediction.pickName,
            line: entry.posted_line ?? item.prediction.line
          }
        };
        mAudit = auditPredictionItem(mockItem as PredictionItem, { 
          // Re-use same options if available on audit, though it's primarily health/timestamp
        }); 
      }
      
      const mGatedVerdict = mAudit.auditedStatus === 'qualifies' && mAudit.refusalGates.length === 0
        ? 'bet' : mAudit.auditedStatus === 'lean' ? 'lean' : 'pass';
      
      const mBand = mGatedVerdict === 'pass' && (entry.band === 'high' || entry.band === 'strong') 
        ? 'review' : entry.band;

      nextMarkets[k] = {
        ...entry,
        model_prob: mAudit.calibratedProb,
        market_devigged_prob: mAudit.deviggedImpliedProb,
        edge_pct: mAudit.calibratedEdge != null ? Number((mAudit.calibratedEdge * 100).toFixed(1)) : null,
        ev_pct: mAudit.calibratedEv != null ? Number((mAudit.calibratedEv * 100).toFixed(1)) : null,
        stake_units: mAudit.calibratedStakeUnits,
        verdict: gameWideBlock && entry.verdict === 'bet' ? 'pass' : mGatedVerdict,
        band: gameWideBlock && entry.verdict === 'bet' ? nextBand : mBand,
        data_quality: mAudit.dataQuality,
        rationale: syncRationaleString(entry.rationale, mAudit.calibratedProb, mAudit.calibratedEdge, mAudit.calibratedEv)
      };
    }
  }

  return {
    ...item,
    status: nextStatus,
    markets: nextMarkets,
    prediction: {
      ...item.prediction,
      market: audit.market,
      reasoning: syncRationaleString(item.prediction.reasoning, audit.calibratedProb, audit.calibratedEdge, audit.calibratedEv),
      prob: audit.calibratedProb,
      impliedProb: audit.deviggedImpliedProb,
      edge: audit.calibratedEdge,
      ev: audit.calibratedEv,
      stakeUnits: audit.calibratedStakeUnits,
      verdict: gatedVerdict,
      band: nextBand,
      dataQuality: audit.dataQuality,
    },
    audit: {
      auditedStatus: audit.auditedStatus,
      calibratedProb: audit.calibratedProb,
      rawProb: audit.rawProb,
      calibratedEdge: audit.calibratedEdge,
      calibratedEv: audit.calibratedEv,
      calibratedStakeUnits: audit.calibratedStakeUnits,
      refusalGates: audit.refusalGates,
      refusalReasons: audit.refusalReasons,
      isExpiredOrLive: audit.isExpiredOrLive,
      signMismatchDetail: audit.signMismatchDetail,
      dataQuality: audit.dataQuality,
      quoteTimestamp: audit.quoteTimestamp,
    },
  };
}

/**
 * Single source of truth for projecting a post-calibration, post-refusal-gate audit row
 * onto the SSE Live Movers wire format. Never emits `verdict: 'bet'` when any refusal
 * gate (`PALP_OR_MODEL_OUTLIER`, `SIGNAL_CONFLICT`, `LOW_DATA_QUALITY`, `SIGN_MISMATCH`,
 * `LIVE_OR_EXPIRED`, etc.) fires.
 */
export function projectStreamMoverFromAudit(
  item: PredictionItem,
  audit: CalibratedAudit
): {
  id: string;
  name: string;
  league: string;
  confidence: number;
  pick: string;
  prob: number;
  ev: number | null;
  edge: number | null;
  market: string;
  american: string | null;
  startTs: number | null;
  verdict: 'bet' | 'lean' | 'pass';
  auditedStatus: CalibratedAudit['auditedStatus'];
  refusalGates: CalibratedAudit['refusalGates'];
  isExpiredOrLive: boolean;
  reasoning?: string[];
} {
  const blocked = audit.refusalGates.length > 0 || Boolean(audit.isExpiredOrLive);
  const verdict: 'bet' | 'lean' | 'pass' =
    !blocked && audit.auditedStatus === 'qualifies'
      ? 'bet'
      : !audit.isExpiredOrLive && audit.auditedStatus === 'lean'
        ? 'lean'
        : 'pass';

  return {
    id: item.id,
    name: item.name,
    league: item.leagueName || item.league,
    confidence: item.prediction.confidence,
    pick: audit.pickLabel || item.prediction.pickName,
    prob: Number(audit.calibratedProb.toFixed(3)),
    ev: audit.calibratedEv,
    edge: audit.calibratedEdge,
    market: audit.market,
    american: audit.americanOdds,
    startTs: audit.startTs ?? item.startTs ?? null,
    verdict,
    auditedStatus: audit.auditedStatus,
    refusalGates: audit.refusalGates,
    isExpiredOrLive: Boolean(audit.isExpiredOrLive),
    reasoning: Array.isArray(item.prediction?.reasoning)
      ? syncRationaleString(item.prediction.reasoning, audit.calibratedProb, audit.calibratedEdge, audit.calibratedEv)
      : undefined,
  };
}

export interface ParlayMathInputLeg {
  eventId: string;
  eventName: string;
  calibratedProb: number;
  decimalOdds: number;
}

export interface ParlayMathResult {
  isSameGame: boolean;
  independentJointProb: number;
  adjustedJointProb: number;
  haircutApplied: number;
  productDecimalOdds: number;
  /** Conservative offered parlay decimal assuming ~3% book parlay margin unless caller supplies offered odds */
  estimatedOfferedDecimal: number;
  parlayAmericanOdds: string;
  parlayEv: number;
  qualified: boolean;
  recommendedUnits: number;
  recommendedDollars: number | null;
}

/**
 * §8 Parlay Math: applies 3.5% cross-game correlation haircut (never naive same-game multiplication),
 * computes EV against conservative offered parlay price, and sizes at 0.15x Kelly capped at 1-2u.
 */
export function evaluateCrossGameParlay(
  legs: ParlayMathInputLeg[],
  options?: { offeredDecimalOdds?: number | null; bankroll?: number | null }
): ParlayMathResult {
  const uniqueEvents = new Set(legs.map((l) => l.eventId));
  const isSameGame = uniqueEvents.size < legs.length;

  const independentJointProb = legs.reduce((acc, leg) => acc * leg.calibratedProb, 1);
  const haircutApplied = isSameGame ? 0 : SPEC_CONSTANTS.CROSS_GAME_CORRELATION_HAIRCUT;
  const adjustedJointProb = Number(
    Math.max(0.001, Math.min(0.99, independentJointProb * (1 - haircutApplied))).toFixed(4)
  );

  const productDecimalOdds = legs.reduce((acc, leg) => acc * leg.decimalOdds, 1);
  const estimatedOfferedDecimal = Number(
    (options?.offeredDecimalOdds && options.offeredDecimalOdds > 1
      ? options.offeredDecimalOdds
      : Math.max(1.05, productDecimalOdds * 0.97)
    ).toFixed(3)
  );

  const parlayEv = Number(
    (adjustedJointProb * (estimatedOfferedDecimal - 1) - (1 - adjustedJointProb)).toFixed(4)
  );

  let recommendedUnits = 0;
  let recommendedDollars: number | null = null;
  const qualified = !isSameGame && parlayEv > 0 && legs.length >= 2;

  if (qualified) {
    const b = estimatedOfferedDecimal - 1;
    const fullKelly = (adjustedJointProb * b - (1 - adjustedJointProb)) / b;
    const fracKelly = Math.max(0, SPEC_CONSTANTS.PARLAY_KELLY_FRACTION * fullKelly);
    recommendedUnits = Number(
      Math.min(SPEC_CONSTANTS.MAX_PARLAY_UNITS, Math.max(0.1, fracKelly * 100)).toFixed(2)
    );
    if (options?.bankroll && options.bankroll > 0) {
      recommendedDollars = Number(
        Math.min(
          options.bankroll * fracKelly,
          options.bankroll * SPEC_CONSTANTS.MAX_BANKROLL_PCT_PARLAY
        ).toFixed(2)
      );
    }
  }

  return {
    isSameGame,
    independentJointProb: Number(independentJointProb.toFixed(4)),
    adjustedJointProb,
    haircutApplied,
    productDecimalOdds: Number(productDecimalOdds.toFixed(3)),
    estimatedOfferedDecimal,
    parlayAmericanOdds: decimalToAmerican(estimatedOfferedDecimal) || '+100',
    parlayEv,
    qualified,
    recommendedUnits,
    recommendedDollars,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Hook, Push-Adjusted Break-Even & Sign-Inversion Validator
// Mirrors BetsWorker™ evaluateSpreadHookAndPushWorker so DeepSeek NEVER
// hallucinates push mechanics on .5 lines or misses favorite/underdog flips.
// ---------------------------------------------------------------------------

export function isHalfPointLine(line: number | null | undefined): boolean {
  if (line == null || !Number.isFinite(line)) return false;
  const frac = Math.abs(Math.abs(line) % 1);
  return Math.abs(frac - 0.5) < 1e-6;
}

export interface HookPushValidation {
  teamName: string | null;
  line: number;
  americanOdds: number;
  decimalOdds: number | null;
  isHalfPoint: boolean;
  canPush: boolean;
  pushProb: number;
  pushProbability: number;
  breakEvenProb: number | null;
  breakEvenPct: number | null;
  invertedSign: boolean;
  signMismatch: boolean;
  signMismatchCode: 'SIGN_MISMATCH' | null;
  signMismatchReason: string | null;
  consensusTeamSpread: number | null;
  consensusFavorite: string | null;
  hookNote: string;
}

export function evaluateHookAndPushMath(input: {
  line: number;
  americanOdds?: number | null;
  teamName?: string | null;
  consensusHomeTeam?: string | null;
  consensusAwayTeam?: string | null;
  consensusHomeSpread?: number | null;
  consensusHomeMl?: number | null;
  consensusAwayMl?: number | null;
  integerPushProb?: number | null;
}): HookPushValidation {
  const line = Number(input.line);
  const americanOdds =
    input.americanOdds != null && Number.isFinite(input.americanOdds) && input.americanOdds !== 0
      ? Number(input.americanOdds)
      : -110;
  const decimalOdds = americanToDecimal(americanOdds);
  const isHalfPoint = isHalfPointLine(line);
  const isInteger = Number.isFinite(line) && Math.abs(line - Math.round(line)) < 1e-6;

  // Hardcoded deterministic rule: .5 spreads/totals NEVER push -> canPush=false, pushProb=0, breakEven = 1 / dec
  const canPush = isHalfPoint ? false : isInteger;
  const pushProb = isHalfPoint
    ? 0
    : canPush && input.integerPushProb != null && Number.isFinite(input.integerPushProb)
      ? Math.max(0, Math.min(0.45, Number(input.integerPushProb)))
      : 0;
  const breakEvenProb =
    decimalOdds != null && decimalOdds > 1
      ? Number((isHalfPoint ? 1 / decimalOdds : (1 - pushProb) / decimalOdds).toFixed(6))
      : null;

  let invertedSign = false;
  let signMismatchCode: 'SIGN_MISMATCH' | null = null;
  let signMismatchReason: string | null = null;
  let consensusTeamSpread: number | null = null;
  let consensusFavorite: string | null = null;

  const homeTeam = input.consensusHomeTeam || null;
  const awayTeam = input.consensusAwayTeam || null;
  const homeSpread =
    input.consensusHomeSpread != null && Number.isFinite(input.consensusHomeSpread)
      ? Number(input.consensusHomeSpread)
      : null;
  const homeMl =
    input.consensusHomeMl != null && Number.isFinite(input.consensusHomeMl)
      ? Number(input.consensusHomeMl)
      : null;
  const awayMl =
    input.consensusAwayMl != null && Number.isFinite(input.consensusAwayMl)
      ? Number(input.consensusAwayMl)
      : null;

  if (homeSpread != null && homeSpread !== 0) {
    consensusFavorite = homeSpread < 0 ? homeTeam : awayTeam;
  } else if (homeMl != null && awayMl != null && homeMl !== awayMl) {
    consensusFavorite = homeMl < awayMl ? homeTeam : awayTeam;
  }

  const targetTeam = input.teamName || null;
  if (targetTeam && Number.isFinite(line) && line !== 0) {
    const isHome = Boolean(homeTeam && teamsMatchStrict(targetTeam, homeTeam));
    const isAway = Boolean(awayTeam && teamsMatchStrict(targetTeam, awayTeam));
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

      const fmtMl = (v: number) => (v > 0 ? `+${v}` : `${v}`);
      if (teamIsConsensusFav && line > 0) {
        invertedSign = true;
        signMismatchCode = 'SIGN_MISMATCH';
        signMismatchReason = `Inverted spread sign: ${targetTeam} is quoted as +${line} (underdog), but consensus prices ${targetTeam} as favorite${
          consensusTeamSpread != null ? ` (${consensusTeamSpread})` : ''
        }${teamMl != null ? ` (ML ${fmtMl(teamMl)})` : ''}. Verify ticket/sign before betting.`;
      } else if (teamIsConsensusDog && line < 0) {
        invertedSign = true;
        signMismatchCode = 'SIGN_MISMATCH';
        signMismatchReason = `Inverted spread sign: ${targetTeam} is quoted as ${line} (favorite), but consensus prices ${targetTeam} as underdog${
          consensusTeamSpread != null ? ` (+${consensusTeamSpread})` : ''
        }${teamMl != null ? ` (ML ${fmtMl(teamMl)})` : ''}. Verify ticket/sign before betting.`;
      }
    }
  }

  const signedLine = line > 0 ? `+${line}` : `${line}`;
  const oddsStr = americanOdds > 0 ? `+${americanOdds}` : `${americanOdds}`;
  return {
    teamName: targetTeam,
    line,
    americanOdds,
    decimalOdds: decimalOdds != null ? Number(decimalOdds.toFixed(6)) : null,
    isHalfPoint,
    canPush,
    pushProb,
    pushProbability: pushProb,
    breakEvenProb,
    breakEvenPct: breakEvenProb != null ? Number((breakEvenProb * 100).toFixed(2)) : null,
    invertedSign,
    signMismatch: invertedSign,
    signMismatchCode,
    signMismatchReason,
    consensusTeamSpread,
    consensusFavorite,
    hookNote: isHalfPoint
      ? `Half-point (${signedLine}) hook: canPush=false, pushProbability=0 (push is impossible on any .5 line); exact break-even=${
          breakEvenProb != null ? `${(breakEvenProb * 100).toFixed(2)}%` : 'n/a'
        } directly from ${oddsStr} without a margin distribution.`
      : canPush
        ? `Integer line (${signedLine}): canPush=true on exact ${Math.abs(line)}-point margin.`
        : `Line ${signedLine} evaluated at ${oddsStr}.`,
  };
}

export interface ParsedQuotedBet {
  teamQuery: string;
  line: number;
  americanOdds: number | null;
}

/**
 * Extracts a user-quoted spread bet from natural prompts such as:
 * "Should I bet Texas Tech +2.5 (-110) or pass?" or "Audit Chiefs -3.5 at -108".
 */
export function parseUserQuotedSpreadFromPrompt(message: string): ParsedQuotedBet | null {
  if (!message) return null;
  const rx =
    /\b(?:bet|take|back|play|fade|audit|on|grade)?\s*([A-Z][A-Za-z0-9.&'\-]*(?:\s+[A-Z][A-Za-z0-9.&'\-]*){0,3})\s+([+-]\d+(?:\.5|\.0)?)\s*(?:\(\s*([+-]\d{3,4})\s*\)|(?:at|@)\s*([+-]\d{3,4}))?/g;
  let best: ParsedQuotedBet | null = null;
  let match: RegExpExecArray | null;
  while ((match = rx.exec(message)) !== null) {
    const rawTeam = match[1].trim().replace(/^(?:Should\s+I\s+bet|Bet|Take|Play|Back|Audit|On)\s+/i, '').trim();
    const line = Number(match[2]);
    if (!rawTeam || rawTeam.length < 2 || !Number.isFinite(line) || Math.abs(line) > 75) continue;
    if (/^(over|under|total|pass|or|and|the|if)$/i.test(rawTeam)) continue;
    const rawOdds = match[3] || match[4];
    const parsedOdds = rawOdds ? Number(rawOdds) : null;
    best = {
      teamQuery: rawTeam,
      line,
      americanOdds: parsedOdds != null && Number.isFinite(parsedOdds) ? parsedOdds : null,
    };
  }
  return best;
}

// ---------------------------------------------------------------------------
// Spec kernel mirrors. `src/lib/spec` is the single implementation; these names
// keep the existing desk imports working while the kernel's conformance run
// (`/api/dvk/spec/conformance`) proves the two agree.
// ---------------------------------------------------------------------------
export {
  KELLY_HOUSE_MULTIPLIER,
  breakEvenProb,
  evPerUnit,
  implied,
  kellyFraction,
  kellyStake,
  parlayDecimal,
  parlayImplied,
} from '../src/lib/spec/oddsMath.ts';
export { devigByMethod, judgeEdge, shrinkToMarket } from '../src/lib/spec/devig.ts';
export { closingVerdict, lostTruePrice, summariseClv } from '../src/lib/spec/clv.ts';
export { arbPercentage, arbStakes, isArb } from '../src/lib/spec/arb.ts';
