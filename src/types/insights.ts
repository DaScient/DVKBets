import type { ConvictionTier } from './prediction.ts';

export type InsightEngineMode = 'dual' | 'gemini' | 'deepseek';

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface ProviderRunStatus {
  used: boolean;
  configured: boolean;
  model: string;
  latencyMs?: number;
  error?: string | null;
}

export interface DataTierStatusItem {
  configured: boolean;
  label: string;
  role: string;
}

export interface EngineStatusResponse {
  ok: boolean;
  gemini: {
    configured: boolean;
    model: string;
    role: string;
  };
  deepseek: {
    configured: boolean;
    model: string;
    fallbackModel: string;
    role: string;
  };
  grounding?: {
    open: boolean;
    degradedMode: boolean;
    openUntil: number;
    reason: string | null;
    alert: string | null;
  };
  dataTiers?: {
    oddsApi: DataTierStatusItem;
    sportsGameOdds: DataTierStatusItem;
    getOdds: DataTierStatusItem;
    realtimeSports: DataTierStatusItem;
    propLine: DataTierStatusItem;
  };
}

export interface SlateRecommendation {
  eventId: string;
  eventName: string;
  league: string;
  pick: string;
  action: 'Strong Play' | 'Selective Play' | 'Monitor' | 'Fade Risk';
  suggestedUnits: number;
  maxEntryPrice: string;
  calibratedConfidence: number;
  quantRationale: string;
  liveContext: string;
  invalidationTrigger: string;
}

export interface MoverInsight {
  eventId: string;
  eventName: string;
  classification: 'Sharp Steam' | 'News Driven' | 'Mean Reversion' | 'Noise / Caution';
  summary: string;
}

export interface SlateRiskWarning {
  eventId: string;
  eventName: string;
  warning: string;
}

export interface SlateInsightsResponse {
  ok: boolean;
  generatedAt: string;
  mode: InsightEngineMode;
  domain: string;
  eventsAnalyzed: number;
  moversAnalyzed: number;
  executiveSummary: string;
  marketPulse: string | null;
  recommendations: SlateRecommendation[];
  moverInsights: MoverInsight[];
  riskWarnings: SlateRiskWarning[];
  groundingSources: GroundingSource[];
  deepseekReasoning?: string | null;
  providers: {
    gemini: ProviderRunStatus;
    deepseek: ProviderRunStatus;
  };
  error?: string;
}

export interface EventLiveCatalyst {
  headline: string;
  impact: 'Positive' | 'Neutral' | 'Negative';
  detail: string;
}

export interface EventInsightResponse {
  ok: boolean;
  generatedAt: string;
  mode: InsightEngineMode;
  eventId: string;
  action: 'Strong Play' | 'Selective Play' | 'Wait for Better Line' | 'Pass / Fade';
  headlineVerdict: string;
  calibratedProb: number | null;
  entryGuardrail: string;
  recommendedStake: string;
  sentimentShift: 'Supports Pick' | 'Neutral' | 'Cautionary' | 'Contradicts Pick';
  liveBrief: string | null;
  catalysts: EventLiveCatalyst[];
  edgeAudit: string | null;
  bullCase: string | null;
  bearCase: string | null;
  invalidationTrigger: string | null;
  groundingSources: GroundingSource[];
  deepseekReasoning?: string | null;
  providers: {
    gemini: ProviderRunStatus;
    deepseek: ProviderRunStatus;
  };
  locked?: boolean;
  convictionIndex?: number;
  requiredTier?: ConvictionTier;
  teaserHook?: string;
  error?: string;
}

export interface AskInsightResponse {
  ok: boolean;
  generatedAt: string;
  mode: InsightEngineMode;
  answer: string;
  keyTakeaways: string[];
  referencedEventIds: string[];
  groundingSources: GroundingSource[];
  deepseekReasoning?: string | null;
  providers: {
    gemini: ProviderRunStatus;
    deepseek: ProviderRunStatus;
  };
  error?: string;
}
