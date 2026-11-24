/**
 * Domain packs for sports the host desk does not yet price.
 *
 * Everything here is *evidence only* until a market pack and a settled backtest
 * exist. The pack supplies the vocabulary the reasoning layer needs (what a
 * market is called, what voids it, which lines are whole numbers) without
 * pretending the desk can already price the sport.
 */

export type PackReadiness = 'evidence-only' | 'priceable';

export interface DomainPack {
  id: string;
  sport: string;
  aliases?: string[];
  readiness: PackReadiness;
  scoringUnit: 'pts' | 'goals' | 'runs' | 'games' | 'sets' | 'rounds';
  distributionModel: string;
  keyNumbers?: { spread?: number[]; total?: number[] };
  weatherSensitive?: boolean;
  restFatigueVectors?: string[];
  analyticalFraming: string[];
  prohibitedJargon?: string[];
  markets: Array<{ token: string; label: string; wholeNumberLines: boolean }>;
  /** Conditions that void a wager regardless of score. */
  voids: string[];
  settlementNotes: string[];
  blockers: string[];
  provenance: { repoRef: string; locator: string };
}

export const DOMAIN_PACKS: DomainPack[] = [
  {
    id: 'pack.nfl',
    sport: 'nfl',
    aliases: ['americanfootball_nfl', 'pro_football'],
    readiness: 'priceable',
    scoringUnit: 'pts',
    distributionModel: 'discrete_key_number_margin_total',
    keyNumbers: { spread: [3, 7, 6, 10, 14, 4, 1], total: [37, 41, 44, 47, 51, 43, 45] },
    weatherSensitive: true,
    restFatigueVectors: ['TNF short week', 'bye week advantage', 'cross-country travel', 'Monday-to-Sunday turnaround'],
    analyticalFraming: [
      'Anchor spread analysis on EPA/play, offensive/defensive success rate, QB dropback efficiency, and key-number crossings (3, 7, 6, 10, 14).',
      'Account explicitly for integer push probability P(push) on whole-number spreads (-3.0, -7.0) and totals (41.0, 44.0).',
      'Separate outdoor wind (>15 mph) and precipitation impacts on totals from side/spread power ratings.',
    ],
    prohibitedJargon: ['xG', 'clean sheet', 'GSAx', 'bullpen', 'FIP', 'wRC+', 'puck line', 'run line'],
    markets: [
      { token: 'moneyline', label: 'Moneyline', wholeNumberLines: false },
      { token: 'spread', label: 'Point spread', wholeNumberLines: true },
      { token: 'total', label: 'Total points', wholeNumberLines: true },
      { token: 'team_total', label: 'Team total', wholeNumberLines: true },
    ],
    voids: ['Cancelled game not rescheduled in the same NFL week', 'Regulation tie pushes whole-number spreads / voids 2-way ML at select books'],
    settlementNotes: [
      'Overtime counts toward full-game moneyline, spread, and total.',
      'Whole-number spreads (-3, -7) and totals (44) carry non-trivial push mass — use push-adjusted break-even and EV.',
    ],
    blockers: [],
    provenance: { repoRef: 'dvkbets-google', locator: 'src/lib/spec/sportModels.ts:footballMarginPmf' },
  },
  {
    id: 'pack.ncaaf',
    sport: 'ncaaf',
    aliases: ['americanfootball_ncaaf', 'cfb', 'college_football'],
    readiness: 'priceable',
    scoringUnit: 'pts',
    distributionModel: 'discrete_key_number_margin_total',
    keyNumbers: { spread: [3, 7, 6, 10, 14], total: [44, 48, 51, 55, 58] },
    weatherSensitive: true,
    restFatigueVectors: ['bye week', 'short-week Friday/Thursday game', 'altitude / travel'],
    analyticalFraming: [
      'Focus on SP+/PPA efficiency, explosiveness vs havoc rate, QB mobility, and wider college margin variance (sigma ~15.5 pts).',
      'Respect integer key numbers (3, 7, 10, 14) with explicit push mass.',
    ],
    prohibitedJargon: ['xG', 'GSAx', 'bullpen', 'FIP', 'puck line', 'run line'],
    markets: [
      { token: 'moneyline', label: 'Moneyline', wholeNumberLines: false },
      { token: 'spread', label: 'Point spread', wholeNumberLines: true },
      { token: 'total', label: 'Total points', wholeNumberLines: true },
    ],
    voids: ['Game abandoned before completion'],
    settlementNotes: ['College overtime (including 2-pt shootouts) counts toward full-game totals and spreads.'],
    blockers: [],
    provenance: { repoRef: 'dvkbets-google', locator: 'src/lib/spec/sportModels.ts:footballMarginPmf' },
  },
  {
    id: 'pack.nba',
    sport: 'nba',
    aliases: ['basketball_nba'],
    readiness: 'priceable',
    scoringUnit: 'pts',
    distributionModel: 'pace_adjusted_dynamic_variance_ot',
    keyNumbers: { spread: [4, 5, 6, 7], total: [215, 220, 225, 230] },
    weatherSensitive: false,
    restFatigueVectors: ['back-to-back (B2B)', '3-in-4 nights', '4-in-6 road trip', 'Denver/Utah altitude'],
    analyticalFraming: [
      'Focus on pace-adjusted offensive/defensive rating (ORtg/DRtg), eFG%, free-throw rate, turnover differential, and rotation injury availability.',
      'For totals, factor projected possessions, referee foul tendencies, dynamic blowout vs clutch variance, and ~5.8% OT uplift.',
    ],
    prohibitedJargon: ['xG', 'GSAx', 'bullpen', 'FIP', 'EPA/play', 'puck line', 'run line'],
    markets: [
      { token: 'moneyline', label: 'Moneyline', wholeNumberLines: false },
      { token: 'spread', label: 'Point spread', wholeNumberLines: true },
      { token: 'total', label: 'Total points', wholeNumberLines: true },
      { token: 'team_total', label: 'Team total', wholeNumberLines: true },
      { token: 'player_props', label: 'Player props', wholeNumberLines: false },
    ],
    voids: ['Postponed game not played within house window'],
    settlementNotes: [
      'Overtime counts toward full-game moneyline, spread, and total.',
      'First-half (1H) and first-quarter (1Q) derivatives settle strictly on period scores.',
    ],
    blockers: [],
    provenance: { repoRef: 'dvkbets-google', locator: 'src/lib/spec/sportModels.ts:basketballOutcome' },
  },
  {
    id: 'pack.ncaab',
    sport: 'ncaab',
    aliases: ['basketball_ncaab', 'cbb', 'college_basketball'],
    readiness: 'priceable',
    scoringUnit: 'pts',
    distributionModel: 'pace_adjusted_dynamic_variance_ot',
    weatherSensitive: false,
    restFatigueVectors: ['conference tournament consecutive days', 'road-to-road turnaround'],
    analyticalFraming: [
      'Cite KenPom/BartTorvik adjusted tempo, offensive/defensive efficiency, offensive rebounding %, and 3PT rate variance.',
      'Account for 40-minute regulation length and late-game intentional fouling impact on spreads and totals.',
    ],
    prohibitedJargon: ['xG', 'GSAx', 'bullpen', 'FIP', 'EPA/play'],
    markets: [
      { token: 'moneyline', label: 'Moneyline', wholeNumberLines: false },
      { token: 'spread', label: 'Point spread', wholeNumberLines: true },
      { token: 'total', label: 'Total points', wholeNumberLines: true },
    ],
    voids: ['Postponed game'],
    settlementNotes: ['Overtime counts toward full-game markets; 1H markets exclude OT.'],
    blockers: [],
    provenance: { repoRef: 'dvkbets-google', locator: 'src/lib/spec/sportModels.ts:basketballOutcome' },
  },
  {
    id: 'pack.wnba',
    sport: 'wnba',
    aliases: ['basketball_wnba'],
    readiness: 'priceable',
    scoringUnit: 'pts',
    distributionModel: 'pace_adjusted_dynamic_variance_ot',
    weatherSensitive: false,
    restFatigueVectors: ['back-to-back', 'compressed Olympic/Commissioner Cup schedule'],
    analyticalFraming: [
      'Focus on 40-minute pace, net efficiency, paint vs perimeter shot profile, and rotation rest.',
    ],
    prohibitedJargon: ['xG', 'GSAx', 'bullpen', 'FIP', 'EPA/play'],
    markets: [
      { token: 'moneyline', label: 'Moneyline', wholeNumberLines: false },
      { token: 'spread', label: 'Point spread', wholeNumberLines: true },
      { token: 'total', label: 'Total points', wholeNumberLines: true },
    ],
    voids: ['Postponed game'],
    settlementNotes: ['Overtime counts toward full-game markets.'],
    blockers: [],
    provenance: { repoRef: 'dvkbets-google', locator: 'src/lib/spec/sportModels.ts:basketballOutcome' },
  },
  {
    id: 'pack.nhl',
    sport: 'nhl',
    aliases: ['icehockey_nhl', 'hockey'],
    readiness: 'priceable',
    scoringUnit: 'goals',
    distributionModel: 'poisson_skellam_empty_net',
    keyNumbers: { spread: [1.5], total: [5.5, 6, 6.5] },
    weatherSensitive: false,
    restFatigueVectors: ['back-to-back backup goaltender', '3-in-4 road trip'],
    analyticalFraming: [
      'Anchor analysis on 5v5 xGF/60, high-danger chances, confirmed starting goaltender GSAx, and special-teams PP%/PK%.',
      'Explicitly model empty-net goal skew on ±1.5 puck lines and 3v3 OT/shootout resolution on full-game moneylines vs 60-minute regulation.',
    ],
    prohibitedJargon: ['EPA/play', 'bullpen', 'FIP', 'wRC+', 'run line', 'free-throw rate'],
    markets: [
      { token: 'moneyline', label: 'Moneyline (incl. OT/SO)', wholeNumberLines: false },
      { token: 'puck_line', label: 'Puck line (±1.5)', wholeNumberLines: false },
      { token: 'total', label: 'Total goals', wholeNumberLines: true },
      { token: '1x2', label: '60-min regulation 3-way', wholeNumberLines: false },
    ],
    voids: ['Postponed game'],
    settlementNotes: [
      'Shootout winner receives +1 goal for full-game moneyline and total (unless regulation-only is specified).',
      'Puck line ±1.5 reflects empty-net skew when a team leads by 1 late in the 3rd period.',
    ],
    blockers: [],
    provenance: { repoRef: 'dvkbets-google', locator: 'src/lib/spec/sportModels.ts:nhlGoalOutcome' },
  },
  {
    id: 'pack.baseball',
    sport: 'baseball',
    aliases: ['mlb', 'baseball_mlb'],
    readiness: 'priceable',
    scoringUnit: 'runs',
    distributionModel: 'negative_binomial_bottom9_truncation',
    keyNumbers: { spread: [1.5], total: [7.5, 8, 8.5, 9] },
    weatherSensitive: true,
    restFatigueVectors: ['bullpen high-leverage fatigue', 'doubleheader', 'day game after night game', 'travel'],
    analyticalFraming: [
      'Cite starting pitcher FIP/xFIP/K-BB%, lineup wRC+ vs handedness, bullpen leverage/fatigue, park factors, and wind/temperature vectors.',
      'Respect bottom-of-9th home-win truncation on ±1.5 run lines and keep F5 (First 5 Innings) strictly isolated from full-game bullpen markets.',
    ],
    prohibitedJargon: ['xG', 'GSAx', 'EPA/play', 'puck line', 'clean sheet', 'pace rating'],
    markets: [
      { token: 'moneyline', label: 'Moneyline', wholeNumberLines: false },
      { token: 'run_line', label: 'Run line (±1.5)', wholeNumberLines: false },
      { token: 'total', label: 'Total runs', wholeNumberLines: true },
      { token: 'f5', label: 'First five innings', wholeNumberLines: true },
    ],
    voids: ['Postponement', 'Called game before the 5th with the home side behind', 'Listed-pitcher scratch (when listed-pitcher rule applies)'],
    settlementNotes: [
      'Extra innings (with ghost runner) count toward full-game totals and moneylines.',
      'First-five (F5) markets settle strictly on the completed 5th inning regardless of the final score.',
      'A whole-number total (e.g., 8.0, 9.0) pushes on the number; never settle it as a loss.',
    ],
    blockers: ['Listed starting-pitcher confirmation must be verified before full-Kelly sizing.'],
    provenance: { repoRef: 'knowledge/jordantete-oddsharvester', locator: 'fixtures/baseball/mlb/over_under_full_including_ot_all.json' },
  },
  {
    id: 'pack.tennis',
    sport: 'tennis',
    aliases: ['atp', 'wta', 'tennis_atp', 'tennis_wta'],
    readiness: 'evidence-only',
    scoringUnit: 'games',
    distributionModel: 'discrete_set_game_bo3_bo5',
    weatherSensitive: true,
    restFatigueVectors: ['five-set fatigue', 'surface transition (clay/grass/hard)', 'back-to-back matches'],
    analyticalFraming: [
      'Focus on surface-adjusted hold/break %, 1st-serve points won, return points won, and Best-of-3 vs Best-of-5 set structure.',
      'Flag retirement/walkover house-rule exposure explicitly.',
    ],
    prohibitedJargon: ['xG', 'GSAx', 'bullpen', 'EPA/play', 'puck line', 'run line'],
    markets: [
      { token: 'moneyline', label: 'Match winner', wholeNumberLines: false },
      { token: 'asian_handicap', label: 'Game / Set handicap', wholeNumberLines: true },
      { token: 'total', label: 'Total games', wholeNumberLines: true },
    ],
    voids: ['Retirement or walkover before the first ball', 'Walkover any time'],
    settlementNotes: [
      'Retirement voids pre-match bets under one-set/match-completion rules at some books while standing after 1 ball at others — align with houseRules.ts.',
      'Tiebreaks count as 1 game toward the game total.',
    ],
    blockers: ['No live serve/return split feed; game totals remain evidence-only unless surface splits are supplied.'],
    provenance: { repoRef: 'knowledge/jordantete-oddsharvester', locator: 'docs: tennis asian_handicap_games_* tokens' },
  },
  {
    id: 'pack.ufc',
    sport: 'mma',
    aliases: ['ufc', 'mma_mixed_martial_arts', 'combat'],
    readiness: 'evidence-only',
    scoringUnit: 'rounds',
    distributionModel: 'discrete_bimodal_round_hazard',
    weatherSensitive: false,
    restFatigueVectors: ['short-notice replacement', 'weight-cut miss', 'altitude (Salt Lake / Mexico City)'],
    analyticalFraming: [
      'Frame around striking differential, takedown accuracy/defense, finish rate vs decision rate, and discrete 3-round vs 5-round bounds.',
      'Apply Shin de-vigging on wide MMA moneylines to avoid favorite-longshot distortion.',
    ],
    prohibitedJargon: ['xG', 'GSAx', 'bullpen', 'EPA/play', 'puck line', 'run line'],
    markets: [
      { token: 'moneyline', label: 'Moneyline', wholeNumberLines: false },
      { token: 'total', label: 'Total rounds', wholeNumberLines: true },
      { token: 'method', label: 'Method of victory', wholeNumberLines: false },
    ],
    voids: ['Draw', 'No contest', 'Doctor stoppage before the first exchange is scored'],
    settlementNotes: [
      'A draw voids/returns a 2-way moneyline; never settle a decision win on a draw card.',
      'Round totals settle on exact stoppage time (e.g., 2.5 rounds = 2:30 of Round 3).',
    ],
    blockers: ['Weight-cut and short-notice replacement data missing.'],
    provenance: { repoRef: 'knowledge/jordantete-oddsharvester', locator: 'docs: 11 supported sports' },
  },
  {
    id: 'pack.boxing',
    sport: 'boxing',
    aliases: ['boxing_boxing'],
    readiness: 'evidence-only',
    scoringUnit: 'rounds',
    distributionModel: 'discrete_bimodal_round_hazard',
    weatherSensitive: false,
    restFatigueVectors: ['ring rust', 'weight-class jump'],
    analyticalFraming: [
      'Model scheduled 10-round or 12-round discrete decision vs KO/TKO hazard curves and Shin-devigged 3-way/2-way lines.',
    ],
    prohibitedJargon: ['xG', 'GSAx', 'bullpen', 'EPA/play', 'puck line', 'run line'],
    markets: [
      { token: 'moneyline', label: 'Moneyline', wholeNumberLines: false },
      { token: '1x2', label: 'Fight result (incl. Draw)', wholeNumberLines: false },
      { token: 'total', label: 'Total rounds', wholeNumberLines: true },
    ],
    voids: ['No contest'],
    settlementNotes: ['2-way moneyline pushes on a Draw unless 3-way (1x2) is explicitly priced.'],
    blockers: ['Bout-level punch-stat feeds unavailable.'],
    provenance: { repoRef: 'dvkbets-google', locator: 'src/lib/spec/sportModels.ts:combatRoundOutcome' },
  },
  {
    id: 'pack.football',
    sport: 'football',
    aliases: ['soccer', 'epl', 'ucl', 'mls', 'laliga', 'bundesliga', 'seriea', 'ligue1'],
    readiness: 'priceable',
    scoringUnit: 'goals',
    distributionModel: 'dixon_coles_bivariate_poisson',
    keyNumbers: { spread: [-0.5, 0, 0.5], total: [2, 2.25, 2.5, 2.75, 3] },
    weatherSensitive: true,
    restFatigueVectors: ['mid-week Champions League / Europa congestion', 'international break travel', '3 matches in 8 days'],
    analyticalFraming: [
      'Anchor analysis on open-play xG/xGA, set-piece threat, finishing regression, draw-rate inflation (Dixon-Coles low-score correlation), and squad rotation.',
      'Strictly separate 90-minute + stoppage 1x2 (3-way) from draw_no_bet (push-on-draw), asian_handicap (quarter-line split), and to_advance.',
    ],
    prohibitedJargon: ['EPA/play', 'bullpen', 'FIP', 'wRC+', 'puck line', 'run line', 'free-throw rate', '3PT%'],
    markets: [
      { token: '1x2', label: 'Three-way result (90m)', wholeNumberLines: false },
      { token: 'draw_no_bet', label: 'Draw No Bet', wholeNumberLines: true },
      { token: 'total', label: 'Total goals', wholeNumberLines: true },
      { token: 'asian_handicap', label: 'Asian handicap', wholeNumberLines: true },
    ],
    voids: ['Abandonment', 'Reversed decision by the governing body'],
    settlementNotes: [
      '90 minutes + stoppage time only for 1x2, totals, and Asian handicaps (extra time & penalties excluded unless To Advance).',
      'Whole-number goals and handicaps push; quarter lines (±0.25, ±0.75) split 50/50 into half-win / half-loss / half-push.',
      'Provisional results (partial score only) never settle.',
    ],
    blockers: ['Blocked-outcome rows must be dropped before pricing, not after.'],
    provenance: { repoRef: 'knowledge/jordantete-oddsharvester', locator: 'fixtures/football/1x2_market + blocked_outcomes' },
  },
];

export function packForSport(sport: string | null | undefined): DomainPack | null {
  const key = String(sport || '').trim().toLowerCase();
  if (!key) return null;
  const exact = DOMAIN_PACKS.find(
    (pack) => pack.sport === key || (pack.aliases && pack.aliases.includes(key))
  );
  if (exact) return exact;
  if (key.includes('soccer') || key.includes('epl') || key.includes('ucl') || key.includes('mls') || key.includes('liga') || key.includes('serie') || key.includes('bundesliga')) {
    return DOMAIN_PACKS.find((p) => p.sport === 'football') ?? null;
  }
  if (key.includes('mlb') || key.includes('baseball')) return DOMAIN_PACKS.find((p) => p.sport === 'baseball') ?? null;
  if (key.includes('nhl') || key.includes('hockey')) return DOMAIN_PACKS.find((p) => p.sport === 'nhl') ?? null;
  if (key.includes('ncaaf') || key.includes('cfb')) return DOMAIN_PACKS.find((p) => p.sport === 'ncaaf') ?? null;
  if (key.includes('nfl')) return DOMAIN_PACKS.find((p) => p.sport === 'nfl') ?? null;
  if (key.includes('wnba')) return DOMAIN_PACKS.find((p) => p.sport === 'wnba') ?? null;
  if (key.includes('ncaab') || key.includes('cbb')) return DOMAIN_PACKS.find((p) => p.sport === 'ncaab') ?? null;
  if (key.includes('nba') || key.includes('basketball')) return DOMAIN_PACKS.find((p) => p.sport === 'nba') ?? null;
  if (key.includes('ufc') || key.includes('mma')) return DOMAIN_PACKS.find((p) => p.sport === 'mma') ?? null;
  if (key.includes('box')) return DOMAIN_PACKS.find((p) => p.sport === 'boxing') ?? null;
  if (key.includes('tennis') || key.includes('atp') || key.includes('wta')) return DOMAIN_PACKS.find((p) => p.sport === 'tennis') ?? null;
  return null;
}

export function priceableSports(): string[] {
  return DOMAIN_PACKS.filter((pack) => pack.readiness === 'priceable').map((pack) => pack.sport);
}
