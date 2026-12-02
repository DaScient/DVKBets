import { normalizeIngestedMarketType } from '../marketIsolation.ts';
import { devigAuto } from '../spec/devig.ts';
import { americanToDecimal, clampDecimal } from '../spec/oddsMath.ts';
import type { AuditedEventRow, CalibratedAudit } from '../../types/dvk.ts';
import type { ActionSide, ClaimRecord, RlSportKey } from './types.ts';

export const HARD_SAFETY_REFUSAL_GATES = new Set<string>([
  'MODEL_ONLY',
  'LOW_DATA_QUALITY',
  'NO_TOTAL_SIGNALS',
  'SIGNAL_CONFLICT',
  'PALP_OR_MODEL_OUTLIER',
  'DEVIG_INVARIANT_VIOLATION',
  'MODEL_SPACE_MISMATCH',
  'SIGN_MISMATCH',
  'LIVE_OR_EXPIRED',
  'CONTEXT_FEED_DEGRADED',
  'CIRCUIT_OPEN',
  'MISSING_PRICE',
]);

export const DIRECTIONAL_BACK_PASS_GATES = new Set<string>([
  'BELOW_EDGE_THRESHOLD',
  'NEGATIVE_CALIBRATED_EV',
]);

export function partitionRlRefusalGates(
  audit: Pick<CalibratedAudit, 'refusalGates' | 'isExpiredOrLive'>,
  actionSide: ActionSide | null,
): {
  allGates: string[];
  hardSafetyGates: string[];
  directionalBackPassGates: string[];
  isVetoed: boolean;
  effectiveVetoGates: string[];
} {
  const allGates = [
    ...(audit.refusalGates || []),
    ...(audit.isExpiredOrLive && !(audit.refusalGates || []).includes('LIVE_OR_EXPIRED')
      ? ['LIVE_OR_EXPIRED']
      : []),
  ];
  const hardSafetyGates = allGates.filter(
    (g) => HARD_SAFETY_REFUSAL_GATES.has(g) || !DIRECTIONAL_BACK_PASS_GATES.has(g),
  );
  const directionalBackPassGates = allGates.filter((g) => DIRECTIONAL_BACK_PASS_GATES.has(g));

  const vetoedByHardSafety = hardSafetyGates.length > 0;
  const vetoedByDirectionalBackPass =
    !vetoedByHardSafety && directionalBackPassGates.length > 0 && actionSide === 'BACK';
  const isVetoed = vetoedByHardSafety || vetoedByDirectionalBackPass;
  const effectiveVetoGates = vetoedByHardSafety
    ? allGates
    : vetoedByDirectionalBackPass
      ? directionalBackPassGates
      : [];

  return {
    allGates,
    hardSafetyGates,
    directionalBackPassGates,
    isVetoed,
    effectiveVetoGates,
  };
}

const SOCCER_LEAGUE_PATTERN =
  /\b(soccer|epl|premier league|mls|ucl|champions league|la liga|laliga|bundesliga|serie a|ligue 1|europa|copa|fifa|world cup|liga mx)\b/i;

export function mapDomainToRlSport(
  domain?: string | null,
  league?: string | null,
): RlSportKey | null {
  const d = String(domain || '').trim().toUpperCase();
  const l = String(league || '').trim().toUpperCase();
  if (d === 'NBA' || l === 'NBA') return 'NBA';
  if (d === 'NFL' || l === 'NFL') return 'NFL';
  if (d === 'MLB' || l === 'MLB') return 'MLB';
  if (d === 'NHL' || l === 'NHL') return 'NHL';
  if (
    d === 'SOCCER' ||
    l === 'SOCCER' ||
    SOCCER_LEAGUE_PATTERN.test(String(league || '')) ||
    SOCCER_LEAGUE_PATTERN.test(String(domain || ''))
  ) {
    return 'SOCCER';
  }
  return null;
}

function parseClockToMinutes(clock: string | null | undefined): number | null {
  if (!clock) return null;
  const match = /^(\d+):(\d{2})$/.exec(clock.trim());
  if (!match) return null;
  return Number(match[1]) + Number(match[2]) / 60;
}

function estimateElapsedPct(row: AuditedEventRow, sport: RlSportKey): number {
  const isLive = row.item.status?.state === 'in' || row.item.liveState?.state === 'in';
  if (!isLive) return 0;

  const period = row.item.liveState?.period ?? row.item.status?.period ?? 1;
  const clockMins = parseClockToMinutes(row.item.liveState?.clock ?? row.item.status?.clock);

  if (sport === 'NBA') {
    const p = Math.max(1, Math.min(4, period));
    const remInPeriod = clockMins != null ? Math.min(12, Math.max(0, clockMins)) : 6;
    return Number(Math.min(0.98, Math.max(0.05, ((p - 1) * 12 + (12 - remInPeriod)) / 48)).toFixed(4));
  }
  if (sport === 'NFL') {
    const p = Math.max(1, Math.min(4, period));
    const remInPeriod = clockMins != null ? Math.min(15, Math.max(0, clockMins)) : 7.5;
    return Number(Math.min(0.98, Math.max(0.05, ((p - 1) * 15 + (15 - remInPeriod)) / 60)).toFixed(4));
  }
  if (sport === 'NHL') {
    const p = Math.max(1, Math.min(3, period));
    const remInPeriod = clockMins != null ? Math.min(20, Math.max(0, clockMins)) : 10;
    return Number(Math.min(0.98, Math.max(0.05, ((p - 1) * 20 + (20 - remInPeriod)) / 60)).toFixed(4));
  }
  if (sport === 'MLB') {
    const inning = Math.max(1, Math.min(9, period));
    return Number(Math.min(0.98, Math.max(0.05, (inning - 0.5) / 9)).toFixed(4));
  }
  // SOCCER
  const p = Math.max(1, Math.min(2, period));
  return Number(Math.min(0.98, Math.max(0.05, p === 1 ? 0.28 : 0.72)).toFixed(4));
}

function isPickAwaySide(row: AuditedEventRow): boolean {
  const awayName = String(row.item.away?.name || '').trim().toLowerCase();
  const awayAbbr = String(row.item.away?.abbr || '').trim().toLowerCase();
  const homeName = String(row.item.home?.name || '').trim().toLowerCase();
  const homeAbbr = String(row.item.home?.abbr || '').trim().toLowerCase();
  const pick = String(row.audit.pickLabel || '').trim().toLowerCase();
  if (!pick) return false;
  if (awayName && pick.includes(awayName)) return true;
  if (awayAbbr && pick.split(/\s+/).includes(awayAbbr)) return true;
  if (homeName && pick.includes(homeName)) return false;
  if (homeAbbr && pick.split(/\s+/).includes(homeAbbr)) return false;
  return false;
}

/**
 * Pure deterministic conversion from an audited live/pregame slate row into a ClaimRecord
 * suitable for `extractStateAtOpen` & policy evaluation, preserving 3-way `1x2` math,
 * real live score/clock telemetry, and prior-quote steam signals.
 */
export function buildLiveClaimFromAuditedRow(
  row: AuditedEventRow,
  sport: RlSportKey,
  nowMs = Date.now(),
): ClaimRecord {
  const rawMarket = row.audit.market || row.item.selected_pick?.market_type || 'moneyline';
  const mkt = normalizeIngestedMarketType(rawMarket, { domain: sport.toLowerCase() });
  const isThreeWay =
    mkt === '1x2' ||
    row.audit.modelOutputSpace === '3way_1x2' ||
    (row.item.odds?.drawMl != null && Number.isFinite(row.item.odds.drawMl));
  const resolvedMarketType = isThreeWay && mkt === 'moneyline' ? '1x2' : mkt;
  const isolationKey = `${sport}::${resolvedMarketType}`;

  const pickIsAway = isPickAwaySide(row);
  const backDec = clampDecimal(row.audit.decimalOdds ?? 1.91);
  const devigProb = Math.min(0.96, Math.max(0.04, row.audit.deviggedImpliedProb ?? 1 / backDec));

  let drawDecimalOdds: number | undefined;
  let opposingDecimalOdds: number;
  let layDecimalOdds: number;

  if (isThreeWay && (mkt === '1x2' || mkt === 'moneyline')) {
    const odds = row.item.odds;
    const rawDrawDec =
      odds?.drawMl != null && Number.isFinite(odds.drawMl)
        ? americanToDecimal(odds.drawMl)
        : row.audit.threeWayProbs?.draw != null && row.audit.threeWayProbs.draw > 0.02
          ? clampDecimal(1 / (row.audit.threeWayProbs.draw * 1.05))
          : 3.45;
    drawDecimalOdds = clampDecimal(rawDrawDec);

    const oppMl = pickIsAway ? odds?.homeMl : odds?.awayMl;
    const oppFallbackProb = Math.max(0.06, 1 - devigProb - 1 / drawDecimalOdds);
    opposingDecimalOdds =
      oppMl != null && Number.isFinite(oppMl)
        ? americanToDecimal(oppMl)
        : clampDecimal(1 / (oppFallbackProb * 1.05));

    const threeWayDevig = devigAuto([backDec, drawDecimalOdds, opposingDecimalOdds], {
      marketType: '1x2',
      sport: sport.toLowerCase(),
    });
    const pBack = threeWayDevig ? threeWayDevig.probs[0] : devigProb;
    // Fair Lay-Home exchange odds (winning on Draw or Away) with 2% exchange commission
    layDecimalOdds = clampDecimal(1 + (pBack / Math.max(0.04, 1 - pBack)) * 0.98);
  } else {
    const odds = row.item.odds;
    let oppMl: number | null | undefined;
    if (mkt === 'spread' || mkt === 'puck_line' || mkt === 'run_line' || mkt === 'asian_handicap') {
      oppMl = pickIsAway ? odds?.spreadHomePrice : odds?.spreadAwayPrice;
    } else if (mkt === 'total' || mkt === 'team_total') {
      const isUnder = /\bunder\b/i.test(row.audit.pickLabel || '');
      oppMl = isUnder ? odds?.overPrice : odds?.underPrice;
    } else {
      oppMl = pickIsAway ? odds?.homeMl : odds?.awayMl;
    }
    opposingDecimalOdds =
      oppMl != null && Number.isFinite(oppMl)
        ? americanToDecimal(oppMl)
        : clampDecimal(1 / Math.max(0.05, 1 - devigProb + 0.02));
    layDecimalOdds = opposingDecimalOdds;
  }

  const isLive = row.item.status?.state === 'in' || row.item.liveState?.state === 'in';
  const homeScore = row.item.liveState?.homeScore ?? row.item.home?.score ?? null;
  const awayScore = row.item.liveState?.awayScore ?? row.item.away?.score ?? null;
  const rawScoreDiff =
    isLive && typeof homeScore === 'number' && typeof awayScore === 'number'
      ? pickIsAway
        ? awayScore - homeScore
        : homeScore - awayScore
      : 0;

  const elapsedPct = estimateElapsedPct(row, sport);

  // Extract genuine pre-open / live steam if prior implied odds are attached on item.odds.prior
  let lineSteamPts = 0;
  const priorImplied = row.item.odds?.prior?.implied;
  const isMoneyline = row.audit.market === 'moneyline' || (row.audit.market === '1x2' && row.item.domain === 'soccer');
  if (isMoneyline && priorImplied && typeof priorImplied.home === 'number' && typeof priorImplied.away === 'number') {
    const priorSideProb = pickIsAway ? priorImplied.away : priorImplied.home;
    const currentImplied = row.audit.deviggedImpliedProb ?? 1 / backDec;
    // Positive steam when current implied moved toward the pick relative to prior
    lineSteamPts = Number(Math.max(-5, Math.min(5, (currentImplied - priorSideProb) * 100 * 0.25)).toFixed(4));
  }

  // Crowd backing proxy derived from market implied vs divergence (neutral 0.52 when absent)
  const netRatio = row.audit.agreement?.netAgreementRatio ?? 0;
  const crowdBackShare = Number(
    Math.min(0.78, Math.max(0.28, 0.5 + (devigProb - 0.5) * 0.22 - netRatio * 0.05)).toFixed(4),
  );

  const openTs = row.audit.startTs && row.audit.startTs > 0 ? Math.min(nowMs, row.audit.startTs) : nowMs;
  const momentumVelocity = isLive && elapsedPct > 0 ? Number((rawScoreDiff / Math.max(0.25, elapsedPct * 10)).toFixed(4)) : 0;

  return {
    claimId: `live_${row.audit.eventId}_${resolvedMarketType}`,
    sport,
    marketType: resolvedMarketType,
    isolationKey,
    eventId: row.audit.eventId,
    eventName: row.audit.eventName,
    scenario: 'BALANCED_ECOLOGY',
    openTs,
    settledTs: openTs + 3600_000,
    backDecimalOdds: backDec,
    layDecimalOdds,
    opposingDecimalOdds,
    ...(drawDecimalOdds != null ? { drawDecimalOdds } : {}),
    modelProb: row.audit.calibratedProb,
    elapsedPct,
    scoreMargin: rawScoreDiff,
    momentumVelocity,
    lineSteamPts,
    crowdBackShare,
    crowdSample: Math.max(20, (row.audit.agreement?.totalNonMarket ?? 0) * 8 + 24),
    epistemicUncertainty: Math.max(0.015, (1 - (row.audit.dataQuality || 0.8)) * 0.12),
    calibrationReliability: row.audit.dataQuality || 0.82,
    dvkOriginalSide: row.audit.auditedStatus === 'qualifies' ? 'BACK' : 'ABSTAIN',
    dvkOriginalUnits: row.audit.calibratedStakeUnits,
    closingDecimalOdds: backDec,
    settledOutcome: null,
  };
}
