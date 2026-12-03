import { RL_SPORT_KEYS, type RlSportKey } from '../../src/lib/rl/types.ts';
import { refreshLiveSettledClaims, loadLiveSettledClaimsFromDisk } from './claimsSource.ts';
import {
  getRecentDecisions,
  rollbackPolicy,
  getActivePolicy,
  saveGovernanceLog,
  type DecisionLogRecord,
} from './rlDb.ts';
import { rlArenaEngine } from './arenaEngine.ts';

export interface SportDriftStatus {
  sport: RlSportKey;
  activeSha256: string | null;
  activeAgentId: string | null;
  sampleCount: number;
  rollingClvPp: number;
  rollingEce: number;
  cusumScore: number;
  cusumThreshold: number;
  circuitBreakerTripped: boolean;
  driftReason: string | null;
  evaluatedAt: string;
}

const rollingDriftCache = new Map<RlSportKey, SportDriftStatus>();
let daemonTimer: NodeJS.Timeout | null = null;
const DEFAULT_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Computes Expected Calibration Error (ECE) across 10 equal-width bins.
 */
function computeLiveEce(probs: number[], outcomes: number[]): number {
  if (probs.length === 0) return 0;
  const numBins = 10;
  let totalEce = 0;
  const totalCount = probs.length;

  for (let b = 0; b < numBins; b += 1) {
    const low = b / numBins;
    const high = (b + 1) / numBins;
    let binCount = 0;
    let sumConf = 0;
    let sumAcc = 0;

    for (let i = 0; i < probs.length; i += 1) {
      const p = probs[i];
      if (p >= low && (b === numBins - 1 ? p <= high : p < high)) {
        binCount += 1;
        sumConf += p;
        sumAcc += outcomes[i];
      }
    }

    if (binCount > 0) {
      const avgConf = sumConf / binCount;
      const avgAcc = sumAcc / binCount;
      totalEce += (binCount / totalCount) * Math.abs(avgAcc - avgConf);
    }
  }

  return Number(totalEce.toFixed(4));
}

/**
 * Computes Page-Hinkley / CUSUM cumulative score for change-point detection on sequential error.
 */
function computeCusumScore(errors: number[]): { score: number; threshold: number; breached: boolean } {
  if (errors.length < 10) {
    return { score: 0, threshold: 2.5, breached: false };
  }

  const mean = errors.reduce((acc, v) => acc + v, 0) / errors.length;
  const variance =
    errors.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (errors.length - 1 || 1);
  const std = Math.sqrt(Math.max(1e-6, variance));

  // Detect downward drift in PnL/accuracy (higher positive cumulative negative surprise)
  let maxCusum = 0;
  let currentSum = 0;
  const delta = 0.5 * std; // allowance

  for (const err of errors) {
    currentSum = Math.max(0, currentSum + (err - mean - delta));
    if (currentSum > maxCusum) {
      maxCusum = currentSum;
    }
  }

  const normalizedScore = Number((maxCusum / std).toFixed(2));
  const threshold = 2.5; // 2.5-sigma control limit
  return {
    score: normalizedScore,
    threshold,
    breached: normalizedScore >= threshold,
  };
}

/**
 * Evaluates live drift metrics for a single sport and triggers circuit-breaker rollback on breach.
 */
export async function evaluateSportDrift(
  sport: RlSportKey,
  nowMs = Date.now()
): Promise<SportDriftStatus> {
  const active = getActivePolicy(sport);
  const decisions = getRecentDecisions(100, sport);
  const settledClaims = loadLiveSettledClaimsFromDisk(sport);
  const settledMap = new Map<string, (typeof settledClaims)[0]>();
  for (const c of settledClaims) {
    settledMap.set(c.eventId, c);
  }

  const matchedPairs: Array<{
    decision: DecisionLogRecord;
    outcome: 0 | 1;
    realizedUnitPnl: number;
    closingDevigProb: number;
  }> = [];

  for (const d of decisions) {
    const settled = settledMap.get(d.eventId);
    if (settled && settled.settledOutcome !== null) {
      const closingDevig = settled.closingDecimalOdds > 1 ? Number((1 / settled.closingDecimalOdds).toFixed(4)) : 0.5;
      const realizedUnitPnl =
        settled.settledOutcome === 1
          ? Number((settled.backDecimalOdds - 1).toFixed(4))
          : -1;
      matchedPairs.push({
        decision: d,
        outcome: settled.settledOutcome,
        realizedUnitPnl,
        closingDevigProb: closingDevig,
      });
    }
  }

  // 1. Rolling 50-trade mean CLV (in pp)
  const windowPairs = matchedPairs.slice(0, 50);
  let rollingClvPp = 0;
  if (windowPairs.length > 0) {
    const clvSum = windowPairs.reduce((sum, p) => {
      const openProb = p.decision.sharpAnchorProb || 0.5;
      // Closing beat in probability space (pp)
      return sum + (p.closingDevigProb - openProb) * 100;
    }, 0);
    rollingClvPp = Number((clvSum / windowPairs.length).toFixed(2));
  }

  // 2. Rolling ECE
  const probs = windowPairs.map((p) => p.decision.actionProbs.back || 0.5);
  const outcomes = windowPairs.map((p) => p.outcome);
  const rollingEce = computeLiveEce(probs, outcomes);

  // 3. CUSUM Drawdown / Error Deviation
  const errors = windowPairs.map((p) => p.decision.actionProbs.back - p.outcome);
  const cusum = computeCusumScore(errors);

  // Guardrail Evaluation:
  // Breach conditions:
  //  - Rolling 50-trade mean CLV drops below -0.75 pp
  //  - Live ECE exceeds 0.14
  //  - CUSUM breaches 2.5-sigma control limit
  let circuitBreakerTripped = false;
  let driftReason: string | null = null;

  if (windowPairs.length >= 25 && active) {
    if (rollingClvPp < -0.75) {
      circuitBreakerTripped = true;
      driftReason = `Rolling CLV dropped to ${rollingClvPp} pp (threshold: -0.75 pp)`;
    } else if (rollingEce > 0.14) {
      circuitBreakerTripped = true;
      driftReason = `Live ECE degraded to ${rollingEce} (threshold: 0.14)`;
    } else if (cusum.breached) {
      circuitBreakerTripped = true;
      driftReason = `CUSUM error deviation breached control limit (${cusum.score} >= ${cusum.threshold})`;
    }
  }

  // Auto-Rollback Breaker: Trigger automatic rollback on guardrail breach
  if (circuitBreakerTripped && active) {
    const rollbackRes = rollbackPolicy(sport);
    saveGovernanceLog({
      sport,
      eventType: 'AUTO-ROLLBACK',
      summary: `[AUTO-ROLLBACK] Tripped circuit breaker for ${sport} (${driftReason}). Reverted active checkpoint from ${active.sha256.slice(0, 10)} to ${rollbackRes.rolledBackTo?.slice(0, 10) ?? 'prior archived'}.`,
      details: {
        sport,
        driftReason,
        rollingClvPp,
        rollingEce,
        cusumScore: cusum.score,
        revertedFrom: active.sha256,
        rolledBackTo: rollbackRes.rolledBackTo ?? null,
      },
    });

    rlArenaEngine.emitFrameRaw({
      id: `rlf_rollback_${nowMs}`,
      ts: nowMs,
      iso: new Date(nowMs).toISOString(),
      sport,
      isolationKey: `${sport}::CIRCUIT_BREAKER`,
      agentId: active.agentId as any,
      stage: 'GUARDRAIL',
      message: `[AUTO-ROLLBACK] Tripped circuit breaker for ${sport} (${driftReason}). Reverted active checkpoint from ${active.sha256.slice(0, 10)} to ${rollbackRes.rolledBackTo?.slice(0, 10) ?? 'prior archived'}.`,
      metrics: {
        rollingClvPp,
        rollingEce,
        cusumScore: cusum.score,
        rolledBackTo: rollbackRes.rolledBackTo ?? 'unknown',
      },
    });
  }

  const status: SportDriftStatus = {
    sport,
    activeSha256: active?.sha256 ?? null,
    activeAgentId: active?.agentId ?? null,
    sampleCount: windowPairs.length,
    rollingClvPp,
    rollingEce,
    cusumScore: cusum.score,
    cusumThreshold: cusum.threshold,
    circuitBreakerTripped,
    driftReason,
    evaluatedAt: new Date(nowMs).toISOString(),
  };

  rollingDriftCache.set(sport, status);
  return status;
}

/**
 * Runs a complete evaluation cycle across all supported sports.
 */
export async function runEvaluationCycle(nowMs = Date.now()): Promise<Record<RlSportKey, SportDriftStatus>> {
  // Harvest newly finished ESPN/scoreboard games
  try {
    await refreshLiveSettledClaims();
  } catch (err) {
    console.warn('[evaluatorDaemon] Settlement harvest failed:', err instanceof Error ? err.message : err);
  }

  const results = {} as Record<RlSportKey, SportDriftStatus>;
  for (const sport of RL_SPORT_KEYS) {
    results[sport] = await evaluateSportDrift(sport, nowMs);
  }
  return results;
}

/**
 * Returns current cached drift status for a sport.
 */
export function getSportDriftStatus(sport: RlSportKey): SportDriftStatus | null {
  return rollingDriftCache.get(sport) ?? null;
}

/**
 * Starts the periodic 15-minute background evaluator and drift daemon.
 */
export function startEvaluatorDaemon(intervalMs = DEFAULT_INTERVAL_MS): void {
  if (daemonTimer) return;
  void runEvaluationCycle().catch(() => {});
  daemonTimer = setInterval(() => {
    void runEvaluationCycle().catch(() => {});
  }, intervalMs);
  // Ensure background interval doesn't hold open process during CLI tasks or tests
  daemonTimer.unref();
}

/**
 * Stops the periodic evaluator daemon.
 */
export function stopEvaluatorDaemon(): void {
  if (daemonTimer) {
    clearInterval(daemonTimer);
    daemonTimer = null;
  }
}
