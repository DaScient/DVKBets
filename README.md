# Don's Vegas Killer (DVKbets™)

**Quantitative Sports & Prediction-Market Trading Desk · Walk-Forward RL & GBDT Command Center · `dvk-desk` MCP Server**

> An institutional-grade quantitative sports and event-contract platform combining deterministic pricing math (`src/lib/spec/*`), multi-provider live feeds (`bets_worker.js` + `sports_worker.js`), an 8-domain Dual-Agent Trading Desk (`MadMoneyChatbot`), a password-protected **Members-Only RL & GBDT Command Center (`/members`)**, and a 10-tool **Model Context Protocol (`dvk-desk`)** server.

*Disclaimer: Informational analytics only. DVKbets™ is not a sportsbook, exchange, or financial advisor.*

---

## 1. Platform Overview & End-to-End Architecture

DVKbets™ operates on a **zero-fabrication, deterministic-first execution model**. LLMs never perform arithmetic on odds, vig, Kelly sizing, or joint probabilities: all pricing, de-vigging, calibration shrinkage, refusal-gate auditing, and policy evaluation are executed by TypeScript kernels and verified against conformance vectors.

### Core Subsystems

1. **Deterministic Math Kernel (`src/lib/spec/*` & `server/dvkMath.ts`)**
   - Exact **Shin (1993)**, **Power**, **Multiplicative**, and **Additive** n-way de-vigging (`devigAuto` / `devigByMethod`).
   - Push-aware fractional Kelly sizing (`sizeStake`, quarter-Kelly capped at `3.0u` and `2%` bankroll, halting to `0.00u` on synthetic/stale provenance or tripped refusal gates).
   - Sport-specific scoring distributions (`src/lib/spec/sportModels.ts`: NFL key numbers, Soccer Dixon-Coles bivariate Poisson & Asian quarter-lines, NHL Skellam empty-net puck lines, MLB Negative Binomial & F5, NBA dynamic variance + OT, Combat rounds, Tennis sets).
   - Stand-alone temperature calibration, market-blended log-odds shrinkage, and post-close CLV (`deviggedClv`).
2. **Embedded Workers & Multi-Tier Feeds (`server/betsWorkerBridge.ts`, `server/multiTierFeeds.ts`)**
   - Embedded `bets_worker.js` + `sports_worker.js` runtimes alongside tiered adapters for Odds-API.io v3, The Odds API v4, SportsGameOdds v2, GetOdds v1, PinnRadar/PinnOdds, Realtime Sports API v1, PropLine API v1, dino.markets, Polymarket Gamma, Kalshi, ESPN, FanDuel, DraftKings, RSS, and Open-Meteo.
3. **8-Domain Dual-Agent Trading Desk (`MadMoneyChatbot` / `server/chatbotAgent.ts` / `server/dvkEngine.ts`)**
   - Routes queries across **Dual Agent**, **Gemini**, **DeepSeek**, and **Worker Desk** modes across the **8-Domain Bento Grid**:
     1. Cross-Book Arbitrage & Middles (with $100 integer stake splits & palp-risk flags)
     2. De-Vigged Consensus & +EV
     3. Prediction-Market & Futures Divergences (Kalshi / Polymarket vs. sportsbooks)
     4. SGP Correlation Tax Audits
     5. Live Feed Latency & Stale Line Detection (`oddsLatencyMs`)
     6. Injury Void Protection & Official League Roster Impact
     7. Jurisdictional & Regulatory Compliance (state-filtered books & college prop bans, defaulting to `USER_DEFAULT_STATE=AZ`)
     8. Bankroll Management & Unit Sizing + Read-Only Deployed RL Consensus
4. **Members-Only RL & GBDT Command Center (`/members` / `server/rl/arenaEngine.ts`)**
   - Walk-forward counterfactual learning arena where adaptive RL and top-quintile GBDT agents compete against heuristic baselines, pass non-parametric statistical gates, stamp SHA-256 provenance checkpoints, and bridge read-only post-gate signals back into the Trading Desk and MCP server.
5. **Model Context Protocol Server (`dvk-desk` / `src/mcp/tools.ts`, `src/mcp/server.ts`)**
   - Exposes 10 deterministic & read-only RL tools over stdio (`scripts/mcp.ts`) and HTTP (`/api/mcp/tools`, `/api/mcp/call`).

### Closed-Loop Quantitative Data Flow

```text
  Settled Ledger & Worker Fixtures (.data/settled-claims.json, betsWorkerBridge)
                 │
                 ▼
  Sport-Isolated Replay Buffer (NBA | NFL | MLB | SOCCER | NHL :: marketType)
    • Zero-lookahead split purge: max(train.settledTs) <= min(val.openTs)
    • Causal pendingSettlements queue: update ONLY when settledTs <= current.openTs
                 │
                 ▼
  Walk-Forward RL & GBDT Arena (server/rl/arenaEngine.ts)
    • 5 Adaptive Agents (APEX-KELLY, SENTINEL-CLV, BAYES-LIVE, CITADEL-MM, XGB-DISTILL)
    • vs. 4 BBE Heuristic Baselines (BTF-FAV, LINEX-MOMENTUM, REP-PUBLIC, MC-PRIVILEGED)
                 │
                 ▼
  Non-Parametric Promotion Gate (src/lib/rl/statsGate.ts)
    • KDE + Jarque-Bera non-normality diagnostics
    • 1-sided Wilcoxon-Mann-Whitney U-test (p < 0.05 across all baselines)
    • ECE <= 0.14 | Net Profit > 0% | Dual-class precision >= 0.45
                 │
                 ▼
  SHA-256 Provenance Checkpoint (.data/rl-checkpoints.json)
    • Parameter fingerprint + canonical src/lib/spec/provenance.ts rule refs
                 │
                 ├──► Read-Only MCP Tools (dvk_rl_deployed_policies, dvk_rl_live_signals)
                 └──► Trading Desk & MadMoneyChatbot (get_rl_deployed_policies, get_rl_live_signals,
                        DvkPickCards provenance strip + hard refusal-gate supremacy)
```

### Mermaid Diagram
```mermaid
%% DVKbets™ Repository Architecture (Zero-Cycle DAG)
flowchart TD

subgraph group_interfaces["User and tool interfaces"]
  node_web["Web app<br/>[App.tsx]"]
  node_chatui["Desk chatbot UI<br/>[MadMoneyChatbot.tsx]"]
  node_api["API services<br/>[dvkApi.ts]"]
  node_membersui["Members portal<br/>[MembersPortal.tsx]"]
  node_mcpserver["MCP server<br/>[server.ts]"]
  node_mcp["MCP tools<br/>[tools.ts]"]
end

subgraph group_desk["Trading desk"]
  node_engine["DVK engine<br/>[dvkEngine.ts]"]
  node_chatagent["Chat agent<br/>[chatbotAgent.ts]"]
  node_domain["Domain packs<br/>[domainPacks.ts]"]
  node_math["Pricing and audit math<br/>[dvkMath.ts]"]
  node_isolation["Market isolation<br/>[marketIsolation.ts]"]
  node_devig["De-vig kernel<br/>[devig.ts]"]
  node_odds["Odds math<br/>[oddsMath.ts]"]
  node_sportmodels["Sport models<br/>[sportModels.ts]"]
  node_contracts["Prediction and DVK types<br/>[prediction.ts]"]
end

subgraph group_feeds["Feeds and analysis"]
  node_prediction["Prediction quant<br/>[predictionsQuant.ts]"]
  node_feedsdata["Multi-tier feeds<br/>[multiTierFeeds.ts]"]
  node_providers["Provider adapters<br/>[providerAdapters.ts]"]
  node_workerclient["Worker client<br/>[dvkWorkerClient.ts]"]
  node_bridge["Bets worker bridge<br/>[betsWorkerBridge.ts]"]
  node_worker["Embedded bets worker<br/>[bets_worker.js]"]
  node_sportsworker["Sports worker mirror<br/>[sports_worker.js]"]
  node_grounding["Grounding circuit<br/>[groundingCircuit.ts]"]
end

subgraph group_members["Members command center"]
  node_auth["Members authentication<br/>[membersAuth.ts]"]
  node_rlslate["Live slate orchestrator<br/>[livePolicySlate.ts]"]
  node_arena["Walk-forward arena<br/>[arenaEngine.ts]"]
  node_claims["Claims source<br/>[claimsSource.ts]"]
  node_replay["Replay buffer<br/>[replayBuffer.ts]"]
  node_personas["RL personas<br/>[personas.ts]"]
  node_gbdt["GBDT agents<br/>[gbdt.ts]"]
  node_gate["Statistical promotion gate<br/>[statsGate.ts]"]
  node_rldb[("RL persistence<br/>[rlDb.ts]")]
  node_rlsignals["Live policy signals<br/>[livePolicySignals.ts]"]
end

node_user(("Desk user"))
node_provider_services{{"Sports and odds providers"}}

node_user -->|"uses"| node_web
node_web -->|"renders"| node_chatui
node_web -->|"renders portal"| node_membersui
node_chatui -->|"requests analysis"| node_api
node_api -->|"calls desk API"| node_engine
node_membersui -.->|"checks access"| node_auth

node_engine -->|"delegates chat"| node_chatagent
node_chatagent -->|"uses domain packs"| node_domain
node_engine -->|"audits picks"| node_math
node_engine -->|"fetches boards"| node_feedsdata
node_engine -->|"registers slate loader"| node_arena
node_engine -->|"reads policy signals"| node_rlsignals
node_engine -->|"scopes market"| node_isolation
node_engine -->|"checks jurisdiction"| node_prediction
node_engine -->|"uses desk types"| node_contracts

node_math -->|"de-vigs odds"| node_devig
node_math -->|"converts prices"| node_odds
node_math -->|"normalizes markets"| node_isolation
node_math -->|"uses audit types"| node_contracts
node_isolation -->|"checks probabilities"| node_devig
node_isolation -->|"selects scoring units"| node_sportmodels

node_feedsdata -->|"fetches predictions"| node_workerclient
node_feedsdata -->|"fetches provider data"| node_providers
node_feedsdata -->|"uses grounding guard"| node_grounding
node_providers -.->|"queries feeds"| node_provider_services
node_workerclient -->|"queries worker"| node_bridge
node_bridge -->|"runs embedded worker"| node_worker
node_bridge -->|"resolves viewer"| node_auth
node_worker -.->|"byte-identical mirror"| node_sportsworker

node_arena -->|"loads claims"| node_claims
node_arena -->|"ingests transitions"| node_replay
node_arena -->|"creates agents"| node_personas
node_arena -->|"trains agents"| node_gbdt
node_arena -->|"saves tuning"| node_rldb
node_arena -.->|"gates promotion"| node_gate

node_mcpserver -->|"serves tools"| node_mcp
node_mcp -->|"evaluates live slate"| node_rlslate
node_mcp -->|"reads registry"| node_rlsignals
node_mcp -->|"queries worker"| node_workerclient
node_rlslate -->|"loads audited slate"| node_engine
node_rlslate -->|"scores fixtures"| node_rlsignals

click node_web "[https://github.com/dascient/dvkbets/blob/main/src/App.tsx](https://github.com/dascient/dvkbets/blob/main/src/App.tsx)"
click node_chatui "[https://github.com/dascient/dvkbets/blob/main/src/components/MadMoneyChatbot.tsx](https://github.com/dascient/dvkbets/blob/main/src/components/MadMoneyChatbot.tsx)"
click node_api "[https://github.com/dascient/dvkbets/blob/main/src/services/dvkApi.ts](https://github.com/dascient/dvkbets/blob/main/src/services/dvkApi.ts)"
click node_engine "[https://github.com/dascient/dvkbets/blob/main/server/dvkEngine.ts](https://github.com/dascient/dvkbets/blob/main/server/dvkEngine.ts)"
click node_chatagent "[https://github.com/dascient/dvkbets/blob/main/server/chatbotAgent.ts](https://github.com/dascient/dvkbets/blob/main/server/chatbotAgent.ts)"
click node_domain "[https://github.com/dascient/dvkbets/blob/main/src/lib/desk/domainPacks.ts](https://github.com/dascient/dvkbets/blob/main/src/lib/desk/domainPacks.ts)"
click node_math "[https://github.com/dascient/dvkbets/blob/main/server/dvkMath.ts](https://github.com/dascient/dvkbets/blob/main/server/dvkMath.ts)"
click node_isolation "[https://github.com/dascient/dvkbets/blob/main/src/lib/marketIsolation.ts](https://github.com/dascient/dvkbets/blob/main/src/lib/marketIsolation.ts)"
click node_devig "[https://github.com/dascient/dvkbets/blob/main/src/lib/spec/devig.ts](https://github.com/dascient/dvkbets/blob/main/src/lib/spec/devig.ts)"
click node_odds "[https://github.com/dascient/dvkbets/blob/main/src/lib/spec/oddsMath.ts](https://github.com/dascient/dvkbets/blob/main/src/lib/spec/oddsMath.ts)"
click node_sportmodels "[https://github.com/dascient/dvkbets/blob/main/src/lib/spec/sportModels.ts](https://github.com/dascient/dvkbets/blob/main/src/lib/spec/sportModels.ts)"
click node_prediction "[https://github.com/dascient/dvkbets/blob/main/server/predictionsQuant.ts](https://github.com/dascient/dvkbets/blob/main/server/predictionsQuant.ts)"
click node_feedsdata "[https://github.com/dascient/dvkbets/blob/main/server/multiTierFeeds.ts](https://github.com/dascient/dvkbets/blob/main/server/multiTierFeeds.ts)"
click node_providers "[https://github.com/dascient/dvkbets/blob/main/server/providerAdapters.ts](https://github.com/dascient/dvkbets/blob/main/server/providerAdapters.ts)"
click node_workerclient "[https://github.com/dascient/dvkbets/blob/main/server/dvkWorkerClient.ts](https://github.com/dascient/dvkbets/blob/main/server/dvkWorkerClient.ts)"
click node_bridge "[https://github.com/dascient/dvkbets/blob/main/server/betsWorkerBridge.ts](https://github.com/dascient/dvkbets/blob/main/server/betsWorkerBridge.ts)"
click node_worker "[https://github.com/dascient/dvkbets/blob/main/bets_worker.js](https://github.com/dascient/dvkbets/blob/main/bets_worker.js)"
click node_sportsworker "[https://github.com/dascient/dvkbets/blob/main/sports_worker.js](https://github.com/dascient/dvkbets/blob/main/sports_worker.js)"
click node_membersui "[https://github.com/dascient/dvkbets/blob/main/src/components/members/MembersPortal.tsx](https://github.com/dascient/dvkbets/blob/main/src/components/members/MembersPortal.tsx)"
click node_auth "[https://github.com/dascient/dvkbets/blob/main/server/membersAuth.ts](https://github.com/dascient/dvkbets/blob/main/server/membersAuth.ts)"
click node_rlslate "[https://github.com/dascient/dvkbets/blob/main/server/rl/livePolicySlate.ts](https://github.com/dascient/dvkbets/blob/main/server/rl/livePolicySlate.ts)"
click node_arena "[https://github.com/dascient/dvkbets/blob/main/server/rl/arenaEngine.ts](https://github.com/dascient/dvkbets/blob/main/server/rl/arenaEngine.ts)"
click node_claims "[https://github.com/dascient/dvkbets/blob/main/server/rl/claimsSource.ts](https://github.com/dascient/dvkbets/blob/main/server/rl/claimsSource.ts)"
click node_replay "[https://github.com/dascient/dvkbets/blob/main/src/lib/rl/replayBuffer.ts](https://github.com/dascient/dvkbets/blob/main/src/lib/rl/replayBuffer.ts)"
click node_personas "[https://github.com/dascient/dvkbets/blob/main/src/lib/rl/personas.ts](https://github.com/dascient/dvkbets/blob/main/src/lib/rl/personas.ts)"
click node_gbdt "[https://github.com/dascient/dvkbets/blob/main/src/lib/rl/gbdt.ts](https://github.com/dascient/dvkbets/blob/main/src/lib/rl/gbdt.ts)"
click node_gate "[https://github.com/dascient/dvkbets/blob/main/src/lib/rl/statsGate.ts](https://github.com/dascient/dvkbets/blob/main/src/lib/rl/statsGate.ts)"
click node_rldb "[https://github.com/dascient/dvkbets/blob/main/server/rl/rlDb.ts](https://github.com/dascient/dvkbets/blob/main/server/rl/rlDb.ts)"
click node_mcp "[https://github.com/dascient/dvkbets/blob/main/src/mcp/tools.ts](https://github.com/dascient/dvkbets/blob/main/src/mcp/tools.ts)"
click node_mcpserver "[https://github.com/dascient/dvkbets/blob/main/src/mcp/server.ts](https://github.com/dascient/dvkbets/blob/main/src/mcp/server.ts)"
click node_rlsignals "[https://github.com/dascient/dvkbets/blob/main/server/rl/livePolicySignals.ts](https://github.com/dascient/dvkbets/blob/main/server/rl/livePolicySignals.ts)"
click node_contracts "[https://github.com/dascient/dvkbets/blob/main/src/types/prediction.ts](https://github.com/dascient/dvkbets/blob/main/src/types/prediction.ts)"
click node_grounding "[https://github.com/dascient/dvkbets/blob/main/server/groundingCircuit.ts](https://github.com/dascient/dvkbets/blob/main/server/groundingCircuit.ts)"

classDef toneNeutral fill:#f8fafc,stroke:#334155,stroke-width:1.5px,color:#0f172a
classDef toneBlue fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
classDef toneAmber fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#78350f
classDef toneMint fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
classDef toneRose fill:#ffe4e6,stroke:#e11d48,stroke-width:1.5px,color:#881337
classDef toneIndigo fill:#e0e7ff,stroke:#4f46e5,stroke-width:1.5px,color:#312e81

class node_user toneNeutral
class node_web,node_chatui,node_api,node_membersui,node_mcp,node_mcpserver toneRose
class node_engine,node_chatagent,node_domain,node_math,node_isolation,node_devig,node_odds,node_sportmodels,node_contracts toneAmber
class node_prediction,node_feedsdata,node_providers,node_workerclient,node_bridge,node_worker,node_sportsworker,node_grounding toneBlue
class node_auth,node_rlslate,node_arena,node_claims,node_replay,node_personas,node_gbdt,node_gate,node_rldb,node_rlsignals toneMint
class node_provider_services toneIndigo
```
---

## 2. Members-Only RL & GBDT Command Center (`/members`)

### Strict Sport & Market Isolation
- Policies, replay buffers, equity curves, and checkpoints are strictly partitioned per isolated sport (`NBA`, `NFL`, `MLB`, `SOCCER`, `NHL`) via `src/lib/marketIsolation.ts` and `buildIsolationPartitionKey(sport, marketType)`.
- **3-Way `1x2` Soccer Math:** Preserves `drawDecimalOdds` and models the `LAY_FADE` counter-side as fair exchange Lay-Home odds covering `Draw + Away` outcomes (`1 + (pBack / (1 - pBack)) * 0.98`) rather than collapsing onto Away-only odds, with full 3-way de-vigged CLV in `src/lib/rl/rewards.ts`.
- **Cumulative Per-Sport Slate Exposure:** Live multi-game evaluators (`getLivePolicySlateSignals`, `chatbotAgent.ts`, `dvkEngine.ts`, and `arenaEngine.evaluateLiveMarket`) accumulate `runningExposureBySport` across non-vetoed `BACK`/`LAY_FADE` allocations so inventory-aware agents (`CITADEL-MM`) and house exposure caps throttle correlated same-sport slates accurately.

### Zero-Lookahead Causality
- `extractStateAtOpen(claim, activeExposureFraction)` builds the 13-feature `RlStateVector` (`devigged_edge`, `devigged_market_prob`, `model_calibrated_prob`, `game_progress`, `remaining_time_norm`, `score_margin_norm`, `rank_velocity`, `line_steam_pts`, `crowd_fade_gap`, `epistemic_uncertainty`, `calibration_reliability`, `active_exposure_norm`, `favorite_longshot_bias`) strictly from information known at `openTs`.
- `purgeOverlappingSettlements` and `assertZeroLookaheadSplit` enforce `max(train.settledTs) <= min(validation.openTs)` so overlapping concurrent-slate settlements never leak across train/validation/OOS boundaries.
- During warm-up, walk-forward replay, and hyperparameter sweeps, `pendingSettlements` queues hold transitions until `settledTs <= t.claim.openTs` before executing `updatePolicyFromSettlement` or appending to the online GBDT buffer.

### Competing Agents (`src/lib/rl/personas.ts` & `src/lib/rl/gbdt.ts`)

| Agent ID | Class | Architecture & Decision Formulation |
| :--- | :--- | :--- |
| `APEX-KELLY` | Adaptive RL | 3-action softmax Actor-Critic (`BACK` / `LAY_FADE` / `ABSTAIN`) optimizing fractional Kelly geometric growth |
| `SENTINEL-CLV` | Adaptive RL | Contextual Policy Gradient incorporating closing-line velocity (`line_steam_pts`) and adverse-selection gating |
| `BAYES-LIVE` | Adaptive RL | Epistemic uncertainty-gated sequential RL widening abstain thresholds during noisy in-play states |
| `CITADEL-MM` | Adaptive RL | Quadratic inventory-penalized (`-λ·q²`) fade & market-making policy targeting crowded public bias |
| `XGB-DISTILL` | Regularized GBDT | Top-20% Kelly-profit trajectory distilled GBDT (`eta`, `maxDepth`, `colsampleBytree`, `gamma`), exact 2nd-order splits, chronological early stopping, F-score feature attribution, and bounded online leaf shrinkage |
| `BTF-FAV` | BBE Baseline | *BackTheFavourite* — naive favorite-chasing heuristic |
| `LINEX-MOMENTUM` | BBE Baseline | *LinearExtrapolator* — naive score-margin & rank-velocity extrapolator |
| `REP-PUBLIC` | BBE Baseline | *RepresentativeBettor* — favorite-longshot bias & public-share chaser |
| `MC-PRIVILEGED` | BBE Baseline | *Privileged-MC* — raw Monte Carlo rollout from `sportModels.ts` without adaptive RL/GBDT calibration |

### Optimization Objectives & Market Regimes

| Reward Objective ID (`RewardObjectiveId`) | Optimization Formulation (`src/lib/rl/rewards.ts`) |
| :--- | :--- |
| `LOG_WEALTH_KELLY` | `Δln(W_t) = ln(1 + f_t · r_t)` minus overbetting variance drag |
| `CLV_CALIBRATED_ACCURACY` | `CLV_t - Brier(p_t, y_t)` plus vig-cleared calibration bonus |
| `INVENTORY_RISK_SHARPE` | `f_t · r_t - λ·q_t²` minus adverse closing-line steam penalty |
| `SELECTIVE_PRECISION_EDGE` | Asymmetric false-positive penalty with uncertainty-zone `ABSTAIN` preservation |
| `TOP_QUINTILE_DISTILLATION_LOSS` | Profit-weighted logistic alignment with top-20% realized replay trajectories |

Arena runs execute across two selectable claim-ecology regimes (`ScenarioRegime`):
- **`BALANCED_ECOLOGY`**: Representative mixed pregame/in-play odds & settlement flow (`settled-claims.json` + worker graded fixtures primary; `BALANCED_ECOLOGY` corpus bootstrap fallback only when fewer than 60 real claims exist).
- **`ADVERSARIAL_STEAM_BIAS`**: Sharp late-steam and heavy favorite-longshot distortion stress test.

Every `/api/members/rl/*` response and the Command Center Top Ribbon explicitly declare data provenance (`LIVE SETTLED LOGS` vs `BOOTSTRAP CORPUS` and exact claim counts).

### Non-Parametric Statistical Promotion Gate & Cryptographic Provenance (`src/lib/rl/statsGate.ts`)
- **Distribution Diagnostics:** Gaussian Kernel Density Estimation (KDE) + Jarque-Bera test (`computePnlKde`) explicitly confirming non-normal, heavy-tailed sports-betting PnL distributions before testing.
- **Promotion Gate (`evaluatePromotionGate`):** Candidates must achieve:
  - Minimum `25` OOS transitions and `15` active non-abstain trades
  - One-sided tie-corrected **Wilcoxon-Mann-Whitney U-test** over chronological slate blocks (`aggregateSlateBlocks`, default 10-game blocks) beating **every** BBE baseline at $p < 0.05$
  - Calibration $\text{ECE} \le 0.14$
  - Positive out-of-sample net profit (`netProfitPct > 0`)
  - Dual-class precision $\ge 0.45$ across both `BACK` (`class1Back`) and `LAY`/`NO-BET` (`class0LayNoBet`, plus `class0LayOnly` when $\ge 5$ lays attempted)
- **SHA-256 Provenance (`stampPolicyProvenance`):** Promoted checkpoints compute a 64-character SHA-256 `provenanceHash` over the sport, isolation key, metrics, canonical `src/lib/spec/provenance.ts` rule refs, and full `parameterFingerprint` (RL actor/lay/abstain weight vectors + full GBDT tree structures & F-scores).

### Refusal-Gate Supremacy & Trading Desk Bridge (`server/rl/livePolicySignals.ts`)
- **Hard Refusal-Gate Supremacy:** `HARD_SAFETY_REFUSAL_GATES` (`MODEL_ONLY`, `LOW_DATA_QUALITY`, `NO_TOTAL_SIGNALS`, `SIGNAL_CONFLICT`, `PALP_OR_MODEL_OUTLIER`, `DEVIG_INVARIANT_VIOLATION`, `MODEL_SPACE_MISMATCH`, `SIGN_MISMATCH`, `LIVE_OR_EXPIRED`, `CONTEXT_FEED_DEGRADED`, `CIRCUIT_OPEN`, `MISSING_PRICE`) **always** veto every RL action (`BACK` and `LAY_FADE`) to `ABSTAIN` (`0.00u`, `VETOED_BY_GUARDRAIL` / `GUARDRAIL_VETO`).
- **Directional `BACK`-Only Pass Code Separation:** `BELOW_EDGE_THRESHOLD` and `NEGATIVE_CALIBRATED_EV` veto `rawAction.side === 'BACK'` to `ABSTAIN`, while allowing `rawAction.side === 'LAY_FADE'` (`DIVERGE_LAY_FADE`) when zero hard safety gates are tripped so deployed RL agents can fade overpriced public favorites.
- **Honest Undeployed & Shadow Reporting:** Sports without a promoted checkpoint strictly report `UNDEPLOYED` (`provenanceHash: null`, `action: null`) unless `includeShadowWhenUndeployed: true`, in which case `DvkPickCards` renders `RL SHADOW (UNVERIFIED)` in amber (`provenanceHash: null`). Deployed picks display copyable SHA-256 provenance strips on `DvkPickCards` and RL Consensus tables inside `MadMoneyChatbot`.

### Research Grounding (`docs/rl-research/`)
- `docs/rl-research/RL_Picking_Bankroll_NBA_Moneyline_Betting.pdf` — Joint discrete-continuous/discretized pick + fractional bankroll sizing and geometric wealth vs. risk-adjusted RL rewards.
- `docs/rl-research/BSML_MLB_Live_Betting.pdf` — Sequential in-play state transitions, bootstrapped/epistemic win-probability uncertainty vs. live market odds, and dynamic threshold gating.
- `docs/rl-research/rl_for_market_making_in_sports_trading.txt` — Quadratic inventory exposure penalties, adverse selection / closing-line steam awareness, and asymmetric risk-penalized market-making rewards.
- `docs/rl-research/xgboost_learning_wager_placement_inplay_betting.pdf` — Top-quintile profitable trajectory distillation, 2nd-order gradient-boosted splits with early stopping, F-score interpretability, and imbalanced dual-class precision diagnostics.

---

## 3. Complete MCP Tool Catalog (`dvk-desk`)

The `dvk-desk` MCP server exposes the exact `src/lib/spec/*` deterministic math kernel and read-only RL signals over two parity transports.

### Transports

1. **Stdio Transport (`scripts/mcp.ts`)**
   Run standalone via `npm run mcp` or configure in Claude Desktop / Cursor:
   ```json
   {
     "mcpServers": {
       "dvk-desk": {
         "command": "npx",
         "args": ["tsx", "scripts/mcp.ts"],
         "cwd": "/absolute/path/to/dvkbets",
         "env": {
           "DVK_RL_DATA_DIR": "/absolute/path/to/dvkbets/.data"
         }
       }
     }
   }
   ```
   > Pointing `DVK_RL_DATA_DIR` to the same directory used by the Express server lets the standalone stdio MCP process auto-sync promoted policies from `.data/rl-checkpoints.json` via file `mtime` checks (`syncCheckpointsIfNewerOnDisk`).

2. **HTTP Bridge (`server.ts`)**
   - `GET /api/mcp/tools` — Lists all 10 tools with Zod-derived JSON Schemas (`z.toJSONSchema(..., { io: 'input' })`).
   - `POST /api/mcp/call` — Invokes `{ "name": "<tool>", "args": { ... } }` through the identical Zod validation and `callTool` dispatcher.

### 10-Tool Reference (`src/mcp/tools.ts`)

| Tool Name | `spends` (`readOnlyHint`) | Parameters | Purpose & Guardrail Semantics |
| :--- | :--- | :--- | :--- |
| `dvk_parse_american` | `false` (`true`) | `value` (`number \| string`) | Parses US odds (`+150`, `-110`, bare `50` -> `-50`) into decimal, fractional, implied, and break-even probabilities. |
| `dvk_quote` | `false` (`true`) | `price`, `format` (`american\|decimal\|fractional`), `fairProb?`, `pushProb` (`0`) | Canonical price conversion, push-aware break-even probability, and optional per-unit EV. |
| `dvk_devig` | `false` (`true`) | `prices` (`number[]`), `method` (`auto\|multiplicative\|additive\|power\|shin`) | Strips vig across 2+ outcome prices (`auto` selects Shin 1993 on 3-way/high-vig/skewed markets); warns on single-price inputs. |
| `dvk_kelly` | `false` (`true`) | `prob`, `price`, `bankroll` (cents), `pushProb` (`0`), `provenanceTier?`, `mode` (`kelly\|flat\|fibonacci\|labouchere`), `baseUnits?`, `fibonacciStep?`, `labouchereLeg?` | Push-aware quarter-Kelly sizing capped at `3u` and `2%` bankroll in integer cents; halts to `0` on `stale_snapshot` / `parity_derived` / `model_only`. |
| `dvk_sport_distribution` | `false` (`true`) | `sportKey`, `marketType`, `side`, `line?`, `period` (`full_game`), `projectedHomeMargin?`, `projectedTotal?`, `lambdaHome?`, `lambdaAway?` | Computes exact win/loss/push/half-win/half-loss probabilities from sport-specific scoring distributions. |
| `dvk_estimate_preparation` | `false` (`true`) | `eventIds` (`string[]`), `held` (`0`), `creditPrice` (`1`), `free` (`false`) | Free pre-flight quote counting fresh vs. expired cache entries (`prepareCache`) and returning exact credit cost + required `confirm_cost`. |
| `dvk_prepare` | **`true` (`false`)** | `eventIds`, `domains?`, `confirm_cost?`, `held` (`0`), `creditPrice` (`1`), `balance?`, `free` (`false`) | **Only spending tool.** Refuses (`unconfirmed` / `mismatch`) unless `confirm_cost` covers real cost; treats `confirm_cost` as a spending cap. |
| `dvk_spec_conformance` | `false` (`true`) | *(none)* | Executes `runAllVectors()` across golden + fixture conformance suites and checks `src/lib/spec/provenance.ts` coverage. |
| `dvk_rl_deployed_policies` | `false` (`true`) | `sport?` (`ALL\|NBA\|NFL\|MLB\|SOCCER\|NHL`) | Read-only inspection of promoted RL/GBDT checkpoints, Wilcoxon p-values, ECE, top GBDT split F-scores, and 64-char SHA-256 `provenanceHash`. Zero raw weights or mutation hooks. |
| `dvk_rl_live_signals` | `false` (`true`) | `sport` (`NBA`), `eventId?`, `bankroll?`, `includeShadowWhenUndeployed` (`false`) | Read-only evaluation of live audited fixtures against promoted policies with hard refusal-gate supremacy and honest `UNDEPLOYED` / `SHADOW_UNVERIFIED` tagging. |

---

## 4. Security, Persistence & Production Operations Runbook

### Authentication & RL API Surface (`server/membersAuth.ts` & `server.ts`)
- **Auth Routes:**
  - `POST /api/members/auth/login` — Non-blocking async `crypto.scrypt` (`MAX_CONCURRENT_SCRYPT=16`) + `crypto.timingSafeEqual` against boot-memoized configured digest. Enforces per-IP (`8` attempts / `15m`) and global (`40` attempts / `15m`) rate limits (`HTTP 429`). Issues HMAC-SHA256 signed token with `12h` TTL and `HttpOnly; SameSite=Strict` cookie (`dvk_members_session`, adding `Secure` over HTTPS).
  - `POST /api/members/auth/logout` — Revokes token `jti`, persists revocation to disk, clears cookie, and immediately emits `event: unauthorized` to tear down active SSE streams.
  - `GET /api/members/auth/session` — Fast HMAC verification (<0.4 ms/check, zero per-request `scryptSync`).
- **Protected Members RL Routes (`requireMembersAuth`, `Cache-Control: no-store`):**
  - `GET /api/members/rl/state` — Loads cached or computes arena summary, provenance, sport status, and recent telemetry frames.
  - `POST /api/members/rl/simulate` — Executes walk-forward counterfactual arena simulation for `(sport, scenario, rewardObjective, agentId)`.
  - `POST /api/members/rl/tune` — Runs chronological GBDT hyperparameter grid sweep (`eta`, `maxDepth`, `colsampleBytree`, `gamma`).
  - `POST /api/members/rl/evaluate-live` — Refreshes settled ledger claims and scores live `getAuditedSlate` fixtures, streaming structured `[STATE]` / `[GUARDRAIL]` / `[DECISION]` CLI frames.
  - `POST /api/members/rl/deploy` — Enforces `evaluatePromotionGate` (`HTTP 422` if blocked unless `forceOverride: true`), stamps SHA-256 provenance, and persists checkpoint atomically.
  - `GET /api/members/rl/stream` — Authenticated Server-Sent Events (`text/event-stream`) delivering `history`, `telemetry`, `15s` keepalives, and immediate `event: unauthorized` close on expiration/revocation.
- **Fail-Closed Production Guard:** When `NODE_ENV=production` and either `DVK_MEMBERS_PASSWORD` or `DVK_MEMBERS_SESSION_SECRET` is missing, login returns `503` and all `/api/members/rl/*` routes fail closed (`503`). Dev mode logs a warning and uses an ephemeral random session secret + dev fallback password (`dvkbets-quant-dev`).

### Environment Variables (`.env.example`)

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `GEMINI_API_KEY` | Recommended | `""` | Gemini trading desk orchestration & web grounding |
| `DEEPSEEK_API_KEY` | Optional | `""` | DeepSeek calibrated edge reasoning & fallback |
| `DVK_MEMBERS_PASSWORD` | **Prod Required** | Dev fallback | Shared password for `/members` RL Command Center |
| `DVK_MEMBERS_SESSION_SECRET` | **Prod Required** | Ephemeral hex (dev) | HMAC-SHA256 signing key for `dvk_members_session` |
| `DVK_TRUST_PROXY` | Optional | `0` | Set to `1` only behind a trusted reverse proxy setting `X-Forwarded-For` |
| `DVK_RL_DATA_DIR` | Optional | `.data` | Directory for durable RL checkpoints, settled claims, and revoked JTIs |
| `USER_DEFAULT_STATE` | Optional | `AZ` | Default US state code for regulatory compliance checks |
| `PORT` | Optional | `3000` | Express server port (`0.0.0.0`) |
| `ODDS_API_KEY` / `ODDS_API_IO_KEY` | Optional | `""` | Odds-API.io v3 & The Odds API v4 |
| `SPORTSGAMEODDS_KEY` | Optional | `""` | SportsGameOdds REST API v2 |
| `GETODDS_API_KEY` / `GETODDS_KEY` | Optional | `""` | GetOdds API v1 |
| `PINNACLE_MIRROR_KEY` | Optional | `""` | PinnRadar / PinnOdds sharp closing benchmark |
| `REALTIME_SPORTS_KEY` | Optional | `""` | Realtime Sports API v1 live state & official injuries |
| `PROPLINE_KEY` | Optional | `""` | PropLine API v1 game lines & player props |
| `DINO_MARKETS_KEY` | Optional | `""` | dino.markets / Synpath Kalshi + Polymarket matched books |
| `WORKER_ORIGIN` / `WORKER_SITE` | Optional | Embedded worker | Mirror identity overrides for `bets_worker.js` |

### Durable Disk Persistence (`DVK_RL_DATA_DIR`, gitignored `.data/`)
All persistent state uses atomic temp-file-and-rename (`writeFileSync` + `renameSync`) inside `DVK_RL_DATA_DIR`:
- **`rl-checkpoints.json`** — Promoted per-sport `PolicyDeploymentRecord` entries and learned `AgentPolicyState` checkpoints (actor/lay/abstain/critic weights & GBDT trees). Auto-reloaded at boot and cross-process synced on `mtime` advance or cleared if removed.
- **`settled-claims.json`** — Settled ticket & graded worker ledger records (`LIVE SETTLED LOGS` source).
- **`rl-revoked-tokens.json`** — Active revoked session `jti` entries pruned by expiration timestamp.

### Reverse Proxy SSE Requirements
Both `/api/stream` and `/api/members/rl/stream` emit `X-Accel-Buffering: no` and `Cache-Control: no-cache, no-transform`. When deploying behind Nginx, Cloud Run, or Caddy:
- Disable proxy response buffering for `/api/stream` and `/api/members/rl/stream` (`proxy_buffering off;` / `X-Accel-Buffering: no`).
- Set upstream proxy read/idle timeouts `> 30s` (e.g., `60s`–`300s`) so `15s`–`20s` heartbeats keep the stream open without premature disconnects.

---

## 5. Development, Build & Verification Suite

### Install & Run

```bash
npm install
cp .env.example .env   # Configure keys + DVK_MEMBERS_PASSWORD / DVK_MEMBERS_SESSION_SECRET

# Development (Express + Vite middleware on port 3000)
npm run dev

# Production build & start
npm run lint
npm run build
NODE_ENV=production npm start
```

### Verification Commands

| Check | Command | Coverage |
| :--- | :--- | :--- |
| TypeScript check | `npx tsc --noEmit` *(or `npm run lint`)* | Full strict type check across client, server, and MCP modules |
| Production bundle | `npm run build` | Vite client production build (`dist/`) |
| RL Portal & Security | `npx tsx scripts/rlPortalCheck.ts` *(or `npm run check:rl`)* | Zero-lookahead split purge, 3-way `1x2` Lay-Home math, GBDT early stopping, checkpoint reload, Wilcoxon/KDE gates, auth fail-closed `503`/`401`, cookie/SSE revocation, IP spoof rate limit |
| MCP Smoke & Bridge | `npx tsx scripts/mcpCheck.ts` *(or `npm run check:mcp`)* | Stdio + HTTP `callTool` parity, `dvk_prepare` spending cap & cache TTL, `dvk_rl_*` read-only privilege isolation, hard safety vs. `BACK`-only gate separation |
| Spec Conformance | `npx tsx scripts/conformance.ts` *(or `npm run check:spec`)* | 139+ golden & fixture conformance vectors + `src/lib/spec/provenance.ts` mapping |
| Routes & Scouting | `npx tsx scripts/routeCheck.ts` *(or `npm run check:routes`)* | `/api/dvk/sources`, `/api/dvk/quote`, `/api/dvk/sources/trust`, `/api/dvk/scouting/recommend` |
| Market Isolation | `npx tsx scripts/marketIsolationCheck.ts` *(or `npm run check:isolation`)* | Canonical market typing, 3-way Shin de-vig, EV/probability coherence, zero cross-market bleed |
| Pipeline Guardrails | `npx tsx scripts/guardrailsCheck.ts` | Cross-book pairing, sharp-vs-soft grading, live lag fail-closed, injury hierarchy, AZ jurisdiction defaults |
| Audit Invariants | `npx tsx scripts/auditInvariantsCheck.ts` | Calibration shrinkage, push-aware Kelly caps, and refusal-gate invariants |
| Analytics Harness | `npx tsx scripts/analyticsCheck.ts` *(or `npm run check:analytics`)* | Calibration report, CLV ledger, movement tracking, and backtest assessment |

---

## Corporate & Contact Information

Developed and maintained by **DaScient**.

* **Support:** support@dvkbets.com
* **Legal:** legal@dvkbets.com
* **Partnerships:** affiliates@dvkbets.com

*2026 © DVKbets™ / DaScient. All rights reserved. Please gamble responsibly.*
