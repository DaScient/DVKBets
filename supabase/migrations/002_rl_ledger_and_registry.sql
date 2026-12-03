-- ============================================================================
-- DVKBets RL & GBDT Engine: Durable Decision Ledger & Policy Registry
-- Migration: 002_rl_ledger_and_registry.sql
-- ============================================================================

-- 1. RL Policy Checkpoint Registry (Versioned Ring Buffer)
CREATE TABLE IF NOT EXISTS public.rl_policy_registry (
  id bigserial PRIMARY KEY,
  sport text NOT NULL,
  agent_id text NOT NULL,
  sha256 text NOT NULL,
  state_json text NOT NULL,
  status text NOT NULL CHECK (status IN ('DEPLOYED', 'CANARY_SHADOW', 'ARCHIVED')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rl_policy_registry_sport_status
  ON public.rl_policy_registry (sport, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rl_policy_registry_sha256
  ON public.rl_policy_registry (sha256);

-- 2. Append-Only RL Decision & Propensity Ledger
CREATE TABLE IF NOT EXISTS public.rl_decision_ledger (
  id bigserial PRIMARY KEY,
  event_id text NOT NULL,
  sport text NOT NULL,
  market_type text NOT NULL,
  state_vector jsonb NOT NULL,
  action_taken text NOT NULL,
  action_probs jsonb NOT NULL,
  open_decimal_odds numeric NOT NULL,
  sharp_anchor_prob numeric NOT NULL,
  checkpoint_sha256 text NOT NULL,
  slate_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rl_decision_ledger_sport_created
  ON public.rl_decision_ledger (sport, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rl_decision_ledger_event
  ON public.rl_decision_ledger (event_id);

CREATE INDEX IF NOT EXISTS idx_rl_decision_ledger_checkpoint
  ON public.rl_decision_ledger (checkpoint_sha256);

-- 3. Durable Settled Claims Store
CREATE TABLE IF NOT EXISTS public.rl_settled_claims (
  claim_id text PRIMARY KEY,
  sport text NOT NULL,
  settled_ts bigint NOT NULL,
  record_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rl_settled_claims_sport_settled
  ON public.rl_settled_claims (sport, settled_ts DESC);

-- 4. Persistent HPO Configurations
CREATE TABLE IF NOT EXISTS public.rl_hpo_configs (
  sport text PRIMARY KEY,
  config_json jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Immutable Autonomous Governance & Rollback Audit Ledger
CREATE TABLE IF NOT EXISTS public.rl_governance_ledger (
  id bigserial PRIMARY KEY,
  sport text NOT NULL,
  event_type text NOT NULL,
  summary text NOT NULL,
  details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  provenance_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rl_governance_ledger_sport_created
  ON public.rl_governance_ledger (sport, created_at DESC);

-- 6. Fleet Autopilot & Emergency Kill-Switch State
CREATE TABLE IF NOT EXISTS public.rl_fleet_state (
  key text PRIMARY KEY,
  value_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 7. Row-Level Security (RLS) Lockdown
ALTER TABLE public.rl_policy_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rl_decision_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rl_settled_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rl_hpo_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rl_governance_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rl_fleet_state ENABLE ROW LEVEL SECURITY;

-- Revoke write/read privileges from public PostgREST anon & authenticated roles
REVOKE ALL ON public.rl_policy_registry FROM anon, authenticated;
REVOKE ALL ON public.rl_decision_ledger FROM anon, authenticated;
REVOKE ALL ON public.rl_settled_claims FROM anon, authenticated;
REVOKE ALL ON public.rl_hpo_configs FROM anon, authenticated;
REVOKE ALL ON public.rl_governance_ledger FROM anon, authenticated;
REVOKE ALL ON public.rl_fleet_state FROM anon, authenticated;

-- Service role (backend admin) retains full access
DROP POLICY IF EXISTS rl_policy_registry_service_all ON public.rl_policy_registry;
CREATE POLICY rl_policy_registry_service_all ON public.rl_policy_registry
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS rl_decision_ledger_service_all ON public.rl_decision_ledger;
CREATE POLICY rl_decision_ledger_service_all ON public.rl_decision_ledger
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS rl_settled_claims_service_all ON public.rl_settled_claims;
CREATE POLICY rl_settled_claims_service_all ON public.rl_settled_claims
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS rl_hpo_configs_service_all ON public.rl_hpo_configs;
CREATE POLICY rl_hpo_configs_service_all ON public.rl_hpo_configs
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS rl_governance_ledger_service_all ON public.rl_governance_ledger;
CREATE POLICY rl_governance_ledger_service_all ON public.rl_governance_ledger
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS rl_fleet_state_service_all ON public.rl_fleet_state;
CREATE POLICY rl_fleet_state_service_all ON public.rl_fleet_state
  FOR ALL TO service_role USING (true) WITH CHECK (true);
