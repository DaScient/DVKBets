import type { LivePolicySlateSignal, ReadOnlyPolicyRegistryEntry } from '../lib/rl/types.ts';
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

export type ChatResponseMode =
  | 'small_talk'
  | 'concept_qa'
  | 'targeted_lookup'
  | 'deep_research';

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
