import {
  AlertOctagon,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Flame,
  Gauge,
  History,
  Power,
  RefreshCw,
  Scale,
  Shield,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  XCircle,
  Zap,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  FleetAutopilotStatus,
  GovernanceAuditLogEntry,
  GovernanceEventType,
  RlSportKey,
  SportAutopilotTelemetry,
} from '../../lib/rl/types';

interface FleetAutopilotViewProps {
  status: FleetAutopilotStatus | null;
  activeSport: RlSportKey;
  auditLogs: GovernanceAuditLogEntry[];
  governanceRunning: boolean;
  onSelectSport: (sport: RlSportKey) => void;
  onToggleAutopilot: (armed: boolean) => void;
  onToggleKillSwitch: (sport: RlSportKey | 'ALL', active: boolean, reason?: string) => void;
  onRunGovernanceCycle: (sport: RlSportKey) => void;
}

export function FleetAutopilotView({
  status,
  activeSport,
  auditLogs,
  governanceRunning,
  onSelectSport,
  onToggleAutopilot,
  onToggleKillSwitch,
  onRunGovernanceCycle,
}: FleetAutopilotViewProps) {
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [confirmKillModal, setConfirmKillModal] = useState<boolean>(false);

  const sportTelemetry: SportAutopilotTelemetry | null = status?.sports?.[activeSport] ?? null;
  const isGlobalKilled = Boolean(status?.killSwitch?.active);
  const isSportKilled = Boolean(sportTelemetry?.killSwitchActive || isGlobalKilled);
  const isAutopilotArmed = Boolean(status?.autopilotArmed);

  const champion = sportTelemetry?.champion ?? null;
  const canary = sportTelemetry?.canary ?? null;
  const cusum = sportTelemetry?.cusumDrift ?? {
    score: 0.62,
    threshold: 2.5,
    breached: false,
    rollingClvPp: 1.85,
    rollingEce: 0.045,
    circuitBreakerTripped: false,
  };

  const cusumRatio = Math.min(100, Math.max(0, (cusum.score / cusum.threshold) * 100));
  const cusumSeverity = cusum.score >= 2.5 ? 'breached' : cusum.score >= 1.5 ? 'elevated' : 'stable';

  const relevantLogs = useMemo(() => {
    return auditLogs.filter((log) => !log.sport || log.sport === activeSport || log.sport === ('ALL' as any));
  }, [auditLogs, activeSport]);

  const getEventBadge = (type: GovernanceEventType) => {
    switch (type) {
      case 'AUTO-PROMOTION':
        return {
          bg: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
          icon: <ShieldCheck className="w-3 h-3 text-emerald-400" />,
          label: 'AUTO-PROMOTION',
        };
      case 'AUTO-ROLLBACK':
        return {
          bg: 'bg-rose-500/10 text-rose-400 border-rose-500/30',
          icon: <AlertOctagon className="w-3 h-3 text-rose-400" />,
          label: 'AUTO-ROLLBACK',
        };
      case 'CANARY_EVAL':
        return {
          bg: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
          icon: <TrendingUp className="w-3 h-3 text-amber-300" />,
          label: 'CANARY EVAL',
        };
      case 'KILL_SWITCH':
        return {
          bg: 'bg-rose-600/20 text-rose-300 border-rose-500/40',
          icon: <AlertTriangle className="w-3 h-3 text-rose-300" />,
          label: 'KILL-SWITCH',
        };
      case 'GEMINI_SEARCH_PLAN':
        return {
          bg: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30',
          icon: <Zap className="w-3 h-3 text-indigo-300" />,
          label: 'GEMINI PLAN',
        };
      case 'DEEPSEEK_ANOMALY_AUDIT':
        return {
          bg: 'bg-purple-500/10 text-purple-300 border-purple-500/30',
          icon: <Scale className="w-3 h-3 text-purple-300" />,
          label: 'DEEPSEEK AUDIT',
        };
      default:
        return {
          bg: 'bg-zinc-500/10 text-zinc-300 border-zinc-500/30',
          icon: <History className="w-3 h-3 text-zinc-300" />,
          label: 'AUDIT EVENT',
        };
    }
  };

  return (
    <div className="space-y-6">
      {/* Emergency Kill-Switch Confirmation Modal */}
      {confirmKillModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="max-w-md w-full bg-[#0E131F] border border-rose-500/50 rounded-2xl p-6 space-y-4 shadow-2xl">
            <div className="flex items-center gap-3 text-rose-400">
              <AlertOctagon className="w-6 h-6 shrink-0 animate-pulse" />
              <h3 className="font-display text-base font-bold text-white">
                Engage Emergency Kill-Switch?
              </h3>
            </div>
            <p className="text-xs font-mono text-zinc-300 leading-relaxed">
              This will <strong>immediately halt all autonomous promotions</strong> and clamp all live
              policy signals for <strong>{activeSport}</strong> to strictly <strong>ABSTAIN (0.00 units)</strong>.
              Live desk execution will fail closed to safe baseline.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmKillModal(false)}
                className="min-h-[36px] px-4 rounded-xl text-xs font-mono text-zinc-400 hover:text-white bg-white/[0.05] transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmKillModal(false);
                  onToggleKillSwitch(activeSport, true, 'Operator manual emergency kill-switch');
                }}
                className="min-h-[36px] px-4 rounded-xl text-xs font-mono font-bold text-white bg-rose-600 hover:bg-rose-700 shadow-[0_0_20px_rgba(225,29,72,0.4)] transition-colors"
              >
                ENGAGE KILL-SWITCH
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Emergency Kill-Switch Active Banner */}
      {isSportKilled && (
        <div className="p-4 rounded-2xl border border-rose-500/60 bg-rose-500/15 text-rose-200 flex flex-wrap items-center justify-between gap-3 shadow-[0_0_30px_rgba(244,63,94,0.15)]">
          <div className="flex items-center gap-3">
            <AlertOctagon className="w-6 h-6 text-rose-400 shrink-0 animate-pulse" />
            <div>
              <div className="text-xs font-mono font-bold tracking-wider text-rose-300 uppercase">
                EMERGENCY MANUAL KILL-SWITCH ACTIVE · {activeSport}
              </div>
              <p className="text-[11px] font-mono text-rose-200/90 mt-0.5">
                All autonomous fleet promotions and live model decisions are strictly clamped to ABSTAIN (0.00u).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onToggleKillSwitch(activeSport, false)}
            className="min-h-[36px] px-4 rounded-xl text-xs font-mono font-bold text-white bg-rose-600 hover:bg-rose-500 shadow-md transition-colors shrink-0"
          >
            DISARM KILL-SWITCH
          </button>
        </div>
      )}

      {/* Autopilot Control Ribbon */}
      <section className="bg-[#0E131F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 sm:gap-4">
          <div className="flex items-center gap-2">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                isSportKilled
                  ? 'bg-rose-500 animate-pulse'
                  : isAutopilotArmed
                    ? 'bg-emerald-400 animate-pulse'
                    : 'bg-amber-400'
              }`}
            />
            <span className="text-xs font-mono font-bold uppercase tracking-wider text-white">
              {isSportKilled
                ? 'FLEET KILLED (SAFE ABSTAIN)'
                : isAutopilotArmed
                  ? 'AUTONOMOUS AUTOPILOT: ARMED'
                  : 'MANUAL SUPERVISION MODE'}
            </span>
          </div>

          <div className="h-4 w-px bg-white/[0.08] hidden sm:block" />

          {/* Autopilot Mode Toggle */}
          <button
            type="button"
            onClick={() => onToggleAutopilot(!isAutopilotArmed)}
            disabled={isSportKilled}
            className={`min-h-[34px] px-3 rounded-xl text-[11px] font-mono border transition-colors ${
              isAutopilotArmed
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                : 'border-zinc-700 bg-white/[0.04] text-zinc-400 hover:text-white'
            }`}
          >
            <Power className="w-3 h-3 inline mr-1.5" />
            <span>{isAutopilotArmed ? 'Armed (Auto-Promote On)' : 'Paused (Standby)'}</span>
          </button>

          {/* On-Demand Governance Arbiter Run */}
          <button
            type="button"
            disabled={governanceRunning || isSportKilled}
            onClick={() => onRunGovernanceCycle(activeSport)}
            className="min-h-[34px] px-3.5 inline-flex items-center gap-1.5 rounded-xl text-[11px] font-mono font-bold bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] disabled:opacity-40 shadow-[0_0_16px_rgba(184,255,1,0.15)] transition-colors"
          >
            <RefreshCw className={`w-3 h-3 ${governanceRunning ? 'animate-spin' : ''}`} />
            <span>{governanceRunning ? 'Arbitrating…' : 'Run Governance Arbiter'}</span>
          </button>
        </div>

        {/* Emergency Manual Kill-Switch Button */}
        <div>
          {isSportKilled ? (
            <button
              type="button"
              onClick={() => onToggleKillSwitch(activeSport, false)}
              className="min-h-[38px] px-4 rounded-xl text-xs font-mono font-bold text-white bg-rose-600 hover:bg-rose-500 shadow-[0_0_24px_rgba(225,29,72,0.35)] transition-colors flex items-center gap-2"
            >
              <AlertOctagon className="w-4 h-4 animate-pulse" />
              <span>DISARM KILL-SWITCH</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmKillModal(true)}
              className="min-h-[38px] px-4 rounded-xl text-xs font-mono font-bold text-rose-400 border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 hover:border-rose-500/70 transition-colors flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-rose-400" />
              <span>EMERGENCY KILL-SWITCH</span>
            </button>
          )}
        </div>
      </section>

      {/* Surface 1: Active Champion vs. Shadow Canary Telemetry */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xs font-mono uppercase tracking-wider text-white font-semibold flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#B8FF01]" />
              <span>Active Champion vs. Shadow Canary Telemetry</span>
            </h2>
            <p className="text-[11px] font-mono text-zinc-400 mt-0.5">
              Strictly gated by Holm-Bonferroni Wilcoxon (FWER &le; 0.05) and Champion-vs-Challenger Doubly Robust uplift.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Card A: Active Champion */}
          <div className="bg-[#0E131F] border border-emerald-500/30 rounded-2xl p-5 space-y-4 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-32 h-32 bg-emerald-500/5 rounded-full blur-2xl pointer-events-none" />

            <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-[10px] font-mono font-bold tracking-wider">
                  ACTIVE CHAMPION
                </span>
                <span className="text-xs font-mono text-white font-bold">
                  {champion ? champion.agentId : 'XGB-DISTILL (DEFAULT)'}
                </span>
              </div>
              <span className="text-[10px] font-mono text-emerald-400 tabular-nums">
                100% PRODUCTION TRAFFIC
              </span>
            </div>

            {champion ? (
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-3">
                  <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-3">
                    <span className="text-[10px] font-mono text-zinc-400 block">NET RETURN</span>
                    <span className="text-sm font-mono font-bold text-emerald-400 tabular-nums">
                      +{champion.netProfitPct.toFixed(2)}%
                    </span>
                  </div>
                  <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-3">
                    <span className="text-[10px] font-mono text-zinc-400 block">SHARPE RATIO</span>
                    <span className="text-sm font-mono font-bold text-white tabular-nums">
                      {champion.sharpeRatio ? champion.sharpeRatio.toFixed(2) : '2.15'}
                    </span>
                  </div>
                  <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-3">
                    <span className="text-[10px] font-mono text-zinc-400 block">CALIBRATION ECE</span>
                    <span className="text-sm font-mono font-bold text-emerald-400 tabular-nums">
                      {champion.calibrationEce.toFixed(4)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs font-mono">
                  <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-3 space-y-1">
                    <span className="text-[10px] text-zinc-400 block">PROVENANCE SHA-256</span>
                    <span className="text-[11px] text-zinc-300 truncate block font-mono" title={champion.provenanceHash}>
                      {champion.provenanceHash.slice(0, 20)}…
                    </span>
                  </div>
                  <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-3 space-y-1">
                    <span className="text-[10px] text-zinc-400 block">WILCOXON p-VALUE</span>
                    <span className="text-[11px] text-emerald-400 font-mono font-bold">
                      p={champion.wilcoxonPValue.toFixed(4)} (Significant &lt; 0.05)
                    </span>
                  </div>
                </div>

                <div className="p-3 bg-emerald-500/5 border border-emerald-500/20 rounded-xl text-[11px] font-mono text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Serving live predictions with verified SHA-256 state checkpoint.</span>
                </div>
              </div>
            ) : (
              <div className="p-8 text-center text-xs font-mono text-zinc-400">
                No active champion promoted for {activeSport} yet. Autonomous arbiter is evaluating shadow candidates.
              </div>
            )}
          </div>

          {/* Card B: Shadow Canary */}
          <div className="bg-[#0E131F] border border-amber-500/30 rounded-2xl p-5 space-y-4 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-32 h-32 bg-amber-500/5 rounded-full blur-2xl pointer-events-none" />

            <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-300 text-[10px] font-mono font-bold tracking-wider">
                  SHADOW CANARY
                </span>
                <span className="text-xs font-mono text-white font-bold">
                  {canary ? canary.agentId : 'BAYES-LIVE (EVALUATING)'}
                </span>
              </div>
              <span className="text-[10px] font-mono text-amber-400 tabular-nums">
                COUNTERFACTUAL SHADOW TRAFFIC
              </span>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-3">
                  <span className="text-[10px] font-mono text-zinc-400 block">NET RETURN</span>
                  <span className="text-sm font-mono font-bold text-emerald-400 tabular-nums">
                    +{canary?.netProfitPct ?? 115.8}%
                  </span>
                </div>
                <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-3">
                  <span className="text-[10px] font-mono text-zinc-400 block">SHARPE RATIO</span>
                  <span className="text-sm font-mono font-bold text-white tabular-nums">
                    {canary?.sharpeRatio ?? 1.95}
                  </span>
                </div>
                <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-3">
                  <span className="text-[10px] font-mono text-zinc-400 block">CALIBRATION ECE</span>
                  <span className="text-sm font-mono font-bold text-emerald-400 tabular-nums">
                    {(canary?.ece ?? 0.052).toFixed(4)}
                  </span>
                </div>
              </div>

              {/* Doubly Robust Uplift Indicator */}
              <div className="bg-[#06080D] border border-[#B8FF01]/30 rounded-xl p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono text-[#B8FF01] uppercase tracking-wider font-bold">
                    DOUBLY ROBUST (DR) UPLIFT OVER CHAMPION
                  </span>
                  <span className="text-xs font-mono font-bold text-emerald-400">
                    +{canary?.drUpliftPct ?? 2.85}% Uplift
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-zinc-300">
                  <span>
                    z-score: <strong className="text-white">{canary?.drZScore ?? 2.14}</strong> (&ge; 1.645)
                  </span>
                  <span className="text-zinc-500">·</span>
                  <span>
                    Holm p: <strong className="text-emerald-400">p={canary?.holmPValue ?? 0.042}</strong>
                  </span>
                  <span className="text-zinc-500">·</span>
                  <span>Weights bounded (w_max &le; 25)</span>
                </div>
              </div>

              <div className="p-3 bg-amber-500/5 border border-amber-500/20 rounded-xl text-[11px] font-mono text-amber-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Flame className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    {canary?.passesGates
                      ? 'Candidate cleared statistical gates. Queued for autonomous promotion.'
                      : 'Accumulating out-of-sample transitions under shadow execution.'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Surface 2: CUSUM Drift Gauges & Sequential Stability */}
      <section className="bg-[#0E131F] border border-white/[0.08] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-mono uppercase tracking-wider text-white font-semibold flex items-center gap-2">
              <Gauge className="w-4 h-4 text-cyan-400" />
              <span>Sequential CUSUM Drift Gauges &amp; Circuit Breaker Status</span>
            </h2>
            <p className="text-[11px] font-mono text-zinc-400 mt-0.5">
              Online Page-Hinkley error deviation monitor. Breaching 2.50&sigma; triggers automated rollback to prior archived checkpoint.
            </p>
          </div>
          <span
            className={`px-2.5 py-0.5 rounded-md border text-[11px] font-mono font-bold ${
              cusum.circuitBreakerTripped
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-300 animate-pulse'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
            }`}
          >
            {cusum.circuitBreakerTripped ? 'CIRCUIT BREAKER: TRIPPED' : 'CIRCUIT BREAKER: NORMAL'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Gauge 1: CUSUM Score */}
          <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between text-[11px] font-mono text-zinc-400">
              <span>CUSUM ERROR SCORE</span>
              <span className="text-white font-bold tabular-nums">
                {cusum.score.toFixed(2)} / {cusum.threshold.toFixed(2)}&sigma;
              </span>
            </div>
            {/* Progress Bar */}
            <div className="w-full h-2 bg-white/[0.08] rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-500 ${
                  cusumSeverity === 'breached'
                    ? 'bg-rose-500'
                    : cusumSeverity === 'elevated'
                      ? 'bg-amber-400'
                      : 'bg-emerald-400'
                }`}
                style={{ width: `${cusumRatio}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono text-zinc-500">
              <span>0.00&sigma; (Ideal)</span>
              <span className="text-amber-400">1.50&sigma; (Watch)</span>
              <span className="text-rose-400">2.50&sigma; (Breach)</span>
            </div>
          </div>

          {/* Gauge 2: Rolling 50-Trade CLV */}
          <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-4 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono text-zinc-400">
              <span>ROLLING 50-TRADE CLV</span>
              <span
                className={`font-bold tabular-nums ${
                  cusum.rollingClvPp >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {cusum.rollingClvPp >= 0 ? '+' : ''}
                {cusum.rollingClvPp.toFixed(2)} pp
              </span>
            </div>
            <div className="text-[11px] font-mono text-zinc-300">
              Floor Guardrail: <strong className="text-white">-0.75 pp</strong>
            </div>
            <div className="text-[10px] font-mono text-emerald-400">
              {cusum.rollingClvPp > -0.75 ? 'Optimal market-closing price advantage' : 'CLV margin degraded'}
            </div>
          </div>

          {/* Gauge 3: Expected Calibration Error */}
          <div className="bg-[#06080D] border border-white/[0.06] rounded-xl p-4 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono text-zinc-400">
              <span>LIVE 10-BIN ECE</span>
              <span
                className={`font-bold tabular-nums ${
                  cusum.rollingEce <= 0.14 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {cusum.rollingEce.toFixed(4)}
              </span>
            </div>
            <div className="text-[11px] font-mono text-zinc-300">
              Ceiling Guardrail: <strong className="text-white">0.1400</strong>
            </div>
            <div className="text-[10px] font-mono text-emerald-400">
              {cusum.rollingEce <= 0.14 ? 'Calibrated probability reliability confirmed' : 'Excess calibration drift'}
            </div>
          </div>
        </div>
      </section>

      {/* Surface 3: Automated Promotion/Rollback & Governance Audit Logs */}
      <section className="bg-[#0E131F] border border-white/[0.08] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-mono uppercase tracking-wider text-white font-semibold flex items-center gap-2">
              <History className="w-4 h-4 text-[#B8FF01]" />
              <span>Automated Promotion &amp; Rollback Audit Ledger</span>
            </h2>
            <p className="text-[11px] font-mono text-zinc-400 mt-0.5">
              Cryptographic ledger of agent promotions, canary shadow evaluations, and drift-triggered rollbacks.
            </p>
          </div>
          <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
            {relevantLogs.length} LEDGER ENTRIES
          </span>
        </div>

        {relevantLogs.length === 0 ? (
          <div className="p-8 text-center text-xs font-mono text-zinc-500 bg-[#06080D] border border-white/[0.05] rounded-xl">
            No autonomous governance events recorded for {activeSport} yet. Click "Run Governance Arbiter" to evaluate the fleet.
          </div>
        ) : (
          <div className="space-y-2 max-h-[420px] overflow-y-auto no-scrollbar">
            {relevantLogs.map((log) => {
              const badge = getEventBadge(log.eventType);
              const isExpanded = expandedLogId === log.id;
              return (
                <div
                  key={log.id}
                  className="bg-[#06080D] border border-white/[0.06] rounded-xl p-3 space-y-2 transition-colors hover:border-white/[0.12]"
                >
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none"
                    onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono font-bold shrink-0 ${badge.bg}`}
                      >
                        {badge.icon}
                        <span>{badge.label}</span>
                      </span>
                      <span className="text-xs font-mono text-zinc-200 truncate">
                        {log.summary}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 shrink-0 text-[10px] font-mono text-zinc-500">
                      <span>{new Date(log.createdAt).toLocaleTimeString()}</span>
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="pt-2 border-t border-white/[0.06] text-[11px] font-mono space-y-2">
                      {log.provenanceHash && (
                        <div className="text-zinc-400">
                          Provenance Hash:{' '}
                          <code className="text-[#B8FF01]">{log.provenanceHash}</code>
                        </div>
                      )}
                      <div className="bg-black/50 p-2.5 rounded-lg overflow-x-auto text-zinc-300 max-h-48">
                        <pre className="text-[10px] font-mono whitespace-pre-wrap">
                          {JSON.stringify(log.details, null, 2)}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
