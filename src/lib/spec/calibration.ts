/**
 * Probability calibration.
 *
 * The desk publishes probabilities; this module is how it finds out whether
 * they mean anything. A forecast of 0.60 must win about 60% of the time, and a
 * model that cannot show that has no business setting stakes.
 *
 * Rules carried over from the upstream (kyleskom):
 * - log loss is the yardstick, not accuracy — accuracy hides confidence;
 * - the calibrator is fit on a slice the base model never saw;
 * - sigmoid (Platt) or isotonic, never a free hand.
 *
 * A sample under `MIN_CALIBRATION_SAMPLE` reports `thin_sample` and quotes no
 * error figure it cannot support.
 */

export interface CalibrationSample {
  /** Model probability, 0..1. */
  predicted: number;
  /** Realised outcome: 1 won, 0 lost. */
  observed: 0 | 1;
}

export const MIN_CALIBRATION_SAMPLE = 100;
export const DEFAULT_BINS = 10;
/** Log loss needs a floor so a confident miss is a big number, not infinity. */
const PROB_FLOOR = 1e-15;

export type CalibrationMethod = 'sigmoid' | 'isotonic' | 'none';

export interface ReliabilityBin {
  /** Lower bound of the bin, 0..1. */
  from: number;
  to: number;
  n: number;
  meanPredicted: number;
  observedRate: number;
  /** observedRate − meanPredicted; positive means the bin is under-confident. */
  gap: number;
}

export type CalibrationVerdict = 'over_confident' | 'under_confident' | 'calibrated' | 'thin_sample';

export interface CalibrationReport {
  n: number;
  brier: number;
  logLoss: number;
  /** Sample-weighted mean absolute bin gap. */
  ece: number;
  bins: ReliabilityBin[];
  verdict: CalibrationVerdict;
  note: string;
}

const clamp = (value: number): number => Math.min(1 - PROB_FLOOR, Math.max(PROB_FLOOR, value));

export function brierScore(samples: readonly CalibrationSample[]): number {
  if (samples.length === 0) return 0;
  const total = samples.reduce((acc, sample) => acc + (sample.predicted - sample.observed) ** 2, 0);
  return Number((total / samples.length).toFixed(6));
}

export function logLoss(samples: readonly CalibrationSample[]): number {
  if (samples.length === 0) return 0;
  const total = samples.reduce((acc, sample) => {
    const p = clamp(sample.predicted);
    return acc - (sample.observed === 1 ? Math.log(p) : Math.log(1 - p));
  }, 0);
  return Number((total / samples.length).toFixed(6));
}

export function reliability(samples: readonly CalibrationSample[], bins = DEFAULT_BINS): ReliabilityBin[] {
  const width = 1 / bins;
  const table: ReliabilityBin[] = [];
  for (let index = 0; index < bins; index += 1) {
    const from = Number((index * width).toFixed(6));
    const to = Number(((index + 1) * width).toFixed(6));
    const members = samples.filter((sample) => {
      const p = clamp(sample.predicted);
      return p >= from && (index === bins - 1 ? p <= to : p < to);
    });
    if (members.length === 0) continue;
    const meanPredicted = members.reduce((acc, sample) => acc + sample.predicted, 0) / members.length;
    const observedRate = members.reduce((acc, sample) => acc + sample.observed, 0) / members.length;
    table.push({
      from,
      to,
      n: members.length,
      meanPredicted: Number(meanPredicted.toFixed(6)),
      observedRate: Number(observedRate.toFixed(6)),
      gap: Number((observedRate - meanPredicted).toFixed(6)),
    });
  }
  return table;
}

export function expectedCalibrationError(bins: readonly ReliabilityBin[]): number {
  const total = bins.reduce((acc, bin) => acc + bin.n, 0);
  if (total === 0) return 0;
  return Number((bins.reduce((acc, bin) => acc + Math.abs(bin.gap) * bin.n, 0) / total).toFixed(6));
}

export function reportCalibration(samples: readonly CalibrationSample[], bins = DEFAULT_BINS): CalibrationReport {
  const table = reliability(samples, bins);
  const ece = expectedCalibrationError(table);
  const base: Omit<CalibrationReport, 'verdict' | 'note'> = {
    n: samples.length,
    brier: brierScore(samples),
    logLoss: logLoss(samples),
    ece,
    bins: table,
  };
  if (samples.length < MIN_CALIBRATION_SAMPLE) {
    return { ...base, verdict: 'thin_sample', note: `${samples.length} settled samples; ${MIN_CALIBRATION_SAMPLE} needed.` };
  }
  // Signed ECE: mean gap, not mean absolute gap, so the direction survives.
  const total = table.reduce((acc, bin) => acc + bin.n, 0);
  const signed = total === 0 ? 0 : table.reduce((acc, bin) => acc + bin.gap * bin.n, 0) / total;
  const verdict: CalibrationVerdict =
    Math.abs(signed) < 0.02 ? 'calibrated' : signed < 0 ? 'over_confident' : 'under_confident';
  const note =
    verdict === 'calibrated'
      ? 'Bins track outcomes within 2 points.'
      : verdict === 'over_confident'
        ? 'Outcomes land below the quoted probabilities — recalibrate before raising stakes.'
        : 'Outcomes land above the quoted probabilities — the desk is leaving edge on the table.';
  return { ...base, verdict, note };
}

const logit = (p: number): number => Math.log(clamp(p) / (1 - clamp(p)));

function solvePlatt(samples: readonly CalibrationSample[]): { a: number; b: number } {
  // Newton-Raphson on the two-parameter logistic; deterministic from a=1,b=0.
  let a = 1;
  let b = 0;
  const xs = samples.map((sample) => logit(sample.predicted));
  for (let iteration = 0; iteration < 100; iteration += 1) {
    let gradA = 0;
    let gradB = 0;
    let hAA = 0;
    let hAB = 0;
    let hBB = 0;
    for (let index = 0; index < samples.length; index += 1) {
      const x = xs[index];
      const y = samples[index].observed;
      const p = 1 / (1 + Math.exp(-(a * x + b)));
      const residual = p - y;
      gradA += residual * x;
      gradB += residual;
      const w = p * (1 - p);
      hAA += w * x * x;
      hAB += w * x;
      hBB += w;
    }
    // Ridge keeps the Hessian invertible on separable data.
    hAA += 1e-9;
    hBB += 1e-9;
    const det = hAA * hBB - hAB * hAB;
    if (Math.abs(det) < 1e-12) break;
    a -= (hBB * gradA - hAB * gradB) / det;
    b -= (hAA * gradB - hAB * gradA) / det;
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      return { a: 1, b: 0 };
    }
  }
  return { a: Number(a.toFixed(6)), b: Number(b.toFixed(6)) };
}

/** Platt scaling. Fit on a held-out slice only. */
export function fitSigmoid(samples: readonly CalibrationSample[]): { method: 'sigmoid'; a: number; b: number } {
  if (samples.length === 0) return { method: 'sigmoid', a: 1, b: 0 };
  const wins = samples.reduce((acc, sample) => acc + sample.observed, 0);
  if (wins === 0 || wins === samples.length) {
    return { method: 'sigmoid', a: 0, b: Number(logit(wins / samples.length).toFixed(6)) };
  }
  const { a, b } = solvePlatt(samples);
  return { method: 'sigmoid', a, b };
}

export type SigmoidCalibrator = ReturnType<typeof fitSigmoid>;

export interface IsotonicBlock {
  /** Upper edge of the block, inclusive of samples at or below it. */
  upTo: number;
  prob: number;
}

/** Pool-adjacent-violators. Monotone by construction; no parameters to tune. */
export function fitIsotonic(samples: readonly CalibrationSample[]): { method: 'isotonic'; blocks: IsotonicBlock[] } {
  const ordered = [...samples].sort((left, right) => left.predicted - right.predicted);
  const blocks: Array<{ upTo: number; weight: number; sum: number }> = [];
  for (const sample of ordered) {
    blocks.push({ upTo: sample.predicted, weight: 1, sum: sample.observed });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1];
      const previous = blocks[blocks.length - 2];
      if (previous.sum / previous.weight <= last.sum / last.weight) break;
      blocks.splice(blocks.length - 2, 2, {
        upTo: last.upTo,
        weight: previous.weight + last.weight,
        sum: previous.sum + last.sum,
      });
    }
  }
  return {
    method: 'isotonic',
    blocks: blocks.map((block) => ({ upTo: block.upTo, prob: Number((block.sum / block.weight).toFixed(6)) })),
  };
}

export type Calibrator = SigmoidCalibrator | ReturnType<typeof fitIsotonic>;

export function applyCalibration(calibrator: Calibrator, predicted: number): number {
  if (calibrator.method === 'sigmoid') {
    return Number(clamp(1 / (1 + Math.exp(-(calibrator.a * logit(predicted) + calibrator.b)))).toFixed(6));
  }
  const block = calibrator.blocks.find((candidate) => predicted <= candidate.upTo);
  return Number(clamp(block ? block.prob : (calibrator.blocks[calibrator.blocks.length - 1]?.prob ?? predicted)).toFixed(6));
}

/**
 * Deterministic split so the calibrator is always fit off the validation slice.
 * `holdout` is the fraction reserved for fitting the calibrator.
 */
export function splitForCalibration(
  n: number,
  holdout = 0.5,
): { fit: number[]; validate: number[] } {
  const cut = Math.max(1, Math.min(n - 1, Math.round(n * holdout)));
  const fit: number[] = [];
  const validate: number[] = [];
  for (let index = 0; index < n; index += 1) (index < cut ? fit : validate).push(index);
  return { fit, validate };
}

/** A leak is an index claimed by both slices; a calibrator fit on its own answers is worthless. */
export function findLeakage(split: { fit: readonly number[]; validate: readonly number[] }): number[] {
  const seen = new Set(split.fit);
  return split.validate.filter((index) => seen.has(index));
}
