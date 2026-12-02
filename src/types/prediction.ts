import type {
  ArbOpportunity,
  BookQuote,
  BookSegmentQuotes,
  CrossVenueMarket,
  FeedTelemetry,
  LiveGameState,
  PlayerPropQuote,
  SharpBenchmark,
} from './sports.ts';

export interface Competitor {
  id?: string | null;
  name: string;
  short?: string | null;
  abbr?: string | null;
  logo?: string | null;
  link?: string | null;
  record?: string | null;
  homeRecord?: string | null;
  roadRecord?: string | null;
  score?: number | null;
  winner?: boolean;
  form?: string[];
}

export interface EventVenue {
  name: string;
  city?: string | null;
  country?: string | null;
  lat?: number | null;
  lon?: number | null;
}

export interface EventStatus {
  state: 'pre' | 'in' | 'post' | string;
  completed: boolean;
  detail: string;
  clock?: string | null;
  period?: number | null;
}

export interface EventOddsPrior {
  provider: string;
  homeMl?: number | null;
  awayMl?: number | null;
  drawMl?: number | null;
  implied?: {
    home: number;
    away: number;
    draw?: number;
    vig: number;
    method?: string;
  } | null;
}

export interface EventOdds {
  provider: string;
  url?: string | null;
  homeMl?: number | null;
  awayMl?: number | null;
  implied?: {
    home: number;
    away: number;
    draw?: number;
    vig: number;
    method?: string;
  } | null;
  drawMl?: number | null;
  incompleteThreeWay?: boolean;
  spread?: number | null;
  spreadHomePrice?: number | null;
  spreadAwayPrice?: number | null;
  total?: number | null;
  overPrice?: number | null;
  underPrice?: number | null;
  homeFav?: boolean;
  source?: string;
  signMismatch?: string | null;
  prior?: EventOddsPrior | null;
}

export interface SignalSampleObj {
  headline?: string;
  url?: string | null;
  source?: string;
  toward?: string;
  effect?: number;
}

export type MarketType =
  | 'moneyline'
  | '1x2'
  | 'draw_no_bet'
  | 'spread'
  | 'asian_handicap'
  | 'puck_line'
  | 'run_line'
  | 'total'
  | 'team_total'
  | 'player_props'
  | 'market'
  | 'forecast';

export type MarketPeriod =
  | 'full_game'
  | '1H'
  | '1Q'
  | '1P'
  | 'F5'
  | 'regulation_90m'
  | 'to_advance';

export type ProvenanceTier =
  | 'live_book'
  | 'recent_snapshot'
  | 'stale_snapshot'
  | 'parity_derived'
  | 'model_only';

export interface SelectedPick {
  market_type: MarketType;
  selection: string;
  period?: MarketPeriod;
  line_value?: number | null;
  selection_side?: string;
  canonical_key?: string;
}

export interface MarketValidationResult {
  passed: boolean;
  flagged_for_review: boolean;
  block_strong_conviction: boolean;
  card_market_type: MarketType;
  bar_market_type: MarketType;
  rationale_market_type: MarketType;
  break_even_prob: number | null;
  reasons: string[];
}

export interface PredictionSignal {
  key: string;
  label: string;
  weight?: number;
  quality?: number;
  prob?: number | null;
  agree: string | null;
  scope?: 'side' | 'total' | 'spread' | 'moneyline' | '1x2' | 'draw_no_bet' | 'asian_handicap' | 'puck_line' | 'run_line' | 'team_total' | 'player_props' | 'market' | 'forecast' | string;
  market_type?: MarketType;
  detail: string;
  samples?: (string | SignalSampleObj)[];
}

export interface MarketScopedMetrics {
  locked?: boolean;
  market_type: MarketType;
  sport_key?: string;
  period?: MarketPeriod;
  canonical_key?: string;
  selection_side?: string;
  selection?: string;
  pick?: string;
  odds?: number | null;
  american?: string | null;
  projected_value?: number | null;
  posted_line?: number | null;
  scoring_unit?: 'pts' | 'goals' | 'runs' | 'games' | 'sets' | 'rounds';
  model_prob?: number;
  three_way_probs?: { home: number; draw: number; away: number } | null;
  can_push?: boolean;
  push_prob?: number;
  half_win_prob?: number;
  half_loss_prob?: number;
  market_devigged_prob?: number | null;
  devig_method?: 'shin' | 'power' | 'multiplicative' | 'additive';
  distribution_model?: string;
  provenance_tier?: ProvenanceTier;
  edge_pct?: number | null;
  edge_pts?: number | null;
  ev_pct?: number | null;
  stake_units?: number;
  confidence?: number;
  band?: 'high' | 'strong' | 'notable' | 'lean' | 'review' | string;
  band_note?: string;
  verdict: 'bet' | 'lean' | 'pass' | string;
  conflicts?: number;
  data_quality?: number;
  signals?: PredictionSignal[];
  rationale?: string[];
  validation?: MarketValidationResult;
}

export type MarketDictionary = Partial<Record<MarketType, MarketScopedMetrics>>;

export interface MarketScopedPayload {
  event_id: string;
  sport_key?: string;
  selected_pick: SelectedPick;
  markets: MarketDictionary;
}

export interface PredictionAlternative {
  market: string;
  pick: string;
  line: number | null;
  price: number | null;
  implied?: number | null;
  ev: number;
}

export interface PredictionDetail {
  market: string;
  pick: string;
  pickName: string;
  line: number | null;
  price: number | null;
  american: string | null;
  prob?: number;
  modelHomeProb?: number;
  impliedProb: number | null;
  edge?: number | null;
  edgePts?: number | null;
  projectedValue?: number | null;
  ev?: number | null;
  confidence: number;
  band: 'high' | 'strong' | 'notable' | 'lean' | 'review' | string;
  bandNote: string;
  verdict: 'bet' | 'lean' | 'pass' | string;
  stakeUnits?: number;
  signals?: PredictionSignal[];
  marketSignals?: string[] | null;
  reasoning?: string[];
  conflicts: number;
  divergencePts?: number | null;
  crossVenuePts?: number | null;
  dataQuality: number;
  modelMargin?: number;
  alternatives?: PredictionAlternative[];
  validation?: MarketValidationResult;
  updated: number;
}

export interface NewsContextItem {
  headline: string;
  description?: string;
  url?: string | null;
  source?: string;
  published?: string;
  tier?: 'aggregate' | string;
}

export interface InjuryContextItem {
  team?: string;
  player?: string | null;
  status?: string | null;
  detail?: string;
}

export interface WeatherContext {
  tempC?: number | null;
  precipMm?: number | null;
  windKph?: number | null;
  code?: number | null;
  source?: string;
  place?: string | null;
}

export interface MarketMetaContext {
  volume24h?: number;
  volume?: number;
  liquidity?: number;
  move24h?: number;
  group?: string | null;
  description?: string;
  resolution?: string | null;
}

export interface IntelContext {
  tags?: string[];
  geos?: string[];
  severity?: number;
  tone?: string;
  score?: number;
}

export interface ProvenanceSource {
  name: string;
  url?: string | null;
  type: string;
}

export interface WorkerVenueQuote {
  venue: string;
  ticker: string;
  home: number;
  away: number;
  spread: number;
}

export interface WorkerDispute {
  source_a: string;
  source_b: string;
  rule_applied: string;
  resolved: boolean;
  detail?: string;
  player?: string;
  at?: string;
}

export type WorkerPropBucketKey =
  | 'attd'
  | 'firstTd'
  | 'lastTd'
  | 'multiTd'
  | 'passYdsAlt'
  | 'recYdsAlt';

export interface WorkerPropRow {
  player: string;
  american: number | null;
  implied: number;
  twoSided: boolean;
  line: number | null;
  book: string;
  marketType: string;
  sgm: boolean;
  team: string | null;
  fair: number | null;
  settlement: 'pending' | 'graded' | 'unresolved' | string;
  result?: 'hit' | 'miss' | 'unresolved' | string;
}

export interface WorkerPropsSettlement {
  state: 'pending' | 'graded' | 'partial' | string;
  authority: string;
  reconcile?: {
    boxscoreTd: number;
    scoringPlayTd: number;
  };
  gradedAt: string | null;
}

export interface WorkerPropsBundle {
  book: string;
  capturedAt: string;
  updated?: string;
  settlement: WorkerPropsSettlement;
  attd: WorkerPropRow[];
  firstTd: WorkerPropRow[];
  lastTd: WorkerPropRow[];
  multiTd: WorkerPropRow[];
  passYdsAlt: WorkerPropRow[];
  recYdsAlt: WorkerPropRow[];
}

export interface WorkerSgpLegResult {
  spec: string;
  family: WorkerPropBucketKey | string;
  player: string;
  playerKey: string;
  team: string | null;
  line: number | null;
  american: number | null;
  decimal: number;
  prob: number;
  fair: boolean;
}

export interface WorkerSgpPrice {
  decimal: number;
  american: number;
  prob: number;
}

export interface WorkerSgpResponse {
  ok: boolean;
  eventId?: string;
  name?: string;
  legs?: WorkerSgpLegResult[];
  independent?: WorkerSgpPrice;
  correlated?: WorkerSgpPrice;
  lift?: number;
  notes?: string[];
  basis?: 'book-fair-decimal' | 'displayed-price' | string;
  problems?: Array<{ leg: string | null; reason: string }>;
  error?: string;
  usage?: string;
}

export interface WorkerReplayRow {
  event: string;
  league: string;
  pick: string;
  prob: number;
  probHome: number;
  confidence: number;
  band: string;
  stakeUnits: number;
  verdict: string;
  actual: string | null;
  hit: boolean | null;
  brier: number | null;
  homeWon: boolean | null;
}

export interface WorkerReplayMetrics {
  n: number;
  graded: number;
  hits: number;
  hitRate: number | null;
  brier: number | null;
  meanConfidence: number | null;
  stakeUnits: number;
  bands: Record<string, { n: number; hitRate: number }>;
  meanProbHome: number | null;
  homeRate: number | null;
}

export interface WorkerReplayResponse {
  ok: boolean;
  fixture?: string;
  capturedAt?: string | null;
  dryRun?: boolean;
  metrics?: WorkerReplayMetrics;
  rows?: WorkerReplayRow[];
  grading?: {
    graded: number;
    kept: number;
    live: number;
    unmatched: number;
    noBoard: number;
  };
  available?: string[];
  error?: string;
  usage?: string;
}

export interface PredictionItem {
  id: string;
  event_id?: string;
  selected_pick?: SelectedPick;
  markets?: MarketDictionary;
  domain: string;
  domainLabel: string;
  sport: string;
  league: string;
  leagueName: string;
  region: string;
  name: string;
  start: string;
  startTs?: number | null;
  neutralSite?: boolean;
  venueName?: string | null;
  venue?: EventVenue | null;
  status: EventStatus;
  home: Competitor;
  away: Competitor;
  odds?: EventOdds | null;
  headline?: string | null;
  context: {
    news: NewsContextItem[];
    injuries: InjuryContextItem[];
    weather?: WeatherContext | null;
    marketMeta?: MarketMetaContext | null;
    intel?: IntelContext | null;
    disputes?: WorkerDispute[];
    venue?: WorkerVenueQuote | null;
  };
  props?: WorkerPropsBundle | null;
  prediction: PredictionDetail;
  sources: ProvenanceSource[];
  updated: string;
  // Additive 8-domain intelligence fields (non-breaking)
  books?: BookQuote[];
  sharpBenchmark?: SharpBenchmark | null;
  liveState?: LiveGameState | null;
  providerProps?: PlayerPropQuote[];
  segments?: BookSegmentQuotes | null;
  arbitrage?: ArbOpportunity[];
  crossVenue?: CrossVenueMarket[];
  telemetry?: FeedTelemetry[];
  /** Post-calibration, post-refusal-gate audit payload attached by server pipeline */
  audit?: PredictionAuditSummary | null;
  /** Tiered monetization & server-side paywall entitlement metadata */
  convictionIndex?: number;
  requiredTier?: ConvictionTier;
  locked?: boolean;
  teaserHook?: string;
  sourceCatalystTags?: string[];
  whyReport?: WhyIntelligenceReport | null;
  meta?: EventResponseMeta;
}

export type ViewerTier = 'anonymous' | 'free' | 'pro' | 'admin';

export interface EventResponseMeta {
  tier: ViewerTier;
  gatedMarkets: boolean;
}

export type ConvictionTier = 'clubhouse' | 'sharp' | 'apex';

export interface WhyIntelligenceReport {
  headline: string;
  convictionIndex: number;
  tier: ConvictionTier;
  matchupSynthesis: string[];
  rlPolicyTrigger: string;
  provenanceChain: string[];
  catalystTags: string[];
}

export interface PredictionAuditSummary {
  auditedStatus: 'qualifies' | 'lean' | 'pass' | 'model_only' | 'suppressed';
  calibratedProb?: number;
  rawProb?: number;
  calibratedEdge?: number | null;
  calibratedEv?: number | null;
  calibratedStakeUnits?: number;
  refusalGates?: string[];
  refusalReasons?: string[];
  isExpiredOrLive?: boolean;
  signMismatchDetail?: string | null;
  dataQuality?: number;
  quoteTimestamp?: string;
}

export interface PredictionsResponse {
  ok: boolean;
  engine?: string;
  generatedAt: string;
  disclaimer?: string;
  count: number;
  domain?: string;
  league?: string | null;
  cached?: boolean;
  stale?: boolean;
  failedDomains?: string[];
  items: PredictionItem[];
}

export interface StreamMover {
  id: string;
  name: string;
  league: string;
  confidence: number;
  pick: string;
  prob: number;
  verdict: string;
  ev?: number | null;
  edge?: number | null;
  market?: string;
  american?: string | null;
  startTs?: number | null;
  auditedStatus?: string;
  refusalGates?: string[];
  isExpiredOrLive?: boolean;
  confidenceDelta?: number;
  probDelta?: number;
}

export interface StreamMoversPayload {
  ts: number;
  stale?: boolean;
  items: StreamMover[];
}

export interface ExplainResponse {
  ok: boolean;
  content?: string;
  error?: string;
  model?: string;
  provider?: string;
  ts?: number;
}

export type SortOption = 'time' | 'confidence' | 'edge' | 'ev';
export type VerdictFilter = '' | 'bet' | 'lean' | 'pass';
export type MarketFilter = '' | 'moneyline' | 'spread' | 'total' | 'market' | 'forecast';
export type NavTab = 'feed' | 'briefing' | 'movers' | 'saved' | 'feeds';

export interface FeedFilters {
  domain: string;
  q: string;
  verdict: VerdictFilter;
  market: MarketFilter;
  minConfidence: number;
  sort: SortOption;
  unreadOnly: boolean;
}

export interface DomainCatalogItem {
  key: string;
  label: string;
  shortLabel: string;
  region: string;
}

export const DOMAIN_CATALOG: DomainCatalogItem[] = [
  { key: 'all', label: 'All Feeds', shortLabel: 'All', region: 'Global' },
  { key: 'nfl', label: 'NFL', shortLabel: 'NFL', region: 'US' },
  { key: 'nba', label: 'NBA', shortLabel: 'NBA', region: 'US' },
  { key: 'soccer', label: 'Soccer', shortLabel: 'Soccer', region: 'World' },
  { key: 'nhl', label: 'NHL', shortLabel: 'NHL', region: 'US' },
  { key: 'mlb', label: 'MLB', shortLabel: 'MLB', region: 'US' },
  { key: 'ncaaf', label: 'College Football', shortLabel: 'NCAAF', region: 'US' },
  { key: 'ncaab', label: 'College Basketball', shortLabel: 'NCAAB', region: 'US' },
  { key: 'wnba', label: 'WNBA', shortLabel: 'WNBA', region: 'US' },
  { key: 'mma', label: 'MMA / UFC', shortLabel: 'UFC', region: 'World' },
  { key: 'tennis', label: 'Tennis', shortLabel: 'Tennis', region: 'World' },
  { key: 'motorsport', label: 'Motorsport', shortLabel: 'F1', region: 'World' },
  { key: 'boxing', label: 'Boxing', shortLabel: 'Boxing', region: 'World' },
  { key: 'cricket', label: 'Cricket', shortLabel: 'Cricket', region: 'World' },
  { key: 'rugby', label: 'Rugby', shortLabel: 'Rugby', region: 'World' },
  { key: 'afl', label: 'Aussie Rules', shortLabel: 'AFL', region: 'Australia' },
  { key: 'markets', label: 'Prediction Markets', shortLabel: 'Markets', region: 'World' },
  { key: 'world', label: 'World Events', shortLabel: 'World', region: 'World' },
];
