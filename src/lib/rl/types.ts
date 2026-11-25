import type { MarketType } from '../../types/prediction.ts';

export type RlSportKey = 'NBA' | 'NFL' | 'MLB' | 'SOCCER' | 'NHL';

export const RL_SPORT_KEYS: readonly RlSportKey[] = ['NBA', 'NFL', 'MLB', 'SOCCER', 'NHL'] as const;

export type RewardObjectiveId =
  | 'LOG_WEALTH_KELLY'
  | 'CLV_CALIBRATED_ACCURACY'
  | 'INVENTORY_RISK_SHARPE'
  | 'SELECTIVE_PRECISION_EDGE'
  | 'TOP_QUINTILE_DISTILLATION_LOSS';

export type AdaptiveAgentId =
  | 'APEX-KELLY'
  | 'SENTINEL-CLV'
  | 'BAYES-LIVE'
  | 'CITADEL-MM'
  | 'XGB-DISTILL';

export type BaselineAgentId =
  | 'BTF-FAV'
  | 'LINEX-MOMENTUM'
  | 'REP-PUBLIC'
  | 'MC-PRIVILEGED';

export type AgentId = AdaptiveAgentId | BaselineAgentId;

export type ActionSide = 'BACK' | 'LAY_FADE' | 'ABSTAIN';
export type ActionMode = 'moneyline' | 'spread' | 'total' | '1x2' | 'fade_counter';
export type StakeTier = 0 | 0.25 | 0.5 | 0.75 | 1.0;

export interface JointAction {
  side: ActionSide;
  mode: ActionMode;
  stakeTier: StakeTier;
  /** Fraction of bankroll actually wagered after houseRules & Kelly caps (0 for ABSTAIN). */
  stakeFraction: number;
  /** Probability output for Class-1 BACK [0,1]. */
  backProb: number;
  /** Critic / state-value estimate V_theta(s_t) or log-odds margin. */
  valueEstimate: number;
}

export const STATE_FEATURE_NAMES = [
  'devigged_edge',
  'devigged_market_prob',
  'model_calibrated_prob',
  'game_progress',
  'remaining_time_norm',
  'score_margin_norm',
  'rank_velocity',
  'line_steam_pts',
  'crowd_fade_gap',
  'epistemic_uncertainty',
  'calibration_reliability',
  'active_exposure_norm',
  'favorite_longshot_bias',
] as const;

export type StateFeatureName = (typeof STATE_FEATURE_NAMES)[number];

export interface RlStateVector {
  /** Normalized numeric vector aligned with STATE_FEATURE_NAMES (strictly timestamp <= openTs). */
  values: readonly number[];
  named: Record<StateFeatureName, number>;
}

export type ScenarioRegime = 'BALANCED_ECOLOGY' | 'ADVERSARIAL_STEAM_BIAS';

export interface ClaimRecord {
  claimId: string;
  sport: RlSportKey;
  marketType: MarketType;
  isolationKey: string;
  eventId: string;
  eventName: string;
  scenario: ScenarioRegime;
  openTs: number;
  settledTs: number;
  /** Decimal odds available on the primary BACK side at decision timestamp openTs. */
  backDecimalOdds: number;
  /** Decimal odds available on the counter / LAY_FADE side at decision timestamp openTs. */
  layDecimalOdds: number;
  /** Opposite side decimal odds used for exact two-way/three-way de-vigging at openTs. */
  opposingDecimalOdds: number;
  /** Optional third leg (draw) decimal odds for 3-way 1x2 soccer markets. */
  drawDecimalOdds?: number | null;
  /** Model calibrated probability at openTs (no future information). */
  modelProb: number;
  /** Game progress in [0, 1] at decision time (0 = pregame, >0 = in-play). */
  elapsedPct: number;
  /** Home minus away score differential normalized by sport scale at openTs. */
  scoreMargin: number;
  /** Rate of score/rank momentum change per unit time (delta_rank / delta_t). */
  momentumVelocity: number;
  /** Implied probability steam points before openTs (positive = shortening toward BACK side). */
  lineSteamPts: number;
  /** Public crowd share backing the primary side [0, 1] & sample size for fade.ts. */
  crowdBackShare: number;
  crowdSample: number;
  /** Epistemic uncertainty standard deviation of modelProb at openTs. */
  epistemicUncertainty: number;
  /** Historical calibration reliability score in [0, 1] prior to openTs. */
  calibrationReliability: number;
  /** Original DVKBets desk stake units & side at openTs. */
  dvkOriginalSide: ActionSide;
  dvkOriginalUnits: number;
  /** Realized settlement facts — STRICTLY FORBIDDEN during forward policy state extraction. */
  closingDecimalOdds: number;
  /** 1 = primary BACK side won, 0 = counter/LAY_FADE side won (or primary lost), null = push/void. */
  settledOutcome: 0 | 1 | null;
}

export interface TransitionRecord {
  claim: ClaimRecord;
  isolationKey: string;
  state: RlStateVector;
  /** Realized unit return per 1.0 unit risked on BACK (d-1 if win, -1 if loss, 0 if push). */
  backUnitReturn: number;
  /** Realized unit return per 1.0 unit risked on LAY_FADE. */
  layUnitReturn: number;
  /** Best counterfactual decision reward proxy used for top-20% distillation filtering. */
  oracleProfitProxy: number;
  /** Binary target label for top-quintile BACK vs LAY/ABSTAIN supervised GBDT. */
  oracleBackLabel: 0 | 1;
}

export interface ConfusionMetrics {
  tp: number;
  tn: number;
  fp: number;
  fn: number;
  total: number;
  activeTotal: number;
  abstainCount: number;
  abstainRate: number;
  accuracy: number;
  class1Back: {
    precision: number;
    recall: number;
    f1: number;
    support: number;
  };
  class0LayNoBet: {
    precision: number;
    recall: number;
    f1: number;
    support: number;
  };
  class0LayOnly: {
    precision: number;
    recall: number;
    f1: number;
    support: number;
  };
}

export interface KdePoint {
  x: number;
  density: number;
}

export interface KdeSummary {
  n: number;
  mean: number;
  median: number;
  stdDev: number;
  skewness: number;
  excessKurtosis: number;
  jarqueBeraStat: number;
  jarqueBeraPValue: number;
  isNonNormal: boolean;
  points: KdePoint[];
}

export interface WilcoxonComparison {
  baselineId: BaselineAgentId;
  nCandidate: number;
  nBaseline: number;
  uStatistic: number;
  zScore: number;
  pValueOneSided: number;
  significantAt05: boolean;
  significantAt01: boolean;
  medianDelta: number;
}

export interface FeatureImportanceEntry {
  feature: StateFeatureName;
  fScore: number;
  normalizedPct: number;
}

export interface ClaimAuditRow {
  claimId: string;
  eventId: string;
  eventName: string;
  sport: RlSportKey;
  marketType: MarketType;
  openTs: number;
  settledTs: number;
  dvkOriginalSide: ActionSide;
  dvkOriginalUnits: number;
  agentAction: JointAction;
  deviggedProb: number;
  deviggedEdge: number;
  closingDecimalOdds: number;
  clvPct: number;
  settledOutcome: 0 | 1 | null;
  confusionTag: 'TP' | 'TN' | 'FP' | 'FN' | 'ABSTAIN_SKIP' | 'PUSH';
  realizedReward: number;
  netBankrollDelta: number;
  parameterDeltaL2: number;
}

export interface ArenaAgentResult {
  agentId: AgentId;
  isBaseline: boolean;
  sport: RlSportKey;
  rewardObjective: RewardObjectiveId;
  totalTrades: number;
  backCount: number;
  layFadeCount: number;
  abstainCount: number;
  finalBankroll: number;
  netProfitPct: number;
  sharpeRatio: number;
  maxDrawdownPct: number;
  meanClvPct: number;
  brierScore: number;
  ece: number;
  logLoss: number;
  equityCurve: Array<{ step: number; bankroll: number; ts: number }>;
  confusion: ConfusionMetrics;
  kde: KdeSummary;
  wilcoxonVsBaselines: WilcoxonComparison[];
  passesStatGate: boolean;
  worstBaselinePValue: number;
  fScores?: FeatureImportanceEntry[];
  earlyStoppedRound?: number | null;
  validationLogLoss?: number | null;
  parameterVector?: number[];
  lastTdError?: number;
}

export interface HyperparamSweepEntry {
  trialId: number;
  eta: number;
  maxDepth: number;
  colsampleBytree: number;
  gamma: number;
  earlyStoppedRound: number;
  cvLogLoss: number;
  oosNetProfitPct: number;
  class1F1: number;
  worstWilcoxonP: number;
}

export interface PolicyDeploymentRecord {
  sport: RlSportKey;
  isolationKey: string;
  agentId: AdaptiveAgentId;
  rewardObjective: RewardObjectiveId;
  deployedAt: string;
  provenanceHash: string;
  provenanceRuleRefs: string[];
  wilcoxonPValue: number;
  calibrationEce: number;
  class1Precision: number;
  class1Recall: number;
  earlyStoppedRound: number | null;
  netProfitPct: number;
}

export type TelemetryLogStage =
  | 'INGEST'
  | 'STATE'
  | 'REASON'
  | 'GUARDRAIL'
  | 'STAT-GATE'
  | 'DECISION'
  | 'LEARN';

export interface TelemetryFrame {
  id: string;
  ts: number;
  iso: string;
  sport: RlSportKey;
  isolationKey: string;
  agentId: AgentId;
  stage: TelemetryLogStage;
  message: string;
  metrics?: Record<string, number | string | boolean>;
}

export type DataSourceBadge = 'LIVE SETTLED LOGS' | 'BOOTSTRAP CORPUS';

export interface DataProvenanceSummary {
  sourceBadge: DataSourceBadge;
  totalClaims: number;
  liveSettledCount: number;
  workerReplayCount: number;
  bootstrapCount: number;
  detail: string;
}

export interface ArenaSimulationSummary {
  runId: string;
  generatedAt: string;
  sport: RlSportKey;
  scenario: ScenarioRegime;
  rewardObjective: RewardObjectiveId;
  selectedAgentId: AdaptiveAgentId;
  claimCount: number;
  topQuintileCount: number;
  provenance: DataProvenanceSummary;
  agents: ArenaAgentResult[];
  auditRows: ClaimAuditRow[];
  sweepResults: HyperparamSweepEntry[];
  deployedPolicy: PolicyDeploymentRecord | null;
}
