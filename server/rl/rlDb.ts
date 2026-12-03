import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { getSupabaseAdmin } from '../supabaseAdmin.ts';
import type {
  RlSportKey,
  ClaimRecord,
  AdaptiveAgentId,
  GovernanceAuditLogEntry,
  GovernanceEventType,
} from '../../src/lib/rl/types.ts';
import type { AgentPolicyState } from '../../src/lib/rl/personas.ts';

function getDbDir(): string {
  return path.resolve(process.env.DVK_RL_DATA_DIR?.trim() || path.join(process.cwd(), '.data'));
}

function getDbPath(): string {
  const dir = getDbDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, 'rl-state.db');
}

let dbInstance: Database.Database | null = null;
let currentDbPath: string | null = null;

export function getRlDb(): Database.Database {
  const targetPath = getDbPath();
  if (!dbInstance || currentDbPath !== targetPath) {
    if (dbInstance) {
      try {
        dbInstance.close();
      } catch {
        // ignore close error
      }
    }
    dbInstance = new Database(targetPath);
    currentDbPath = targetPath;
    dbInstance.pragma('journal_mode = WAL');
    dbInstance.pragma('synchronous = NORMAL');

    dbInstance.exec(`
      CREATE TABLE IF NOT EXISTS rl_policy_registry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sport TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        state_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_rl_policy_registry_sport_status
        ON rl_policy_registry (sport, status, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_rl_policy_registry_sha256
        ON rl_policy_registry (sha256);

      CREATE TABLE IF NOT EXISTS rl_decision_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL,
        sport TEXT NOT NULL,
        market_type TEXT NOT NULL,
        state_vector TEXT NOT NULL,
        action_taken TEXT NOT NULL,
        action_probs TEXT NOT NULL,
        open_decimal_odds REAL NOT NULL,
        sharp_anchor_prob REAL NOT NULL,
        checkpoint_sha256 TEXT NOT NULL,
        slate_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_rl_decision_ledger_sport_created
        ON rl_decision_ledger (sport, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_rl_decision_ledger_event
        ON rl_decision_ledger (event_id);

      CREATE TABLE IF NOT EXISTS rl_settled_claims (
        claim_id TEXT PRIMARY KEY,
        sport TEXT NOT NULL,
        settled_ts INTEGER NOT NULL,
        record_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_rl_settled_claims_sport_settled
        ON rl_settled_claims (sport, settled_ts DESC);

      CREATE TABLE IF NOT EXISTS rl_hpo_configs (
        sport TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rl_governance_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sport TEXT NOT NULL,
        event_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        details_json TEXT NOT NULL,
        provenance_hash TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_rl_governance_ledger_sport_created
        ON rl_governance_ledger (sport, created_at DESC);

      CREATE TABLE IF NOT EXISTS rl_fleet_state (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Auto-seed from JSON files if SQLite tables are empty on initialization
    tryAutoSeedFromJson(dbInstance, getDbDir());
  }
  return dbInstance;
}

function tryAutoSeedFromJson(db: Database.Database, dir: string): void {
  try {
    // 1. Seed settled claims if empty
    const claimsCountRow = db.prepare('SELECT COUNT(*) as cnt FROM rl_settled_claims').get() as { cnt: number };
    if (claimsCountRow && claimsCountRow.cnt === 0) {
      const claimsJsonPath = path.join(dir, 'settled-claims.json');
      if (fs.existsSync(claimsJsonPath)) {
        const raw = fs.readFileSync(claimsJsonPath, 'utf8');
        const parsed = JSON.parse(raw);
        const claims: ClaimRecord[] = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.claims)
            ? parsed.claims
            : [];
        if (claims.length > 0) {
          const stmt = db.prepare('INSERT OR REPLACE INTO rl_settled_claims (claim_id, sport, settled_ts, record_json) VALUES (?, ?, ?, ?)');
          db.transaction(() => {
            for (const c of claims) {
              if (c && c.claimId && c.sport) {
                stmt.run(c.claimId, c.sport, c.settledTs ?? c.openTs ?? 0, JSON.stringify(c));
              }
            }
          })();
        }
      }
    }

    // 2. Seed policy registry if empty
    const registryCountRow = db.prepare('SELECT COUNT(*) as cnt FROM rl_policy_registry').get() as { cnt: number };
    if (registryCountRow && registryCountRow.cnt === 0) {
      const checkpointsJsonPath = path.join(dir, 'rl-checkpoints.json');
      if (fs.existsSync(checkpointsJsonPath)) {
        const raw = fs.readFileSync(checkpointsJsonPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed?.deployedPolicies && typeof parsed.deployedPolicies === 'object') {
          const insertStmt = db.prepare(
            'INSERT INTO rl_policy_registry (sport, agent_id, sha256, state_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
          );
          db.transaction(() => {
            for (const [sport, rec] of Object.entries(parsed.deployedPolicies)) {
              if (rec && typeof rec === 'object' && (rec as any).provenanceHash && (rec as any).agentId) {
                const learnedState = parsed?.learnedPolicies?.[`${sport}::${(rec as any).agentId}`] ?? {
                  agentId: (rec as any).agentId,
                  sport,
                  actorWeights: [],
                };
                insertStmt.run(
                  sport,
                  (rec as any).agentId,
                  (rec as any).provenanceHash,
                  JSON.stringify(learnedState),
                  'DEPLOYED',
                  Date.now()
                );
              }
            }
          })();
        }
      }
    }
  } catch {
    // Non-blocking auto-seed failure
  }
}

/**
 * Saves a policy checkpoint with 5-slot rollback ring buffer maintenance and Supabase sync.
 */
export function savePolicyCheckpoint(
  sport: RlSportKey,
  agentId: string,
  sha256: string,
  state: AgentPolicyState,
  status: 'DEPLOYED' | 'CANARY_SHADOW' | 'ARCHIVED'
): void {
  const db = getRlDb();
  
  if (status === 'DEPLOYED' || status === 'CANARY_SHADOW') {
    db.prepare("UPDATE rl_policy_registry SET status = 'ARCHIVED' WHERE sport = ? AND status = ?")
      .run(sport, status);
  }

  const now = Date.now();
  db.prepare(
    'INSERT INTO rl_policy_registry (sport, agent_id, sha256, state_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(sport, agentId, sha256, JSON.stringify(state), status, now);

  // Maintain 5-slot rollback ring buffer for ARCHIVED status per sport
  const toDelete = db.prepare(
    "SELECT id FROM rl_policy_registry WHERE sport = ? AND status = 'ARCHIVED' ORDER BY created_at DESC LIMIT -1 OFFSET 5"
  ).all(sport) as { id: number }[];

  if (toDelete.length > 0) {
    const delStmt = db.prepare('DELETE FROM rl_policy_registry WHERE id = ?');
    db.transaction(() => {
      for (const row of toDelete) delStmt.run(row.id);
    })();
  }

  // Dual-persistence: Supabase Postgres
  const admin = getSupabaseAdmin();
  if (admin) {
    void admin
      .from('rl_policy_registry')
      .insert({
        sport,
        agent_id: agentId,
        sha256,
        state_json: JSON.stringify(state),
        status,
        created_at: new Date(now).toISOString(),
      })
      .then();
  }
}

/**
 * Retrieves the currently deployed active policy for a sport.
 */
export function getActivePolicy(sport: RlSportKey): { sha256: string; agentId: string; state: AgentPolicyState } | null {
  const db = getRlDb();
  const row = db
    .prepare(
      "SELECT sha256, agent_id, state_json FROM rl_policy_registry WHERE sport = ? AND status = 'DEPLOYED' ORDER BY created_at DESC LIMIT 1"
    )
    .get(sport) as { sha256: string; agent_id: string; state_json: string } | undefined;

  if (!row) return null;
  return {
    sha256: row.sha256,
    agentId: row.agent_id,
    state: JSON.parse(row.state_json) as AgentPolicyState,
  };
}

/**
 * Retrieves the 5-slot versioned rollback ring of archived checkpoints for a sport.
 */
export function getPolicyRollbackRing(
  sport: RlSportKey,
  limit = 5
): Array<{ id: number; agentId: string; sha256: string; status: string; createdAt: number }> {
  const db = getRlDb();
  const rows = db
    .prepare(
      'SELECT id, agent_id, sha256, status, created_at FROM rl_policy_registry WHERE sport = ? ORDER BY created_at DESC LIMIT ?'
    )
    .all(sport, limit) as Array<{ id: number; agent_id: string; sha256: string; status: string; created_at: number }>;

  return rows.map((r) => ({
    id: r.id,
    agentId: r.agent_id,
    sha256: r.sha256,
    status: r.status,
    createdAt: r.created_at,
  }));
}

/**
 * Rollback policy to a prior checkpoint sha256 or the immediately preceding archived entry.
 */
export function rollbackPolicy(
  sport: RlSportKey,
  targetSha256?: string
): { ok: boolean; rolledBackTo?: string; error?: string } {
  const db = getRlDb();

  let targetRow: { id: number; sha256: string; agent_id: string; state_json: string } | undefined;
  if (targetSha256) {
    targetRow = db
      .prepare('SELECT id, sha256, agent_id, state_json FROM rl_policy_registry WHERE sport = ? AND sha256 = ?')
      .get(sport, targetSha256) as any;
  } else {
    targetRow = db
      .prepare(
        "SELECT id, sha256, agent_id, state_json FROM rl_policy_registry WHERE sport = ? AND status = 'ARCHIVED' ORDER BY created_at DESC LIMIT 1"
      )
      .get(sport) as any;
  }

  if (!targetRow) {
    return { ok: false, error: `No valid rollback target checkpoint found for ${sport}` };
  }

  db.transaction(() => {
    db.prepare("UPDATE rl_policy_registry SET status = 'ARCHIVED' WHERE sport = ? AND status = 'DEPLOYED'").run(sport);
    db.prepare("UPDATE rl_policy_registry SET status = 'DEPLOYED' WHERE id = ?").run(targetRow.id);
  })();

  const admin = getSupabaseAdmin();
  if (admin) {
    void admin
      .from('rl_policy_registry')
      .update({ status: 'ARCHIVED' })
      .eq('sport', sport)
      .eq('status', 'DEPLOYED')
      .then(() => {
        void admin.from('rl_policy_registry').update({ status: 'DEPLOYED' }).eq('sha256', targetRow.sha256).then();
      });
  }

  return { ok: true, rolledBackTo: targetRow.sha256 };
}

export interface DecisionLogRecord {
  eventId: string;
  sport: RlSportKey;
  marketType: string;
  stateVector: number[];
  actionTaken: string;
  actionProbs: Record<string, number>;
  openDecimalOdds: number;
  sharpAnchorProb: number;
  checkpointSha256: string;
  slateId: string;
}

/**
 * Appends an evaluated action decision and full propensity distribution to the ledger.
 */
export function logDecision(decision: DecisionLogRecord): void {
  const db = getRlDb();
  const createdAt = Date.now();
  db.prepare(
    'INSERT INTO rl_decision_ledger (event_id, sport, market_type, state_vector, action_taken, action_probs, open_decimal_odds, sharp_anchor_prob, checkpoint_sha256, slate_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    decision.eventId,
    decision.sport,
    decision.marketType,
    JSON.stringify(decision.stateVector),
    decision.actionTaken,
    JSON.stringify(decision.actionProbs),
    decision.openDecimalOdds,
    decision.sharpAnchorProb,
    decision.checkpointSha256,
    decision.slateId,
    createdAt
  );

  const admin = getSupabaseAdmin();
  if (admin) {
    void admin
      .from('rl_decision_ledger')
      .insert({
        event_id: decision.eventId,
        sport: decision.sport,
        market_type: decision.marketType,
        state_vector: decision.stateVector,
        action_taken: decision.actionTaken,
        action_probs: decision.actionProbs,
        open_decimal_odds: decision.openDecimalOdds,
        sharp_anchor_prob: decision.sharpAnchorProb,
        checkpoint_sha256: decision.checkpointSha256,
        slate_id: decision.slateId,
        created_at: new Date(createdAt).toISOString(),
      })
      .then();
  }
}

/**
 * Retrieves the most recent decisions from the ledger for drift detection and counterfactual evaluation.
 */
export function getRecentDecisions(limit = 100, sport?: RlSportKey): DecisionLogRecord[] {
  const db = getRlDb();
  let query = 'SELECT event_id, sport, market_type, state_vector, action_taken, action_probs, open_decimal_odds, sharp_anchor_prob, checkpoint_sha256, slate_id FROM rl_decision_ledger';
  const params: any[] = [];
  if (sport) {
    query += ' WHERE sport = ?';
    params.push(sport);
  }
  query += ' ORDER BY created_at DESC LIMIT ?';
  params.push(limit);

  const rows = db.prepare(query).all(...params) as any[];
  return rows.map((r) => ({
    eventId: r.event_id,
    sport: r.sport as RlSportKey,
    marketType: r.market_type,
    stateVector: JSON.parse(r.state_vector) as number[],
    actionTaken: r.action_taken,
    actionProbs: JSON.parse(r.action_probs) as Record<string, number>,
    openDecimalOdds: r.open_decimal_odds,
    sharpAnchorProb: r.sharp_anchor_prob,
    checkpointSha256: r.checkpoint_sha256,
    slateId: r.slate_id,
  }));
}

/**
 * Persists settled claim outcomes to the SQLite WAL store and Supabase.
 */
export function saveSettledClaims(claims: ClaimRecord[]): void {
  if (!claims || claims.length === 0) return;
  const db = getRlDb();
  const stmt = db.prepare(
    'INSERT OR REPLACE INTO rl_settled_claims (claim_id, sport, settled_ts, record_json) VALUES (?, ?, ?, ?)'
  );

  db.transaction(() => {
    for (const c of claims) {
      stmt.run(c.claimId, c.sport, c.settledTs ?? c.openTs ?? 0, JSON.stringify(c));
    }
  })();

  const admin = getSupabaseAdmin();
  if (admin) {
    const rows = claims.map((c) => ({
      claim_id: c.claimId,
      sport: c.sport,
      settled_ts: c.settledTs ?? c.openTs ?? 0,
      record_json: c,
      created_at: new Date().toISOString(),
    }));
    for (let i = 0; i < rows.length; i += 50) {
      void admin.from('rl_settled_claims').upsert(rows.slice(i, i + 50)).then();
    }
  }
}

/**
 * Loads settled claims from SQLite WAL store.
 */
export function loadSettledClaims(sport?: RlSportKey): ClaimRecord[] {
  const db = getRlDb();
  let query = 'SELECT record_json FROM rl_settled_claims';
  const params: any[] = [];
  if (sport) {
    query += ' WHERE sport = ?';
    params.push(sport);
  }
  query += ' ORDER BY settled_ts ASC';
  const rows = db.prepare(query).all(...params) as any[];
  return rows.map((r) => JSON.parse(r.record_json) as ClaimRecord);
}

/**
 * Persists winning hyperparameter configuration for XGB-DISTILL.
 */
export function saveTunedHpoConfig(sport: RlSportKey, config: Record<string, any>): void {
  const db = getRlDb();
  const now = Date.now();
  db.prepare(
    'INSERT OR REPLACE INTO rl_hpo_configs (sport, config_json, updated_at) VALUES (?, ?, ?)'
  ).run(sport, JSON.stringify(config), now);

  const admin = getSupabaseAdmin();
  if (admin) {
    void admin
      .from('rl_hpo_configs')
      .upsert({
        sport,
        config_json: config,
        updated_at: new Date(now).toISOString(),
      })
      .then();
  }
}

/**
 * Retrieves the winning tuned hyperparameter configuration for a sport.
 */
export function loadTunedHpoConfig(sport: RlSportKey): Record<string, any> | null {
  const db = getRlDb();
  const row = db.prepare('SELECT config_json FROM rl_hpo_configs WHERE sport = ?').get(sport) as
    | { config_json: string }
    | undefined;

  if (!row) return null;
  try {
    return JSON.parse(row.config_json);
  } catch {
    return null;
  }
}

/**
 * Retrieves the currently shadowing canary policy for a sport.
 */
export function getCanaryPolicy(sport: RlSportKey): { sha256: string; agentId: string; state: AgentPolicyState } | null {
  const db = getRlDb();
  const row = db
    .prepare(
      "SELECT sha256, agent_id, state_json FROM rl_policy_registry WHERE sport = ? AND status = 'CANARY_SHADOW' ORDER BY created_at DESC LIMIT 1"
    )
    .get(sport) as { sha256: string; agent_id: string; state_json: string } | undefined;

  if (!row) return null;
  return {
    sha256: row.sha256,
    agentId: row.agent_id,
    state: JSON.parse(row.state_json) as AgentPolicyState,
  };
}

/**
 * Appends a governance event (auto-promotion, rollback, canary eval, kill-switch, anomaly audit) to the ledger.
 */
export function saveGovernanceLog(entry: {
  sport: RlSportKey;
  eventType: GovernanceEventType;
  summary: string;
  details: Record<string, unknown>;
  provenanceHash?: string | null;
}): GovernanceAuditLogEntry {
  const db = getRlDb();
  const createdAt = Date.now();
  const result = db.prepare(
    'INSERT INTO rl_governance_ledger (sport, event_type, summary, details_json, provenance_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(
    entry.sport,
    entry.eventType,
    entry.summary,
    JSON.stringify(entry.details),
    entry.provenanceHash ?? null,
    createdAt
  );

  const sb = getSupabaseAdmin();
  if (sb) {
    sb.from('rl_governance_ledger')
      .insert({
        sport: entry.sport,
        event_type: entry.eventType,
        summary: entry.summary,
        details_json: entry.details,
        provenance_hash: entry.provenanceHash ?? null,
        created_at: new Date(createdAt).toISOString(),
      })
      .then(() => {}, () => {});
  }

  return {
    id: `gov_${result.lastInsertRowid}`,
    sport: entry.sport,
    eventType: entry.eventType,
    summary: entry.summary,
    details: entry.details,
    createdAt: new Date(createdAt).toISOString(),
    provenanceHash: entry.provenanceHash ?? null,
  };
}

/**
 * Retrieves the most recent governance events from the ledger.
 */
export function getRecentGovernanceLogs(limit = 50, sport?: RlSportKey): GovernanceAuditLogEntry[] {
  const db = getRlDb();
  let query = 'SELECT id, sport, event_type, summary, details_json, provenance_hash, created_at FROM rl_governance_ledger';
  const params: any[] = [];
  if (sport) {
    query += ' WHERE sport = ?';
    params.push(sport);
  }
  query += ' ORDER BY created_at DESC LIMIT ?';
  params.push(limit);

  const rows = db.prepare(query).all(...params) as any[];
  return rows.map((r) => ({
    id: `gov_${r.id}`,
    sport: r.sport as RlSportKey,
    eventType: r.event_type as GovernanceEventType,
    summary: r.summary,
    details: JSON.parse(r.details_json || '{}') as Record<string, unknown>,
    createdAt: new Date(r.created_at).toISOString(),
    provenanceHash: r.provenance_hash ?? null,
  }));
}

export interface FleetAutopilotPersistentState {
  autopilotArmed: boolean;
  killSwitch: {
    active: boolean;
    activatedAt: string | null;
    reason: string | null;
    activatedBy: string | null;
  };
  sportsKillSwitch: Partial<Record<RlSportKey, {
    active: boolean;
    activatedAt: string | null;
    reason: string | null;
  }>>;
  lastGovernanceCycleAt: string | null;
}

const DEFAULT_FLEET_STATE: FleetAutopilotPersistentState = {
  autopilotArmed: true,
  killSwitch: {
    active: false,
    activatedAt: null,
    reason: null,
    activatedBy: null,
  },
  sportsKillSwitch: {},
  lastGovernanceCycleAt: null,
};

/**
 * Retrieves durable fleet autopilot & emergency kill-switch state.
 */
export function getFleetAutopilotState(): FleetAutopilotPersistentState {
  const db = getRlDb();
  const row = db.prepare("SELECT value_json FROM rl_fleet_state WHERE key = 'autopilot_state'").get() as
    | { value_json: string }
    | undefined;

  if (!row) return { ...DEFAULT_FLEET_STATE };
  try {
    return { ...DEFAULT_FLEET_STATE, ...JSON.parse(row.value_json) };
  } catch {
    return { ...DEFAULT_FLEET_STATE };
  }
}

/**
 * Persists updated fleet autopilot & emergency kill-switch state.
 */
export function saveFleetAutopilotState(
  updates: Partial<FleetAutopilotPersistentState>
): FleetAutopilotPersistentState {
  const db = getRlDb();
  const current = getFleetAutopilotState();
  const merged: FleetAutopilotPersistentState = {
    ...current,
    ...updates,
    killSwitch: updates.killSwitch ? { ...current.killSwitch, ...updates.killSwitch } : current.killSwitch,
    sportsKillSwitch: updates.sportsKillSwitch ? { ...current.sportsKillSwitch, ...updates.sportsKillSwitch } : current.sportsKillSwitch,
  };
  const now = Date.now();
  db.prepare(
    'INSERT OR REPLACE INTO rl_fleet_state (key, value_json, updated_at) VALUES (?, ?, ?)'
  ).run('autopilot_state', JSON.stringify(merged), now);

  const sb = getSupabaseAdmin();
  if (sb) {
    sb.from('rl_fleet_state')
      .upsert(
        {
          key: 'autopilot_state',
          value_json: merged,
          updated_at: new Date(now).toISOString(),
        },
        { onConflict: 'key' }
      )
      .then(() => {}, () => {});
  }

  return merged;
}

