/**
 * Request shaping for the settlement, calibration and backtest routes.
 *
 * Same contract as `scoutingApi`: each handler returns a status and a body so
 * `scripts/routeCheck.ts` can drive it without a socket, and `server.ts` stays a
 * mounting table.
 *
 * The rules being enforced are the kernel's: a price track needs two ticks
 * before it can be read, a calibration report needs 100 settled rows before it
 * quotes a verdict, and a backtest that leaked the future says so.
 */

import { assessBacktest } from '../src/lib/spec/backtest.ts';
import {
  MIN_CALIBRATION_SAMPLE,
  applyCalibration,
  fitIsotonic,
  fitSigmoid,
  findLeakage,
  reportCalibration,
  splitForCalibration,
  type CalibrationSample,
} from '../src/lib/spec/calibration.ts';
import { MIN_CLV_SAMPLE, summariseClv, type ClosingRecord } from '../src/lib/spec/clv.ts';
import { movementAgainst, readMovement, steamAlert, type PriceTick } from '../src/lib/spec/lineMovement.ts';
import type { RouteResult } from './scoutingApi.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function bad(status: number, error: string, extra: Record<string, unknown> = {}): RouteResult {
  return { status, body: { ok: false, error, ...extra } };
}

/**
 * Price track for one side. `takenPrice` is optional and only adds the
 * against-the-bet reading.
 */
export function movementTrack(rawBody: unknown): RouteResult {
  const body = isRecord(rawBody) ? rawBody : {};
  const rows = Array.isArray(body.ticks) ? body.ticks : [];
  const ticks: PriceTick[] = [];
  for (const [index, row] of rows.entries()) {
    if (!isRecord(row)) return bad(400, `tick ${index} must be an object.`);
    const at = finite(row.at);
    const price = finite(row.price);
    if (at == null) return bad(400, `tick ${index} needs a numeric \`at\`.`);
    if (price == null || price <= 1) return bad(400, `tick ${index} needs a decimal \`price\` above 1.`);
    ticks.push({ at, price });
  }
  if (ticks.length < 2) {
    return bad(422, 'A track needs at least two ticks.', { ticks: ticks.length });
  }

  const read = readMovement(ticks, {
    steamPts: finite(body.steamPts) ?? undefined,
    steamWindowMs: finite(body.steamWindowMs) ?? undefined,
  });
  if (!read) return bad(422, 'A track needs at least two ticks.', { ticks: ticks.length });

  const takenPrice = finite(body.takenPrice);
  const against = takenPrice != null && takenPrice > 1 ? movementAgainst(read, takenPrice) : null;
  return {
    status: 200,
    body: { ok: true, movement: read, steam: steamAlert(read), against },
  };
}

/**
 * Calibration report over settled predictions. `samples` may arrive as
 * `[predicted, observed]` pairs or `{predicted, observed}` objects.
 */
export function calibrationReport(rawBody: unknown): RouteResult {
  const body = isRecord(rawBody) ? rawBody : {};
  const rows = Array.isArray(body.samples) ? body.samples : [];
  const samples: CalibrationSample[] = [];
  for (const [index, row] of rows.entries()) {
    const source = Array.isArray(row) ? { predicted: row[0], observed: row[1] } : isRecord(row) ? row : null;
    if (!source) return bad(400, `sample ${index} must be an object or a [predicted, observed] pair.`);
    const predicted = finite(source.predicted);
    const observed = finite(source.observed);
    if (predicted == null || predicted <= 0 || predicted >= 1) {
      return bad(400, `sample ${index} needs a \`predicted\` strictly between 0 and 1.`);
    }
    if (observed !== 0 && observed !== 1) return bad(400, `sample ${index} needs an \`observed\` of 0 or 1.`);
    samples.push({ predicted, observed });
  }

  const bins = finite(body.bins);
  if (bins != null && (bins < 2 || bins > 50 || !Number.isInteger(bins))) {
    return bad(400, '`bins` must be an integer between 2 and 50.');
  }
  const report = reportCalibration(samples, bins ?? undefined);

  const split = splitForCalibration(samples.length, finite(body.holdout) ?? 0.5);
  const method = body.method === 'isotonic' ? 'isotonic' : body.method === 'sigmoid' ? 'sigmoid' : 'none';
  const fitRows = split.fit.map((index) => samples[index]);
  const probes = (Array.isArray(body.probes) ? body.probes : []).map(finite).filter((probe): probe is number => probe != null);
  const calibrator =
    method === 'none' || fitRows.length === 0 ? null : method === 'isotonic' ? fitIsotonic(fitRows) : fitSigmoid(fitRows);

  return {
    status: 200,
    body: {
      ok: true,
      minSample: MIN_CALIBRATION_SAMPLE,
      report,
      calibration: {
        method,
        fitRows: split.fit.length,
        validateRows: split.validate.length,
        leakage: findLeakage(split),
        probes: calibrator ? probes.map((probe) => applyCalibration(calibrator, probe)) : probes,
      },
    },
  };
}

/**
 * Walk-forward backtest. Settlement results are paired with stakes; a run that
 * leaks the future or sits under the sample floor comes back flagged rather
 * than silently quoted.
 */
export function backtestAssessment(rawBody: unknown): RouteResult {
  const body = isRecord(rawBody) ? rawBody : {};
  const trainDays = finite(body.trainDays);
  const testDays = finite(body.testDays);
  const bettingDays = finite(body.bettingDays);
  if (trainDays == null || testDays == null || bettingDays == null) {
    return bad(400, '`trainDays`, `testDays` and `bettingDays` are required numbers.');
  }
  const stakes = (Array.isArray(body.stakes) ? body.stakes : []).map(finite);
  const results = (Array.isArray(body.results) ? body.results : []).map(finite);
  if (stakes.some((stake) => stake == null) || results.some((result) => result == null)) {
    return bad(400, '`stakes` and `results` must be arrays of numbers.');
  }
  if (stakes.length !== results.length) {
    return bad(422, '`stakes` and `results` must be the same length.', {
      stakes: stakes.length,
      results: results.length,
    });
  }

  const startingCash = finite(body.startingCash) ?? 100_00;
  if (startingCash <= 0) return bad(400, '`startingCash` must be positive.');

  const assessment = assessBacktest({
    trainDays,
    testDays,
    bettingDays,
    stakes: stakes as number[],
    results: results as number[],
    startingCash,
  });
  return { status: 200, body: { ok: true, ...assessment } };
}

/** CLV ledger. A thin sample reports `thin_sample` instead of a beat rate. */
export function clvLedger(rawBody: unknown): RouteResult {
  const body = isRecord(rawBody) ? rawBody : {};
  const rows = Array.isArray(body.bets) ? body.bets : [];
  const records: ClosingRecord[] = [];
  for (const [index, row] of rows.entries()) {
    if (!isRecord(row)) return bad(400, `bet ${index} must be an object.`);
    const betId = typeof row.betId === 'string' && row.betId.trim() ? row.betId : `bet-${index}`;
    const takenPrice = finite(row.takenPrice);
    if (takenPrice == null || takenPrice <= 1) return bad(400, `bet ${index} needs a decimal \`takenPrice\` above 1.`);
    const closingPrice = finite(row.closingPrice);
    if (closingPrice != null && closingPrice <= 1) {
      return bad(400, `bet ${index} has a \`closingPrice\` at or below 1.`);
    }
    records.push({ betId, takenPrice, closingPrice });
  }

  const summary = summariseClv(records);
  return { status: 200, body: { ok: true, minSample: MIN_CLV_SAMPLE, summary } };
}
