import type { LivePolicySlateSignal, ReadOnlyPolicyRegistryEntry } from '../lib/rl/types.ts';
import type { DvkChatMode, DvkParlaySummary, DvkPickCard, DvkProtocolStep, WorkerHealthSummary } from './dvk.ts';
import type { GroundingSource, ProviderRunStatus } from './insights.ts';
import type {
  ArbOpportunity,
  BookKey,
  CrossVenueMarket,
  EvaluatedPlayerProp,
  FeedTelemetry,
  GameSegmentEntry,
  JurisdictionRule,
  LiveGameState,
  MiddleOpportunity,
  NearArbOpportunity,
  NewsCatalystAttribution,
  OfficialPlayerAvailability,
  ProviderValueBet,
  SgpEvaluation,
} from './sports.ts';

export type DeskDomain =
  | 'odds_arb'
  | 'live_inplay'
  | 'props_sgp'
  | 'team_segments'
  | 'news_signals'
  | 'futures_crossvenue'
  | 'data_telemetry'
  | 'risk_regulation'
  | 'rl_policy';

export const DESK_DOMAIN_LABELS: Record<DeskDomain, string> = {
  odds_arb: 'Cross-Book Odds & Arb',
  live_inplay: 'Live In-Play & Latency',
  props_sgp: 'Player Props & SGPs',
  team_segments: 'Game Segments (1Q/1H/F5/OT)',
  news_signals: 'News & Injury Attribution',
  futures_crossvenue: 'Futures & Prediction Markets',
  data_telemetry: 'Data Quality & Telemetry',
  risk_regulation: 'Compliance & State Rules',
  rl_policy: 'RL & GBDT Policy Consensus',
};

export type ChatResponseMode =
  | 'small_talk'
  | 'concept_qa'
  | 'targeted_lookup'
  | 'deep_research';

export interface ParsedDeskIntent {
  responseMode: ChatResponseMode;
  needsLiveData: boolean;
  domains: DeskDomain[];
  primaryDomain: DeskDomain | null;
  sportDomain: string;
  slateDate: string | null;
  books: BookKey[];
  player: string | null;
  team: string | null;
  userState: string;
  bankroll: number | null;
  eventId: string | null;
  bypassDirectionalGates: boolean;
  asksLockOrGuarantee: boolean;
  asksParlay: boolean;
  asksSgp: boolean;
  asksMiddles: boolean;
  propMarketHint?: string | null;
}

export interface AgentToolInvocationSummary {
  tool: string;
  args: Record<string, unknown>;
  latencyMs: number;
  summary: string;
}

export interface DeskStructuredCards {
  matchedDomains: DeskDomain[];
  arbs?: ArbOpportunity[];
  middles?: MiddleOpportunity[];
  nearArbs?: NearArbOpportunity[];
  valueBets?: ProviderValueBet[];
  segments?: GameSegmentEntry[];
  booksResponded?: BookKey[];
  booksUnavailable?: Array<{ book: BookKey; reason: string }>;
  liveSnapshots?: LiveGameState[];
  props?: EvaluatedPlayerProp[];
  officialInjuries?: OfficialPlayerAvailability[];
  sgpEvaluation?: SgpEvaluation | null;
  crossVenue?: CrossVenueMarket[];
  catalysts?: NewsCatalystAttribution[];
  telemetry?: FeedTelemetry[];
  compliance?: JurisdictionRule | null;
  rlPolicies?: ReadOnlyPolicyRegistryEntry[];
  rlSignals?: LivePolicySlateSignal[];
}

export interface DeskChatRequest {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  mode?: DvkChatMode;
  domainFocus?: string;
  bankroll?: number | null;
  userState?: string;
  clientTimeZone?: string;
  clientLocalDate?: string;
  clientTzOffsetMin?: number;
}

export interface DeskChatResponse {
  ok: boolean;
  generatedAt: string;
  quoteTimestamp: string | null;
  mode: DvkChatMode;
  responseMode?: ChatResponseMode;
  intent: ParsedDeskIntent;
  reply: string;
  picks: DvkPickCard[];
  parlay: DvkParlaySummary | null;
  deskCards?: DeskStructuredCards | null;
  warnings: string[];
  protocolSteps: DvkProtocolStep[];
  toolCalls?: AgentToolInvocationSummary[];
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
