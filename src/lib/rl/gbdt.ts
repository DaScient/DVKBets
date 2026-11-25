import {
  STATE_FEATURE_NAMES,
  type FeatureImportanceEntry,
  type StateFeatureName,
  type TransitionRecord,
} from './types.ts';

export interface GbdtHyperparams {
  eta: number;
  maxDepth: number;
  colsampleBytree: number;
  subsample: number;
  gamma: number;
  regLambda: number;
  maxTrees: number;
  earlyStoppingRounds: number;
  minChildHessian: number;
  seed: number;
}

export const DEFAULT_GBDT_PARAMS: GbdtHyperparams = {
  eta: 0.14,
  maxDepth: 3,
  colsampleBytree: 0.75,
  subsample: 0.85,
  gamma: 0.18,
  regLambda: 1.5,
  maxTrees: 42,
  earlyStoppingRounds: 6,
  minChildHessian: 1.2,
  seed: 20261124,
};

interface TreeNode {
  isLeaf: boolean;
  leafWeight: number;
  featureIndex: number;
  threshold: number;
  left?: TreeNode;
  right?: TreeNode;
}

export interface TrainedGbdtEnsemble {
  baseMargin: number;
  params: GbdtHyperparams;
  trees: TreeNode[];
  earlyStoppedRound: number;
  bestValidationLogLoss: number;
  splitCounts: Record<StateFeatureName, number>;
  fScores: FeatureImportanceEntry[];
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sigmoid(z: number): number {
  if (z >= 30) return 1 - 1e-12;
  if (z <= -30) return 1e-12;
  return 1 / (1 + Math.exp(-z));
}

function binaryLogLoss(
  labels: readonly (0 | 1)[],
  logits: readonly number[],
  weights?: readonly number[],
): number {
  if (labels.length === 0) return 0;
  let total = 0;
  let weightSum = 0;
  for (let i = 0; i < labels.length; i += 1) {
    const w = weights ? weights[i] : 1;
    const p = Math.min(1 - 1e-12, Math.max(1e-12, sigmoid(logits[i])));
    total -= w * (labels[i] === 1 ? Math.log(p) : Math.log(1 - p));
    weightSum += w;
  }
  return Number((total / Math.max(1e-9, weightSum)).toFixed(6));
}

function emptySplitCounts(): Record<StateFeatureName, number> {
  return Object.fromEntries(
    STATE_FEATURE_NAMES.map((name) => [name, 0]),
  ) as Record<StateFeatureName, number>;
}

function accumulateNodeSplits(
  node: TreeNode | undefined,
  counts: Record<StateFeatureName, number>,
): void {
  if (!node || node.isLeaf) return;
  const fname = STATE_FEATURE_NAMES[node.featureIndex];
  if (fname) counts[fname] = (counts[fname] ?? 0) + 1;
  accumulateNodeSplits(node.left, counts);
  accumulateNodeSplits(node.right, counts);
}

export function computeSplitCountsFromTrees(
  trees: readonly TreeNode[],
): Record<StateFeatureName, number> {
  const counts = emptySplitCounts();
  for (const tree of trees) {
    accumulateNodeSplits(tree, counts);
  }
  return counts;
}

function shrinkTreeLeaves(node: TreeNode, factor: number): TreeNode {
  return {
    ...node,
    leafWeight: node.leafWeight * factor,
    left: node.left ? shrinkTreeLeaves(node.left, factor) : undefined,
    right: node.right ? shrinkTreeLeaves(node.right, factor) : undefined,
  };
}

function buildFeatureImportance(splitCounts: Record<StateFeatureName, number>): FeatureImportanceEntry[] {
  const totalSplits = Object.values(splitCounts).reduce((acc, v) => acc + v, 0);
  return STATE_FEATURE_NAMES.map((feature) => ({
    feature,
    fScore: splitCounts[feature] ?? 0,
    normalizedPct: totalSplits > 0 ? Number((((splitCounts[feature] ?? 0) / totalSplits) * 100).toFixed(2)) : 0,
  })).sort((a, b) => b.fScore - a.fScore || a.feature.localeCompare(b.feature));
}

function predictTree(node: TreeNode, x: readonly number[]): number {
  let cur: TreeNode = node;
  while (!cur.isLeaf) {
    const val = x[cur.featureIndex] ?? 0;
    cur = val <= cur.threshold ? (cur.left ?? cur) : (cur.right ?? cur);
    if (cur.isLeaf || (!cur.left && !cur.right)) break;
  }
  return cur.leafWeight;
}

export function predictGbdtProb(model: TrainedGbdtEnsemble, x: readonly number[]): { prob: number; margin: number } {
  let margin = model.baseMargin;
  for (const tree of model.trees) {
    margin += model.params.eta * predictTree(tree, x);
  }
  return {
    prob: Number(sigmoid(margin).toFixed(6)),
    margin: Number(margin.toFixed(6)),
  };
}

function buildExactTree(
  indices: readonly number[],
  features: readonly (readonly number[])[],
  grads: readonly number[],
  hess: readonly number[],
  featureCandidates: readonly number[],
  depth: number,
  params: GbdtHyperparams,
): TreeNode {
  let sumG = 0;
  let sumH = 0;
  for (const idx of indices) {
    sumG += grads[idx];
    sumH += hess[idx];
  }

  const leafWeight = -sumG / (sumH + params.regLambda);
  if (depth >= params.maxDepth || indices.length < 4 || sumH < params.minChildHessian * 2) {
    return { isLeaf: true, leafWeight, featureIndex: -1, threshold: 0 };
  }

  const parentScore = (sumG * sumG) / (sumH + params.regLambda);
  let bestGain = 0;
  let bestFeature = -1;
  let bestThreshold = 0;
  let bestLeft: number[] = [];
  let bestRight: number[] = [];

  for (const fIdx of featureCandidates) {
    const sorted = [...indices].sort((a, b) => features[a][fIdx] - features[b][fIdx]);
    let leftG = 0;
    let leftH = 0;

    for (let i = 0; i < sorted.length - 1; i += 1) {
      const idx = sorted[i];
      const nextIdx = sorted[i + 1];
      leftG += grads[idx];
      leftH += hess[idx];

      if (Math.abs(features[idx][fIdx] - features[nextIdx][fIdx]) < 1e-9) continue;

      const rightG = sumG - leftG;
      const rightH = sumH - leftH;
      if (leftH < params.minChildHessian || rightH < params.minChildHessian) continue;

      const gain =
        0.5 *
          ((leftG * leftG) / (leftH + params.regLambda) +
            (rightG * rightG) / (rightH + params.regLambda) -
            parentScore) -
        params.gamma;

      if (gain > bestGain) {
        bestGain = gain;
        bestFeature = fIdx;
        bestThreshold = (features[idx][fIdx] + features[nextIdx][fIdx]) / 2;
        bestLeft = sorted.slice(0, i + 1);
        bestRight = sorted.slice(i + 1);
      }
    }
  }

  if (bestFeature < 0 || bestLeft.length === 0 || bestRight.length === 0) {
    return { isLeaf: true, leafWeight, featureIndex: -1, threshold: 0 };
  }

  return {
    isLeaf: false,
    leafWeight,
    featureIndex: bestFeature,
    threshold: bestThreshold,
    left: buildExactTree(bestLeft, features, grads, hess, featureCandidates, depth + 1, params),
    right: buildExactTree(bestRight, features, grads, hess, featureCandidates, depth + 1, params),
  };
}

/**
 * Trains a regularized binary:logistic XGBoost-style ensemble with chronological
 * early stopping and exact split-frequency F-scores.
 */
export function trainGbdtEnsemble(
  trainTransitions: readonly TransitionRecord[],
  valTransitions: readonly TransitionRecord[],
  customParams: Partial<GbdtHyperparams> = {},
): TrainedGbdtEnsemble {
  const params: GbdtHyperparams = { ...DEFAULT_GBDT_PARAMS, ...customParams };
  const rng = mulberry32(params.seed);

  if (trainTransitions.length === 0) {
    const counts = emptySplitCounts();
    return {
      baseMargin: 0,
      params,
      trees: [],
      earlyStoppedRound: 0,
      bestValidationLogLoss: 0.693147,
      splitCounts: counts,
      fScores: buildFeatureImportance(counts),
    };
  }

  const XTrain = trainTransitions.map((t) => t.state.values);
  const yTrain = trainTransitions.map((t) => t.oracleBackLabel);
  const weights = trainTransitions.map((t) => 1 + Math.max(0, t.oracleProfitProxy) * 0.45);

  const XVal = valTransitions.map((t) => t.state.values);
  const yVal = valTransitions.map((t) => t.oracleBackLabel);

  // Align baseMargin prior with weighted training target distribution
  let weightedPos = 0;
  let totalTrainWeight = 0;
  for (let i = 0; i < yTrain.length; i += 1) {
    weightedPos += yTrain[i] * weights[i];
    totalTrainWeight += weights[i];
  }
  const posRate = totalTrainWeight > 0 ? weightedPos / totalTrainWeight : 0.5;
  const clampedPos = Math.min(0.92, Math.max(0.08, posRate));
  const baseMargin = Math.log(clampedPos / (1 - clampedPos));

  const trainLogits = new Array<number>(XTrain.length).fill(baseMargin);
  const valLogits = new Array<number>(XVal.length).fill(baseMargin);

  const trees: TreeNode[] = [];
  let bestValLoss =
    yVal.length > 0
      ? binaryLogLoss(yVal, valLogits)
      : binaryLogLoss(yTrain, trainLogits, weights);
  let bestRound = 0;
  let staleRounds = 0;

  for (let round = 1; round <= params.maxTrees; round += 1) {
    const grads = new Array<number>(XTrain.length);
    const hess = new Array<number>(XTrain.length);
    for (let i = 0; i < XTrain.length; i += 1) {
      const p = sigmoid(trainLogits[i]);
      const w = weights[i];
      grads[i] = (p - yTrain[i]) * w;
      hess[i] = Math.max(1e-4, p * (1 - p) * w);
    }

    // Deterministic row subsampling
    const rowIndices: number[] = [];
    for (let i = 0; i < XTrain.length; i += 1) {
      if (rng() <= params.subsample) rowIndices.push(i);
    }
    if (rowIndices.length < 4) {
      for (let i = 0; i < XTrain.length; i += 1) rowIndices.push(i);
    }

    // Deterministic column subsampling (colsample_bytree)
    const allFeatures = STATE_FEATURE_NAMES.map((_, idx) => idx);
    const colCandidates = allFeatures.filter(() => rng() <= params.colsampleBytree);
    if (colCandidates.length === 0) {
      colCandidates.push(round % allFeatures.length);
    }

    const tree = buildExactTree(
      rowIndices,
      XTrain,
      grads,
      hess,
      colCandidates,
      0,
      params,
    );
    trees.push(tree);

    for (let i = 0; i < XTrain.length; i += 1) {
      trainLogits[i] += params.eta * predictTree(tree, XTrain[i]);
    }
    for (let i = 0; i < XVal.length; i += 1) {
      valLogits[i] += params.eta * predictTree(tree, XVal[i]);
    }

    const currentLoss =
      XVal.length > 0
        ? binaryLogLoss(yVal, valLogits)
        : binaryLogLoss(yTrain, trainLogits, weights);

    if (currentLoss < bestValLoss - 1e-5) {
      bestValLoss = currentLoss;
      bestRound = round;
      staleRounds = 0;
    } else {
      staleRounds += 1;
      if (staleRounds >= params.earlyStoppingRounds) {
        break;
      }
    }
  }

  // If bestRound === 0, retain zero trees (predicting baseMargin) rather than degraded trees
  const keptTrees = bestRound > 0 ? trees.slice(0, bestRound) : [];
  const finalSplitCounts = computeSplitCountsFromTrees(keptTrees);

  return {
    baseMargin,
    params,
    trees: keptTrees,
    earlyStoppedRound: bestRound,
    bestValidationLogLoss: Number(bestValLoss.toFixed(6)),
    splitCounts: finalSplitCounts,
    fScores: buildFeatureImportance(finalSplitCounts),
  };
}

/**
 * Online incremental boosting step appending a regularized shallow correction tree
 * onto newly settled transitions. When reaching the tree budget, compacts via
 * leaf shrinkage + recent buffer re-distillation rather than evicting `trees[0]`,
 * keeping `splitCounts` strictly synchronized with the retained trees.
 */
export function incrementalGbdtStep(
  ensemble: TrainedGbdtEnsemble,
  recentSettled: readonly TransitionRecord[],
): TrainedGbdtEnsemble {
  if (recentSettled.length < 4) return ensemble;

  const MAX_TREES_CAP = 56;
  if (ensemble.trees.length >= MAX_TREES_CAP) {
    if (recentSettled.length >= 12) {
      const split = Math.max(8, Math.floor(recentSettled.length * 0.7));
      const redistilled = trainGbdtEnsemble(
        recentSettled.slice(0, split),
        recentSettled.slice(split),
        { ...ensemble.params, maxTrees: Math.min(24, ensemble.params.maxTrees) },
      );
      if (redistilled.trees.length > 0) {
        return redistilled;
      }
    }
    // At tree budget without re-distillation, shrink leaf weights & fold newest correction slot (never evicting trees[0])
    const X = recentSettled.map((t) => t.state.values);
    const y = recentSettled.map((t) => t.oracleBackLabel);
    const grads = new Array<number>(X.length);
    const hess = new Array<number>(X.length);
    const indices: number[] = [];
    for (let i = 0; i < X.length; i += 1) {
      const { prob } = predictGbdtProb(ensemble, X[i]);
      grads[i] = prob - y[i];
      hess[i] = Math.max(1e-4, prob * (1 - prob));
      indices.push(i);
    }
    const allFeatures = STATE_FEATURE_NAMES.map((_, idx) => idx);
    const deltaTree = buildExactTree(
      indices,
      X,
      grads,
      hess,
      allFeatures,
      0,
      { ...ensemble.params, maxDepth: 2, minChildHessian: 0.6 },
    );
    const shrunkPrev = ensemble.trees.slice(0, MAX_TREES_CAP - 1).map((t) => shrinkTreeLeaves(t, 0.96));
    const boundedTrees = [...shrunkPrev, deltaTree];
    const boundedCounts = computeSplitCountsFromTrees(boundedTrees);
    return {
      ...ensemble,
      trees: boundedTrees,
      splitCounts: boundedCounts,
      fScores: buildFeatureImportance(boundedCounts),
    };
  }

  const X = recentSettled.map((t) => t.state.values);
  const y = recentSettled.map((t) => t.oracleBackLabel);
  const grads = new Array<number>(X.length);
  const hess = new Array<number>(X.length);
  const indices: number[] = [];

  for (let i = 0; i < X.length; i += 1) {
    const { prob } = predictGbdtProb(ensemble, X[i]);
    grads[i] = prob - y[i];
    hess[i] = Math.max(1e-4, prob * (1 - prob));
    indices.push(i);
  }

  const allFeatures = STATE_FEATURE_NAMES.map((_, idx) => idx);
  const deltaTree = buildExactTree(
    indices,
    X,
    grads,
    hess,
    allFeatures,
    0,
    { ...ensemble.params, maxDepth: 2, minChildHessian: 0.6 },
  );

  const shrunkPrev = ensemble.trees.map((t) => shrinkTreeLeaves(t, 0.985));
  const nextTrees = [...shrunkPrev, deltaTree];
  const nextSplitCounts = computeSplitCountsFromTrees(nextTrees);
  return {
    ...ensemble,
    trees: nextTrees,
    splitCounts: nextSplitCounts,
    fScores: buildFeatureImportance(nextSplitCounts),
  };
}
