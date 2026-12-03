import { boundStake, KELLY_CAP } from '../spec/devig.ts';
import { clampDecimal, kellyFraction } from '../spec/oddsMath.ts';
import { fadeVerdict } from '../scouting/fade.ts';
import { evaluateSportMarketDistribution } from '../spec/sportModels.ts';
import {
  incrementalGbdtStep,
  predictGbdtProb,
  trainGbdtEnsemble,
  type GbdtHyperparams,
  type TrainedGbdtEnsemble,
} from './gbdt.ts';
import { evaluateReward } from './rewards.ts';
import {
  STATE_FEATURE_NAMES,
  type ActionMode,
  type ActionSide,
  type AdaptiveAgentId,
  type AgentId,
  type BaselineAgentId,
  type ClaimRecord,
  type JointAction,
  type RewardObjectiveId,
  type RlSportKey,
  type RlStateVector,
  type StakeTier,
  type TransitionRecord,
} from './types.ts';

export const ADAPTIVE_AGENTS: ReadonlyArray<{
  id: AdaptiveAgentId;
  label: string;
  architecture: string;
}> = [
  {
    id: 'APEX-KELLY',
    label: 'APEX-KELLY',
    architecture: 'Actor-Critic Log-Wealth Compounder',
  },
  {
    id: 'SENTINEL-CLV',
    label: 'SENTINEL-CLV',
    architecture: 'Contextual Policy Gradient + CLV Velocity',
  },
  {
    id: 'BAYES-LIVE',
    label: 'BAYES-LIVE',
    architecture: 'Sequential Uncertainty-Gated In-Play RL',
  },
  {
    id: 'CITADEL-MM',
    label: 'CITADEL-MM',
    architecture: 'Inventory-Penalized Fade & Market-Making RL',
  },
  {
    id: 'XGB-DISTILL',
    label: 'XGB-DISTILL',
    architecture: 'Top-20% Trajectory Regularized GBDT',
  },
];

export const BASELINE_AGENTS: ReadonlyArray<{
  id: BaselineAgentId;
  label: string;
  architecture: string;
}> = [
  { id: 'BTF-FAV', label: 'BackTheFavourite', architecture: 'BBE Heuristic Baseline' },
  { id: 'LINEX-MOMENTUM', label: 'LinearExtrapolator', architecture: 'BBE Pace Extrapolator' },
  { id: 'REP-PUBLIC', label: 'RepresentativeBettor', architecture: 'BBE Favorite-Longshot Bias' },
  { id: 'MC-PRIVILEGED', label: 'Privileged-MC', architecture: 'Sport Distribution Rollout' },
];

const STAKE_TIERS: readonly StakeTier[] = [0, 0.25, 0.5, 0.75, 1.0];

function sigmoid(z: number): number {
  if (z >= 30) return 1 - 1e-9;
  if (z <= -30) return 1e-9;
  return 1 / (1 + Math.exp(-z));
}

function softmax3(z0: number, z1: number, z2: number): [number, number, number] {
  const clampLogit = (v: number) => Math.max(-25, Math.min(25, v));
  const a0 = clampLogit(z0);
  const a1 = clampLogit(z1);
  const a2 = clampLogit(z2);
  const m = Math.max(a0, a1, a2);
  const e0 = Math.exp(a0 - m);
  const e1 = Math.exp(a1 - m);
  const e2 = Math.exp(a2 - m);
  const sum = e0 + e1 + e2 || 1;
  return [e0 / sum, e1 / sum, e2 / sum];
}

function dot(a: readonly number[], b: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) s += a[i] * b[i];
  return s;
}

function quantizeTier(rawMultiplier: number): StakeTier {
  if (rawMultiplier <= 0.12) return 0;
  let best: StakeTier = 0.25;
  let minDiff = Infinity;
  for (const tier of STAKE_TIERS) {
    if (tier === 0) continue;
    const diff = Math.abs(rawMultiplier - tier);
    if (diff < minDiff) {
      minDiff = diff;
      best = tier;
    }
  }
  return best;
}

function resolveMode(claim: ClaimRecord, side: ActionSide): ActionMode {
  if (side === 'LAY_FADE') return 'fade_counter';
  if (claim.marketType === 'spread' || claim.marketType === 'puck_line' || claim.marketType === 'run_line') {
    return 'spread';
  }
  if (claim.marketType === 'total' || claim.marketType === 'team_total') return 'total';
  if (claim.marketType === '1x2') return '1x2';
  return 'moneyline';
}

export interface AgentPolicyState {
  agentId: AgentId;
  sport: RlSportKey;
  actorWeights: number[];
  actorBias: number;
  layOffsetWeights: number[];
  abstainWeights: number[];
  abstainBias: number;
  criticWeights: number[];
  criticBias: number;
  gbdtEnsemble?: TrainedGbdtEnsemble;
  lastTdError: number;
  stepsTrained: number;
}

function initialWeightsForAgent(agentId: AdaptiveAgentId): {
  actor: number[];
  actorBias: number;
  layOffset: number[];
  abstain: number[];
  abstainBias: number;
  critic: number[];
} {
  // Feature order: [0:devigged_edge, 1:devigged_market_prob, 2:model_calibrated_prob,
  //  3:game_progress, 4:remaining_time_norm, 5:score_margin_norm, 6:rank_velocity,
  //  7:line_steam_pts, 8:crowd_fade_gap, 9:epistemic_uncertainty,
  //  10:calibration_reliability, 11:active_exposure_norm, 12:favorite_longshot_bias]
  const baseCritic = [1.8, 0.0, 0.0, 0.05, 0.05, 0.15, 0.2, 0.35, -0.35, -0.6, 0.2, -0.4, -0.1];
  const baseLayOffset = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -0.4, 1.8, 0.0, 0.0, 0.0, 0.1];
  const baseAbstain = [0.0, 0.0, 0.0, 0.0, 0.05, 0.0, 0.0, -0.15, 0.0, 8.0, -0.35, 0.9, 0.0];
  switch (agentId) {
    case 'APEX-KELLY':
      return {
        actor: [16.0, 0.0, 0.0, 0.0, 0.0, 0.12, 0.35, 1.1, -1.6, 0.0, 0.0, 0.0, -0.25],
        actorBias: 0.0,
        layOffset: [...baseLayOffset],
        abstain: [...baseAbstain],
        abstainBias: 0.22,
        critic: baseCritic,
      };
    case 'SENTINEL-CLV':
      return {
        actor: [14.0, 0.0, 0.0, 0.0, 0.0, 0.08, 0.45, 2.4, -1.4, 0.0, 0.0, 0.0, -0.2],
        actorBias: 0.0,
        layOffset: [...baseLayOffset],
        abstain: [...baseAbstain],
        abstainBias: 0.25,
        critic: baseCritic,
      };
    case 'BAYES-LIVE':
      return {
        actor: [13.5, 0.0, 0.0, 0.25, -0.15, 0.25, 0.65, 0.9, -1.3, 0.0, 0.0, 0.0, -0.2],
        actorBias: 0.0,
        layOffset: [...baseLayOffset],
        abstain: [0.0, 0.0, 0.0, 0.0, 0.1, 0.0, 0.0, -0.1, 0.0, 11.0, -0.4, 0.9, 0.0],
        abstainBias: 0.3,
        critic: baseCritic,
      };
    case 'CITADEL-MM':
      return {
        actor: [13.0, 0.0, 0.0, 0.0, 0.0, 0.10, 0.25, 1.4, -2.8, 0.0, 0.0, 0.0, -0.25],
        actorBias: 0.0,
        layOffset: [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -0.3, 2.4, 0.0, 0.0, 0.0, 0.15],
        abstain: [0.0, 0.0, 0.0, 0.0, 0.05, 0.0, 0.0, -0.1, 0.0, 8.5, -0.3, 1.6, 0.0],
        abstainBias: 0.26,
        critic: baseCritic,
      };
    case 'XGB-DISTILL':
      return {
        actor: [14.0, 0.0, 0.0, 0.0, 0.0, 0.1, 0.3, 1.0, -1.4, 0.0, 0.0, 0.0, -0.2],
        actorBias: 0.0,
        layOffset: [...baseLayOffset],
        abstain: [...baseAbstain],
        abstainBias: 0.22,
        critic: baseCritic,
      };
  }
}

export function hydratePolicyState(policy: AgentPolicyState): AgentPolicyState {
  const n = STATE_FEATURE_NAMES.length;
  const zero = () => new Array(n).fill(0);
  if (
    policy.agentId === 'BTF-FAV' ||
    policy.agentId === 'LINEX-MOMENTUM' ||
    policy.agentId === 'REP-PUBLIC' ||
    policy.agentId === 'MC-PRIVILEGED'
  ) {
    return {
      ...policy,
      layOffsetWeights: Array.isArray(policy.layOffsetWeights) ? policy.layOffsetWeights : zero(),
      abstainWeights: Array.isArray(policy.abstainWeights) ? policy.abstainWeights : zero(),
      abstainBias: typeof policy.abstainBias === 'number' ? policy.abstainBias : 0,
    };
  }
  const init = initialWeightsForAgent(policy.agentId as AdaptiveAgentId);
  return {
    ...policy,
    layOffsetWeights: Array.isArray(policy.layOffsetWeights) ? policy.layOffsetWeights : [...init.layOffset],
    abstainWeights: Array.isArray(policy.abstainWeights) ? policy.abstainWeights : [...init.abstain],
    abstainBias: typeof policy.abstainBias === 'number' ? policy.abstainBias : init.abstainBias,
  };
}

export function createInitialAgentState(agentId: AgentId, sport: RlSportKey): AgentPolicyState {
  if (
    agentId === 'BTF-FAV' ||
    agentId === 'LINEX-MOMENTUM' ||
    agentId === 'REP-PUBLIC' ||
    agentId === 'MC-PRIVILEGED'
  ) {
    return {
      agentId,
      sport,
      actorWeights: new Array(STATE_FEATURE_NAMES.length).fill(0),
      actorBias: 0,
      layOffsetWeights: new Array(STATE_FEATURE_NAMES.length).fill(0),
      abstainWeights: new Array(STATE_FEATURE_NAMES.length).fill(0),
      abstainBias: 0,
      criticWeights: new Array(STATE_FEATURE_NAMES.length).fill(0),
      criticBias: 0,
      lastTdError: 0,
      stepsTrained: 0,
    };
  }

  const init = initialWeightsForAgent(agentId);
  return {
    agentId,
    sport,
    actorWeights: [...init.actor],
    actorBias: init.actorBias,
    layOffsetWeights: [...init.layOffset],
    abstainWeights: [...init.abstain],
    abstainBias: init.abstainBias,
    criticWeights: [...init.critic],
    criticBias: 0,
    lastTdError: 0,
    stepsTrained: 0,
  };
}

function sizeWithHouseRules(
  prob: number,
  decimalOdds: number,
  bankroll: number,
  tier: StakeTier,
  exposureFraction: number,
): number {
  if (tier === 0) return 0;
  const d = clampDecimal(decimalOdds);
  const fullK = kellyFraction(prob, d);
  if (fullK <= 0) return 0;

  // Enforce spec/devig.ts boundStake + spec/kelly.ts quarter-Kelly cap (100 units => 1u = 1%)
  const bounded = boundStake({
    prob,
    price: d,
    bankroll: 100,
    haircut: tier,
  });
  const fracFromUnits = bounded.bankrollPct;
  const inventoryRoom = Math.max(0, 0.25 - exposureFraction);
  return Number(Math.min(0.045, fracFromUnits, inventoryRoom * 0.5).toFixed(6));
}

export function selectPolicyAction(input: {
  policy: AgentPolicyState;
  claim: ClaimRecord;
  state: RlStateVector;
  bankroll: number;
  activeExposureFraction: number;
}): JointAction {
  const { policy, claim, state, bankroll, activeExposureFraction } = input;
  const f = state.named;

  // --------------------------------------------------------------------------
  // BBE HEURISTIC MARKET ECOLOGY BASELINES (Terawong & Cliff / BBE Benchmarks)
  // --------------------------------------------------------------------------
  if (policy.agentId === 'BTF-FAV') {
    const isFav = claim.backDecimalOdds < claim.opposingDecimalOdds;
    const side: ActionSide = isFav ? 'BACK' : 'LAY_FADE';
    const d = side === 'BACK' ? claim.backDecimalOdds : claim.layDecimalOdds;
    const p = side === 'BACK' ? f.devigged_market_prob : 1 - f.devigged_market_prob;
    return {
      side,
      mode: resolveMode(claim, side),
      stakeTier: 0.5,
      stakeFraction: Number((0.015 * (1 / Math.max(1.2, d - 0.1))).toFixed(6)),
      backProb: Number(p.toFixed(4)),
      valueEstimate: 0,
    };
  }

  if (policy.agentId === 'LINEX-MOMENTUM') {
    const projectedShift = f.score_margin_norm * 0.45 + f.rank_velocity * 0.55;
    const side: ActionSide =
      projectedShift > 0.15 ? 'BACK' : projectedShift < -0.15 ? 'LAY_FADE' : 'ABSTAIN';
    return {
      side,
      mode: resolveMode(claim, side),
      stakeTier: side === 'ABSTAIN' ? 0 : 0.5,
      stakeFraction: side === 'ABSTAIN' ? 0 : 0.014,
      backProb: Number(sigmoid(projectedShift * 1.4).toFixed(4)),
      valueEstimate: Number(projectedShift.toFixed(4)),
    };
  }

  if (policy.agentId === 'REP-PUBLIC') {
    // RepresentativeBettor: exhibits favorite-longshot bias + round-unit public chasing
    const flDistortedProb = f.devigged_market_prob + f.favorite_longshot_bias * 0.09;
    const side: ActionSide = claim.crowdBackShare >= 0.52 ? 'BACK' : 'LAY_FADE';
    return {
      side,
      mode: resolveMode(claim, side),
      stakeTier: 0.5,
      stakeFraction: 0.016,
      backProb: Number(Math.min(0.95, Math.max(0.05, flDistortedProb)).toFixed(4)),
      valueEstimate: 0,
    };
  }

  if (policy.agentId === 'MC-PRIVILEGED') {
    // claim.isolationKey encodes the pick side and line. Example: 4slmr3::soccer::total::full_game::2.5::under
    const isolationParts = claim.isolationKey.split('::');
    const pickSide = isolationParts[isolationParts.length - 1]; // e.g. 'under', 'away', 'draw'
    const isAway = pickSide === 'away' || pickSide === 'under'; // Approximation
    const lineVal = isolationParts.length > 5 ? parseFloat(isolationParts[isolationParts.length - 2]) : undefined;
    const resolvedLine = !isNaN(lineVal as number) ? lineVal : undefined;

    const dist = evaluateSportMarketDistribution({
      sportKey: claim.sport.toLowerCase(),
      marketType: claim.marketType,
      side: isAway ? 'away' : 'home',
      line: resolvedLine,
      projectedHomeMargin: claim.scoreMargin * 0.75 + claim.momentumVelocity * 1.6,
      projectedTotal: claim.sport === 'NBA' ? 224 : claim.sport === 'NFL' ? 46 : claim.sport === 'MLB' ? 8.5 : claim.sport === 'NHL' ? 6.0 : 2.6,
    });
    const edge = dist.winProb - f.devigged_market_prob;
    const side: ActionSide = edge > 0.02 ? 'BACK' : edge < -0.025 ? 'LAY_FADE' : 'ABSTAIN';
    const d = side === 'BACK' ? claim.backDecimalOdds : claim.layDecimalOdds;
    const p = side === 'BACK' ? dist.winProb : 1 - dist.winProb;
    const tier: StakeTier = side === 'ABSTAIN' ? 0 : quantizeTier(Math.abs(edge) * 14);
    return {
      side,
      mode: resolveMode(claim, side),
      stakeTier: tier,
      stakeFraction: sizeWithHouseRules(p, d, bankroll, tier, activeExposureFraction),
      backProb: Number(dist.winProb.toFixed(4)),
      valueEstimate: Number((edge * 10).toFixed(4)),
    };
  }

  // --------------------------------------------------------------------------
  // ADAPTIVE GBDT AGENT (XGB-DISTILL)
  // --------------------------------------------------------------------------
  if (policy.agentId === 'XGB-DISTILL') {
    const pred = policy.gbdtEnsemble
      ? predictGbdtProb(policy.gbdtEnsemble, state.values)
      : {
          prob: sigmoid(dot(policy.actorWeights, state.values) + policy.actorBias),
          margin: dot(policy.actorWeights, state.values) + policy.actorBias,
        };

    const backProb = pred.prob;
    const impliedBack = f.devigged_market_prob;
    const impliedLay = 1 - impliedBack;
    const crowdAccuracy = Math.min(0.75, Math.max(0.25, 0.5 - (claim.crowdBackShare - 0.5) * 0.65));
    const fade = fadeVerdict({
      picks: claim.crowdSample,
      wins: Math.round(claim.crowdSample * crowdAccuracy),
    });

    const backEdge = f.devigged_edge + (backProb - 0.5) * 0.045;
    const layProb = 1 - backProb;
    const layEdge =
      (1 - f.model_calibrated_prob - impliedLay) +
      (layProb - 0.5) * 0.045 +
      (fade.side === 'fade' ? fade.gap * 0.35 : 0);

    // Uncertainty gating from BSML paper: abstain if uncertainty masks edge
    const uncertaintyBand = Math.max(0.016, f.epistemic_uncertainty * 0.72);

    let side: ActionSide = 'ABSTAIN';
    let chosenProb = f.model_calibrated_prob;
    let chosenDecimal = claim.backDecimalOdds;

    if (f.devigged_edge > 0.01 && backProb >= 0.47 && backEdge > uncertaintyBand && f.line_steam_pts > -0.35) {
      side = 'BACK';
      chosenProb = Math.min(0.92, Math.max(0.08, f.model_calibrated_prob * 0.78 + backProb * 0.22));
      chosenDecimal = claim.backDecimalOdds;
    } else if (layEdge > uncertaintyBand && (1 - f.model_calibrated_prob - impliedLay) > 0.01 && layProb >= 0.47) {
      side = 'LAY_FADE';
      chosenProb = Math.min(0.92, Math.max(0.08, (1 - f.model_calibrated_prob) * 0.78 + layProb * 0.22));
      chosenDecimal = claim.layDecimalOdds;
    }

    const tier: StakeTier =
      side === 'ABSTAIN'
        ? 0
        : quantizeTier(Math.max(backEdge, layEdge) * 20 * f.calibration_reliability);
    const stakeFraction = sizeWithHouseRules(
      chosenProb,
      chosenDecimal,
      bankroll,
      tier,
      activeExposureFraction,
    );
    const calibratedBackProb = Math.min(0.95, Math.max(0.05, f.model_calibrated_prob * 0.78 + backProb * 0.22));
    const xgbAbstainProb = side === 'ABSTAIN' ? Math.max(0.45, 1 - Math.abs(calibratedBackProb - 0.5) * 2) : Math.max(0.05, uncertaintyBand * 4);
    const activeMass = Math.max(0.05, 1 - xgbAbstainProb);
    const outSide = stakeFraction <= 0 ? 'ABSTAIN' : side;

    return {
      side: outSide,
      mode: resolveMode(claim, outSide),
      stakeTier: stakeFraction <= 0 ? 0 : tier,
      stakeFraction,
      backProb: Number(calibratedBackProb.toFixed(4)),
      layProb: Number((activeMass * (1 - calibratedBackProb)).toFixed(4)),
      abstainProb: Number(xgbAbstainProb.toFixed(4)),
      valueEstimate: Number(pred.margin.toFixed(4)),
    };
  }

  // --------------------------------------------------------------------------
  // ADAPTIVE 3-ACTION SOFTMAX RL POLICIES (APEX-KELLY, SENTINEL-CLV, BAYES-LIVE, CITADEL-MM)
  // --------------------------------------------------------------------------
  const hydrated = hydratePolicyState(policy);
  const zBack = dot(hydrated.actorWeights, state.values) + hydrated.actorBias;
  const zLay = -zBack + dot(hydrated.layOffsetWeights, state.values);
  const zAbstain = dot(hydrated.abstainWeights, state.values) + hydrated.abstainBias;
  const [pBack, pLay, pAbstain] = softmax3(zBack, zLay, zAbstain);
  const backProb = pBack / Math.max(1e-6, pBack + pLay);
  const valueEst = dot(hydrated.criticWeights, state.values) + hydrated.criticBias;

  const crowdAccuracy = Math.min(0.75, Math.max(0.25, 0.5 - (claim.crowdBackShare - 0.5) * 0.65));
  const fade = fadeVerdict({
    picks: claim.crowdSample,
    wins: Math.round(claim.crowdSample * crowdAccuracy),
  });

  // Uncertainty threshold widens dynamically when epistemic uncertainty, 3-way vig, or learned abstain rises
  const invDraw =
    claim.drawDecimalOdds != null && claim.drawDecimalOdds > 1.01
      ? 1 / clampDecimal(claim.drawDecimalOdds)
      : 0;
  const vigApprox = Math.max(
    0.015,
    1 / clampDecimal(claim.backDecimalOdds) +
      1 / clampDecimal(claim.opposingDecimalOdds) +
      invDraw -
      1,
  );
  const baseUncertaintyGate =
    hydrated.agentId === 'BAYES-LIVE'
      ? Math.max(0.024, f.epistemic_uncertainty * 1.15 + vigApprox * 0.25)
      : Math.max(0.019, f.epistemic_uncertainty * 0.85 + vigApprox * 0.2);
  const uncertaintyGate = Math.max(0.012, baseUncertaintyGate + (pAbstain - 0.333) * 0.015);

  const inventoryTax =
    hydrated.agentId === 'CITADEL-MM' ? f.active_exposure_norm * 0.028 : f.active_exposure_norm * 0.012;

  // LinUCB uncertainty exploration bonus for pregame Contextual Bandits (APEX-KELLY, SENTINEL-CLV)
  const isContextualBandit = hydrated.agentId === 'APEX-KELLY' || hydrated.agentId === 'SENTINEL-CLV';
  const ucbBonus = isContextualBandit ? Math.sqrt(Math.max(0, f.epistemic_uncertainty)) * 0.012 : 0;

  const backScore = f.devigged_edge + (backProb - 0.5) * 0.06 + ucbBonus - inventoryTax;
  const layScore =
    -f.devigged_edge +
    (0.5 - backProb) * 0.06 +
    ucbBonus +
    (fade.side === 'fade' ? fade.gap * 0.45 : 0) -
    inventoryTax;

  let side: ActionSide = 'ABSTAIN';
  let chosenProb = f.model_calibrated_prob;
  let chosenDecimal = claim.backDecimalOdds;

  if (pAbstain < 0.65) {
    if (backScore > uncertaintyGate && f.devigged_edge > 0.008 && backScore >= layScore && backProb >= 0.51) {
      if (!(hydrated.agentId === 'SENTINEL-CLV' && f.line_steam_pts < -0.3)) {
        side = 'BACK';
        chosenProb = Math.min(0.95, Math.max(0.05, f.model_calibrated_prob * 0.72 + backProb * 0.28));
        chosenDecimal = claim.backDecimalOdds;
      }
    } else if (
      layScore > uncertaintyGate &&
      (-f.devigged_edge > 0.006 || fade.side === 'fade') &&
      1 - backProb >= 0.51
    ) {
      side = 'LAY_FADE';
      chosenProb = Math.min(0.95, Math.max(0.05, (1 - f.model_calibrated_prob) * 0.72 + (1 - backProb) * 0.28));
      chosenDecimal = claim.layDecimalOdds;
    }
  }

  const edgeStrength = side === 'BACK' ? backScore : side === 'LAY_FADE' ? layScore : 0;
  const tierMult =
    hydrated.agentId === 'APEX-KELLY'
      ? edgeStrength * 22
      : hydrated.agentId === 'CITADEL-MM'
        ? edgeStrength * 16 * (1 - f.active_exposure_norm * 0.45)
        : edgeStrength * 18;
  const tier: StakeTier = side === 'ABSTAIN' ? 0 : quantizeTier(tierMult);
  const stakeFraction = sizeWithHouseRules(
    chosenProb,
    chosenDecimal,
    bankroll,
    tier,
    activeExposureFraction,
  );

  const calibratedBackProb = Math.min(0.95, Math.max(0.05, f.model_calibrated_prob * 0.78 + backProb * 0.22));
  return {
    side: stakeFraction <= 0 ? 'ABSTAIN' : side,
    mode: resolveMode(claim, stakeFraction <= 0 ? 'ABSTAIN' : side),
    stakeTier: stakeFraction <= 0 ? 0 : tier,
    stakeFraction,
    backProb: Number(calibratedBackProb.toFixed(4)),
    layProb: Number(pLay.toFixed(4)),
    abstainProb: Number(pAbstain.toFixed(4)),
    valueEstimate: Number(valueEst.toFixed(4)),
  };
}

/**
 * Single online actor-critic / gradient update after observing realized settlement `r_t`.
 * Returns L2 norm of parameter delta for CLI [LEARN] audit logging.
 */
export function updatePolicyFromSettlement(input: {
  policy: AgentPolicyState;
  transition: TransitionRecord;
  action: JointAction;
  rewardObjective: RewardObjectiveId;
  bankroll: number;
  activeExposureFraction: number;
  nextState?: RlStateVector;
  recentBufferForGbdt?: readonly TransitionRecord[];
}): { updatedPolicy: AgentPolicyState; tdError: number; paramDeltaL2: number; rewardScalar: number } {
  const { transition, action, rewardObjective, bankroll, activeExposureFraction } = input;
  const policy = hydratePolicyState(input.policy);
  const breakdown = evaluateReward({
    objective: rewardObjective,
    claim: transition.claim,
    state: transition.state,
    action,
    bankroll,
    activeExposureFraction,
  });

  // Baselines never adapt parameters
  if (
    policy.agentId === 'BTF-FAV' ||
    policy.agentId === 'LINEX-MOMENTUM' ||
    policy.agentId === 'REP-PUBLIC' ||
    policy.agentId === 'MC-PRIVILEGED'
  ) {
    return {
      updatedPolicy: { ...policy, stepsTrained: policy.stepsTrained + 1 },
      tdError: 0,
      paramDeltaL2: 0,
      rewardScalar: breakdown.scalar,
    };
  }

  // GBDT online incremental step every 30 settled samples using balanced top-profit recent exemplars
  if (policy.agentId === 'XGB-DISTILL') {
    let nextEnsemble = policy.gbdtEnsemble;
    let deltaL2 = 0;
    if (
      nextEnsemble &&
      input.recentBufferForGbdt &&
      input.recentBufferForGbdt.length >= 30 &&
      policy.stepsTrained % 30 === 29
    ) {
      const recent = input.recentBufferForGbdt.slice(-45);
      const pos = recent
        .filter((t) => t.oracleBackLabel === 1 && t.backUnitReturn > 0)
        .sort((a, b) => b.backUnitReturn - a.backUnitReturn)
        .slice(0, 6);
      const neg = recent
        .filter((t) => t.oracleBackLabel === 0 && t.layUnitReturn > 0)
        .sort((a, b) => b.layUnitReturn - a.layUnitReturn)
        .slice(0, 6);
      if (pos.length >= 3 && neg.length >= 3) {
        const balancedCount = Math.min(pos.length, neg.length);
        nextEnsemble = incrementalGbdtStep(nextEnsemble, [
          ...pos.slice(0, balancedCount),
          ...neg.slice(0, balancedCount),
        ]);
        deltaL2 = 0.025;
      }
    }
    const td = breakdown.scalar - action.valueEstimate;
    return {
      updatedPolicy: {
        ...policy,
        gbdtEnsemble: nextEnsemble,
        lastTdError: Number(td.toFixed(4)),
        stepsTrained: policy.stepsTrained + 1,
      },
      tdError: Number(td.toFixed(4)),
      paramDeltaL2: deltaL2,
      rewardScalar: breakdown.scalar,
    };
  }

  // 3-Action Softmax Actor-Critic TD(0) / Contextual Bandit update with trust-region regularization
  const x = transition.state.values;
  // Contextual Bandits (APEX-KELLY, SENTINEL-CLV) operate as 1-step bandits (gamma = 0) so pregame updates never bleed value estimates across unrelated matchups;
  // In-play MDP agents (BAYES-LIVE, CITADEL-MM) maintain multi-step gamma = 0.9 bootstrapping across sequential game states.
  const isContextualBandit = policy.agentId === 'APEX-KELLY' || policy.agentId === 'SENTINEL-CLV';
  const gamma = isContextualBandit ? 0 : 0.9;
  const vEst = dot(policy.criticWeights, x) + policy.criticBias;
  const vNext = (!isContextualBandit && input.nextState) ? dot(policy.criticWeights, input.nextState.values) + policy.criticBias : 0;
  const tdTarget = breakdown.scalar + (gamma > 0 && input.nextState ? gamma * vNext : 0);
  const tdError = Math.max(-3, Math.min(3, tdTarget - vEst));

  const lrCritic = 0.008;
  const lrActor = 0.004;
  const lrAbstain = 0.004;

  // Sample-adaptive prior decay: λ_n = λ_0 / sqrt(1 + N_steps / N_0), N_0 = 200
  const priorAnchor = 0.012 / Math.sqrt(1 + policy.stepsTrained / 200);
  const initPrior = initialWeightsForAgent(policy.agentId as AdaptiveAgentId);

  const nextCritic = [...policy.criticWeights];
  const nextActor = [...policy.actorWeights];
  const nextLayOffset = [...policy.layOffsetWeights];
  const nextAbstain = [...policy.abstainWeights];

  const zBack = dot(policy.actorWeights, x) + policy.actorBias;
  const zLay = -zBack + dot(policy.layOffsetWeights, x);
  const zAbstain = dot(policy.abstainWeights, x) + policy.abstainBias;
  const [pBack, pLay, pAbstain] = softmax3(zBack, zLay, zAbstain);

  const iBack = action.side === 'BACK' ? 1 : 0;
  const iLay = action.side === 'LAY_FADE' ? 1 : 0;
  const iAbstain = action.side === 'ABSTAIN' ? 1 : 0;

  const gZBack = iBack - pBack;
  const gZLay = iLay - pLay;
  const gZAbstain = iAbstain - pAbstain;

  const actorGradScale = tdError * (gZBack - gZLay);
  const layGradScale = tdError * gZLay;
  const abstainGradScale = tdError * gZAbstain;

  let sqDelta = 0;
  for (let i = 0; i < x.length; i += 1) {
    const dc = lrCritic * (tdError * x[i] - priorAnchor * (nextCritic[i] - initPrior.critic[i]));
    const da = lrActor * (actorGradScale * x[i] - priorAnchor * (nextActor[i] - initPrior.actor[i]));
    const dl = lrActor * (layGradScale * x[i] - priorAnchor * (nextLayOffset[i] - initPrior.layOffset[i]));
    const ds = lrAbstain * (abstainGradScale * x[i] - priorAnchor * (nextAbstain[i] - initPrior.abstain[i]));

    nextCritic[i] = Number((nextCritic[i] + dc).toFixed(6));
    nextActor[i] = Number(Math.max(-25, Math.min(25, nextActor[i] + da)).toFixed(6));
    nextLayOffset[i] = Number(Math.max(-12, Math.min(12, nextLayOffset[i] + dl)).toFixed(6));
    nextAbstain[i] = Number(Math.max(-20, Math.min(20, nextAbstain[i] + ds)).toFixed(6));
    sqDelta += dc * dc + da * da + dl * dl + ds * ds;
  }

  const dCriticBias = lrCritic * tdError * 0.5;
  const dActorBias = lrActor * (actorGradScale * 0.35 - priorAnchor * (policy.actorBias - initPrior.actorBias));
  const dAbstainBias =
    lrAbstain * (abstainGradScale * 0.35 - priorAnchor * (policy.abstainBias - initPrior.abstainBias));

  const nextCriticBias = Number(Math.max(-2, Math.min(2, policy.criticBias + dCriticBias)).toFixed(6));
  const nextActorBias = Number(Math.max(-2, Math.min(2, policy.actorBias + dActorBias)).toFixed(6));
  const nextAbstainBias = Number(Math.max(-2, Math.min(2, policy.abstainBias + dAbstainBias)).toFixed(6));
  sqDelta += dCriticBias * dCriticBias + dActorBias * dActorBias + dAbstainBias * dAbstainBias;

  return {
    updatedPolicy: {
      ...policy,
      actorWeights: nextActor,
      actorBias: nextActorBias,
      layOffsetWeights: nextLayOffset,
      abstainWeights: nextAbstain,
      abstainBias: nextAbstainBias,
      criticWeights: nextCritic,
      criticBias: nextCriticBias,
      lastTdError: Number(tdError.toFixed(4)),
      stepsTrained: policy.stepsTrained + 1,
    },
    tdError: Number(tdError.toFixed(4)),
    paramDeltaL2: Number(Math.sqrt(sqDelta).toFixed(5)),
    rewardScalar: breakdown.scalar,
  };
}

export function trainInitialGbdtForAgent(
  trainTransitions: readonly TransitionRecord[],
  valTransitions: readonly TransitionRecord[],
  customParamsOrSeed: Partial<GbdtHyperparams> | number = 20261124,
): TrainedGbdtEnsemble {
  const custom = typeof customParamsOrSeed === 'number' ? { seed: customParamsOrSeed } : customParamsOrSeed;
  return trainGbdtEnsemble(trainTransitions, valTransitions, custom);
}
