/**
 * MCP smoke test — the surface the assistant actually sees.
 *
 * Drives the real stdio server through the real client, because "a tool exists"
 * is not the same claim as "a tool is reachable and refuses correctly". The
 * spending refusals are the point: a docstring asking for confirmation is not a
 * guardrail, so they are asserted here and in the conformance vectors.
 *
 * No network: `dvk_prepare` is exercised only through its refusals, plus one
 * call whose worker fetch is allowed to fail closed.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let failures = 0;

function check(name: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`PASS ${name}`);
    return;
  }
  failures += 1;
  console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
}

async function main() {
  const tempRlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvk-mcp-rl-'));
  const prevRlDir = process.env.DVK_RL_DATA_DIR;
  process.env.DVK_RL_DATA_DIR = tempRlDir;

  const client = new Client({ name: 'dvk-mcp-check', version: '1.0.0' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: 'node_modules/.bin/tsx',
        args: ['scripts/mcp.ts'],
        cwd: process.cwd(),
        env: { ...process.env, DVK_RL_DATA_DIR: tempRlDir } as Record<string, string>,
        stderr: 'pipe',
      }),
    );

    const tools = (await client.listTools()).tools;
    const names = tools.map((tool) => tool.name);
    check('exposes the quote tools', ['dvk_quote', 'dvk_parse_american', 'dvk_devig', 'dvk_kelly'].every((name) => names.includes(name)), names.join(','));
    check('exposes the spending pair', names.includes('dvk_estimate_preparation') && names.includes('dvk_prepare'));
    check(
      'exposes read-only RL policy registry and live signal tools',
      names.includes('dvk_rl_deployed_policies') && names.includes('dvk_rl_live_signals'),
      names.join(','),
    );
    check(
      'exposes zero RL training, sweep, or deploy mutation tools on MCP',
      !names.some((name) => /rl.*(train|sweep|promote|override|deploy_policy)/i.test(name)) &&
        tools
          .filter((tool) => tool.name.startsWith('dvk_rl_'))
          .every((tool) => tool.annotations?.readOnlyHint === true),
      names.join(','),
    );
    check('marks prepare as the only spending tool', tools.filter((tool) => tool.annotations?.readOnlyHint === false).map((tool) => tool.name).join(',') === 'dvk_prepare');
    check('every tool carries a description', tools.every((tool) => (tool.description ?? '').length > 20));

    const call = async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
      const text = result.content[0]?.text ?? '';
      return { text, isError: result.isError === true, json: safe(text) };
    };

    const parsed = await call('dvk_parse_american', { value: '+150' });
    check('parses +150 to 2.5 decimal', parsed.json?.decimal === 2.5, parsed.text);
    check('a bare 50 is read as -50, not +50', (await call('dvk_parse_american', { value: 50 })).json?.american === '-50');
    check('an unparseable price errors', (await call('dvk_parse_american', { value: 'EVENISH' })).isError);

    const devig = await call('dvk_devig', { prices: [1.91, 1.91] });
    check('de-vigs a pick-em to two halves', Math.abs((devig.json?.probs?.[0] ?? 0) - 0.5) < 1e-9, devig.text);
    const arbDevig = await call('dvk_devig', { prices: [2.1, 2.1] });
    check(
      'dvk_devig preserves < 1.0 arb overround instead of clamping to 1 + vig',
      (arbDevig.json?.overround ?? 99) < 1 && Math.abs((arbDevig.json?.overround ?? 0) - 2 / 2.1) < 1e-5,
      arbDevig.text,
    );
    check('warns that one price is not a market', (await call('dvk_devig', { prices: [1.91] })).json?.warning != null);

    const stake = await call('dvk_kelly', { prob: 0.55, price: 2.1, bankroll: 100_000 });
    check('sizes a stake in integer cents', Number.isInteger(stake.json?.cents), stake.text);
    check('quarter-Kelly cap holds at 3u', (stake.json?.units ?? 99) <= 3, stake.text);

    const estimate = await call('dvk_estimate_preparation', { eventIds: ['a', 'b', 'c'] });
    check('estimate prices three metered items at 3 credits', estimate.json?.cost === 3, estimate.text);
    check('estimate names the next call', String(estimate.json?.next ?? '').includes('confirm_cost=3'));

    const unconfirmed = await call('dvk_prepare', { eventIds: ['a', 'b', 'c'] });
    check('prepare refuses without a confirmation', unconfirmed.isError && unconfirmed.json?.refusal === 'unconfirmed', unconfirmed.text);
    check('the refusal names the real cost', String(unconfirmed.json?.error ?? '').includes('3 credits'), unconfirmed.text);

    const mismatch = await call('dvk_prepare', { eventIds: ['a', 'b', 'c'], confirm_cost: 2 });
    check('prepare refuses a confirmation below the real cost', mismatch.isError && mismatch.json?.refusal === 'mismatch', mismatch.text);

    const free = await call('dvk_prepare', { eventIds: [], confirm_cost: undefined });
    check('an empty preparation is free, not refused as unconfirmed', free.json?.ok === true, free.text);

    const held = await call('dvk_estimate_preparation', { eventIds: ['a', 'b', 'c'], held: 3 });
    check('held items cost nothing', held.json?.cost === 0, held.text);

    // RL Registry check when no policies are deployed (honest UNDEPLOYED reporting + zero secret/weight leaks)
    const undeployedReg = await call('dvk_rl_deployed_policies', {});
    const undeployedEntries = (undeployedReg.json?.policies as Array<Record<string, unknown>> | undefined) ?? [];
    check(
      'undeployed RL registry reports UNDEPLOYED with null provenanceHash and zero raw weights',
      !undeployedReg.isError &&
        undeployedReg.json?.deployedCount === 0 &&
        undeployedEntries.length === 5 &&
        undeployedEntries.every((p) => p.status === 'UNDEPLOYED' && p.provenanceHash === null && !('actorWeights' in p) && !('gbdtTrees' in p)),
      undeployedReg.text,
    );

    // Promote an NBA policy on disk and verify stdio MCP server picks up the SHA-256 provenance across process boundary
    const { rlArenaEngine } = await import('../server/rl/arenaEngine');
    const simSummary = await rlArenaEngine.runArenaSimulation({
      sport: 'NBA',
      scenario: 'BALANCED_ECOLOGY',
      rewardObjective: 'LOG_WEALTH_KELLY',
      selectedAgentId: 'XGB-DISTILL',
      runSweep: false,
      emitTelemetry: false,
    });
    const passing = simSummary.agents.find((a) => !a.isBaseline && a.passesStatGate);
    const deployedRes = passing
      ? await rlArenaEngine.deployPolicy({
          sport: 'NBA',
          scenario: 'BALANCED_ECOLOGY',
          rewardObjective: 'LOG_WEALTH_KELLY',
          agentId: passing.agentId as import('../src/lib/rl/types').AdaptiveAgentId,
        })
      : { ok: false };
    check('arena simulation yields a Wilcoxon-passing candidate for MCP verification', deployedRes.ok === true);

    const liveReg = await call('dvk_rl_deployed_policies', { sport: 'ALL' });
    const regPolicies = (liveReg.json?.policies as Array<Record<string, unknown>> | undefined) ?? [];
    const nbaReg = regPolicies.find((p) => p.sport === 'NBA');
    const nflReg = regPolicies.find((p) => p.sport === 'NFL');
    check(
      'dvk_rl_deployed_policies surfaces deployed NBA SHA-256 provenance while keeping NFL UNDEPLOYED',
      !liveReg.isError &&
        nbaReg?.status === 'DEPLOYED' &&
        /^[a-f0-9]{64}$/.test(String(nbaReg?.provenanceHash ?? '')) &&
        typeof nbaReg?.wilcoxonPValue === 'number' &&
        !('actorWeights' in (nbaReg ?? {})) &&
        !('gbdtTrees' in (nbaReg ?? {})) &&
        nflReg?.status === 'UNDEPLOYED' &&
        nflReg?.provenanceHash === null,
      liveReg.text,
    );

    // Verify Hard Refusal-Gate Supremacy & Honest Undeployed Reporting on evaluateAuditedRowWithRlPolicy
    const { evaluateAuditedRowWithRlPolicy } = await import('../server/rl/livePolicySignals');
    const baseItem = {
      id: 'nba_evt_veto_test',
      domain: 'nba',
      domainLabel: 'NBA',
      sport: 'basketball',
      league: 'NBA',
      leagueName: 'NBA',
      region: 'US',
      name: 'Boston Celtics @ New York Knicks',
      start: new Date(Date.now() + 7200_000).toISOString(),
      startTs: Date.now() + 7200_000,
      status: { state: 'pre', completed: false, detail: 'Scheduled' },
      home: { name: 'New York Knicks', abbr: 'NYK' },
      away: { name: 'Boston Celtics', abbr: 'BOS' },
      odds: { provider: 'FanDuel', homeMl: -115, awayMl: -105 },
      context: { news: [], injuries: [] },
      prediction: {
        market: 'moneyline',
        pick: 'NYK',
        pickName: 'New York Knicks',
        line: null,
        price: 1.87,
        american: '-115',
        prob: 0.61,
        modelHomeProb: 0.61,
        impliedProb: 0.512,
        edge: 0.098,
        ev: 0.14,
        confidence: 78,
        band: 'high',
        bandNote: 'High confidence band',
        verdict: 'bet',
        stakeUnits: 1.5,
        signals: [],
        reasoning: [],
        conflicts: 0,
        dataQuality: 0.9,
        updated: Date.now(),
      },
      sources: [],
      updated: new Date().toISOString(),
    };
    const vetoedRow = {
      item: baseItem,
      audit: {
        eventId: 'nba_evt_veto_test',
        eventName: 'Boston Celtics @ New York Knicks',
        domain: 'nba',
        leagueName: 'NBA',
        start: baseItem.start,
        startTs: baseItem.startTs,
        pickLabel: 'New York Knicks ML',
        market: 'moneyline',
        americanOdds: '-115',
        decimalOdds: 1.87,
        marketSource: 'fanduel' as const,
        marketProviderLabel: 'FanDuel',
        rawProb: 0.61,
        deviggedImpliedProb: 0.512,
        marketVig: 0.045,
        shrinkageLambda: 0.55,
        calibratedProb: 0.59,
        rawEdge: 0.098,
        calibratedEdge: 0.078,
        edgeThreshold: 0.025,
        rawEv: 0.14,
        calibratedEv: 0.103,
        riskAdjustedEv: 0.09,
        confidence: 78,
        band: 'high',
        dataQuality: 0.9,
        workerVerdict: 'bet',
        workerStakeUnits: 1.5,
        calibratedStakeUnits: 0,
        calibratedStakeDollars: 0,
        agreement: { aligned: 3, conflicts: 0, totalNonMarket: 3, netAgreementRatio: 1, demotedToLean: false, suppressed: false },
        auditedStatus: 'suppressed' as const,
        refusalGates: ['LOW_DATA_QUALITY', 'LIVE_OR_EXPIRED'] as Array<'LOW_DATA_QUALITY' | 'LIVE_OR_EXPIRED'>,
        refusalReasons: ['Live cutoff triggered'],
        isExpiredOrLive: true,
        topRisks: ['Live cutoff'],
        quoteTimestamp: new Date().toISOString(),
      },
    };
    const vetoSig = evaluateAuditedRowWithRlPolicy(vetoedRow, { bankroll: 10_000 });
    check(
      'hard refusal-gate supremacy clamps gated/expired RL signal to ABSTAIN / 0.00u / VETOED_BY_GUARDRAIL',
      vetoSig != null &&
        vetoSig.deploymentStatus === 'DEPLOYED' &&
        vetoSig.action === 'ABSTAIN' &&
        vetoSig.stakeTier === 0 &&
        vetoSig.stakeFraction === 0 &&
        vetoSig.recommendedUnits === 0 &&
        vetoSig.verdictStatus === 'VETOED_BY_GUARDRAIL' &&
        vetoSig.deskAgreement === 'GUARDRAIL_VETO' &&
        vetoSig.guardrailVeto.includes('LIVE_OR_EXPIRED'),
      JSON.stringify(vetoSig),
    );

    // Directional BACK-only pass gates (NEGATIVE_CALIBRATED_EV, BELOW_EDGE_THRESHOLD) must veto BACK
    // while allowing valid LAY_FADE signals when zero hard safety gates are tripped.
    const backBlockedByPassGates = evaluateAuditedRowWithRlPolicy(
      {
        ...vetoedRow,
        item: {
          ...baseItem,
          odds: { provider: 'FanDuel', homeMl: -102, awayMl: -118 },
          prediction: { ...baseItem.prediction, prob: 0.64, modelHomeProb: 0.64, impliedProb: 0.49, price: 1.98 },
        },
        audit: {
          ...vetoedRow.audit,
          eventId: 'nba_evt_back_pass_gate',
          decimalOdds: 1.98,
          rawProb: 0.64,
          deviggedImpliedProb: 0.49,
          calibratedProb: 0.64,
          rawEdge: 0.15,
          calibratedEdge: 0.15,
          dataQuality: 0.94,
          auditedStatus: 'pass' as const,
          refusalGates: ['NEGATIVE_CALIBRATED_EV', 'BELOW_EDGE_THRESHOLD'],
          refusalReasons: ['Directional BACK pass'],
          isExpiredOrLive: false,
        },
      },
      { bankroll: 10_000 },
    );
    check(
      'directional BACK-only pass gates veto BACK to ABSTAIN / 0.00u / VETOED_BY_GUARDRAIL',
      backBlockedByPassGates != null &&
        backBlockedByPassGates.action === 'ABSTAIN' &&
        backBlockedByPassGates.stakeFraction === 0 &&
        backBlockedByPassGates.verdictStatus === 'VETOED_BY_GUARDRAIL' &&
        backBlockedByPassGates.deskAgreement === 'GUARDRAIL_VETO',
      JSON.stringify(backBlockedByPassGates),
    );

    const layFadeBaseRow = {
      ...vetoedRow,
      item: {
        ...baseItem,
        odds: { provider: 'FanDuel', homeMl: -120, awayMl: 112 },
        prediction: { ...baseItem.prediction, prob: 0.34, modelHomeProb: 0.34, impliedProb: 0.545, price: 1.83 },
      },
      audit: {
        ...vetoedRow.audit,
        eventId: 'nba_evt_lay_fade_allowed',
        decimalOdds: 1.83,
        americanOdds: '-120',
        rawProb: 0.34,
        deviggedImpliedProb: 0.545,
        calibratedProb: 0.34,
        rawEdge: -0.205,
        calibratedEdge: -0.205,
        dataQuality: 0.94,
        agreement: { aligned: 0, conflicts: 3, totalNonMarket: 3, netAgreementRatio: -0.9, demotedToLean: true, suppressed: false },
        auditedStatus: 'pass' as const,
        refusalGates: ['NEGATIVE_CALIBRATED_EV', 'BELOW_EDGE_THRESHOLD'] as Array<'NEGATIVE_CALIBRATED_EV' | 'BELOW_EDGE_THRESHOLD'>,
        refusalReasons: ['Negative BACK EV'],
        isExpiredOrLive: false,
      },
    };
    const layFadeAllowedSig = evaluateAuditedRowWithRlPolicy(layFadeBaseRow, { bankroll: 10_000 });
    check(
      'directional BACK-only pass gates allow valid LAY_FADE (DIVERGE_LAY_FADE) when zero hard safety gates exist',
      layFadeAllowedSig != null &&
        layFadeAllowedSig.deploymentStatus === 'DEPLOYED' &&
        layFadeAllowedSig.action === 'LAY_FADE' &&
        layFadeAllowedSig.stakeFraction > 0 &&
        layFadeAllowedSig.verdictStatus === 'ACTIVE_SIGNAL' &&
        layFadeAllowedSig.deskAgreement === 'DIVERGE_LAY_FADE' &&
        layFadeAllowedSig.guardrailVeto.length === 0,
      JSON.stringify(layFadeAllowedSig),
    );

    const layFadeBlockedLive = evaluateAuditedRowWithRlPolicy(
      {
        ...layFadeBaseRow,
        audit: {
          ...layFadeBaseRow.audit,
          refusalGates: ['LIVE_OR_EXPIRED'],
          isExpiredOrLive: true,
        },
      },
      { bankroll: 10_000 },
    );
    const layFadeBlockedQuality = evaluateAuditedRowWithRlPolicy(
      {
        ...layFadeBaseRow,
        audit: {
          ...layFadeBaseRow.audit,
          refusalGates: ['LOW_DATA_QUALITY'],
          isExpiredOrLive: false,
        },
      },
      { bankroll: 10_000 },
    );
    check(
      'hard safety gates LIVE_OR_EXPIRED and LOW_DATA_QUALITY block LAY_FADE as well as BACK',
      layFadeBlockedLive != null &&
        layFadeBlockedLive.action === 'ABSTAIN' &&
        layFadeBlockedLive.stakeFraction === 0 &&
        layFadeBlockedLive.verdictStatus === 'VETOED_BY_GUARDRAIL' &&
        layFadeBlockedQuality != null &&
        layFadeBlockedQuality.action === 'ABSTAIN' &&
        layFadeBlockedQuality.stakeFraction === 0 &&
        layFadeBlockedQuality.verdictStatus === 'VETOED_BY_GUARDRAIL',
      JSON.stringify({ layFadeBlockedLive, layFadeBlockedQuality }),
    );

    const nflUndeployedSig = evaluateAuditedRowWithRlPolicy({
      ...vetoedRow,
      audit: {
        ...vetoedRow.audit,
        eventId: 'nfl_evt_undeployed',
        domain: 'nfl',
        leagueName: 'NFL',
        auditedStatus: 'qualifies',
        refusalGates: [],
        refusalReasons: [],
        isExpiredOrLive: false,
      },
    });
    check(
      'undeployed sport reports UNDEPLOYED with null provenanceHash and zero action',
      nflUndeployedSig != null &&
        nflUndeployedSig.deploymentStatus === 'UNDEPLOYED' &&
        nflUndeployedSig.provenanceHash === null &&
        nflUndeployedSig.action === null &&
        nflUndeployedSig.verdictStatus === 'UNDEPLOYED',
      JSON.stringify(nflUndeployedSig),
    );

    // The HTTP bridge calls `callTool` directly, so it must apply the same zod
    // defaults the SDK applies; otherwise omitted args crash instead of defaulting.
    const { callTool } = await import('../src/mcp/tools');
    const bare = await callTool('dvk_prepare', { eventIds: ['a', 'b', 'c'] });
    const bareJson = safe(bare.content[0].text);
    check('omitted args default on the direct path', bareJson?.refusal === 'unconfirmed' && bareJson?.cost === 3, bare.content[0].text);
    const bogus = await callTool('dvk_kelly', { prob: 'nope' });
    check('bad args are a named error, not a crash', bogus.isError === true && String(bogus.content[0].text).includes('Invalid arguments'), bogus.content[0].text);
    const rlHttpCall = await callTool('dvk_rl_deployed_policies', { sport: 'NBA' });
    const rlHttpJson = safe(rlHttpCall.content[0].text);
    check(
      'HTTP bridge callTool applies defaults and returns deployed NBA RL policy',
      rlHttpCall.isError !== true && rlHttpJson?.deployedCount === 1 && rlHttpJson?.policies?.[0]?.sport === 'NBA',
      rlHttpCall.content[0].text,
    );

    // Cached items must price free without anyone claiming `held`, and an expired
    // hit must be charged again rather than served as if it were fresh.
    const { put, cacheKey, clear, CACHE_TTL_MS } = await import('../src/lib/spec/prepareCache');
    clear();
    const ids = ['c1', 'c2', 'c3'];
    const estimateOf = async (eventIds: string[]) => safe((await callTool('dvk_estimate_preparation', { eventIds })).content[0].text);

    const warm = await estimateOf(ids);
    check('a cold estimate prices every item', warm?.cost === 3 && warm?.cached === 0, JSON.stringify(warm));
    ids.forEach((id) => put(cacheKey(undefined, id), { id }));
    const warmHit = await estimateOf(ids);
    check('cached items cost nothing without a held claim', warmHit?.cost === 0 && warmHit?.cached === 3, JSON.stringify(warmHit));
    ids.forEach((id) => put(cacheKey(undefined, id), { id }, Date.now() - CACHE_TTL_MS - 1));
    const stale = await estimateOf(ids);
    check('an expired hit is priced as a fetch again', stale?.cost === 3 && stale?.expired === 3, JSON.stringify(stale));

    // A quote is a cap: over-confirming spends the real figure, under-confirming refuses.
    ids.forEach((id) => put(cacheKey(undefined, id), { id }, Date.now() - CACHE_TTL_MS - 1));
    const over = await callTool('dvk_prepare', { eventIds: ids, confirm_cost: 9 });
    const overJson = safe(over.content[0].text);
    check('an over-confirmed cap proceeds at the real cost', over.isError !== true && overJson?.spent === 3 && overJson?.overConfirmed === 6, over.content[0].text);
    const short = await callTool('dvk_prepare', { eventIds: ids, confirm_cost: 1 });
    check('a short confirmation still refuses', short.isError === true && safe(short.content[0].text)?.refusal === 'mismatch', short.content[0].text);
    clear();

    // (a) Integer -3 push-adjusted validateOddsEvConsistency card rendering & DNB/asian_handicap canPush
    const { validateOddsEvConsistency } = await import('../src/lib/marketIsolation');
    const { auditPredictionItem } = await import('../server/dvkMath');
    const intSpreadCard = {
      price: '-110',
      market: 'spread',
      rawProbPct: 49.0,
      calibratedProbPct: 49.0,
      calibratedEvPct: 2.5,
      pushProbPct: 9.5,
    };
    const intSpreadWithPush = validateOddsEvConsistency({
      odds: intSpreadCard.price,
      modelProb: intSpreadCard.calibratedProbPct ?? intSpreadCard.rawProbPct,
      evPct: intSpreadCard.calibratedEvPct,
      marketType: intSpreadCard.market,
      pushProb: intSpreadCard.pushProbPct != null ? intSpreadCard.pushProbPct / 100 : 0,
    });
    const intSpreadWithoutPush = validateOddsEvConsistency({
      odds: intSpreadCard.price,
      modelProb: intSpreadCard.calibratedProbPct ?? intSpreadCard.rawProbPct,
      evPct: intSpreadCard.calibratedEvPct,
      marketType: intSpreadCard.market,
      pushProb: 0,
    });
    check(
      'integer -3 spread card passes validateOddsEvConsistency with pushProb=9.5% (and would flag without pushProb)',
      intSpreadWithPush.passed && !intSpreadWithPush.flagged_for_review && !intSpreadWithoutPush.passed && intSpreadWithoutPush.flagged_for_review,
      JSON.stringify({ intSpreadWithPush, intSpreadWithoutPush }),
    );

    const dnbAudit = auditPredictionItem({
      ...baseItem,
      domain: 'soccer',
      league: 'EPL',
      leagueName: 'EPL',
      odds: { provider: 'FanDuel', homeMl: -150, awayMl: 130 },
      prediction: { ...baseItem.prediction, market: 'draw_no_bet', pick: 'home', line: null, prob: 0.56, price: 1.67, american: '-150' },
      markets: {
        draw_no_bet: {
          market_type: 'draw_no_bet',
          sport_key: 'soccer',
          period: 'full_game',
          selection: 'New York Knicks DNB',
          selection_side: 'home',
          scoring_unit: 'goals',
          pick: 'home',
          odds: -150,
          american: '-150',
          model_prob: 0.56,
          market_devigged_prob: 0.54,
          push_prob: 0.22,
          edge_pct: 2.0,
          ev_pct: 12.0,
          stake_units: 1.0,
          confidence: 70,
          band: 'strong',
          band_note: 'DNB',
          verdict: 'bet',
          conflicts: 0,
          data_quality: 0.9,
          signals: [],
          rationale: [],
        },
      },
    });
    const ahIntAudit = auditPredictionItem({
      ...baseItem,
      domain: 'soccer',
      prediction: { ...baseItem.prediction, market: 'asian_handicap', pick: 'home', line: -1, prob: 0.52, price: 1.91, american: '-110' },
      markets: {
        asian_handicap: {
          market_type: 'asian_handicap',
          sport_key: 'soccer',
          period: 'full_game',
          selection: 'Home -1',
          selection_side: 'home',
          scoring_unit: 'goals',
          pick: 'home',
          posted_line: -1,
          odds: -110,
          american: '-110',
          model_prob: 0.52,
          market_devigged_prob: 0.5,
          push_prob: 0.19,
          edge_pct: 2.0,
          ev_pct: 10.0,
          stake_units: 1.0,
          confidence: 70,
          band: 'strong',
          band_note: 'AH -1',
          verdict: 'bet',
          conflicts: 0,
          data_quality: 0.9,
          signals: [],
          rationale: [],
        },
      },
    });
    const ahHalfAudit = auditPredictionItem({
      ...baseItem,
      domain: 'soccer',
      prediction: { ...baseItem.prediction, market: 'asian_handicap', pick: 'home', line: -1.5, prob: 0.52, price: 1.91, american: '-110' },
      markets: {
        asian_handicap: {
          market_type: 'asian_handicap',
          sport_key: 'soccer',
          period: 'full_game',
          selection: 'Home -1.5',
          selection_side: 'home',
          scoring_unit: 'goals',
          pick: 'home',
          posted_line: -1.5,
          odds: -110,
          american: '-110',
          model_prob: 0.52,
          market_devigged_prob: 0.5,
          push_prob: 0.19,
          edge_pct: 2.0,
          ev_pct: 10.0,
          stake_units: 1.0,
          confidence: 70,
          band: 'strong',
          band_note: 'AH -1.5',
          verdict: 'bet',
          conflicts: 0,
          data_quality: 0.9,
          signals: [],
          rationale: [],
        },
      },
    });
    check(
      'draw_no_bet and integer asian_handicap preserve canPush=true & pushProb>0 while .5 asian_handicap forces canPush=false & pushProb=0',
      dnbAudit.canPush === true &&
        (dnbAudit.pushProb ?? 0) > 0.2 &&
        ahIntAudit.canPush === true &&
        (ahIntAudit.pushProb ?? 0) > 0.15 &&
        ahHalfAudit.canPush === false &&
        ahHalfAudit.pushProb === 0,
      JSON.stringify({ dnb: [dnbAudit.canPush, dnbAudit.pushProb], ahInt: [ahIntAudit.canPush, ahIntAudit.pushProb], ahHalf: [ahHalfAudit.canPush, ahHalfAudit.pushProb] }),
    );

    // (b) Tennis Under 2.5 + Over 2.5 sets sum to 1.0
    const { evaluateSportMarketDistribution, tennisSetOutcome } = await import('../src/lib/spec/sportModels');
    const tennisOverDirect = tennisSetOutcome({ bestOf: 3, playerASetProb: 0.65, side: 'over', marketType: 'total', line: 2.5 });
    const tennisUnderDirect = tennisSetOutcome({ bestOf: 3, playerASetProb: 0.65, side: 'under', marketType: 'total', line: 2.5 });
    const tennisOverEval = evaluateSportMarketDistribution({
      sportKey: 'tennis',
      marketType: 'total',
      side: 'over',
      line: 2.5,
      projectedHomeMargin: 1.5,
      projectedTotal: 2.5,
    });
    const tennisUnderEval = evaluateSportMarketDistribution({
      sportKey: 'tennis',
      marketType: 'total',
      side: 'under',
      line: 2.5,
      projectedHomeMargin: 1.5,
      projectedTotal: 2.5,
    });
    check(
      'Tennis Under 2.5 + Over 2.5 sets sum cleanly to 1.0 via both tennisSetOutcome and evaluateSportMarketDistribution',
      Math.abs(tennisOverDirect.winProb + tennisUnderDirect.winProb - 1.0) < 1e-6 &&
        Math.abs(tennisOverDirect.winProb - tennisUnderDirect.lossProb) < 1e-6 &&
        Math.abs(tennisOverEval.winProb + tennisUnderEval.winProb - 1.0) < 1e-6 &&
        Math.abs(tennisOverEval.winProb - tennisUnderEval.lossProb) < 1e-6 &&
        tennisUnderEval.winProb > 0.5,
      JSON.stringify({ tennisOverDirect, tennisUnderDirect, tennisOverEval, tennisUnderEval }),
    );

    await client.close();
  } finally {
    if (prevRlDir === undefined) delete process.env.DVK_RL_DATA_DIR;
    else process.env.DVK_RL_DATA_DIR = prevRlDir;
    fs.rmSync(tempRlDir, { recursive: true, force: true });
  }
  console.log(failures === 0 ? 'MCP SMOKE OK' : `MCP SMOKE ${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}

function safe(text: string): Record<string, any> | null {
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    return null;
  }
}

main().catch((err) => {
  console.error('mcp check crashed:', err);
  process.exitCode = 1;
});
