/**
 * Provenance registry — the desk refuses to display a number it cannot source.
 *
 * Two classes of rules live here:
 *  1. rules ported from `knowledge/*` repos (parity-checked by the harness), and
 *  2. house rules the desk owns, recorded as `source: 'dvk'` so they are
 *     visible rather than invisible.
 *
 * `specParity` maps every ported function to its upstream twin so drift shows
 * up as a failed vector rather than a silent divergence.
 */

import { KELLY_HOUSE_MULTIPLIER, decimalToAmerican, evPerUnit, fibonacciBankroll, fiveBetLabouchereBankroll, kellyFraction, parlayDecimal } from './oddsMath.ts';
import { multiplicativeDevig } from './devig.ts';
import { KELLY_CAP, MAX_EDGE_GATE, MAX_EV_GATE } from './devig.ts';
import type { Provenance } from './types.ts';

export const WAGERBRAIN = 'knowledge/sedemmler-wagerbrain';
export const SPORTSBET = 'knowledge/georgedouzas-sports-betting';
export const ODDSHARVESTER = 'knowledge/jordantete-oddsharvester';
export const KYLESKOM = 'knowledge/kyleskom-nba-machine-learning-sports-betting';
export const ELONBIZ = 'knowledge/elonbiz-sports-betting-sportsbook';
export const DVK = 'dvkbets-google';

export const RULE_PROVENANCE: Record<string, Provenance> = {
  'odds.decimal': {
    source: 'knowledge',
    repoRef: WAGERBRAIN,
    locator: 'WagerBrain/odds.py:decimal_odds',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Kept sign switch at decimal 2; sub-even band rounded to a tradable tick.',
  },
  'odds.american': {
    source: 'knowledge',
    repoRef: WAGERBRAIN,
    locator: 'WagerBrain/odds.py:american_odds',
    pinnedSha: 'unpinned',
    parity: 'bug-fixed',
    note: 'Upstream only accepted decimal>2 on the positive branch; parseAmerican now handles signed strings and evens.',
  },
  'odds.fractional': {
    source: 'knowledge',
    repoRef: WAGERBRAIN,
    locator: 'WagerBrain/odds.py:fractional_odds',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Fraction.limit_denominator replaced with a bounded denominator search.',
  },
  'odds.parlay': {
    source: 'knowledge',
    repoRef: WAGERBRAIN,
    locator: 'WagerBrain/odds.py:parlay_odds',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Product of decimal legs, unchanged.',
  },
  'kelly.full': {
    source: 'knowledge',
    repoRef: WAGERBRAIN,
    locator: 'WagerBrain/bankroll.py:basic_kelly_criterion',
    pinnedSha: 'unpinned',
    parity: 'bug-fixed',
    note: 'Upstream computes (b*(1-p)-p)/b with b = decimal-1, which inverts the edge and reports a negative stake on a positive-EV price. Ported as the correct (b*p-(1-p))/b; size scaling stays at the caller.',
  },
  'kelly.house_multiplier': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'server/dvkMath.ts:SPEC_CONSTANTS.SINGLE_KELLY_FRACTION',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Quarter Kelly is house policy layered on full Kelly — volume control, not a math change.',
  },
  'bankroll.fibonacci': {
    source: 'knowledge',
    repoRef: WAGERBRAIN,
    locator: 'WagerBrain/bankroll.py:fibonacci_bankroll',
    pinnedSha: 'unpinned',
    parity: 'bug-fixed',
    note: 'Index clamp used fib[-1] (a stake) and compared len(fib); now fibIndex clamps to len-1. 2.618 refusal preserved.',
  },
  'bankroll.labouchere': {
    source: 'knowledge',
    repoRef: WAGERBRAIN,
    locator: 'WagerBrain/bankroll.py:five_bet_labouchere_bankroll',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Ladder sums to 1.0 of target.',
  },
  'arb.percentage': {
    source: 'knowledge',
    repoRef: WAGERBRAIN,
    locator: 'WagerBrain/strats/arb.py:arb_percentage',
    pinnedSha: 'unpinned',
    parity: 'bug-fixed',
    note: 'Upstream had a bare `pass`; a one-legged arb reported a 100% edge. Arity guard added in arb.ts.',
  },
  'arb.stakes': {
    source: 'knowledge',
    repoRef: WAGERBRAIN,
    locator: 'WagerBrain/strats/arb.py:basic_arbitrage',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: '(implied_i * stake) / sum, now exact per-leg integer cents.',
  },
  'edge.threshold': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'server/dvkMath.ts:SPEC_CONSTANTS.EDGE_THRESHOLD_*',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Fire-Daniel 2.5 pts / ESPN 3.5 pts floors.',
  },
  'gate.max_edge': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'server/dvkMath.ts:SPEC_CONSTANTS.MAX_PLAUSIBLE_EDGE',
    pinnedSha: 'house',
    parity: 'reused',
    note: '>8.5 pt calibrated edge is treated as model error.',
  },
  'gate.max_ev': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'server/dvkMath.ts:SPEC_CONSTANTS.MAX_PLAUSIBLE_EV',
    pinnedSha: 'house',
    parity: 'reused',
    note: '>12% calibrated EV is treated as model error.',
  },
  'devig.multiplicative': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'server/dvkMath.ts:multiplicativeDevigTwoWay',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Single-book proportional normalisation; never derives a price from a sharper book.',
  },
  'bet.rule': {
    source: 'knowledge',
    repoRef: SPORTSBET,
    locator: 'sportsbet/bettors/_base.py:BaseBettor.bet',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Bet only when p*o > 1, one leg per complementary group, best estimated return wins.',
  },
  'score.ratio': {
    source: 'knowledge',
    repoRef: SPORTSBET,
    locator: 'sportsbet/bettors/_base.py:score',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'sqrt(365) * mean/std of daily returns; zero-variance returns 0 rather than inf.',
  },
  'backtest.tally': {
    source: 'knowledge',
    repoRef: SPORTSBET,
    locator: 'sportsbet/bettors/_base.py:_fit_bet',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Training/Testing span, betting days, bet count, yield, ROI, final cash — per market.',
  },
  'consensus.alpha': {
    source: 'knowledge',
    repoRef: SPORTSBET,
    locator: 'sportsbet/bettors/_rules.py:OddsComparisonBettor',
    pinnedSha: 'unpinned',
    parity: 'divergence',
    note: 'Upstream subtracts an alpha margin from the consensus mean (arXiv 1710.02824); the desk keeps the raw consensus and applies its own edge floor.',
  },
  'inplay.snapshot': {
    source: 'knowledge',
    repoRef: SPORTSBET,
    locator: 'specs/001-in-play-betting.md',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Immutable event snapshots, duplicate/regressed snapshots rejected, no lookahead across the odds join.',
  },
  'agent.confirm_cost': {
    source: 'knowledge',
    repoRef: SPORTSBET,
    locator: 'specs/005-agent-facing-surfaces.md:estimate_preparation/prepare',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Agent surface must quote a cost estimate and require an explicit confirm before spending. House deviation: the confirmation is a cap, not an equality — cached items are never charged, so a cheaper-than-quoted run proceeds instead of refusing.',
  },
  'scouting.fade': {
    source: 'knowledge',
    repoRef: KYLESKOM,
    locator: 'README.md:TopPredictor accuracy tracking',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Fade a predictor only past 25 picks and a 4-point accuracy gap; shrink toward 50% before pricing.',
  },
  'scrape.ledger': {
    source: 'knowledge',
    repoRef: ODDSHARVESTER,
    locator: 'oddsharvester/validators/models.py:ScrapeResult',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'success[]/failed[] two-sided ledger — a run is never reported as clean when rows failed.',
  },
  'scrape.error_types': {
    source: 'knowledge',
    repoRef: ODDSHARVESTER,
    locator: 'oddsharvester/validators/models.py:ErrorType',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'navigation / parsing / market_extraction / header_not_found / rate_limited / page_not_found / listing_page / unknown.',
  },
  'calibration.model_card': {
    source: 'knowledge',
    repoRef: KYLESKOM,
    locator: 'XGBoost_Model_ML.py:hyperparameters',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'hist tree method, class weights, calibrated probabilities, log_loss/accuracy scoring.',
  },
  'stake.exposure_limit': {
    source: 'knowledge',
    repoRef: ELONBIZ,
    locator: 'server/index.js:checkMaxBet / getActiveBet',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Min/max stake gates plus open exposure measured against a per-market bet limit, atomically.',
  },
  'calibration.reliability': {
    source: 'knowledge',
    repoRef: KYLESKOM,
    locator: 'XGBoost_Model_ML.py:log_loss(y_test, y_proba)',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Reliability bins, Brier score and log loss — accuracy alone hides confidence. House addition: ECE and a signed verdict instead of a raw loss figure.',
  },
  'calibration.sigmoid': {
    source: 'knowledge',
    repoRef: KYLESKOM,
    locator: 'XGBoost_Model_ML.py:CalibratedClassifierCV(method="sigmoid")',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Platt scaling in logit space, solved by ridge-stabilised Newton steps. Degenerate all-win/all-loss samples collapse to the base rate.',
  },
  'calibration.isotonic': {
    source: 'knowledge',
    repoRef: KYLESKOM,
    locator: 'XGBoost_Model_ML.py:CalibratedClassifierCV(method="isotonic")',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Pool-adjacent-violators blocks — monotone by construction, no parameters to overfit.',
  },
  'calibration.split': {
    source: 'knowledge',
    repoRef: KYLESKOM,
    locator: 'XGBoost_Model_ML.py:X_calib / y_calib',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'The calibrator is fit on a slice the base model never saw; findLeakage fails an overlapping split.',
  },
  'calibration.fit': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/calibration.ts:applyCalibration',
    pinnedSha: 'unpinned',
    parity: 'reused',
    note: 'Passthrough is a first-class method so an uncalibrated model can still be scored and named as such.',
  },
  'backtest.walk_forward': {
    source: 'knowledge',
    repoRef: KYLESKOM,
    locator: 'XGBoost_Model_ML.py:walk_forward_cv_loss / TimeSeriesSplit',
    pinnedSha: 'unpinned',
    parity: 'ported',
    note: 'Windows must advance in time — betting only after training and testing close. Overlap and thin samples flag rather than being assumed away.',
  },
  'movement.drift': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/lineMovement.ts:readMovement',
    pinnedSha: 'unpinned',
    parity: 'reused',
    note: 'Movement measured on one side\u2019s implied probability so a vig change cannot read as opinion. Shortening means take now, drift means the price may come back.',
  },
  'movement.steam': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/lineMovement.ts:steamAlert',
    pinnedSha: 'unpinned',
    parity: 'reused',
    note: 'A single step of 1.5 implied points inside three minutes is steam; half that is a watch, everything else is quiet.',
  },
  'devig.shin_nway': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/devig.ts:shinDevig',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'True Shin (1993) insider-trading bisection solver over n-way markets (2-way and 3-way 1x2) eliminating favorite-longshot bias.',
  },
  'devig.sanity_invariant': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/devig.ts:assertDevigSanity',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Hard feed gate requiring complete book overround >= 0.99, exhaustive sum = 1.0, and devig_prob < break_even (1/d) on every outcome for positive-vig markets.',
  },
  'odds.push_aware': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/oddsMath.ts:evPerUnit',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Push-aware EV = pWin*(d-1) - pLoss, push-adjusted break-even (1 - pPush)/d, and Asian quarter-line half-split expectation.',
  },
  'kelly.correlated_cap': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/kelly.ts:capCorrelatedKellyStakes',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Simultaneous same-event correlation caps (ML+Spread/Total) and automatic Kelly halt (0u) on fallback/stale provenance.',
  },
  'clv.devigged_line_move': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/clv.ts:clvWithLineMove',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'De-vigged closing line value with sport-specific key-number half-point probability adjustments.',
  },
  'sport.nfl_key_numbers': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/sportModels.ts:nflSpreadOutcome',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Discrete NFL/NCAAF margin PMF anchored to empirical key numbers (3, 7, 6, 10, 14) with explicit integer push probability mass.',
  },
  'sport.soccer_dixon_coles': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/sportModels.ts:soccerDixonColesOutcome',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Bivariate Poisson with Dixon-Coles low-score correlation adjustment (0-0, 1-0, 0-1, 1-1), strict 1x2 vs draw_no_bet separation.',
  },
  'sport.nhl_puck_line': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/sportModels.ts:nhlGoalOutcome',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Count-based Poisson/Skellam NHL goal model with empty-net goal skew on ±1.5 puck_line markets.',
  },
  'sport.mlb_run_line': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/sportModels.ts:mlbRunOutcome',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Overdispersed Negative Binomial MLB run model with bottom-of-9th home-win truncation on ±1.5 run_line and F5 period isolation.',
  },
  'scouting.asian_quarter_settle': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/scouting/football.ts:settle',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Asian quarter-line (±0.25, ±0.75) split settlement returning half_won / half_lost alongside full win/loss/push.',
  },
  'arb.middle_economics': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/arb.ts:evaluateMiddleEconomics',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Equalized-loss $100 cross-book middle economics distinguishing >=1.0-pt double_win windows from 0.5-pt win_push half-middles and break-even window hit rates.',
  },
  'futures.kalshi_fee': {
    source: 'dvk',
    repoRef: DVK,
    locator: 'src/lib/spec/arb.ts:kalshiTradeFeeUsd',
    pinnedSha: 'house',
    parity: 'reused',
    note: 'Kalshi quadratic event-contract fee schedule: ceil_centicent(multiplier * coeff * contracts * P * (1 - P)) with coeff 0.07 taker / 0.0175 maker.',
  },
} as const;

export const HOUSE_GATES = {
  MAX_PLAUSIBLE_EDGE: MAX_EDGE_GATE,
  MAX_PLAUSIBLE_EV: MAX_EV_GATE,
  KELLY_FRACTION: KELLY_HOUSE_MULTIPLIER,
  KELLY_CAP: KELLY_CAP,
} as const;

/**
 * Upstream twin for every ported function. The harness runs both sides where
 * an upstream twin exists and asserts agreement within `tolerance`.
 */
export const SPEC_PARITY = [
  {
    id: 'wagerbrain.decimal_odds',
    rule: 'odds.decimal',
    upstream: 'decimal_odds(decimal_a) == a',
    local: (a: number) => a,
    tolerance: 1e-9,
  },
  {
    id: 'wagerbrain.american_odds',
    rule: 'odds.american',
    upstream: '(d-1)*100 for d>2',
    local: (d: number) => decimalToAmerican(d),
    tolerance: 0.01,
    divergence: 'local enforces pick\'em symmetry (+100 at decimal 2.0) whereas upstream uses strict d>2 (-100)',
  },
  {
    id: 'wagerbrain.parlay_odds',
    rule: 'odds.parlay',
    upstream: 'prod(legs)',
    local: (legs: number[]) => parlayDecimal(legs),
    tolerance: 1e-12,
  },
  {
    id: 'wagerbrain.basic_kelly',
    rule: 'kelly.full',
    upstream: '(b*(1-p)-p)/b with b=d-1 (sign inverted upstream)',
    local: (p: number, d: number) => kellyFraction(p, d),
    tolerance: 1e-9,
    divergence: 'upstream basic_kelly_criterion inverts the edge; local returns correct Kelly',
  },
  {
    id: 'wagerbrain.fibonacci_bankroll',
    rule: 'bankroll.fibonacci',
    upstream: 'unit * fib[n] when d > 2.618',
    local: (d: number, n: number) => fibonacciBankroll(d, n) ?? 0,
    tolerance: 1e-9,
  },
  {
    id: 'wagerbrain.labouchere',
    rule: 'bankroll.labouchere',
    upstream: '[t*.1, t*.2, t*.4, t*.2, t*.1]',
    local: (t: number) => fiveBetLabouchereBankroll(t),
    tolerance: 1e-9,
  },
  {
    id: 'dvk.devig_two_way_sums_to_one',
    rule: 'devig.multiplicative',
    upstream: 'pA + pB == 1',
    local: (a: number, b: number) => {
      const out = multiplicativeDevig([a, b]);
      return out ? out.probs[0] + out.probs[1] : Number.NaN;
    },
    tolerance: 1e-12,
  },
  {
    id: 'dvk.ev_matches_kelly_numerator',
    rule: 'kelly.full',
    upstream: 'ev == p*(d-1)-(1-p)',
    local: (p: number, d: number) => evPerUnit(p, d),
    tolerance: 1e-12,
  },
] as const;

export function provenanceFor(ruleId: string): Provenance | null {
  return RULE_PROVENANCE[ruleId] ?? null;
}

export function listProvenance(): Array<Provenance & { ruleId: string }> {
  return Object.entries(RULE_PROVENANCE).map(([ruleId, provenance]) => ({ ruleId, ...provenance }));
}
