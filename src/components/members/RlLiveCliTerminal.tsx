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
      return 'text-[#10B981]';
    case 'GUARDRAIL':
      return 'text-[#EF4444]';
    case 'LEARN':
    case 'REASON':
      return 'text-[#F59E0B]';
    default:
      return 'text-[#9CA3AF]';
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
    <section className="bg-[#0E1014] border border-white/[0.08] rounded-md p-4 flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
        <div className="flex items-center gap-2.5">
          <Terminal className="w-3.5 h-3.5 text-[#10B981]" />
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#F3F4F6]">
            Live Engine SSE Reasoning CLI
          </h2>
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-mono ${
              streamStatus === 'connected' ? 'text-[#10B981]' : 'text-[#F59E0B]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                streamStatus === 'connected' ? 'bg-[#10B981]' : 'bg-[#F59E0B]'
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
              className={`h-7 px-2 border rounded text-[11px] font-mono whitespace-nowrap shrink-0 ${
                sportScope === 'ACTIVE'
                  ? 'border-[#10B981]/50 bg-[#10B981]/10 text-[#10B981]'
                  : 'border-white/[0.08] bg-[#090A0C] text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              {sportScope === 'ACTIVE' ? activeSport : 'ALL SPORTS'}
            </button>
          )}
          {activeAgentId && (
            <button
              type="button"
              onClick={() => setAgentScope((a) => (a === 'ALL' ? 'ACTIVE' : 'ALL'))}
              className={`h-7 px-2 border rounded text-[11px] font-mono whitespace-nowrap shrink-0 ${
                agentScope === 'ACTIVE'
                  ? 'border-[#10B981]/50 bg-[#10B981]/10 text-[#10B981]'
                  : 'border-white/[0.08] bg-[#090A0C] text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              {agentScope === 'ACTIVE' ? activeAgentId : 'ALL AGENTS'}
            </button>
          )}
          <select
            aria-label="Filter CLI stage"
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value as 'ALL' | TelemetryLogStage)}
            className="h-7 px-2 bg-[#090A0C] border border-white/[0.08] rounded text-[11px] font-mono text-[#F3F4F6] focus:outline-none"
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
            className="h-7 px-2.5 inline-flex items-center gap-1.5 bg-[#090A0C] border border-white/[0.08] hover:border-[#10B981] text-[#F3F4F6] disabled:opacity-40 rounded text-[11px] font-mono whitespace-nowrap shrink-0"
          >
            <Radio className="w-3 h-3 text-[#10B981]" />
            <span>{evaluatingLive ? 'Polling Slate…' : 'Evaluate Live Slate'}</span>
          </button>

          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className="h-7 px-2.5 inline-flex items-center gap-1 bg-[#090A0C] border border-white/[0.08] text-[#9CA3AF] hover:text-[#F3F4F6] rounded text-[11px] font-mono whitespace-nowrap shrink-0"
          >
            {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
            <span>{paused ? 'Resume' : 'Lock'}</span>
          </button>

          <button
            type="button"
            onClick={handleCopy}
            className="h-7 px-2.5 inline-flex items-center gap-1 bg-[#090A0C] border border-white/[0.08] text-[#9CA3AF] hover:text-[#F3F4F6] rounded text-[11px] font-mono whitespace-nowrap shrink-0"
          >
            <Copy className="w-3 h-3" />
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="mt-3 h-[260px] overflow-y-auto bg-[#090A0C] border border-white/[0.06] rounded p-3 font-mono text-[11px] leading-relaxed tabular-nums space-y-1.5"
      >
        {visibleLogs.length === 0 ? (
          <div className="text-[#4B5563]">
            Awaiting real execution telemetry frames (trigger Walk-Forward or Evaluate Live Slate)…
          </div>
        ) : (
          visibleLogs.map((frame) => (
            <div key={frame.id} className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-[#4B5563] shrink-0">{frame.iso.slice(11, 23)}</span>
              <span className={`font-semibold shrink-0 ${stageColor(frame.stage)}`}>
                [{frame.stage}]
              </span>
              <span className="text-[#9CA3AF] shrink-0">
                {frame.isolationKey} · {frame.agentId}
              </span>
              <span className="text-[#F3F4F6]">{frame.message}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
