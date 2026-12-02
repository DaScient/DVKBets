# DVKBets Deep Technical & Quantitative Audit Dossier
- **Repository:** `https://github.com/DaScient/DVKBets`
- **Commit SHA:** `c9ebfbe1e819e66b26a6ebf701a1500e482c46e9`
- **Audited At:** `2026-12-02 11:17:23 UTC`
- **Files Scanned:** `156` (`193,706` total lines)

## 0. Repository Topology & Stack Breakdown
| Extension / Type | Lines of Code |
| :--- | ---: |
| `.txt` | 101,380 |
| `.ts` | 51,312 |
| `.tsx` | 16,902 |
| `.js` | 13,523 |
| `.json` | 8,992 |
| `.py` | 575 |
| `.sql` | 460 |
| `.md` | 348 |
| `.example` | 95 |
| `.css` | 58 |
| `.html` | 40 |
| `.gitignore` | 21 |

<details><summary>Full Repository File Tree</summary>

```text
.env.example
.gitignore
AGENTS.md
GEMINI.md
README.md
bets_worker.js
index.html
metadata.json
package.json
patchBridge.js
server.ts
sports_worker.js
test-regex.js
test-replace.js
tsconfig.json
updateMath.js
vite.config.ts
docs/rl-research/rl_for_market_making_in_sports_trading.txt
knowledge/elonbiz-sports-betting-sportsbook-8a5edab282632443.txt
knowledge/georgedouzas-sports-betting-8a5edab282632443.txt
knowledge/jordantete-oddsharvester-8a5edab282632443.txt
knowledge/kyleskom-nba-machine-learning-sports-betting-8a5edab282632443.txt
knowledge/sedemmler-wagerbrain-8a5edab282632443.txt
scripts/analyticsCheck.ts
scripts/auditInvariantsCheck.ts
scripts/audit_repo.py
scripts/calibrationAudit.ts
scripts/conformance.ts
scripts/crossBookCheck.ts
scripts/dvkAuditRegressionCheck.ts
scripts/guardrailsCheck.ts
scripts/marketIsolationCheck.ts
scripts/mcp.ts
scripts/mcpCheck.ts
scripts/pipelineHardeningCheck.ts
scripts/provisionStripeCatalog.ts
scripts/rlPortalCheck.ts
scripts/routeCheck.ts
server/agentTools.ts
server/analyticsApi.ts
server/betsWorkerBridge.ts
server/billingRoutes.ts
server/billingStore.ts
server/chatJobStore.ts
server/chatbotAgent.ts
server/dvkEngine.ts
server/dvkLocalFallback.ts
server/dvkMath.ts
server/dvkWorkerClient.ts
server/entitlements.ts
server/eventSerializer.ts
server/groundingCircuit.ts
server/intelligence.ts
server/membersAuth.ts
server/multiTierFeeds.ts
server/predictionsQuant.ts
server/pregameGroundingFallback.ts
server/providerAdapters.ts
server/scoutingApi.ts
server/supabaseAdmin.ts
server/teamMatching.ts
server/rl/arenaEngine.ts
server/rl/claimsSource.ts
server/rl/livePolicySignals.ts
server/spec/runConformance.ts
src/App.tsx
src/index.css
src/main.tsx
src/components/ArticleReader.tsx
src/components/BriefingView.tsx
src/components/DonationModal.tsx
src/components/FeedItemRow.tsx
src/components/FilterSheet.tsx
src/components/IntelCenter.tsx
src/components/LegalComplianceModal.tsx
src/components/LiveMoversPanel.tsx
src/components/LivePredictions.tsx
src/components/MadMoneyChatbot.tsx
src/components/PaymentModal.tsx
src/components/SidebarBriefingCard.tsx
src/components/SplashPricingView.tsx
src/components/SubscriptionsView.tsx
src/components/TeamAvatar.tsx
src/components/dvk/AuditedSlateView.tsx
src/components/dvk/DvkChatWorkspace.tsx
src/components/dvk/DvkPickCards.tsx
src/components/dvk/MarkdownProse.tsx
src/components/dvk/ScoreboardView.tsx
src/components/dvk/SpecHealthView.tsx
src/components/members/ClaimsAuditInspector.tsx
src/components/members/MembersAuthGate.tsx
src/components/members/MembersPortal.tsx
src/components/members/RewardArenaPanel.tsx
src/components/members/RlExecutionCanvas.tsx
src/components/members/RlLiveCliTerminal.tsx
src/hooks/useDonationPrompt.ts
src/hooks/useMoversStream.ts
src/hooks/usePredictions.ts
src/hooks/useReaderState.ts
src/hooks/useSlateBriefing.ts
src/lib/marketIsolation.ts
src/lib/supabaseClient.ts
src/lib/desk/briefing.ts
src/lib/desk/domainPacks.ts
src/lib/desk/settlement.ts
src/lib/live/snapshot.ts
src/lib/rl/gbdt.ts
src/lib/rl/liveClaimAdapter.ts
src/lib/rl/personas.ts
src/lib/rl/replayBuffer.ts
src/lib/rl/rewards.ts
src/lib/rl/statsGate.ts
src/lib/rl/types.ts
src/lib/scouting/fade.ts
src/lib/scouting/football.ts
src/lib/scouting/oddsFallback.ts
src/lib/scouting/recommend.ts
src/lib/scouting/registry.ts
src/lib/scouting/topPredictor.ts
src/lib/spec/arb.ts
src/lib/spec/backtest.ts
src/lib/spec/calibration.ts
src/lib/spec/clv.ts
src/lib/spec/conformance.ts
src/lib/spec/devig.ts
src/lib/spec/embedding.ts
src/lib/spec/houseRules.ts
src/lib/spec/kelly.ts
src/lib/spec/lineMovement.ts
src/lib/spec/oddsMath.ts
src/lib/spec/prepareCache.ts
src/lib/spec/provenance.ts
src/lib/spec/scoreboardPresets.ts
src/lib/spec/spend.ts
src/lib/spec/sportModels.ts
src/lib/spec/types.ts
src/mcp/server.ts
src/mcp/tools.ts
src/services/api.ts
src/services/dvkApi.ts
src/services/insightsApi.ts
src/services/membersRlApi.ts
src/services/sportsService.ts
src/types/chatbot.ts
src/types/dvk.ts
src/types/insights.ts
src/types/prediction.ts
src/types/sports.ts
src/utils/dvkPayloadParser.ts
src/utils/userState.ts
supabase/migrations/001_billing_credit_ledger.sql
tests/eventSerializer.test.ts
tests/fixtures/oddsharvester/football-1x2.json
tests/fixtures/oddsharvester/handball-totals-handicap.json
tests/fixtures/oddsharvester/provisional-no-final-score.json
tests/vectors/conformance/vectors.json
```
</details>

## Environment & Manifest Inventory
**Referenced Runtime Environment Keys:**
```text
env.GETODDS_API_KEY
env.ODDS_API_KEY
env.ORIGIN
env.SITE
import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY
import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
import.meta.env.VITE_SUPABASE_URL
process.env.ADMIN_TOKEN
process.env.APP_URL
process.env.BASE_URL
process.env.DATABASE
process.env.DEEPSEEK_API_KEY
process.env.DEV_BASE_URL
process.env.DISABLE_HMR
process.env.DVK_MEMBERS_PASSWORD
process.env.DVK_MEMBERS_SESSION_SECRET
process.env.DVK_RL_DATA_DIR
process.env.DVK_TRUST_PROXY
process.env.ENABLE_EVENT_TIER_GATING
process.env.ENCRYPTION_KEY
process.env.GEMINI_API_KEY
process.env.GETODDS_API_KEY
process.env.GETODDS_KEY
process.env.IV_LENGTH
process.env.MODE
process.env.NODE_ENV
process.env.ODDS_API_IO_KEY
process.env.ODDS_API_KEY
process.env.ORIGIN
process.env.PASS
process.env.PINNACLE_MIRROR_KEY
process.env.PORT
process.env.PROPLINE_KEY
process.env.PUBLIC_URL
process.env.REACT_APP_API_URL
process.env.REACT_APP_BASENAME
process.env.REALTIME_SPORTS_KEY
process.env.RECAPTCHA_SECRET_KEY
process.env.RECAPTCHA_SITE_KEY
process.env.RECAPTCHA_SKIP_ENABLED
process.env.SERVICE
process.env.SESSION
process.env.SESSION_SECRET
process.env.SIGNIN_MESSAGE
process.env.SITE
process.env.SPORTSBOOK_APIKEY
process.env.SPORTSGAMEODDS_KEY
process.env.STRIPE_PUBLISHABLE_KEY
process.env.STRIPE_SECRET_KEY
process.env.STRIPE_WEBHOOK_SECRET
process.env.SUPABASE_ANON_KEY
process.env.SUPABASE_PUBLISHABLE_KEY
process.env.SUPABASE_SECRET_KEY
process.env.SUPABASE_SERVICE_ROLE_KEY
process.env.SUPABASE_URL
process.env.TIME_ZONE
process.env.USER
process.env.USER_DEFAULT_STATE
process.env.VITE_STRIPE_PUBLISHABLE_KEY
process.env.VITE_SUPABASE_ANON_KEY
process.env.VITE_SUPABASE_PUBLISHABLE_KEY
process.env.VITE_SUPABASE_URL
process.env.WORKER_ORIGIN
process.env.WORKER_SITE
```
### `.env.example`
```json
{
  "defined_keys_redacted": [
    "GEMINI_API_KEY",
    "DEEPSEEK_API_KEY",
    "APP_URL",
    "ODDS_API_KEY",
    "ODDS_API_IO_KEY",
    "SPORTSGAMEODDS_KEY",
    "GETODDS_API_KEY",
    "PINNACLE_MIRROR_KEY",
    "REALTIME_SPORTS_KEY",
    "PROPLINE_KEY",
    "DINO_MARKETS_KEY",
    "USER_DEFAULT_STATE",
    "DVK_MEMBERS_PASSWORD",
    "DVK_MEMBERS_SESSION_SECRET",
    "DVK_TRUST_PROXY",
    "VITE_SUPABASE_URL",
    "VITE_SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_URL",
    "SUPABASE_SECRET_KEY",
    "VITE_STRIPE_PUBLISHABLE_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_PRICE_CLUBHOUSE_WEEKLY",
    "STRIPE_PRICE_SHARP_1",
    "STRIPE_PRICE_SHARP_3",
    "STRIPE_PRICE_APEX_1",
    "STRIPE_PRICE_APEX_3",
    "ENABLE_EVENT_TIER_GATING",
    "EVENT_RATE_LIMIT_ANON_MAX",
    "EVENT_RATE_LIMIT_AUTH_MAX"
  ]
}
```
### `package.json`
```json
{
  "name": "dvkbets",
  "version": "0.0.0",
  "scripts": {
    "dev": "tsx server.ts",
    "start": "node server.ts",
    "build": "vite build",
    "preview": "vite preview",
    "clean": "rm -rf dist server.js",
    "lint": "tsc --noEmit",
    "mcp": "tsx scripts/mcp.ts",
    "check:mcp": "tsx scripts/mcpCheck.ts",
    "check:spec": "tsx scripts/conformance.ts",
    "check:routes": "tsx scripts/routeCheck.ts",
    "check:analytics": "tsx scripts/analyticsCheck.ts",
    "check:isolation": "tsx scripts/marketIsolationCheck.ts",
    "check:rl": "tsx scripts/rlPortalCheck.ts",
    "stripe:provision": "tsx scripts/provisionStripeCatalog.ts",
    "audit:all": "npm run lint && npx tsx scripts/auditInvariantsCheck.ts && npx tsx scripts/pipelineHardeningCheck.ts && npx tsx scripts/guardrailsCheck.ts && python3 scripts/audit_repo.py",
    "audit:strict": "npm run lint && npx tsx scripts/auditInvariantsCheck.ts && npx tsx scripts/pipelineHardeningCheck.ts && npx tsx scripts/guardrailsCheck.ts && python3 scripts/audit_repo.py --strict"
  },
  "dependencies": {
    "@google/genai": "^3.6.1",
    "@modelcontextprotocol/sdk": "^1.32.2",
    "@stripe/react-stripe-js": "^7.1.0",
    "@stripe/stripe-js": "^10.4.0",
    "@supabase/supabase-js": "^2.120.0",
    "@tailwindcss/vite": "^4.3.3",
    "@vitejs/plugin-react": "^6.1.1",
    "dotenv": "^17.2.3",
    "express": "^4.21.2",
    "lucide-react": "^0.546.0",
    "motion": "^12.23.24",
    "react": "^19.0.1",
    "react-dom": "^19.0.1",
    "stripe": "^23.2.0",
    "vite": "^8.3.0",
    "zod": "^4.6.7"
  },
  "devDependencies": {
    "@types/express": "^4.17.21",
    "@types/node": "^22.14.0",
    "@types/react": "^19.3.0",
    "@types/react-dom": "^19.3.0",
    "autoprefixer": "^10.4.21",
    "esbuild": "^0.25.0",
    "tailwindcss": "^4.3.3",
    "tsx": "^4.21.0",
    "typescript": "^7.0.2"
  }
}
```
### `tsconfig.json`
```json
{
  "raw_preview": "{\n  \"compilerOptions\": {\n    \"target\": \"ES2022\",\n    \"experimentalDecorators\": true,\n    \"useDefineForClassFields\": false,\n    \"module\": \"ESNext\",\n    \"types\": [\"vite/client\", \"node\"],\n    \"lib\": [\n      \"ES2022\",\n      \"DOM\",\n      \"DOM.Iterable\"\n    ],\n    \"skipLibCheck\": true,\n    \"moduleResolution\": \"bundler\",\n    \"isolatedModules\": true,\n    \"moduleDetection\": \"force\",\n    \"allowJs\": true,\n    \"jsx\": \"react-jsx\",\n    \"paths\": {\n      \"@/*\": [\n        \"./*\"\n      ]\n    },\n    \"allowImportingTsExtensions\": true,\n    \"noEmit\": true\n  },\n  \"exclude\": [\"dist\"]\n}"
}
```
## Extracted System Prompts & Persona Guardrails
### `responseSchemaInstructions` (`server/dvkEngine.ts:1841` — 1,043 chars)
```text
OUTPUT FORMAT (STRICT — DO NOT WRAP YOUR MARKDOWN REPLY INSIDE JSON):
0. DETERMINISTIC MATH & MARKET ISOLATION MANDATE: NEVER compute odds conversions, de-vigged probabilities, edges, EV %, push break-even, or Kelly stakes via freehand arithmetic. Echo the pre-computed deterministic values from quantContextPacket verbatim, strictly scoped to each event's active market_type and sport scoring unit (use pp/% for probability edges; pts/goals/runs/games/sets/rounds strictly for line differentials). Obey sportDomainProtocol.analyticalFraming and NEVER emit terms listed in prohibitedCrossSportJargon.
1. First, write your full conversational response directly in clean Markdown (headings, bullet lists, compact comparison tables, exact raw vs calibrated probs, de-vigged implied prob, calibrated EV, confidence as strength-of-signal, runner-up explanation for best bet, explicit §7 prop disclosure if prop requested, §8 parlay correlation audit, §10 refusal gates, and quote timestamp).
2. At the very end of your response, append ONE fenced \
```
### `dsUserPrompt` (`server/dvkEngine.ts:2045` — 177 chars)
```text
USER MESSAGE:
${message}

DETERMINISTIC AUDITED WORKER SNAPSHOT (predictions_spec.txt math already executed):
${JSON.stringify(quantContextPacket)}

${
  geminiScoutBrief
    ? 
```
### `dsPrompt` (`server/intelligence.ts:824` — 287 chars)
```text
Current UTC time: ${nowIso}. Active domain filter: ${domain}.

LIVE PREDICTION FEED (${compactSlate.length} events):
${JSON.stringify(compactSlate)}

LIVE SSE MOVERS STREAM (${compactMovers.length} movers):
${JSON.stringify(compactMovers)}${slateRlBlock}

${
  geminiLiveNotesJson
    ? 
```
### `prompt` (`src/App.tsx:1039` — 293 chars)
```text
Audit ${row.audit.eventName} (${row.audit.leagueName}, eventId:${row.audit.eventId}). Should I bet ${row.audit.pickLabel} (${row.audit.americanOdds || 'no line'}) or pass? Break down raw vs calibrated prob, de-vigged market edge, signal conflicts, live injury/news catalysts, and Kelly sizing.
```
## Key Quantitative & Orchestration Symbols
| Symbol | Kind | Location | Pillars Touched |
| :--- | :--- | :--- | :--- |
| `runConversationalDeskChat` | `async_function` | `server/chatbotAgent.ts:903-1127` | `1_calculations, 2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `runDvkChat` | `async_function` | `server/dvkEngine.ts:1132-1381` | `1_calculations, 2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `generateSlateInsights` | `async_function` | `server/intelligence.ts:587-836` | `1_calculations, 2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `generateEventInsight` | `async_function` | `server/intelligence.ts:979-1228` | `1_calculations, 2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `answerLiveDeskQuestion` | `async_function` | `server/intelligence.ts:1292-1541` | `1_calculations, 2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `fetchPregameMarketAndVenueGrounding` | `async_function` | `server/pregameGroundingFallback.ts:189-325` | `1_calculations, 2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `AuditedSlateView` | `function` | `src/components/dvk/AuditedSlateView.tsx:79-328` | `1_calculations, 2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `SpecHealthView` | `function` | `src/components/dvk/SpecHealthView.tsx:85-334` | `1_calculations, 2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `fixturesForLeague` | `async_function` | `bets_worker.js:3710-3755` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `renderPage` | `function` | `bets_worker.js:4916-5074` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `americanToDecimal` | `function` | `bets_worker.js:5845-5956` | `1_calculations, 2_philosophy, 3_configurations, 4_components` |
| `startServer` | `async_function` | `server.ts:122-371` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `buildTargetedLookupInstruction` | `function` | `server/chatbotAgent.ts:647-673` | `1_calculations, 2_philosophy, 3_configurations, 4_components` |
| `buildDeepResearchInstruction` | `function` | `server/chatbotAgent.ts:675-726` | `1_calculations, 2_philosophy, 3_configurations, 4_components` |
| `callDeepSeekChat` | `async_function` | `server/dvkEngine.ts:585-695` | `2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `fetchWorkerHealth` | `async_function` | `server/dvkWorkerClient.ts:202-317` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `callDeepSeek` | `async_function` | `server/intelligence.ts:216-316` | `2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `callGeminiGrounded` | `async_function` | `server/intelligence.ts:326-387` | `2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `registerOptionalKeyTelemetry` | `function` | `server/multiTierFeeds.ts:344-436` | `1_calculations, 2_philosophy, 3_configurations, 4_components` |
| `fetchTheOddsApiQuotes` | `async_function` | `server/multiTierFeeds.ts:1091-1199` | `1_calculations, 2_philosophy, 3_configurations, 4_components` |
| `buildArbBoard` | `async_function` | `server/multiTierFeeds.ts:1251-1500` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `fetchLiveGamesBoard` | `async_function` | `server/multiTierFeeds.ts:1822-1967` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `fetchPlayerPropsBoard` | `async_function` | `server/multiTierFeeds.ts:2181-2430` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `fetchCrossVenueFutures` | `async_function` | `server/multiTierFeeds.ts:2783-2959` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `fetchTheOddsApiV4Futures` | `async_function` | `server/providerAdapters.ts:1618-1707` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `fixturesForLeague` | `async_function` | `sports_worker.js:3710-3755` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `renderPage` | `function` | `sports_worker.js:4916-5074` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `americanToDecimal` | `function` | `sports_worker.js:5845-5956` | `1_calculations, 2_philosophy, 3_configurations, 4_components` |
| `BriefingView` | `function` | `src/components/BriefingView.tsx:83-332` | `1_calculations, 2_philosophy, 3_configurations, 4_components` |
| `IntelCenter` | `function` | `src/components/IntelCenter.tsx:63-312` | `2_philosophy, 3_configurations, 4_components, 5_execution_protocols` |
| `SplashPricingView` | `function` | `src/components/SplashPricingView.tsx:32-281` | `1_calculations, 2_philosophy, 4_components, 5_execution_protocols` |
| `safeFetch` | `async_function` | `bets_worker.js:691-750` | `3_configurations, 4_components, 5_execution_protocols` |
| `secondBookBoard` | `async_function` | `bets_worker.js:1111-1149` | `1_calculations, 2_philosophy, 4_components` |
| `kalshiBoard` | `async_function` | `bets_worker.js:1238-1267` | `1_calculations, 2_philosophy, 4_components` |
| `applyFdOdds` | `function` | `bets_worker.js:1860-1959` | `1_calculations, 2_philosophy, 4_components` |
| `applyFdProps` | `function` | `bets_worker.js:1964-2011` | `1_calculations, 2_philosophy, 4_components` |
| `normalizePoly` | `function` | `bets_worker.js:2056-2139` | `1_calculations, 4_components, 5_execution_protocols` |
| `collectWorld` | `async_function` | `bets_worker.js:3845-3916` | `1_calculations, 2_philosophy, 5_execution_protocols` |
| `enrichEvent` | `async_function` | `bets_worker.js:3922-3998` | `2_philosophy, 4_components, 5_execution_protocols` |
| `settleEvent` | `async_function` | `bets_worker.js:4308-4377` | `1_calculations, 2_philosophy, 4_components` |
| `assemble` | `async_function` | `bets_worker.js:4519-4609` | `2_philosophy, 4_components, 5_execution_protocols` |
| `renderRss` | `function` | `bets_worker.js:4713-4793` | `1_calculations, 2_philosophy, 4_components` |
| `load` | `function` | `bets_worker.js:5164-5181` | `1_calculations, 4_components, 5_execution_protocols` |
| `renderSourcesPage` | `function` | `bets_worker.js:5283-5319` | `1_calculations, 2_philosophy, 4_components` |
| `composeLocal` | `function` | `bets_worker.js:6102-6139` | `1_calculations, 2_philosophy, 4_components` |
| `composeAi` | `async_function` | `bets_worker.js:6141-6182` | `1_calculations, 2_philosophy, 4_components` |
| `ask` | `function` | `bets_worker.js:6340-6363` | `1_calculations, 4_components, 5_execution_protocols` |
| `run` | `async_function` | `scripts/dvkAuditRegressionCheck.ts:37-286` | `1_calculations, 2_philosophy, 4_components` |
| `makeSampleCrossedWireLegacyItem` | `function` | `scripts/marketIsolationCheck.ts:23-99` | `1_calculations, 2_philosophy, 4_components` |
| `testMountedMembersPortal` | `async_function` | `scripts/rlPortalCheck.ts:508-757` | `1_calculations, 4_components, 5_execution_protocols` |
| `main` | `function` | `scripts/routeCheck.ts:34-100` | `1_calculations, 4_components, 5_execution_protocols` |
| `createExpressWorkerHandler` | `function` | `server/betsWorkerBridge.ts:258-507` | `1_calculations, 2_philosophy, 5_execution_protocols` |
| `handleStripeWebhook` | `async_function` | `server/billingRoutes.ts:571-751` | `2_philosophy, 3_configurations, 5_execution_protocols` |
| `registerBillingRoutes` | `function` | `server/billingRoutes.ts:809-1058` | `2_philosophy, 3_configurations, 5_execution_protocols` |
| `createChatJob` | `function` | `server/chatJobStore.ts:111-228` | `1_calculations, 2_philosophy, 5_execution_protocols` |
| `buildSmallTalkInstruction` | `function` | `server/chatbotAgent.ts:613-628` | `1_calculations, 2_philosophy, 4_components` |
| `buildWorkerSmallTalkReply` | `function` | `server/chatbotAgent.ts:728-745` | `1_calculations, 2_philosophy, 4_components` |
| `buildDeterministicBriefingReply` | `function` | `server/chatbotAgent.ts:747-901` | `1_calculations, 2_philosophy, 4_components` |
| `runTradingDeskChat` | `async_function` | `server/chatbotAgent.ts:1133-1382` | `1_calculations, 2_philosophy, 4_components` |
| `buildDvkSystemConstitution` | `function` | `server/dvkEngine.ts:535-547` | `1_calculations, 2_philosophy, 4_components` |

## 1. Deciding Calculations & Quantitative Formulas
### `devig_implied_prob` (365 hits)
**`bets_worker.js:52`** (matched `vig`)
```
  50 | //   quality drops. Confidence is calibrated on signal coverage, cross-signal agreement, market
  51 | //   liquidity and freshness — not on how big the pick is. A pick is only promoted when its
  52 | //   expected value clears the vig.
  53 | //
  54 | // PERFORMANCE / FALLBACK SHAPE
  55 | //   Every source class degrades on its own: if ESPN is blocked theSportsDB fills fixtures, if both
  56 | //   fail stale cache serves, and if no book is reachable the pick is labelled model-only with lower
```
**`bets_worker.js:352`** (matched `americanToProb`)
```
 350 |   return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
 351 | }
 352 | function americanToProb(a) {
 353 |   const d = americanToDec(a);
 354 |   return d != null && d > 1 ? 1 / d : null;
 355 | }
 356 | function probToAmerican(p) {
```
**`bets_worker.js:360`** (matched `overround`)
```
 358 |   return v >= 0.5 ? -Math.round((v / (1 - v)) * 100) : Math.round(((1 - v) / v) * 100);
 359 | }
 360 | function assertDevigSanityWorker(decimals, probs, overround) {
 361 |   if (!Array.isArray(decimals) || !Array.isArray(probs) || decimals.length < 2 || decimals.length !== probs.length) return false;
 362 |   if (!Number.isFinite(overround) || overround < 0.99) return false;
 363 |   const pSum = probs.reduce((acc, v) => acc + v, 0);
 364 |   if (!Number.isFinite(pSum) || Math.abs(pSum - 1) > 1e-4) return false;
```
**`bets_worker.js:365`** (matched `overround`)
```
 363 |   const pSum = probs.reduce((acc, v) => acc + v, 0);
 364 |   if (!Number.isFinite(pSum) || Math.abs(pSum - 1) > 1e-4) return false;
 365 |   if (overround > 1 + 1e-9) {
 366 |     for (let i = 0; i < decimals.length; i++) {
 367 |       const be = 1 / decimals[i];
 368 |       if (!Number.isFinite(probs[i]) || probs[i] <= 0 || probs[i] >= be - 1e-9) return false;
 369 |     }
```
**`bets_worker.js:382`** (matched `overround`)
```
 380 |     const probs = raw.map(v => v / booked);
 381 |     return assertDevigSanityWorker(decimals, probs, booked)
 382 |       ? { probs, overround: booked, vig: Math.max(0, booked - 1), method: "shin" }
 383 |       : null;
 384 |   }
 385 |   const evalProbs = z => {
 386 |     const denom = 2 * (1 - z);
```
**`bets_worker.js:406`** (matched `overround`)
```
 404 |   const probs = s > 0 ? solved.map(p => p / s) : raw.map(p => p / booked);
 405 |   if (!assertDevigSanityWorker(decimals, probs, booked)) return null;
 406 |   return { probs, overround: booked, vig: Math.max(0, booked - 1), method: "shin" };
 407 | }
 408 | function devig(home, away) {
 409 |   const dH = americanToDec(home);
 410 |   const dA = americanToDec(away);
```
**`bets_worker.js:420`** (matched `vig`)
```
 418 |   if (s - 1 > 0.06 || ratio >= 3.0) {
 419 |     const sh = shinDevigWorker([dH, dA]);
 420 |     if (sh) return { home: sh.probs[0], away: sh.probs[1], vig: sh.vig, method: "shin" };
 421 |   }
 422 |   const pH = h / s;
 423 |   const pA = a / s;
 424 |   if (!assertDevigSanityWorker([dH, dA], [pH, pA], s)) return null;
```
**`bets_worker.js:425`** (matched `vig`)
```
 423 |   const pA = a / s;
 424 |   if (!assertDevigSanityWorker([dH, dA], [pH, pA], s)) return null;
 425 |   return { home: pH, away: pA, vig: Math.max(0, s - 1), method: "multiplicative" };
 426 | }
 427 | function devigThreeWay(home, draw, away) {
 428 |   const dH = americanToDec(home);
 429 |   const dD = americanToDec(draw);
```
**`bets_worker.js:438`** (matched `vig`)
```
 436 |     draw: sh.probs[1],
 437 |     away: sh.probs[2],
 438 |     vig: sh.vig,
 439 |     overround: sh.overround,
 440 |     method: "shin",
 441 |   };
 442 | }
```
**`bets_worker.js:1199`** (matched `devig`)
```
1197 |       : ev.domain === "soccer"
1198 |         ? null
1199 |         : devig(orientedHomeMl, orientedAwayMl);
1200 |   if (!dv) return;
1201 |   const existing = ev.odds.prior;
1202 |   const priorObj = {
1203 |     provider: hit.book,
```
**`bets_worker.js:1691`** (matched `juice`)
```
1689 |   }
1690 | 
1691 |   // If spread exists without explicit spread prices, default standard -110/-110 only if book omitted juice
1692 |   if (rawSpread != null && spreadHomePrice == null && spreadAwayPrice == null) {
1693 |     spreadHomePrice = -110;
1694 |     spreadAwayPrice = -110;
1695 |   }
```
**`bets_worker.js:1718`** (matched `devig`)
```
1716 |     dv = null;
1717 |   } else if (home != null && away != null) {
1718 |     dv = devig(home, away);
1719 |   }
1720 | 
1721 |   return {
1722 |     provider: provider || "ESPN",
```
_... 353 additional hits included in `dvkbets_audit_payload.json`._

### `consensus_shrinkage` (228 hits)
**`bets_worker.js:42`** (matched `prior`)
```
  40 | //   Markets    1. FanDuel public sportsbook API   2. ESPN embedded odds       3. model-only (no market)
  41 | //   Context    1. ESPN news + injuries            2. Intel worker /api/search  3. cached brief
  42 | //   Weather    1. Open-Meteo                      2. wttr.in                  3. climatological prior
  43 | //   World      Intel worker /api/feeds+/api/clusters   Polymarket Gamma (real event markets)
  44 | //   Narrative  GoZaddy /chat, /digest  (agentic AI, multi-provider)
  45 | //
  46 | // MODEL
```
**`bets_worker.js:47`** (matched `prior`)
```
  45 | //
  46 | // MODEL
  47 | //   Weighted ensemble of independent signals: de-vigged market prior, Elo-style strength from
  48 | //   season record, recent form, scoring profile, rest/schedule, injuries, weather and news tone.
  49 | //   Weights renormalize over whatever is actually available, then shrink toward 50/50 as data
  50 | //   quality drops. Confidence is calibrated on signal coverage, cross-signal agreement, market
  51 | //   liquidity and freshness — not on how big the pick is. A pick is only promoted when its
```
**`bets_worker.js:157`** (matched `shrinkage`)
```
 155 | 
 156 |   // Audited base-model ensemble weights (calibrated in log-odds space against closing lines
 157 |   // so the post-hoc shrinkage layer refines a calibrated base rather than masking 10-25pp overconfidence).
 158 |   W: {
 159 |     market: 0.72,
 160 |     rating: 0.10,
 161 |     form: 0.04,
```
**`bets_worker.js:1067`** (matched `consensus`)
```
1065 | /**
1066 |  * Pre-calibration Moneyline-to-Spread Sign Sanity Check.
1067 |  * Quarantines any line where consensus ML favorite/underdog polarity contradicts spread sign.
1068 |  */
1069 | function checkSpreadMoneylineSignSanityWorker({ homeMl, awayMl, homeSpread, awaySpread, homeTeam, awayTeam }) {
1070 |   const hLabel = homeTeam || "Home";
1071 |   const aLabel = awayTeam || "Away";
```
**`bets_worker.js:1151`** (matched `prior`)
```
1149 | }
1150 | 
1151 | /** Attach the sharp second book as the divergence prior using canonical ±15m + neutral-site swap matching. */
1152 | async function secondBookQuote(ev) {
1153 |   const slug = ev.league;
1154 |   if (!ODDS_SPORTS[slug] || !ev.odds?.implied) return;
1155 |   if (!SECOND_BOOK_LEAGUES.has(slug)) {
```
**`bets_worker.js:1201`** (matched `prior`)
```
1199 |         : devig(orientedHomeMl, orientedAwayMl);
1200 |   if (!dv) return;
1201 |   const existing = ev.odds.prior;
1202 |   const priorObj = {
1203 |     provider: hit.book,
1204 |     homeMl: orientedHomeMl,
1205 |     drawMl: hit.drawMl ?? null,
```
**`bets_worker.js:1209`** (matched `prior`)
```
1207 |     implied: dv,
1208 |   };
1209 |   // keep the sharper quote: prefer Pinnacle/DraftKings/BetMGM over any syndicated prior already present
1210 |   if (existing && !BOOK_PREF.some(b => String(existing.provider || "").toLowerCase().includes(b))) {
1211 |     ev.odds.prior = priorObj;
1212 |   } else if (!existing) {
1213 |     ev.odds.prior = priorObj;
```
**`bets_worker.js:1916`** (matched `prior`)
```
1914 |   // CATALOG_V1 §1 — keep the quote already on the event so a second book survives the
1915 |   // overwrite (invariant N1). ESPN sometimes syndicates FanDuel's own line, and two
1916 |   // copies of one book are not divergence, so a same-book prior is discarded.
1917 |   const prev = ev.odds;
1918 |   const sameBook = String(prev?.provider || "").toLowerCase().includes("fanduel");
1919 |   const keep = prev?.implied && !sameBook ? prev : prev?.prior && !String(prev.prior.provider || "").toLowerCase().includes("fanduel") ? prev.prior : null;
1920 |   const prior = keep
```
**`bets_worker.js:1955`** (matched `prior`)
```
1953 |     homeFav: (homeMl ?? 0) < (awayMl ?? 0),
1954 |     source: "fanduel",
1955 |     prior,
1956 |   };
1957 |   ev.upstream.market = "fanduel";
1958 |   ev.sources.push({ name: "FanDuel", url: fdEntry.url, type: "market" });
1959 | }
```
**`bets_worker.js:2169`** (matched `prior`)
```
2167 |     status: { state: "pre", completed: false, detail: "Open question", clock: null, period: null },
2168 |     odds: {
2169 |       provider: "Intel desk prior",
2170 |       url: item.link,
2171 |       homeMl: probToAmerican(p),
2172 |       awayMl: probToAmerican(1 - p),
2173 |       implied: { home: p, away: 1 - p, vig: 0 },
```
**`bets_worker.js:2292`** (matched `prior`)
```
2290 |     if (!text) return false;
2291 | 
2292 |     // 1) Strict recency TTL (14 days prior to event start, unless explicitly season-ending roster update)
2293 |     const seasonEnding = isSeasonEndingRosterUpdateWorker(item);
2294 |     const pubTs = parseNewsPublishedTsWorker(item);
2295 |     if (!seasonEnding && pubTs != null && refTs - pubTs > ttlMs) {
2296 |       return false;
```
**`bets_worker.js:2563`** (matched `consensus`)
```
2561 |     signals.push({
2562 |       key: "market",
2563 |       label: `Market consensus (${ev.odds.provider}${is3w ? ", Shin 3-way" : ""})`,
2564 |       prob: is3w ? clamp(market.home / Math.max(0.05, market.home + market.away), 0.04, 0.96) : market.home,
2565 |       weight: SIGNAL_BASE_WEIGHT.market,
2566 |       quality: clamp(1 - (market.vig || 0) * 5, 0.35, 1),
2567 |       agree: marketAgree,
```
_... 216 additional hits included in `dvkbets_audit_payload.json`._

### `ev_kelly_sizing` (525 hits)
**`bets_worker.js:169`** (matched `edge`)
```
 167 |   },
 168 | 
 169 |   // Minimum edge (probability points) before a pick is published as actionable
 170 |   MIN_EDGE: 0.022,
 171 |   // Minimum confidence to include in a feed at all
 172 |   MIN_CONFIDENCE: 18,
 173 |   // Fractional Kelly
```
**`bets_worker.js:182`** (matched `edge`)
```
 180 | 
 181 | const SCORE_BANDS = [
 182 |   { min: 78, label: "high", note: "High conviction — multiple independent signals agree with a live market edge." },
 183 |   { min: 62, label: "strong", note: "Strong — corroborated edge, but lineup or market volatility remains." },
 184 |   { min: 45, label: "notable", note: "Notable — model and market diverge beyond noise; size down." },
 185 |   { min: 0, label: "lean", note: "Lean — thin or conflicting evidence; informational only." },
 186 | ];
```
**`bets_worker.js:192`** (matched `edge`)
```
 190 | // ============================================================================
 191 | 
 192 | // priors: ha = home advantage in Elo points; total = typical match total (for O/U edge);
 193 | // marginScale = Elo points per scoring unit; outdoor = weather matters; records = record reliability.
 194 | const DOMAINS = [
 195 |   {
 196 |     key: "nfl", label: "NFL", sport: "football", region: "US", fd: "nfl", priors: { ha: 58, total: 45.5, marginScale: 24, spreadScale: 7.5, totalScale: 7.5, outdoor: true, records: true },
```
**`bets_worker.js:2780`** (matched `Kelly`)
```
2778 |     }
2779 |     if ((ev.status?.state === "in" || ev.status?.state === "post") && (entry.stake_units || 0) > 0) {
2780 |       reasons.push(`Pre-game Kelly stake halted because event state is ${String(ev.status.state).toUpperCase()}.`);
2781 |     }
2782 |     const passed = reasons.length === 0;
2783 |     const validation = {
2784 |       passed,
```
**`bets_worker.js:2878`** (matched `expectedValue`)
```
2876 |       },
2877 |     ].map(s => {
2878 |       const evVal = hasComplete3w && s.price != null ? expectedValue(s.prob, s.price, 0) : null;
2879 |       const edgeVal = s.implied != null ? s.prob - s.implied : null;
2880 |       return { ...s, ev: evVal, edge: edgeVal };
2881 |     });
2882 | 
```
**`bets_worker.js:2910`** (matched `edge`)
```
2908 |     if (hasComplete3w && best3w.implied != null) {
2909 |       rationale1x2.push(
2910 |         `Shin 3-way de-vig implies ${pct(best3w.implied)} for ${best3w.selection} at ${fmtOdds(best3w.price)} — edge ${best3w.edge >= 0 ? "+" : ""}${round(best3w.edge * 100, 1)}%` +
2911 |           (best3w.ev != null ? ` (EV ${best3w.ev > 0 ? "+" : ""}${round(best3w.ev * 100, 1)}%).` : ".")
2912 |       );
2913 |     } else if (ev.odds?.incompleteThreeWay) {
2914 |       rationale1x2.push("3-way market feed missing Draw price: 2-way normalization refused to prevent devig_prob >= break-even distortion.");
```
**`bets_worker.js:2934`** (matched `edge`)
```
2932 |       push_prob: 0,
2933 |       market_devigged_prob: best3w.implied != null ? round(best3w.implied, 4) : null,
2934 |       edge_pct: best3w.edge != null ? round(best3w.edge * 100, 1) : null,
2935 |       ev_pct: best3w.ev != null ? round(best3w.ev * 100, 1) : null,
2936 |       stake_units: stake1x2,
2937 |       confidence: c1x2,
2938 |       band: band1x2.label,
```
**`bets_worker.js:2968`** (matched `expectedValue`)
```
2966 |     const mlImplied = market ? (pickSide === "home" ? market.home : market.away) : null;
2967 |     const mlEdge = mlImplied != null ? mlProb - mlImplied : null;
2968 |     const mlEv = mlPrice != null ? expectedValue(mlProb, mlPrice, 0) : null;
2969 |     const mlConfidence = round(confidence);
2970 |     const isMlPregameActive = !isExpiredForPregameWorker(ev);
2971 |     let mlVerdict = "pass";
2972 |     if (isMlPregameActive && mlEv != null && mlEv > 0.02 && dataQuality >= 0.80 && mlConfidence >= CFG.MIN_CONFIDENCE) mlVerdict = "bet";
```
**`bets_worker.js:3111`** (matched `expectedValue`)
```
3109 |       const selectedMargin = round(side === "home" ? modelMargin : -modelMargin, 1);
3110 |       const spreadImplied = spreadDv ? (side === "home" ? spreadDv.home : spreadDv.away) : null;
3111 |       const spreadEv = expectedValue(p, price, spreadPushProb);
3112 |       const spreadEdgePts = round(selectedMargin + spreadLine, 1);
3113 |       const spreadEdgePct = spreadImplied != null ? round((p / Math.max(0.01, 1 - spreadPushProb) - spreadImplied) * 100, 1) : null;
3114 |       const spreadConfidence = round(confidence);
3115 |       const isPregameActive = !isExpiredForPregameWorker(ev);
```
**`bets_worker.js:3252`** (matched `expectedValue`)
```
3250 |       const p = side === "over" ? overWinProb : underWinProb;
3251 |       const totalImplied = totalDv ? (side === "over" ? totalDv.home : totalDv.away) : null;
3252 |       const totalEv = expectedValue(p, price, totalPushProb);
3253 |       const projectedTotal = round(modelTotal, 1);
3254 |       const postedTotal = ev.odds.total;
3255 |       const totalEdgePts = round(side === "over" ? projectedTotal - postedTotal : postedTotal - projectedTotal, 1);
3256 |       const totalEdgePct = totalImplied != null ? round((p / Math.max(0.01, 1 - totalPushProb) - totalImplied) * 100, 1) : null;
```
**`bets_worker.js:3413`** (matched `edge`)
```
3411 |       modelHomeProb: isThreeWaySoccer && markets["1x2"]?.three_way_probs ? markets["1x2"].three_way_probs.home : model,
3412 |       impliedProb: activeMarket.market_devigged_prob,
3413 |       edge: chosenEdgeProb,
3414 |       edgePts: activeMarket.edge_pts ?? null,
3415 |       projectedValue: activeMarket.projected_value ?? null,
3416 |       ev: activeMarket.ev_pct != null ? round(activeMarket.ev_pct / 100, 4) : null,
3417 |       confidence: activeMarket.confidence,
```
**`bets_worker.js:3437`** (matched `expectedValue`)
```
3435 | }
3436 | 
3437 | function expectedValue(p, american, pushProb = 0) {
3438 |   const dec = american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american);
3439 |   const pPush = Math.max(0, Math.min(0.5, pushProb || 0));
3440 |   const lose = Math.max(0, 1 - p - pPush);
3441 |   return p * (dec - 1) - lose;
```
_... 513 additional hits included in `dvkbets_audit_payload.json`._

### `arb_middles_palp` (141 hits)
**`bets_worker.js:2143`** (matched `Middle`)
```
2141 | // -------- World events from intelligence --------
2142 | 
2143 | const RISK_TAGS = new Set(["WMD", "Counterterrorism", "Cyber", "Disasters", "Energy", "Middle East", "Russia/Ukraine", "DPRK"]);
2144 | 
2145 | function normalizeIntel(item) {
2146 |   const tags = item.tags || [];
2147 |   const sev = clamp(Number(item.severity) || 0.33, 0, 1);
```
**`bets_worker.js:5812`** (matched `palp`)
```
5810 |   },
5811 |   MODEL_TEMP: 1.02, // calibrated standalone out-of-sample temperature scaling (Item 5)
5812 |   MAX_PLAUSIBLE_EDGE: 0.085, // >8.5 pts calibrated edge -> palp/model-error flag
5813 |   MAX_PLAUSIBLE_EV: 0.12, // >12% calibrated EV on the main line -> refuse/flag
5814 |   LAMBDA: { fanduel: 0.75, espn: 0.6, none: 0.4 },
5815 |   EDGE_GATE: { fanduel: 0.025, espn: 0.035 },
5816 |   MIN_DATA_QUALITY: 0.80,
```
**`bets_worker.js:5922`** (matched `palp`)
```
5920 |   if (source && (edgeCal ?? -1) < CAL.EDGE_GATE[source]) refused.push("weak-edge");
5921 |   if ((edgeCal != null && edgeCal > CAL.MAX_PLAUSIBLE_EDGE) || (evCal != null && evCal > CAL.MAX_PLAUSIBLE_EV)) {
5922 |     refused.push("palp-or-model-outlier");
5923 |   }
5924 |   if (isExpiredForPregameWorker(ev)) refused.push("live-or-expired");
5925 |   if (sourceHealth().fanduel?.state === "open") refused.push("market-circuit-open");
5926 | 
```
**`server.ts:802`** (matched `Arbitrage`)
```
 800 |   ]);
 801 | 
 802 |   // 1. Cross-Book Arbitrage, Middles & Sharp Efficiency Board
 803 |   app.get('/api/arb', async (req, res) => {
 804 |     try {
 805 |       const domain = typeof req.query.domain === 'string' ? req.query.domain.trim().slice(0, 24) : 'all';
 806 |       const slateDate =
```
**`server.ts:840`** (matched `arbitrage`)
```
 838 |       res.status(502).json({
 839 |         ok: false,
 840 |         error: err instanceof Error ? err.message : 'Failed to build cross-book arbitrage board.',
 841 |       });
 842 |     }
 843 |   });
 844 | 
```
**`sports_worker.js:2143`** (matched `Middle`)
```
2141 | // -------- World events from intelligence --------
2142 | 
2143 | const RISK_TAGS = new Set(["WMD", "Counterterrorism", "Cyber", "Disasters", "Energy", "Middle East", "Russia/Ukraine", "DPRK"]);
2144 | 
2145 | function normalizeIntel(item) {
2146 |   const tags = item.tags || [];
2147 |   const sev = clamp(Number(item.severity) || 0.33, 0, 1);
```
**`sports_worker.js:5812`** (matched `palp`)
```
5810 |   },
5811 |   MODEL_TEMP: 1.02, // calibrated standalone out-of-sample temperature scaling (Item 5)
5812 |   MAX_PLAUSIBLE_EDGE: 0.085, // >8.5 pts calibrated edge -> palp/model-error flag
5813 |   MAX_PLAUSIBLE_EV: 0.12, // >12% calibrated EV on the main line -> refuse/flag
5814 |   LAMBDA: { fanduel: 0.75, espn: 0.6, none: 0.4 },
5815 |   EDGE_GATE: { fanduel: 0.025, espn: 0.035 },
5816 |   MIN_DATA_QUALITY: 0.80,
```
**`sports_worker.js:5922`** (matched `palp`)
```
5920 |   if (source && (edgeCal ?? -1) < CAL.EDGE_GATE[source]) refused.push("weak-edge");
5921 |   if ((edgeCal != null && edgeCal > CAL.MAX_PLAUSIBLE_EDGE) || (evCal != null && evCal > CAL.MAX_PLAUSIBLE_EV)) {
5922 |     refused.push("palp-or-model-outlier");
5923 |   }
5924 |   if (isExpiredForPregameWorker(ev)) refused.push("live-or-expired");
5925 |   if (sourceHealth().fanduel?.state === "open") refused.push("market-circuit-open");
5926 | 
```
**`scripts/analyticsCheck.ts:49`** (matched `steam`)
```
  47 | 
  48 |   const snap = movementTrack({ ticks: track([[0, 2.0], [30_000, 1.9]]) });
  49 |   check('snap inside the window raises steam', snap.status === 200 && body(snap).steam.alert === 'steam', body(snap));
  50 | 
  51 |   const tooFew = movementTrack({ ticks: track([[0, 2.0]]) });
  52 |   check('a single tick is a 422', tooFew.status === 422, tooFew);
  53 | 
```
**`scripts/auditInvariantsCheck.ts:50`** (matched `Palp`)
```
  48 | 
  49 | // ---------------------------------------------------------------------------
  50 | // 1a. Exact Market-Key Matching & [-500, +500] Alt-Line / Palp Odds Bounds
  51 | // ---------------------------------------------------------------------------
  52 | test('1a: Cross-book scanner never pairs team/partial totals with full-game totals and filters -10000 alt-lines', () => {
  53 |   assert.equal(
  54 |     marketsMatchExactly(
```
**`scripts/audit_repo.py:88`** (matched `Arbitrage`)
```
  86 |     "Quantitative & Risk Mechanisms": {
  87 |         "De-Vig & Consensus Math": [re.compile(r"de[\s_-]*vig|consensus|implied[\s_-]*prob|overround", re.I)],
  88 |         "Arbitrage & Palp-Risk": [re.compile(r"\barb(?:itrage)?\b|palp[\s_-]*risk|middle", re.I)],
  89 |         "SGP & Correlation Tax": [re.compile(r"\bsgp\b|same[\s_-]*game[\s_-]*parlay|correlation", re.I)],
  90 |         "Bankroll & Unit Sizing": [re.compile(r"\bkelly\b|bankroll|unit[\s_-]*siz", re.I)],
  91 |     },
  92 |     "Compliance & Guardrails": {
```
**`scripts/crossBookCheck.ts:149`** (matched `arb`)
```
 147 |   });
 148 | 
 149 |   assert.equal(analysis.arbs.length, 0, 'Corrupt +2200/+2200 quote must not produce top-board arb');
 150 |   assert.equal(analysis.quarantinedQuotes?.length, 1, 'Corrupt DK quote must be recorded in quarantine');
 151 |   assert.equal(analysis.quarantinedQuotes?.[0].book, 'draftkings');
 152 |   // Sharp benchmark must reflect clean FanDuel/BetMGM (~72% home), NOT corrupted 50%
 153 |   assert.ok((analysis.sharpBenchmark?.homeNoVigProb ?? 0) > 0.7);
```
_... 129 additional hits included in `dvkbets_audit_payload.json`._

### `sgp_correlation` (246 hits)
**`bets_worker.js:72`** (matched `SGP`)
```
  70 | //   OPTIONAL secrets (invariant N9) — every one is degraded, never required:
  71 | //     ODDS_API_KEY      The Odds API, second-book quotes          (COST.oddsApi, 1 credit/req)
  72 | //     GETODDS_API_KEY   GetOdds, SGP leg pricing                  (declared, unwired)
  73 | //     PROPLINE_KEY      prop lines                                (declared, unwired)
  74 | //     REALTIME_SPORTS_KEY  live state                             (declared, unwired — WebSocket)
  75 | //     SPORTSGAMEODDS_KEY   live odds                              (declared, unwired — [CF: DO])
  76 | //     GEMINI_API_KEY / DEEPSEEK_API_KEY  /api/explain backends    (declared, fallback order only)
```
**`bets_worker.js:1008`** (matched `SGP`)
```
1006 |     // CATALOG_V1 §3 — props live beside markets, keyed by raw type so the exact
1007 |     // market survives into settlement; applyFdProps buckets them by family.
1008 |     // CATALOG_V1 §4 — `sgmMarket` is a market-level flag; it decides SGP eligibility.
1009 |     if (propKey) {
1010 |       entry.props[m.marketType] ||= { sgm: m.sgmMarket === true, runners: [] };
1011 |       entry.props[m.marketType].runners.push(...runners.slice(0, FD_PROP_CAP));
1012 |     }
```
**`bets_worker.js:2031`** (matched `SGP`)
```
2029 | const KEYS = {
2030 |   oddsApi: { env: "ODDS_API_KEY", source: "oddsApi", note: "CATALOG_V1 §1 second book" },
2031 |   getOdds: { env: "GETODDS_API_KEY", source: "getodds", note: "CATALOG_V1 §4 SGP pricing" },
2032 |   propline: { env: "PROPLINE_KEY", source: "propline", note: "CATALOG_V1 §3 props" },
2033 |   realtime: { env: "REALTIME_SPORTS_KEY", source: "realtime", note: "CATALOG_V1 §2 live state" },
2034 |   sgo: { env: "SPORTSGAMEODDS_KEY", source: "sportsgameodds", note: "CATALOG_V1 §1 live odds" },
2035 |   gemini: { env: "GEMINI_API_KEY", source: "gemini", note: "CATALOG_V1 §8 explain" },
```
**`bets_worker.js:4404`** (matched `SGP`)
```
4402 | 
4403 | // ============================================================================
4404 | // SGP — CATALOG_V1 §4, invariant N1 (new route, nothing renamed)
4405 | //   FanDuel publishes `sgmMarket` per market, so eligibility comes from the book
4406 | //   rather than from us guessing. It publishes no correlation matrix on this
4407 | //   surface, so the correlation lift is a declared table [unverified] and is
4408 | //   capped. Priced off the book's own `trueOdds` fair decimal where present.
```
**`bets_worker.js:4447`** (matched `SGP`)
```
4445 |     }
4446 |     if (!row.sgm) {
4447 |       // invariant N4 — the book has not declared the market SGP-eligible.
4448 |       problems.push({ leg: spec, reason: "not-sgp-eligible" });
4449 |       continue;
4450 |     }
4451 |     const dec = decimalOf(row);
```
**`bets_worker.js:5690`** (matched `sgp`)
```
5688 |         return json(run, run.ok ? 200 : 404, { "cache-control": "no-store" });
5689 |       }
5690 |       if (path === "/api/sgp") {
5691 |         const eventId = url.searchParams.get("event");
5692 |         const legsParam = url.searchParams.get("legs") || "";
5693 |         if (!eventId || !legsParam) {
5694 |           return json({ ok: false, error: "event-and-legs-required", usage: "/api/sgp?event=<id>&legs=attd:Player,passYdsAlt:Player" }, 400);
```
**`bets_worker.js:5698`** (matched `sgp`)
```
5696 |         const specs = legsParam.split(",").map(x => x.trim()).filter(Boolean).slice(0, 8); // invariant N3 — bounded legs
5697 |         const domain = url.searchParams.get("domain") || "nfl";
5698 |         const { value } = await cached(`sgp:${domain}:${eventId}:${specs.join("|")}:v1`, CFG.TTL.events, async () => {
5699 |           const feed = await getFeed({ ...params, domain, limit: 120 });
5700 |           const ev = (feed.value.items || []).find(i => i.id === eventId);
5701 |           return ev ? buildSgp(ev, specs) : { ok: false, error: "event-not-found", eventId };
5702 |         });
```
**`bets_worker.js:5799`** (matched `parlay`)
```
5797 | // shrink toward the de-vigged market, gate on single-book edge width, refuse on
5798 | // thin data / internal conflict / no live price. Pipelines: pick a best bet,
5799 | // build a bounded parlay, or answer a free-form question with citations.
5800 | 
5801 | const CAL = {
5802 |   // Shrinkage is market-specific: a win-probability ensemble can be trusted further
5803 |   // from the price than a heuristic total that has no scoring-rate feed behind it.
```
**`bets_worker.js:5971`** (matched `parlay`)
```
5969 | 
5970 |   const legMatch = lower.match(/(\d)\s*[- ]?\s*(?:leg|legs|team|game)/);
5971 |   const parlay = /\bparlay|\baccumulator|\bacca\b|same game parlay|\bsgp\b|\bmulti\b/.test(lower) || Boolean(legMatch);
5972 |   const legs = legMatch ? clamp(parseInt(legMatch[1], 10), 2, 6) : 3;
5973 | 
5974 |   const mode = /best bet|top pick|banker|what should i bet/.test(lower) ? "best" : parlay ? "parlay" : "qa";
5975 | 
```
**`bets_worker.js:5990`** (matched `parlay`)
```
5988 |     propAsked: /player prop|prop bet|points|rebounds|assists|strikeouts|touchdowns|anytime/i.test(text),
5989 |     bankroll: clampInt(url.searchParams.get("bankroll"), 10, 1e7, 0),
5990 |     parlayAsked: parlay,
5991 |   };
5992 | }
5993 | 
5994 | const sliceRows = (items, from, to) =>
```
**`bets_worker.js:6074`** (matched `correlation`)
```
6072 |   for (const l of legs) groups.set(l.cal.id, (groups.get(l.cal.id) || 0) + 1);
6073 |   const sameGame = [...groups.values()].some(n => n > 1);
6074 |   const correlation = sameGame
6075 |     ? "same-game legs present — true correlation is positive, so the product overstates joint probability; treat the price as a floor"
6076 |     : "cross-game — independence assumed, haircut applied";
6077 | 
6078 |   const joint = legs.reduce((acc, l) => acc * l.cal.probCal, 1) * (1 - CAL.PARLAY_HAIRCUT * legs.length);
```
**`bets_worker.js:6092`** (matched `correlation`)
```
6090 |     evParlay: round(evParlay, 4),
6091 |     stake,
6092 |     correlation,
6093 |     sameGame,
6094 |     why: evParlay > 0 ? "joint EV positive after correlation haircut and parlay margin" : "joint EV negative after haircut and parlay pricing margin",
6095 |   };
6096 | }
```
_... 234 additional hits included in `dvkbets_audit_payload.json`._

### `prediction_markets` (558 hits)
**`bets_worker.js:43`** (matched `Polymarket`)
```
  41 | //   Context    1. ESPN news + injuries            2. Intel worker /api/search  3. cached brief
  42 | //   Weather    1. Open-Meteo                      2. wttr.in                  3. climatological prior
  43 | //   World      Intel worker /api/feeds+/api/clusters   Polymarket Gamma (real event markets)
  44 | //   Narrative  GoZaddy /chat, /digest  (agentic AI, multi-provider)
  45 | //
  46 | // MODEL
  47 | //   Weighted ensemble of independent signals: de-vigged market prior, Elo-style strength from
```
**`bets_worker.js:51`** (matched `liquidity`)
```
  49 | //   Weights renormalize over whatever is actually available, then shrink toward 50/50 as data
  50 | //   quality drops. Confidence is calibrated on signal coverage, cross-signal agreement, market
  51 | //   liquidity and freshness — not on how big the pick is. A pick is only promoted when its
  52 | //   expected value clears the vig.
  53 | //
  54 | // PERFORMANCE / FALLBACK SHAPE
  55 | //   Every source class degrades on its own: if ESPN is blocked theSportsDB fills fixtures, if both
```
**`bets_worker.js:117`** (matched `polymarket`)
```
 115 |   FD_REGIONS: ["nj", "pa", "co", "il", "va"],
 116 |   TSDB_BASE: "https://www.thesportsdb.com/api/v1/json/123",
 117 |   POLY_BASE: "https://gamma-api.polymarket.com",
 118 |   METEO_BASE: "https://api.open-meteo.com/v1/forecast",
 119 |   WTTR_BASE: "https://wttr.in",
 120 | 
 121 |   // Fetch behaviour
```
**`bets_worker.js:165`** (matched `divergence`)
```
 163 |     news: 0.03,
 164 |     injury: 0.02,
 165 |     divergence: 0.10, // CATALOG_V1 §1 — second book, cross-venue line disagreement
 166 |     crossVenue: 0.04, // CATALOG_V1 §6 — prediction venue vs sportsbook, capped below a book
 167 |   },
 168 | 
 169 |   // Minimum edge (probability points) before a pick is published as actionable
```
**`bets_worker.js:281`** (matched `Polymarket`)
```
 279 |   {
 280 |     key: "markets", label: "Prediction Markets", sport: "event", region: "World", priors: { ha: 0, total: 0, marginScale: 40, outdoor: false, records: false },
 281 |     leagues: [{ slug: "markets", name: "Polymarket", poly: true }],
 282 |   },
 283 |   {
 284 |     key: "world", label: "World Events", sport: "event", region: "World", priors: { ha: 0, total: 0, marginScale: 40, outdoor: false, records: false },
 285 |     leagues: [{ slug: "world", name: "Global Intelligence", intel: true }],
```
**`bets_worker.js:1027`** (matched `Polymarket`)
```
1025 | 
1026 | 
1027 | // -------- Polymarket (real-money event markets) --------
1028 | 
1029 | async function polyMarkets(limit = 60) {
1030 |   const url =
1031 |     `${CFG.POLY_BASE}/events?limit=${limit}&active=true&closed=false&archived=false` +
```
**`bets_worker.js:1066`** (matched `Spread`)
```
1064 | 
1065 | /**
1066 |  * Pre-calibration Moneyline-to-Spread Sign Sanity Check.
1067 |  * Quarantines any line where consensus ML favorite/underdog polarity contradicts spread sign.
1068 |  */
1069 | function checkSpreadMoneylineSignSanityWorker({ homeMl, awayMl, homeSpread, awaySpread, homeTeam, awayTeam }) {
1070 |   const hLabel = homeTeam || "Home";
```
**`bets_worker.js:1085`** (matched `spread`)
```
1083 |     const awayFav = (awayMl <= -105 && homeMl >= 100) || (awayMl <= -125 && awayMl < homeMl);
1084 |     if (homeFav && effSpread >= 0.5) {
1085 |       return { ok: false, reason: `SIGN_MISMATCH: ${hLabel} ML favorite (${homeMl}) contradicts underdog spread (+${effSpread}).` };
1086 |     }
1087 |     if (awayFav && effSpread <= -0.5) {
1088 |       return { ok: false, reason: `SIGN_MISMATCH: ${aLabel} ML favorite (${awayMl}) contradicts ${hLabel} favorite spread (${effSpread}).` };
1089 |     }
```
**`bets_worker.js:1151`** (matched `divergence`)
```
1149 | }
1150 | 
1151 | /** Attach the sharp second book as the divergence prior using canonical ±15m + neutral-site swap matching. */
1152 | async function secondBookQuote(ev) {
1153 |   const slug = ev.league;
1154 |   if (!ODDS_SPORTS[slug] || !ev.odds?.implied) return;
1155 |   if (!SECOND_BOOK_LEAGUES.has(slug)) {
```
**`bets_worker.js:1191`** (matched `divergence`)
```
1189 |   }
1190 |   if (!hit) return;
1191 |   if (String(hit.book).toLowerCase().includes(String(ev.odds?.provider || "").toLowerCase())) return; // same book is not divergence
1192 |   const orientedHomeMl = swapped ? hit.awayMl : hit.homeMl;
1193 |   const orientedAwayMl = swapped ? hit.homeMl : hit.awayMl;
1194 |   const dv =
1195 |     hit.drawMl != null
```
**`bets_worker.js:1217`** (matched `Kalshi`)
```
1215 | }
1216 | 
1217 | // -------- Kalshi (second prediction venue) — CATALOG_V1 §6, priority P7 --------
1218 | 
1219 | // Series tickers probed live 2026-11-22. Keyed by league slug because the two soccer
1220 | // competitions are separate series; a league without a series simply never matches.
1221 | const KALSHI_BASE = "https://api.elections.kalshi.com/trade-api/v2";
```
**`bets_worker.js:1231`** (matched `spread`)
```
1229 |   if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) return null;
1230 |   if (ask < bid) return null;
1231 |   return { mid: (bid + ask) / 2, spread: ask - bid };
1232 | };
1233 | 
1234 | /** One series, cached. Returns eventTicker -> { sides, spread, away, home }.
1235 |  *  Tickers concatenate league abbreviations (KXNBAGAME-26NOV27DALPHX), which do not line
```
_... 546 additional hits included in `dvkbets_audit_payload.json`._

### `latency_freshness` (225 hits)
**`bets_worker.js:39`** (matched `stale`)
```
  37 | //
  38 | // UPSTREAMS (tiered, each with its own fallback)
  39 | //   Fixtures   1. ESPN public site API            2. TheSportsDB              3. in-memory stale cache
  40 | //   Markets    1. FanDuel public sportsbook API   2. ESPN embedded odds       3. model-only (no market)
  41 | //   Context    1. ESPN news + injuries            2. Intel worker /api/search  3. cached brief
  42 | //   Weather    1. Open-Meteo                      2. wttr.in                  3. climatological prior
  43 | //   World      Intel worker /api/feeds+/api/clusters   Polymarket Gamma (real event markets)
```
**`bets_worker.js:51`** (matched `freshness`)
```
  49 | //   Weights renormalize over whatever is actually available, then shrink toward 50/50 as data
  50 | //   quality drops. Confidence is calibrated on signal coverage, cross-signal agreement, market
  51 | //   liquidity and freshness — not on how big the pick is. A pick is only promoted when its
  52 | //   expected value clears the vig.
  53 | //
  54 | // PERFORMANCE / FALLBACK SHAPE
  55 | //   Every source class degrades on its own: if ESPN is blocked theSportsDB fills fixtures, if both
```
**`bets_worker.js:56`** (matched `stale`)
```
  54 | // PERFORMANCE / FALLBACK SHAPE
  55 | //   Every source class degrades on its own: if ESPN is blocked theSportsDB fills fixtures, if both
  56 | //   fail stale cache serves, and if no book is reachable the pick is labelled model-only with lower
  57 | //   confidence. No single upstream failure empties a feed. /api/health shows live circuit state.
  58 | //
  59 | // DEPLOY (wrangler.toml)
  60 | //   name = "bets-worker"
```
**`bets_worker.js:139`** (matched `TTL`)
```
 137 | 
 138 |   // Cache (seconds)
 139 |   TTL: {
 140 |     feed: 120,
 141 |     events: 150,
 142 |     context: 900,
 143 |     world: 300,
```
**`bets_worker.js:147`** (matched `TTL`)
```
 145 |     health: 30,
 146 |     // CATALOG_V1 §5 — league-scoped aggregate news; 300s sits above the 150s props
 147 |     // floor and matches the world TTL, because these feeds move slower than lines (N5).
 148 |     news: 300,
 149 |   },
 150 | 
 151 |   // Hard pre-game cutoff buffer (60s before commence_time)
```
**`bets_worker.js:583`** (matched `stale`)
```
 581 | // CATALOG_V1 §1,§9 — subrequest ceiling is a hard CF constraint (50 free / 1000 paid).
 582 | // invariant N3 — exhaustion degrades by rejection; every caller already swallows or
 583 | // stale-serves, so the top-level handler never 500s on budget alone.
 584 | // Ceiling sits below the free-tier 50 so fixture collection keeps headroom to finish.
 585 | const BUDGET = {
 586 |   ceiling: 100,   // paid-tier 1000 with wide margin; free tier: drop to 40 (see BINDINGS)
 587 |   used: 0,
```
**`bets_worker.js:781`** (matched `stale`)
```
 779 | 
 780 | // ============================================================================
 781 | // CACHE (memory L1 + Cache API L2, stale-friendly)
 782 | // ============================================================================
 783 | 
 784 | const MEM = new Map();
 785 | const MEM_CAP = 120;
```
**`bets_worker.js:790`** (matched `stale`)
```
 788 |   const e = MEM.get(key);
 789 |   if (!e) return null;
 790 |   if (e.exp < Date.now()) return { ...e, stale: true };
 791 |   MEM.delete(key);
 792 |   MEM.set(key, e);
 793 |   return e;
 794 | }
```
**`bets_worker.js:795`** (matched `ttl`)
```
 793 |   return e;
 794 | }
 795 | function memPut(key, value, ttl) {
 796 |   if (MEM.size >= MEM_CAP) MEM.delete(MEM.keys().next().value);
 797 |   MEM.set(key, { value, exp: Date.now() + ttl * 1000, stored: Date.now() });
 798 | }
 799 | 
```
**`bets_worker.js:804`** (matched `stale`)
```
 802 | async function cacheGet(key) {
 803 |   const m = memGet(key);
 804 |   if (m && !m.stale) return m.value;
 805 |   try {
 806 |     const hit = await caches.default.match(cacheUrl(key));
 807 |     if (hit) {
 808 |       const body = await hit.text();
```
**`bets_worker.js:817`** (matched `ttl`)
```
 815 | }
 816 | 
 817 | async function cachePut(key, value, ttl) {
 818 |   memPut(key, value, Math.max(ttl, 60));
 819 |   try {
 820 |     const res = new Response(JSON.stringify(value), {
 821 |       headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}` },
```
**`bets_worker.js:828`** (matched `ttl`)
```
 826 | 
 827 | /** Serve fresh from cache, else recompute; keep last good value to survive total upstream failure. */
 828 | async function cached(key, ttl, producer) {
 829 |   const fresh = await cacheGet(key);
 830 |   if (fresh != null) return { value: fresh, cached: true, stale: false };
 831 |   const staleEntry = memGet(key);
 832 |   try {
```
_... 213 additional hits included in `dvkbets_audit_payload.json`._

## 2. Philosophy, Guardrails & Jurisdictional Compliance
### `system_prompts_guardrails` (96 hits)
**`bets_worker.js:177`** (matched `DISCLAIMER`)
```
 175 |   MAX_STAKE_UNITS: 3,
 176 | 
 177 |   DISCLAIMER:
 178 |     "Model output, not financial advice. Markets move; verify live price before staking. 18+/21+ where applicable.",
 179 | };
 180 | 
 181 | const SCORE_BANDS = [
```
**`bets_worker.js:4706`** (matched `DISCLAIMER`)
```
4704 |     news ? `<p><strong>Headlines:</strong></p><ul>${news}</ul>` : "",
4705 |     `<p><strong>Sources:</strong></p><ul>${sources}</ul>`,
4706 |     `<p><em>${esc(CFG.DISCLAIMER)}</em></p>`,
4707 |     `</div>`,
4708 |   ]
4709 |     .filter(Boolean)
4710 |     .join("");
```
**`bets_worker.js:4782`** (matched `DISCLAIMER`)
```
4780 | <title>${esc(title)}</title>
4781 | <link>${esc(absolute(origin, "/"))}</link>
4782 | <description>${esc(CFG.TAG)} — calibrated multi-domain forecasts with source-level provenance and confidence. ${esc(CFG.DISCLAIMER)}</description>
4783 | <language>${CFG.LANG}</language>
4784 | <lastBuildDate>${now}</lastBuildDate>
4785 | <generator>${CFG.SITE} v${VERSION}</generator>
4786 | <ttl>2</ttl>
```
**`bets_worker.js:4789`** (matched `disclaimer`)
```
4787 | <atom:link href="${esc(self)}" rel="self" type="application/rss+xml"/>
4788 | <image><url>${esc(absolute(origin, "/favicon.svg"))}</url><title>${esc(title)}</title><link>${esc(absolute(origin, "/"))}</link></image>
4789 | <bets:disclaimer>${esc(CFG.DISCLAIMER)}</bets:disclaimer>
4790 | ${body}
4791 | </channel>
4792 | </rss>`;
4793 | }
```
**`bets_worker.js:4861`** (matched `disclaimer`)
```
4859 |       generatedAt: new Date().toISOString(),
4860 |       mode: "multi-domain / rss",
4861 |       disclaimer: CFG.DISCLAIMER,
4862 |       count: items.length,
4863 |       ...meta,
4864 |       items: items.map(itemView),
4865 |     },
```
**`bets_worker.js:5065`** (matched `DISCLAIMER`)
```
5063 | <footer class="wrap">
5064 |   <div>${esc(CFG.SITE)} v${VERSION} · ${esc(CFG.AUTHOR)} · data from ESPN, FanDuel, TheSportsDB, Polymarket, Intel &amp; GoZaddy</div>
5065 |   <div style="margin-top:6px">${esc(CFG.DISCLAIMER)}</div>
5066 | </footer>
5067 | <script>
5068 | (function(){
5069 |   var S={d:"all",minc:0,verdict:"",market:"",sort:"time",q:""};
```
**`bets_worker.js:5137`** (matched `DISCLAIMER`)
```
5135 |       (w?"<h4>Weather</h4><p>"+esc((w.code?"code "+w.code+", ":"")+(w.tempC!=null?w.tempC+"°C, ":"")+(w.windKph!=null?w.windKph+" kph wind, ":"")+(w.precipMm!=null?w.precipMm+"mm precip":"")+"")+"</p>":"")+
5136 |       inj+news+src+
5137 |       "<div class='dis'>"+esc(p.bandNote)+" "+esc("${CFG.DISCLAIMER.replace(/"/g, "&quot;")}")+"</div>";
5138 |   }
5139 | 
5140 |   function render(items){
5141 |     last=items;
```
**`bets_worker.js:5315`** (matched `DISCLAIMER`)
```
5313 | <h1>Sources &amp; provenance</h1>
5314 | <p class="lead">Every prediction names the upstreams that fed it. This page lists them, their role, tier, terms and live health.</p>
5315 | <div class="note">${esc(CFG.DISCLAIMER)} Odds feeds are public and undocumented; treat prices as indicative, not executable. Verify at the book before staking.</div>
5316 | <table><thead><tr><th>Source</th><th>What it contributes</th><th>Endpoint &amp; terms</th><th>Health</th></tr></thead><tbody>${rows}</tbody></table>
5317 | <p class="dim" style="margin-top:22px">Fallbacks are deliberate: fixtures cascade ESPN → TheSportsDB → stale cache; markets cascade FanDuel → ESPN embedded → model-only; weather cascades Open-Meteo → wttr.in → climatological prior. A failing source never empties a feed.</p>
5318 | </div></body></html>`;
5319 | }
```
**`bets_worker.js:5354`** (matched `disclaimer`)
```
5352 |     },
5353 |     sources: health,
5354 |     disclaimer: CFG.DISCLAIMER,
5355 |   };
5356 | }
5357 | 
5358 | function renderAscii(items) {
```
**`bets_worker.js:5374`** (matched `DISCLAIMER`)
```
5372 |     lines.push("");
5373 |   }
5374 |   lines.push(CFG.DISCLAIMER);
5375 |   return lines.join("\n");
5376 | }
5377 | 
5378 | // ============================================================================
```
**`bets_worker.js:6152`** (matched `near-miss`)
```
6150 |     "6. The worker has no player-prop model. Any prop leg must be labelled agent-side, built minutes-first with recency-weighted rates and a count distribution.",
6151 |     "7. Odds move; markets cache 600s. Always state the quote is indicative.",
6152 |     "8. If nothing passes, say so plainly and name the best near-miss and its gates — do not manufacture a bet.",
6153 |     "9. The briefing is split: QUALIFYING entries passed every gate, GATED entries did not. Only QUALIFYING legs may go in a parlay. Bracketed numbers are stable briefing indexes; use them exactly as given when citing.",
6154 |     "Format: under 200 words, terse desk voice, no emojis. Give pick, price, calibrated probability, de-vigged implied, calibrated edge, EV, confidence band (labelled as strength-of-signal), stake in units, and the top risks. No financial-advice boilerplate beyond one closing line.",
6155 |   ].join(" ");
6156 | 
```
**`bets_worker.js:6328`** (matched `DISCLAIMER`)
```
6326 |   <div id="log"><div class="msg ai">Ask for a best bet, a parlay, or a read on a slate. Every number comes back calibrated: model probabilities shrunk toward the de-vigged market, edge gated for single-book noise, and a plain refusal when nothing survives.<div class="meta">confidence is strength-of-signal, not a probability · player props are agent-side</div></div></div>
6327 |   <form id="f"><textarea id="q" placeholder="e.g. best bet in the NBA tonight, or a 2-leg NFL parlay" rows="2"></textarea><button id="send" type="submit">Ask</button></form>
6328 |   <footer>${esc(CFG.DISCLAIMER)} · <a href="/api/chat?q=best%20bet%20of%20the%20day">API</a> · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/responsible-gaming">Responsible Gaming</a> · <a href="mailto:support@dvkbets.com">Support</a> · <a href="mailto:affiliates@dvkbets.com">Affiliates</a></footer>
6329 | </main>
6330 | <script>
6331 | (function(){
6332 |   var log=document.getElementById("log"), q=document.getElementById("q"), send=document.getElementById("send"), f=document.getElementById("f");
```
_... 84 additional hits included in `dvkbets_audit_payload.json`._

### `jurisdiction_compliance` (140 hits)
**`bets_worker.js:2215`** (matched `california`)
```
2213 |   "mustangs", "pirates", "rams", "spartans", "trojans", "vikings", "falcons", "wolves", "owls",
2214 |   "bruins", "gators", "horns", "devils", "saints", "giants", "kings", "jets", "sharks", "stars",
2215 |   "texas", "florida", "california", "georgia", "virginia", "carolina", "michigan", "ohio",
2216 |   "indiana", "illinois", "kansas", "missouri", "oklahoma", "oregon", "washington", "arizona",
2217 |   "colorado", "utah", "nevada", "iowa", "minnesota", "wisconsin", "alabama", "tennessee",
2218 |   "kentucky", "arkansas", "mississippi", "louisiana", "maryland", "pennsylvania", "new", "york",
2219 | ]);
```
**`bets_worker.js:5878`** (matched `ca`)
```
5876 |       Math.abs(rawThreeWay.home + rawThreeWay.draw + rawThreeWay.away - 1) <= 0.005
5877 |     ) {
5878 |       const [ch, cd, ca] = tempScaleThreeWayWorker([rawThreeWay.home, rawThreeWay.draw, rawThreeWay.away], CAL.MODEL_TEMP);
5879 |       tempCalProb = p.pick === "home" ? ch : p.pick === "draw" ? cd : ca;
5880 |     } else {
5881 |       modelSpaceInvalid = true;
5882 |     }
```
**`server.ts:1014`** (matched `Compliance`)
```
1012 |   });
1013 | 
1014 |   // 6. Multi-Tier Stream Telemetry & US State Compliance Lookup
1015 |   app.get('/api/telemetry', async (req, res) => {
1016 |     try {
1017 |       const state =
1018 |         typeof req.query.state === 'string' && /^[a-zA-Z]{2}$/.test(req.query.state.trim())
```
**`server.ts:1033`** (matched `compliance`)
```
1031 |       res.status(502).json({
1032 |         ok: false,
1033 |         error: err instanceof Error ? err.message : 'Failed to build telemetry & compliance report.',
1034 |       });
1035 |     }
1036 |   });
1037 | 
```
**`sports_worker.js:2215`** (matched `california`)
```
2213 |   "mustangs", "pirates", "rams", "spartans", "trojans", "vikings", "falcons", "wolves", "owls",
2214 |   "bruins", "gators", "horns", "devils", "saints", "giants", "kings", "jets", "sharks", "stars",
2215 |   "texas", "florida", "california", "georgia", "virginia", "carolina", "michigan", "ohio",
2216 |   "indiana", "illinois", "kansas", "missouri", "oklahoma", "oregon", "washington", "arizona",
2217 |   "colorado", "utah", "nevada", "iowa", "minnesota", "wisconsin", "alabama", "tennessee",
2218 |   "kentucky", "arkansas", "mississippi", "louisiana", "maryland", "pennsylvania", "new", "york",
2219 | ]);
```
**`sports_worker.js:5878`** (matched `ca`)
```
5876 |       Math.abs(rawThreeWay.home + rawThreeWay.draw + rawThreeWay.away - 1) <= 0.005
5877 |     ) {
5878 |       const [ch, cd, ca] = tempScaleThreeWayWorker([rawThreeWay.home, rawThreeWay.draw, rawThreeWay.away], CAL.MODEL_TEMP);
5879 |       tempCalProb = p.pick === "home" ? ch : p.pick === "draw" ? cd : ca;
5880 |     } else {
5881 |       modelSpaceInvalid = true;
5882 |     }
```
**`scripts/auditInvariantsCheck.ts:530`** (matched `Jurisdiction`)
```
 528 | 
 529 | // ---------------------------------------------------------------------------
 530 | // 4c. Dynamic Jurisdiction / State Routing (No Hardcoded CA Default)
 531 | // ---------------------------------------------------------------------------
 532 | test('4c: Phoenix, AZ session resolves to AZ dynamically instead of hardcoded CA', () => {
 533 |   assert.equal(resolveEffectiveUserState({ clientTimeZone: 'America/Phoenix' }), 'AZ');
 534 |   assert.equal(resolveEffectiveUserState({ geoRegion: 'Arizona' }), 'AZ');
```
**`scripts/auditInvariantsCheck.ts:550`** (matched `jurisdiction`)
```
 548 | });
 549 | 
 550 | test('4d: Website jurisdiction defaults to AZ on startup unless explicitly changed by the user', () => {
 551 |   const store = new Map<string, string>();
 552 |   const mockStorage = {
 553 |     getItem: (key: string) => store.get(key) ?? null,
 554 |     setItem: (key: string, value: string) => {
```
**`scripts/auditInvariantsCheck.ts:565`** (matched `CA`)
```
 563 |   assert.equal(loadInitialUserState(mockStorage), 'AZ');
 564 | 
 565 |   // Legacy v1 auto-persisted values (e.g. CA or US) do not override the AZ startup default
 566 |   store.set('dvk.userState.v1', 'CA');
 567 |   assert.equal(loadInitialUserState(mockStorage), 'AZ');
 568 | 
 569 |   // Invalid values in v2 storage fall back safely to AZ
```
**`scripts/auditInvariantsCheck.ts:583`** (matched `Compliance`)
```
 581 | 
 582 | // ---------------------------------------------------------------------------
 583 | // 5a. Obsidian Splash Surface Persistence & Stripe Compliance Terminology
 584 | // ---------------------------------------------------------------------------
 585 | test('5a: Surface view defaults to Obsidian splash landing and persists explicit desk switch', () => {
 586 |   const store = new Map<string, string>();
 587 |   const mockStorage = {
```
**`scripts/auditInvariantsCheck.ts:600`** (matched `compliance`)
```
 598 | });
 599 | 
 600 | test('5b: Pricing, payment, legal, and health components enforce Stripe compliance copy and disclaimer', () => {
 601 |   const complianceFiles = [
 602 |     'src/components/SplashPricingView.tsx',
 603 |     'src/components/PaymentModal.tsx',
 604 |     'src/components/LegalComplianceModal.tsx',
```
**`scripts/auditInvariantsCheck.ts:615`** (matched `Compliance`)
```
 613 |         pattern.test(content),
 614 |         false,
 615 |         `Compliance violation (${pattern.source}) found in ${relPath}`,
 616 |       );
 617 |     }
 618 |   }
 619 | 
```
_... 128 additional hits included in `dvkbets_audit_payload.json`._

### `void_injury_protection` (1119 hits)
**`bets_worker.js:89`** (matched `out`)
```
  87 | //   The subrequest budget (CFG.BUDGET_ENRICH, BUDGET.ceiling) is tuned for the paid tier (1000).
  88 | //   On the free tier (50) set BUDGET.ceiling to 40 and CFG.BUDGET_ENRICH to 12; enrichment then
  89 | //   thins out first and fixture coverage is preserved.
  90 | //
  91 | // NOT FINANCIAL ADVICE. Odds move. Verify before staking. Gamble responsibly.
  92 | 
  93 | // ============================================================================
```
**`bets_worker.js:164`** (matched `injury`)
```
 162 |     profile: 0.03,
 163 |     news: 0.03,
 164 |     injury: 0.02,
 165 |     divergence: 0.10, // CATALOG_V1 §1 — second book, cross-venue line disagreement
 166 |     crossVenue: 0.04, // CATALOG_V1 §6 — prediction venue vs sportsbook, capped below a book
 167 |   },
 168 | 
```
**`bets_worker.js:484`** (matched `push`)
```
 482 |       else if (h === 1 && a === 1) tau = 1 - rho;
 483 |       const p = Math.max(0, pH * poissonPmfWorker(la, a) * tau);
 484 |       grid.push({ h, a, p });
 485 |       norm += p;
 486 |     }
 487 |   }
 488 |   const inv = norm > 0 ? 1 / norm : 1;
```
**`bets_worker.js:770`** (matched `push`)
```
 768 |       const v = await fn();
 769 |       if (v != null && !(Array.isArray(v) && v.length === 0)) return v;
 770 |       errors.push("empty");
 771 |     } catch (e) {
 772 |       errors.push(`${e.code || e.name || "err"}`);
 773 |     }
 774 |   }
```
**`bets_worker.js:907`** (matched `out`)
```
 905 |   const lg = leaguePath.split("/")[1];
 906 |   const data = await fetchJson(`${CFG.ESPN_BASE}/${sport}/${lg}/injuries`);
 907 |   const out = [];
 908 |   for (const teamBlock of data?.injuries || []) {
 909 |     for (const inj of teamBlock.injuries || []) {
 910 |       out.push({
 911 |         team: teamBlock.displayName,
```
**`bets_worker.js:918`** (matched `out`)
```
 916 |     }
 917 |   }
 918 |   return out;
 919 | }
 920 | 
 921 | // -------- FanDuel public sportsbook (primary market source) --------
 922 | 
```
**`bets_worker.js:1011`** (matched `push`)
```
1009 |     if (propKey) {
1010 |       entry.props[m.marketType] ||= { sgm: m.sgmMarket === true, runners: [] };
1011 |       entry.props[m.marketType].runners.push(...runners.slice(0, FD_PROP_CAP));
1012 |     }
1013 |     else entry.markets[m.marketType] = { name: m.marketName, runners };
1014 |     board.set(String(m.eventId), entry);
1015 |   }
```
**`bets_worker.js:1118`** (matched `out`)
```
1116 |     const url = `${ODDS_API_BASE}/sports/${sport}/odds/?regions=us,eu&markets=h2h&oddsFormat=american&bookmakers=${BOOK_PREF.join(",")}&apiKey=${keyFor("oddsApi")}`;
1117 |     const data = await fetchJson(url);
1118 |     const out = [];
1119 |     for (const ev of Array.isArray(data) ? data : []) {
1120 |       for (const want of BOOK_PREF) {
1121 |         const bm = (ev.bookmakers || []).find(b => b.key === want);
1122 |         const h2h = bm?.markets?.find(m => m.key === "h2h");
```
**`bets_worker.js:1133`** (matched `out`)
```
1131 |         if (homeMl == null || awayMl == null) continue;
1132 |         if (isSoccerSport && drawMl == null) continue; // refuse incomplete 3-way soccer feed
1133 |         out.push({
1134 |           key: pairKey(ev.home_team, ev.away_team),
1135 |           homeTeam: ev.home_team,
1136 |           awayTeam: ev.away_team,
1137 |           commenceTs: isoTs(ev.commence_time) || null,
```
**`bets_worker.js:1146`** (matched `out`)
```
1144 |       }
1145 |     }
1146 |     return out;
1147 |   });
1148 |   return Array.isArray(r.value) ? r.value : [];
1149 | }
1150 | 
```
**`bets_worker.js:1250`** (matched `out`)
```
1248 |     if (!Object.keys(titles).length) return {};
1249 |     const data = await fetchJson(`${KALSHI_BASE}/markets?series_ticker=${series}&status=open&limit=1000`);
1250 |     const out = {};
1251 |     for (const m of data?.markets || []) {
1252 |       if (m.status !== "active") continue;
1253 |       const q = midOf(m);
1254 |       // Kalshi is thin by construction (25-38 pt spreads are the norm here), so the spread is
```
**`bets_worker.js:1255`** (matched `out`)
```
1253 |       const q = midOf(m);
1254 |       // Kalshi is thin by construction (25-38 pt spreads are the norm here), so the spread is
1255 |       // carried out rather than used to drop: the signal decays on it and cuts at 0.35.
1256 |       if (!q || q.spread > 0.45) continue;
1257 |       const teams = titles[m.event_ticker];
1258 |       if (!teams) continue;
1259 |       const slot = (out[m.event_ticker] ||= { sides: {}, spread: q.spread, ...teams });
```
_... 1107 additional hits included in `dvkbets_audit_payload.json`._

## 3. Configurations, Models & Calibration Constants
### `model_hyperparams` (118 hits)
**`bets_worker.js:5259`** (matched `temperature`)
```
5257 |   { id: "intel", name: "Intel worker", role: "context", tier: 1, base: CFG.INTEL_BASE, license: "First-party", covers: "World intelligence, cluster scoring, geos/topics, severity, search", docs: `${CFG.INTEL_BASE}/api/status` },
5258 |   { id: "gozaddy", name: "GoZaddy agentic AI", role: "context", tier: 1, base: CFG.GOZADDY_BASE, license: "First-party", covers: "Category digest, multi-provider LLM second opinions", docs: `${CFG.GOZADDY_BASE}/health` },
5259 |   { id: "open-meteo", name: "Open-Meteo", role: "context", tier: 1, base: CFG.METEO_BASE, license: "CC-BY 4.0", covers: "Outdoor venue temperature, wind, precipitation", docs: "https://open-meteo.com" },
5260 |   { id: "wttr", name: "wttr.in", role: "context", tier: 2, base: CFG.WTTR_BASE, license: "Public", covers: "Weather fallback", docs: "https://wttr.in" },
5261 | ];
5262 | 
5263 | function sourceHealth() {
```
**`bets_worker.js:5811`** (matched `temperature`)
```
5809 |     total: { fanduel: 0.3, espn: 0.25, none: 0.2 },
5810 |   },
5811 |   MODEL_TEMP: 1.02, // calibrated standalone out-of-sample temperature scaling (Item 5)
5812 |   MAX_PLAUSIBLE_EDGE: 0.085, // >8.5 pts calibrated edge -> palp/model-error flag
5813 |   MAX_PLAUSIBLE_EV: 0.12, // >12% calibrated EV on the main line -> refuse/flag
5814 |   LAMBDA: { fanduel: 0.75, espn: 0.6, none: 0.4 },
5815 |   EDGE_GATE: { fanduel: 0.025, espn: 0.035 },
```
**`bets_worker.js:5869`** (matched `temperature`)
```
5867 |     (implied != null && breakEven != null && implied >= breakEven - 1e-6);
5868 | 
5869 |   // Step 1: Standalone out-of-sample temperature calibration
5870 |   const rawThreeWay = ev.markets?.["1x2"]?.three_way_probs || null;
5871 |   let tempCalProb = tempScaleProbWorker(p.prob, CAL.MODEL_TEMP);
5872 |   let modelSpaceInvalid = false;
5873 |   if (isThreeWayTarget) {
```
**`server.ts:1123`** (matched `grounding`)
```
1121 |   });
1122 | 
1123 |   // Single-Event Deep Dive (Gemini live web grounding + DeepSeek quantitative audit)
1124 |   app.post('/api/insights/event', async (req, res) => {
1125 |     try {
1126 |       const body = isRecord(req.body) ? req.body : {};
1127 |       const item = isRecord(body.item) ? (body.item as unknown as PredictionItem) : null;
```
**`sports_worker.js:5259`** (matched `temperature`)
```
5257 |   { id: "intel", name: "Intel worker", role: "context", tier: 1, base: CFG.INTEL_BASE, license: "First-party", covers: "World intelligence, cluster scoring, geos/topics, severity, search", docs: `${CFG.INTEL_BASE}/api/status` },
5258 |   { id: "gozaddy", name: "GoZaddy agentic AI", role: "context", tier: 1, base: CFG.GOZADDY_BASE, license: "First-party", covers: "Category digest, multi-provider LLM second opinions", docs: `${CFG.GOZADDY_BASE}/health` },
5259 |   { id: "open-meteo", name: "Open-Meteo", role: "context", tier: 1, base: CFG.METEO_BASE, license: "CC-BY 4.0", covers: "Outdoor venue temperature, wind, precipitation", docs: "https://open-meteo.com" },
5260 |   { id: "wttr", name: "wttr.in", role: "context", tier: 2, base: CFG.WTTR_BASE, license: "Public", covers: "Weather fallback", docs: "https://wttr.in" },
5261 | ];
5262 | 
5263 | function sourceHealth() {
```
**`sports_worker.js:5811`** (matched `temperature`)
```
5809 |     total: { fanduel: 0.3, espn: 0.25, none: 0.2 },
5810 |   },
5811 |   MODEL_TEMP: 1.02, // calibrated standalone out-of-sample temperature scaling (Item 5)
5812 |   MAX_PLAUSIBLE_EDGE: 0.085, // >8.5 pts calibrated edge -> palp/model-error flag
5813 |   MAX_PLAUSIBLE_EV: 0.12, // >12% calibrated EV on the main line -> refuse/flag
5814 |   LAMBDA: { fanduel: 0.75, espn: 0.6, none: 0.4 },
5815 |   EDGE_GATE: { fanduel: 0.025, espn: 0.035 },
```
**`sports_worker.js:5869`** (matched `temperature`)
```
5867 |     (implied != null && breakEven != null && implied >= breakEven - 1e-6);
5868 | 
5869 |   // Step 1: Standalone out-of-sample temperature calibration
5870 |   const rawThreeWay = ev.markets?.["1x2"]?.three_way_probs || null;
5871 |   let tempCalProb = tempScaleProbWorker(p.prob, CAL.MODEL_TEMP);
5872 |   let modelSpaceInvalid = false;
5873 |   if (isThreeWayTarget) {
```
**`scripts/auditInvariantsCheck.ts:430`** (matched `grounding`)
```
 428 | // 3b. HTTP 402 Billing Circuit Breaker
 429 | // ---------------------------------------------------------------------------
 430 | test('3b: HTTP 402 billing error detector and circuit breaker track degraded grounding cleanly', () => {
 431 |   assert.equal(isBilling402Error(new Error('OpenRouter HTTP 402: Insufficient credits')), true);
 432 |   assert.equal(isBilling402Error({ status: 402 }), true);
 433 |   assert.equal(isBilling402Error(new Error('HTTP 500 Internal Server Error')), false);
 434 | 
```
**`scripts/audit_repo.py:95`** (matched `grounding`)
```
  93 |         "Jurisdiction / State Filtering": [re.compile(r"jurisdiction|compliance|state[\s_-]*code|college[\s_-]*prop", re.I)],
  94 |         "Regulatory Disclaimer": [re.compile(r"informational\s+analytics|not\s+a\s+sportsbook|financial\s+advice", re.I)],
  95 |         "Zero-Fabrication Guardrail": [re.compile(r"zero[\s_-]*fabrication|grounding|hallucinat|calibrated", re.I)],
  96 |     },
  97 |     "Terminal Design System": {
  98 |         "Typography (Bricolage / DM Sans / IBM Plex Mono)": [
  99 |             re.compile(r"Bricolage\s*Grotesque|DM\s*Sans|IBM\s*Plex\s*Mono", re.I)
```
**`scripts/dvkAuditRegressionCheck.ts:290`** (matched `Grounding`)
```
 288 | 
 289 |   // =========================================================================
 290 |   // 3. Missing Spread Feeds, Fallback Grounding, and Neutral-Site Context
 291 |   // =========================================================================
 292 |   {
 293 |     // 3a. Multi-entry ESPN odds parser preserves spread & ML even when odds[0] only has total=153.5
 294 |     const espnCompFixture = {
```
**`scripts/dvkAuditRegressionCheck.ts:384`** (matched `grounding`)
```
 382 |     );
 383 | 
 384 |     // 3c. Automatic Gemini fallback grounding triggers when primary spread/ML are null (total-only feed)
 385 |     assert.equal(
 386 |       needsPregameMarketGrounding({
 387 |         statusState: 'pre',
 388 |         primarySpread: null,
```
**`scripts/dvkAuditRegressionCheck.ts:449`** (matched `grounding`)
```
 447 | 
 448 |     console.log(
 449 |       '✓ [3] Spread/ML multi-entry mapping, neutralSite/venueName (Las Vegas), & automatic grounding fallback verified'
 450 |     );
 451 |   }
 452 | 
 453 |   // =========================================================================
```
_... 106 additional hits included in `dvkbets_audit_payload.json`._

### `thresholds_constants` (9 hits)
**`bets_worker.js:122`** (matched `TIMEOUT_MS`)
```
 120 | 
 121 |   // Fetch behaviour
 122 |   TIMEOUT_MS: 9000,
 123 |   RETRIES: 2,
 124 |   RETRY_BASE_MS: 250,
 125 |   MAX_CONCURRENT: 12,
 126 |   // CATALOG_V1 §1,§9 — post-fixture allowances (invariant N3: bounded, never unbounded).
```
**`bets_worker.js:170`** (matched `MIN_EDGE`)
```
 168 | 
 169 |   // Minimum edge (probability points) before a pick is published as actionable
 170 |   MIN_EDGE: 0.022,
 171 |   // Minimum confidence to include in a feed at all
 172 |   MIN_CONFIDENCE: 18,
 173 |   // Fractional Kelly
 174 |   KELLY_FRACTION: 0.25,
```
**`bets_worker.js:691`** (matched `TIMEOUT_MS`)
```
 689 | }
 690 | 
 691 | async function safeFetch(url, { timeout = CFG.TIMEOUT_MS, headers = {}, retries = CFG.RETRIES, method = "GET", body } = {}) {
 692 |   const host = hostOf(url);
 693 |   if (circuitOpen(host)) {
 694 |     const err = new Error(`circuit-open:${host}`);
 695 |     err.code = "CIRCUIT_OPEN";
```
**`bets_worker.js:3452`** (matched `KELLY_FRACTION`)
```
3450 |   const kelly = (p * b - lose) / b;
3451 |   if (!Number.isFinite(kelly) || kelly <= 0) return 0;
3452 |   const scaled = kelly * CFG.KELLY_FRACTION * (confidence / 60) * 10;
3453 |   return round(clamp(scaled, 0, CFG.MAX_STAKE_UNITS), 1);
3454 | }
3455 | 
3456 | // Prediction for market/world "event" items: market prior + momentum, no team model.
```
**`sports_worker.js:122`** (matched `TIMEOUT_MS`)
```
 120 | 
 121 |   // Fetch behaviour
 122 |   TIMEOUT_MS: 9000,
 123 |   RETRIES: 2,
 124 |   RETRY_BASE_MS: 250,
 125 |   MAX_CONCURRENT: 12,
 126 |   // CATALOG_V1 §1,§9 — post-fixture allowances (invariant N3: bounded, never unbounded).
```
**`sports_worker.js:170`** (matched `MIN_EDGE`)
```
 168 | 
 169 |   // Minimum edge (probability points) before a pick is published as actionable
 170 |   MIN_EDGE: 0.022,
 171 |   // Minimum confidence to include in a feed at all
 172 |   MIN_CONFIDENCE: 18,
 173 |   // Fractional Kelly
 174 |   KELLY_FRACTION: 0.25,
```
**`sports_worker.js:691`** (matched `TIMEOUT_MS`)
```
 689 | }
 690 | 
 691 | async function safeFetch(url, { timeout = CFG.TIMEOUT_MS, headers = {}, retries = CFG.RETRIES, method = "GET", body } = {}) {
 692 |   const host = hostOf(url);
 693 |   if (circuitOpen(host)) {
 694 |     const err = new Error(`circuit-open:${host}`);
 695 |     err.code = "CIRCUIT_OPEN";
```
**`sports_worker.js:3452`** (matched `KELLY_FRACTION`)
```
3450 |   const kelly = (p * b - lose) / b;
3451 |   if (!Number.isFinite(kelly) || kelly <= 0) return 0;
3452 |   const scaled = kelly * CFG.KELLY_FRACTION * (confidence / 60) * 10;
3453 |   return round(clamp(scaled, 0, CFG.MAX_STAKE_UNITS), 1);
3454 | }
3455 | 
3456 | // Prediction for market/world "event" items: market prior + momentum, no team model.
```
**`src/lib/spec/provenance.ts:391`** (matched `KELLY_FRACTION`)
```
 389 |   MAX_PLAUSIBLE_EDGE: MAX_EDGE_GATE,
 390 |   MAX_PLAUSIBLE_EV: MAX_EV_GATE,
 391 |   KELLY_FRACTION: KELLY_HOUSE_MULTIPLIER,
 392 |   KELLY_CAP: KELLY_CAP,
 393 | } as const;
 394 | 
 395 | /**
```
## 4. System Components, Multi-Agent Topology & Upstream Feeds
### `agents_and_engines` (236 hits)
**`bets_worker.js:2035`** (matched `gemini`)
```
2033 |   realtime: { env: "REALTIME_SPORTS_KEY", source: "realtime", note: "CATALOG_V1 §2 live state" },
2034 |   sgo: { env: "SPORTSGAMEODDS_KEY", source: "sportsgameodds", note: "CATALOG_V1 §1 live odds" },
2035 |   gemini: { env: "GEMINI_API_KEY", source: "gemini", note: "CATALOG_V1 §8 explain" },
2036 |   deepseek: { env: "DEEPSEEK_API_KEY", source: "deepseek", note: "CATALOG_V1 §8 explain" },
2037 | };
2038 | let ENV = {};
2039 | const keyFor = id => {
```
**`bets_worker.js:6369`** (matched `BetsWorker`)
```
6367 | }
6368 | 
6369 | // Deterministic spread-hook, push, and sign-inversion validator exported on BetsWorker™
6370 | function isHalfPointLineTopLevel(line) {
6371 |   if (line == null || !Number.isFinite(Number(line))) return false;
6372 |   const frac = Math.abs(Math.abs(Number(line)) % 1);
6373 |   return Math.abs(frac - 0.5) < 1e-6;
```
**`patchBridge.js:311`** (matched `BetsWorker`)
```
 309 |         res.status(500).json({
 310 |           ok: false,
 311 |           error: err instanceof Error ? err.message : 'Embedded BetsWorker execution error.',
 312 |         });
 313 |       } else if (!res.writableEnded) {
 314 |         res.end();
 315 |       }
```
**`server.ts:102`** (matched `gemini`)
```
 100 | 
 101 | function parseInsightMode(raw: unknown): InsightEngineMode {
 102 |   if (raw === 'gemini' || raw === 'deepseek' || raw === 'dual') return raw;
 103 |   return 'dual';
 104 | }
 105 | 
 106 | function parseDvkMode(raw: unknown): DvkChatMode {
```
**`server.ts:107`** (matched `gemini`)
```
 105 | 
 106 | function parseDvkMode(raw: unknown): DvkChatMode {
 107 |   if (raw === 'gemini' || raw === 'deepseek' || raw === 'dual' || raw === 'worker') return raw;
 108 |   return 'dual';
 109 | }
 110 | 
 111 | function isRecord(val: unknown): val is Record<string, unknown> {
```
**`server.ts:1123`** (matched `Gemini`)
```
1121 |   });
1122 | 
1123 |   // Single-Event Deep Dive (Gemini live web grounding + DeepSeek quantitative audit)
1124 |   app.post('/api/insights/event', async (req, res) => {
1125 |     try {
1126 |       const body = isRecord(req.body) ? req.body : {};
1127 |       const item = isRecord(body.item) ? (body.item as unknown as PredictionItem) : null;
```
**`sports_worker.js:2035`** (matched `gemini`)
```
2033 |   realtime: { env: "REALTIME_SPORTS_KEY", source: "realtime", note: "CATALOG_V1 §2 live state" },
2034 |   sgo: { env: "SPORTSGAMEODDS_KEY", source: "sportsgameodds", note: "CATALOG_V1 §1 live odds" },
2035 |   gemini: { env: "GEMINI_API_KEY", source: "gemini", note: "CATALOG_V1 §8 explain" },
2036 |   deepseek: { env: "DEEPSEEK_API_KEY", source: "deepseek", note: "CATALOG_V1 §8 explain" },
2037 | };
2038 | let ENV = {};
2039 | const keyFor = id => {
```
**`sports_worker.js:6369`** (matched `BetsWorker`)
```
6367 | }
6368 | 
6369 | // Deterministic spread-hook, push, and sign-inversion validator exported on BetsWorker™
6370 | function isHalfPointLineTopLevel(line) {
6371 |   if (line == null || !Number.isFinite(Number(line))) return false;
6372 |   const frac = Math.abs(Math.abs(Number(line)) % 1);
6373 |   return Math.abs(frac - 0.5) < 1e-6;
```
**`scripts/audit_repo.py:3`** (matched `Auditor`)
```
   1 | #!/usr/bin/env python3
   2 | """
   3 | DVKbets™ / Repository Architecture, Configuration & Protocol Auditor
   4 | Zero-dependency static analysis and system readiness verifier.
   5 | 
   6 | Usage:
   7 |     python3 audit_repo.py
```
**`scripts/audit_repo.py:64`** (matched `Gemini`)
```
  62 | 
  63 | SECRET_PATTERNS = [
  64 |     ("Google / Gemini API Key (AIza)", re.compile(r"\bAIzaSy[0-9A-Za-z_-]{33}\b")),
  65 |     ("Google AI Studio Auth Key (AQ.)", re.compile(r"\bAQ\.Ab8[0-9A-Za-z_-]{30,}\b")),
  66 |     ("OpenAI / DeepSeek Style Key", re.compile(r"\bsk-[A-Za-z0-9]{24,}\b")),
  67 |     ("Private Cryptographic Key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----")),
  68 |     ("AWS Access Key ID", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
```
**`scripts/audit_repo.py:75`** (matched `Gemini`)
```
  73 | PROTOCOL_SIGNATURES: dict[str, dict[str, list[re.Pattern[str]]]] = {
  74 |     "Multi-Agent Engines": {
  75 |         "Gemini Integration": [re.compile(r"\bgemini\b|@google/genai|generativelanguage", re.I)],
  76 |         "DeepSeek Auditor": [re.compile(r"\bdeepseek\b", re.I)],
  77 |         "Worker Desk / BetsWorker": [re.compile(r"\bbetsworker\b|\bworker\s*desk\b|cloudflare|wrangler", re.I)],
  78 |         "Multi-Engine Orchestration": [re.compile(r"dual[\s_-]*agent|multi[\s_-]*agent|engine[\s_-]*select", re.I)],
  79 |     },
```
**`scripts/audit_repo.py:553`** (matched `auditor`)
```
 551 | 
 552 |     use_color = (not args.no_color) and sys.stdout.isatty()
 553 |     auditor = RepoAuditor(root=args.root, style=Style(enabled=use_color))
 554 | 
 555 |     auditor.audit_git_hygiene()
 556 |     auditor.audit_configs_and_envs()
 557 |     auditor.scan_files()
```
_... 224 additional hits included in `dvkbets_audit_payload.json`._

### `eight_domains` (105 hits)
**`bets_worker.js:19`** (matched `domains`)
```
  17 | //   GET  /                                RSS-reader style web frontend (server-renders the first
  18 | //                                         12 cards, then live-refreshes and filters client-side)
  19 | //   GET  /rss | /feed.xml | /bets.xml     Master RSS 2.0 feed (all domains)
  20 | //   GET  /feeds/:domain.xml               RSS per domain  (nfl, nba, soccer, markets, world, ...)
  21 | //   GET  /sport/:slug.xml                 RSS per league   (alias of domain feeds with a league filter)
  22 | //   GET  /json | /api/predictions         JSON feed        (?domain= &league= &minConfidence= &q=)
  23 | //   GET  /api/events                      Normalized events as JSON (no RSS wrapper)
```
**`bets_worker.js:30`** (matched `domains`)
```
  28 | //   GET  /api/search?q=                   Cross-domain search
  29 | //   GET  /api/sources                     Every upstream, its role and health
  30 | //   GET  /api/domains                     Domain + league catalog
  31 | //   GET  /api/health | /health            Liveness + per-source circuit state
  32 | //   GET  /api/status                      Rich diagnostics
  33 | //   GET  /api/stream                      Server-Sent Events (top movers every 20s)
  34 | //   GET  /opml                            OPML bundle — import every feed at once
```
**`bets_worker.js:194`** (matched `DOMAINS`)
```
 192 | // priors: ha = home advantage in Elo points; total = typical match total (for O/U edge);
 193 | // marginScale = Elo points per scoring unit; outdoor = weather matters; records = record reliability.
 194 | const DOMAINS = [
 195 |   {
 196 |     key: "nfl", label: "NFL", sport: "football", region: "US", fd: "nfl", priors: { ha: 58, total: 45.5, marginScale: 24, spreadScale: 7.5, totalScale: 7.5, outdoor: true, records: true },
 197 |     leagues: [{ slug: "nfl", name: "NFL", espn: "football/nfl", tsdb: "American Football" }],
 198 |   },
```
**`bets_worker.js:289`** (matched `DOMAINS`)
```
 287 | ];
 288 | 
 289 | const DOMAIN_BY_KEY = new Map(DOMAINS.map(d => [d.key, d]));
 290 | const ALL_LEAGUES = DOMAINS.flatMap(d => d.leagues.map(l => ({ ...l, domain: d.key })));
 291 | const LEAGUE_BY_SLUG = new Map(ALL_LEAGUES.map(l => [l.slug, l]));
 292 | const AUTO_LEAGUES = {
 293 |   soccer: ["epl", "laliga", "seriea", "bundesliga", "ligue1", "ucl", "mls", "ligamx"],
```
**`bets_worker.js:592`** (matched `domains`)
```
 590 |   requests: 0,
 591 |   // Enrichment/settlement run after fixture collection but must not starve it of
 592 |   // headroom for domains that have not collected yet: each post-fixture phase gets
 593 |   // its own sub-allowance, and the phase name is exposed for telemetry.
 594 |   phase: null, // "enrich" | "settle" | null
 595 |   phaseLeft: null, // null = no post-fixture phase active
 596 | };
```
**`bets_worker.js:4520`** (matched `DOMAINS`)
```
4518 | 
4519 | async function assemble(params = {}) {
4520 |   const domainKeys = params.domain ? [params.domain] : [...DOMAINS.map(d => d.key)];
4521 |   const targets = domainKeys.map(k => DOMAIN_BY_KEY.get(k)).filter(Boolean);
4522 | 
4523 |   const results = await Promise.allSettled(
4524 |     targets.map(d => collectDomain(d, { leagueSlug: params.league, auto: !params.domain && !params.league }))
```
**`bets_worker.js:4608`** (matched `domains`)
```
4606 | 
4607 |   rankEvents(events);
4608 |   return { items: events.slice(0, CFG.MAX_LIMIT), failedDomains, domains: domainKeys };
4609 | }
4610 | 
4611 | const FEED_CACHE_KEY = p =>
4612 |   `feed:${p.domain || "all"}:${p.league || "-"}:${p.q || "-"}:${p.minConfidence || 0}:${p.market || "-"}:${p.verdict || "-"}`;
```
**`bets_worker.js:4717`** (matched `domains`)
```
4715 |   const self = absolute(origin, opts.self || "/rss");
4716 |   const domain = opts.domain || "all";
4717 |   const title = domain === "all" ? `${CFG.SITE} — all domains` : `${CFG.SITE} — ${DOMAIN_BY_KEY.get(domain)?.label || domain}`;
4718 |   const now = new Date().toUTCString();
4719 | 
4720 |   const body = items
4721 |     .map(ev => {
```
**`bets_worker.js:4796`** (matched `DOMAINS`)
```
4794 | 
4795 | function renderOpml(origin) {
4796 |   const outlines = DOMAINS.map(d => {
4797 |     const children = d.leagues
4798 |       .map(l => `      <outline text="${esc(`${d.label} · ${l.name}`)}" title="${esc(l.name)}" type="rss" xmlUrl="${esc(absolute(origin, `/feeds/${d.key}.xml?league=${l.slug}`))}"/>`)
4799 |       .join("\n");
4800 |     return `    <outline text="${esc(d.label)}" title="${esc(d.label)}" type="rss" xmlUrl="${esc(absolute(origin, `/feeds/${d.key}.xml`))}">\n${children}\n    </outline>`;
```
**`bets_worker.js:4918`** (matched `DOMAINS`)
```
4916 | function renderPage(origin, initial = "") {
4917 |   const tabs = ['<button class="tab active" data-d="all">All</button>']
4918 |     .concat(DOMAINS.map(d => `<button class="tab" data-d="${d.key}">${esc(d.label)}</button>`))
4919 |     .join("");
4920 | 
4921 |   return `<!DOCTYPE html>
4922 | <html lang="en">
```
**`bets_worker.js:5059`** (matched `domains`)
```
5057 |   <div class="summary">
5058 |     <span id="blurb">Calibrated ensemble forecasts. Every pick carries provenance, signals and a confidence score.</span>
5059 |     <span><a href="/api/sources">provenance</a> · <a href="/api/health">health</a> · <a href="/api/domains">API</a></span>
5060 |   </div>
5061 |   <div id="list">${initial || `<div class="skel"></div><div class="skel"></div><div class="skel"></div>`}</div>
5062 | </main>
5063 | <footer class="wrap">
```
**`bets_worker.js:5312`** (matched `domains`)
```
5310 | nav a{margin-right:12px;font-size:12.5px}
5311 | </style></head><body><div class="wrap">
5312 | <nav><a href="/">← feed</a><a href="/chat">chat desk</a><a href="/api/health">health JSON</a><a href="/api/sources">sources JSON</a><a href="/api/domains">domains JSON</a></nav>
5313 | <h1>Sources &amp; provenance</h1>
5314 | <p class="lead">Every prediction names the upstreams that fed it. This page lists them, their role, tier, terms and live health.</p>
5315 | <div class="note">${esc(CFG.DISCLAIMER)} Odds feeds are public and undocumented; treat prices as indicative, not executable. Verify at the book before staking.</div>
5316 | <table><thead><tr><th>Source</th><th>What it contributes</th><th>Endpoint &amp; terms</th><th>Health</th></tr></thead><tbody>${rows}</tbody></table>
```
_... 93 additional hits included in `dvkbets_audit_payload.json`._

### `upstream_feeds` (346 hits)
**`bets_worker.js:39`** (matched `ESPN`)
```
  37 | //
  38 | // UPSTREAMS (tiered, each with its own fallback)
  39 | //   Fixtures   1. ESPN public site API            2. TheSportsDB              3. in-memory stale cache
  40 | //   Markets    1. FanDuel public sportsbook API   2. ESPN embedded odds       3. model-only (no market)
  41 | //   Context    1. ESPN news + injuries            2. Intel worker /api/search  3. cached brief
  42 | //   Weather    1. Open-Meteo                      2. wttr.in                  3. climatological prior
  43 | //   World      Intel worker /api/feeds+/api/clusters   Polymarket Gamma (real event markets)
```
**`bets_worker.js:55`** (matched `ESPN`)
```
  53 | //
  54 | // PERFORMANCE / FALLBACK SHAPE
  55 | //   Every source class degrades on its own: if ESPN is blocked theSportsDB fills fixtures, if both
  56 | //   fail stale cache serves, and if no book is reachable the pick is labelled model-only with lower
  57 | //   confidence. No single upstream failure empties a feed. /api/health shows live circuit state.
  58 | //
  59 | // DEPLOY (wrangler.toml)
```
**`bets_worker.js:71`** (matched `oddsApi`)
```
  69 | //   none mandatory. No Durable Object, Queue, KV or D1 is used by this baseline.
  70 | //   OPTIONAL secrets (invariant N9) — every one is degraded, never required:
  71 | //     ODDS_API_KEY      The Odds API, second-book quotes          (COST.oddsApi, 1 credit/req)
  72 | //     GETODDS_API_KEY   GetOdds, SGP leg pricing                  (declared, unwired)
  73 | //     PROPLINE_KEY      prop lines                                (declared, unwired)
  74 | //     REALTIME_SPORTS_KEY  live state                             (declared, unwired — WebSocket)
  75 | //     SPORTSGAMEODDS_KEY   live odds                              (declared, unwired — [CF: DO])
```
**`bets_worker.js:111`** (matched `espn`)
```
 109 |   INTEL_BASE: "https://intel.aristocles24.workers.dev",
 110 |   GOZADDY_BASE: "https://gozaddy.aristocles24.workers.dev",
 111 |   ESPN_BASE: "https://site.api.espn.com/apis/site/v2/sports",
 112 |   ESPN_CORE: "https://sports.core.api.espn.com/v2/sports",
 113 |   FD_BASE: "https://sbapi.{region}.sportsbook.fanduel.com/api",
 114 |   FD_KEY: "FhMFpcPWXMeyZxOx",
 115 |   FD_REGIONS: ["nj", "pa", "co", "il", "va"],
```
**`bets_worker.js:117`** (matched `gamma-api`)
```
 115 |   FD_REGIONS: ["nj", "pa", "co", "il", "va"],
 116 |   TSDB_BASE: "https://www.thesportsdb.com/api/v1/json/123",
 117 |   POLY_BASE: "https://gamma-api.polymarket.com",
 118 |   METEO_BASE: "https://api.open-meteo.com/v1/forecast",
 119 |   WTTR_BASE: "https://wttr.in",
 120 | 
 121 |   // Fetch behaviour
```
**`bets_worker.js:197`** (matched `espn`)
```
 195 |   {
 196 |     key: "nfl", label: "NFL", sport: "football", region: "US", fd: "nfl", priors: { ha: 58, total: 45.5, marginScale: 24, spreadScale: 7.5, totalScale: 7.5, outdoor: true, records: true },
 197 |     leagues: [{ slug: "nfl", name: "NFL", espn: "football/nfl", tsdb: "American Football" }],
 198 |   },
 199 |   {
 200 |     key: "ncaaf", label: "College Football", sport: "football", region: "US", fd: "ncaaf", priors: { ha: 62, total: 55, marginScale: 26, spreadScale: 9.0, totalScale: 9.0, outdoor: true, records: true },
 201 |     leagues: [{ slug: "ncaaf", name: "NCAA Football", espn: "football/college-football", tsdb: "American Football" }],
```
**`bets_worker.js:205`** (matched `espn`)
```
 203 |   {
 204 |     key: "nba", label: "NBA", sport: "basketball", region: "US", fd: "nba", priors: { ha: 62, total: 224, marginScale: 26, spreadScale: 7.0, totalScale: 11.0, outdoor: false, records: true },
 205 |     leagues: [{ slug: "nba", name: "NBA", espn: "basketball/nba", tsdb: "Basketball" }],
 206 |   },
 207 |   {
 208 |     key: "ncaab", label: "College Basketball", sport: "basketball", region: "US", fd: "ncaab", priors: { ha: 66, total: 143, marginScale: 28, spreadScale: 6.5, totalScale: 9.5, outdoor: false, records: true },
 209 |     leagues: [{ slug: "ncaab", name: "NCAA Men's Basketball", espn: "basketball/mens-college-basketball", tsdb: "Basketball" }],
```
**`bets_worker.js:213`** (matched `espn`)
```
 211 |   {
 212 |     key: "wnba", label: "WNBA", sport: "basketball", region: "US", priors: { ha: 60, total: 162, marginScale: 26, outdoor: false, records: true },
 213 |     leagues: [{ slug: "wnba", name: "WNBA", espn: "basketball/wnba", tsdb: "Basketball" }],
 214 |   },
 215 |   {
 216 |     key: "mlb", label: "MLB", sport: "baseball", region: "US", fd: "mlb", priors: { ha: 46, total: 8.6, marginScale: 30, spreadScale: 2.1, totalScale: 2.3, outdoor: true, records: true },
 217 |     leagues: [{ slug: "mlb", name: "MLB", espn: "baseball/mlb", tsdb: "Baseball" }],
```
**`bets_worker.js:221`** (matched `espn`)
```
 219 |   {
 220 |     key: "nhl", label: "NHL", sport: "hockey", region: "US", fd: "nhl", priors: { ha: 50, total: 6.1, marginScale: 22, spreadScale: 1.5, totalScale: 1.4, outdoor: false, records: true },
 221 |     leagues: [{ slug: "nhl", name: "NHL", espn: "hockey/nhl", tsdb: "Ice Hockey" }],
 222 |   },
 223 |   {
 224 |     key: "soccer", label: "Soccer", sport: "soccer", region: "World", priors: { ha: 60, total: 2.7, marginScale: 185, spreadScale: 1.15, totalScale: 1.1, outdoor: true, records: true },
 225 |     leagues: [
```
**`bets_worker.js:226`** (matched `espn`)
```
 224 |     key: "soccer", label: "Soccer", sport: "soccer", region: "World", priors: { ha: 60, total: 2.7, marginScale: 185, spreadScale: 1.15, totalScale: 1.1, outdoor: true, records: true },
 225 |     leagues: [
 226 |       { slug: "epl", name: "Premier League", country: "England", espn: "soccer/eng.1", tsdb: "Soccer" },
 227 |       { slug: "laliga", name: "LaLiga", country: "Spain", espn: "soccer/esp.1", tsdb: "Soccer" },
 228 |       { slug: "seriea", name: "Serie A", country: "Italy", espn: "soccer/ita.1", tsdb: "Soccer" },
 229 |       { slug: "bundesliga", name: "Bundesliga", country: "Germany", espn: "soccer/ger.1", tsdb: "Soccer" },
 230 |       { slug: "ligue1", name: "Ligue 1", country: "France", espn: "soccer/fra.1", tsdb: "Soccer" },
```
**`bets_worker.js:231`** (matched `espn`)
```
 229 |       { slug: "bundesliga", name: "Bundesliga", country: "Germany", espn: "soccer/ger.1", tsdb: "Soccer" },
 230 |       { slug: "ligue1", name: "Ligue 1", country: "France", espn: "soccer/fra.1", tsdb: "Soccer" },
 231 |       { slug: "ucl", name: "UEFA Champions League", country: "Europe", espn: "soccer/uefa.champions", tsdb: "Soccer" },
 232 |       { slug: "uel", name: "UEFA Europa League", country: "Europe", espn: "soccer/uefa.europa", tsdb: "Soccer" },
 233 |       { slug: "mls", name: "MLS", country: "USA", espn: "soccer/usa.1", tsdb: "Soccer" },
 234 |       { slug: "ligamx", name: "Liga MX", country: "Mexico", espn: "soccer/mex.1", tsdb: "Soccer" },
 235 |       { slug: "brasileirao", name: "Brazilian Série A", country: "Brazil", espn: "soccer/bra.1", tsdb: "Soccer" },
```
**`bets_worker.js:236`** (matched `espn`)
```
 234 |       { slug: "ligamx", name: "Liga MX", country: "Mexico", espn: "soccer/mex.1", tsdb: "Soccer" },
 235 |       { slug: "brasileirao", name: "Brazilian Série A", country: "Brazil", espn: "soccer/bra.1", tsdb: "Soccer" },
 236 |       { slug: "primera", name: "Argentine Primera", country: "Argentina", espn: "soccer/arg.1", tsdb: "Soccer" },
 237 |       { slug: "eredivisie", name: "Eredivisie", country: "Netherlands", espn: "soccer/ned.1", tsdb: "Soccer" },
 238 |       { slug: "primeira", name: "Primeira Liga", country: "Portugal", espn: "soccer/por.1", tsdb: "Soccer" },
 239 |       { slug: "superlig", name: "Süper Lig", country: "Türkiye", espn: "soccer/tur.1", tsdb: "Soccer" },
 240 |       { slug: "jleague", name: "J1 League", country: "Japan", espn: "soccer/jpn.1", tsdb: "Soccer" },
```
_... 334 additional hits included in `dvkbets_audit_payload.json`._

### `telemetry_status` (222 hits)
**`bets_worker.js:31`** (matched `circuit`)
```
  29 | //   GET  /api/sources                     Every upstream, its role and health
  30 | //   GET  /api/domains                     Domain + league catalog
  31 | //   GET  /api/health | /health            Liveness + per-source circuit state
  32 | //   GET  /api/status                      Rich diagnostics
  33 | //   GET  /api/stream                      Server-Sent Events (top movers every 20s)
  34 | //   GET  /opml                            OPML bundle — import every feed at once
  35 | //   GET  /sources                         Human-readable provenance page
```
**`bets_worker.js:57`** (matched `circuit`)
```
  55 | //   Every source class degrades on its own: if ESPN is blocked theSportsDB fills fixtures, if both
  56 | //   fail stale cache serves, and if no book is reachable the pick is labelled model-only with lower
  57 | //   confidence. No single upstream failure empties a feed. /api/health shows live circuit state.
  58 | //
  59 | // DEPLOY (wrangler.toml)
  60 | //   name = "bets-worker"
  61 | //   main = "bets_worker.js"
```
**`bets_worker.js:70`** (matched `degraded`)
```
  68 | // BINDINGS
  69 | //   none mandatory. No Durable Object, Queue, KV or D1 is used by this baseline.
  70 | //   OPTIONAL secrets (invariant N9) — every one is degraded, never required:
  71 | //     ODDS_API_KEY      The Odds API, second-book quotes          (COST.oddsApi, 1 credit/req)
  72 | //     GETODDS_API_KEY   GetOdds, SGP leg pricing                  (declared, unwired)
  73 | //     PROPLINE_KEY      prop lines                                (declared, unwired)
  74 | //     REALTIME_SPORTS_KEY  live state                             (declared, unwired — WebSocket)
```
**`bets_worker.js:574`** (matched `circuit`)
```
 572 | 
 573 | // ============================================================================
 574 | // CONCURRENCY + FETCH GUARD (timeout, retry, circuit breaker)
 575 | // ============================================================================
 576 | 
 577 | const CIRCUIT = new Map(); // host -> { fails, openUntil, ok, lastMs, lastCode }
 578 | let INFLIGHT = 0;
```
**`bets_worker.js:593`** (matched `telemetry`)
```
 591 |   // Enrichment/settlement run after fixture collection but must not starve it of
 592 |   // headroom for domains that have not collected yet: each post-fixture phase gets
 593 |   // its own sub-allowance, and the phase name is exposed for telemetry.
 594 |   phase: null, // "enrich" | "settle" | null
 595 |   phaseLeft: null, // null = no post-fixture phase active
 596 | };
 597 | // Requests can overlap inside one isolate, so the pool is shared per isolate and reset
```
**`bets_worker.js:632`** (matched `nominal`)
```
 630 |   // Unphased charges (fixtures, world) leave an enrichment reserve untouched, so the
 631 |   // post-fixture phases keep headroom even when every domain collects. Without this the
 632 |   // phase allowance is nominal: a drained global ceiling kills news before it starts.
 633 |   if (BUDGET.phaseLeft == null && budgetLeft() <= CFG.BUDGET_ENRICH + CFG.BUDGET_SETTLE) {
 634 |     BUDGET.exhausted = true;
 635 |     const err = new Error("budget-reserved");
 636 |     err.code = "BUDGET_EXHAUSTED";
```
**`bets_worker.js:657`** (matched `circuit`)
```
 655 | };
 656 | 
 657 | function circuit(host) {
 658 |   let c = CIRCUIT.get(host);
 659 |   if (!c) {
 660 |     c = { fails: 0, openUntil: 0, ok: null, lastMs: null, lastCode: null, calls: 0, failTotal: 0 };
 661 |     CIRCUIT.set(host, c);
```
**`bets_worker.js:665`** (matched `circuit`)
```
 663 |   return c;
 664 | }
 665 | const circuitOpen = host => (circuit(host).openUntil || 0) > Date.now();
 666 | 
 667 | function trip(host, code, immediate = false) {
 668 |   const c = circuit(host);
 669 |   c.fails += 1;
```
**`bets_worker.js:694`** (matched `circuit`)
```
 692 |   const host = hostOf(url);
 693 |   if (circuitOpen(host)) {
 694 |     const err = new Error(`circuit-open:${host}`);
 695 |     err.code = "CIRCUIT_OPEN";
 696 |     throw err;
 697 |   }
 698 |   let lastErr;
```
**`bets_worker.js:719`** (matched `circuit`)
```
 717 |         })
 718 |       );
 719 |       const c = circuit(host);
 720 |       c.lastMs = Date.now() - started;
 721 |       c.lastCode = res.status;
 722 |       c.calls += 1;
 723 |       if (res.ok) {
```
**`bets_worker.js:940`** (matched `circuit`)
```
 938 | 
 939 | // CATALOG_V1 §3 — player prop surface. Same request, same host, same cache as the
 940 | // moneyline board, so no extra subrequest and no new circuit entry (invariant N2).
 941 | // CATALOG_V1 §3 — TD market family. ATTD is verified on the live board; the
 942 | // FIRST/LAST/MULTI variants are matched by pattern so a naming tweak on FanDuel's
 943 | // side cannot silently drop the market. [unverified: exact type strings for
 944 | // FIRST/LAST/MULTI — none were present on the slate at integration time]
```
**`bets_worker.js:1391`** (matched `circuit`)
```
1389 |   const host = hostOf(CFG.INTEL_BASE);
1390 |   if (circuitOpen(host)) {
1391 |     const err = new Error(`circuit-open:${host}`);
1392 |     err.code = "CIRCUIT_OPEN";
1393 |     throw err;
1394 |   }
1395 |   let last = null;
```
_... 210 additional hits included in `dvkbets_audit_payload.json`._

## 5. Execution Protocols, Concurrency & Fault Tolerance
### `concurrency_orchestration` (97 hits)
**`bets_worker.js:702`** (matched `AbortController`)
```
 700 |     chargeSubrequest(); // CATALOG_V1 §9 — a retry is a second subrequest, not a free replay
 701 |     const started = Date.now();
 702 |     const ctrl = new AbortController();
 703 |     const timer = setTimeout(() => ctrl.abort(), timeout);
 704 |     try {
 705 |       const res = await withSlot(() =>
 706 |         fetch(url, {
```
**`bets_worker.js:1384`** (matched `Promise.race`)
```
1382 | 
1383 | function withDeadline(promise, ms, fallback) {
1384 |   return Promise.race([promise, sleep(ms).then(() => fallback)]).catch(() => fallback);
1385 | }
1386 | 
1387 | async function intelGet(path, { tries = 3, timeout = 6500 } = {}) {
1388 |   // invariant N2 — this adapter bypasses safeFetch, so it must honour the breaker itself.
```
**`bets_worker.js:1398`** (matched `AbortController`)
```
1396 |   for (let i = 0; i < tries; i++) {
1397 |     chargeSubrequest(); // invariant N3 — each retry is a subrequest
1398 |     const ctrl = new AbortController();
1399 |     const timer = setTimeout(() => ctrl.abort(), timeout);
1400 |     try {
1401 |       const res = await fetch(`${CFG.INTEL_BASE}${path}`, {
1402 |         headers: { "user-agent": CFG.UA, accept: "application/json" },
```
**`bets_worker.js:3691`** (matched `Promise.allSettled`)
```
3689 |   if (NEWS_LEAGUES.has(key)) return NEWS_LEAGUES.get(key);
3690 |   if (NEWS_LEAGUES.size >= NEWS_CAP) return Promise.resolve([]);
3691 |   const promise = Promise.allSettled([googleNews(key, `"${league.name}" ${league.domain || ""}`.trim()), skyNews(league)])
3692 |     .then(rs => rs.flatMap(r => (r.status === "fulfilled" ? r.value : [])))
3693 |     // url alone would collapse two outlets syndicating the same story; keep the
3694 |     // attribution, drop only the true duplicate.
3695 |     .then(items => items.filter((it, i) => items.findIndex(x => x.source === it.source && x.url === it.url) === i));
```
**`bets_worker.js:3808`** (matched `Promise.all`)
```
3806 |   }
3807 |   const boards = new Map();
3808 |   await Promise.all(
3809 |     leagues.map(async l => {
3810 |       const b = await fdBoardFor(l);
3811 |       if (b) boards.set(l.slug, b);
3812 |     })
```
**`bets_worker.js:3815`** (matched `Promise.all`)
```
3813 |   );
3814 | 
3815 |   const chunks = await Promise.all(leagues.map(l => fixturesForLeague(domain, l)));
3816 |   let events = mergeEvents(chunks.flat());
3817 |   for (const ev of events) {
3818 |     if (boards.has(ev.league)) matchFdBoard(ev, boards.get(ev.league));
3819 |   }
```
**`bets_worker.js:3855`** (matched `Promise.all`)
```
3853 |   };
3854 | 
3855 |   const [digest, items, clusters] = await Promise.all([
3856 |     withDeadline(soft("gozaddy:digest", CFG.TTL.world, () => gozaddyDigest(3)), 9000, []),
3857 |     withDeadline(soft("intel:top", CFG.TTL.world, () => intelFeeds(16, 24)), 12000, []),
3858 |     withDeadline(soft("intel:clusters", CFG.TTL.world, () => intelClusters(18, 20)), 12000, []),
3859 |   ]);
```
**`bets_worker.js:3993`** (matched `Promise.allSettled`)
```
3991 |   }
3992 | 
3993 |   await Promise.allSettled(tasks);
3994 |   ev.context.news = filterEventNewsWorker(ev.context.news, ev);
3995 |   ev.sources = dedupeSources(ev.sources);
3996 |   ev.headline = ev.headline || ev.context.news[0]?.headline || null;
3997 |   return ev;
```
**`bets_worker.js:4523`** (matched `Promise.allSettled`)
```
4521 |   const targets = domainKeys.map(k => DOMAIN_BY_KEY.get(k)).filter(Boolean);
4522 | 
4523 |   const results = await Promise.allSettled(
4524 |     targets.map(d => collectDomain(d, { leagueSlug: params.league, auto: !params.domain && !params.league }))
4525 |   );
4526 | 
4527 |   let events = [];
```
**`bets_worker.js:4547`** (matched `Promise.allSettled`)
```
4545 |   // once ahead of the per-fixture tasks and cap the leagues (invariant N3).
4546 |   const venueLeagues = [...new Set(toEnrich.map(e => e.league))].filter(sl => KALSHI_SERIES[sl]).slice(0, VENUE_SPORTS);
4547 |   await Promise.allSettled(
4548 |     venueLeagues.map(sl => {
4549 |       const p = kalshiBoard(sl).catch(() => new Map());
4550 |       VENUE_LEAGUES.set(sl, p);
4551 |       return p;
```
**`bets_worker.js:4557`** (matched `Promise.allSettled`)
```
4555 |   // bounded pre-pass as the free venue board (invariant N3).
4556 |   const priced = [...new Set(toEnrich.map(e => e.league))].filter(sl => ODDS_SPORTS[sl] && keyed("oddsApi")).slice(0, SECOND_BOOK_CAP);
4557 |   await Promise.allSettled(
4558 |     priced.map(sl => {
4559 |       const p = secondBookBoard(sl).catch(() => new Map());
4560 |       SECOND_BOOK_LEAGUES.set(sl, p);
4561 |       return p;
```
**`bets_worker.js:4570`** (matched `Promise.allSettled`)
```
4568 |     if (newsLeagues.size >= NEWS_CAP) break;
4569 |   }
4570 |   await Promise.allSettled([...newsLeagues.values()].map(l => newsFor(l)));
4571 |   try {
4572 |     await Promise.allSettled(toEnrich.map(enrichEvent));
4573 |   } finally {
4574 |     BUDGET.phase = null;
```
_... 85 additional hits included in `dvkbets_audit_payload.json`._

### `resilience_fallbacks` (245 hits)
**`bets_worker.js:38`** (matched `fallback`)
```
  36 | //   OPTIONS *                             CORS preflight
  37 | //
  38 | // UPSTREAMS (tiered, each with its own fallback)
  39 | //   Fixtures   1. ESPN public site API            2. TheSportsDB              3. in-memory stale cache
  40 | //   Markets    1. FanDuel public sportsbook API   2. ESPN embedded odds       3. model-only (no market)
  41 | //   Context    1. ESPN news + injuries            2. Intel worker /api/search  3. cached brief
  42 | //   Weather    1. Open-Meteo                      2. wttr.in                  3. climatological prior
```
**`bets_worker.js:76`** (matched `fallback`)
```
  74 | //     REALTIME_SPORTS_KEY  live state                             (declared, unwired — WebSocket)
  75 | //     SPORTSGAMEODDS_KEY   live odds                              (declared, unwired — [CF: DO])
  76 | //     GEMINI_API_KEY / DEEPSEEK_API_KEY  /api/explain backends    (declared, fallback order only)
  77 | //   Optional plain vars, per deployment (bets_worker.js and sports_worker.js are one file):
  78 | //     ORIGIN — canonical origin: pins every absolute link (OPML, feeds, JSON next links) and
  79 | //              overrides the inbound host, so a proxy or custom domain cannot rewrite them
  80 | //     SITE   — display name, so one source can front two products (default "Bets Engine")
```
**`bets_worker.js:574`** (matched `retry`)
```
 572 | 
 573 | // ============================================================================
 574 | // CONCURRENCY + FETCH GUARD (timeout, retry, circuit breaker)
 575 | // ============================================================================
 576 | 
 577 | const CIRCUIT = new Map(); // host -> { fails, openUntil, ok, lastMs, lastCode }
 578 | let INFLIGHT = 0;
```
**`bets_worker.js:700`** (matched `retry`)
```
 698 |   let lastErr;
 699 |   for (let attempt = 0; attempt <= retries; attempt++) {
 700 |     chargeSubrequest(); // CATALOG_V1 §9 — a retry is a second subrequest, not a free replay
 701 |     const started = Date.now();
 702 |     const ctrl = new AbortController();
 703 |     const timer = setTimeout(() => ctrl.abort(), timeout);
 704 |     try {
```
**`bets_worker.js:734`** (matched `429`)
```
 732 |         throw new Error(`http-402-billing:${host}`);
 733 |       }
 734 |       if (res.status >= 500 || res.status === 429) {
 735 |         lastErr = new Error(`http-${res.status}:${host}`);
 736 |         trip(host, res.status);
 737 |         await sleep(CFG.RETRY_BASE_MS * (attempt + 1) + Math.random() * 120);
 738 |         continue;
```
**`bets_worker.js:741`** (matched `catch (`)
```
 739 |       }
 740 |       return res;
 741 |     } catch (e) {
 742 |       lastErr = e;
 743 |       trip(host, e.name === "AbortError" ? "timeout" : "network");
 744 |       if (attempt < retries) await sleep(CFG.RETRY_BASE_MS * (attempt + 1) + Math.random() * 120);
 745 |     } finally {
```
**`bets_worker.js:771`** (matched `catch (`)
```
 769 |       if (v != null && !(Array.isArray(v) && v.length === 0)) return v;
 770 |       errors.push("empty");
 771 |     } catch (e) {
 772 |       errors.push(`${e.code || e.name || "err"}`);
 773 |     }
 774 |   }
 775 |   const err = new Error(`all-failed:${label}:${errors.join(",")}`);
```
**`bets_worker.js:836`** (matched `catch (`)
```
 834 |     await cachePut(key, value, ttl);
 835 |     return { value, cached: false, stale: false };
 836 |   } catch (e) {
 837 |     if (staleEntry?.value != null) return { value: staleEntry.value, cached: true, stale: true, error: e.message };
 838 |     throw e;
 839 |   }
 840 | }
```
**`bets_worker.js:1019`** (matched `fallback`)
```
1017 | }
1018 | 
1019 | // -------- TheSportsDB (international fixture fallback) --------
1020 | 
1021 | async function tsdbEvents(sport, dateStr) {
1022 |   const data = await fetchJson(`${CFG.TSDB_BASE}/eventsday.php?d=${enc(dateStr)}&s=${enc(sport)}`);
1023 |   return Array.isArray(data?.events) ? data.events : [];
```
**`bets_worker.js:1383`** (matched `fallback`)
```
1381 | // -------- Intel worker (world intelligence, news context) --------
1382 | 
1383 | function withDeadline(promise, ms, fallback) {
1384 |   return Promise.race([promise, sleep(ms).then(() => fallback)]).catch(() => fallback);
1385 | }
1386 | 
1387 | async function intelGet(path, { tries = 3, timeout = 6500 } = {}) {
```
**`bets_worker.js:1397`** (matched `retry`)
```
1395 |   let last = null;
1396 |   for (let i = 0; i < tries; i++) {
1397 |     chargeSubrequest(); // invariant N3 — each retry is a subrequest
1398 |     const ctrl = new AbortController();
1399 |     const timer = setTimeout(() => ctrl.abort(), timeout);
1400 |     try {
1401 |       const res = await fetch(`${CFG.INTEL_BASE}${path}`, {
```
**`bets_worker.js:1422`** (matched `429`)
```
1420 |       }
1421 |       if (res.status === 400 || res.status === 404) throw last;
1422 |       if (res.status >= 500 || res.status === 429) trip(host, res.status);
1423 |     } catch (e) {
1424 |       last = e;
1425 |       trip(host, e.name === "AbortError" ? "timeout" : e.message || "intel");
1426 |     } finally {
```
_... 233 additional hits included in `dvkbets_audit_payload.json`._

### `validation_serialization` (57 hits)
**`bets_worker.js:757`** (matched `JSON.parse`)
```
 755 |   const txt = await res.text();
 756 |   try {
 757 |     return JSON.parse(txt);
 758 |   } catch {
 759 |     throw new Error("bad-json");
 760 |   }
 761 | }
```
**`bets_worker.js:809`** (matched `JSON.parse`)
```
 807 |     if (hit) {
 808 |       const body = await hit.text();
 809 |       const value = JSON.parse(body);
 810 |       memPut(key, value, 30);
 811 |       return value;
 812 |     }
 813 |   } catch {}
```
**`bets_worker.js:2060`** (matched `JSON.parse`)
```
2058 |   let prices;
2059 |   try {
2060 |     outs = JSON.parse(market.outcomes || "[]");
2061 |     prices = (JSON.parse(market.outcomePrices || "[]") || []).map(Number);
2062 |   } catch {
2063 |     return null;
2064 |   }
```
**`bets_worker.js:5072`** (matched `JSON.parse`)
```
5070 |   var timer=null, inflight=null, list=document.getElementById("list"), last=[];
5071 | 
5072 |   try{var saved=JSON.parse(localStorage.getItem("bets.prefs")||"{}"); Object.keys(saved).forEach(function(k){if(k in S)S[k]=saved[k];});}catch(e){}
5073 |   function save(){try{localStorage.setItem("bets.prefs",JSON.stringify(S));}catch(e){}}
5074 |   function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c];});}
5075 |   function pct(v){return Math.round((v||0)*100)+"%";}
5076 |   function num(v,d){return (v==null||isNaN(v))?"—":(d!=null?Number(v).toFixed(d):String(v));}
```
**`bets_worker.js:5576`** (matched `JSON.parse`)
```
5574 |       asRss
5575 |         ? xmlResp(body, 200, { etag, "cache-control": "public, max-age=90", "x-cache": stale ? "STALE" : servedFromCache ? "HIT" : "MISS" })
5576 |         : json(JSON.parse(body), 200, { etag, "cache-control": "public, max-age=45", "x-cache": stale ? "STALE" : servedFromCache ? "HIT" : "MISS" })
5577 |   );
5578 | }
5579 | 
5580 | 
```
**`bets_worker.js:6229`** (matched `JSON.parse`)
```
6227 |     if (raw.length > 20000) return json({ ok: false, error: "body-too-large" }, 413);
6228 |     try {
6229 |       body = JSON.parse(raw || "{}");
6230 |     } catch {
6231 |       return json({ ok: false, error: "bad-json" }, 400);
6232 |     }
6233 |   }
```
**`patchBridge.js:258`** (matched `JSON.parse`)
```
 256 |       if (workerRes.ok && contentType.includes('application/json')) {
 257 |         try {
 258 |           const parsed = JSON.parse(buf.toString('utf8')) as {
 259 |             generatedAt?: string;
 260 |             count?: number;
 261 |             items?: PredictionItem[];
 262 |             item?: PredictionItem;
```
**`server.ts:82`** (matched `zod`)
```
  80 |   type TelemetryFrame,
  81 | } from './src/lib/rl/types.ts';
  82 | import { z } from 'zod';
  83 | 
  84 | /** Tool metadata with real JSON Schemas, so a client can validate before it calls. */
  85 | const LIST_TOOLS = () =>
  86 |   listToolSchema().map(({ inputSchema, ...meta }) => ({
```
**`server.ts:88`** (matched `z.object`)
```
  86 |   listToolSchema().map(({ inputSchema, ...meta }) => ({
  87 |     ...meta,
  88 |     inputSchema: z.toJSONSchema(z.object(inputSchema), { io: 'input' }),
  89 |   }));
  90 | import type { DvkChatMode } from './src/types/dvk.ts';
  91 | import type { InsightEngineMode } from './src/types/insights.ts';
  92 | import type { PredictionItem, StreamMover } from './src/types/prediction.ts';
```
**`server.ts:375`** (matched `JSON.parse`)
```
 373 |     let payload: unknown = null;
 374 |     try {
 375 |       payload = JSON.parse(text);
 376 |       if (liveTools.includes(name) && Array.isArray(payload)) {
 377 |          payload = payload.map(item => {
 378 |            if (item && item.prediction && item.prediction.confidence) {
 379 |              const audit = auditPredictionItem(item, { quoteTimestamp: new Date().toISOString() });
```
**`sports_worker.js:757`** (matched `JSON.parse`)
```
 755 |   const txt = await res.text();
 756 |   try {
 757 |     return JSON.parse(txt);
 758 |   } catch {
 759 |     throw new Error("bad-json");
 760 |   }
 761 | }
```
**`sports_worker.js:809`** (matched `JSON.parse`)
```
 807 |     if (hit) {
 808 |       const body = await hit.text();
 809 |       const value = JSON.parse(body);
 810 |       memPut(key, value, 30);
 811 |       return value;
 812 |     }
 813 |   } catch {}
```
_... 45 additional hits included in `dvkbets_audit_payload.json`._

## Automated Reliability & Intelligence Risk Register
**Summary:** `43` HIGH · `72` MEDIUM · `377` LOW

| Severity | Category | Location | Finding | Recommended Enhancement |
| :--- | :--- | :--- | :--- | :--- |
| **HIGH** | Latency & Availability | `bets_worker.js:84` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `bets_worker.js:5584` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `bets_worker.js:6345` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/analyticsCheck.ts:138` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/guardrailsCheck.ts:335` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:492` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:497` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:534` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:535` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:538` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:539` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:540` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:541` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:550` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:609` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:647` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:665` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:901` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:903` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:927` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/rlPortalCheck.ts:936` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/routeCheck.ts:126` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/routeCheck.ts:130` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `scripts/routeCheck.ts:160` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `server/betsWorkerBridge.ts:204` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `server/chatbotAgent.ts:1031` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `server/chatbotAgent.ts:2303` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `sports_worker.js:84` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `sports_worker.js:5584` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `sports_worker.js:6345` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/lib/supabaseClient.ts:188` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/lib/supabaseClient.ts:261` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/lib/supabaseClient.ts:276` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/lib/supabaseClient.ts:418` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/lib/supabaseClient.ts:442` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/lib/supabaseClient.ts:470` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/lib/supabaseClient.ts:500` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/services/dvkApi.ts:64` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/services/dvkApi.ts:101` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/services/membersRlApi.ts:52` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/services/membersRlApi.ts:89` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/services/membersRlApi.ts:107` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **HIGH** | Latency & Availability | `src/services/membersRlApi.ts:135` | Unbounded `fetch()` without AbortSignal/timeout | Enforce `AbortSignal.timeout(ms)` tied to upstream circuit breaker thresholds and `oddsLatencyMs` SLAs. |
| **MEDIUM** | Observability | `bets_worker.js:813` | Silent empty `catch {}` block | Propagate degraded state to the Upstream & Agents telemetry rail or log structured diagnostic metadata. |
| **MEDIUM** | Observability | `bets_worker.js:824` | Silent empty `catch {}` block | Propagate degraded state to the Upstream & Agents telemetry rail or log structured diagnostic metadata. |
| **MEDIUM** | Observability | `bets_worker.js:3744` | Silent empty `catch {}` block | Propagate degraded state to the Upstream & Agents telemetry rail or log structured diagnostic metadata. |
| **MEDIUM** | Execution Resilience | `bets_worker.js:3808` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `bets_worker.js:3815` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `bets_worker.js:3855` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Observability | `bets_worker.js:5072` | Silent empty `catch {}` block | Propagate degraded state to the Upstream & Agents telemetry rail or log structured diagnostic metadata. |
| **MEDIUM** | Observability | `bets_worker.js:5073` | Silent empty `catch {}` block | Propagate degraded state to the Upstream & Agents telemetry rail or log structured diagnostic metadata. |
| **MEDIUM** | LLM Output Integrity | `bets_worker.js:5576` | Unguarded `JSON.parse()` | Wrap LLM/API payloads in deterministic schema validation (e.g., Zod `safeParse` or structured `responseSchema`) to prevent runtime crashes. |
| **MEDIUM** | Observability | `bets_worker.js:5773` | Silent empty `catch {}` block | Propagate degraded state to the Upstream & Agents telemetry rail or log structured diagnostic metadata. |
| **MEDIUM** | Observability | `bets_worker.js:6255` | Silent empty `catch {}` block | Propagate degraded state to the Upstream & Agents telemetry rail or log structured diagnostic metadata. |
| **MEDIUM** | LLM Output Integrity | `scripts/analyticsCheck.ts:161` | Unguarded `JSON.parse()` | Wrap LLM/API payloads in deterministic schema validation (e.g., Zod `safeParse` or structured `responseSchema`) to prevent runtime crashes. |
| **MEDIUM** | LLM Output Integrity | `scripts/analyticsCheck.ts:165` | Unguarded `JSON.parse()` | Wrap LLM/API payloads in deterministic schema validation (e.g., Zod `safeParse` or structured `responseSchema`) to prevent runtime crashes. |
| **MEDIUM** | LLM Output Integrity | `scripts/analyticsCheck.ts:169` | Unguarded `JSON.parse()` | Wrap LLM/API payloads in deterministic schema validation (e.g., Zod `safeParse` or structured `responseSchema`) to prevent runtime crashes. |
| **MEDIUM** | Execution Resilience | `scripts/rlPortalCheck.ts:533` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `scripts/rlPortalCheck.ts:537` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | LLM Output Integrity | `scripts/routeCheck.ts:61` | Unguarded `JSON.parse()` | Wrap LLM/API payloads in deterministic schema validation (e.g., Zod `safeParse` or structured `responseSchema`) to prevent runtime crashes. |
| **MEDIUM** | Execution Resilience | `server.ts:281` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server.ts:310` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server.ts:466` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server.ts:493` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server.ts:868` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server/agentTools.ts:753` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server/billingStore.ts:111` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server/chatbotAgent.ts:1818` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server/chatbotAgent.ts:2150` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | LLM Output Integrity | `server/dvkEngine.ts:641` | Unguarded `JSON.parse()` | Wrap LLM/API payloads in deterministic schema validation (e.g., Zod `safeParse` or structured `responseSchema`) to prevent runtime crashes. |
| **MEDIUM** | Execution Resilience | `server/dvkEngine.ts:1164` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server/dvkEngine.ts:1262` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server/dvkEngine.ts:1372` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server/dvkEngine.ts:1486` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server/dvkEngine.ts:2209` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server/dvkLocalFallback.ts:912` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | Execution Resilience | `server/dvkWorkerClient.ts:207` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |
| **MEDIUM** | LLM Output Integrity | `server/eventSerializer.ts:10` | Unguarded `JSON.parse()` | Wrap LLM/API payloads in deterministic schema validation (e.g., Zod `safeParse` or structured `responseSchema`) to prevent runtime crashes. |
| **MEDIUM** | LLM Output Integrity | `server/intelligence.ts:272` | Unguarded `JSON.parse()` | Wrap LLM/API payloads in deterministic schema validation (e.g., Zod `safeParse` or structured `responseSchema`) to prevent runtime crashes. |
| **MEDIUM** | Execution Resilience | `server/intelligence.ts:631` | Fail-fast `Promise.all` in concurrent call | Evaluate `Promise.allSettled()` with per-source circuit state fallback so Dual Agent / Upstream feeds degrade gracefully. |