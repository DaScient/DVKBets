/**
 * Demo payloads for the Scoreboard panel.
 *
 * Kept as plain data (no JSX) so `scripts/analyticsCheck.ts` can post the exact
 * bodies the UI sends — a preset that renders but cannot score is useless, and
 * duplication would let the two drift apart.
 */

export interface Preset {
  label: string;
  body: string;
}

export const CALIBRATION_PRESETS: Record<string, Preset> = {
  over: {
    label: 'Over-confident (200 rows)',
    body: JSON.stringify({
      samples: Array.from({ length: 200 }, (_, index) => ({ predicted: 0.7, observed: index % 2 })),
      method: 'sigmoid',
      probes: [0.7],
    }),
  },
  calibrated: {
    label: 'Mixed (200 rows)',
    body: JSON.stringify({
      samples: Array.from({ length: 200 }, (_, index) => ({
        predicted: index % 5 === 0 ? 0.25 : 0.75,
        observed: index % 4 === 0 ? 0 : 1,
      })),
      method: 'isotonic',
      probes: [0.25, 0.75],
    }),
  },
  thin: {
    label: 'Thin (40 rows)',
    body: JSON.stringify({
      samples: Array.from({ length: 40 }, (_, index) => ({ predicted: 0.6, observed: index % 2 })),
    }),
  },
};

export const BACKTEST_PRESETS: Record<string, Preset> = {
  clean: {
    label: 'Clean walk-forward',
    body: JSON.stringify({
      trainDays: 200,
      testDays: 40,
      bettingDays: 60,
      stakes: Array(120).fill(1000),
      results: Array(120).fill(140),
      startingCash: 100_000,
    }),
  },
  leaking: {
    label: 'Leaking windows',
    body: JSON.stringify({
      trainDays: 30,
      testDays: 20,
      bettingDays: 90,
      stakes: Array(120).fill(1000),
      results: Array(120).fill(140),
      startingCash: 100_000,
    }),
  },
  thin: {
    label: 'Thin sample',
    body: JSON.stringify({
      trainDays: 100,
      testDays: 40,
      bettingDays: 40,
      stakes: Array(8).fill(1000),
      results: Array(8).fill(140),
    }),
  },
};

export const CLV_PRESETS: Record<string, Preset> = {
  beating: {
    label: '30 bets beating the close',
    body: JSON.stringify({
      bets: Array.from({ length: 30 }, (_, index) => ({ betId: `b${index}`, takenPrice: 2.1, closingPrice: 2.0 })),
    }),
  },
  thin: {
    label: '3 bets',
    body: JSON.stringify({
      bets: [
        { betId: 'a', takenPrice: 2.1, closingPrice: 2.0 },
        { betId: 'b', takenPrice: 1.9, closingPrice: 2.0 },
        { betId: 'c', takenPrice: 2.4, closingPrice: null },
      ],
    }),
  },
};

/** The movement panel's default track, one minute apart. */
export const MOVEMENT_PRESET = '2.10, 1.95, 1.80';
