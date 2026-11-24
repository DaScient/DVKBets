import type {
  CalibratedAudit,
  MarketSourceType,
  RefusalGateCode,
  SignalAgreementAudit,
  WorkerHealthSummary,
} from '../src/types/dvk.ts';
import type { PredictionItem } from '../src/types/prediction.ts';
import { devigAuto, shinDevig } from '../src/lib/spec/devig.ts';
import {
  breakEvenProb as specBreakEvenProb,
  evPerUnit as specEvPerUnit,
  kellyFraction as specKellyFraction,
  probToAmericanOdds,
} from '../src/lib/spec/oddsMath.ts';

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
  MIN_DATA_QUALITY_ACTIONABLE: 0.35,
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
 * Computes exact n-way (Shin for 3-way / high-vig / skewed markets, multiplicative for balanced 2-way)
 * de-vigged implied probability for the selected market.
 */
export function resolveSelectedMarketDevig(item: PredictionItem): {
  impliedProb: number | null;
  vig: number | null;
  decimalOdds: number | null;
  americanOdds: string | null;
} {
  const p = item.prediction;
  const odds = item.odds;

  // Prediction markets (Polymarket): impliedProb is direct market price, decimal = 1 / impliedProb
  if (p.market === 'market' || item.domain === 'markets') {
    const implied = p.impliedProb != null && p.impliedProb > 0 && p.impliedProb < 1 ? p.impliedProb : null;
    const decFromPrice = americanToDecimal(p.price);
    const dec = decFromPrice ?? (implied ? 1 / implied : null);
    return {
      impliedProb: implied,
      vig: 0.02, // Polymarket typical spread/fee proxy
      decimalOdds: dec,
      americanOdds: p.american ?? decimalToAmerican(dec),
    };
  }

  // Total / Team total market (Over / Under)
  if ((p.market === 'total' || p.market === 'team_total') && odds && odds.overPrice != null && odds.underPrice != null) {
    const devig = multiplicativeDevigTwoWay(odds.overPrice, odds.underPrice);
    const isOver = p.pick === 'over';
    const sidePrice = p.price ?? (isOver ? odds.overPrice : odds.underPrice);
    const dec = americanToDecimal(sidePrice);
    if (devig) {
      return {
        impliedProb: isOver ? devig.probA : devig.probB,
        vig: devig.vig,
        decimalOdds: dec,
        americanOdds: p.american ?? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`),
      };
    }
  }

  // Spread / Asian handicap / Puck line / Run line market (Home / Away)
  if (
    (p.market === 'spread' || p.market === 'asian_handicap' || p.market === 'puck_line' || p.market === 'run_line') &&
    odds &&
    odds.spreadHomePrice != null &&
    odds.spreadAwayPrice != null
  ) {
    const dHome = americanToDecimal(odds.spreadHomePrice);
    const dAway = americanToDecimal(odds.spreadAwayPrice);
    const devig = dHome && dAway ? devigAuto([dHome, dAway]) : null;
    const isHome = p.pick === 'home';
    const sidePrice = p.price ?? (isHome ? odds.spreadHomePrice : odds.spreadAwayPrice);
    const dec = americanToDecimal(sidePrice);
    if (devig) {
      return {
        impliedProb: isHome ? devig.probs[0] : devig.probs[1],
        vig: devig.overround,
        decimalOdds: dec,
        americanOdds: p.american ?? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`),
      };
    }
  }

  // 3-way 1x2 market (Shin de-vig prevents longshot draw/underdog distortion)
  if (p.market === '1x2' && odds && odds.homeMl != null && odds.drawMl != null && odds.awayMl != null) {
    const dHome = americanToDecimal(odds.homeMl);
    const dDraw = americanToDecimal(odds.drawMl);
    const dAway = americanToDecimal(odds.awayMl);
    const shin = dHome && dDraw && dAway ? shinDevig([dHome, dDraw, dAway]) : null;
    const sidePrice = p.price ?? (p.pick === 'home' ? odds.homeMl : p.pick === 'draw' ? odds.drawMl : odds.awayMl);
    const dec = americanToDecimal(sidePrice);
    if (shin) {
      return {
        impliedProb: p.pick === 'home' ? shin.probs[0] : p.pick === 'draw' ? shin.probs[1] : shin.probs[2],
        vig: shin.overround,
        decimalOdds: dec,
        americanOdds: p.american ?? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`),
      };
    }
  }

  // Moneyline / Draw No Bet market (auto-selects Shin on skewed/high-vig markets like MMA)
  if ((p.market === 'moneyline' || p.market === 'draw_no_bet') && odds && odds.homeMl != null && odds.awayMl != null) {
    const dHome = americanToDecimal(odds.homeMl);
    const dAway = americanToDecimal(odds.awayMl);
    const devig = dHome && dAway ? devigAuto([dHome, dAway]) : null;
    const isHome = p.pick === 'home';
    const sidePrice = p.price ?? (isHome ? odds.homeMl : odds.awayMl);
    const dec = americanToDecimal(sidePrice);
    if (devig) {
      return {
        impliedProb: isHome ? devig.probs[0] : devig.probs[1],
        vig: devig.overround,
        decimalOdds: dec,
        americanOdds: p.american ?? (sidePrice > 0 ? `+${sidePrice}` : `${sidePrice}`),
      };
    }
  }

  // Fallback to worker fields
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

  return {
    impliedProb: implied,
    vig: odds?.implied?.vig ?? null,
    decimalOdds: dec,
    americanOdds: p.american ?? (p.price != null ? (p.price > 0 ? `+${p.price}` : `${p.price}`) : null),
  };
}

export function formatPickDisplay(item: PredictionItem): string {
  const p = item.prediction;
  if (p.line == null) {
    if (p.market === '1x2' && p.pick === 'draw') return 'Draw (90m)';
    if (p.market === 'draw_no_bet') return `${p.pickName} (DNB)`;
    return `${p.pickName}${p.market === 'moneyline' ? ' ML' : ''}`;
  }
  if (p.market === 'total' || p.market === 'team_total') {
    const prefix = p.pick === 'over' ? 'Over' : p.pick === 'under' ? 'Under' : p.pickName;
    return `${prefix} ${p.line}`;
  }
  const signedLine = p.line > 0 ? `+${p.line}` : `${p.line}`;
  return `${p.pickName} ${signedLine}`;
}

export function auditSignalAgreement(item: PredictionItem): SignalAgreementAudit {
  const p = item.prediction;
  const isTotal = p.market === 'total' || p.market === 'team_total';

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
    quoteTimestamp: string;
    health?: WorkerHealthSummary | null;
    bankroll?: number | null;
  }
): CalibratedAudit {
  const p = item.prediction;
  const activeMarketEntry = item.markets?.[p.market as keyof typeof item.markets];
  const pushProb =
    activeMarketEntry?.push_prob != null && Number.isFinite(activeMarketEntry.push_prob) && activeMarketEntry.push_prob > 0
      ? Math.min(0.45, activeMarketEntry.push_prob)
      : 0;
  const provenanceTier = activeMarketEntry?.provenance_tier;

  const { source: marketSource, providerLabel } = detectMarketSource(item);
  const { impliedProb, vig, decimalOdds, americanOdds } = resolveSelectedMarketDevig(item);

  const rawProb = Math.min(0.99 - pushProb, Math.max(0.01, p.prob));

  // §5.1 Market-specific shrinkage factor λ (mirrors bets_worker.js CAL.LAMBDA_BY_MARKET)
  const shrinkageLambda = resolveShrinkageLambda(p.market, marketSource);

  // §5.1 prob_calibrated = impliedProb + λ * (prob - impliedProb)
  const anchor = impliedProb ?? 0.5;
  const calibratedProb = Number(
    Math.min(0.99 - pushProb, Math.max(0.01, anchor + shrinkageLambda * (rawProb - anchor))).toFixed(4)
  );

  // §4 Edge & threshold
  const rawEdge = impliedProb != null ? Number((rawProb - impliedProb).toFixed(4)) : null;
  const calibratedEdge = impliedProb != null ? Number((calibratedProb - impliedProb).toFixed(4)) : null;
  const edgeThreshold =
    marketSource === 'fanduel' || marketSource === 'polymarket'
      ? SPEC_CONSTANTS.EDGE_THRESHOLD_FANDUEL
      : SPEC_CONSTANTS.EDGE_THRESHOLD_ESPN;

  // §6.1 Push-aware break-even probability & calibrated EV = p_cal * (d - 1) - (1 - p_cal - p_push)
  const breakEven =
    decimalOdds != null && decimalOdds > 1
      ? Number(specBreakEvenProb(decimalOdds, pushProb).toFixed(4))
      : null;

  const rawEv =
    decimalOdds != null
      ? Number(specEvPerUnit(rawProb, decimalOdds, pushProb).toFixed(4))
      : p.ev;

  const calibratedEv =
    decimalOdds != null && marketSource !== null
      ? Number(specEvPerUnit(calibratedProb, decimalOdds, pushProb).toFixed(4))
      : null;

  const dataQuality = Number(Math.min(1, Math.max(0, p.dataQuality ?? 0)).toFixed(2));
  const riskAdjustedEv =
    calibratedEv != null ? Number((calibratedEv * dataQuality).toFixed(4)) : null;

  // §5.3 Signal agreement & conflicts
  const agreement = auditSignalAgreement(item);

  // §10 Hard Refusal Gates
  const refusalGates: RefusalGateCode[] = [];
  const refusalReasons: string[] = [];

  if (
    marketSource === null ||
    impliedProb == null ||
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

  if (dataQuality < SPEC_CONSTANTS.MIN_DATA_QUALITY_ACTIONABLE) {
    refusalGates.push('LOW_DATA_QUALITY');
    refusalReasons.push(
      `Data quality ${(dataQuality * 100).toFixed(0)}% is below the 35% actionable floor (largely a prior).`
    );
  }

  if ((p.market === 'total' || p.market === 'team_total') && agreement.totalNonMarket === 0) {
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
      }) after ${((1 - shrinkageLambda) * 100).toFixed(0)}% market shrinkage.`
    );
  }

  if (calibratedEdge != null && calibratedEdge < edgeThreshold) {
    refusalGates.push('BELOW_EDGE_THRESHOLD');
    refusalReasons.push(
      `Calibrated edge (+${(calibratedEdge * 100).toFixed(1)} pp) is below the ${(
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

  // §6.2 Push-aware Quarter-Kelly sizing with hard caps (halted on live/final state or hard blocker)
  let calibratedStakeUnits = 0;
  let calibratedStakeDollars: number | null = null;
  const isPregame = !item.status?.state || item.status.state === 'pre';
  const hasHardBlocker = refusalGates.length > 0 || !isPregame;

  if (!hasHardBlocker && calibratedEv != null && calibratedEv > 0 && decimalOdds != null && decimalOdds > 1) {
    const fullKelly = specKellyFraction(calibratedProb, decimalOdds, pushProb);
    const quarterKellyFraction = Math.max(0, SPEC_CONSTANTS.SINGLE_KELLY_FRACTION * fullKelly);
    // Convert bankroll fraction to units (1 unit = 1% bankroll baseline, scaled by confidence/60 like worker)
    const confidenceMod = Math.min(1.25, Math.max(0.4, (p.confidence || 45) / 60));
    const kellyUnits = quarterKellyFraction * 100 * confidenceMod;
    const workerCeiling = p.stakeUnits > 0 ? p.stakeUnits : SPEC_CONSTANTS.MAX_SINGLE_UNITS;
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
  if (marketSource === null) {
    auditedStatus = 'model_only';
  } else if (agreement.suppressed) {
    auditedStatus = 'suppressed';
  } else if (!hasHardBlocker && !agreement.demotedToLean && p.confidence >= 45) {
    auditedStatus = 'qualifies';
  } else if (
    !refusalGates.includes('NEGATIVE_CALIBRATED_EV') &&
    !refusalGates.includes('LOW_DATA_QUALITY') &&
    !refusalGates.includes('CIRCUIT_OPEN') &&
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
  const isTotalMarket = p.market === 'total' || p.market === 'team_total';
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

  return {
    eventId: item.id,
    eventName: item.name,
    domain: item.domain,
    leagueName: item.leagueName || item.domainLabel,
    start: item.start,
    startTs: item.startTs ?? (Date.parse(item.start) || null),
    pickLabel: formatPickDisplay(item),
    market: p.market,
    americanOdds,
    decimalOdds: decimalOdds != null ? Number(decimalOdds.toFixed(3)) : null,
    marketSource,
    marketProviderLabel: providerLabel,
    rawProb: Number(rawProb.toFixed(4)),
    deviggedImpliedProb: impliedProb != null ? Number(impliedProb.toFixed(4)) : null,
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
    workerVerdict: p.verdict,
    workerStakeUnits: p.stakeUnits,
    calibratedStakeUnits,
    calibratedStakeDollars,
    agreement,
    auditedStatus,
    refusalGates,
    refusalReasons,
    pushProb: Number(pushProb.toFixed(4)),
    breakEvenProb: breakEven,
    evidenceDrivers: evidenceDrivers.slice(0, 3),
    topRisks: topRisks.slice(0, 3),
    quoteTimestamp: options.quoteTimestamp,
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
