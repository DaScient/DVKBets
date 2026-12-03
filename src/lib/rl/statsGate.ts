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
  HolmBonferroniItem,
  HolmBonferroniResult,
  DoublyRobustSample,
  DoublyRobustUpliftResult,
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

/**
 * Holm-Bonferroni step-down multiplicity correction across multiple baseline comparisons.
 * Controls the Family-Wise Error Rate (FWER) <= alpha without assuming test independence.
 */
export function computeHolmBonferroniWilcoxon(
  candidatePnls: readonly number[],
  baselines: ReadonlyArray<{ baselineId: string; pnls: readonly number[] }>,
  familyWiseAlpha = 0.05,
): HolmBonferroniResult {
  const m = baselines.length;
  if (m === 0) {
    return {
      familyWiseAlpha,
      comparisonsCount: 0,
      adjustedComparisons: [],
      worstRawPValue: 0,
      worstAdjustedPValue: 0,
      allSignificant: true,
      rejectedHypothesesCount: 0,
    };
  }

  // 1. Compute raw Wilcoxon U-tests for each baseline
  const rawResults = baselines.map((b) => {
    const w = wilcoxonMannWhitneyOneSided(candidatePnls, b.pnls, b.baselineId as any);
    return {
      baselineId: b.baselineId,
      rawPValue: w.pValueOneSided,
      uStatistic: w.uStatistic,
      zScore: w.zScore,
      medianDelta: w.medianDelta,
    };
  });

  // 2. Sort by raw p-value ascending: p_(1) <= p_(2) <= ... <= p_(m)
  const sorted = [...rawResults].sort((a, b) => a.rawPValue - b.rawPValue);

  // 3. Step-down Holm adjustment: p_adj(k) = max_{j <= k} min(1, (m - j + 1) * p_raw(j))
  let runningMax = 0;
  let allSig = true;
  let rejectedCount = 0;
  let stepDownHalted = false;

  const adjustedItems: HolmBonferroniItem[] = [];

  for (let k = 1; k <= m; k += 1) {
    const item = sorted[k - 1];
    const multiplier = m - k + 1;
    const alphaThreshold = familyWiseAlpha / multiplier;
    const nominalAdj = Math.min(1, multiplier * item.rawPValue);
    runningMax = Math.max(runningMax, nominalAdj);
    const adjustedPValue = Number(runningMax.toFixed(6));

    if (!stepDownHalted && item.rawPValue <= alphaThreshold) {
      rejectedCount += 1;
    } else {
      stepDownHalted = true;
    }

    const significant = adjustedPValue < familyWiseAlpha;
    if (!significant) {
      allSig = false;
    }

    adjustedItems.push({
      baselineId: item.baselineId,
      rawPValue: Number(item.rawPValue.toFixed(6)),
      adjustedPValue,
      rank: k,
      alphaThreshold: Number(alphaThreshold.toFixed(6)),
      significant,
      uStatistic: item.uStatistic,
      zScore: item.zScore,
      medianDelta: item.medianDelta,
    });
  }

  const worstRaw = Math.max(...rawResults.map((r) => r.rawPValue));
  const worstAdj = Math.max(...adjustedItems.map((a) => a.adjustedPValue));

  return {
    familyWiseAlpha,
    comparisonsCount: m,
    adjustedComparisons: adjustedItems,
    worstRawPValue: Number(worstRaw.toFixed(6)),
    worstAdjustedPValue: Number(worstAdj.toFixed(6)),
    allSignificant: allSig && rejectedCount === m,
    rejectedHypothesesCount: rejectedCount,
  };
}

/**
 * Off-Policy Evaluation (OPE) via Doubly Robust (DR) Estimator for Champion-vs-Challenger.
 * Combines Direct Method (reward outcome regression proxy) and Inverse Propensity Scoring (IPS).
 *
 * For each transition i:
 *  v_i(pi) = sum_{a} pi(a|s) Q_hat(s, a) + [ pi(a_i|s) / max(p_0(a_i|s), eps) ] * ( Y_i - Q_hat(s, a_i) )
 *
 * Uplift: Delta^{DR} = V^{DR}(pi_challenger) - V^{DR}(pi_champion)
 * SE(Delta^{DR}) = sqrt( Var(delta_i) / N )
 */
export function computeDoublyRobustUplift(
  samples: readonly DoublyRobustSample[],
  options: {
    propensityClipFloor?: number;
    maxWeightThreshold?: number;
    alpha?: number;
  } = {},
): DoublyRobustUpliftResult {
  const eps = options.propensityClipFloor ?? 0.04;
  const maxWeightLimit = options.maxWeightThreshold ?? 25;
  const n = samples.length;

  if (n < 10) {
    return {
      championValue: 0,
      challengerValue: 0,
      uplift: 0,
      upliftPercent: 0,
      standardError: 0,
      zScore: 0,
      pValueOneSided: 1,
      ciLower95: 0,
      ciUpper95: 0,
      significantAt05: false,
      sampleCount: n,
      maxPropensityWeight: 0,
      weightVariance: 0,
      effectiveSampleSize: 0,
      eligible: false,
      reasons: [`Insufficient sample count for doubly robust evaluation (${n} < 10).`],
    };
  }

  const champValues: number[] = [];
  const challValues: number[] = [];
  const deltas: number[] = [];
  const weights: number[] = [];

  for (const s of samples) {
    const oddsBack = Math.max(1.01, s.openDecimalOdds);
    const oddsLay = Math.max(1.01, s.layDecimalOdds ?? (oddsBack / (oddsBack - 1)));
    const p = Math.max(0.01, Math.min(0.99, s.modelProb));

    // Direct Method Q_hat model
    const qBack = p * (oddsBack - 1) - (1 - p) * 1.0;
    const qLay = (1 - p) * (oddsLay - 1) - p * 1.0;
    const qAbstain = 0;

    const actionObserved = s.observedAction;
    const y = s.realizedUnitReturn;

    // Direct Method expectations
    const dmChamp =
      s.championProbs.back * qBack +
      s.championProbs.lay * qLay +
      s.championProbs.abstain * qAbstain;

    const dmChall =
      s.challengerProbs.back * qBack +
      s.challengerProbs.lay * qLay +
      s.challengerProbs.abstain * qAbstain;

    // Propensity and observed Q
    let p0 = 0.3333;
    let qObs = 0;
    let piChampObs = s.championProbs.abstain;
    let piChallObs = s.challengerProbs.abstain;

    if (actionObserved === 'BACK') {
      p0 = s.loggingProbs.back;
      qObs = qBack;
      piChampObs = s.championProbs.back;
      piChallObs = s.challengerProbs.back;
    } else if (actionObserved === 'LAY_FADE') {
      p0 = s.loggingProbs.lay;
      qObs = qLay;
      piChampObs = s.championProbs.lay;
      piChallObs = s.challengerProbs.lay;
    } else {
      p0 = s.loggingProbs.abstain;
      qObs = qAbstain;
    }

    const safeP0 = Math.max(eps, p0);
    const residual = y - qObs;

    const wChamp = piChampObs / safeP0;
    const wChall = piChallObs / safeP0;

    const drChamp_i = dmChamp + wChamp * residual;
    const drChall_i = dmChall + wChall * residual;

    champValues.push(drChamp_i);
    challValues.push(drChall_i);
    deltas.push(drChall_i - drChamp_i);
    weights.push(wChall);
  }

  const vChamp = champValues.reduce((a, b) => a + b, 0) / n;
  const vChall = challValues.reduce((a, b) => a + b, 0) / n;
  const meanUplift = vChall - vChamp;

  // Variance of paired differences
  let sumSqDiff = 0;
  for (const d of deltas) {
    const diff = d - meanUplift;
    sumSqDiff += diff * diff;
  }
  const variance = sumSqDiff / Math.max(1, n - 1);
  const se = Math.sqrt(Math.max(1e-12, variance / n));

  const zScore = se > 1e-9 ? meanUplift / se : 0;
  const pValueOneSided = Math.min(1, Math.max(0, 1 - normalCdf(zScore, 0, 1)));

  const ciLower95 = meanUplift - 1.96 * se;
  const ciUpper95 = meanUplift + 1.96 * se;

  // Kish's Effective Sample Size for importance weights
  const sumW = weights.reduce((a, b) => a + b, 0);
  const sumW2 = weights.reduce((a, b) => a + b * b, 0);
  const ess = sumW2 > 1e-9 ? (sumW * sumW) / sumW2 : 0;
  const maxW = Math.max(...weights);
  const meanW = sumW / n;
  const varW = weights.reduce((a, b) => a + (b - meanW) * (b - meanW), 0) / Math.max(1, n - 1);

  const baselineScale = Math.abs(vChamp) > 1e-4 ? Math.abs(vChamp) : 1;
  const upliftPct = Number(((meanUplift / baselineScale) * 100).toFixed(2));

  // Eligibility evaluation
  const reasons: string[] = [];
  if (meanUplift <= 0) {
    reasons.push(`Challenger Doubly Robust uplift is negative or zero (${meanUplift.toFixed(4)} <= 0).`);
  }
  if (pValueOneSided >= 0.05) {
    reasons.push(`Doubly Robust uplift p-value (${pValueOneSided.toFixed(4)}) is not significant at 0.05 level.`);
  }
  if (maxW > maxWeightLimit) {
    reasons.push(`Maximum propensity weight (${maxW.toFixed(2)}) exceeds stability threshold (${maxWeightLimit}).`);
  }
  if (ess / n < 0.20) {
    reasons.push(`Effective sample size ratio (${(ess / n).toFixed(2)}) is below 0.20 propensity floor.`);
  }

  return {
    championValue: Number(vChamp.toFixed(4)),
    challengerValue: Number(vChall.toFixed(4)),
    uplift: Number(meanUplift.toFixed(4)),
    upliftPercent: upliftPct,
    standardError: Number(se.toFixed(4)),
    zScore: Number(zScore.toFixed(4)),
    pValueOneSided: Number(pValueOneSided.toFixed(6)),
    ciLower95: Number(ciLower95.toFixed(4)),
    ciUpper95: Number(ciUpper95.toFixed(4)),
    significantAt05: pValueOneSided < 0.05 && meanUplift > 0,
    sampleCount: n,
    maxPropensityWeight: Number(maxW.toFixed(2)),
    weightVariance: Number(varW.toFixed(4)),
    effectiveSampleSize: Number(ess.toFixed(1)),
    eligible: reasons.length === 0,
    reasons,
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
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(message: string): string {
  const bytes = new TextEncoder().encode(message);
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => ((x >>> n) | (x << (32 - n))) >>> 0;

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => (v >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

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

  const provenanceHash = sha256Hex(hashPayload);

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
