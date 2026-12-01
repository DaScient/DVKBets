# AGENTS.md — Don's Vegas Killer (DVKbets™) Engineering Context

## 1. Project Overview & Architecture
DVKbets™ (operated by DaScient) is a conversational quantitative sports and prediction-market trading desk paired with source-verified market Intelligence Reports.
- **Frontend:** React 19 + Vite SPA (`vite.config.ts`, `src/App.tsx`, `index.html`). **This is NOT Next.js.**
- **Backend:** Standalone Express + TypeScript server (`server.ts`) with embedded workers (`bets_worker.js`, `sports_worker.js`).
- **Auth & Credit Ledger:** Supabase Auth + Postgres (`@supabase/supabase-js`, `supabase/migrations/001_billing_credit_ledger.sql`, `server/supabaseAdmin.ts`, `server/billingStore.ts`) plus `DVK_MEMBERS_PASSWORD` operator bypass (`server/membersAuth.ts`).
- **Payments:** Stripe Embedded Page Checkout (`ui_mode: 'embedded_page'`), Customer Portal, and raw-body Webhooks (`server/billingRoutes.ts`, `scripts/provisionStripeCatalog.ts`).
- **Quant & AI Core:** Deterministic `BetsWorker™` math, Gemini + DeepSeek synthesis (`server/chatbotAgent.ts`, `server/intelligence.ts`), GBDT + RL Arena (`server/rl/*`, `src/lib/rl/*`), and MCP tools (`src/mcp/*`).

---

## 2. Frozen Core Modules (Ask Before Touching)
Do NOT modify, refactor, or alter behavior in these files unless explicitly instructed by the user:
- **Pipelines & Feeds:** `server/multiTierFeeds.ts`, `server/providerAdapters.ts`, `server/pregameGroundingFallback.ts`, `server/teamMatching.ts`, `bets_worker.js`, `sports_worker.js`
- **Agentic & Grounding Systems:** `server/chatbotAgent.ts`, `server/agentTools.ts`, `server/betsWorkerBridge.ts`, `server/dvkEngine.ts`, `server/groundingCircuit.ts`, `src/mcp/*`
- **Quant, Spec & Auditing:** `server/predictionsQuant.ts`, `server/dvkMath.ts`, `server/intelligence.ts`, `src/lib/spec/*`, `src/lib/marketIsolation.ts`, `src/lib/scouting/*`
- **Reinforcement Learning Lab:** `server/rl/*`, `src/lib/rl/*`

---

## 3. Security, Billing & Entitlement Invariants
- **Environment & Secret Hygiene:**
  - Never print, log, or commit `.env` secrets.
  - Client uses `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_...`), and `VITE_STRIPE_PUBLISHABLE_KEY`.
  - Server exclusively uses `SUPABASE_SECRET_KEY` (`sb_secret_...`), `STRIPE_SECRET_KEY`, and `STRIPE_WEBHOOK_SECRET` (never `VITE_`-prefixed).
- **Conviction Tiers (0–100 Integer, Zero Dead Zone):**
  - `0–79` (`< 80`): **Clubhouse** (`$5/wk` recurring subscription).
  - `80–89`: **Sharp** (`$50` 1-credit / `$125` 3-pack) — deducts `1 sharp_credit`.
  - `90–100` (`>= 90`): **Apex** (`$99` 1-credit / `$249` 3-pack) — deducts `1 apex_credit`.
- **Server-Side Redaction Only (`server/entitlements.ts`):**
  - Never rely on CSS blur/hiding for locked releases. Strip target side/selection, line, Kelly sizing, and `whyReport` prose on the server before JSON serialization.
  - `POST /api/releases/:id/unlock` MUST resolve authoritative conviction server-side and fail closed (`404`/`503`) if unresolved—never trust client-supplied `convictionIndex`.
- **Stripe Webhook & Idempotency Rules (`server.ts` & `server/billingRoutes.ts`):**
  - Keep `/api/billing/webhook` with `express.raw({ type: 'application/json' })` mounted strictly **above** `express.json()` in `server.ts`.
  - Maintain the shared canonical idempotency key `checkout_session:${session.id}` across `checkout.session.completed` and `GET /api/billing/session-status`.
  - Release claimed webhook event IDs in the `catch` block before returning HTTP `500` so Stripe retries succeed after transient errors.
  - Restrict the `+1 sharp_credit` welcome bonus to a user's first paid `$5` Clubhouse charge verified via unique `card.fingerprint` (`grant_welcome_sharp_credit` with `pg_advisory_xact_lock`).
- **Supabase RLS & RPC Lockdown:**
  - Keep RLS enabled on `profiles`, `credit_transactions`, `unlocked_releases`, and `stripe_webhook_events` with `INSERT, UPDATE, DELETE` revoked from `anon` and `authenticated`.
  - Keep `EXECUTE` revoked from `PUBLIC, anon, authenticated` on all `SECURITY DEFINER` ledger RPCs (`grant_welcome_sharp_credit`, `apply_stripe_credit_purchase`, `unlock_release_atomic`).
- **Operator Bypass:** Preserve `DVK_MEMBERS_PASSWORD` in `server/membersAuth.ts` for internal testing and `npm run check:rl`.

---

## 4. Brand, UI & Stripe Compliance Rules
- **Dual-Surface Design System:**
  - *Splash & Checkout (`SplashPricingView.tsx`, `PaymentModal.tsx`):* Obsidian dark surfaces (`#06080D` / `#0E131F`), Electric Volt (`#B8FF01`) for Sharp (`80–89`), Molten Gold (`#FFB800`) for Apex (`90+`), `Space Grotesk` (700 display) + `JetBrains Mono` (`tabular-nums`).
  - *Trading Desk & Audit Views:* Daylight-first Institutional Terminal — Stone 50 (`#FAFAF9`), Pure White (`#FFFFFF`), Stone 950 (`#0C0A09`), Stone 200 borders (`#E7E5E4`), Emerald (`#047857` / `#059669`) for active telemetry/CTAs, `Bricolage Grotesque` + `DM Sans` + `IBM Plex Mono` (`tabular-nums`).
- **Strict Stripe & Regulatory Language:**
  - Zero tout or gambling win-rate slang (`"hit rate"`, `"lock"`, `"guaranteed"`, `"free money"`, `"need a hit"`).
  - Always use `DVK Conviction Index`, `Calibration Accuracy`, `Research Credit`, and `Intelligence Report`.
  - Retain the mandatory disclaimer on all pricing, checkout, and footer surfaces: *"Informational analytics only (not a sportsbook or financial advice)."*

---

## 5. Required Verification Commands
Before marking any code change complete, run and pass:

    npm run build
    npm run check:routes
    npm run check:spec
    npm run check:isolation
    npm run check:rl
    npx tsx scripts/guardrailsCheck.ts
    npx tsx scripts/auditInvariantsCheck.ts
