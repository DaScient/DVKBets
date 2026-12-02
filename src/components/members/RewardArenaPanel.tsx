import { CheckCircle2, Play, Rocket, SlidersHorizontal, XCircle } from 'lucide-react';
import { REWARD_OBJECTIVES } from '../../lib/rl/rewards';
import type {
  AdaptiveAgentId,
  ArenaAgentResult,
  ArenaSimulationSummary,
  RewardObjectiveId,
  ScenarioRegime,
} from '../../lib/rl/types';

interface RewardArenaPanelProps {
  summary: ArenaSimulationSummary;
  selectedAgent: ArenaAgentResult | null;
  scenario: ScenarioRegime;
  rewardObjective: RewardObjectiveId;
  simulating: boolean;
  tuning: boolean;
  deploying: boolean;
  deployError: string | null;
  onScenarioChange: (next: ScenarioRegime) => void;
  onRewardChange: (next: RewardObjectiveId) => void;
  onSimulate: () => void;
  onTune: () => void;
  onDeploy: (agentId: AdaptiveAgentId) => void;
}

function buildSvgPolyline(
  points: ReadonlyArray<{ step: number; bankroll: number }>,
  width: number,
  height: number,
  minVal: number,
  maxVal: number,
): string {
  if (points.length === 0) return '';
  const maxStep = Math.max(1, points[points.length - 1].step);
  const spanY = Math.max(1, maxVal - minVal);
  return points
    .map((pt) => {
      const x = (pt.step / maxStep) * width;
      const y = height - ((pt.bankroll - minVal) / spanY) * (height - 16) - 8;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function buildKdePath(
  points: ReadonlyArray<{ x: number; density: number }>,
  width: number,
  height: number,
): string {
  if (points.length === 0) return '';
  const maxD = Math.max(1e-6, ...points.map((p) => p.density));
  const stepX = width / Math.max(1, points.length - 1);
  return points
    .map((p, idx) => {
      const x = idx * stepX;
      const y = height - (p.density / maxD) * (height - 10) - 4;
      return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

export function RewardArenaPanel({
  summary,
  selectedAgent,
  scenario,
  rewardObjective,
  simulating,
  tuning,
  deploying,
  deployError,
  onScenarioChange,
  onRewardChange,
  onSimulate,
  onTune,
  onDeploy,
}: RewardArenaPanelProps) {
  const adaptiveAgents = summary.agents.filter((a) => !a.isBaseline);
  const baselineAgents = summary.agents.filter((a) => a.isBaseline);

  const allValues = summary.agents.flatMap((a) => a.equityCurve.map((p) => p.bankroll));
  const minEq = allValues.length > 0 ? Math.min(...allValues) : 9500;
  const maxEq = allValues.length > 0 ? Math.max(...allValues) : 10500;

  const activeObj = REWARD_OBJECTIVES.find((r) => r.id === rewardObjective) ?? REWARD_OBJECTIVES[0];

  return (
    <section className="bg-[#0E131F] border border-white/[0.08] rounded-2xl p-5 space-y-4">
      {/* Arena Controls Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/[0.08]">
        <div>
          <h2 className="text-[11px] font-mono uppercase tracking-wider text-white font-semibold">
            Walk-Forward Simulation Arena &amp; Statistical Gate
          </h2>
          <p className="text-[11px] font-mono text-zinc-400 mt-0.5 tabular-nums">
            {activeObj.formulaSummary}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Reward objective"
            value={rewardObjective}
            onChange={(e) => onRewardChange(e.target.value as RewardObjectiveId)}
            className="min-h-[36px] px-3 bg-[#06080D] border border-white/[0.12] rounded-xl text-xs font-mono text-[#F4F6FA] focus:outline-none focus:border-[#B8FF01] transition-colors"
          >
            {REWARD_OBJECTIVES.map((obj) => (
              <option key={obj.id} value={obj.id}>
                {obj.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Market ecology scenario"
            value={scenario}
            onChange={(e) => onScenarioChange(e.target.value as ScenarioRegime)}
            className="min-h-[36px] px-3 bg-[#06080D] border border-white/[0.12] rounded-xl text-xs font-mono text-[#F4F6FA] focus:outline-none focus:border-[#B8FF01] transition-colors"
          >
            <option value="BALANCED_ECOLOGY">Scenario 1 · Balanced Ecology</option>
            <option value="ADVERSARIAL_STEAM_BIAS">Scenario 2 · Adversarial Steam/Bias</option>
          </select>

          <button
            type="button"
            disabled={simulating}
            onClick={onSimulate}
            className="min-h-[36px] px-3.5 inline-flex items-center gap-1.5 bg-white text-[#06080D] hover:bg-zinc-200 disabled:opacity-40 rounded-xl text-xs font-mono font-bold whitespace-nowrap shrink-0 transition-colors"
          >
            <Play className="w-3 h-3" />
            <span>{simulating ? 'Replaying…' : 'Walk-Forward'}</span>
          </button>

          <button
            type="button"
            disabled={tuning}
            onClick={onTune}
            className="min-h-[36px] px-3.5 inline-flex items-center gap-1.5 bg-[#06080D] border border-white/15 hover:border-white/30 text-[#F4F6FA] disabled:opacity-40 rounded-xl text-xs font-mono whitespace-nowrap shrink-0 transition-colors"
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>{tuning ? 'Sweeping…' : 'Grid Tune'}</span>
          </button>
        </div>
      </div>

      {/* Comparative Equity Curve Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-8 bg-[#06080D] border border-white/[0.08] rounded-xl p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-[11px] font-mono text-zinc-400">
            <span>OUT-OF-SAMPLE EQUITY CURVES ({summary.claimCount} SETTLED TRANSITIONS)</span>
            <div className="flex items-center gap-3 tabular-nums">
              <span className="text-[#B8FF01]">● {selectedAgent?.agentId ?? 'SELECTED'}</span>
              <span className="text-zinc-400">● OTHER RL/GBDT</span>
              <span className="text-zinc-500">--- BBE BASELINES</span>
            </div>
          </div>

          <svg viewBox="0 0 600 170" className="w-full h-[170px] overflow-visible">
            {/* Baseline $10,000 horizontal line */}
            <line
              x1="0"
              y1={170 - ((10000 - minEq) / Math.max(1, maxEq - minEq)) * 154 - 8}
              x2="600"
              y2={170 - ((10000 - minEq) / Math.max(1, maxEq - minEq)) * 154 - 8}
              stroke="rgba(255,255,255,0.08)"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            {baselineAgents.map((agent) => (
              <polyline
                key={agent.agentId}
                fill="none"
                stroke="#52525B"
                strokeWidth="1.1"
                strokeDasharray="4 3"
                points={buildSvgPolyline(agent.equityCurve, 600, 170, minEq, maxEq)}
              />
            ))}
            {adaptiveAgents
              .filter((a) => a.agentId !== selectedAgent?.agentId)
              .map((agent) => (
                <polyline
                  key={agent.agentId}
                  fill="none"
                  stroke="#A1A1AA"
                  strokeOpacity="0.4"
                  strokeWidth="1.2"
                  points={buildSvgPolyline(agent.equityCurve, 600, 170, minEq, maxEq)}
                />
              ))}
            {selectedAgent && (
              <polyline
                fill="none"
                stroke={selectedAgent.netProfitPct >= 0 ? '#B8FF01' : '#FB7185'}
                strokeWidth="2.2"
                points={buildSvgPolyline(selectedAgent.equityCurve, 600, 170, minEq, maxEq)}
              />
            )}
          </svg>
        </div>

        {/* Selected Agent Non-Parametric KDE + Confusion Matrix */}
        {selectedAgent && (
          <div className="lg:col-span-4 space-y-3">
            <div className="bg-[#06080D] border border-white/[0.08] rounded-xl p-3.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-zinc-400">
                <span>PNL KDE &amp; NORMALITY TEST</span>
                <span className={selectedAgent.kde.isNonNormal ? 'text-[#FFB800]' : 'text-zinc-400'}>
                  {selectedAgent.kde.isNonNormal ? 'NON-NORMAL (JB p<0.05)' : 'NEAR-GAUSSIAN'}
                </span>
              </div>
              <svg viewBox="0 0 240 62" className="w-full h-[62px] mt-1.5">
                <path
                  d={buildKdePath(selectedAgent.kde.points, 240, 62)}
                  fill="none"
                  stroke="#B8FF01"
                  strokeWidth="1.6"
                />
              </svg>
              <div className="mt-1.5 grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums text-zinc-400">
                <div>
                  SKEW <span className="text-white">{selectedAgent.kde.skewness.toFixed(2)}</span>
                </div>
                <div>
                  KURT <span className="text-white">{selectedAgent.kde.excessKurtosis.toFixed(2)}</span>
                </div>
                <div>
                  JB <span className="text-white">{selectedAgent.kde.jarqueBeraStat.toFixed(1)}</span>
                </div>
              </div>
            </div>

            <div className="bg-[#06080D] border border-white/[0.08] rounded-xl p-3.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-zinc-400 mb-2">
                <span>CLASS-1 / CLASS-0 CONFUSION</span>
                <span className="tabular-nums text-white">
                  ACC {(selectedAgent.confusion.accuracy * 100).toFixed(1)}%
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px] font-mono tabular-nums">
                <div className="p-2.5 bg-[#0E131F] border border-white/[0.08] rounded-xl">
                  <div className="text-emerald-400 font-semibold">CLASS-1 (BACK)</div>
                  <div className="mt-1 text-zinc-400">
                    P {(selectedAgent.confusion.class1Back.precision * 100).toFixed(1)}% · R{' '}
                    {(selectedAgent.confusion.class1Back.recall * 100).toFixed(1)}%
                  </div>
                  <div className="text-[#F4F6FA]">
                    F1 {selectedAgent.confusion.class1Back.f1.toFixed(3)} · TP {selectedAgent.confusion.tp} / FP{' '}
                    {selectedAgent.confusion.fp}
                  </div>
                </div>
                <div className="p-2.5 bg-[#0E131F] border border-white/[0.08] rounded-xl">
                  <div className="text-[#FFB800] font-semibold">CLASS-0 (LAY/HOLD)</div>
                  <div className="mt-1 text-zinc-400">
                    P {(selectedAgent.confusion.class0LayNoBet.precision * 100).toFixed(1)}% · R{' '}
                    {(selectedAgent.confusion.class0LayNoBet.recall * 100).toFixed(1)}%
                  </div>
                  <div className="text-[#F4F6FA]">
                    F1 {selectedAgent.confusion.class0LayNoBet.f1.toFixed(3)} · TN {selectedAgent.confusion.tn} / FN{' '}
                    {selectedAgent.confusion.fn}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Head-to-Head Leaderboard & Wilcoxon U-Test Gate */}
      <div className="overflow-x-auto border border-white/[0.08] rounded-xl bg-[#06080D]">
        <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
          <thead>
            <tr className="border-b border-white/[0.08] text-[11px] text-zinc-400 bg-[#0E131F]/60">
              <th className="py-2.5 px-3">AGENT</th>
              <th className="py-2.5 px-3">TRADES</th>
              <th className="py-2.5 px-3">NET %</th>
              <th className="py-2.5 px-3">SHARPE</th>
              <th className="py-2.5 px-3">MAX DD</th>
              <th className="py-2.5 px-3">MEAN CLV</th>
              <th className="py-2.5 px-3">ECE</th>
              <th className="py-2.5 px-3">C1-F1</th>
              <th className="py-2.5 px-3">WILCOXON WORST p</th>
              <th className="py-2.5 px-3">GATE</th>
            </tr>
          </thead>
          <tbody>
            {summary.agents.map((agent) => {
              const isSelected = agent.agentId === selectedAgent?.agentId;
              return (
                <tr
                  key={agent.agentId}
                  className={`border-b border-white/[0.06] last:border-0 ${
                    isSelected ? 'bg-[#B8FF01]/[0.06]' : ''
                  }`}
                >
                  <td className="py-2 px-3 text-white whitespace-nowrap">
                    {agent.agentId}
                    {agent.isBaseline && (
                      <span className="ml-2 text-[10px] text-zinc-500">BBE</span>
                    )}
                  </td>
                  <td className="py-2 px-3 text-zinc-400">{agent.totalTrades}</td>
                  <td
                    className={`py-2 px-3 font-semibold ${
                      agent.netProfitPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {agent.netProfitPct >= 0 ? '+' : ''}
                    {agent.netProfitPct.toFixed(2)}%
                  </td>
                  <td className="py-2 px-3 text-[#F4F6FA]">{agent.sharpeRatio.toFixed(2)}</td>
                  <td className="py-2 px-3 text-zinc-400">{agent.maxDrawdownPct.toFixed(2)}%</td>
                  <td
                    className={`py-2 px-3 ${
                      agent.meanClvPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {agent.meanClvPct >= 0 ? '+' : ''}
                    {agent.meanClvPct.toFixed(2)}%
                  </td>
                  <td className="py-2 px-3 text-zinc-400">{agent.ece.toFixed(4)}</td>
                  <td className="py-2 px-3 text-[#F4F6FA]">{agent.confusion.class1Back.f1.toFixed(3)}</td>
                  <td className="py-2 px-3 text-zinc-400">
                    {agent.isBaseline ? '—' : agent.worstBaselinePValue.toFixed(4)}
                  </td>
                  <td className="py-2 px-3 whitespace-nowrap">
                    {agent.isBaseline ? (
                      <span className="text-zinc-500">BASELINE</span>
                    ) : agent.passesStatGate ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400">
                        <CheckCircle2 className="w-3 h-3" /> PASS
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[#FFB800]">
                        <XCircle className="w-3 h-3" /> HOLD
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Hyperparameter Sweep Results (shown when populated) */}
      {summary.sweepResults.length > 0 && (
        <div className="border border-white/[0.08] rounded-xl bg-[#06080D] p-3.5">
          <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 mb-2">
            XGB-DISTILL Temporal Grid Sweep ({summary.sweepResults.length} Trials)
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px] font-mono tabular-nums">
              <thead>
                <tr className="border-b border-white/[0.08] text-zinc-500">
                  <th className="py-1.5 px-2">TRIAL</th>
                  <th className="py-1.5 px-2">ETA</th>
                  <th className="py-1.5 px-2">DEPTH</th>
                  <th className="py-1.5 px-2">COLSAMPLE</th>
                  <th className="py-1.5 px-2">GAMMA</th>
                  <th className="py-1.5 px-2">EARLY STOP</th>
                  <th className="py-1.5 px-2">CV LOGLOSS</th>
                  <th className="py-1.5 px-2">OOS NET %</th>
                  <th className="py-1.5 px-2">C1 F1</th>
                </tr>
              </thead>
              <tbody>
                {summary.sweepResults.map((row) => (
                  <tr key={row.trialId} className="border-b border-white/[0.05] last:border-0 text-zinc-400">
                    <td className="py-1.5 px-2 text-white">#{row.trialId}</td>
                    <td className="py-1.5 px-2">{row.eta}</td>
                    <td className="py-1.5 px-2">{row.maxDepth}</td>
                    <td className="py-1.5 px-2">{row.colsampleBytree}</td>
                    <td className="py-1.5 px-2">{row.gamma}</td>
                    <td className="py-1.5 px-2">R{row.earlyStoppedRound}</td>
                    <td className="py-1.5 px-2 text-emerald-400">{row.cvLogLoss.toFixed(4)}</td>
                    <td className="py-1.5 px-2 text-[#F4F6FA]">{row.oosNetProfitPct.toFixed(2)}%</td>
                    <td className="py-1.5 px-2">{row.class1F1.toFixed(3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Policy Deployment Footer Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.08]">
        <div className="text-[11px] font-mono text-zinc-400 tabular-nums">
          {summary.deployedPolicy ? (
            <span>
              ACTIVE {summary.deployedPolicy.sport} POLICY:{' '}
              <strong className="text-emerald-400">{summary.deployedPolicy.agentId}</strong> · SHA256{' '}
              <span className="text-[#F4F6FA]">{summary.deployedPolicy.provenanceHash.slice(0, 16)}…</span> · p=
              {summary.deployedPolicy.wilcoxonPValue.toFixed(4)}
            </span>
          ) : (
            <span>NO LIVE POLICY PROMOTED FOR {summary.sport} YET</span>
          )}
          {deployError && <div className="text-amber-300 mt-1">{deployError}</div>}
        </div>

        {selectedAgent && !selectedAgent.isBaseline && (
          <button
            type="button"
            disabled={deploying}
            onClick={() => onDeploy(selectedAgent.agentId as AdaptiveAgentId)}
            className="min-h-[38px] px-4 inline-flex items-center gap-2 bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] disabled:opacity-40 rounded-xl text-xs font-mono font-bold shadow-[0_0_24px_rgba(184,255,1,0.22)] whitespace-nowrap shrink-0 transition-colors"
          >
            <Rocket className="w-3.5 h-3.5" />
            <span>
              {deploying ? 'Stamping Provenance…' : `Deploy ${selectedAgent.agentId} to ${summary.sport}`}
            </span>
          </button>
        )}
      </div>
    </section>
  );
}
