import { deviggedClv } from '../spec/clv.ts';
import { devigAuto } from '../spec/devig.ts';
import { clampDecimal } from '../spec/oddsMath.ts';
import { fadeVerdict } from '../scouting/fade.ts';
import type {
  ClaimRecord,
  JointAction,
  RewardObjectiveId,
  RlStateVector,
} from './types.ts';

export interface RewardBreakdown {
  scalar: number;
  unitReturn: number;
  netBankrollDelta: number;
  logWealthDelta: number;
  clvPct: number;
  inventoryPenalty: number;
  uncertaintyPenalty: number;
}

export const REWARD_OBJECTIVES: ReadonlyArray<{
  id: RewardObjectiveId;
  label: string;
  formulaSummary: string;
}> = [
  {
    id: 'LOG_WEALTH_KELLY',
    label: 'Log-Wealth Kelly Growth',
    formulaSummary: 'Δln(W_t) = ln(1 + f_t · r_t) − overbet variance drag',
  },
  {
    id: 'CLV_CALIBRATED_ACCURACY',
    label: 'CLV + Calibrated Log-Score',
    formulaSummary: 'CLV_t − Brier(p_t, y_t) + vig-cleared accuracy bonus',
  },
  {
    id: 'INVENTORY_RISK_SHARPE',
    label: 'Inventory-Risk Market Making',
    formulaSummary: 'f_t · r_t − λ·q_t² − adverse steam penalty',
  },
  {
    id: 'SELECTIVE_PRECISION_EDGE',
    label: 'Selective Precision & Abstain Gate',
    formulaSummary: 'Asymmetric FP penalty + uncertainty-zone ABSTAIN preservation',
  },
  {
    id: 'TOP_QUINTILE_DISTILLATION_LOSS',
    label: 'Top-20% Distillation Alignment',
    formulaSummary: 'Profit-weighted logistic alignment with top-quintile trajectories',
  },
];

export function computeRealizedUnitReturn(
  claim: ClaimRecord,
  action: JointAction,
): { unitReturn: number; activeDecimal: number; isWin: boolean | null } {
  if (action.side === 'ABSTAIN' || action.stakeFraction <= 0) {
    return { unitReturn: 0, activeDecimal: 1, isWin: null };
  }
  if (claim.settledOutcome === null) {
    // Push or void -> stake returned cleanly
    return { unitReturn: 0, activeDecimal: 1, isWin: null };
  }

  if (action.side === 'BACK') {
    const d = clampDecimal(claim.backDecimalOdds);
    const won = claim.settledOutcome === 1;
    return {
      unitReturn: won ? d - 1 : -1,
      activeDecimal: d,
      isWin: won,
    };
  }

  // LAY_FADE: taking counter side / laying public bias
  const d = clampDecimal(claim.layDecimalOdds);
  const won = claim.settledOutcome === 0;
  return {
    unitReturn: won ? d - 1 : -1,
    activeDecimal: d,
    isWin: won,
  };
}

export function computePostCloseClvPct(claim: ClaimRecord, action: JointAction): number {
  if (action.side === 'ABSTAIN') return 0;
  const taken = clampDecimal(
    action.side === 'BACK' ? claim.backDecimalOdds : claim.layDecimalOdds,
  );
  const dCloseBack = clampDecimal(claim.closingDecimalOdds);
  const dOpenBack = clampDecimal(claim.backDecimalOdds);
  const dOpenOpp = clampDecimal(claim.opposingDecimalOdds);
  const isThreeWay = claim.drawDecimalOdds != null && claim.drawDecimalOdds > 1.01;
  const dOpenDraw = isThreeWay ? clampDecimal(claim.drawDecimalOdds!) : null;

  const openPrices = dOpenDraw != null ? [dOpenBack, dOpenDraw, dOpenOpp] : [dOpenBack, dOpenOpp];
  const openOverround = Math.max(
    1.0,
    openPrices.reduce((acc, p) => acc + 1 / p, 0),
  );
  const closeBackImplied = 1 / dCloseBack;
  const nonBackOpenSum = Math.max(0.02, openOverround - 1 / dOpenBack);
  const nonBackCloseTarget = Math.max(0.02, openOverround - closeBackImplied);
  const scale = nonBackCloseTarget / nonBackOpenSum;

  const closeOpp = clampDecimal(
    1 / Math.min(0.95, Math.max(0.02, (1 / dOpenOpp) * scale)),
  );
  const closingPrices =
    dOpenDraw != null
      ? [
          dCloseBack,
          clampDecimal(1 / Math.min(0.95, Math.max(0.02, (1 / dOpenDraw) * scale))),
          closeOpp,
        ]
      : [dCloseBack, closeOpp];

  if (action.side === 'BACK') {
    const verdict = deviggedClv({
      takenPrice: taken,
      closingPrices,
      sideIndex: 0,
      marketType: claim.marketType,
      sport: claim.sport.toLowerCase(),
    });
    return verdict?.clvPct ?? 0;
  }

  // For 3-way 1x2 markets, LAY_FADE wins on BOTH Draw and Away (1 - pCloseBack)
  if (dOpenDraw != null) {
    const closeDevig = devigAuto(closingPrices, {
      marketType: claim.marketType,
      sport: claim.sport.toLowerCase(),
    });
    const pCloseBack = closeDevig
      ? closeDevig.probs[0]
      : Math.min(0.95, Math.max(0.05, closeBackImplied / openOverround));
    const pCloseLay = Math.max(0.04, 1 - pCloseBack);
    const verdict = deviggedClv({
      takenPrice: taken,
      closingPrices: [
        clampDecimal(1 / Math.max(0.04, pCloseBack)),
        clampDecimal(1 / pCloseLay),
      ],
      sideIndex: 1,
      method: 'multiplicative',
    });
    return verdict?.clvPct ?? 0;
  }

  const verdict = deviggedClv({
    takenPrice: taken,
    closingPrices,
    sideIndex: 1,
    marketType: claim.marketType,
    sport: claim.sport.toLowerCase(),
  });
  return verdict?.clvPct ?? 0;
}

export function evaluateReward(input: {
  objective: RewardObjectiveId;
  claim: ClaimRecord;
  state: RlStateVector;
  action: JointAction;
  bankroll: number;
  activeExposureFraction: number;
}): RewardBreakdown {
  const { objective, claim, state, action, bankroll, activeExposureFraction } = input;
  const { unitReturn } = computeRealizedUnitReturn(claim, action);
  const f = action.side === 'ABSTAIN' ? 0 : Math.max(0, Math.min(0.25, action.stakeFraction));
  const netReturnFraction = f * unitReturn;
  const netBankrollDelta = bankroll * netReturnFraction;

  // Geometric log-wealth change (strictly bounded away from -infinity)
  const logWealthDelta = Math.log(Math.max(0.05, 1 + netReturnFraction));
  const clvPct = computePostCloseClvPct(claim, action);

  // Market-making quadratic inventory risk penalty: -lambda * q_t^2 (from rl_for_market_making_in_sports_trading)
  const qNext = activeExposureFraction + f;
  const inventoryPenalty = 1.65 * (qNext * qNext);

  // Epistemic uncertainty vs edge penalty (from BSML_MLB_Live_Betting)
  const uncertainty = state.named.epistemic_uncertainty;
  const devigEdge = state.named.devigged_edge;
  const uncertaintyPenalty = action.side === 'ABSTAIN' ? 0 : Math.max(0, uncertainty - Math.abs(devigEdge)) * 0.85;

  // Adverse selection steam penalty: penalize backing against negative line steam
  const steamPts = state.named.line_steam_pts;
  const adverseSteam =
    action.side === 'BACK' && steamPts < -0.5
      ? Math.abs(steamPts) * 0.012
      : action.side === 'LAY_FADE' && steamPts > 0.5
        ? Math.abs(steamPts) * 0.012
        : 0;

  let scalar = 0;

  switch (objective) {
    case 'LOG_WEALTH_KELLY': {
      // Pure log-utility with subtle overbetting/adverse selection drag
      scalar = logWealthDelta * 100 - adverseSteam * 10;
      break;
    }

    case 'CLV_CALIBRATED_ACCURACY': {
      const outcome = claim.settledOutcome;
      const brierPenalty =
        outcome === null ? 0 : Math.pow(action.backProb - outcome, 2);
      if (action.side === 'ABSTAIN') {
        // Abstaining avoids bad Brier losses on noisy negative-edge lines
        scalar = -0.15 * brierPenalty + (devigEdge < 0 ? 0.15 : -0.08);
      } else {
        scalar = clvPct * 0.35 + netReturnFraction * 35 - brierPenalty * 2.2;
      }
      break;
    }

    case 'INVENTORY_RISK_SHARPE': {
      const crowdAccuracy = Math.min(0.75, Math.max(0.25, 0.5 - (claim.crowdBackShare - 0.5) * 0.65));
      const fade = fadeVerdict({
        picks: claim.crowdSample,
        wins: Math.round(claim.crowdSample * crowdAccuracy),
      });
      const fadeBonus =
        action.side === 'LAY_FADE' && fade.side === 'fade' ? 0.35 : 0;
      scalar = netReturnFraction * 100 - inventoryPenalty * 8 - adverseSteam * 15 + fadeBonus;
      break;
    }

    case 'SELECTIVE_PRECISION_EDGE': {
      if (action.side === 'ABSTAIN') {
        // Reward disciplined abstention when uncertainty exceeds edge or outcome would have lost
        const avoidedLoss =
          claim.settledOutcome === 0 && devigEdge > 0 ? 0.45 : uncertainty > Math.abs(devigEdge) ? 0.28 : -0.12;
        scalar = avoidedLoss;
      } else {
        // Asymmetric false-positive penalty (terawong & cliff precision focus)
        const fpPenalty = unitReturn < 0 ? 1.45 : 1.0;
        scalar = f * unitReturn * 100 * fpPenalty - uncertaintyPenalty * 10;
      }
      break;
    }

    case 'TOP_QUINTILE_DISTILLATION_LOSS': {
      const targetBack =
        claim.settledOutcome === 1 && devigEdge > 0.01 ? 1 : 0;
      const p = Math.min(1 - 1e-6, Math.max(1e-6, action.backProb));
      const logLik = targetBack === 1 ? Math.log(p) : Math.log(1 - p);
      scalar = netReturnFraction * 80 + logLik * 0.8 - uncertaintyPenalty * 4;
      break;
    }
  }

  return {
    scalar: Number(scalar.toFixed(6)),
    unitReturn: Number(unitReturn.toFixed(6)),
    netBankrollDelta: Number(netBankrollDelta.toFixed(2)),
    logWealthDelta: Number(logWealthDelta.toFixed(6)),
    clvPct: Number(clvPct.toFixed(2)),
    inventoryPenalty: Number(inventoryPenalty.toFixed(6)),
    uncertaintyPenalty: Number(uncertaintyPenalty.toFixed(6)),
  };
}
