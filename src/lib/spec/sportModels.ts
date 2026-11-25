/**
 * Multi-sport quantitative & distributional probability engine.
 *
 * Enforces sport-specific scoring mechanics rather than sport-agnostic Gaussian curves:
 *  - NFL / NCAAF: discrete margin/total PMFs anchored to empirical key numbers
 *    (3, 7, 6, 10, 14 on spreads; 37, 41, 44, 47, 51 on totals) with explicit integer push mass.
 *  - Soccer: Dixon-Coles bivariate Poisson with low-score correlation adjustment tau(0-0,1-0,0-1,1-1),
 *    strict 3-way 1x2 vs Draw-No-Bet isolation, and exact Asian quarter-line (±0.25, ±0.75) split math.
 *  - NHL: Poisson/Skellam goal grid with goaltender GSAx / power-play adjustments, 3v3 OT/SO resolution
 *    for moneyline, and empty-net goal skew on ±1.5 puck_line markets.
 *  - MLB: Negative Binomial overdispersed run distribution with bottom-of-9th home-win truncation
 *    on ±1.5 run_line and strict F5 (First 5 Innings) isolation.
 *  - NBA / NCAAB / WNBA: pace-adjusted efficiency projections, dynamic variance scaling (blowout vs clutch/OT),
 *    and regulation-to-OT total uplift.
 *  - MMA / Boxing / Tennis: discrete round/set boundary distributions (3 vs 5 rounds; Bo3 vs Bo5 sets)
 *    with bimodal finish-vs-decision curves for combat totals.
 */

import type { MarketPeriod, MarketType } from '../../types/prediction.ts';

export type DistributionFamily =
  | 'nfl_key_number_discrete'
  | 'dixon_coles_bivariate_poisson'
  | 'nhl_poisson_skellam_empty_net'
  | 'mlb_negbin_b9_truncated'
  | 'basketball_pace_dynamic_ot'
  | 'combat_bimodal_discrete_rounds'
  | 'tennis_discrete_sets';

export interface SportOutcomeProbs {
  distributionModel: DistributionFamily;
  scoringUnit: 'pts' | 'goals' | 'runs' | 'games' | 'sets' | 'rounds';
  winProb: number;
  lossProb: number;
  pushProb: number;
  /** Non-zero only for Asian quarter-lines (±0.25, ±0.75). */
  halfWinProb: number;
  /** Non-zero only for Asian quarter-lines (±0.25, ±0.75). */
  halfLossProb: number;
  /** Populated for 3-way regulation markets (Soccer 1x2, NHL 60m, MLB F5 3-way). */
  threeWay?: { home: number; draw: number; away: number };
}

const SQRT_2 = Math.SQRT2;
const SQRT_2PI = Math.sqrt(2 * Math.PI);

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t) *
      Math.exp(-ax * ax);
  return sign * y;
}

export function normalCdf(x: number, mean = 0, sd = 1): number {
  if (sd <= 1e-9) return x >= mean ? 1 : 0;
  return 0.5 * (1 + erf((x - mean) / (sd * SQRT_2)));
}

function normalPdf(x: number, mean = 0, sd = 1): number {
  if (sd <= 1e-9) return 0;
  const z = (x - mean) / sd;
  return Math.exp(-0.5 * z * z) / (sd * SQRT_2PI);
}

function logGamma(z: number): number {
  const g = 7;
  const c = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zm = z - 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i += 1) x += c[i] / (zm + i);
  const t = zm + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zm + 0.5) * Math.log(t) - t + Math.log(x);
}

export function poissonPmf(k: number, lambda: number): number {
  if (k < 0 || !Number.isInteger(k)) return 0;
  const lam = Math.max(1e-6, lambda);
  return Math.exp(k * Math.log(lam) - lam - logGamma(k + 1));
}

/**
 * Negative Binomial PMF parameterized by mean `mu` and dispersion `r` (variance = mu + mu^2 / r).
 * Captures overdispersed run scoring in MLB (big innings, bullpen blowups).
 */
export function negBinPmf(k: number, mu: number, r: number): number {
  if (k < 0 || !Number.isInteger(k)) return 0;
  const mean = Math.max(1e-4, mu);
  const shape = Math.max(0.5, r);
  const p = shape / (shape + mean);
  const logProb =
    logGamma(k + shape) -
    logGamma(shape) -
    logGamma(k + 1) +
    shape * Math.log(p) +
    k * Math.log(1 - p);
  return Math.exp(logProb);
}

function round6(v: number): number {
  return Number(Math.max(0, Math.min(1, v)).toFixed(6));
}

function normalizeTriple(win: number, loss: number, push: number) {
  const w = Math.max(0, win);
  const l = Math.max(0, loss);
  const p = Math.max(0, push);
  const s = w + l + p;
  if (s <= 0) return { winProb: 0.5, lossProb: 0.5, pushProb: 0 };
  return {
    winProb: round6(w / s),
    lossProb: round6(l / s),
    pushProb: round6(p / s),
  };
}

/** Canonical scoring unit for any supported sport/domain key. */
export function scoringUnitForSport(
  sportKey: string | null | undefined,
  marketType?: MarketType | string
): 'pts' | 'goals' | 'runs' | 'games' | 'sets' | 'rounds' {
  const s = (sportKey ?? '').toLowerCase();
  const m = (marketType ?? '').toLowerCase();
  if (s === 'nhl' || s === 'hockey' || s === 'soccer' || s === 'epl' || s === 'mls' || s === 'ucl') {
    return 'goals';
  }
  if (s === 'mlb' || s === 'baseball' || s === 'cricket') return 'runs';
  if (s === 'tennis' || s === 'atp' || s === 'wta') {
    return m.includes('set') ? 'sets' : 'games';
  }
  if (s === 'mma' || s === 'ufc' || s === 'boxing') return 'rounds';
  return 'pts';
}

// ============================================================================
// 1. NFL / NCAAF — DISCRETE KEY-NUMBER MARGIN & TOTAL DISTRIBUTION
// ============================================================================

/**
 * Relative probability density multipliers on NFL/NCAAF football key scoring margins.
 * Empirical NFL margin frequencies peak sharply at ±3 (~15% combined), ±7 (~9%), ±6, ±10, ±14, ±4.
 */
const NFL_MARGIN_KEY_WEIGHTS: Record<number, number> = {
  0: 0.08, // rare ties in OT
  1: 0.92,
  2: 0.68,
  3: 3.35,
  4: 1.08,
  5: 0.65,
  6: 1.28,
  7: 2.15,
  8: 0.85,
  9: 0.65,
  10: 1.32,
  11: 0.72,
  12: 0.62,
  13: 0.88,
  14: 1.48,
  17: 1.25,
  21: 1.22,
};

const NCAAF_MARGIN_KEY_WEIGHTS: Record<number, number> = {
  0: 0.02, // college OT resolves ties
  1: 0.88,
  2: 0.72,
  3: 1.75,
  4: 1.05,
  6: 1.18,
  7: 1.52,
  10: 1.25,
  14: 1.35,
  17: 1.15,
  21: 1.15,
};

const FOOTBALL_TOTAL_KEY_WEIGHTS: Record<number, number> = {
  37: 1.32,
  40: 1.15,
  41: 1.38,
  43: 1.18,
  44: 1.35,
  45: 1.18,
  47: 1.34,
  48: 1.15,
  51: 1.28,
  54: 1.18,
  55: 1.16,
};

export function footballMarginPmf(
  projectedHomeMargin: number,
  options: { league?: 'nfl' | 'ncaaf'; sd?: number; period?: MarketPeriod } = {}
): Map<number, number> {
  const league = options.league ?? 'nfl';
  const periodScale =
    options.period === '1H' ? 0.68 : options.period === '1Q' ? 0.48 : 1.0;
  const mean =
    projectedHomeMargin *
    (options.period === '1H' ? 0.5 : options.period === '1Q' ? 0.25 : 1.0);
  const sd = (options.sd ?? (league === 'nfl' ? 13.4 : 16.5)) * periodScale;
  const keyWeights = league === 'nfl' ? NFL_MARGIN_KEY_WEIGHTS : NCAAF_MARGIN_KEY_WEIGHTS;

  const pmf = new Map<number, number>();
  let totalWeight = 0;
  for (let m = -60; m <= 60; m += 1) {
    const base = normalPdf(m, mean, sd);
    const mult = keyWeights[Math.abs(m)] ?? 1.0;
    const w = base * mult;
    pmf.set(m, w);
    totalWeight += w;
  }
  for (const [m, w] of pmf.entries()) {
    pmf.set(m, w / (totalWeight || 1));
  }
  return pmf;
}

export function nflSpreadOutcome(input: {
  projectedHomeMargin: number;
  /** Home spread line (e.g. -3.0 means home must win by > 3, push at 3). */
  homeSpreadLine: number;
  side: 'home' | 'away';
  league?: 'nfl' | 'ncaaf';
  sd?: number;
  period?: MarketPeriod;
}): SportOutcomeProbs {
  const pmf = footballMarginPmf(input.projectedHomeMargin, {
    league: input.league ?? 'nfl',
    sd: input.sd,
    period: input.period,
  });

  let win = 0;
  let loss = 0;
  let push = 0;

  for (const [margin, prob] of pmf.entries()) {
    const adjusted = margin + input.homeSpreadLine;
    if (Math.abs(adjusted) < 1e-9) {
      push += prob;
    } else if (adjusted > 0) {
      if (input.side === 'home') win += prob;
      else loss += prob;
    } else {
      if (input.side === 'home') loss += prob;
      else win += prob;
    }
  }

  const norm = normalizeTriple(win, loss, push);
  return {
    distributionModel: 'nfl_key_number_discrete',
    scoringUnit: 'pts',
    ...norm,
    halfWinProb: 0,
    halfLossProb: 0,
  };
}

export function nflTotalOutcome(input: {
  projectedTotal: number;
  postedLine: number;
  side: 'over' | 'under';
  league?: 'nfl' | 'ncaaf';
  sd?: number;
  period?: MarketPeriod;
}): SportOutcomeProbs {
  const league = input.league ?? 'nfl';
  const periodFactor =
    input.period === '1H' ? 0.5 : input.period === '1Q' ? 0.24 : 1.0;
  const mean = input.projectedTotal * periodFactor;
  const sd =
    (input.sd ?? (league === 'nfl' ? 13.8 : 16.8)) * Math.sqrt(periodFactor);

  let win = 0;
  let loss = 0;
  let push = 0;
  let sumW = 0;

  const weights: Array<[number, number]> = [];
  for (let t = 6; t <= 110; t += 1) {
    const mult = FOOTBALL_TOTAL_KEY_WEIGHTS[t] ?? 1.0;
    const w = normalPdf(t, mean, sd) * mult;
    weights.push([t, w]);
    sumW += w;
  }

  for (const [t, w] of weights) {
    const prob = w / (sumW || 1);
    if (Math.abs(t - input.postedLine) < 1e-9) {
      push += prob;
    } else if (t > input.postedLine) {
      if (input.side === 'over') win += prob;
      else loss += prob;
    } else {
      if (input.side === 'over') loss += prob;
      else win += prob;
    }
  }

  const norm = normalizeTriple(win, loss, push);
  return {
    distributionModel: 'nfl_key_number_discrete',
    scoringUnit: 'pts',
    ...norm,
    halfWinProb: 0,
    halfLossProb: 0,
  };
}

// ============================================================================
// 2. SOCCER — DIXON-COLES BIVARIATE POISSON (1x2, DNB, TOTAL, ASIAN QUARTER-LINES)
// ============================================================================

function dixonColesTau(x: number, y: number, lambda: number, mu: number, rho: number): number {
  if (x === 0 && y === 0) return Math.max(0.05, 1 - lambda * mu * rho);
  if (x === 0 && y === 1) return Math.max(0.05, 1 + lambda * rho);
  if (x === 1 && y === 0) return Math.max(0.05, 1 + mu * rho);
  if (x === 1 && y === 1) return Math.max(0.05, 1 - rho);
  return 1;
}

export function dixonColesScoreGrid(
  homeXg: number,
  awayXg: number,
  rho = -0.11,
  maxGoals = 10
): number[][] {
  const lam = Math.max(0.15, homeXg);
  const mu = Math.max(0.15, awayXg);
  const grid: number[][] = [];
  let sum = 0;

  for (let h = 0; h <= maxGoals; h += 1) {
    const row: number[] = [];
    const ph = poissonPmf(h, lam);
    for (let a = 0; a <= maxGoals; a += 1) {
      const val = ph * poissonPmf(a, mu) * dixonColesTau(h, a, lam, mu, rho);
      row.push(val);
      sum += val;
    }
    grid.push(row);
  }

  for (let h = 0; h <= maxGoals; h += 1) {
    for (let a = 0; a <= maxGoals; a += 1) {
      grid[h][a] /= sum || 1;
    }
  }
  return grid;
}

function settleHandicapSingleLine(
  grid: number[][],
  line: number,
  side: 'home' | 'away'
): { win: number; loss: number; push: number } {
  let win = 0;
  let loss = 0;
  let push = 0;
  for (let h = 0; h < grid.length; h += 1) {
    for (let a = 0; a < grid[h].length; a += 1) {
      const p = grid[h][a];
      const diff = side === 'home' ? h - a + line : a - h + line;
      if (Math.abs(diff) < 1e-9) push += p;
      else if (diff > 0) win += p;
      else loss += p;
    }
  }
  return { win, loss, push };
}

function settleTotalSingleLine(
  grid: number[][],
  line: number,
  side: 'over' | 'under'
): { win: number; loss: number; push: number } {
  let win = 0;
  let loss = 0;
  let push = 0;
  for (let h = 0; h < grid.length; h += 1) {
    for (let a = 0; a < grid[h].length; a += 1) {
      const p = grid[h][a];
      const tot = h + a;
      if (Math.abs(tot - line) < 1e-9) push += p;
      else if (tot > line) {
        if (side === 'over') win += p;
        else loss += p;
      } else {
        if (side === 'over') loss += p;
        else win += p;
      }
    }
  }
  return { win, loss, push };
}

export function soccerDixonColesOutcome(input: {
  homeXg: number;
  awayXg: number;
  marketType: '1x2' | 'draw_no_bet' | 'asian_handicap' | 'spread' | 'total' | 'team_total';
  side: 'home' | 'away' | 'draw' | 'over' | 'under';
  /** Line from the perspective of the selected side (e.g. -0.25 for home -0.25, or 2.5 for total). */
  line?: number | null;
  rho?: number;
  period?: MarketPeriod;
}): SportOutcomeProbs {
  const periodFactor = input.period === '1H' ? 0.45 : 1.0;
  const grid = dixonColesScoreGrid(
    input.homeXg * periodFactor,
    input.awayXg * periodFactor,
    input.rho ?? -0.11
  );

  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  for (let h = 0; h < grid.length; h += 1) {
    for (let a = 0; a < grid[h].length; a += 1) {
      if (h > a) homeWin += grid[h][a];
      else if (h === a) draw += grid[h][a];
      else awayWin += grid[h][a];
    }
  }
  const threeWay = {
    home: round6(homeWin),
    draw: round6(draw),
    away: round6(awayWin),
  };

  if (input.marketType === '1x2') {
    const win = input.side === 'home' ? homeWin : input.side === 'draw' ? draw : awayWin;
    const norm = normalizeTriple(win, 1 - win, 0);
    return {
      distributionModel: 'dixon_coles_bivariate_poisson',
      scoringUnit: 'goals',
      ...norm,
      halfWinProb: 0,
      halfLossProb: 0,
      threeWay,
    };
  }

  if (input.marketType === 'draw_no_bet') {
    const win = input.side === 'home' ? homeWin : awayWin;
    const loss = input.side === 'home' ? awayWin : homeWin;
    const norm = normalizeTriple(win, loss, draw);
    return {
      distributionModel: 'dixon_coles_bivariate_poisson',
      scoringUnit: 'goals',
      ...norm,
      halfWinProb: 0,
      halfLossProb: 0,
      threeWay,
    };
  }

  const line = input.line ?? 0;
  const frac = Math.abs(line * 4 - Math.round(line * 4)) < 1e-6 ? Math.abs((line * 4) % 2) : 0;
  const isQuarterLine = Math.abs(frac - 1) < 1e-6;

  if (input.marketType === 'total' || input.marketType === 'team_total') {
    const side: 'over' | 'under' = input.side === 'under' ? 'under' : 'over';
    if (!isQuarterLine) {
      const r = settleTotalSingleLine(grid, line, side);
      const norm = normalizeTriple(r.win, r.loss, r.push);
      return {
        distributionModel: 'dixon_coles_bivariate_poisson',
        scoringUnit: 'goals',
        ...norm,
        halfWinProb: 0,
        halfLossProb: 0,
        threeWay,
      };
    }
    const lowLine = line - 0.25;
    const highLine = line + 0.25;
    let fullWin = 0;
    let halfWin = 0;
    let halfLoss = 0;
    let fullLoss = 0;
    for (let h = 0; h < grid.length; h += 1) {
      for (let a = 0; a < grid[h].length; a += 1) {
        const p = grid[h][a];
        const tot = h + a;
        const s1 = tot === lowLine ? 0 : (side === 'over') === tot > lowLine ? 1 : -1;
        const s2 = tot === highLine ? 0 : (side === 'over') === tot > highLine ? 1 : -1;
        const avg = (s1 + s2) / 2;
        if (avg === 1) fullWin += p;
        else if (avg === 0.5) halfWin += p;
        else if (avg === -0.5) halfLoss += p;
        else if (avg === -1) fullLoss += p;
      }
    }
    return {
      distributionModel: 'dixon_coles_bivariate_poisson',
      scoringUnit: 'goals',
      winProb: round6(fullWin),
      halfWinProb: round6(halfWin),
      pushProb: 0,
      halfLossProb: round6(halfLoss),
      lossProb: round6(fullLoss),
      threeWay,
    };
  }

  // Asian handicap / spread
  const side: 'home' | 'away' = input.side === 'away' ? 'away' : 'home';
  if (!isQuarterLine) {
    const r = settleHandicapSingleLine(grid, line, side);
    const norm = normalizeTriple(r.win, r.loss, r.push);
    return {
      distributionModel: 'dixon_coles_bivariate_poisson',
      scoringUnit: 'goals',
      ...norm,
      halfWinProb: 0,
      halfLossProb: 0,
      threeWay,
    };
  }

  // Quarter-line split: 0.5 stake on (line - 0.25) and 0.5 stake on (line + 0.25)
  const lowLine = line - 0.25;
  const highLine = line + 0.25;
  let fullWin = 0;
  let halfWin = 0;
  let halfLoss = 0;
  let fullLoss = 0;
  for (let h = 0; h < grid.length; h += 1) {
    for (let a = 0; a < grid[h].length; a += 1) {
      const p = grid[h][a];
      const diff1 = side === 'home' ? h - a + lowLine : a - h + lowLine;
      const diff2 = side === 'home' ? h - a + highLine : a - h + highLine;
      const s1 = Math.abs(diff1) < 1e-9 ? 0 : diff1 > 0 ? 1 : -1;
      const s2 = Math.abs(diff2) < 1e-9 ? 0 : diff2 > 0 ? 1 : -1;
      const avg = (s1 + s2) / 2;
      if (avg === 1) fullWin += p;
      else if (avg === 0.5) halfWin += p;
      else if (avg === -0.5) halfLoss += p;
      else if (avg === -1) fullLoss += p;
    }
  }
  return {
    distributionModel: 'dixon_coles_bivariate_poisson',
    scoringUnit: 'goals',
    winProb: round6(fullWin),
    halfWinProb: round6(halfWin),
    pushProb: 0,
    halfLossProb: round6(halfLoss),
    lossProb: round6(fullLoss),
    threeWay,
  };
}

// ============================================================================
// 3. NHL — POISSON / SKELLAM + EMPTY-NET PUCK-LINE SKEW & 3v3 OT/SO RESOLUTION
// ============================================================================

export function nhlGoalOutcome(input: {
  homeExpectedGoals: number;
  awayExpectedGoals: number;
  marketType: 'moneyline' | 'puck_line' | 'spread' | 'total' | 'team_total' | '1x2';
  side: 'home' | 'away' | 'draw' | 'over' | 'under';
  line?: number | null;
  /** Optional goaltender GSAx differential (positive favors home goalie -> lowers away xG). */
  homeGoalieGsax?: number;
  awayGoalieGsax?: number;
  period?: MarketPeriod;
}): SportOutcomeProbs {
  const periodFactor = input.period === '1P' ? 0.31 : 1.0;
  // Adjust expected goals by confirmed starting goaltender GSAx per game (bounded)
  const homeLam = Math.max(
    0.4,
    (input.homeExpectedGoals - (input.awayGoalieGsax ?? 0) * 0.12) * periodFactor
  );
  const awayLam = Math.max(
    0.4,
    (input.awayExpectedGoals - (input.homeGoalieGsax ?? 0) * 0.12) * periodFactor
  );

  // Build 60-minute regulation goal grid (0..12 x 0..12)
  const maxG = 12;
  const regGrid: number[][] = [];
  let sum = 0;
  for (let h = 0; h <= maxG; h += 1) {
    const row: number[] = [];
    const ph = poissonPmf(h, homeLam);
    for (let a = 0; a <= maxG; a += 1) {
      const val = ph * poissonPmf(a, awayLam);
      row.push(val);
      sum += val;
    }
    regGrid.push(row);
  }
  for (let h = 0; h <= maxG; h += 1) {
    for (let a = 0; a <= maxG; a += 1) regGrid[h][a] /= sum || 1;
  }

  let regHome = 0;
  let regTie = 0;
  let regAway = 0;
  for (let h = 0; h <= maxG; h += 1) {
    for (let a = 0; a <= maxG; a += 1) {
      if (h > a) regHome += regGrid[h][a];
      else if (h === a) regTie += regGrid[h][a];
      else regAway += regGrid[h][a];
    }
  }
  const threeWay = {
    home: round6(regHome),
    draw: round6(regTie),
    away: round6(regAway),
  };

  if (input.marketType === '1x2') {
    const win = input.side === 'home' ? regHome : input.side === 'draw' ? regTie : regAway;
    const norm = normalizeTriple(win, 1 - win, 0);
    return {
      distributionModel: 'nhl_poisson_skellam_empty_net',
      scoringUnit: 'goals',
      ...norm,
      halfWinProb: 0,
      halfLossProb: 0,
      threeWay,
    };
  }

  // 3v3 OT + Shootout win share conditional on regulation tie (closer to 50/50 than 5v5 strength)
  const otHomeShare = 0.5 + 0.5 * ((homeLam - awayLam) / (homeLam + awayLam + 2));

  if (input.marketType === 'moneyline') {
    const mlHome = regHome + regTie * otHomeShare;
    const mlAway = regAway + regTie * (1 - otHomeShare);
    const win = input.side === 'home' ? mlHome : mlAway;
    const norm = normalizeTriple(win, 1 - win, 0);
    return {
      distributionModel: 'nhl_poisson_skellam_empty_net',
      scoringUnit: 'goals',
      ...norm,
      halfWinProb: 0,
      halfLossProb: 0,
      threeWay,
    };
  }

  // Empty-net goal skew for full-game 1-goal leads in final 2 minutes:
  // Empirically ~24% of 1-goal regulation games see an empty-net goal extending margin to 2+,
  // while ~7% tie up with the extra attacker (pushing to OT where final margin is 1).
  const emptyNetExtendProb = input.period === '1P' ? 0 : 0.24;

  if (input.marketType === 'total' || input.marketType === 'team_total') {
    const line = input.line ?? 6.0;
    const side: 'over' | 'under' = input.side === 'under' ? 'under' : 'over';
    let win = 0;
    let loss = 0;
    let push = 0;

    for (let h = 0; h <= maxG; h += 1) {
      for (let a = 0; a <= maxG; a += 1) {
        const p = regGrid[h][a];
        const regTot = h + a;
        const margin = Math.abs(h - a);
        const outcomes: Array<[number, number]> = [];
        if (input.period !== '1P' && margin === 0) {
          // OT/SO adds exactly 1 decisive goal to the official final score
          outcomes.push([regTot + 1, p]);
        } else if (input.period !== '1P' && margin === 1) {
          outcomes.push([regTot + 1, p * emptyNetExtendProb]);
          outcomes.push([regTot, p * (1 - emptyNetExtendProb)]);
        } else {
          outcomes.push([regTot, p]);
        }
        for (const [tot, prob] of outcomes) {
          if (Math.abs(tot - line) < 1e-9) push += prob;
          else if (tot > line) {
            if (side === 'over') win += prob;
            else loss += prob;
          } else {
            if (side === 'over') loss += prob;
            else win += prob;
          }
        }
      }
    }

    const norm = normalizeTriple(win, loss, push);
    return {
      distributionModel: 'nhl_poisson_skellam_empty_net',
      scoringUnit: 'goals',
      ...norm,
      halfWinProb: 0,
      halfLossProb: 0,
      threeWay,
    };
  }

  // Puck line (±1.5) or alternate spread
  const line = input.line ?? -1.5;
  const side: 'home' | 'away' = input.side === 'away' ? 'away' : 'home';
  let win = 0;
  let loss = 0;
  let push = 0;

  for (let h = 0; h <= maxG; h += 1) {
    for (let a = 0; a <= maxG; a += 1) {
      const p = regGrid[h][a];
      const rawDiff = h - a;
      const finalDiffs: Array<[number, number]> = [];
      if (input.period !== '1P' && rawDiff === 0) {
        // OT/SO resolves to final margin +1 or -1
        finalDiffs.push([1, p * otHomeShare]);
        finalDiffs.push([-1, p * (1 - otHomeShare)]);
      } else if (input.period !== '1P' && rawDiff === 1) {
        finalDiffs.push([2, p * emptyNetExtendProb]);
        finalDiffs.push([1, p * (1 - emptyNetExtendProb)]);
      } else if (input.period !== '1P' && rawDiff === -1) {
        finalDiffs.push([-2, p * emptyNetExtendProb]);
        finalDiffs.push([-1, p * (1 - emptyNetExtendProb)]);
      } else {
        finalDiffs.push([rawDiff, p]);
      }

      for (const [diff, prob] of finalDiffs) {
        const adj = side === 'home' ? diff + line : -diff + line;
        if (Math.abs(adj) < 1e-9) push += prob;
        else if (adj > 0) win += prob;
        else loss += prob;
      }
    }
  }

  const norm = normalizeTriple(win, loss, push);
  return {
    distributionModel: 'nhl_poisson_skellam_empty_net',
    scoringUnit: 'goals',
    ...norm,
    halfWinProb: 0,
    halfLossProb: 0,
    threeWay,
  };
}

// ============================================================================
// 4. MLB — NEGATIVE BINOMIAL + BOTTOM-9TH TRUNCATION & F5 ISOLATION
// ============================================================================

export function mlbRunOutcome(input: {
  homeExpectedRuns: number;
  awayExpectedRuns: number;
  marketType: 'moneyline' | 'run_line' | 'spread' | 'total' | 'team_total' | 'draw_no_bet';
  side: 'home' | 'away' | 'over' | 'under';
  line?: number | null;
  /** Overdispersion shape parameter r (MLB empirical r ≈ 4.5-5.5). */
  dispersionR?: number;
  period?: MarketPeriod;
}): SportOutcomeProbs {
  const isF5 = input.period === 'F5';
  // First 5 innings empirically account for ~55.5% of full-game runs
  const periodFactor = isF5 ? 0.555 : 1.0;
  const r = input.dispersionR ?? 4.8;
  const homeMu = Math.max(0.5, input.homeExpectedRuns * periodFactor);
  const awayMu = Math.max(0.5, input.awayExpectedRuns * periodFactor);

  // Full-game home team skips bottom of 9th when already leading after top 9 (~8.5/9 = 0.944 effective PA when ahead),
  // which asymmetrically suppresses Home -1.5 cover probability relative to Away -1.5!
  const homeEffMu = isF5 ? homeMu : homeMu * 0.965;
  const maxR = 22;

  const grid: number[][] = [];
  let sum = 0;
  for (let h = 0; h <= maxR; h += 1) {
    const row: number[] = [];
    const ph = negBinPmf(h, homeEffMu, r);
    for (let a = 0; a <= maxR; a += 1) {
      const val = ph * negBinPmf(a, awayMu, r);
      row.push(val);
      sum += val;
    }
    grid.push(row);
  }
  for (let h = 0; h <= maxR; h += 1) {
    for (let a = 0; a <= maxR; a += 1) grid[h][a] /= sum || 1;
  }

  let regHome = 0;
  let regTie = 0;
  let regAway = 0;
  for (let h = 0; h <= maxR; h += 1) {
    for (let a = 0; a <= maxR; a += 1) {
      if (h > a) regHome += grid[h][a];
      else if (h === a) regTie += grid[h][a];
      else regAway += grid[h][a];
    }
  }

  // Extra-inning ghost-runner resolution (slight home walk-off advantage ~51.5%)
  const extrasHomeShare = 0.515 + 0.35 * ((homeMu - awayMu) / (homeMu + awayMu + 2));
  // Bottom-of-9th truncation penalty: home team winning by 1 cannot bat in B9 to pad lead to 2+
  const homeWalkoffOneRunBoost = isF5 ? 0 : 0.14;

  if (input.marketType === 'moneyline' || input.marketType === 'draw_no_bet') {
    if (isF5 || input.marketType === 'draw_no_bet') {
      // F5 2-way ML pushes on ties after 5 innings!
      const win = input.side === 'home' ? regHome : regAway;
      const loss = input.side === 'home' ? regAway : regHome;
      const norm = normalizeTriple(win, loss, regTie);
      return {
        distributionModel: 'mlb_negbin_b9_truncated',
        scoringUnit: 'runs',
        ...norm,
        halfWinProb: 0,
        halfLossProb: 0,
        threeWay: { home: round6(regHome), draw: round6(regTie), away: round6(regAway) },
      };
    }
    const mlHome = regHome + regTie * extrasHomeShare;
    const win = input.side === 'home' ? mlHome : 1 - mlHome;
    const norm = normalizeTriple(win, 1 - win, 0);
    return {
      distributionModel: 'mlb_negbin_b9_truncated',
      scoringUnit: 'runs',
      ...norm,
      halfWinProb: 0,
      halfLossProb: 0,
    };
  }

  if (input.marketType === 'total' || input.marketType === 'team_total') {
    const line = input.line ?? (isF5 ? 4.5 : 8.5);
    const side: 'over' | 'under' = input.side === 'under' ? 'under' : 'over';
    let win = 0;
    let loss = 0;
    let push = 0;

    for (let h = 0; h <= maxR; h += 1) {
      for (let a = 0; a <= maxR; a += 1) {
        const p = grid[h][a];
        const tot = h + a;
        // Ghost-runner extra innings add an average of ~2.1 runs when tied after 9
        const outcomes: Array<[number, number]> =
          !isF5 && h === a
            ? [
                [tot + 1, p * 0.45],
                [tot + 2, p * 0.25],
                [tot + 3, p * 0.3],
              ]
            : [[tot, p]];
        for (const [finalTot, prob] of outcomes) {
          if (Math.abs(finalTot - line) < 1e-9) push += prob;
          else if (finalTot > line) {
            if (side === 'over') win += prob;
            else loss += prob;
          } else {
            if (side === 'over') loss += prob;
            else win += prob;
          }
        }
      }
    }

    const norm = normalizeTriple(win, loss, push);
    return {
      distributionModel: 'mlb_negbin_b9_truncated',
      scoringUnit: 'runs',
      ...norm,
      halfWinProb: 0,
      halfLossProb: 0,
    };
  }

  // Run line (±1.5) or F5 ±0.5 spread
  const line = input.line ?? (isF5 ? -0.5 : -1.5);
  const side: 'home' | 'away' = input.side === 'away' ? 'away' : 'home';
  let win = 0;
  let loss = 0;
  let push = 0;

  for (let h = 0; h <= maxR; h += 1) {
    for (let a = 0; a <= maxR; a += 1) {
      const p = grid[h][a];
      const rawDiff = h - a;
      const diffs: Array<[number, number]> = [];
      if (!isF5 && rawDiff === 0) {
        // Extra innings: away wins can be by 2+ (top of 10th), home walk-offs heavily cluster at +1
        diffs.push([1, p * extrasHomeShare * 0.78]);
        diffs.push([2, p * extrasHomeShare * 0.22]);
        diffs.push([-1, p * (1 - extrasHomeShare) * 0.56]);
        diffs.push([-2, p * (1 - extrasHomeShare) * 0.44]);
      } else if (!isF5 && rawDiff === 2) {
        // Bottom-9th truncation shifts a slice of 2-run home margins down to 1-run home wins
        diffs.push([1, p * homeWalkoffOneRunBoost]);
        diffs.push([2, p * (1 - homeWalkoffOneRunBoost)]);
      } else {
        diffs.push([rawDiff, p]);
      }

      for (const [diff, prob] of diffs) {
        const adj = side === 'home' ? diff + line : -diff + line;
        if (Math.abs(adj) < 1e-9) push += prob;
        else if (adj > 0) win += prob;
        else loss += prob;
      }
    }
  }

  const norm = normalizeTriple(win, loss, push);
  return {
    distributionModel: 'mlb_negbin_b9_truncated',
    scoringUnit: 'runs',
    ...norm,
    halfWinProb: 0,
    halfLossProb: 0,
  };
}

// ============================================================================
// 5. NBA / NCAAB / WNBA — PACE-ADJUSTED DYNAMIC VARIANCE + OT TOTAL UPLIFT
// ============================================================================

export function basketballOutcome(input: {
  league: 'nba' | 'ncaab' | 'wnba';
  projectedHomeMargin: number;
  projectedRegTotal: number;
  marketType: 'moneyline' | 'spread' | 'total' | 'team_total';
  side: 'home' | 'away' | 'over' | 'under';
  line?: number | null;
  paceFactor?: number;
  period?: MarketPeriod;
}): SportOutcomeProbs {
  const periodFactor =
    input.period === '1H' ? 0.5 : input.period === '1Q' ? 0.25 : 1.0;
  const baseMarginSd = input.league === 'nba' ? 12.1 : input.league === 'ncaab' ? 10.8 : 10.5;
  const baseTotalSd = input.league === 'nba' ? 15.6 : input.league === 'ncaab' ? 13.8 : 13.4;

  // Dynamic variance scaling: blowouts widen margin variance slightly; tight games increase OT probability
  const paceMult = Math.max(0.88, Math.min(1.14, input.paceFactor ?? 1.0));
  const blowoutScale = 1 + Math.min(0.12, Math.abs(input.projectedHomeMargin) * 0.008);
  const marginMean = input.projectedHomeMargin * periodFactor;
  const marginSd = baseMarginSd * Math.sqrt(periodFactor) * blowoutScale * Math.sqrt(paceMult);

  // Overtime probability in full-game regulation (peaks at ~6.5% for pick'em NBA games)
  const otProb =
    input.period === '1H' || input.period === '1Q'
      ? 0
      : Math.min(0.085, 0.065 * Math.exp(-0.5 * (input.projectedHomeMargin / 7.5) ** 2));

  if (input.marketType === 'moneyline') {
    const homeWin = normalCdf(marginMean / marginSd);
    const win = input.side === 'home' ? homeWin : 1 - homeWin;
    const norm = normalizeTriple(win, 1 - win, 0);
    return {
      distributionModel: 'basketball_pace_dynamic_ot',
      scoringUnit: 'pts',
      ...norm,
      halfWinProb: 0,
      halfLossProb: 0,
    };
  }

  if (input.marketType === 'total' || input.marketType === 'team_total') {
    const line = input.line ?? input.projectedRegTotal * periodFactor;
    const side: 'over' | 'under' = input.side === 'under' ? 'under' : 'over';
    const regMean = input.projectedRegTotal * periodFactor;
    const otAddedPts = input.league === 'nba' ? 21.5 : 16.5;
    const totSd = baseTotalSd * Math.sqrt(periodFactor) * Math.sqrt(paceMult);

    const isInteger = Math.abs(line - Math.round(line)) < 1e-6;
    const evalMixture = (target: number, op: 'gt' | 'lt' | 'eq'): number => {
      const regComponent =
        op === 'eq'
          ? normalCdf(target + 0.5, regMean, totSd) - normalCdf(target - 0.5, regMean, totSd)
          : op === 'gt'
            ? 1 - normalCdf(target + (isInteger ? 0.5 : 0), regMean, totSd)
            : normalCdf(target - (isInteger ? 0.5 : 0), regMean, totSd);
      if (otProb <= 0) return regComponent;
      const otMean = regMean + otAddedPts;
      const otSd = Math.sqrt(totSd * totSd + 49);
      const otComponent =
        op === 'eq'
          ? normalCdf(target + 0.5, otMean, otSd) - normalCdf(target - 0.5, otMean, otSd)
          : op === 'gt'
            ? 1 - normalCdf(target + (isInteger ? 0.5 : 0), otMean, otSd)
            : normalCdf(target - (isInteger ? 0.5 : 0), otMean, otSd);
      return (1 - otProb) * regComponent + otProb * otComponent;
    };

    const push = isInteger ? evalMixture(line, 'eq') : 0;
    const overP = evalMixture(line, 'gt');
    const underP = evalMixture(line, 'lt');
    const norm = normalizeTriple(side === 'over' ? overP : underP, side === 'over' ? underP : overP, push);
    return {
      distributionModel: 'basketball_pace_dynamic_ot',
      scoringUnit: 'pts',
      ...norm,
      halfWinProb: 0,
      halfLossProb: 0,
    };
  }

  // Spread (with discrete integer push continuity correction)
  const line = input.line ?? 0;
  const side: 'home' | 'away' = input.side === 'away' ? 'away' : 'home';
  const targetMargin = side === 'home' ? -line : line;
  const isInteger = Math.abs(targetMargin - Math.round(targetMargin)) < 1e-6;
  const push = isInteger
    ? normalCdf(targetMargin + 0.5, marginMean, marginSd) -
      normalCdf(targetMargin - 0.5, marginMean, marginSd)
    : 0;
  const homeCover = 1 - normalCdf(targetMargin + (isInteger ? 0.5 : 0), marginMean, marginSd);
  const awayCover = normalCdf(targetMargin - (isInteger ? 0.5 : 0), marginMean, marginSd);
  const win = side === 'home' ? homeCover : awayCover;
  const loss = side === 'home' ? awayCover : homeCover;
  const norm = normalizeTriple(win, loss, push);
  return {
    distributionModel: 'basketball_pace_dynamic_ot',
    scoringUnit: 'pts',
    ...norm,
    halfWinProb: 0,
    halfLossProb: 0,
  };
}

// ============================================================================
// 6. MMA / BOXING & TENNIS — DISCRETE ROUND/SET BOUNDARY DISTRIBUTIONS
// ============================================================================

export function combatRoundOutcome(input: {
  scheduledRounds: 3 | 5 | 10 | 12;
  /** Probability the fight goes the full distance (decision). */
  decisionProb: number;
  postedRoundLine: number;
  side: 'over' | 'under';
}): SportOutcomeProbs {
  const maxR = input.scheduledRounds;
  const pDec = Math.max(0.05, Math.min(0.92, input.decisionProb));
  const pFin = 1 - pDec;

  // Bimodal finish hazard: finishes cluster early (R1-R2) with a heavy decision mass at maxR
  const finishWeights: number[] = [];
  let sumW = 0;
  for (let r = 1; r <= maxR; r += 1) {
    const w = Math.exp(-0.28 * (r - 1));
    finishWeights.push(w);
    sumW += w;
  }

  let overP = pDec; // decision always clears any line < maxR
  let underP = 0;
  let pushP = 0;

  // Each round finish splits uniformly across first half (<= r - 0.5) and second half (> r - 0.5)
  for (let r = 1; r <= maxR; r += 1) {
    const pRound = pFin * (finishWeights[r - 1] / (sumW || 1));
    const earlyHalf = r - 0.75;
    const lateHalf = r - 0.25;
    for (const t of [earlyHalf, lateHalf]) {
      const pSlot = pRound * 0.5;
      if (Math.abs(t - input.postedRoundLine) < 1e-6) pushP += pSlot;
      else if (t > input.postedRoundLine) overP += pSlot;
      else underP += pSlot;
    }
  }

  if (input.postedRoundLine >= maxR) {
    // Line at or above scheduled rounds pushes on decision if exact integer
    if (Math.abs(input.postedRoundLine - maxR) < 1e-6) {
      overP -= pDec;
      pushP += pDec;
    } else {
      overP = 0;
      underP = 1;
    }
  }

  const norm = normalizeTriple(
    input.side === 'over' ? overP : underP,
    input.side === 'over' ? underP : overP,
    pushP
  );
  return {
    distributionModel: 'combat_bimodal_discrete_rounds',
    scoringUnit: 'rounds',
    ...norm,
    halfWinProb: 0,
    halfLossProb: 0,
  };
}

export function tennisSetOutcome(input: {
  bestOf: 3 | 5;
  /** Per-set win probability for player A (derived from Elo/surface rating). */
  playerASetProb: number;
  side: 'home' | 'away' | 'over' | 'under';
  marketType: 'moneyline' | 'spread' | 'total';
  /** Set handicap (e.g. -1.5 sets for player A) or total sets line (e.g. 2.5). */
  line?: number | null;
}): SportOutcomeProbs {
  const p = Math.max(0.05, Math.min(0.95, input.playerASetProb));
  const q = 1 - p;

  // Exact discrete set-score distribution
  const outcomes: Array<{ setsA: number; setsB: number; prob: number }> =
    input.bestOf === 3
      ? [
          { setsA: 2, setsB: 0, prob: p * p },
          { setsA: 2, setsB: 1, prob: 2 * p * p * q },
          { setsA: 1, setsB: 2, prob: 2 * p * q * q },
          { setsA: 0, setsB: 2, prob: q * q },
        ]
      : [
          { setsA: 3, setsB: 0, prob: p ** 3 },
          { setsA: 3, setsB: 1, prob: 3 * p ** 3 * q },
          { setsA: 3, setsB: 2, prob: 6 * p ** 3 * q ** 2 },
          { setsA: 2, setsB: 3, prob: 6 * p ** 2 * q ** 3 },
          { setsA: 1, setsB: 3, prob: 3 * p * q ** 3 },
          { setsA: 0, setsB: 3, prob: q ** 3 },
        ];

  let win = 0;
  let loss = 0;
  let push = 0;

  for (const o of outcomes) {
    if (input.marketType === 'moneyline') {
      const aWon = o.setsA > o.setsB;
      if ((input.side === 'home') === aWon) win += o.prob;
      else loss += o.prob;
    } else if (input.marketType === 'total') {
      const line = input.line ?? (input.bestOf === 3 ? 2.5 : 3.5);
      const tot = o.setsA + o.setsB;
      if (Math.abs(tot - line) < 1e-9) push += o.prob;
      else if (tot > line) {
        if (input.side === 'under') loss += o.prob;
        else win += o.prob;
      } else {
        if (input.side === 'under') win += o.prob;
        else loss += o.prob;
      }
    } else {
      const line = input.line ?? -1.5;
      const diff = input.side === 'home' ? o.setsA - o.setsB + line : o.setsB - o.setsA + line;
      if (Math.abs(diff) < 1e-9) push += o.prob;
      else if (diff > 0) win += o.prob;
      else loss += o.prob;
    }
  }

  const norm = normalizeTriple(win, loss, push);
  return {
    distributionModel: 'tennis_discrete_sets',
    scoringUnit: 'sets',
    ...norm,
    halfWinProb: 0,
    halfLossProb: 0,
  };
}

// ============================================================================
// UNIFIED MULTI-SPORT DISPATCHER
// ============================================================================

export function evaluateSportMarketDistribution(input: {
  sportKey: string;
  marketType: MarketType;
  side: 'home' | 'away' | 'draw' | 'over' | 'under';
  line?: number | null;
  projectedHomeMargin: number;
  projectedTotal: number;
  period?: MarketPeriod;
  paceFactor?: number;
  homeGoalieGsax?: number;
  awayGoalieGsax?: number;
}): SportOutcomeProbs {
  const s = (input.sportKey || '').toLowerCase();
  const m = input.marketType;

  // Soccer — Dixon-Coles bivariate Poisson
  if (s === 'soccer' || s === 'epl' || s === 'mls' || s === 'ucl' || s === 'laliga' || s === 'seriea' || s === 'bundesliga') {
    const total = Math.max(1.2, input.projectedTotal || 2.65);
    const homeXg = Math.max(0.25, (total + input.projectedHomeMargin) / 2);
    const awayXg = Math.max(0.25, (total - input.projectedHomeMargin) / 2);
    const mSoccer: '1x2' | 'draw_no_bet' | 'asian_handicap' | 'spread' | 'total' | 'team_total' =
      m === '1x2' || m === 'moneyline'
        ? '1x2'
        : m === 'draw_no_bet'
          ? 'draw_no_bet'
          : m === 'total' || m === 'team_total'
            ? m
            : 'asian_handicap';
    return soccerDixonColesOutcome({
      homeXg,
      awayXg,
      marketType: mSoccer,
      side: input.side,
      line: input.line,
      period: input.period,
    });
  }

  // NHL — Poisson/Skellam with empty-net puck-line skew
  if (s === 'nhl' || s === 'hockey') {
    const total = Math.max(3.5, input.projectedTotal || 6.0);
    const homeXg = Math.max(1.1, (total + input.projectedHomeMargin) / 2);
    const awayXg = Math.max(1.1, (total - input.projectedHomeMargin) / 2);
    const mNhl: 'moneyline' | 'puck_line' | 'spread' | 'total' | 'team_total' | '1x2' =
      m === 'total' || m === 'team_total' || m === '1x2' || m === 'moneyline'
        ? m
        : 'puck_line';
    return nhlGoalOutcome({
      homeExpectedGoals: homeXg,
      awayExpectedGoals: awayXg,
      marketType: mNhl,
      side: input.side,
      line: input.line,
      homeGoalieGsax: input.homeGoalieGsax,
      awayGoalieGsax: input.awayGoalieGsax,
      period: input.period,
    });
  }

  // MLB — Negative Binomial with bottom-9th truncation & F5 isolation
  if (s === 'mlb' || s === 'baseball') {
    const total = Math.max(5.0, input.projectedTotal || 8.5);
    const homeRuns = Math.max(1.8, (total + input.projectedHomeMargin) / 2);
    const awayRuns = Math.max(1.8, (total - input.projectedHomeMargin) / 2);
    const mMlb: 'moneyline' | 'run_line' | 'spread' | 'total' | 'team_total' | 'draw_no_bet' =
      m === 'total' || m === 'team_total' || m === 'draw_no_bet' || m === 'moneyline'
        ? m
        : 'run_line';
    const sideMlb: 'home' | 'away' | 'over' | 'under' =
      input.side === 'draw' ? 'home' : input.side;
    return mlbRunOutcome({
      homeExpectedRuns: homeRuns,
      awayExpectedRuns: awayRuns,
      marketType: mMlb,
      side: sideMlb,
      line: input.line,
      period: input.period,
    });
  }

  // NFL / NCAAF — Key-number discrete margin & total PMF
  if (s === 'nfl' || s === 'ncaaf' || s === 'football') {
    const league = s === 'ncaaf' ? 'ncaaf' : 'nfl';
    if (m === 'total' || m === 'team_total') {
      return nflTotalOutcome({
        projectedTotal: input.projectedTotal || (league === 'nfl' ? 45.5 : 55.0),
        postedLine: input.line ?? (league === 'nfl' ? 45.5 : 55.0),
        side: input.side === 'under' ? 'under' : 'over',
        league,
        period: input.period,
      });
    }
    if (m === 'moneyline') {
      return nflSpreadOutcome({
        projectedHomeMargin: input.projectedHomeMargin,
        homeSpreadLine: 0,
        side: input.side === 'away' ? 'away' : 'home',
        league,
        period: input.period,
      });
    }
    return nflSpreadOutcome({
      projectedHomeMargin: input.projectedHomeMargin,
      homeSpreadLine: input.line ?? 0,
      side: input.side === 'away' ? 'away' : 'home',
      league,
      period: input.period,
    });
  }

  // Combat (MMA / Boxing) — Discrete round distribution
  if (s === 'mma' || s === 'ufc' || s === 'boxing') {
    if (m === 'total') {
      return combatRoundOutcome({
        scheduledRounds: s === 'boxing' ? 12 : 3,
        decisionProb: s === 'boxing' ? 0.52 : 0.48,
        postedRoundLine: input.line ?? (s === 'boxing' ? 10.5 : 2.5),
        side: input.side === 'under' ? 'under' : 'over',
      });
    }
  }

  // Tennis — Discrete set distribution
  if (s === 'tennis' || s === 'atp' || s === 'wta') {
    const pSet = Math.max(0.1, Math.min(0.9, 0.5 + input.projectedHomeMargin * 0.08));
    return tennisSetOutcome({
      bestOf: 3,
      playerASetProb: pSet,
      side: input.side === 'draw' ? 'home' : input.side,
      marketType: m === 'total' ? 'total' : m === 'moneyline' ? 'moneyline' : 'spread',
      line: input.line,
    });
  }

  // NBA / NCAAB / WNBA (and default high-scoring continuous-approximation sports)
  const league: 'nba' | 'ncaab' | 'wnba' =
    s === 'ncaab' ? 'ncaab' : s === 'wnba' ? 'wnba' : 'nba';
  const mBball: 'moneyline' | 'spread' | 'total' | 'team_total' =
    m === 'total' || m === 'team_total' || m === 'moneyline' ? m : 'spread';
  const sideBball: 'home' | 'away' | 'over' | 'under' =
    input.side === 'draw' ? 'home' : input.side;
  return basketballOutcome({
    league,
    projectedHomeMargin: input.projectedHomeMargin,
    projectedRegTotal:
      input.projectedTotal || (league === 'nba' ? 224 : league === 'ncaab' ? 143 : 162),
    marketType: mBball,
    side: sideBball,
    line: input.line,
    paceFactor: input.paceFactor,
    period: input.period,
  });
}
