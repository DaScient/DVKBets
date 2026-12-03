import { ArrowLeft, LayoutDashboard, ListFilter, LogOut, ShieldCheck, Terminal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ADAPTIVE_AGENTS } from '../../lib/rl/personas';
import {
  RL_SPORT_KEYS,
  type AdaptiveAgentId,
  type ArenaSimulationSummary,
  type FleetAutopilotStatus,
  type GovernanceAuditLogEntry,
  type RewardObjectiveId,
  type RlSportKey,
  type ScenarioRegime,
  type TelemetryFrame,
} from '../../lib/rl/types';
import {
  checkMembersSession,
  fetchFleetAutopilot,
  fetchRlState,
  isMembersUnauthorizedError,
  logoutMembersSession,
  setFleetEmergencyKillSwitch,
  subscribeMembersRlStream,
  toggleFleetAutopilot,
  triggerGovernanceArbitration,
} from '../../services/membersRlApi';
import { ClaimsAuditInspector } from './ClaimsAuditInspector';
import { FleetAutopilotView } from './FleetAutopilotView';
import { MembersAuthGate } from './MembersAuthGate';
import { RlExecutionCanvas } from './RlExecutionCanvas';
import { RlLiveCliTerminal } from './RlLiveCliTerminal';

interface MembersPortalProps {
  onExitPortal: () => void;
}

export function MembersPortal({ onExitPortal }: MembersPortalProps) {
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [usingDevFallback, setUsingDevFallback] = useState(false);

  const [sport, setSport] = useState<RlSportKey>('NBA');
  const [scenario] = useState<ScenarioRegime>('BALANCED_ECOLOGY');
  const [rewardObjective] = useState<RewardObjectiveId>('LOG_WEALTH_KELLY');
  const [selectedAgentId, setSelectedAgentId] = useState<AdaptiveAgentId>('XGB-DISTILL');

  const [summary, setSummary] = useState<ArenaSimulationSummary | null>(null);
  const [autopilotStatus, setAutopilotStatus] = useState<FleetAutopilotStatus | null>(null);
  const [auditLogs, setAuditLogs] = useState<GovernanceAuditLogEntry[]>([]);
  const [logs, setLogs] = useState<TelemetryFrame[]>([]);
  const [streamStatus, setStreamStatus] = useState<'connected' | 'reconnecting' | 'unauthorized'>('reconnecting');

  const [loadingState, setLoadingState] = useState(false);
  const [governanceRunning, setGovernanceRunning] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'AUTOPILOT' | 'INSPECTOR' | 'TERMINAL'>('AUTOPILOT');

  useEffect(() => {
    let active = true;
    void checkMembersSession()
      .then((res) => {
        if (!active) return;
        setAuthenticated(Boolean(res.authenticated));
        setUsingDevFallback(Boolean(res.usingDevFallback));
      })
      .catch(() => {
        if (active) setAuthenticated(false);
      })
      .finally(() => {
        if (active) setCheckingAuth(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const loadCurrentState = useCallback(async () => {
    if (!authenticated) return;
    setLoadingState(true);
    setLoadError(null);
    try {
      const data = await fetchRlState({
        sport,
        scenario,
        reward: rewardObjective,
        agent: selectedAgentId,
      });
      setSummary(data.summary);
      if (data.autopilot) {
        setAutopilotStatus(data.autopilot);
      }
      if (data.recentAuditLogs?.length) {
        setAuditLogs(data.recentAuditLogs);
      }
      if (data.recentLogs?.length) {
        setLogs(data.recentLogs);
      }
    } catch (err) {
      if (isMembersUnauthorizedError(err)) {
        setAuthenticated(false);
      } else {
        setLoadError(err instanceof Error ? err.message : 'Failed to load command center state.');
      }
    } finally {
      setLoadingState(false);
    }
  }, [authenticated, rewardObjective, scenario, selectedAgentId, sport]);

  useEffect(() => {
    if (authenticated) {
      void loadCurrentState();
    }
  }, [authenticated, loadCurrentState]);

  useEffect(() => {
    if (!authenticated) return;
    const unsubscribe = subscribeMembersRlStream({
      onHistory: (frames) => {
        setLogs(frames.slice(-120));
      },
      onFrame: (frame) => {
        setLogs((prev) => [...prev.slice(-119), frame]);
      },
      onStatus: (st) => {
        setStreamStatus(st);
        if (st === 'unauthorized') {
          setAuthenticated(false);
        }
      },
    });
    return unsubscribe;
  }, [authenticated]);

  const handleToggleAutopilot = async (armed: boolean) => {
    try {
      const res = await toggleFleetAutopilot(armed);
      setAutopilotStatus(res.status);
    } catch (err) {
      if (isMembersUnauthorizedError(err)) {
        setAuthenticated(false);
      } else {
        setLoadError(err instanceof Error ? err.message : 'Failed to toggle autopilot.');
      }
    }
  };

  const handleToggleKillSwitch = async (targetSport: RlSportKey | 'ALL', active: boolean, reason?: string) => {
    try {
      const res = await setFleetEmergencyKillSwitch(targetSport, active, reason);
      setAutopilotStatus(res.status);
      const autoData = await fetchFleetAutopilot().catch(() => null);
      if (autoData?.recentAuditLogs) {
        setAuditLogs(autoData.recentAuditLogs);
      }
    } catch (err) {
      if (isMembersUnauthorizedError(err)) {
        setAuthenticated(false);
      } else {
        setLoadError(err instanceof Error ? err.message : 'Failed to set emergency kill-switch.');
      }
    }
  };

  const handleRunGovernanceCycle = async (targetSport: RlSportKey) => {
    setGovernanceRunning(true);
    setLoadError(null);
    try {
      const res = await triggerGovernanceArbitration({
        sport: targetSport,
        agentId: selectedAgentId,
        rewardObjective,
      });
      setAutopilotStatus(res.status);
      const autoData = await fetchFleetAutopilot().catch(() => null);
      if (autoData?.recentAuditLogs) {
        setAuditLogs(autoData.recentAuditLogs);
      }
    } catch (err) {
      if (isMembersUnauthorizedError(err)) {
        setAuthenticated(false);
      } else {
        setLoadError(err instanceof Error ? err.message : 'Governance arbiter evaluation failed.');
      }
    } finally {
      setGovernanceRunning(false);
    }
  };

  const handleLogout = async () => {
    await logoutMembersSession();
    setAuthenticated(false);
    setSummary(null);
    setLogs([]);
  };

  const selectedAgent = useMemo(
    () => summary?.agents.find((a) => a.agentId === selectedAgentId) ?? null,
    [summary, selectedAgentId],
  );

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-[#06080D] text-zinc-400 flex items-center justify-center font-mono text-xs selection:bg-[#B8FF01] selection:text-[#06080D]">
        Verifying cryptographic session…
      </div>
    );
  }

  if (!authenticated) {
    return (
      <MembersAuthGate
        usingDevFallback={usingDevFallback}
        onAuthenticated={() => setAuthenticated(true)}
        onBackToDesk={onExitPortal}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#06080D] text-[#F4F6FA] flex flex-col selection:bg-[#B8FF01] selection:text-[#06080D]">
      {/* Top Telemetry Header Bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#06080D]/90 backdrop-blur-md">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={onExitPortal}
              className="min-h-[36px] inline-flex items-center gap-1.5 text-xs font-mono text-zinc-400 hover:text-white whitespace-nowrap shrink-0 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>DESK</span>
            </button>
            <div className="h-4 w-px bg-white/[0.08]" />
            <div className="flex items-center gap-2.5 truncate">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="font-display text-sm font-bold tracking-tight text-white whitespace-nowrap">
                DVKbets<sup className="text-[#B8FF01] ml-0.5 text-[10px]">™</sup> RL Fleet Autopilot
              </span>
              <span className="hidden lg:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-[11px] font-mono font-semibold whitespace-nowrap shrink-0">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                ZERO-TOUCH GOVERNANCE ARBITER
              </span>
              {summary?.provenance && (
                <span
                  title={summary.provenance.detail}
                  className={`hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-mono tabular-nums whitespace-nowrap shrink-0 ${
                    summary.provenance.sourceBadge === 'LIVE SETTLED LOGS'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                  }`}
                >
                  <span>{summary.provenance.sourceBadge}</span>
                  <span className="text-zinc-400">·</span>
                  <span>{summary.provenance.totalClaims} CLAIMS</span>
                </span>
              )}
            </div>
          </div>

          {/* Sport Isolation Partition Tabs */}
          <nav aria-label="Sport isolation partitions" className="flex items-center gap-1 overflow-x-auto no-scrollbar">
            {RL_SPORT_KEYS.map((s) => {
              const active = sport === s;
              return (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSport(s)}
                  className={`min-h-[36px] px-3 rounded-xl text-xs font-mono whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] font-bold shadow-[0_0_20px_rgba(184,255,1,0.18)]'
                      : 'text-zinc-400 hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  {s}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={() => void handleLogout()}
            className="min-h-[36px] px-3 inline-flex items-center gap-1.5 bg-[#0E131F] border border-white/15 hover:border-white/30 rounded-xl text-xs font-mono text-zinc-300 hover:text-white whitespace-nowrap shrink-0 transition-colors"
          >
            <LogOut className="w-3 h-3" />
            <span>Lock</span>
          </button>
        </div>
      </header>

      {/* Sub-ribbon: View Navigation Tabs & Candidate Architecture */}
      <div className="border-b border-white/[0.08] bg-[#06080D]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('AUTOPILOT')}
              className={`min-h-[34px] px-3.5 inline-flex items-center gap-1.5 rounded-xl text-xs font-mono transition-colors ${
                activeTab === 'AUTOPILOT'
                  ? 'bg-white text-[#06080D] font-bold'
                  : 'text-zinc-400 hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <LayoutDashboard className="w-3.5 h-3.5" />
              <span>Fleet Autopilot</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('INSPECTOR')}
              className={`min-h-[34px] px-3.5 inline-flex items-center gap-1.5 rounded-xl text-xs font-mono transition-colors ${
                activeTab === 'INSPECTOR'
                  ? 'bg-white text-[#06080D] font-bold'
                  : 'text-zinc-400 hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <ListFilter className="w-3.5 h-3.5" />
              <span>Claims Inspector</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('TERMINAL')}
              className={`min-h-[34px] px-3.5 inline-flex items-center gap-1.5 rounded-xl text-xs font-mono transition-colors ${
                activeTab === 'TERMINAL'
                  ? 'bg-white text-[#06080D] font-bold'
                  : 'text-zinc-400 hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <Terminal className="w-3.5 h-3.5" />
              <span>Live Terminal</span>
            </button>
          </div>

          {/* Model Switcher for deep inspection */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {ADAPTIVE_AGENTS.map((ag) => {
              const active = selectedAgentId === ag.id;
              return (
                <button
                  key={ag.id}
                  type="button"
                  onClick={() => setSelectedAgentId(ag.id)}
                  title={ag.architecture}
                  className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-mono whitespace-nowrap shrink-0 border transition-colors ${
                    active
                      ? 'border-[#B8FF01]/50 bg-[#B8FF01]/10 text-[#B8FF01] font-semibold'
                      : 'border-white/[0.08] bg-[#0E131F] text-zinc-400 hover:text-white hover:border-white/20'
                  }`}
                >
                  {ag.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Main Autonomous Observability Viewport */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {loadError && (
          <div className="p-3 bg-amber-500/10 border border-amber-500/40 rounded-lg text-xs font-mono text-amber-200">
            {loadError}
          </div>
        )}

        {loadingState && !summary ? (
          <div className="p-12 text-center text-xs font-mono text-zinc-400">
            Initializing autonomous {sport} fleet telemetry &amp; CUSUM drift monitors…
          </div>
        ) : (
          <>
            {activeTab === 'AUTOPILOT' && (
              <>
                <FleetAutopilotView
                  status={autopilotStatus}
                  activeSport={sport}
                  auditLogs={auditLogs}
                  governanceRunning={governanceRunning}
                  onSelectSport={setSport}
                  onToggleAutopilot={handleToggleAutopilot}
                  onToggleKillSwitch={handleToggleKillSwitch}
                  onRunGovernanceCycle={handleRunGovernanceCycle}
                />

                {summary && (
                  <RlExecutionCanvas
                    agent={selectedAgent}
                    latestAudit={summary.auditRows[0] ?? null}
                  />
                )}
              </>
            )}

            {activeTab === 'INSPECTOR' && summary && (
              <ClaimsAuditInspector
                rows={summary.auditRows}
                agentId={selectedAgentId}
              />
            )}

            {activeTab === 'TERMINAL' && (
              <RlLiveCliTerminal
                logs={logs}
                streamStatus={streamStatus}
                evaluatingLive={governanceRunning}
                activeSport={sport}
                activeAgentId={selectedAgentId}
                onEvaluateLive={() => void handleRunGovernanceCycle(sport)}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
