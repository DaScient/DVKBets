import { ArrowLeft, LogOut, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ADAPTIVE_AGENTS } from '../../lib/rl/personas';
import {
  RL_SPORT_KEYS,
  type AdaptiveAgentId,
  type ArenaSimulationSummary,
  type RewardObjectiveId,
  type RlSportKey,
  type ScenarioRegime,
  type TelemetryFrame,
} from '../../lib/rl/types';
import {
  checkMembersSession,
  deployRlPolicy,
  evaluateLiveSlateRl,
  fetchRlState,
  isMembersUnauthorizedError,
  logoutMembersSession,
  runRlHyperparamTune,
  runRlSimulation,
  subscribeMembersRlStream,
} from '../../services/membersRlApi';
import { ClaimsAuditInspector } from './ClaimsAuditInspector';
import { MembersAuthGate } from './MembersAuthGate';
import { RewardArenaPanel } from './RewardArenaPanel';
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
  const [scenario, setScenario] = useState<ScenarioRegime>('BALANCED_ECOLOGY');
  const [rewardObjective, setRewardObjective] = useState<RewardObjectiveId>('LOG_WEALTH_KELLY');
  const [selectedAgentId, setSelectedAgentId] = useState<AdaptiveAgentId>('XGB-DISTILL');

  const [summary, setSummary] = useState<ArenaSimulationSummary | null>(null);
  const [logs, setLogs] = useState<TelemetryFrame[]>([]);
  const [streamStatus, setStreamStatus] = useState<'connected' | 'reconnecting' | 'unauthorized'>('reconnecting');

  const [loadingState, setLoadingState] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [tuning, setTuning] = useState(false);
  const [evaluatingLive, setEvaluatingLive] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [deployError, setDeployError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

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
    void loadCurrentState();
  }, [loadCurrentState]);

  useEffect(() => {
    if (!authenticated) return;
    const unsubscribe = subscribeMembersRlStream({
      onHistory: (frames) => {
        if (frames.length > 0) setLogs(frames);
      },
      onFrame: (frame) => {
        setLogs((prev) => [...prev.slice(-199), frame]);
      },
      onStatus: (status) => {
        setStreamStatus(status);
        if (status === 'unauthorized') {
          setAuthenticated(false);
        }
      },
    });
    return unsubscribe;
  }, [authenticated]);

  const handleSimulate = async () => {
    setSimulating(true);
    setDeployError(null);
    try {
      const data = await runRlSimulation({
        sport,
        scenario,
        rewardObjective,
        agentId: selectedAgentId,
      });
      setSummary(data.summary);
      setLogs(data.recentLogs);
    } catch (err) {
      if (isMembersUnauthorizedError(err)) {
        setAuthenticated(false);
      } else {
        setLoadError(err instanceof Error ? err.message : 'Simulation failed.');
      }
    } finally {
      setSimulating(false);
    }
  };

  const handleTune = async () => {
    setTuning(true);
    setDeployError(null);
    try {
      const data = await runRlHyperparamTune({
        sport,
        scenario,
        rewardObjective,
        agentId: selectedAgentId,
      });
      setSummary(data.summary);
      setLogs(data.recentLogs);
    } catch (err) {
      if (isMembersUnauthorizedError(err)) {
        setAuthenticated(false);
      } else {
        setLoadError(err instanceof Error ? err.message : 'Grid sweep failed.');
      }
    } finally {
      setTuning(false);
    }
  };

  const handleEvaluateLive = async () => {
    setEvaluatingLive(true);
    try {
      const res = await evaluateLiveSlateRl({
        sport,
        agentId: selectedAgentId,
        rewardObjective,
      });
      if (res.recentLogs?.length) {
        setLogs(res.recentLogs);
      }
    } catch (err) {
      if (isMembersUnauthorizedError(err)) {
        setAuthenticated(false);
      } else {
        setLoadError(err instanceof Error ? err.message : 'Live evaluation failed.');
      }
    } finally {
      setEvaluatingLive(false);
    }
  };

  const handleDeploy = async (agentId: AdaptiveAgentId) => {
    setDeploying(true);
    setDeployError(null);
    try {
      const res = await deployRlPolicy({
        sport,
        scenario,
        rewardObjective,
        agentId,
      });
      if (res.deployedPolicy && summary) {
        setSummary({ ...summary, deployedPolicy: res.deployedPolicy });
      }
      if (res.recentLogs?.length) {
        setLogs(res.recentLogs);
      }
    } catch (err) {
      if (isMembersUnauthorizedError(err)) {
        setAuthenticated(false);
      } else {
        setDeployError(err instanceof Error ? err.message : 'Statistical gate rejected deployment.');
      }
    } finally {
      setDeploying(false);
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
      <div className="min-h-screen bg-[#090A0C] text-[#9CA3AF] flex items-center justify-center font-mono text-xs">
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
    <div className="min-h-screen bg-[#090A0C] text-[#F3F4F6] flex flex-col">
      {/* Top Telemetry Bar */}
      <header className="border-b border-white/[0.08] bg-[#0E1014]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={onExitPortal}
              className="inline-flex items-center gap-1.5 text-xs font-mono text-[#9CA3AF] hover:text-[#F3F4F6] whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>DESK</span>
            </button>
            <div className="h-4 w-px bg-white/[0.08]" />
            <div className="flex items-center gap-2.5 truncate">
              <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
              <span className="font-display text-sm font-semibold tracking-tight text-[#F3F4F6] whitespace-nowrap">
                DVKBets RL &amp; GBDT Command Center
              </span>
              <span className="hidden lg:inline-flex items-center px-2 py-0.5 rounded border border-[#B8FF01]/40 bg-[#B8FF01]/10 text-[#B8FF01] text-[10px] font-mono font-semibold whitespace-nowrap shrink-0">
                OPERATOR BYPASS: ALL TIERS UNLOCKED
              </span>
              {summary?.provenance && (
                <span
                  title={summary.provenance.detail}
                  className={`hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-mono tabular-nums whitespace-nowrap shrink-0 ${
                    summary.provenance.sourceBadge === 'LIVE SETTLED LOGS'
                      ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#10B981]'
                      : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#F59E0B]'
                  }`}
                >
                  <span>{summary.provenance.sourceBadge}</span>
                  <span className="text-[#9CA3AF]">·</span>
                  <span>{summary.provenance.totalClaims} CLAIMS</span>
                  {(summary.provenance.liveSettledCount > 0 || summary.provenance.workerReplayCount > 0) && (
                    <span className="text-[#9CA3AF]">
                      ({summary.provenance.liveSettledCount}L/{summary.provenance.workerReplayCount}W)
                    </span>
                  )}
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
                  className={`h-8 px-2.5 rounded text-xs font-mono whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#F3F4F6] text-[#090A0C] font-semibold'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6] hover:bg-white/[0.04]'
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
            className="h-8 px-3 inline-flex items-center gap-1.5 border border-white/[0.08] hover:border-white/25 rounded text-xs font-mono text-[#9CA3AF] hover:text-[#F3F4F6] whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3 h-3" />
            <span>Lock</span>
          </button>
        </div>
      </header>

      {/* Sub-ribbon: Model Switcher & Live KPI Telemetry */}
      <div className="border-b border-white/[0.08] bg-[#090A0C]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {ADAPTIVE_AGENTS.map((ag) => {
              const active = selectedAgentId === ag.id;
              return (
                <button
                  key={ag.id}
                  type="button"
                  onClick={() => setSelectedAgentId(ag.id)}
                  title={ag.architecture}
                  className={`h-8 px-2.5 rounded text-xs font-mono whitespace-nowrap shrink-0 border transition-colors ${
                    active
                      ? 'border-[#10B981] bg-[#10B981]/10 text-[#10B981]'
                      : 'border-white/[0.08] bg-[#0E1014] text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  {ag.label}
                </button>
              );
            })}
          </div>

          {selectedAgent && (
            <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono tabular-nums text-[#9CA3AF]">
              <span>
                NET{' '}
                <strong className={selectedAgent.netProfitPct >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                  {selectedAgent.netProfitPct >= 0 ? '+' : ''}
                  {selectedAgent.netProfitPct.toFixed(2)}%
                </strong>
              </span>
              <span>
                SHARPE <strong className="text-[#F3F4F6]">{selectedAgent.sharpeRatio.toFixed(2)}</strong>
              </span>
              <span>
                CLV{' '}
                <strong className={selectedAgent.meanClvPct >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                  {selectedAgent.meanClvPct >= 0 ? '+' : ''}
                  {selectedAgent.meanClvPct.toFixed(2)}%
                </strong>
              </span>
              <span>
                ECE <strong className="text-[#F3F4F6]">{selectedAgent.ece.toFixed(4)}</strong>
              </span>
              <span>
                WILCOXON p{' '}
                <strong className={selectedAgent.passesStatGate ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                  {selectedAgent.worstBaselinePValue.toFixed(4)}
                </strong>
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Main Command Center Grid */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5 space-y-5">
        {loadError && (
          <div className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded text-xs font-mono text-[#EF4444]">
            {loadError}
          </div>
        )}

        {loadingState && !summary ? (
          <div className="p-12 text-center text-xs font-mono text-[#9CA3AF]">
            Running chronological {sport} replay buffer &amp; Top-20% distillation…
          </div>
        ) : summary ? (
          <>
            <RlExecutionCanvas
              agent={selectedAgent}
              latestAudit={summary.auditRows[0] ?? null}
            />

            <RewardArenaPanel
              summary={summary}
              selectedAgent={selectedAgent}
              scenario={scenario}
              rewardObjective={rewardObjective}
              simulating={simulating}
              tuning={tuning}
              deploying={deploying}
              deployError={deployError}
              onScenarioChange={setScenario}
              onRewardChange={setRewardObjective}
              onSimulate={() => void handleSimulate()}
              onTune={() => void handleTune()}
              onDeploy={(agentId) => void handleDeploy(agentId)}
            />

            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
              <div className="xl:col-span-7">
                <ClaimsAuditInspector
                  rows={summary.auditRows}
                  agentId={selectedAgentId}
                />
              </div>
              <div className="xl:col-span-5">
                <RlLiveCliTerminal
                  logs={logs}
                  streamStatus={streamStatus}
                  evaluatingLive={evaluatingLive}
                  activeSport={sport}
                  activeAgentId={selectedAgentId}
                  onEvaluateLive={() => void handleEvaluateLive()}
                />
              </div>
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}
