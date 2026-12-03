import type { AuditedEventRow } from '../../src/types/dvk.ts';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { brierScore, logLoss as specLogLoss, reportCalibration } from '../../src/lib/spec/calibration.ts';
import { clampDecimal } from '../../src/lib/spec/oddsMath.ts';
import { normalizeIngestedMarketType } from '../../src/lib/marketIsolation.ts';
import {
  buildLiveClaimFromAuditedRow,
  HARD_SAFETY_REFUSAL_GATES,
  partitionRlRefusalGates,
} from '../../src/lib/rl/liveClaimAdapter.ts';

export { HARD_SAFETY_REFUSAL_GATES };
import {
  DEFAULT_GBDT_PARAMS,
  trainGbdtEnsemble,
  type TrainedGbdtEnsemble,
} from '../../src/lib/rl/gbdt.ts';
import {
  ADAPTIVE_AGENTS,
  BASELINE_AGENTS,
  createInitialAgentState,
  hydratePolicyState,
  selectPolicyAction,
  trainInitialGbdtForAgent,
  updatePolicyFromSettlement,
  type AgentPolicyState,
} from '../../src/lib/rl/personas.ts';
import {
  assertZeroLookaheadSplit,
  buildIsolationPartitionKey,
  computeConcurrentExposureFraction,
  extractStateAtOpen,
  purgeOverlappingSettlements,
  SportIsolatedReplayBuffer,
} from '../../src/lib/rl/replayBuffer.ts';
import { computePostCloseClvPct, computeRealizedUnitReturn } from '../../src/lib/rl/rewards.ts';
import {
  aggregateSlateBlocks,
  computeConfusionMetrics,
  computePnlKde,
  evaluatePromotionGate,
  stampPolicyProvenance,
  wilcoxonMannWhitneyOneSided,
} from '../../src/lib/rl/statsGate.ts';
import {
  RL_SPORT_KEYS,
  type AdaptiveAgentId,
  type AgentId,
  type ArenaSimulationSummary,
  type ArenaAgentResult,
  type BaselineAgentId,
  type ClaimAuditRow,
  type ClaimRecord,
  type FeatureImportanceEntry,
  type HyperparamSweepEntry,
  type JointAction,
  type PolicyDeploymentRecord,
  type RewardObjectiveId,
  type RlSportKey,
  type RlStateVector,
  type ScenarioRegime,
  type TelemetryFrame,
  type TelemetryLogStage,
  type TransitionRecord,
} from '../../src/lib/rl/types.ts';
import { resolveSportClaimsWithProvenance } from './claimsSource.ts';
import { savePolicyCheckpoint, getActivePolicy, saveTunedHpoConfig, loadTunedHpoConfig } from './rlDb.ts';

const INITIAL_BANKROLL = 10_000;
const MAX_CLI_HISTORY = 240;

interface PersistedCheckpointPayload {
  version: 1;
  updatedAt: string;
  deployedPolicies: Partial<Record<RlSportKey, PolicyDeploymentRecord>>;
  learnedPolicies: Record<string, AgentPolicyState>;
}

function resolveCheckpointsPath(): string {
  const dir = path.resolve(process.env.DVK_RL_DATA_DIR?.trim() || path.join(process.cwd(), '.data'));
  return path.join(dir, 'rl-checkpoints.json');
}

interface CachedArenaEntry {
  summary: ArenaSimulationSummary;
  auditRowsByAgent: Map<AgentId, ClaimAuditRow[]>;
}

interface PendingSettlementItem {
  stepIdx: number;
  transition: TransitionRecord;
  stateAtDecision: RlStateVector;
  action: JointAction;
  openBankroll: number;
  activeExpAtOpen: number;
  settledTs: number;
  unitReturn: number;
  clvPct: number;
}

export class RlArenaEngine {
  private readonly emitter = new EventEmitter();
  private readonly cliHistory: TelemetryFrame[] = [];
  private readonly deployedPolicies = new Map<RlSportKey, PolicyDeploymentRecord>();
  private readonly learnedPolicies = new Map<string, AgentPolicyState>();
  private readonly cachedSummaries = new Map<string, CachedArenaEntry>();
  private frameCounter = 0;
  private lastCheckpointsMtimeMs = 0;
  private lastCheckpointsPath = '';

  constructor() {
    this.emitter.setMaxListeners(50);
    this.reloadCheckpointsFromDisk();
  }

  private learnedKey(sport: RlSportKey, agentId: AdaptiveAgentId): string {
    return `${sport}::${agentId}`;
  }

  syncCheckpointsIfNewerOnDisk(): void {
    const filePath = resolveCheckpointsPath();
    if (!fs.existsSync(filePath)) {
      if (this.lastCheckpointsMtimeMs !== 0 || filePath !== this.lastCheckpointsPath) {
        this.deployedPolicies.clear();
        this.learnedPolicies.clear();
        this.lastCheckpointsMtimeMs = 0;
      }
      this.lastCheckpointsPath = filePath;
      return;
    }
    try {
      const stat = fs.statSync(filePath);
      if (filePath !== this.lastCheckpointsPath || stat.mtimeMs > this.lastCheckpointsMtimeMs) {
        this.reloadCheckpointsFromDisk();
      }
    } catch {
      // ignore stat race
    }
  }

  reloadCheckpointsFromDisk(): void {
    this.deployedPolicies.clear();
    this.learnedPolicies.clear();
    const filePath = resolveCheckpointsPath();
    this.lastCheckpointsPath = filePath;
    if (!fs.existsSync(filePath)) {
      this.lastCheckpointsMtimeMs = 0;
      return;
    }
    try {
      const stat = fs.statSync(filePath);
      this.lastCheckpointsMtimeMs = stat.mtimeMs;
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedCheckpointPayload>;
      if (parsed.deployedPolicies && typeof parsed.deployedPolicies === 'object') {
        for (const sport of RL_SPORT_KEYS) {
          const rec = parsed.deployedPolicies[sport];
          if (rec && typeof rec.provenanceHash === 'string' && typeof rec.agentId === 'string') {
            this.deployedPolicies.set(sport, rec);
          }
        }
      }
      if (parsed.learnedPolicies && typeof parsed.learnedPolicies === 'object') {
        for (const [k, state] of Object.entries(parsed.learnedPolicies)) {
          if (state && typeof state.agentId === 'string' && Array.isArray(state.actorWeights)) {
            this.learnedPolicies.set(k, hydratePolicyState(state));
          }
        }
      }
    } catch (err) {
      console.warn(
        '[rlArenaEngine] Failed to reload checkpoints from disk:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  private persistCheckpointsToDisk(): void {
    const filePath = resolveCheckpointsPath();
    const dir = path.dirname(filePath);
    const deployedObj: Partial<Record<RlSportKey, PolicyDeploymentRecord>> = {};
    for (const [sport, rec] of this.deployedPolicies.entries()) {
      deployedObj[sport] = rec;
    }
    const learnedObj: Record<string, AgentPolicyState> = {};
    for (const [key, state] of this.learnedPolicies.entries()) {
      learnedObj[key] = state;
    }
    const payload: PersistedCheckpointPayload = {
      version: 1,
      updatedAt: new Date().toISOString(),
      deployedPolicies: deployedObj,
      learnedPolicies: learnedObj,
    };
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
      try {
        this.lastCheckpointsPath = filePath;
        this.lastCheckpointsMtimeMs = fs.statSync(filePath).mtimeMs;
      } catch {
        // ignore stat failure after write
      }
    } catch (err) {
      console.warn(
        '[rlArenaEngine] Failed to persist checkpoints to disk:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  getLearnedPolicyCheckpoint(sport: RlSportKey, agentId: AdaptiveAgentId): AgentPolicyState | null {
    return this.learnedPolicies.get(this.learnedKey(sport, agentId)) ?? null;
  }

  getTopFeatureSplits(sport: RlSportKey, agentId: AdaptiveAgentId, limit = 5): FeatureImportanceEntry[] {
    const learned = this.getLearnedPolicyCheckpoint(sport, agentId);
    if (learned?.gbdtEnsemble?.fScores && learned.gbdtEnsemble.fScores.length > 0) {
      return learned.gbdtEnsemble.fScores.slice(0, limit);
    }
    for (const entry of this.cachedSummaries.values()) {
      if (entry.summary.sport !== sport) continue;
      const agent = entry.summary.agents.find((a) => a.agentId === agentId);
      if (agent?.fScores && agent.fScores.length > 0) {
        return agent.fScores.slice(0, limit);
      }
    }
    return [];
  }

  private emitFrame(input: {
    sport: RlSportKey;
    isolationKey: string;
    agentId: AgentId;
    stage: TelemetryLogStage;
    message: string;
    metrics?: Record<string, number | string | boolean>;
  }): TelemetryFrame {
    this.frameCounter += 1;
    const now = Date.now();
    const frame: TelemetryFrame = {
      id: `rlf_${now}_${this.frameCounter}`,
      ts: now,
      iso: new Date(now).toISOString(),
      sport: input.sport,
      isolationKey: input.isolationKey,
      agentId: input.agentId,
      stage: input.stage,
      message: input.message,
      metrics: input.metrics,
    };
    this.cliHistory.push(frame);
    if (this.cliHistory.length > MAX_CLI_HISTORY) {
      this.cliHistory.splice(0, this.cliHistory.length - MAX_CLI_HISTORY);
    }
    this.emitter.emit('frame', frame);
    return frame;
  }

  subscribe(listener: (frame: TelemetryFrame) => void): () => void {
    this.emitter.on('frame', listener);
    return () => {
      this.emitter.off('frame', listener);
    };
  }

  getRecentFrames(limit = 80): TelemetryFrame[] {
    return this.cliHistory.slice(-Math.max(1, Math.min(200, limit)));
  }

  getDeployedPolicy(sport: RlSportKey): PolicyDeploymentRecord | null {
    return this.deployedPolicies.get(sport) ?? null;
  }

  cacheKey(
    sport: RlSportKey,
    scenario: ScenarioRegime,
    rewardObjective: RewardObjectiveId,
  ): string {
    return `${sport}::${scenario}::${rewardObjective}`;
  }

  emitFrameRaw(frame: TelemetryFrame): void {
    this.cliHistory.push(frame);
    if (this.cliHistory.length > MAX_CLI_HISTORY) {
      this.cliHistory.splice(0, this.cliHistory.length - MAX_CLI_HISTORY);
    }
    this.emitter.emit('frame', frame);
  }

  /**
   * Executes a full deterministic walk-forward simulation over sport-isolated
   * historical claims:
   *  - Warmup slice (first 30%) fits GBDT top-20% distillation + early-stopping validation slice (next 15%)
   *  - Strictly out-of-sample chronological walk-forward (final 55%) compares all 5 adaptive agents & 4 BBE baselines
   */

  async runArenaSimulation(options: {
    sport?: RlSportKey;
    scenario?: ScenarioRegime;
    rewardObjective?: RewardObjectiveId;
    selectedAgentId?: AdaptiveAgentId;
    runSweep?: boolean;
    emitTelemetry?: boolean;
  } = {}): Promise<ArenaSimulationSummary> {
    try {
      const { runArenaSimulationOffThread } = await import('./workerPool.ts');
      const { summary, learnedPolicies, auditRowsByAgent } = await runArenaSimulationOffThread({
        ...options,
        onTelemetry: (frame: TelemetryFrame) => this.emitFrameRaw(frame),
      });

      // Apply learned policies to main thread memory
      for (const [key, state] of Object.entries(learnedPolicies)) {
        this.learnedPolicies.set(key, state as any);
      }

      const key = this.cacheKey(
        options.sport ?? 'NBA',
        options.scenario ?? 'BALANCED_ECOLOGY',
        options.rewardObjective ?? 'LOG_WEALTH_KELLY',
      );

      const auditMap = new Map<AgentId, ClaimAuditRow[]>();
      if (auditRowsByAgent && typeof auditRowsByAgent === 'object') {
        for (const [agentId, rows] of Object.entries(auditRowsByAgent)) {
          auditMap.set(agentId as AgentId, rows as ClaimAuditRow[]);
        }
      }

      this.cachedSummaries.set(key, { summary, auditRowsByAgent: auditMap });
      this.persistCheckpointsToDisk();
      return summary;
    } catch {
      // Graceful fallback to synchronous execution
      return this.runArenaSimulationSync(options);
    }
  }

  runArenaSimulationSync(options: {
    sport?: RlSportKey;
    scenario?: ScenarioRegime;
    rewardObjective?: RewardObjectiveId;
    selectedAgentId?: AdaptiveAgentId;
    runSweep?: boolean;
    emitTelemetry?: boolean;
  } = {}): ArenaSimulationSummary {
    const sport: RlSportKey = options.sport ?? 'NBA';
    const scenario: ScenarioRegime = options.scenario ?? 'BALANCED_ECOLOGY';
    const rewardObjective: RewardObjectiveId = options.rewardObjective ?? 'LOG_WEALTH_KELLY';
    const selectedAgentId: AdaptiveAgentId = options.selectedAgentId ?? 'XGB-DISTILL';
    const emitTelemetry = options.emitTelemetry !== false;

    const { claims, provenance } = resolveSportClaimsWithProvenance(sport, scenario, 800);
    const buffer = new SportIsolatedReplayBuffer();
    buffer.ingest(claims);

    const transitions = buffer.getSportTransitions(sport);
    const trainEnd = Math.floor(transitions.length * 0.35);
    const valEnd = Math.floor(transitions.length * 0.5);

    const rawTrain = transitions.slice(0, trainEnd);
    const rawVal = transitions.slice(trainEnd, valEnd);
    const oosSlice = transitions.slice(valEnd);

    const { purgedPrior: trainAfterVal } = purgeOverlappingSettlements(rawTrain, rawVal);
    const { purgedPrior: trainSlice } = purgeOverlappingSettlements(trainAfterVal, oosSlice);
    const { purgedPrior: valSlice } = purgeOverlappingSettlements(rawVal, oosSlice);

    if (
      !assertZeroLookaheadSplit(trainSlice, valSlice) ||
      !assertZeroLookaheadSplit(valSlice, oosSlice) ||
      !assertZeroLookaheadSplit(trainSlice, oosSlice)
    ) {
      throw new Error(`Temporal lookahead leakage detected in ${sport} walk-forward split.`);
    }

    const topQuintileTrain = buffer.extractTopQuintileTrajectories(trainSlice, 0.2);

    if (emitTelemetry) {
      this.emitFrame({
        sport,
        isolationKey: `${sport}::ALL_MARKETS`,
        agentId: selectedAgentId,
        stage: 'INGEST',
        message: `Loaded ${transitions.length} chronological ${sport} transitions (${provenance.sourceBadge}; ${provenance.liveSettledCount} live + ${provenance.workerReplayCount} worker + ${provenance.bootstrapCount} bootstrap); isolated ${topQuintileTrain.length} top-20% exemplars (purged ${rawTrain.length - trainSlice.length + (rawVal.length - valSlice.length)} overlapping slates).`,
        metrics: {
          source: provenance.sourceBadge,
          total: transitions.length,
          train: trainSlice.length,
          val: valSlice.length,
          oos: oosSlice.length,
          top20Count: topQuintileTrain.length,
        },
      });
    }

    const sweepResults = options.runSweep
      ? this.runHyperparamSweepInternal(sport, scenario, rewardObjective, topQuintileTrain, valSlice, oosSlice)
      : (this.cachedSummaries.get(this.cacheKey(sport, scenario, rewardObjective))?.summary.sweepResults ?? []);

    // Train initial XGB-DISTILL ensemble with CLV/regret-weighted transitions and persistent tuned HPO parameters
    const tunedHpo = loadTunedHpoConfig(sport) ?? {};
    const trainTransitionsForGbdt = provenance.liveSettledCount > 0
      ? buffer.extractRegretWeightedTrajectories(trainSlice)
      : topQuintileTrain;
    const initialGbdt: TrainedGbdtEnsemble = trainInitialGbdtForAgent(
      trainTransitionsForGbdt,
      valSlice,
      { seed: 20261124, ...tunedHpo }
    );

    if (emitTelemetry) {
      const topFeat = initialGbdt.fScores[0];
      this.emitFrame({
        sport,
        isolationKey: `${sport}::GBDT`,
        agentId: 'XGB-DISTILL',
        stage: 'LEARN',
        message: `XGB-DISTILL early-stopped at round ${initialGbdt.earlyStoppedRound} (val LogLoss=${initialGbdt.bestValidationLogLoss.toFixed(4)}; top F-score=${topFeat?.feature ?? 'n/a'}:${topFeat?.fScore ?? 0}).`,
        metrics: {
          earlyStopRound: initialGbdt.earlyStoppedRound,
          valLogLoss: initialGbdt.bestValidationLogLoss,
          topFeature: topFeat?.feature ?? 'none',
          topFScore: topFeat?.fScore ?? 0,
        },
      });
    }

    const allIds: AgentId[] = [
      ...ADAPTIVE_AGENTS.map((a) => a.id),
      ...BASELINE_AGENTS.map((b) => b.id),
    ];

    const perAgentReturns = new Map<AgentId, number[]>();
    const perAgentResults: ArenaAgentResult[] = [];
    const auditRowsByAgent = new Map<AgentId, ClaimAuditRow[]>();

    for (const agentId of allIds) {
      let policy: AgentPolicyState = createInitialAgentState(agentId, sport);
      if (agentId === 'XGB-DISTILL') {
        policy = { ...policy, gbdtEnsemble: initialGbdt };
      }

      // Warm-up online steps on train+val using strict settledTs <= openTs pending queue
      if (!BASELINE_AGENTS.some((b) => b.id === agentId) && agentId !== 'XGB-DISTILL') {
        let warmBankroll = INITIAL_BANKROLL;
        const warmOpen: Array<{ openTs: number; settledTs: number; stakeFraction: number }> = [];
        const warmPending: PendingSettlementItem[] = [];
        const warmSeq = [...trainSlice, ...valSlice];

        const flushWarmPending = (upToTs: number, nextState?: RlStateVector) => {
          warmPending.sort((a, b) => a.settledTs - b.settledTs || a.stepIdx - b.stepIdx);
          while (warmPending.length > 0 && warmPending[0].settledTs <= upToTs) {
            const p = warmPending.shift()!;
            const upd = updatePolicyFromSettlement({
              policy,
              transition: { ...p.transition, state: p.stateAtDecision },
              action: p.action,
              rewardObjective,
              bankroll: p.openBankroll,
              activeExposureFraction: p.activeExpAtOpen,
              nextState,
            });
            policy = upd.updatedPolicy;
            const netFrac = p.action.side === 'ABSTAIN' ? 0 : p.action.stakeFraction * p.unitReturn;
            warmBankroll = Math.max(100, warmBankroll + p.openBankroll * netFrac);
          }
        };

        for (let wIdx = 0; wIdx < warmSeq.length; wIdx += 1) {
          const t = warmSeq[wIdx];
          const exp = computeConcurrentExposureFraction(warmOpen, t.claim.openTs);
          const stateAtOpen = extractStateAtOpen(t.claim, exp);
          flushWarmPending(t.claim.openTs, stateAtOpen);

          const act = selectPolicyAction({
            policy,
            claim: t.claim,
            state: stateAtOpen,
            bankroll: warmBankroll,
            activeExposureFraction: exp,
          });
          const { unitReturn } = computeRealizedUnitReturn(t.claim, act);
          if (act.side !== 'ABSTAIN' && act.stakeFraction > 0) {
            warmOpen.push({ openTs: t.claim.openTs, settledTs: t.claim.settledTs, stakeFraction: act.stakeFraction });
          }
          warmPending.push({
            stepIdx: wIdx,
            transition: t,
            stateAtDecision: stateAtOpen,
            action: act,
            openBankroll: warmBankroll,
            activeExpAtOpen: exp,
            settledTs: t.claim.settledTs,
            unitReturn,
            clvPct: 0,
          });
        }
        flushWarmPending(Number.POSITIVE_INFINITY);
      }

      // Strict Out-of-Sample Walk-Forward Evaluation with pendingSettlements causality queue
      let bankroll = INITIAL_BANKROLL;
      let peakBankroll = INITIAL_BANKROLL;
      let maxDrawdownPct = 0;
      const equityCurve: Array<{ step: number; bankroll: number; ts: number }> = [
        { step: 0, bankroll: INITIAL_BANKROLL, ts: oosSlice[0]?.claim.openTs ?? Date.now() },
      ];
      const pnlSeries: number[] = [];
      const clvList: number[] = [];
      const predictedSides: Array<'BACK' | 'LAY_FADE' | 'ABSTAIN'> = [];
      const actualLabels: Array<0 | 1 | null> = [];
      const calSamples: Array<{ predicted: number; observed: 0 | 1 }> = [];
      const activePositions: Array<{ openTs: number; settledTs: number; stakeFraction: number }> = [];
      const settledBufferForOnlineGbdt: TransitionRecord[] = [...topQuintileTrain];
      const auditRows: ClaimAuditRow[] = [];
      const pendingSettlements: PendingSettlementItem[] = [];

      let backCount = 0;
      let layFadeCount = 0;
      let abstainCount = 0;
      let equityStep = 0;

      const flushSettledBefore = (cutoffTs: number, nextState?: RlStateVector) => {
        pendingSettlements.sort((a, b) => a.settledTs - b.settledTs || a.stepIdx - b.stepIdx);
        while (pendingSettlements.length > 0 && pendingSettlements[0].settledTs <= cutoffTs) {
          const p = pendingSettlements.shift()!;
          const t = p.transition;
          const action = p.action;
          const netFrac = action.side === 'ABSTAIN' ? 0 : action.stakeFraction * p.unitReturn;
          const deltaDollars = p.openBankroll * netFrac;

          const upd = updatePolicyFromSettlement({
            policy,
            transition: { ...t, state: p.stateAtDecision },
            action,
            rewardObjective,
            bankroll: p.openBankroll,
            activeExposureFraction: p.activeExpAtOpen,
            nextState,
            recentBufferForGbdt: settledBufferForOnlineGbdt,
          });
          policy = upd.updatedPolicy;

          if (t.claim.settledOutcome !== null) {
            settledBufferForOnlineGbdt.push({ ...t, state: p.stateAtDecision });
          }

          bankroll = Math.max(100, Number((bankroll + deltaDollars).toFixed(2)));
          if (bankroll > peakBankroll) peakBankroll = bankroll;
          const dd = peakBankroll > 0 ? ((peakBankroll - bankroll) / peakBankroll) * 100 : 0;
          if (dd > maxDrawdownPct) maxDrawdownPct = dd;

          equityStep += 1;
          equityCurve.push({ step: equityStep, bankroll, ts: p.settledTs });
          pnlSeries.push(Number((netFrac * 100).toFixed(4)));
          predictedSides.push(action.side);
          actualLabels.push(t.claim.settledOutcome);
          if (action.side !== 'ABSTAIN') {
            clvList.push(p.clvPct);
          }
          if (t.claim.settledOutcome !== null) {
            calSamples.push({ predicted: action.backProb, observed: t.claim.settledOutcome });
          }

          const actual = t.claim.settledOutcome;
          const confusionTag: ClaimAuditRow['confusionTag'] =
            actual === null
              ? 'PUSH'
              : action.side === 'ABSTAIN'
                ? 'ABSTAIN_SKIP'
                : action.side === 'BACK'
                  ? actual === 1
                    ? 'TP'
                    : 'FP'
                  : actual === 0
                    ? 'TN'
                    : 'FN';

          auditRows.push({
            claimId: t.claim.claimId,
            eventId: t.claim.eventId,
            eventName: t.claim.eventName,
            sport: t.claim.sport,
            marketType: t.claim.marketType,
            openTs: t.claim.openTs,
            settledTs: t.claim.settledTs,
            dvkOriginalSide: t.claim.dvkOriginalSide,
            dvkOriginalUnits: t.claim.dvkOriginalUnits,
            agentAction: action,
            deviggedProb: p.stateAtDecision.named.devigged_market_prob,
            deviggedEdge: p.stateAtDecision.named.devigged_edge,
            closingDecimalOdds: t.claim.closingDecimalOdds,
            clvPct: p.clvPct,
            settledOutcome: actual,
            confusionTag,
            realizedReward: upd.rewardScalar,
            netBankrollDelta: Number(deltaDollars.toFixed(2)),
            parameterDeltaL2: upd.paramDeltaL2,
          });
        }
      };

      for (let idx = 0; idx < oosSlice.length; idx += 1) {
        const t = oosSlice[idx];
        const activeExp = computeConcurrentExposureFraction(activePositions, t.claim.openTs);
        const stateAtDecision = extractStateAtOpen(t.claim, activeExp);

        // Flush ONLY prior claims whose settlement completed <= current openTs
        flushSettledBefore(t.claim.openTs, stateAtDecision);

        const action = selectPolicyAction({
          policy,
          claim: t.claim,
          state: stateAtDecision,
          bankroll,
          activeExposureFraction: activeExp,
        });

        if (action.side === 'BACK') backCount += 1;
        else if (action.side === 'LAY_FADE') layFadeCount += 1;
        else abstainCount += 1;

        const { unitReturn } = computeRealizedUnitReturn(t.claim, action);
        const clvPct = computePostCloseClvPct(t.claim, action);

        if (action.side !== 'ABSTAIN' && action.stakeFraction > 0) {
          activePositions.push({
            openTs: t.claim.openTs,
            settledTs: t.claim.settledTs,
            stakeFraction: action.stakeFraction,
          });
        }

        pendingSettlements.push({
          stepIdx: idx,
          transition: t,
          stateAtDecision,
          action,
          openBankroll: bankroll,
          activeExpAtOpen: activeExp,
          settledTs: t.claim.settledTs,
          unitReturn,
          clvPct,
        });
      }

      // Flush remaining tail settlements strictly after the OOS decision loop
      flushSettledBefore(Number.POSITIVE_INFINITY);

      perAgentReturns.set(agentId, pnlSeries);
      auditRowsByAgent.set(agentId, auditRows);

      const meanRet = pnlSeries.length > 0 ? pnlSeries.reduce((a, b) => a + b, 0) / pnlSeries.length : 0;
      const variance =
        pnlSeries.length > 1
          ? pnlSeries.reduce((acc, r) => acc + Math.pow(r - meanRet, 2), 0) / (pnlSeries.length - 1)
          : 0;
      const stdRet = Math.sqrt(Math.max(0, variance));
      const sharpe = stdRet > 1e-6 ? Number(((meanRet / stdRet) * Math.sqrt(250)).toFixed(3)) : 0;

      const confusion = computeConfusionMetrics(predictedSides, actualLabels);
      const kde = computePnlKde(pnlSeries);
      const cal = reportCalibration(calSamples);
      const meanClvPct =
        clvList.length > 0 ? Number((clvList.reduce((a, b) => a + b, 0) / clvList.length).toFixed(2)) : 0;

      if (!BASELINE_AGENTS.some((b) => b.id === agentId)) {
        this.learnedPolicies.set(this.learnedKey(sport, agentId as AdaptiveAgentId), policy);
      }

      perAgentResults.push({
        agentId,
        isBaseline: BASELINE_AGENTS.some((b) => b.id === agentId),
        sport,
        rewardObjective,
        totalTrades: backCount + layFadeCount,
        backCount,
        layFadeCount,
        abstainCount,
        finalBankroll: Number(bankroll.toFixed(2)),
        netProfitPct: Number((((bankroll - INITIAL_BANKROLL) / INITIAL_BANKROLL) * 100).toFixed(2)),
        sharpeRatio: sharpe,
        maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
        meanClvPct,
        brierScore: brierScore(calSamples),
        ece: cal.ece,
        logLoss: specLogLoss(calSamples),
        equityCurve,
        confusion,
        kde,
        wilcoxonVsBaselines: [],
        passesStatGate: false,
        worstBaselinePValue: 1,
        fScores: agentId === 'XGB-DISTILL' ? (policy.gbdtEnsemble?.fScores ?? initialGbdt.fScores) : undefined,
        earlyStoppedRound:
          agentId === 'XGB-DISTILL' ? (policy.gbdtEnsemble?.earlyStoppedRound ?? initialGbdt.earlyStoppedRound) : null,
        validationLogLoss:
          agentId === 'XGB-DISTILL' ? (policy.gbdtEnsemble?.bestValidationLogLoss ?? initialGbdt.bestValidationLogLoss) : null,
        parameterVector: policy.actorWeights,
        lastTdError: policy.lastTdError,
      });
    }

    // Compute pairwise one-sided Wilcoxon-Mann-Whitney U-test against every BBE baseline
    // using chronological 10-game nightly slate blocks (40 OOS blocks; Terawong & Cliff session-return test).
    const baselineIds: BaselineAgentId[] = BASELINE_AGENTS.map((b) => b.id);
    for (const agent of perAgentResults) {
      if (agent.isBaseline) continue;
      const candReturns = perAgentReturns.get(agent.agentId) ?? [];
      const candBlocks = aggregateSlateBlocks(candReturns, 10);
      const comparisons = baselineIds.map((bId) =>
        wilcoxonMannWhitneyOneSided(
          candBlocks,
          aggregateSlateBlocks(perAgentReturns.get(bId) ?? [], 10),
          bId,
        ),
      );
      const gate = evaluatePromotionGate({
        sampleCount: candReturns.length,
        wilcoxon: comparisons,
        ece: agent.ece,
        netProfitPct: agent.netProfitPct,
        confusion: agent.confusion,
      });
      agent.wilcoxonVsBaselines = comparisons;
      agent.passesStatGate = gate.eligible;
      agent.worstBaselinePValue = gate.worstBaselinePValue;
    }

    const focusAgent = perAgentResults.find((a) => a.agentId === selectedAgentId) ?? perAgentResults[0];
    if (emitTelemetry && focusAgent) {
      const latestAudit = (auditRowsByAgent.get(focusAgent.agentId) ?? []).slice(-1)[0];
      if (latestAudit) {
        this.emitFrame({
          sport,
          isolationKey: `${sport}::${latestAudit.marketType}`,
          agentId: focusAgent.agentId,
          stage: 'STATE',
          message: `OOS state ${latestAudit.eventName}: devigProb=${(latestAudit.deviggedProb * 100).toFixed(1)}%, devigEdge=${(latestAudit.deviggedEdge * 100).toFixed(2)}pp.`,
          metrics: {
            event: latestAudit.eventName,
            devigEdge: latestAudit.deviggedEdge,
          },
        });
        this.emitFrame({
          sport,
          isolationKey: `${sport}::${latestAudit.marketType}`,
          agentId: focusAgent.agentId,
          stage: 'DECISION',
          message: `Action=(${latestAudit.agentAction.side}, ${latestAudit.agentAction.stakeTier}x Kelly, frac=${(latestAudit.agentAction.stakeFraction * 100).toFixed(2)}%) -> tag=${latestAudit.confusionTag}, ΔW=$${latestAudit.netBankrollDelta.toFixed(2)}.`,
          metrics: {
            side: latestAudit.agentAction.side,
            tier: latestAudit.agentAction.stakeTier,
            clvPct: latestAudit.clvPct,
          },
        });
      }
      this.emitFrame({
        sport,
        isolationKey: `${sport}::GATE`,
        agentId: focusAgent.agentId,
        stage: 'STAT-GATE',
        message: `${focusAgent.agentId} OOS Return=${focusAgent.netProfitPct.toFixed(2)}% | Class-1 F1=${focusAgent.confusion.class1Back.f1.toFixed(3)} | Wilcoxon worst p=${focusAgent.worstBaselinePValue.toFixed(4)} (${focusAgent.passesStatGate ? 'PASS' : 'HOLD'}).`,
        metrics: {
          netProfitPct: focusAgent.netProfitPct,
          worstP: focusAgent.worstBaselinePValue,
          passesGate: focusAgent.passesStatGate,
          jbNonNormal: focusAgent.kde.isNonNormal,
        },
      });
    }

    const summary: ArenaSimulationSummary = {
      runId: `run_${sport}_${Date.now()}`,
      generatedAt: new Date().toISOString(),
      sport,
      scenario,
      rewardObjective,
      selectedAgentId,
      claimCount: oosSlice.length,
      topQuintileCount: topQuintileTrain.length,
      provenance,
      agents: perAgentResults,
      auditRows: (auditRowsByAgent.get(selectedAgentId) ?? []).slice(-60).reverse(),
      sweepResults,
      deployedPolicy: this.getDeployedPolicy(sport),
    };

    this.cachedSummaries.set(this.cacheKey(sport, scenario, rewardObjective), {
      summary,
      auditRowsByAgent,
    });
    this.persistCheckpointsToDisk();
    return summary;
  }

  private runHyperparamSweepInternal(
    sport: RlSportKey,
    scenario: ScenarioRegime,
    rewardObjective: RewardObjectiveId,
    topQuintileTrain: readonly TransitionRecord[],
    valSlice: readonly TransitionRecord[],
    oosSlice: readonly TransitionRecord[],
  ): HyperparamSweepEntry[] {
    const grid: Array<{ eta: number; maxDepth: number; colsampleBytree: number; gamma: number }> = [
      { eta: 0.08, maxDepth: 2, colsampleBytree: 0.65, gamma: 0.25 },
      { eta: 0.14, maxDepth: 3, colsampleBytree: 0.75, gamma: 0.18 },
      { eta: 0.20, maxDepth: 3, colsampleBytree: 0.85, gamma: 0.12 },
      { eta: 0.12, maxDepth: 4, colsampleBytree: 0.70, gamma: 0.22 },
      { eta: 0.18, maxDepth: 4, colsampleBytree: 0.80, gamma: 0.15 },
    ];

    const baselineBtfPnls: number[] = [];
    const btfPolicy = createInitialAgentState('BTF-FAV', sport);
    const btfPositions: Array<{ openTs: number; settledTs: number; stakeFraction: number }> = [];
    const btfPending: Array<{ settledTs: number; stepIdx: number; retPct: number }> = [];
    const flushBtf = (upToTs: number) => {
      btfPending.sort((a, b) => a.settledTs - b.settledTs || a.stepIdx - b.stepIdx);
      while (btfPending.length > 0 && btfPending[0].settledTs <= upToTs) {
        baselineBtfPnls.push(btfPending.shift()!.retPct);
      }
    };
    for (let i = 0; i < oosSlice.length; i += 1) {
      const t = oosSlice[i];
      const exp = computeConcurrentExposureFraction(btfPositions, t.claim.openTs);
      const stateAtOpen = extractStateAtOpen(t.claim, exp);
      flushBtf(t.claim.openTs);
      const act = selectPolicyAction({
        policy: btfPolicy,
        claim: t.claim,
        state: stateAtOpen,
        bankroll: INITIAL_BANKROLL,
        activeExposureFraction: exp,
      });
      const { unitReturn } = computeRealizedUnitReturn(t.claim, act);
      if (act.side !== 'ABSTAIN' && act.stakeFraction > 0) {
        btfPositions.push({ openTs: t.claim.openTs, settledTs: t.claim.settledTs, stakeFraction: act.stakeFraction });
      }
      btfPending.push({
        settledTs: t.claim.settledTs,
        stepIdx: i,
        retPct: act.side === 'ABSTAIN' ? 0 : act.stakeFraction * unitReturn * 100,
      });
    }
    flushBtf(Number.POSITIVE_INFINITY);

    const entries: HyperparamSweepEntry[] = [];
    for (let idx = 0; idx < grid.length; idx += 1) {
      const cfg = grid[idx];
      const ens = trainGbdtEnsemble(topQuintileTrain, valSlice, {
        ...DEFAULT_GBDT_PARAMS,
        ...cfg,
      });

      let policy = createInitialAgentState('XGB-DISTILL', sport);
      policy = { ...policy, gbdtEnsemble: ens };

      let bankroll = INITIAL_BANKROLL;
      const pnls: number[] = [];
      const sides: Array<'BACK' | 'LAY_FADE' | 'ABSTAIN'> = [];
      const labels: Array<0 | 1 | null> = [];
      const positions: Array<{ openTs: number; settledTs: number; stakeFraction: number }> = [];
      const pending: Array<{
        stepIdx: number;
        settledTs: number;
        openBankroll: number;
        retFrac: number;
        side: 'BACK' | 'LAY_FADE' | 'ABSTAIN';
        outcome: 0 | 1 | null;
      }> = [];

      const flushTrial = (upToTs: number) => {
        pending.sort((a, b) => a.settledTs - b.settledTs || a.stepIdx - b.stepIdx);
        while (pending.length > 0 && pending[0].settledTs <= upToTs) {
          const p = pending.shift()!;
          bankroll = Math.max(100, bankroll + p.openBankroll * p.retFrac);
          pnls.push(p.retFrac * 100);
          sides.push(p.side);
          labels.push(p.outcome);
        }
      };

      for (let i = 0; i < oosSlice.length; i += 1) {
        const t = oosSlice[i];
        const exp = computeConcurrentExposureFraction(positions, t.claim.openTs);
        const stateAtOpen = extractStateAtOpen(t.claim, exp);
        flushTrial(t.claim.openTs);

        const act = selectPolicyAction({
          policy,
          claim: t.claim,
          state: stateAtOpen,
          bankroll,
          activeExposureFraction: exp,
        });
        const { unitReturn } = computeRealizedUnitReturn(t.claim, act);
        const ret = act.side === 'ABSTAIN' ? 0 : act.stakeFraction * unitReturn;
        if (act.side !== 'ABSTAIN' && act.stakeFraction > 0) {
          positions.push({ openTs: t.claim.openTs, settledTs: t.claim.settledTs, stakeFraction: act.stakeFraction });
        }
        pending.push({
          stepIdx: i,
          settledTs: t.claim.settledTs,
          openBankroll: bankroll,
          retFrac: ret,
          side: act.side,
          outcome: t.claim.settledOutcome,
        });
      }
      flushTrial(Number.POSITIVE_INFINITY);

      const conf = computeConfusionMetrics(sides, labels);
      const wilcox = wilcoxonMannWhitneyOneSided(
        aggregateSlateBlocks(pnls, 10),
        aggregateSlateBlocks(baselineBtfPnls, 10),
        'BTF-FAV',
      );
      entries.push({
        trialId: idx + 1,
        eta: cfg.eta,
        maxDepth: cfg.maxDepth,
        colsampleBytree: cfg.colsampleBytree,
        gamma: cfg.gamma,
        earlyStoppedRound: ens.earlyStoppedRound,
        cvLogLoss: ens.bestValidationLogLoss,
        oosNetProfitPct: Number((((bankroll - INITIAL_BANKROLL) / INITIAL_BANKROLL) * 100).toFixed(2)),
        class1F1: conf.class1Back.f1,
        worstWilcoxonP: wilcox.pValueOneSided,
      });
    }

    this.emitFrame({
      sport,
      isolationKey: `${sport}::SWEEP`,
      agentId: 'XGB-DISTILL',
      stage: 'REASON',
      message: `Completed ${entries.length}-trial temporal grid sweep on ${sport} (${scenario}, ${rewardObjective}); best CV LogLoss=${Math.min(...entries.map((e) => e.cvLogLoss)).toFixed(4)}.`,
      metrics: {
        trials: entries.length,
        bestLogLoss: Math.min(...entries.map((e) => e.cvLogLoss)),
      },
    });

    const sorted = entries.sort((a, b) => a.cvLogLoss - b.cvLogLoss);
    const champion = sorted[0];
    if (champion) {
      saveTunedHpoConfig(sport, {
        eta: champion.eta,
        maxDepth: champion.maxDepth,
        colsampleBytree: champion.colsampleBytree,
        gamma: champion.gamma,
      });
      this.emitFrame({
        sport,
        isolationKey: `${sport}::HPO_CHAMPION`,
        agentId: 'XGB-DISTILL',
        stage: 'REASON',
        message: `Persistent HPO tuned champion for ${sport}: eta=${champion.eta}, maxDepth=${champion.maxDepth}, colsampleBytree=${champion.colsampleBytree}, gamma=${champion.gamma} (best CV LogLoss=${champion.cvLogLoss.toFixed(4)}).`,
        metrics: {
          eta: champion.eta,
          maxDepth: champion.maxDepth,
          colsampleBytree: champion.colsampleBytree,
          cvLogLoss: champion.cvLogLoss,
        },
      });
    }

    return sorted;
  }

  async getOrRunSummary(options: {
    sport: RlSportKey;
    scenario: ScenarioRegime;
    rewardObjective: RewardObjectiveId;
    selectedAgentId: AdaptiveAgentId;
  }): Promise<ArenaSimulationSummary> {
    const key = this.cacheKey(options.sport, options.scenario, options.rewardObjective);
    const existing = this.cachedSummaries.get(key);
    if (existing) {
      return {
        ...existing.summary,
        selectedAgentId: options.selectedAgentId,
        auditRows: (existing.auditRowsByAgent.get(options.selectedAgentId) ?? []).slice(-60).reverse(),
        deployedPolicy: this.getDeployedPolicy(options.sport),
      };
    }
    return await this.runArenaSimulation(options);
  }

  async deployPolicy(options: {
    sport: RlSportKey;
    scenario: ScenarioRegime;
    rewardObjective: RewardObjectiveId;
    agentId: AdaptiveAgentId;
    forceOverride?: boolean;
  }): Promise<{ ok: boolean; record?: PolicyDeploymentRecord; error?: string }> {
    const summary = await this.getOrRunSummary({
      sport: options.sport,
      scenario: options.scenario,
      rewardObjective: options.rewardObjective,
      selectedAgentId: options.agentId,
    });
    const candidate = summary.agents.find((a) => a.agentId === options.agentId);
    if (!candidate) {
      return { ok: false, error: `Agent ${options.agentId} not found in ${options.sport} arena.` };
    }

    const isSyntheticCorpus = summary.provenance.sourceBadge.includes('BOOTSTRAP') || summary.provenance.bootstrapCount > 0;
    const deploymentStatus: 'DEPLOYED' | 'CANARY_SHADOW' = isSyntheticCorpus ? 'CANARY_SHADOW' : 'DEPLOYED';
    
    const gate = evaluatePromotionGate({
      sampleCount: candidate.confusion.total,
      wilcoxon: candidate.wilcoxonVsBaselines,
      ece: candidate.ece,
      netProfitPct: candidate.netProfitPct,
      confusion: candidate.confusion,
    });

    if (!gate.eligible && !options.forceOverride) {
      this.emitFrame({
        sport: options.sport,
        isolationKey: `${options.sport}::DEPLOY`,
        agentId: options.agentId,
        stage: 'GUARDRAIL',
        message: `Promotion blocked for ${options.agentId} on ${options.sport}: ${gate.reasons.join(' ')}`,
        metrics: {
          worstP: gate.worstBaselinePValue,
          ece: candidate.ece,
        },
      });
      return {
        ok: false,
        error: `Statistical gate blocked deployment: ${gate.reasons.join(' ')}`,
      };
    }

    const learned = this.getLearnedPolicyCheckpoint(options.sport, options.agentId);
    const fingerprint = JSON.stringify({
      weights: candidate.parameterVector ?? [],
      layOffsetWeights: learned?.layOffsetWeights ?? [],
      abstainWeights: learned?.abstainWeights ?? [],
      abstainBias: learned?.abstainBias ?? 0,
      fScores: candidate.fScores ?? [],
      earlyStoppedRound: candidate.earlyStoppedRound ?? null,
      gbdtBaseMargin: learned?.gbdtEnsemble?.baseMargin ?? null,
      gbdtTrees: learned?.gbdtEnsemble?.trees ?? [],
    });

    const record = stampPolicyProvenance({
      sport: options.sport,
      isolationKey: buildIsolationPartitionKey(options.sport, 'all'),
      agentId: options.agentId,
      rewardObjective: options.rewardObjective,
      wilcoxonPValue: candidate.worstBaselinePValue,
      calibrationEce: candidate.ece,
      class1Precision: candidate.confusion.class1Back.precision,
      class1Recall: candidate.confusion.class1Back.recall,
      earlyStoppedRound: candidate.earlyStoppedRound ?? null,
      netProfitPct: candidate.netProfitPct,
      parameterFingerprint: fingerprint,
    });

    this.deployedPolicies.set(options.sport, record);
    summary.deployedPolicy = record;
    const cachedEntry = this.cachedSummaries.get(
      this.cacheKey(options.sport, options.scenario, options.rewardObjective),
    );
    if (cachedEntry) {
      cachedEntry.summary.deployedPolicy = record;
    }
    this.persistCheckpointsToDisk();

    // Persist to SQLite WAL registry & 5-slot rollback ring buffer
    if (learned) {
      try {
        savePolicyCheckpoint(options.sport, options.agentId, record.provenanceHash, learned, deploymentStatus);
      } catch (err) {
        console.warn('[rlArenaEngine] Failed to save deployed policy to SQLite registry:', err);
      }
    }

    this.emitFrame({
      sport: options.sport,
      isolationKey: record.isolationKey,
      agentId: options.agentId,
      stage: 'STAT-GATE',
      message: `Promoted ${options.agentId} to live ${options.sport} market (Wilcoxon p=${record.wilcoxonPValue.toFixed(4)}, ECE=${record.calibrationEce.toFixed(4)}, hash=${record.provenanceHash.slice(0, 12)}).`,
      metrics: {
        provenanceHash: record.provenanceHash.slice(0, 16),
        wilcoxonP: record.wilcoxonPValue,
        netProfitPct: record.netProfitPct,
      },
    });

    return { ok: true, record };
  }

  /**
   * Evaluates live market rows from `getAuditedSlate` through the selected policy,
   * running real state-vector extraction, guardrails, and joint action selection,
   * emitting genuine structured CLI telemetry frames (zero fake timers).
   */
  async evaluateLiveMarket(options: {
    sport: RlSportKey;
    agentId: AdaptiveAgentId;
    rewardObjective: RewardObjectiveId;
    rows?: AuditedEventRow[];
  }): Promise<{ evaluatedCount: number; frames: TelemetryFrame[] }> {
    const domain = options.sport.toLowerCase();
    const slate = options.rows
      ? { rows: options.rows }
      : registeredArenaSlateLoader
        ? await registeredArenaSlateLoader({ domain })
        : { rows: [] };
    const emitted: TelemetryFrame[] = [];

    const rows = slate.rows.slice(0, 4);
    if (rows.length === 0) {
      emitted.push(
        this.emitFrame({
          sport: options.sport,
          isolationKey: `${options.sport}::LIVE`,
          agentId: options.agentId,
          stage: 'INGEST',
          message: `Polled live ${options.sport} audited slate: 0 pre-game actionable fixtures available right now.`,
        }),
      );
      return { evaluatedCount: 0, frames: emitted };
    }

    let policy = this.getLearnedPolicyCheckpoint(options.sport, options.agentId);
    if (!policy) {
      const { claims } = resolveSportClaimsWithProvenance(options.sport, 'BALANCED_ECOLOGY', 120);
      const buffer = new SportIsolatedReplayBuffer();
      buffer.ingest(claims);
      const trainTransitions = buffer.getSportTransitions(options.sport);
      const topQ = buffer.extractTopQuintileTrajectories(trainTransitions.slice(0, Math.floor(trainTransitions.length * 0.65)), 0.2);

      policy = createInitialAgentState(options.agentId, options.sport);
      if (options.agentId === 'XGB-DISTILL') {
        policy = {
          ...policy,
          gbdtEnsemble: trainInitialGbdtForAgent(topQ, trainTransitions.slice(Math.floor(trainTransitions.length * 0.65))),
        };
      }
    }

    let runningExposure = 0;
    for (const row of rows) {
      const now = Date.now();
      const liveClaim = buildLiveClaimFromAuditedRow(row, options.sport, now);
      const mkt = liveClaim.marketType;
      const isolationKey = buildIsolationPartitionKey(options.sport, mkt);

      const state = extractStateAtOpen(liveClaim, runningExposure);
      const action = selectPolicyAction({
        policy,
        claim: liveClaim,
        state,
        bankroll: INITIAL_BANKROLL,
        activeExposureFraction: runningExposure,
      });

      emitted.push(
        this.emitFrame({
          sport: options.sport,
          isolationKey,
          agentId: options.agentId,
          stage: 'STATE',
          message: `Live fixture ${row.audit.eventName} (${mkt}): p_cal=${(row.audit.calibratedProb * 100).toFixed(1)}%, devigEdge=${(state.named.devigged_edge * 100).toFixed(2)}pp, unc=${(state.named.epistemic_uncertainty * 100).toFixed(2)}%, exp=${(runningExposure * 100).toFixed(2)}%.`,
          metrics: {
            eventId: row.audit.eventId,
            pCal: row.audit.calibratedProb,
            devigEdge: state.named.devigged_edge,
            activeExposure: runningExposure,
          },
        }),
      );

      const gateCheck = partitionRlRefusalGates(row.audit, action.side);
      if (gateCheck.isVetoed) {
        emitted.push(
          this.emitFrame({
            sport: options.sport,
            isolationKey,
            agentId: options.agentId,
            stage: 'GUARDRAIL',
            message: `Refusal gates tripped on ${row.audit.eventName}: [${gateCheck.effectiveVetoGates.join(', ')}] -> ${action.side} halted to ABSTAIN (0.00u).`,
            metrics: { gates: gateCheck.effectiveVetoGates.join(',') },
          }),
        );
      } else {
        if ((action.side === 'BACK' || action.side === 'LAY_FADE') && action.stakeFraction > 0) {
          runningExposure += action.stakeFraction;
        }
        emitted.push(
          this.emitFrame({
            sport: options.sport,
            isolationKey,
            agentId: options.agentId,
            stage: 'DECISION',
            message: `${options.agentId} -> ${action.side} (${action.stakeTier}x Kelly, frac=${(action.stakeFraction * 100).toFixed(2)}%) on ${row.audit.pickLabel}.`,
            metrics: {
              side: action.side,
              stakeTier: action.stakeTier,
              backProb: action.backProb,
              runningExposure,
            },
          }),
        );
      }
    }

    return { evaluatedCount: rows.length, frames: emitted };
  }

  getAllSportsStatus(): Record<RlSportKey, { deployedPolicy: PolicyDeploymentRecord | null }> {
    const out = {} as Record<RlSportKey, { deployedPolicy: PolicyDeploymentRecord | null }>;
    for (const s of RL_SPORT_KEYS) {
      out[s] = { deployedPolicy: this.getDeployedPolicy(s) };
    }
    return out;
  }
}

export const rlArenaEngine = new RlArenaEngine();

type ArenaSlateLoader = (options: { domain: string }) => Promise<{ rows: AuditedEventRow[] }>;
let registeredArenaSlateLoader: ArenaSlateLoader | null = null;

export function registerArenaSlateLoader(loader: ArenaSlateLoader): void {
  registeredArenaSlateLoader = loader;
}
