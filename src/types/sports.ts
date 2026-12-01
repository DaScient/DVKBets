export type BookKey =
  | 'fanduel'
  | 'draftkings'
  | 'fanatics'
  | 'betmgm'
  | 'caesars'
  | 'pinnacle_mirror'
  | 'sgo_fair'
  | 'prizepicks'
  | 'underdog'
  | 'espn';

export const BOOK_LABELS: Record<BookKey, string> = {
  fanduel: 'FanDuel',
  draftkings: 'DraftKings',
  fanatics: 'Fanatics',
  betmgm: 'BetMGM',
  caesars: 'Caesars',
  pinnacle_mirror: 'Pinnacle Sharp',
  sgo_fair: 'SGO Fair Consensus',
  prizepicks: 'PrizePicks',
  underdog: 'Underdog',
  espn: 'ESPN Scoreboard Consensus',
};

export interface TwoWayPrice {
  homePrice?: number | null;
  awayPrice?: number | null;
  point?: number | null;
  overPrice?: number | null;
  underPrice?: number | null;
}

export interface AltLineQuote {
  point: number;
  sideAPrice: number | null;
  sideBPrice: number | null;
}

export interface BookSegmentQuotes {
  q1?: TwoWayPrice | null;
  h1?: TwoWayPrice | null;
  f5?: TwoWayPrice | null;
  firstScore?: {
    homePrice?: number | null;
    awayPrice?: number | null;
    tdPrice?: number | null;
    fgPrice?: number | null;
  } | null;
  overtime?: {
    yesPrice?: number | null;
    noPrice?: number | null;
  } | null;
}

export interface OpeningLineSnapshot {
  spread?: number | null;
  total?: number | null;
  homeMl?: number | null;
  awayMl?: number | null;
  recordedAt?: number | null;
}

export interface BookQuote {
  book: BookKey;
  providerLabel?: string;
  sourceProvider?: string;
  stale?: boolean;
  ageSeconds?: number | null;
  /** True only when updatedAt comes from a real upstream book timestamp (not synthetic Date.now()). */
  timestampVerified?: boolean;
  moneyline?: {
    homePrice: number | null;
    awayPrice: number | null;
    drawPrice?: number | null;
    marketType?: 'full_game' | '1h' | '1q' | 'f5' | string;
    period?: 'full_game' | '1H' | '1Q' | 'F5' | string;
    participant?: 'all' | 'home' | 'away' | string;
  } | null;
  spread?: {
    homePoint: number | null;
    awayPoint: number | null;
    homePrice: number | null;
    awayPrice: number | null;
    marketType?: 'full_game' | '1h' | '1q' | 'f5' | string;
    period?: 'full_game' | '1H' | '1Q' | 'F5' | string;
    participant?: 'all' | 'home' | 'away' | string;
  } | null;
  total?: {
    point: number | null;
    overPrice: number | null;
    underPrice: number | null;
    marketType?: 'full_game' | 'team_total' | '1h' | '1q' | 'f5' | string;
    period?: 'full_game' | '1H' | '1Q' | 'F5' | string;
    participant?: 'all' | 'home' | 'away' | string;
  } | null;
  altSpreads?: AltLineQuote[];
  altTotals?: AltLineQuote[];
  segments?: BookSegmentQuotes | null;
  openLine?: OpeningLineSnapshot | null;
  updatedAt: number;
}

export interface SharpBenchmark {
  anchorBook: BookKey;
  sourceType: 'pinnacle_mirror' | 'sgo_fair' | 'consensus_devig' | 'single_book';
  /** True ONLY when anchored to Pinnacle or SGO Fair (never soft retail books). */
  verifiedSharp?: boolean;
  devigMethod?: string;
  neutralSite?: boolean;
  homeNoVigProb: number | null;
  awayNoVigProb: number | null;
  vigPct: number | null;
  spreadPoint: number | null;
  totalPoint: number | null;
  /** Vig share of the sharp line — computed with the exact same anchor & de-vig method as homeNoVigProb. */
  lostTruePrice: { trueProbHome: number | null; trueProbAway: number | null; edgeLeftOnTable: number; vig: number } | null;
  updatedAt: number;
}

export interface LiveGameState {
  eventId: string;
  eventName?: string;
  domain?: string;
  league?: string;
  state: 'pre' | 'in' | 'post';
  period: number | null;
  periodLabel?: string;
  clock: string | null;
  homeTeam?: string;
  awayTeam?: string;
  homeScore: number | null;
  awayScore: number | null;
  possessionTeamId: string | null;
  possessionTeamName?: string | null;
  down: number | null;
  distance: number | null;
  yardLine: number | null;
  downDistanceText?: string | null;
  isRedZone: boolean;
  lastPlayText: string | null;
  lastPlayTs: number | null;
  oddsUpdatedAt?: number | null;
  /** oddsUpdatedAt - lastPlayTs (negative means odds feed lags behind latest play-by-play) */
  oddsLatencyMs: number | null;
  staleLiveLine?: boolean;
  /** Fail-closed verification flag: false whenever live odds timestamp or lag is missing/stale. */
  verified?: boolean;
  neutralSite?: boolean;
  venueName?: string | null;
  latencyWarning?: string | null;
  pregameTotal?: number | null;
  pregameSpread?: number | null;
  pregameHomeMl?: number | null;
  pregameAwayMl?: number | null;
  liveTotal?: number | null;
  paceAdjustedTotal?: number | null;
  totalDivergencePts?: number | null;
  totalDivergenceFlag?: boolean;
}

export type PlayerInjuryStatus = 'ACTIVE' | 'PROBABLE' | 'QUESTIONABLE' | 'DOUBTFUL' | 'OUT';

export type PropMarketType =
  | 'passing_yards'
  | 'rushing_yards'
  | 'receiving_yards'
  | 'receptions'
  | 'anytime_td'
  | 'points'
  | 'rebounds'
  | 'assists'
  | 'three_pointers'
  | 'pra'
  | 'points_rebounds'
  | 'points_assists'
  | 'rebounds_assists'
  | 'shots_on_goal'
  | 'strikeouts'
  | 'other';

export interface PropLadderRung {
  threshold: number;
  overPrice: number;
  impliedProb?: number;
  monotonicViolation?: boolean;
}

export interface PlayerPropQuote {
  id?: string;
  eventId?: string;
  eventName?: string;
  domain?: string;
  league?: string;
  playerId: string;
  playerName: string;
  team: string;
  position: string;
  injuryStatus: PlayerInjuryStatus;
  injuryDetail?: string | null;
  marketType: PropMarketType | string;
  line: number;
  overPrice: number | null;
  underPrice: number | null;
  fairOverProb?: number | null;
  fairUnderProb?: number | null;
  edgePct?: number | null;
  ladders: PropLadderRung[];
  seasonAvg: number | null;
  last5Avg: number | null;
  book: BookKey;
  sourceProvider?: string;
  updatedAt: number;
  sourceNote?: string;
}

export interface EvaluatedPlayerProp extends PlayerPropQuote {
  blendedProjection: number | null;
  lineDelta: number | null;
  overNoVigProb: number | null;
  underNoVigProb: number | null;
  voidUsageRisk: boolean;
  weatherRisk: boolean;
  riskFlags: string[];
  ladderAnomalies: string[];
  edgeDirection: 'over' | 'under' | 'neutral';
  isFallbackMainLine?: boolean;
  fallbackNote?: string | null;
}

export interface OfficialPlayerAvailability {
  playerId: string;
  playerName: string;
  team: string;
  league: string;
  domain: string;
  position: string;
  status: 'OUT' | 'DOUBTFUL' | 'QUESTIONABLE' | 'PROBABLE' | 'DAY_TO_DAY' | 'SUSPENDED' | 'AVAILABLE';
  injury: string;
  detail: string;
  updatedAt: number;
  sourceProvider: string;
}

export interface ProviderValueBet {
  id: string;
  eventId: string;
  eventName: string;
  domain: string;
  league: string;
  market: string;
  selection: string;
  book: BookKey;
  bookLabel: string;
  bookOdds: number;
  fairOdds: number | null;
  bookImpliedProb: number;
  fairProb: number;
  edgePct: number;
  expectedValueIndex: number;
  palpRisk: boolean;
  sourceProvider: string;
  isLive?: boolean;
  status?: 'scheduled' | 'in_progress' | 'final';
  startLocal?: string | null;
  updatedAt: number;
  convictionIndex?: number;
  requiredTier?: 'clubhouse' | 'sharp' | 'apex';
  locked?: boolean;
}

export interface GameSegmentEntry {
  id: string;
  eventId: string;
  eventName: string;
  domain: string;
  league: string;
  segment: '1Q' | '1H' | 'F5' | 'First Score' | 'Overtime';
  marketType: 'spread' | 'total' | 'moneyline' | 'yes_no';
  book: BookKey;
  bookLabel: string;
  line: number | null;
  sideALabel: string;
  sideAPrice: number | null;
  sideBLabel: string;
  sideBPrice: number | null;
  fairPriceA?: number | null;
  fairPriceB?: number | null;
  edgePct?: number | null;
  sourceProvider: string;
  updatedAt: number;
}

export interface SgpLegInput {
  label: string;
  odds: number | null;
  marketType?: string;
  side?: 'over' | 'under' | 'home' | 'away' | 'yes' | 'no';
  team?: string;
  playerId?: string;
  playerName?: string;
  injuryStatus?: PlayerInjuryStatus;
  riskFlag?: string;
}

export interface SgpEvaluation {
  legs: Array<{
    label: string;
    odds: number | null;
    decimalOdds?: number | null;
    unpriced?: boolean;
    riskFlag?: string;
  }>;
  uncorrelatedCombinedDecimal: number | null;
  uncorrelatedAmericanOdds: string | null;
  quotedSgpDecimal?: number;
  quotedSgpAmerican?: string | null;
  estimatedTrueJointDecimal: number | null;
  /** Null when suppressed due to unpriced legs. */
  correlationTaxPct: number | null;
  /** Explicitly separates live-quoted book vig from heuristic estimates or suppressed unpriced legs. */
  taxMethod: 'live_book_vig' | 'heuristic_estimate' | 'suppressed_unpriced';
  unpriced?: boolean;
  unpricedLegs?: string[];
  netCorrelation: 'positive' | 'negative' | 'mixed' | 'neutral';
  correlationNotes: string[];
  voidAndWeatherFlags: string[];
}

export interface CrossVenueMarket {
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
  predictionVenueUsed?: 'polymarket' | 'kalshi' | 'both' | 'none';
  divergencePts: number | null;
  liquidityUsd: number;
  arbAvailable: boolean;
  flaggedDivergence: boolean;
  feeStructureNote: string;
  settlementNote: string;
  updatedAt: number;
}

export type TelemetryStatus = 'healthy' | 'degraded' | 'open';

export interface FeedTelemetry {
  source: string;
  key?: string;
  tier: number;
  role?: string;
  status: TelemetryStatus;
  configured: boolean;
  latencyMs: number | null;
  ageMs: number | null;
  isStale: boolean;
  ttlMs?: number;
  calls?: number;
  fails?: number;
  note?: string;
}

export interface JurisdictionRule {
  stateCode: string;
  stateName: string;
  sportsbookLegal: boolean;
  collegePropsAllowed: boolean;
  liveMicroBetsAllowed: boolean;
  sgpAllowed: boolean;
  predictionMarketsNote: string;
  notes: string;
}

export interface ArbOpportunity {
  id: string;
  eventId: string;
  eventName: string;
  domain: string;
  league: string;
  start: string;
  market: 'moneyline' | 'spread' | 'total';
  line: number | null;
  sideALabel: string;
  bookA: BookKey;
  priceA: number;
  decimalA: number;
  sideBLabel: string;
  bookB: BookKey;
  priceB: number;
  decimalB: number;
  impliedSum: number;
  roiPct: number;
  stakeA100: number;
  stakeB100: number;
  expectedProfit100: number;
  palpRisk: boolean;
  staleWarning: boolean;
  maxQuoteAgeMs: number;
  isLive?: boolean;
  status?: 'scheduled' | 'in_progress' | 'final';
  startLocal?: string | null;
  quarantined?: boolean;
  quarantineReason?: string | null;
  updatedAt: number;
}

export interface MiddleOpportunity {
  id: string;
  eventId: string;
  eventName: string;
  domain: string;
  league: string;
  start: string;
  market: 'spread' | 'total';
  sideALabel: string;
  bookA: BookKey;
  lineA: number;
  priceA: number;
  sideBLabel: string;
  bookB: BookKey;
  lineB: number;
  priceB: number;
  gapPoints: number;
  holdCostPct: number;
  stakeA100: number;
  stakeB100: number;
  windowType?: 'double_win' | 'win_push';
  missLossWorst?: number;
  windowNetProfit?: number;
  breakevenWindowProbPct?: number;
  feasibilityScore?: number;
  middleWindowText: string;
}

export interface NearArbOpportunity {
  id: string;
  eventId: string;
  eventName: string;
  domain: string;
  league: string;
  market: 'moneyline' | 'spread' | 'total';
  line: number | null;
  sideALabel: string;
  bookA: BookKey;
  priceA: number;
  sideBLabel: string;
  bookB: BookKey;
  priceB: number;
  impliedSum: number;
  holdPct: number;
  stakeA100: number;
  stakeB100: number;
}

export interface SharpRetailEdge {
  eventId: string;
  eventName: string;
  domain?: string;
  league?: string;
  market: 'moneyline' | 'spread' | 'total';
  sideLabel: string;
  retailBook: BookKey;
  retailPrice: number;
  retailImpliedProb: number;
  sharpAnchorBook: BookKey;
  sharpSourceLabel?: string;
  sharpNoVigProb: number;
  /** retailImpliedProb - sharpNoVigProb (negative means retail price is cheaper / +EV vs sharp) */
  edgeVsSharpPts: number;
  /**
   * How many of `edgeVsSharpPts` are vig rather than belief: the retail pair
   * de-vigged, subtracted from the retail implied prob. A large share means the
   * "edge" is the book's margin, not a mispricing.
   */
  vigComponentPts: number | null;
  openMovement: number | null;
  isLive?: boolean;
  startLocal?: string | null;
}

export interface NewsCatalystAttribution {
  id: string;
  headline: string;
  source: string;
  sourceType: 'official_league' | 'espn' | 'rss_media' | 'intel_worker' | 'social_unconfirmed';
  confirmed: boolean;
  publishedAt: number | null;
  url?: string | null;
  matchedEventId?: string | null;
  matchedEventName?: string | null;
  domain?: string | null;
  lineMoveTs?: number | null;
  reactionSeconds?: number | null;
  catalystCategory: 'injury' | 'weather' | 'lineup' | 'sharp_steam' | 'market_news';
  summary: string;
}

export interface QuarantinedQuoteRecord {
  book: BookKey;
  market: 'moneyline' | 'spread' | 'total';
  homePrice: number | null;
  awayPrice: number | null;
  impliedSum: number | null;
  reason: string;
}

export interface CrossBookEventAnalysis {
  eventId: string;
  eventName: string;
  homeName?: string;
  awayName?: string;
  homeTeamId?: string;
  awayTeamId?: string;
  domain: string;
  league: string;
  start: string;
  startLocal?: string | null;
  status?: 'scheduled' | 'in_progress' | 'final';
  isLive?: boolean;
  neutralSite?: boolean;
  venueName?: string | null;
  books: BookQuote[];
  sharpBenchmark: SharpBenchmark | null;
  arbs: ArbOpportunity[];
  middles: MiddleOpportunity[];
  nearArbs: NearArbOpportunity[];
  sharpEdges: SharpRetailEdge[];
  altLadderFlags: string[];
  quarantinedQuotes?: QuarantinedQuoteRecord[];
  quarantinedArbs?: ArbOpportunity[];
}

export interface ArbBoardResponse {
  ok: boolean;
  generatedAt: string;
  domain: string;
  slateDate: string | null;
  timeZone?: string;
  includeLive?: boolean;
  requestedBooks: BookKey[];
  booksResponded: BookKey[];
  booksUnavailable: Array<{ book: BookKey; reason: string }>;
  totalEventsEvaluated: number;
  arbs: ArbOpportunity[];
  middles: MiddleOpportunity[];
  nearArbs: NearArbOpportunity[];
  sharpEdges: SharpRetailEdge[];
  valueBets?: ProviderValueBet[];
  segments?: GameSegmentEntry[];
  eventBoards: CrossBookEventAnalysis[];
  quarantinedArbs?: ArbOpportunity[];
  quarantinedQuotesCount?: number;
  telemetry: FeedTelemetry[];
  disclaimer: string;
}

export interface LiveEventAnalysisResponse {
  ok: boolean;
  generatedAt: string;
  eventId: string;
  eventName: string;
  domain: string;
  league: string;
  liveState: LiveGameState;
  books: BookQuote[];
  sharpBenchmark: SharpBenchmark | null;
  telemetry: FeedTelemetry[];
  disclaimer: string;
}

export interface PropsBoardResponse {
  ok: boolean;
  generatedAt: string;
  domain: string;
  props: EvaluatedPlayerProp[];
  officialInjuries?: OfficialPlayerAvailability[];
  booksQueried?: string[];
  fallbackUsed?: boolean;
  fallbackNote?: string | null;
  sourceNote: string;
  telemetry: FeedTelemetry[];
  disclaimer: string;
}

export interface FuturesDivergenceResponse {
  ok: boolean;
  generatedAt: string;
  markets: CrossVenueMarket[];
  flaggedCount: number;
  sportsbookFuturesMatched?: number;
  telemetry: FeedTelemetry[];
  disclaimer: string;
}

export interface SegmentsBoardResponse {
  ok: boolean;
  generatedAt: string;
  domain: string;
  segments: GameSegmentEntry[];
  telemetry: FeedTelemetry[];
  disclaimer: string;
}

export interface ValueBetsResponse {
  ok: boolean;
  generatedAt: string;
  domain: string;
  valueBets: ProviderValueBet[];
  sharpEdges: SharpRetailEdge[];
  telemetry: FeedTelemetry[];
  disclaimer: string;
}

export interface TelemetryComplianceResponse {
  ok: boolean;
  generatedAt: string;
  defaultState: string;
  compliance: JurisdictionRule;
  allStates: JurisdictionRule[];
  telemetry: FeedTelemetry[];
  catalysts: NewsCatalystAttribution[];
}
