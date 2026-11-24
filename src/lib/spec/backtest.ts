/**
 * Backtest hygiene.
 *
 * `tallyBacktest` does the arithmetic; this module asks whether the arithmetic
 * deserves to be read. Two things kill a backtest that looks excellent:
 * overlapping windows (the model saw the future) and a sample too thin to carry
 * a yield figure. Both are reported here instead of being assumed.
 */

import { MIN_CALIBRATION_SAMPLE } from './calibration.ts';
import { tallyBacktest, type BacktestInput, type BacktestTally } from './houseRules.ts';

export interface WalkForwardWindows {
  trainDays: number;
  testDays: number;
  bettingDays: number;
}

export const MIN_BACKTEST_BETS = MIN_CALIBRATION_SAMPLE;

export type BacktestFlag =
  | 'overlapping_windows'
  | 'betting_before_test'
  | 'empty_window'
  | 'thin_sample'
  | 'oversized_average_stake'
  | 'negative_yield';

export interface BacktestAssessment {
  flags: BacktestFlag[];
  /** No structural flag is present. Thin samples still flag but stay readable. */
  clean: boolean;
  usable: boolean;
  tally: BacktestTally | null;
  note: string;
}

function checkWindows(windows: WalkForwardWindows): BacktestFlag[] {
  const flags: BacktestFlag[] = [];
  if (windows.trainDays <= 0 || windows.testDays <= 0 || windows.bettingDays <= 0) flags.push('empty_window');
  // Betting is the final slice. Shorter than the test slice means it opened
  // before the test closed, so the "test" evidence includes live bets.
  if (windows.bettingDays > 0 && windows.bettingDays < windows.testDays) flags.push('betting_before_test');
  // A betting window longer than the whole warm-up it follows is usually the
  // caller passing total days instead of betting days.
  if (windows.bettingDays > windows.trainDays + windows.testDays) flags.push('overlapping_windows');
  return flags;
}

/**
 * Assessment of a run. `results` are the settlement deltas paired with `stakes`;
 * a length mismatch is resolved by truncating to the shorter side so the tally
 * never mixes a stake with another bet's result.
 */
export function assessBacktest(input: BacktestInput): BacktestAssessment {
  const flags = checkWindows(input);
  const length = Math.min(input.stakes.length, input.results.length);
  const tally = tallyBacktest({
    ...input,
    stakes: input.stakes.slice(0, length),
    results: input.results.slice(0, length),
  });
  if (length < MIN_BACKTEST_BETS) flags.push('thin_sample');
  if (tally.betCount > 0) {
    const meanStake = tally.staked / tally.betCount;
    if (meanStake > input.startingCash / 20 && input.startingCash > 0) flags.push('oversized_average_stake');
  }
  if (tally.betCount > 0 && tally.profit < 0) flags.push('negative_yield');

  const structural = flags.filter(
    (flag) => flag !== 'thin_sample' && flag !== 'negative_yield' && flag !== 'oversized_average_stake',
  );
  const usable = structural.length === 0 && length > 0;
  const note = !usable
    ? structural.length > 0
      ? 'Windows are not a clean walk-forward; the yield is not yet evidence.'
      : 'No settled bets in the run.'
    : flags.includes('oversized_average_stake')
      ? 'Windows are clean; average stake is over 5% of starting cash.'
      : flags.includes('thin_sample')
      ? `${length} bets is below the ${MIN_BACKTEST_BETS}-bet floor — direction only, no confidence.`
      : 'Walk-forward windows are clean and the sample clears the floor.';

  return { flags, clean: structural.length === 0, usable, tally, note };
}
