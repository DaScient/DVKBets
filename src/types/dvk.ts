import type { RlPolicySignalSummary } from '../lib/rl/types.ts';
import type { GroundingSource, InsightEngineMode, ProviderRunStatus } from './insights.ts';
import type { ConvictionTier, PredictionItem, WhyIntelligenceReport } from './prediction.ts';

export type MarketSourceType = 'fanduel' | 'espn' | 'polymarket' | null;

export type RefusalGateCode =
  | 'MODEL_ONLY'
  | 'LOW_DATA_QUALITY'
  | 'NO_TOTAL_SIGNALS'
  | 'SIGNAL_CONFLICT'
  | 'NEGATIVE_CALIBRATED_EV'
  | 'BELOW_EDGE_THRESHOLD'
  | 'PALP_OR_MODEL_OUTLIER'
  | 'DEVIG_INVARIANT_VIOLATION'
  | 'MODEL_SPACE_MISMATCH'
  | 'SIGN_MISMATCH'
  | 'LIVE_OR_EXPIRED'
  | 'CONTEXT_FEED_DEGRADED'
  | 'CIRCUIT_OPEN'
  | 'MISSING_PRICE';

export interface DataQualityDiagnostics {
  score: number;
  passesActionableGate: boolean;
  hasSharpReferenceBook: boolean;
  hasCompleteThreeWayOdds: boolean;
  hasTotalsOrSpreadAnchor: boolean;
  hasTeamFormAndProfile: boolean;
  hasLineupOrContext: boolean;
  missingFeatures: string[];
}

export interface SignalAgreementAudit {
  aligned: number;
  conflicts: number;
  totalNonMarket: number;
  netAgreementRatio: number;
  demotedToLean: boolean;
  suppressed: boolean;
}

export interface CalibratedAudit {
  eventId: string;
  eventName: string;
  domain: string;
  leagueName: string;
  start: string;
  startTs: number | null;
  pickLabel: string;
  market: string;
  americanOdds: string | null;
  decimalOdds: number | null;
  marketSource: MarketSourceType;
  marketProviderLabel: string;
  /** Raw model probability from bets_worker.js */
  rawProb: number;
  /** Standalone temperature-calibrated model probability (independent of market blending) */
  temperatureCalibratedProb?: number | null;
  /** Exact n-way (Shin for 3-way/skewed, Power/multiplicative for 2-way) de-vigged implied prob */
  deviggedImpliedProb: number | null;
  /** De-vigging protocol applied ('shin' | 'power' | 'multiplicative' | 'additive' | 'direct') */
  devigMethod?: 'shin' | 'power' | 'multiplicative' | 'additive' | 'direct' | null;
  /** Verified outcome space of the model ('3way_1x2' | '2way' | 'dnb_push' | 'line_distribution' | 'market') */
  modelOutputSpace?: '3way_1x2' | '2way' | 'dnb_push' | 'line_distribution' | 'market';
  /** Full 3-way model probability vector (sums to 1.0) for 1x2 / soccer markets */
  threeWayProbs?: { home: number; draw: number; away: number } | null;
  /** Book overround / vig on the selected market (0.045 = 4.5% vig) */
  marketVig: number | null;
  /** Market-specific blending weight λ (log-odds pooling toward verified market after standalone calibration) */
  shrinkageLambda: number;
  /** Final calibrated & market-blended probability */
  calibratedProb: number;
  /** rawProb - deviggedImpliedProb */
  rawEdge: number | null;
  /** calibratedProb - deviggedImpliedProb */
  calibratedEdge: number | null;
  /** Minimum edge required by §4 (0.025 FanDuel, 0.035 ESPN) */
  edgeThreshold: number;
  /** Worker unshrunk EV */
  rawEv: number | null;
  /** EV computed directly from executable decimal odds on calibratedProb (§6.1) */
  calibratedEv: number | null;
  /** EV_calibrated * dataQuality (§9.1 ranking metric) */
  riskAdjustedEv: number | null;
  /** Strength-of-signal score (NOT a probability, §5.2) */
  confidence: number;
  band: string;
  dataQuality: number;
  dataQualityDiagnostics?: DataQualityDiagnostics | null;
  workerVerdict: string;
  workerStakeUnits: number;
  /** Quarter-Kelly stake computed on calibratedProb, capped at min(worker, kelly, 3) */
  calibratedStakeUnits: number;
  /** Optional dollar stake when user provides bankroll (hard-capped at 2% of bankroll) */
  calibratedStakeDollars: number | null;
  agreement: SignalAgreementAudit;
  /** Final spec-audited status */
  auditedStatus: 'qualifies' | 'lean' | 'pass' | 'model_only' | 'suppressed';
  refusalGates: RefusalGateCode[];
  refusalReasons: string[];
  /** True only for integer spreads/totals; always false for half-point (.5) lines */
  canPush?: boolean;
  /** Push probability for integer spreads/totals or Draw-No-Bet (always 0 on .5 hooks) */
  pushProb?: number;
  /** Push-adjusted break-even win probability = (1 - P_push) / decimalOdds */
  breakEvenProb?: number | null;
  /** Market-scoped deterministic evidence signals supporting the prediction */
  evidenceDrivers?: string[];
  /** True when event is live or inside the 60s pre-game start cutoff */
  isExpiredOrLive?: boolean;
  /** Non-null when consensus moneyline and ingested spread contradict sign */
  signMismatchDetail?: string | null;
  topRisks: string[];
  quoteTimestamp: string;
  requiredTier?: ConvictionTier;
  locked?: boolean;
}

export interface AuditedEventRow {
  item: PredictionItem;
  audit: CalibratedAudit;
}

export type DvkChatMode = InsightEngineMode | 'worker';

export interface WorkerSourceHealth {
  key: string;
  name: string;
  role: string;
  tier: number;
  host?: string;
  state: string;
  calls: number;
  fails: number;
  lastStatus: string | number | null;
  lastLatencyMs: number | null;
}

export interface WorkerSourceRegistryItem {
  id: string;
  name: string;
  role: string;
  tier: number;
  base: string;
  license: string;
  covers: string;
  docs: string;
  health?: WorkerSourceHealth;
}

export interface WorkerSubrequestBudget {
  ceiling: number;
  used: number;
  left: number;
  peak: number;
  exhausted: boolean;
  phase: string | null;
  phaseLeft: number | null;
  requests: number;
  activeRequests: number;
}

export interface WorkerHealthSummary {
  ok: boolean;
  status: string;
  version?: string;
  engine?: string;
  runtime?: 'embedded' | 'remote';
  warmCacheKeys?: number;
  keys?: Record<string, boolean>;
  subrequests?: WorkerSubrequestBudget;
  ts: string;
  domains: number;
  leagues: number;
  fanduelCircuitOpen: boolean;
  espnCircuitOpen: boolean;
  marketCircuitWarning: string | null;
  contextCircuitOpen?: boolean;
  degradedContextFeeds?: string[];
  contextCircuitWarning?: string | null;
  groundingDegraded?: boolean;
  groundingAlert?: string | null;
  sources: WorkerSourceHealth[];
  fallbacks?: Record<string, string[]>;
}

export interface DvkPickCard {
  eventId?: string;
  eventName: string;
  league: string;
  pick: string;
  market: string;
  price: string;
  marketSource: string;
  origin: 'worker' | 'agent_side_prop';
  status: 'actionable' | 'lean' | 'pass' | 'model_only' | 'agent_estimate';
  rawProbPct: number | null;
  calibratedProbPct: number | null;
  impliedProbPct: number | null;
  calibratedEdgePts: number | null;
  calibratedEvPct: number | null;
  confidenceScore: number | null;
  confidenceBand: string | null;
  stakeUnits: number;
  stakeDollars?: number | null;
  breakEvenProbPct?: number | null;
  pushProbPct?: number | null;
  evidenceDrivers?: string[];
  agreementSummary?: string;
  risks: string[];
  rlPolicySignal?: RlPolicySignalSummary | null;
  convictionIndex?: number;
  requiredTier?: ConvictionTier;
  locked?: boolean;
  whyReport?: WhyIntelligenceReport | null;
}

export interface DvkParlaySummary {
  qualified: boolean;
  legCount: number;
  correlationTreatment: string;
  jointProbPct: number | null;
  jointProbNote: string;
  parlayDecimalOdds: number | null;
  parlayAmericanOdds: string | null;
  parlayEvPct: number | null;
  recommendedUnits: number;
  recommendedDollars?: number | null;
  includesAgentSideProp: boolean;
  disclosure: string;
}

export interface DvkProtocolStep {
  step: string;
  detail: string;
  status: 'ok' | 'warn' | 'skipped';
}

export interface DvkChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  status?: 'pending' | 'complete' | 'error';
  jobId?: string | null;
  clientRequestId?: string | null;
  pendingStage?: string | null;
  retryPrompt?: string | null;
  retryDomain?: string | null;
  mode?: DvkChatMode;
  responseMode?: import('./chatbot').ChatResponseMode;
  quoteTimestamp?: string | null;
  picks?: DvkPickCard[];
  parlay?: DvkParlaySummary | null;
  deskCards?: import('./chatbot').DeskStructuredCards | null;
  warnings?: string[];
  protocolSteps?: DvkProtocolStep[];
  toolCalls?: import('./chatbot').AgentToolInvocationSummary[];
  groundingSources?: GroundingSource[];
  deepseekReasoning?: string | null;
  providers?: {
    gemini: ProviderRunStatus;
    deepseek: ProviderRunStatus;
    workerDesk?: ProviderRunStatus;
  };
  error?: string | null;
}

export interface DvkConversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: DvkChatMessage[];
}

export interface DvkChatRequest {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  mode: DvkChatMode;
  domainFocus?: string;
  bankroll?: number | null;
  userState?: string;
  clientTimeZone?: string;
  clientLocalDate?: string;
  clientTzOffsetMin?: number;
  clientRequestId?: string;
}

export interface DvkChatResponse {
  ok: boolean;
  generatedAt: string;
  quoteTimestamp: string | null;
  mode: DvkChatMode;
  responseMode?: import('./chatbot').ChatResponseMode;
  reply: string;
  picks: DvkPickCard[];
  parlay: DvkParlaySummary | null;
  deskCards?: import('./chatbot').DeskStructuredCards | null;
  warnings: string[];
  protocolSteps: DvkProtocolStep[];
  toolCalls?: import('./chatbot').AgentToolInvocationSummary[];
  groundingSources: GroundingSource[];
  deepseekReasoning: string | null;
  health: WorkerHealthSummary | null;
  providers: {
    gemini: ProviderRunStatus;
    deepseek: ProviderRunStatus;
    workerDesk?: ProviderRunStatus;
  };
  disclaimer: string;
  error?: string;
}

export type DvkChatJobStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export interface DvkChatJobSnapshot {
  jobId: string;
  clientRequestId?: string;
  status: DvkChatJobStatus;
  stage: string;
  stageDetail?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
  elapsedMs: number;
  result?: DvkChatResponse | null;
  error?: string | null;
}

export interface AuditedSlateResponse {
  ok: boolean;
  generatedAt: string;
  quoteTimestamp: string;
  domain: string;
  totalFetched: number;
  qualifyingCount: number;
  health: WorkerHealthSummary | null;
  rows: AuditedEventRow[];
  disclaimer: string;
  error?: string;
}

export interface SpecConformanceResponse {
  ok: boolean;
  runAt: string;
  core: { vectors: number; passed: number; failed: number; divergences: number };
  fixture: { vectors: number; passed: number; failed: number };
  parity: Array<{ rule: string; status: string }>;
  provenance: { count: number; byParity: Record<string, number>; missing: string[] };
  failures: Array<{ id: string; rule: string; note: string | null }>;
}
