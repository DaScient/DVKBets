import assert from 'node:assert/strict';
import { __internals as workerInternals } from '../bets_worker.js';
import {
  buildDeepResearchInstruction,
  buildTargetedLookupInstruction,
  parseIntent,
} from '../server/chatbotAgent.ts';
import { executeDeskAgentTool } from '../server/agentTools.ts';
import { buildDvkSystemConstitution } from '../server/dvkEngine.ts';
import {
  auditPredictionItem,
  evaluateHookAndPushMath,
  parseUserQuotedSpreadFromPrompt,
} from '../server/dvkMath.ts';
import {
  extractEspnBookQuoteFromOddsList,
  formatEspnVenueName,
} from '../server/multiTierFeeds.ts';
import {
  fetchPregameMarketAndVenueGrounding,
  needsPregameMarketGrounding,
} from '../server/pregameGroundingFallback.ts';
import {
  assertComplianceStateMatchesSelection,
  attributeNewsCatalysts,
  checkJurisdictionCompliance,
  filterEventCatalysts,
} from '../server/predictionsQuant.ts';
import type { PredictionItem } from '../src/types/prediction.ts';

const AUDIT_PROMPT =
  'Audit Texas Tech Red Raiders @ Louisville Cardinals (eventId: 74ftxz). Should I bet Texas Tech +2.5 (-110) or pass?';

const EVENT_START_ISO = '2026-11-25T01:00:00.000Z'; // 6:00 PM Phoenix (MST / UTC-7) on 2026-11-24
const EVENT_START_MS = Date.parse(EVENT_START_ISO);

async function run() {
  console.log('Running DVKbets™ Texas Tech @ Louisville (eventId: 74ftxz) Regression Suite...\n');

  assert.ok(workerInternals, 'bets_worker.js must expose __internals');

  // =========================================================================
  // 1. Decouple State Compliance from Prompt Text
  // =========================================================================
  {
    const intentAz = parseIntent(AUDIT_PROMPT, {
      domainFocus: 'ncaab',
      userState: 'AZ',
      clientTimeZone: 'America/Phoenix',
    });
    assert.equal(
      intentAz.userState,
      'AZ',
      'Prompt mentioning "Texas Tech" must resolve to dropdown state AZ, NOT TX'
    );
    assert.equal(intentAz.eventId, '74ftxz', 'Should parse "(eventId: 74ftxz)" with space after colon');
    assert.equal(
      intentAz.domains.includes('risk_regulation'),
      false,
      'Mentioning "Texas Tech" must NOT falsely trigger risk_regulation domain'
    );

    const complianceAz = checkJurisdictionCompliance(intentAz.userState);
    assert.equal(complianceAz.stateCode, 'AZ');
    assert.equal(complianceAz.sportsbookLegal, true, 'AZ online sportsbooks are legal');

    // Guardrail assertion passes on match and throws on mismatch
    assertComplianceStateMatchesSelection('AZ', complianceAz.stateCode);
    assert.throws(
      () => assertComplianceStateMatchesSelection('AZ', 'TX'),
      /COMPLIANCE_STATE_MISMATCH/,
      'Guardrail must throw when auditor compliance state (TX) mismatches selected dropdown (AZ)'
    );

    // Fallback when dropdown unset: uses verified session timezone (America/Phoenix -> AZ), never prompt text ("Texas")
    const intentUnset = parseIntent(AUDIT_PROMPT, {
      domainFocus: 'ncaab',
      clientTimeZone: 'America/Phoenix',
    });
    assert.equal(
      intentUnset.userState,
      'AZ',
      'When dropdown is unset, jurisdiction must fall back to session timezone AZ, NOT prompt text TX'
    );

    // Agent tool guardrail: LLM passing hallucinated stateCode="TX" must NOT override locked ctx.userState="AZ"
    const toolCtx = {
      defaultDomain: 'ncaab',
      userState: 'AZ',
      userTimeZone: 'America/Phoenix',
      deskCards: { matchedDomains: [] as any[] },
      invocations: [] as any[],
    };
    const toolRes = await executeDeskAgentTool(
      'check_feed_telemetry_and_compliance',
      { stateCode: 'TX', newsDomain: 'ncaab' },
      toolCtx
    );
    const toolCompliance = toolRes.compliance as { stateCode?: string; sportsbookLegal?: boolean };
    assert.equal(
      toolCompliance.stateCode,
      'AZ',
      'check_feed_telemetry_and_compliance must lock to selected dropdown state AZ even if args.stateCode="TX"'
    );
    assert.equal(toolCompliance.sportsbookLegal, true);

    console.log('✓ [1] State compliance strictly decoupled from prompt text (AZ locked, TX blocked)');
  }

  // =========================================================================
  // 2. Deterministic .5 Hook & Push Math in BetsWorker™ + System Prompt Rules
  // =========================================================================
  {
    const parsedBet = parseUserQuotedSpreadFromPrompt(AUDIT_PROMPT);
    assert.ok(parsedBet, 'Should parse "Texas Tech +2.5 (-110)" from prompt');
    assert.equal(parsedBet.teamQuery, 'Texas Tech');
    assert.equal(parsedBet.line, 2.5);
    assert.equal(parsedBet.americanOdds, -110);

    // BetsWorker™ deterministic hook validation
    const workerHook = workerInternals.evaluateSpreadHookAndPushWorker({
      teamName: 'Texas Tech Red Raiders',
      line: 2.5,
      americanOdds: -110,
      consensusHomeTeam: 'Louisville Cardinals',
      consensusAwayTeam: 'Texas Tech Red Raiders',
      consensusHomeSpread: 3.5, // Louisville +3.5, Texas Tech -3.5 (favorite)
      consensusHomeMl: 145,
      consensusAwayMl: -175,
    });
    assert.equal(workerHook.isHalfPoint, true);
    assert.equal(workerHook.canPush, false, 'BetsWorker must hardcode canPush=false on +2.5');
    assert.equal(workerHook.pushProb, 0, 'BetsWorker must hardcode pushProb=0 on +2.5');
    assert.equal(workerHook.pushProbability, 0);
    assert.ok(
      workerHook.breakEvenProb != null && Math.abs(workerHook.breakEvenProb - 110 / 210) < 1e-4,
      `Expected break-even ~0.52381 directly from -110, got ${workerHook.breakEvenProb}`
    );
    assert.equal(
      workerHook.invertedSign,
      true,
      'BetsWorker must flag invertedSign=true when Texas Tech is quoted +2.5 but consensus favors Texas Tech (-3.5 / -175)'
    );
    assert.equal(workerHook.signMismatchCode, 'SIGN_MISMATCH');

    // Server dvkMath deterministic hook validation agrees 1:1
    const mathHook = evaluateHookAndPushMath({
      teamName: parsedBet.teamQuery,
      line: parsedBet.line,
      americanOdds: parsedBet.americanOdds ?? -110,
      consensusHomeTeam: 'Louisville Cardinals',
      consensusAwayTeam: 'Texas Tech Red Raiders',
      consensusHomeSpread: 3.5,
      consensusHomeMl: 145,
      consensusAwayMl: -175,
    });
    assert.equal(mathHook.canPush, false);
    assert.equal(mathHook.pushProb, 0);
    assert.equal(mathHook.breakEvenPct, 52.38);
    assert.equal(mathHook.invertedSign, true);
    assert.equal(mathHook.signMismatchCode, 'SIGN_MISMATCH');

    // Whole-number spread (+3) retains canPush=true
    const wholeHook = workerInternals.evaluateSpreadHookAndPushWorker({
      teamName: 'Louisville Cardinals',
      line: 3,
      americanOdds: -110,
    });
    assert.equal(wholeHook.isHalfPoint, false);
    assert.equal(wholeHook.canPush, true);

    // auditPredictionItem forces canPush=false and pushProb=0 on .5 spreads even if upstream had bogus push_prob
    const syntheticItem: PredictionItem = {
      id: '74ftxz',
      domain: 'ncaab',
      domainLabel: 'NCAAB',
      sport: 'basketball',
      region: 'US',
      league: 'ncaab',
      leagueName: 'NCAAB',
      name: 'Texas Tech Red Raiders vs Louisville Cardinals',
      start: new Date(Date.now() + 3 * 3600_000).toISOString(),
      startTs: Date.now() + 3 * 3600_000,
      neutralSite: true,
      venueName: 'MGM Grand Garden Arena, Las Vegas, NV',
      status: { state: 'pre', completed: false, detail: 'Scheduled' },
      context: { news: [], injuries: [], weather: null },
      sources: [{ name: 'ESPN', type: 'market' }],
      updated: new Date().toISOString(),
      home: { id: '97', name: 'Louisville Cardinals', abbr: 'LOU' },
      away: { id: '2641', name: 'Texas Tech Red Raiders', abbr: 'TTU' },
      odds: {
        source: 'espn',
        provider: 'ESPN BET',
        homeMl: 145,
        awayMl: -175,
        spread: 3.5,
        spreadHomePrice: -110,
        spreadAwayPrice: -110,
        total: 153.5,
        overPrice: -110,
        underPrice: -110,
      },
      prediction: {
        pick: 'away',
        pickName: 'Texas Tech Red Raiders -3.5',
        market: 'spread',
        line: -3.5,
        price: -110,
        american: '-110',
        prob: 0.56,
        modelHomeProb: 0.44,
        impliedProb: 0.5,
        edge: 0.06,
        ev: 0.069,
        confidence: 62,
        band: 'strong',
        bandNote: 'Strength-of-signal score',
        verdict: 'Lean',
        stakeUnits: 0.5,
        conflicts: 0,
        dataQuality: 0.85,
        updated: Date.now(),
        signals: [
          { key: 'rating', label: 'Rating', prob: 0.56, weight: 0.5, quality: 0.85, agree: 'away', scope: 'side', detail: 'TTU power rating edge' },
          { key: 'market', label: 'Market', prob: 0.5, weight: 0.5, quality: 0.9, agree: 'away', scope: 'side', detail: 'Consensus spread -3.5' },
        ],
        reasoning: ['Neutral-site matchup at MGM Grand Garden Arena, Las Vegas, NV'],
      },
      markets: {
        spread: {
          market_type: 'spread',
          pick: 'away',
          selection: 'Texas Tech Red Raiders -3.5',
          selection_side: 'away',
          posted_line: -3.5,
          push_prob: 0.04, // Deliberately corrupted upstream value to verify hard zeroing
          model_prob: 0.56,
          market_devigged_prob: 0.5,
          odds: -110,
          american: '-110',
          edge_pct: 3.0,
          ev_pct: 1.2,
          confidence: 62,
          band: 'strong',
          band_note: 'Strength-of-signal score',
          conflicts: 0,
          data_quality: 0.85,
          verdict: 'Lean',
          stake_units: 0.25,
          signals: [],
          rationale: [],
        },
      },
      selected_pick: {
        market_type: 'spread',
        selection: 'Texas Tech Red Raiders -3.5',
        selection_side: 'away',
        line_value: -3.5,
      },
    };
    const audit = auditPredictionItem(syntheticItem, {
      quoteTimestamp: new Date().toISOString(),
    });
    assert.equal(audit.canPush, false, 'auditPredictionItem must set canPush=false on -3.5 spread');
    assert.equal(audit.pushProb, 0, 'auditPredictionItem must override bogus push_prob to 0 on -3.5 spread');

    // Verify system prompt constraints forbid calling .5 lines pushable
    for (const [label, promptText] of [
      ['buildDvkSystemConstitution', buildDvkSystemConstitution(1000)],
      ['buildDeepResearchInstruction', buildDeepResearchInstruction('AZ', 'ncaab')],
      ['buildTargetedLookupInstruction', buildTargetedLookupInstruction('AZ', 'ncaab')],
    ] as const) {
      assert.match(
        promptText,
        /\.5.*(canPush\s*=\s*false|zero push probability)|canPush\s*=\s*false.*pushProbability\s*=\s*0/is,
        `${label} must explicitly encode the .5 canPush=false / pushProbability=0 constraint`
      );
      assert.match(
        promptText,
        /FORBIDDEN|NEVER describe any `\.5`/i,
        `${label} must forbid describing .5 spreads/totals as pushable`
      );
    }

    console.log('✓ [2] BetsWorker™ deterministic .5 hook/push math & DeepSeek prompt constraints verified');
  }

  // =========================================================================
  // 3. Missing Spread Feeds, Fallback Grounding, and Neutral-Site Context
  // =========================================================================
  {
    // 3a. Multi-entry ESPN odds parser preserves spread & ML even when odds[0] only has total=153.5
    const espnCompFixture = {
      id: '74ftxz',
      neutralSite: true,
      venue: {
        fullName: 'MGM Grand Garden Arena',
        address: { city: 'Las Vegas', state: 'NV' },
      },
      competitors: [
        {
          homeAway: 'home',
          team: { id: '97', displayName: 'Louisville Cardinals', abbreviation: 'LOU', shortDisplayName: 'Louisville' },
        },
        {
          homeAway: 'away',
          team: { id: '2641', displayName: 'Texas Tech Red Raiders', abbreviation: 'TTU', shortDisplayName: 'Texas Tech' },
        },
      ],
      odds: [
        // Entry 0 only carries total (the exact bug that previously dropped spread/ML!)
        { provider: { name: 'ESPN BET' }, overUnder: 153.5, overOdds: -110, underOdds: -110 },
        // Entry 1 carries nested pointSpread & moneyline
        {
          provider: { name: 'Consensus' },
          details: 'TTU -3.5',
          pointSpread: {
            home: { close: { line: '+3.5', odds: '-110' } },
            away: { close: { line: '-3.5', odds: '-110' } },
          },
          moneyline: {
            home: { close: { odds: '+145' } },
            away: { close: { odds: '-175' } },
          },
        },
      ],
    };

    const workerOdds = workerInternals.espnOdds(
      espnCompFixture,
      'ncaab',
      { id: '97', name: 'Louisville Cardinals', abbr: 'LOU' },
      { id: '2641', name: 'Texas Tech Red Raiders', abbr: 'TTU' }
    );
    assert.ok(workerOdds, 'espnOdds must return merged quote');
    assert.equal(workerOdds.total, 153.5);
    assert.equal(workerOdds.spread, 3.5, 'Louisville (listed home) spread must be +3.5 (Texas Tech -3.5)');
    assert.equal(workerOdds.homeMl, 145);
    assert.equal(workerOdds.awayMl, -175);

    const feedRes = extractEspnBookQuoteFromOddsList(espnCompFixture.odds as any[], {
      homeName: 'Louisville Cardinals',
      awayName: 'Texas Tech Red Raiders',
      homeAbbr: 'LOU',
      awayAbbr: 'TTU',
      nowMs: EVENT_START_MS,
    });
    assert.ok(feedRes.quote, 'extractEspnBookQuoteFromOddsList must merge across odds entries');
    assert.equal(feedRes.quote.total?.point, 153.5);
    assert.equal(feedRes.quote.spread?.homePoint, 3.5);
    assert.equal(feedRes.quote.spread?.awayPoint, -3.5);
    assert.equal(feedRes.quote.moneyline?.homePrice, 145);
    assert.equal(feedRes.quote.moneyline?.awayPrice, -175);

    // 3b. Neutral-site & venueName preserved end-to-end through normalizeEspn -> itemView
    const venueLabel = formatEspnVenueName(espnCompFixture.venue);
    assert.equal(venueLabel, 'MGM Grand Garden Arena, Las Vegas, NV');

    const normalizedEvent = workerInternals.normalizeEspn(
      {
        id: '74ftxz',
        name: 'Texas Tech Red Raiders at Louisville Cardinals',
        shortName: 'TTU vs LOU',
        date: EVENT_START_ISO,
        status: { type: { state: 'pre', shortDetail: 'Nov 24 - 6:00 PM MST' } },
        competitions: [espnCompFixture],
      },
      { key: 'ncaab', sport: 'basketball', region: 'US', priors: {} },
      { slug: 'mens-college-basketball', name: 'NCAAB', country: 'US' }
    );
    assert.ok(normalizedEvent, 'normalizeEspn must return normalized event');
    assert.equal(normalizedEvent.neutralSite, true);
    assert.equal(normalizedEvent.venueName, 'MGM Grand Garden Arena, Las Vegas, NV');

    const serializedView = workerInternals.itemView(normalizedEvent);
    assert.equal(serializedView.neutralSite, true, 'itemView must serialize neutralSite=true');
    assert.equal(
      serializedView.venueName,
      'MGM Grand Garden Arena, Las Vegas, NV',
      'itemView must serialize venueName'
    );

    // 3c. Automatic Gemini fallback grounding triggers when primary spread/ML are null (total-only feed)
    assert.equal(
      needsPregameMarketGrounding({
        statusState: 'pre',
        primarySpread: null,
        primaryHomeMl: null,
        primaryAwayMl: null,
      }),
      true
    );

    const grounded = await fetchPregameMarketAndVenueGrounding({
      eventId: '74ftxz',
      awayTeam: 'Texas Tech Red Raiders',
      homeTeam: 'Louisville Cardinals',
      league: 'NCAAB',
      startIso: EVENT_START_ISO,
      statusState: 'pre',
      primarySpread: null,
      primaryHomeMl: null,
      primaryAwayMl: null,
      primaryTotal: 153.5,
      searchRunner: async () => ({
        text: JSON.stringify({
          consensusFavorite: 'Texas Tech Red Raiders',
          favoriteSpread: -3.5,
          homeSpread: 3.5,
          awaySpread: -3.5,
          homeMoneyline: 145,
          awayMoneyline: -175,
          total: 153.5,
          neutralSite: true,
          venueName: 'MGM Grand Garden Arena, Las Vegas, NV',
          summary:
            'Texas Tech is a 3.5-point consensus favorite (-175 ML) over Louisville (+145 ML) at a neutral site in Las Vegas.',
        }),
        sources: [{ title: 'Consensus Odds Feed', url: 'https://example.com/ncaab/ttu-lou' }],
      }),
    });

    assert.equal(grounded.triggered, true);
    assert.equal(grounded.source, 'gemini_google_search');
    assert.equal(grounded.neutralSite, true, 'Grounded fixture context must identify neutralSite=true');
    assert.match(grounded.venueName || '', /Las Vegas/i, 'Grounded venue must identify Las Vegas');
    assert.equal(grounded.consensusFavorite, 'Texas Tech Red Raiders');
    assert.equal(grounded.awaySpread, -3.5);
    assert.equal(grounded.homeSpread, 3.5);

    // Chaining grounded consensus into BetsWorker™ hook audit catches the inverted +2.5 sign
    const chainedAudit = evaluateHookAndPushMath({
      teamName: 'Texas Tech',
      line: 2.5,
      americanOdds: -110,
      consensusHomeTeam: 'Louisville Cardinals',
      consensusAwayTeam: 'Texas Tech Red Raiders',
      consensusHomeSpread: grounded.homeSpread,
      consensusHomeMl: grounded.homeMl,
      consensusAwayMl: grounded.awayMl,
    });
    assert.equal(chainedAudit.canPush, false);
    assert.equal(chainedAudit.pushProb, 0);
    assert.equal(chainedAudit.invertedSign, true);
    assert.equal(chainedAudit.signMismatchCode, 'SIGN_MISMATCH');

    console.log(
      '✓ [3] Spread/ML multi-entry mapping, neutralSite/venueName (Las Vegas), & automatic grounding fallback verified'
    );
  }

  // =========================================================================
  // 4. Tighten Catalyst & News-Matching Filters (14-Day TTL + Strict Entity Match)
  // =========================================================================
  {
    const candidateArticles = [
      {
        headline: 'Texas Tech Red Raiders March Madness 2026 NCAA Tournament bracket preview',
        source: 'Sports Illustrated',
        published: '2026-03-19T14:00:00.000Z',
        publishedAt: '2026-03-19T14:00:00.000Z',
        url: 'https://si.com/college/2026-03-19/texas-tech-bracket',
      },
      {
        headline: 'Wright State Raiders vs. St. Bonaventure Bonnies highlights',
        source: 'ESPN Video',
        published: '2026-11-24T12:00:00.000Z',
        publishedAt: '2026-11-24T12:00:00.000Z',
        url: 'https://espn.com/video/wright-state-st-bonaventure',
      },
      {
        headline: 'Texas Tech Red Raiders starting guard upgraded to probable ahead of Louisville game',
        source: 'ESPN',
        published: '2026-11-23T18:00:00.000Z',
        publishedAt: '2026-11-23T18:00:00.000Z',
        url: 'https://espn.com/ncaab/texas-tech-injury-update',
      },
      {
        headline: 'Louisville Cardinals forward ruled out for season after knee surgery',
        source: 'ESPN',
        published: '2026-10-25T15:00:00.000Z',
        publishedAt: '2026-10-25T15:00:00.000Z',
        url: 'https://espn.com/ncaab/louisville-season-ending-update',
      },
    ];

    // 4a. BetsWorker™ filterEventNewsWorker
    const mockWorkerEvent = {
      id: '74ftxz',
      domain: 'ncaab',
      startTs: EVENT_START_MS,
      home: { id: '97', name: 'Louisville Cardinals', abbr: 'LOU' },
      away: { id: '2641', name: 'Texas Tech Red Raiders', abbr: 'TTU' },
    };
    const workerFiltered = workerInternals.filterEventNewsWorker(
      candidateArticles,
      mockWorkerEvent,
      EVENT_START_MS
    );
    assert.equal(
      workerFiltered.length,
      2,
      `Expected 2 valid worker news items (1 recent + 1 season-ending), got ${workerFiltered.length}: ${workerFiltered.map((x: any) => x.headline).join(' | ')}`
    );
    assert.ok(
      !workerFiltered.some((x: any) => /March Madness|bracket/i.test(x.headline)),
      'Stale March 2026 SI bracket article must be filtered out (>14 days)'
    );
    assert.ok(
      !workerFiltered.some((x: any) => /Wright State|St\. Bonaventure/i.test(x.headline)),
      'Unrelated Wright State Raiders vs St. Bonaventure clip must be filtered out'
    );

    // 4b. Server predictionsQuant filterEventCatalysts
    const serverFiltered = filterEventCatalysts(candidateArticles, {
      eventId: '74ftxz',
      homeTeam: 'Louisville Cardinals',
      awayTeam: 'Texas Tech Red Raiders',
      homeTeamId: '97',
      awayTeamId: '2641',
      startTs: EVENT_START_MS,
      domain: 'ncaab',
      maxAgeDays: 14,
    });
    assert.equal(serverFiltered.length, 2, 'filterEventCatalysts must keep exactly the 2 valid items');
    assert.ok(!serverFiltered.some((x) => /March Madness/i.test(x.headline || '')));
    assert.ok(!serverFiltered.some((x) => /Wright State/i.test(x.headline || '')));
    assert.ok(serverFiltered.some((x) => /starting guard upgraded/i.test(x.headline || '')));
    assert.ok(serverFiltered.some((x) => /ruled out for season/i.test(x.headline || '')));

    // 4c. attributeNewsCatalysts with dropStale=true & dropUnmatched=true
    const attributed = attributeNewsCatalysts(
      candidateArticles.map((a) => ({
        headline: a.headline,
        source: a.source,
        publishedAt: a.publishedAt,
        url: a.url,
        domain: 'ncaab',
      })),
      [
        {
          eventId: '74ftxz',
          eventName: 'Texas Tech Red Raiders vs Louisville Cardinals',
          teams: ['Texas Tech Red Raiders', 'Louisville Cardinals'],
          teamIds: ['2641', '97'],
          domain: 'ncaab',
          startTs: EVENT_START_MS,
          moveTs: EVENT_START_MS - 3600_000,
          moveSummary: 'TTU -2.0 -> -3.5',
        },
      ],
      {
        referenceNowMs: EVENT_START_MS,
        maxAgeDays: 14,
        dropStale: true,
        dropUnmatched: true,
      }
    );
    assert.equal(attributed.length, 2, 'attributeNewsCatalysts must drop stale and unrelated items upstream');
    assert.ok(attributed.every((c) => c.matchedEventId === '74ftxz'));

    console.log(
      '✓ [4] Catalyst recency TTL (14d + season-ending exception) & strict team-entity matching verified'
    );
  }

  console.log('\nALL 4 DVK AUDIT REGRESSION CHECKS PASSED.');
}

run().catch((err) => {
  console.error('\nREGRESSION CHECK FAILED:', err);
  process.exit(1);
});
