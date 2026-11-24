/**
 * In-play snapshot discipline (ports `specs/001-in-play-betting.md`).
 *
 * The rule the spec exists for: a live model must never learn from a snapshot it
 * would not have had at kickoff. That means the snapshot is immutable, is keyed
 * so duplicates collapse, is rejected when its clock goes *backwards*, and
 * separates time-invariant features (venue, kickoff, team) from clock-dependent
 * ones (score, period, market) so the two are never mixed by accident.
 *
 * A provisional snapshot cannot settle anything — only a final one can.
 */

export type EventStatus = 'scheduled' | 'live' | 'halftime' | 'final' | 'abandoned' | 'void';

export interface LiveSnapshot {
  matchId: string;
  /** Monotonic capture clock from the source, in seconds. A lower value is stale. */
  clockSeconds: number;
  capturedAt: string;
  status: EventStatus;
  period: number;
  homeScore: number;
  awayScore: number;
  periodScores: Array<[number, number]>;
}

export interface InvariantFeatures {
  matchId: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  kickoffUtc: string;
  venue: string | null;
}

export interface VaryingFeatures {
  elapsedSeconds: number;
  progress: number;
  homeScore: number;
  awayScore: number;
  scoreDiff: number;
  totalPoints: number;
  period: number;
  status: EventStatus;
}

export interface SnapshotRejection {
  matchId: string;
  reason: 'duplicate' | 'clock_regressed' | 'stale_status' | 'after_final' | 'misaligned';
}

export interface SnapshotAdmission {
  admitted: LiveSnapshot[];
  rejected: SnapshotRejection[];
}

const STATUS_RANK: Record<EventStatus, number> = {
  scheduled: 0,
  live: 1,
  halftime: 2,
  final: 3,
  abandoned: 4,
  void: 5,
};

const FINAL_STATUSES = new Set<EventStatus>(['final', 'abandoned', 'void']);

export function snapshotKey(snapshot: LiveSnapshot): string {
  return `${snapshot.matchId}@${snapshot.clockSeconds}:${snapshot.homeScore}-${snapshot.awayScore}`;
}

/**
 * One-shot admission over an already-collected batch.
 *
 * `strict` additionally rejects any snapshot whose status rank went backwards
 * after a final, which catches feeds that re-serve last night's card under the
 * same match id.
 */
export function admitSnapshots(batch: readonly LiveSnapshot[], options: { strict?: boolean } = {}): SnapshotAdmission {
  const admitted: LiveSnapshot[] = [];
  const rejected: SnapshotRejection[] = [];
  const seen = new Set<string>();
  const latest = new Map<string, LiveSnapshot>();

  for (const snapshot of batch) {
    if (snapshot.homeScore < 0 || snapshot.awayScore < 0 || !Number.isFinite(snapshot.clockSeconds)) {
      rejected.push({ matchId: snapshot.matchId, reason: 'misaligned' });
      continue;
    }
    const key = snapshotKey(snapshot);
    if (seen.has(key)) {
      rejected.push({ matchId: snapshot.matchId, reason: 'duplicate' });
      continue;
    }

    const previous = latest.get(snapshot.matchId);
    if (previous) {
      if (snapshot.clockSeconds < previous.clockSeconds) {
        rejected.push({ matchId: snapshot.matchId, reason: 'clock_regressed' });
        continue;
      }
      const regressedStatus = STATUS_RANK[snapshot.status] < STATUS_RANK[previous.status];
      if (options.strict && FINAL_STATUSES.has(previous.status) && regressedStatus) {
        rejected.push({ matchId: snapshot.matchId, reason: 'after_final' });
        continue;
      }
      if (FINAL_STATUSES.has(previous.status) && regressedStatus) {
        rejected.push({ matchId: snapshot.matchId, reason: 'stale_status' });
        continue;
      }
    }

    seen.add(key);
    latest.set(snapshot.matchId, snapshot);
    admitted.push(snapshot);
  }

  return { admitted, rejected };
}

export function isFinal(snapshot: LiveSnapshot): boolean {
  return FINAL_STATUSES.has(snapshot.status);
}

/** Clock is treated as lookahead-free only when the snapshot is not provisional. */
export function isSettleable(snapshot: LiveSnapshot): boolean {
  return snapshot.status === 'final';
}

export function progressOf(snapshot: LiveSnapshot, regulationMinutes: number): number {
  const regulation = Math.max(1, regulationMinutes * 60);
  return Number(Math.min(1, Math.max(0, snapshot.clockSeconds / regulation)).toFixed(3));
}

export function splitFeatures(
  invariant: InvariantFeatures,
  snapshot: LiveSnapshot,
  regulationMinutes = 90
): { invariant: InvariantFeatures; varying: VaryingFeatures } {
  return {
    invariant,
    varying: {
      elapsedSeconds: snapshot.clockSeconds,
      progress: progressOf(snapshot, regulationMinutes),
      homeScore: snapshot.homeScore,
      awayScore: snapshot.awayScore,
      scoreDiff: snapshot.homeScore - snapshot.awayScore,
      totalPoints: snapshot.homeScore + snapshot.awayScore,
      period: snapshot.period,
      status: snapshot.status,
    },
  };
}

/** Period marks the desk renders as x / ✓, and the minute each falls on. */
export const PERIOD_MARKS = [
  { period: 1, minute: 0, label: 'KO' },
  { period: 1, minute: 15, label: '15′' },
  { period: 1, minute: 30, label: '30′' },
  { period: 2, minute: 45, label: 'HT' },
  { period: 2, minute: 60, label: '60′' },
  { period: 2, minute: 75, label: '75′' },
  { period: 2, minute: 90, label: 'FT' },
] as const;

export function periodMarks(snapshot: LiveSnapshot): Array<{ label: string; reached: boolean }> {
  return PERIOD_MARKS.map((mark) => ({
    label: mark.label,
    reached: snapshot.clockSeconds >= mark.minute * 60,
  }));
}

/** Minutes to kickoff, or negative once underway. Null when kickoff is unknown. */
export function minutesToKickoff(kickoffUtc: string | null, now = new Date()): number | null {
  if (!kickoffUtc) return null;
  const kickoff = new Date(kickoffUtc).getTime();
  if (!Number.isFinite(kickoff)) return null;
  return Math.round((kickoff - now.getTime()) / 60_000);
}
