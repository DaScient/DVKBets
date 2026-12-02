import { Copy, Pause, Play, Radio, Terminal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AdaptiveAgentId, RlSportKey, TelemetryFrame, TelemetryLogStage } from '../../lib/rl/types';

interface RlLiveCliTerminalProps {
  logs: readonly TelemetryFrame[];
  streamStatus: 'connected' | 'reconnecting' | 'unauthorized';
  evaluatingLive: boolean;
  onEvaluateLive: () => void;
  activeSport?: RlSportKey;
  activeAgentId?: AdaptiveAgentId;
}

const STAGES: ReadonlyArray<'ALL' | TelemetryLogStage> = [
  'ALL',
  'INGEST',
  'STATE',
  'REASON',
  'GUARDRAIL',
  'STAT-GATE',
  'DECISION',
  'LEARN',
];

function stageColor(stage: TelemetryLogStage): string {
  switch (stage) {
    case 'DECISION':
    case 'STAT-GATE':
      return 'text-emerald-400';
    case 'GUARDRAIL':
      return 'text-rose-400';
    case 'LEARN':
    case 'REASON':
      return 'text-[#FFB800]';
    default:
      return 'text-zinc-400';
  }
}

export function RlLiveCliTerminal({
  logs,
  streamStatus,
  evaluatingLive,
  onEvaluateLive,
  activeSport,
  activeAgentId,
}: RlLiveCliTerminalProps) {
  const [stageFilter, setStageFilter] = useState<'ALL' | TelemetryLogStage>('ALL');
  const [sportScope, setSportScope] = useState<'ALL' | 'ACTIVE'>('ALL');
  const [agentScope, setAgentScope] = useState<'ALL' | 'ACTIVE'>('ALL');
  const [paused, setPaused] = useState(false);
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const visibleLogs = logs.filter((frame) => {
    if (stageFilter !== 'ALL' && frame.stage !== stageFilter) return false;
    if (sportScope === 'ACTIVE' && activeSport && frame.sport !== activeSport) return false;
    if (agentScope === 'ACTIVE' && activeAgentId && frame.agentId !== activeAgentId) return false;
    return true;
  });

  useEffect(() => {
    if (!paused && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [visibleLogs.length, paused]);

  const handleCopy = () => {
    const text = visibleLogs
      .map(
        (l) =>
          `${l.iso} [${l.stage}] [${l.sport}] [${l.agentId}] ${l.message}`,
      )
      .join('\n');
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <section className="bg-[#0E131F] border border-white/[0.08] rounded-2xl p-5 flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
        <div className="flex items-center gap-2.5">
          <Terminal className="w-3.5 h-3.5 text-emerald-400" />
          <h2 className="text-[11px] font-mono uppercase tracking-wider text-white font-semibold">
            Live Engine SSE Reasoning CLI
          </h2>
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-mono ${
              streamStatus === 'connected' ? 'text-emerald-400' : 'text-[#FFB800]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                streamStatus === 'connected' ? 'bg-emerald-400 animate-pulse' : 'bg-[#FFB800]'
              }`}
            />
            {streamStatus.toUpperCase()}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeSport && (
            <button
              type="button"
              onClick={() => setSportScope((s) => (s === 'ALL' ? 'ACTIVE' : 'ALL'))}
              className={`min-h-[36px] px-2.5 border rounded-xl text-[11px] font-mono whitespace-nowrap shrink-0 transition-colors ${
                sportScope === 'ACTIVE'
                  ? 'border-[#B8FF01]/50 bg-[#B8FF01]/10 text-[#B8FF01] font-semibold'
                  : 'border-white/15 bg-[#06080D] text-zinc-400 hover:text-white hover:border-white/30'
              }`}
            >
              {sportScope === 'ACTIVE' ? activeSport : 'ALL SPORTS'}
            </button>
          )}
          {activeAgentId && (
            <button
              type="button"
              onClick={() => setAgentScope((a) => (a === 'ALL' ? 'ACTIVE' : 'ALL'))}
              className={`min-h-[36px] px-2.5 border rounded-xl text-[11px] font-mono whitespace-nowrap shrink-0 transition-colors ${
                agentScope === 'ACTIVE'
                  ? 'border-[#B8FF01]/50 bg-[#B8FF01]/10 text-[#B8FF01] font-semibold'
                  : 'border-white/15 bg-[#06080D] text-zinc-400 hover:text-white hover:border-white/30'
              }`}
            >
              {agentScope === 'ACTIVE' ? activeAgentId : 'ALL AGENTS'}
            </button>
          )}
          <select
            aria-label="Filter CLI stage"
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value as 'ALL' | TelemetryLogStage)}
            className="min-h-[36px] px-2.5 bg-[#06080D] border border-white/15 rounded-xl text-[11px] font-mono text-[#F4F6FA] focus:outline-none focus:border-[#B8FF01]"
          >
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={evaluatingLive}
            onClick={onEvaluateLive}
            className="min-h-[36px] px-3 inline-flex items-center gap-1.5 bg-[#06080D] border border-[#B8FF01]/40 hover:border-[#B8FF01] text-[#F4F6FA] disabled:opacity-40 rounded-xl text-[11px] font-mono whitespace-nowrap shrink-0 transition-colors"
          >
            <Radio className="w-3 h-3 text-[#B8FF01]" />
            <span>{evaluatingLive ? 'Polling Slate…' : 'Evaluate Live Slate'}</span>
          </button>

          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className="min-h-[36px] px-2.5 inline-flex items-center gap-1 bg-[#06080D] border border-white/15 hover:border-white/30 text-zinc-400 hover:text-white rounded-xl text-[11px] font-mono whitespace-nowrap shrink-0 transition-colors"
          >
            {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
            <span>{paused ? 'Resume' : 'Lock'}</span>
          </button>

          <button
            type="button"
            onClick={handleCopy}
            className="min-h-[36px] px-2.5 inline-flex items-center gap-1 bg-[#06080D] border border-white/15 hover:border-white/30 text-zinc-400 hover:text-white rounded-xl text-[11px] font-mono whitespace-nowrap shrink-0 transition-colors"
          >
            <Copy className="w-3 h-3" />
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="mt-3 h-[260px] overflow-y-auto bg-[#06080D] border border-white/[0.08] rounded-xl p-3 font-mono text-[11px] leading-relaxed tabular-nums space-y-1.5"
      >
        {visibleLogs.length === 0 ? (
          <div className="text-zinc-500">
            Awaiting real execution telemetry frames (trigger Walk-Forward or Evaluate Live Slate)…
          </div>
        ) : (
          visibleLogs.map((frame) => (
            <div key={frame.id} className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-zinc-500 shrink-0">{frame.iso.slice(11, 23)}</span>
              <span className={`font-semibold shrink-0 ${stageColor(frame.stage)}`}>
                [{frame.stage}]
              </span>
              <span className="text-zinc-400 shrink-0">
                {frame.isolationKey} · {frame.agentId}
              </span>
              <span className="text-[#F4F6FA]">{frame.message}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
