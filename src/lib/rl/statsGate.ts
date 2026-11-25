import crypto from 'node:crypto';
import { normalCdf } from '../spec/sportModels.ts';
import { listProvenance } from '../spec/provenance.ts';
import type {
  ActionSide,
  AdaptiveAgentId,
  BaselineAgentId,
  ConfusionMetrics,
  KdePoint,
  KdeSummary,
  PolicyDeploymentRecord,
  RewardObjectiveId,
  RlSportKey,
  WilcoxonComparison,
} from './types.ts';

/**
 * Class-1 (`BACK`) vs Class-0 (`LAY_FADE` / `ABSTAIN`) Confusion Matrix diagnostics.
 * Surfaces Precision, Recall, and F1 separately per class so imbalanced accuracy
 * cannot mask weak BACK recall (Terawong & Cliff, ICAART 2024).
 */
export function computeConfusionMetrics(
  predictedSides: readonly ActionSide[],
  actualBackLabels: readonly (0 | 1 | null)[],
): ConfusionMetrics {
  let tp = 0;
  let tn = 0;
  let fp = 0;
  let fn = 0;
  let abstainCount = 0;
  let layTp = 0;
  let layFp = 0;
  let layFn = 0;

  const n = Math.min(predictedSides.length, actualBackLabels.length);
  for (let i = 0; i < n; i += 1) {
    const actual = actualBackLabels[i];
    if (actual === null) continue; // Void / push excluded from binary classification accuracy
    const side = predictedSides[i];
    if (side === 'ABSTAIN') {
      abstainCount += 1;
    }

    const predBack = side === 'BACK' ? 1 : 0;
    if (predBack === 1 && actual === 1) tp += 1;
    else if (predBack === 0 && actual === 0) tn += 1;
    else if (predBack === 1 && actual === 0) fp += 1;
    else fn += 1;

    if (side === 'LAY_FADE') {
      if (actual === 0) layTp += 1;
      else layFp += 1;
    } else if (actual === 0) {
      layFn += 1;
    }
  }

  const total = tp + tn + fp + fn;
  const activeTotal = Math.max(0, total - abstainCount);
  const safeDiv = (num: number, den: number) => (den > 0 ? Number((num / den).toFixed(4)) : 0);

  const c1Prec = safeDiv(tp, tp + fp);
  const c1Rec = safeDiv(tp, tp + fn);
  const c1F1 = c1Prec + c1Rec > 0 ? Number(((2 * c1Prec * c1Rec) / (c1Prec + c1Rec)).toFixed(4)) : 0;

  const c0Prec = safeDiv(tn, tn + fn);
  const c0Rec = safeDiv(tn, tn + fp);
  const c0F1 = c0Prec + c0Rec > 0 ? Number(((2 * c0Prec * c0Rec) / (c0Prec + c0Rec)).toFixed(4)) : 0;

  const layPrec = safeDiv(layTp, layTp + layFp);
  const layRec = safeDiv(layTp, layTp + layFn);
  const layF1 = layPrec + layRec > 0 ? Number(((2 * layPrec * layRec) / (layPrec + layRec)).toFixed(4)) : 0;

  return {
    tp,
    tn,
    fp,
    fn,
    total,
    activeTotal,
    abstainCount,
    abstainRate: safeDiv(abstainCount, total),
    accuracy: safeDiv(tp + tn, total),
    class1Back: {
      precision: c1Prec,
      recall: c1Rec,
      f1: c1F1,
      support: tp + fn,
    },
    class0LayNoBet: {
      precision: c0Prec,
      recall: c0Rec,
      f1: c0F1,
      support: tn + fp,
    },
    class0LayOnly: {
      precision: layPrec,
      recall: layRec,
      f1: layF1,
      support: layTp + layFn,
    },
  };
}

/**
 * Gaussian Kernel Density Estimation (KDE) + Jarque-Bera non-normality diagnostic
 * for non-Gaussian sports-betting PnL distributions.
 */
export function computePnlKde(samples: readonly number[], gridPoints = 24): KdeSummary {
  const clean = samples.filter((v) => Number.isFinite(v));
  const n = clean.length;
  if (n === 0) {
    return {
      n: 0,
      mean: 0,
      median: 0,
      stdDev: 0,
      skewness: 0,
      excessKurtosis: 0,
      jarqueBeraStat: 0,
      jarqueBeraPValue: 1,
      isNonNormal: false,
      points: [],
    };
  }

  const sorted = [...clean].sort((a, b) => a - b);
  const mean = clean.reduce((acc, v) => acc + v, 0) / n;
  const median = n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;

  let m2 = 0;
  let m3 = 0;
  let m4 = 0;
  for (const x of clean) {
    const d = x - mean;
    const d2 = d * d;
    m2 += d2;
    m3 += d2 * d;
    m4 += d2 * d2;
  }
  const variance = m2 / n;
  const stdDev = Math.sqrt(Math.max(0, variance));
  const skewness = stdDev > 1e-9 ? m3 / n / Math.pow(stdDev, 3) : 0;
  const excessKurtosis = stdDev > 1e-9 ? m4 / n / Math.pow(stdDev, 4) - 3 : 0;

  // Jarque-Bera statistic follows chi-square(2) under normality: P(chi^2_2 >= jb) = exp(-jb / 2)
  const jbStat = (n / 6) * (skewness * skewness + (excessKurtosis * excessKurtosis) / 4);
  const jbPValue = Math.min(1, Math.max(0, Math.exp(-jbStat / 2)));
  const isNonNormal = jbPValue < 0.05 || Math.abs(skewness) > 0.35 || Math.abs(excessKurtosis) > 0.6;

  const minX = sorted[0];
  const maxX = sorted[sorted.length - 1];
  const iqr = sorted[Math.floor(n * 0.75)] - sorted[Math.floor(n * 0.25)];
  const scale = Math.min(stdDev > 1e-6 ? stdDev : 1, iqr > 1e-6 ? iqr / 1.34 : stdDev || 1);
  const bandwidth = Math.max(1e-3, 0.9 * scale * Math.pow(Math.max(2, n), -0.2));

  const lo = minX - bandwidth * 1.5;
  const hi = maxX + bandwidth * 1.5;
  const span = Math.max(1e-3, hi - lo);
  const step = span / Math.max(4, gridPoints - 1);
  const normConst = 1 / (n * bandwidth * Math.sqrt(2 * Math.PI));

  const points: KdePoint[] = [];
  for (let i = 0; i < gridPoints; i += 1) {
    const x = lo + i * step;
    let sumK = 0;
    for (const s of clean) {
      const z = (x - s) / bandwidth;
      sumK += Math.exp(-0.5 * z * z);
    }
    points.push({
      x: Number(x.toFixed(4)),
      density: Number((normConst * sumK).toFixed(6)),
    });
  }

  return {
    n,
    mean: Number(mean.toFixed(4)),
    median: Number(median.toFixed(4)),
    stdDev: Number(stdDev.toFixed(4)),
    skewness: Number(skewness.toFixed(4)),
    excessKurtosis: Number(excessKurtosis.toFixed(4)),
    jarqueBeraStat: Number(jbStat.toFixed(4)),
    jarqueBeraPValue: Number(jbPValue.toFixed(6)),
    isNonNormal,
    points,
  };
}

/**
 * Aggregates chronological per-claim returns into non-overlapping multi-game slate
 * blocks (Terawong & Cliff session-level evaluation) so selective abstention does not
 * artificially rank 0.00 abstains below high-frequency losing baselines.
 */
export function aggregateSlateBlocks(
  pnlSeries: readonly number[],
  blockSize = 10,
  minBlocks = 12,
): number[] {
  if (pnlSeries.length === 0) return [];
  const safeMin = Math.max(4, Math.floor(minBlocks));
  if (pnlSeries.length <= safeMin) return [...pnlSeries];
  const step = Math.max(
    1,
    Math.min(Math.floor(blockSize), Math.floor(pnlSeries.length / safeMin)),
  );
  const blocks: number[] = [];
  for (let i = 0; i < pnlSeries.length; i += step) {
    const slice = pnlSeries.slice(i, i + step);
    if (slice.length === 0) continue;
    const sum = slice.reduce((acc, v) => acc + v, 0);
    if (blocks.length >= safeMin && slice.length < Math.ceil(step / 2)) {
      blocks[blocks.length - 1] = Number((blocks[blocks.length - 1] + sum).toFixed(6));
    } else {
      blocks.push(Number(sum.toFixed(6)));
    }
  }
  return blocks;
}

/**
 * Tie-corrected one-sided Wilcoxon-Mann-Whitney U-test:
 * Tests H1 that `candidatePnls` stochastically exceeds `baselinePnls`.
 */
export function wilcoxonMannWhitneyOneSided(
  candidatePnls: readonly number[],
  baselinePnls: readonly number[],
  baselineId: BaselineAgentId,
): WilcoxonComparison {
  const n1 = candidatePnls.length;
  const n2 = baselinePnls.length;
  if (n1 === 0 || n2 === 0) {
    return {
      baselineId,
      nCandidate: n1,
      nBaseline: n2,
      uStatistic: 0,
      zScore: 0,
      pValueOneSided: 1,
      significantAt05: false,
      significantAt01: false,
      medianDelta: 0,
    };
  }

  const combined: Array<{ val: number; group: 1 | 2 }> = [];
  for (const val of candidatePnls) combined.push({ val, group: 1 });
  for (const val of baselinePnls) combined.push({ val, group: 2 });
  combined.sort((a, b) => a.val - b.val);

  const N = n1 + n2;
  let rankSum1 = 0;
  let tieCorrectionSum = 0;

  let i = 0;
  while (i < N) {
    let j = i + 1;
    while (j < N && Math.abs(combined[j].val - combined[i].val) <= 1e-12) {
      j += 1;
    }
    const tieCount = j - i;
    const avgRank = (i + 1 + j) / 2;
    for (let k = i; k < j; k += 1) {
      if (combined[k].group === 1) rankSum1 += avgRank;
    }
    if (tieCount > 1) {
      tieCorrectionSum += tieCount * tieCount * tieCount - tieCount;
    }
    i = j;
  }

  const u1 = rankSum1 - (n1 * (n1 + 1)) / 2;
  const meanU = (n1 * n2) / 2;
  const tieTerm = N > 1 ? tieCorrectionSum / (N * (N - 1)) : 0;
  const varianceU = ((n1 * n2) / 12) * Math.max(1e-9, N + 1 - tieTerm);
  const sigmaU = Math.sqrt(varianceU);

  // Continuity correction toward 0
  const diff = u1 - meanU;
  const cc = diff > 0.5 ? diff - 0.5 : diff < -0.5 ? diff + 0.5 : 0;
  const zScore = sigmaU > 1e-9 ? cc / sigmaU : 0;
  const pValueOneSided = Math.min(1, Math.max(0, 1 - normalCdf(zScore, 0, 1)));

  const sorted1 = [...candidatePnls].sort((a, b) => a - b);
  const sorted2 = [...baselinePnls].sort((a, b) => a - b);
  const med1 = sorted1[Math.floor(sorted1.length / 2)] ?? 0;
  const med2 = sorted2[Math.floor(sorted2.length / 2)] ?? 0;

  return {
    baselineId,
    nCandidate: n1,
    nBaseline: n2,
    uStatistic: Number(u1.toFixed(2)),
    zScore: Number(zScore.toFixed(4)),
    pValueOneSided: Number(pValueOneSided.toFixed(6)),
    significantAt05: pValueOneSided < 0.05,
    significantAt01: pValueOneSided < 0.01,
    medianDelta: Number((med1 - med2).toFixed(4)),
  };
}

export interface PromotionGateEvaluation {
  eligible: boolean;
  reasons: string[];
  worstBaselinePValue: number;
}

export function evaluatePromotionGate(input: {
  sampleCount: number;
  wilcoxon: readonly WilcoxonComparison[];
  ece: number;
  netProfitPct: number;
  confusion: ConfusionMetrics;
  pThreshold?: number;
}): PromotionGateEvaluation {
  const pThreshold = input.pThreshold ?? 0.05;
  const reasons: string[] = [];

  if (input.sampleCount < 25) {
    reasons.push(`Insufficient out-of-sample transitions (${input.sampleCount} < 25).`);
  }
  if (input.confusion.activeTotal < 15) {
    reasons.push(`Insufficient active non-abstain trades (${input.confusion.activeTotal} < 15).`);
  }
  const worstP =
    input.wilcoxon.length > 0
      ? Math.max(...input.wilcoxon.map((w) => w.pValueOneSided))
      : 1;
  if (worstP >= pThreshold) {
    reasons.push(`Wilcoxon U-test worst baseline p=${worstP.toFixed(4)} >= ${pThreshold}.`);
  }
  if (input.ece > 0.14) {
    reasons.push(`Calibration ECE (${input.ece.toFixed(4)}) exceeds 0.1400 guardrail.`);
  }
  if (input.netProfitPct <= 0) {
    reasons.push(`Out-of-sample net return (${input.netProfitPct.toFixed(2)}%) must be positive.`);
  }
  const backAttempted = input.confusion.tp + input.confusion.fp;
  const layAttempted = Math.max(0, input.confusion.activeTotal - backAttempted);
  if (
    (backAttempted > 0 && input.confusion.class1Back.precision < 0.45) ||
    input.confusion.class0LayNoBet.precision < 0.45 ||
    (layAttempted >= 5 && input.confusion.class0LayOnly.precision < 0.45)
  ) {
    reasons.push('Dual-class precision below 0.4500 minimum threshold.');
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    worstBaselinePValue: Number(worstP.toFixed(6)),
  };
}

/**
 * Stamps cryptographic SHA-256 provenance onto a promoted policy referencing
 * canonical DVKBets spec provenance rules (`src/lib/spec/provenance.ts`).
 */
export function stampPolicyProvenance(input: {
  sport: RlSportKey;
  isolationKey: string;
  agentId: AdaptiveAgentId;
  rewardObjective: RewardObjectiveId;
  wilcoxonPValue: number;
  calibrationEce: number;
  class1Precision: number;
  class1Recall: number;
  earlyStoppedRound: number | null;
  netProfitPct: number;
  parameterFingerprint: string;
}): PolicyDeploymentRecord {
  const deployedAt = new Date().toISOString();
  const canonicalRules = listProvenance()
    .map((p) => p.repoRef)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .slice(0, 6);

  const hashPayload = JSON.stringify({
    sport: input.sport,
    isolationKey: input.isolationKey,
    agentId: input.agentId,
    rewardObjective: input.rewardObjective,
    wilcoxonPValue: input.wilcoxonPValue,
    calibrationEce: input.calibrationEce,
    parameterFingerprint: input.parameterFingerprint,
    canonicalRules,
  });

  const provenanceHash = crypto.createHash('sha256').update(hashPayload).digest('hex');

  return {
    sport: input.sport,
    isolationKey: input.isolationKey,
    agentId: input.agentId,
    rewardObjective: input.rewardObjective,
    deployedAt,
    provenanceHash,
    provenanceRuleRefs: canonicalRules,
    wilcoxonPValue: input.wilcoxonPValue,
    calibrationEce: input.calibrationEce,
    class1Precision: input.class1Precision,
    class1Recall: input.class1Recall,
    earlyStoppedRound: input.earlyStoppedRound,
    netProfitPct: input.netProfitPct,
  };
}
