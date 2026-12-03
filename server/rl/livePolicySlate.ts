import { mapDomainToRlSport } from '../../src/lib/rl/liveClaimAdapter.ts';
import {
  RL_SPORT_KEYS,
  type LivePolicySignalsResponse,
  type LivePolicySlateSignal,
  type RlSportKey,
} from '../../src/lib/rl/types.ts';
import { getAuditedSlate } from '../dvkEngine.ts';
import { registerArenaSlateLoader, rlArenaEngine } from './arenaEngine.ts';

registerArenaSlateLoader(getAuditedSlate);
import { evaluateAuditedRowWithRlPolicy } from './livePolicySignals.ts';

/**
 * Fetches the live audited slate for `sport` (or all RL sports) and evaluates each fixture
 * strictly read-only against the deployed policy registry.
 */
export async function getLivePolicySlateSignals(options: {
  sport?: RlSportKey | 'ALL';
  eventId?: string | null;
  bankroll?: number | null;
  includeShadowWhenUndeployed?: boolean;
  limit?: number;
} = {}): Promise<LivePolicySignalsResponse> {
  rlArenaEngine.syncCheckpointsIfNewerOnDisk();

  const requestedSport: RlSportKey | 'ALL' =
    options.sport && options.sport !== 'ALL' && RL_SPORT_KEYS.includes(options.sport)
      ? options.sport
      : 'ALL';

  const domain = requestedSport === 'ALL' ? 'all' : requestedSport.toLowerCase();
  const slate = await getAuditedSlate({
    domain,
    bankroll: options.bankroll && options.bankroll > 0 ? options.bankroll : undefined,
  });

  const filterEventId = options.eventId?.trim();
  const matchedRows = filterEventId
    ? slate.rows.filter((r) => r.audit.eventId === filterEventId || r.item.id === filterEventId)
    : slate.rows;

  const signals: LivePolicySlateSignal[] = [];
  const runningExposureBySport = new Map<RlSportKey, number>();
  const maxRows = Math.max(1, Math.min(25, options.limit ?? 12));
  const nowMs = Date.now();

  for (const row of matchedRows) {
    const rowSport = mapDomainToRlSport(row.audit.domain || row.item.domain, row.audit.leagueName || row.item.league);
    if (!rowSport) continue;
    if (requestedSport !== 'ALL' && rowSport !== requestedSport) continue;

    const activeExposureFraction = runningExposureBySport.get(rowSport) ?? 0;
    const sig = evaluateAuditedRowWithRlPolicy(row, {
      bankroll: options.bankroll,
      activeExposureFraction,
      includeShadowWhenUndeployed: options.includeShadowWhenUndeployed,
      nowMs,
    });
    if (!sig) continue;
    if (
      sig.verdictStatus !== 'VETOED_BY_GUARDRAIL' &&
      (sig.action === 'BACK' || sig.action === 'LAY_FADE') &&
      sig.stakeFraction > 0
    ) {
      runningExposureBySport.set(sig.sport, activeExposureFraction + sig.stakeFraction);
    }
    signals.push(sig);
    if (signals.length >= maxRows) break;
  }

  const deployedCount = new Set(
    signals.filter((s) => s.deploymentStatus === 'DEPLOYED').map((s) => s.sport),
  ).size;
  const vetoedCount = signals.filter((s) => s.verdictStatus === 'VETOED_BY_GUARDRAIL').length;

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    quoteTimestamp: slate.quoteTimestamp || null,
    sport: requestedSport,
    totalEvaluated: signals.length,
    deployedCount,
    vetoedCount,
    signals,
    note:
      signals.length === 0
        ? `No active RL-supported fixtures matched ${requestedSport} on the current audited slate.`
        : deployedCount > 0
          ? 'Live RL/GBDT policy signals evaluated post-refusal-gate. Guardrail vetoes clamp stake to 0.00u.'
          : options.includeShadowWhenUndeployed
            ? 'Returning read-only unverified shadow signals (no deployed policy on matched sports; provenanceHash is null).'
            : 'Matched sports currently have UNDEPLOYED policy status; promote a Wilcoxon-verified policy inside /members.',
  };
}
