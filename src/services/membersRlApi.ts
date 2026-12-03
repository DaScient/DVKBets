import type {
  AdaptiveAgentId,
  ArenaSimulationSummary,
  DataProvenanceSummary,
  FleetAutopilotStatus,
  GovernanceAuditLogEntry,
  PolicyDeploymentRecord,
  RewardObjectiveId,
  RlSportKey,
  ScenarioRegime,
  TelemetryFrame,
} from '../lib/rl/types';

// Stored strictly in JS memory only (never localStorage or sessionStorage)
let inMemoryToken: string | null = null;

export class MembersUnauthorizedError extends Error {
  constructor(message = 'Session expired or unauthorized.') {
    super(message);
    this.name = 'MembersUnauthorizedError';
  }
}

export function isMembersUnauthorizedError(err: unknown): boolean {
  if (err instanceof MembersUnauthorizedError) return true;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return msg.includes('unauthorized') || msg.includes('401');
  }
  return false;
}

export function clearInMemoryMembersToken(): void {
  inMemoryToken = null;
}

export function hasInMemoryMembersToken(): boolean {
  return Boolean(inMemoryToken);
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (inMemoryToken) {
    headers.Authorization = `Bearer ${inMemoryToken}`;
  }
  return headers;
}

async function fetchMembersJson<T extends { ok?: boolean; error?: string }>(
  url: string,
  init: RequestInit,
  fallbackError: string,
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: buildAuthHeaders({
      Accept: 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    }),
  });

  if (res.status === 401 || res.status === 503) {
    inMemoryToken = null;
    let errMsg = res.status === 401 ? 'Unauthorized: members session expired.' : 'Members auth unconfigured.';
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) errMsg = body.error;
    } catch {
      // Ignore non-JSON error body
    }
    throw new MembersUnauthorizedError(errMsg);
  }

  const data = (await res.json()) as T;
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `${fallbackError} (HTTP ${res.status})`);
  }
  return data;
}

export interface MembersSessionStatus {
  ok: boolean;
  authenticated: boolean;
  expiresAt?: number;
  usingDevFallback?: boolean;
  error?: string;
}

export async function checkMembersSession(): Promise<MembersSessionStatus> {
  const res = await fetch('/api/members/auth/session', {
    method: 'GET',
    credentials: 'include',
    headers: buildAuthHeaders({ Accept: 'application/json' }),
  });
  const data = (await res.json()) as MembersSessionStatus;
  if (!data.authenticated) {
    inMemoryToken = null;
  }
  return data;
}

export async function loginMembersSession(password: string): Promise<{
  ok: boolean;
  authenticated: boolean;
  expiresAt?: number;
  error?: string;
}> {
  const res = await fetch('/api/members/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ password }),
  });
  const data = (await res.json()) as {
    ok: boolean;
    authenticated?: boolean;
    token?: string;
    expiresAt?: number;
    error?: string;
  };
  if (res.ok && data.ok && data.token) {
    inMemoryToken = data.token;
    return { ok: true, authenticated: true, expiresAt: data.expiresAt };
  }
  inMemoryToken = null;
  return {
    ok: false,
    authenticated: false,
    error: data.error || `Authentication rejected (HTTP ${res.status}).`,
  };
}

export async function logoutMembersSession(): Promise<void> {
  const headers = buildAuthHeaders({ Accept: 'application/json' });
  inMemoryToken = null;
  await fetch('/api/members/auth/logout', {
    method: 'POST',
    credentials: 'include',
    headers,
  }).catch(() => {});
}

export interface RlStateResponse {
  ok: boolean;
  summary: ArenaSimulationSummary;
  provenance: DataProvenanceSummary;
  sportsStatus: Record<RlSportKey, { deployedPolicy: PolicyDeploymentRecord | null }>;
  recentLogs: TelemetryFrame[];
  autopilot?: FleetAutopilotStatus;
  recentAuditLogs?: GovernanceAuditLogEntry[];
  error?: string;
}

export async function fetchFleetAutopilot(): Promise<{
  ok: boolean;
  status: FleetAutopilotStatus;
  recentAuditLogs: GovernanceAuditLogEntry[];
}> {
  return fetchMembersJson<{
    ok: boolean;
    status: FleetAutopilotStatus;
    recentAuditLogs: GovernanceAuditLogEntry[];
  }>('/api/members/rl/autopilot', { method: 'GET' }, 'Failed to fetch fleet autopilot status');
}

export async function toggleFleetAutopilot(enabled: boolean): Promise<{
  ok: boolean;
  status: FleetAutopilotStatus;
}> {
  return fetchMembersJson<{ ok: boolean; status: FleetAutopilotStatus }>(
    '/api/members/rl/autopilot/toggle',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    },
    'Failed to toggle autopilot mode',
  );
}

export async function setFleetEmergencyKillSwitch(
  sport: RlSportKey | 'ALL',
  active: boolean,
  reason?: string,
): Promise<{
  ok: boolean;
  status: FleetAutopilotStatus;
}> {
  return fetchMembersJson<{ ok: boolean; status: FleetAutopilotStatus }>(
    '/api/members/rl/kill-switch',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sport, active, reason }),
    },
    'Failed to set emergency kill-switch',
  );
}

export async function triggerGovernanceArbitration(params: {
  sport: RlSportKey;
  agentId?: AdaptiveAgentId;
  rewardObjective?: RewardObjectiveId;
  forceOverride?: boolean;
}): Promise<{
  ok: boolean;
  result: any;
  status: FleetAutopilotStatus;
}> {
  return fetchMembersJson<{ ok: boolean; result: any; status: FleetAutopilotStatus }>(
    '/api/members/rl/governance/evaluate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Governance arbitration evaluation failed',
  );
}

export async function fetchRlState(params: {
  sport: RlSportKey;
  scenario: ScenarioRegime;
  reward: RewardObjectiveId;
  agent: AdaptiveAgentId;
}): Promise<RlStateResponse> {
  const qs = new URLSearchParams({
    sport: params.sport,
    scenario: params.scenario,
    reward: params.reward,
    agent: params.agent,
  });
  return fetchMembersJson<RlStateResponse>(
    `/api/members/rl/state?${qs.toString()}`,
    { method: 'GET' },
    'Failed to load RL state',
  );
}

export async function runRlSimulation(params: {
  sport: RlSportKey;
  scenario: ScenarioRegime;
  rewardObjective: RewardObjectiveId;
  agentId: AdaptiveAgentId;
  runSweep?: boolean;
}): Promise<RlStateResponse> {
  return fetchMembersJson<RlStateResponse>(
    '/api/members/rl/simulate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Simulation failed',
  );
}

export async function runRlHyperparamTune(params: {
  sport: RlSportKey;
  scenario: ScenarioRegime;
  rewardObjective: RewardObjectiveId;
  agentId: AdaptiveAgentId;
}): Promise<RlStateResponse> {
  return fetchMembersJson<RlStateResponse>(
    '/api/members/rl/tune',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Tuning sweep failed',
  );
}

export async function evaluateLiveSlateRl(params: {
  sport: RlSportKey;
  agentId: AdaptiveAgentId;
  rewardObjective: RewardObjectiveId;
}): Promise<{ ok: boolean; evaluatedCount: number; recentLogs: TelemetryFrame[]; error?: string }> {
  return fetchMembersJson<{ ok: boolean; evaluatedCount: number; recentLogs: TelemetryFrame[]; error?: string }>(
    '/api/members/rl/evaluate-live',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Live evaluation failed',
  );
}

export async function deployRlPolicy(params: {
  sport: RlSportKey;
  scenario: ScenarioRegime;
  rewardObjective: RewardObjectiveId;
  agentId: AdaptiveAgentId;
}): Promise<{
  ok: boolean;
  deployedPolicy?: PolicyDeploymentRecord;
  sportsStatus?: Record<RlSportKey, { deployedPolicy: PolicyDeploymentRecord | null }>;
  recentLogs?: TelemetryFrame[];
  error?: string;
}> {
  return fetchMembersJson<{
    ok: boolean;
    deployedPolicy?: PolicyDeploymentRecord;
    sportsStatus?: Record<RlSportKey, { deployedPolicy: PolicyDeploymentRecord | null }>;
    recentLogs?: TelemetryFrame[];
    error?: string;
  }>(
    '/api/members/rl/deploy',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Policy deployment rejected',
  );
}

/**
 * Authenticated SSE telemetry subscriber using fetch ReadableStream so Bearer auth
 * and HttpOnly cookies both work reliably inside embedded iframes.
 */
export function subscribeMembersRlStream(callbacks: {
  onHistory: (frames: TelemetryFrame[]) => void;
  onFrame: (frame: TelemetryFrame) => void;
  onStatus: (status: 'connected' | 'reconnecting' | 'unauthorized') => void;
}): () => void {
  let aborted = false;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = async () => {
    if (aborted) return;
    controller = new AbortController();
    try {
      const res = await fetch('/api/members/rl/stream', {
        method: 'GET',
        credentials: 'include',
        headers: buildAuthHeaders({ Accept: 'text/event-stream' }),
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 503) {
        inMemoryToken = null;
        callbacks.onStatus('unauthorized');
        return;
      }
      if (!res.ok || !res.body) {
        throw new Error(`SSE HTTP ${res.status}`);
      }

      callbacks.onStatus('connected');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        let splitIdx = buffer.indexOf('\n\n');
        while (splitIdx !== -1) {
          const block = buffer.slice(0, splitIdx);
          buffer = buffer.slice(splitIdx + 2);
          splitIdx = buffer.indexOf('\n\n');

          if (!block.trim() || block.startsWith(':')) continue;
          let eventType = 'message';
          const dataLines: string[] = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) eventType = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (eventType === 'unauthorized') {
            inMemoryToken = null;
            aborted = true;
            callbacks.onStatus('unauthorized');
            void reader.cancel().catch(() => {});
            return;
          }
          if (dataLines.length === 0) continue;
          try {
            const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
            if (eventType === 'history' && Array.isArray(parsed.frames)) {
              callbacks.onHistory(parsed.frames as TelemetryFrame[]);
            } else if (eventType === 'telemetry') {
              callbacks.onFrame(parsed as unknown as TelemetryFrame);
            }
          } catch {
            // Ignore malformed SSE event chunks
          }
        }
      }
    } catch {
      if (!aborted) {
        callbacks.onStatus('reconnecting');
      }
    }

    if (!aborted) {
      retryTimer = setTimeout(() => {
        void connect();
      }, 3000);
    }
  };

  void connect();

  return () => {
    aborted = true;
    if (retryTimer) clearTimeout(retryTimer);
    controller?.abort();
  };
}
