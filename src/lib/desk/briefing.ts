/**
 * Evergreen desk briefing — the livestream knowledge layer.
 *
 * Five modules that hold on any night, plus the live additions the stream needs
 * (countdown, period marks, settlement reminders). The briefing is deliberately
 * static where the truth is static: a talking point that changes nightly is
 * opinion, and opinion is what the desk is supposed to be arguing with.
 *
 * Sources: the value-betting theory notes and the in-play spec under
 * knowledge/georgedouzas-sports-betting.
 */

import { MIN_CLV_SAMPLE } from '../spec/clv.ts';
import { MIN_FADE_SAMPLE } from '../scouting/fade.ts';
import { MIN_TRUSTED_SUCCESS_RATE } from '../scouting/registry.ts';
import { PERIOD_MARKS } from '../live/snapshot.ts';

export interface BriefingModule {
  id: string;
  title: string;
  body: string;
  /** House rules worth reading back to camera. */
  beats: string[];
}

export const BRIEFING_MODULES: BriefingModule[] = [
  {
    id: 'brief.books-lead',
    title: 'The book leads the crowd, not the other way round',
    body: 'Public money arrives after the price does. When a side is heavily backed and the number has not moved, the crowd is paying for the privilege.',
    beats: [
      'Ask which way the price went before asking who is on it.',
      'A backed side that shortens further is confirmation; a backed side that drifts is a warning.',
      `Fade talk only counts with ${MIN_FADE_SAMPLE}+ settled picks behind it.`,
    ],
  },
  {
    id: 'brief.movement-over-opinion',
    title: 'Line movement is evidence; a pick is an opinion',
    body: 'A number that beats its own close was a good bet whether or not it won. Score the price, not the result.',
    beats: [
      `CLV is only reportable at ${MIN_CLV_SAMPLE}+ priced wagers.`,
      'Move a number, then argue about it.',
    ],
  },
  {
    id: 'brief.whole-numbers',
    title: 'Whole numbers push — half numbers do not',
    body: 'A total of 47 can land on 47. A total of 47.5 cannot. The same shot at 47.5 and 47 are different bets at the same price.',
    beats: [
      'Never pay the same price for a worse protection.',
      'Buy half-points deliberately, not by accident.',
    ],
  },
  {
    id: 'brief.correlation-tax',
    title: 'Every correlated leg pays a tax',
    body: 'Legs in the same game are counting the same variance. The desk haircuts 3.5% per extra leg and quarters the Kelly fraction on parlays.',
    beats: [
      'Ask how many legs share one clock.',
      'A four-leg same-game ticket is not four independent edges.',
    ],
  },
  {
    id: 'brief.feed-trust',
    title: 'A degraded feed is a smaller board, not a clean one',
    body: `Scrapes fail by row. Under ${MIN_TRUSTED_SUCCESS_RATE}% clean, the book count is a floor — never present it as the whole market.`,
    beats: [
      'Read the failed-row count on air, not just the price.',
      'A suspended outcome is missing data, not a short price.',
    ],
  },
];

export interface BriefingContext {
  kickoffUtc?: string | null;
  minutesToKickoff?: number | null;
  feedSuccessRate?: number | null;
  failedRows?: number;
  sport?: string;
  settlementHints?: string[];
}

export interface Briefing {
  generatedAt: string;
  modules: BriefingModule[];
  liveAdditions: string[];
  countdown: string | null;
  periodMarks: string[];
  disclaimer: string;
}

export function buildBriefing(context: BriefingContext = {}): Briefing {
  const liveAdditions: string[] = [];

  if (context.minutesToKickoff != null) {
    liveAdditions.push(
      context.minutesToKickoff > 0
        ? `Kickoff in ${context.minutesToKickoff} minutes — post the pre-match board once, then stop reposting it.`
        : `Underway (${Math.abs(context.minutesToKickoff)} min elapsed) — switch to in-play language and mark the period.`
    );
  }
  if (context.feedSuccessRate != null && context.feedSuccessRate < MIN_TRUSTED_SUCCESS_RATE) {
    liveAdditions.push(`Feed at ${context.feedSuccessRate.toFixed(0)}% with ${context.failedRows ?? 0} failed rows — say so before quoting prices.`);
  }
  if (context.sport) liveAdditions.push(`Pack: ${context.sport}. Evidence-only sports get a fair price, never a stake.`);
  for (const hint of context.settlementHints ?? []) liveAdditions.push(hint);

  return {
    generatedAt: new Date().toISOString(),
    modules: BRIEFING_MODULES,
    liveAdditions,
    countdown: context.kickoffUtc ?? null,
    periodMarks: PERIOD_MARKS.map((mark) => mark.label),
    disclaimer: 'Model output, not financial advice. Markets move — verify the live price before staking.',
  };
}
