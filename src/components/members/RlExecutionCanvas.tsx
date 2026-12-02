import { useEffect, useRef } from 'react';
import type { ArenaAgentResult, ClaimAuditRow } from '../../lib/rl/types';

interface RlExecutionCanvasProps {
  agent: ArenaAgentResult | null;
  latestAudit: ClaimAuditRow | null;
}

function resolveCanvasActionProbs(latestAudit: ClaimAuditRow | null): {
  pBack: number;
  pLay: number;
  pAbstain: number;
} {
  const action = latestAudit?.agentAction;
  const activeSide = action?.side ?? 'ABSTAIN';
  const rawBack = action && Number.isFinite(action.backProb) ? Math.max(0, action.backProb) : 0.5;
  const hasLay = action?.layProb != null && Number.isFinite(action.layProb);
  const hasAbstain = action?.abstainProb != null && Number.isFinite(action.abstainProb);

  const rawAbstain = hasAbstain
    ? Math.max(0, action!.abstainProb!)
    : hasLay
      ? Math.max(0, 1 - rawBack - Math.max(0, action!.layProb!))
      : activeSide === 'ABSTAIN'
        ? 0.65
        : 0.15;
  const rawLay = hasLay
    ? Math.max(0, action!.layProb!)
    : Math.max(0, (1 - rawBack) * (1 - Math.min(0.95, rawAbstain)));

  const total = rawBack + rawLay + rawAbstain;
  if (!Number.isFinite(total) || total <= 0) {
    return { pBack: 1 / 3, pLay: 1 / 3, pAbstain: 1 / 3 };
  }
  return {
    pBack: rawBack / total,
    pLay: rawLay / total,
    pAbstain: rawAbstain / total,
  };
}

export function RlExecutionCanvas({ agent, latestAudit }: RlExecutionCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isGbdt = agent?.agentId === 'XGB-DISTILL';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !agent) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 640;
    const height = canvas.clientHeight || 220;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#06080D';
    ctx.fillRect(0, 0, width, height);

    // Subtle 1px structural grid lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.lineWidth = 1;
    for (let x = 40; x < width; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 32; y < height; y += 36) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    if (isGbdt) {
      // Draw GBDT sequential boosted ensemble residual convergence + split weights
      const features = (agent.fScores ?? []).slice(0, 7);
      const barStartX = 16;
      const barWidthMax = width * 0.44;

      ctx.font = '10px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#A1A1AA';
      ctx.fillText('TOP-20% DISTILLED SPLIT F-SCORES', barStartX, 20);

      const maxF = Math.max(1, ...features.map((f) => f.fScore));
      features.forEach((feat, idx) => {
        const y = 34 + idx * 24;
        const ratio = feat.fScore / maxF;
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(barStartX, y + 4, barWidthMax, 8);
        ctx.fillStyle = idx === 0 ? '#B8FF01' : idx < 3 ? '#F4F6FA' : '#A1A1AA';
        ctx.fillRect(barStartX, y + 4, Math.max(2, barWidthMax * ratio), 8);

        ctx.fillStyle = '#F4F6FA';
        ctx.fillText(feat.feature, barStartX, y + 1);
        ctx.fillStyle = '#A1A1AA';
        const label = `F=${feat.fScore} (${feat.normalizedPct.toFixed(1)}%)`;
        ctx.fillText(label, barStartX + barWidthMax + 8, y + 11);
      });

      // Right pane: Tree ensemble early stopping + Class-1 vs Class-0 probability gate
      const rightX = width * 0.64;
      ctx.fillStyle = '#A1A1AA';
      ctx.fillText('ENSEMBLE MARGIN & GATE', rightX, 20);

      const { pBack, pLay, pAbstain } = resolveCanvasActionProbs(latestAudit);
      const tiers: Array<{ label: string; value: number; color: string }> = [
        { label: 'CLASS-1 BACK', value: pBack, color: '#B8FF01' },
        { label: 'CLASS-0 LAY', value: pLay, color: '#FB7185' },
        { label: 'ABSTAIN / NO-BET', value: pAbstain, color: '#FFB800' },
        {
          label: 'EARLY-STOP HORIZON',
          value: Math.min(1, (agent.earlyStoppedRound ?? 12) / 42),
          color: '#F4F6FA',
        },
      ];

      tiers.forEach((t, idx) => {
        const y = 40 + idx * 42;
        const bw = Math.max(80, width - rightX - 20);
        ctx.fillStyle = '#A1A1AA';
        ctx.fillText(`${t.label}: ${(t.value * 100).toFixed(1)}%`, rightX, y);
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(rightX, y + 8, bw, 10);
        ctx.fillStyle = t.color;
        ctx.fillRect(rightX, y + 8, Math.max(2, bw * t.value), 10);
      });
      return;
    }

    // RL Actor-Critic Architecture Graph: State Nodes -> Weight Edges -> Action Tuple
    const weights = agent.parameterVector ?? [];
    const stateLabels = [
      'devig_edge',
      'mkt_prob',
      'progress',
      'rank_vel',
      'steam_pts',
      'fade_gap',
      'epist_unc',
      'exposure',
    ];
    const weightIndices = [0, 1, 3, 6, 7, 8, 9, 11];
    const maxW = Math.max(1, ...weightIndices.map((i) => Math.abs(weights[i] ?? 0)));

    const col1X = 36;
    const col2X = width * 0.44;
    const col3X = width * 0.78;

    ctx.font = '10px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#A1A1AA';
    ctx.fillText('STATE VECTOR s_t', 14, 18);
    ctx.fillText('ACTOR POLICY θ', col2X - 36, 18);
    ctx.fillText('JOINT ACTION a_t', col3X - 24, 18);

    const hiddenNodes = [
      { label: 'ACTOR μ', y: height * 0.34, val: latestAudit?.agentAction.backProb ?? 0.5 },
      { label: 'CRITIC V', y: height * 0.68, val: Math.tanh((latestAudit?.agentAction.valueEstimate ?? 0) / 3) * 0.5 + 0.5 },
    ];

    // Draw edges from state nodes to actor/critic hidden nodes weighted by real learned weights
    stateLabels.forEach((lbl, idx) => {
      const y1 = 36 + idx * 22;
      const wVal = weights[weightIndices[idx]] ?? 0;
      const mag = Math.min(1, Math.abs(wVal) / maxW);

      hiddenNodes.forEach((hn) => {
        ctx.beginPath();
        ctx.moveTo(col1X + 8, y1);
        ctx.lineTo(col2X - 10, hn.y);
        ctx.strokeStyle =
          wVal >= 0
            ? `rgba(184, 255, 1, ${(0.14 + mag * 0.65).toFixed(2)})`
            : `rgba(251, 113, 133, ${(0.14 + mag * 0.65).toFixed(2)})`;
        ctx.lineWidth = 0.8 + mag * 1.8;
        ctx.stroke();
      });

      // State node dot + label
      ctx.fillStyle = wVal >= 0 ? '#B8FF01' : '#FB7185';
      ctx.fillRect(col1X - 3, y1 - 3, 6, 6);
      ctx.fillStyle = '#A1A1AA';
      ctx.fillText(`${lbl} (${wVal.toFixed(1)})`, col1X + 12, y1 + 3);
    });

    const { pBack, pLay, pAbstain } = resolveCanvasActionProbs(latestAudit);
    const activeSide = latestAudit?.agentAction.side ?? 'ABSTAIN';
    const actionNodes = [
      { side: 'BACK', y: height * 0.28, prob: pBack, color: '#B8FF01' },
      { side: 'LAY_FADE', y: height * 0.52, prob: pLay, color: '#FB7185' },
      { side: 'ABSTAIN', y: height * 0.76, prob: pAbstain, color: '#FFB800' },
    ];

    hiddenNodes.forEach((hn) => {
      actionNodes.forEach((an) => {
        ctx.beginPath();
        ctx.moveTo(col2X + 12, hn.y);
        ctx.lineTo(col3X - 12, an.y);
        const active = activeSide === an.side;
        ctx.strokeStyle = active ? an.color : 'rgba(255,255,255,0.10)';
        ctx.lineWidth = active ? 2 : 0.8;
        ctx.stroke();
      });

      ctx.fillStyle = '#0E131F';
      ctx.fillRect(col2X - 14, hn.y - 12, 28, 24);
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1;
      ctx.strokeRect(col2X - 14, hn.y - 12, 28, 24);
      ctx.fillStyle = '#F4F6FA';
      ctx.fillText(hn.label.slice(0, 5), col2X - 11, hn.y + 3);
    });

    actionNodes.forEach((an) => {
      const isSelected = activeSide === an.side;
      ctx.fillStyle = isSelected ? an.color : '#52525B';
      ctx.fillRect(col3X - 5, an.y - 5, 10, 10);
      ctx.fillStyle = isSelected ? '#FFFFFF' : '#A1A1AA';
      const tierStr = isSelected && latestAudit ? ` · ${latestAudit.agentAction.stakeTier}x` : '';
      ctx.fillText(`${an.side} ${(an.prob * 100).toFixed(0)}%${tierStr}`, col3X + 12, an.y + 3);
    });
  }, [agent, isGbdt, latestAudit]);

  if (!agent) return null;

  return (
    <section className="bg-[#0E131F] border border-white/[0.08] rounded-2xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
        <div>
          <h2 className="text-[11px] font-mono uppercase tracking-wider text-white font-semibold">
            {isGbdt ? 'XGB-DISTILL Boosted Horizon & F-Score Attribution' : `${agent.agentId} Actor-Critic Policy Graph`}
          </h2>
          <p className="text-[11px] font-mono text-zinc-400 mt-0.5 tabular-nums">
            {isGbdt
              ? `Early-stopped round ${agent.earlyStoppedRound ?? 0} · Val LogLoss ${(agent.validationLogLoss ?? 0).toFixed(4)} · Top-20% Filtered`
              : `Last TD error δ_t = ${(agent.lastTdError ?? 0).toFixed(4)} · Class-1 BACK F1 = ${agent.confusion.class1Back.f1.toFixed(3)}`}
          </p>
        </div>

        <div className="flex items-center gap-4 text-[11px] font-mono text-zinc-400 tabular-nums">
          <span>
            BACK <strong className="text-emerald-400">{agent.backCount}</strong>
          </span>
          <span>
            LAY <strong className="text-rose-400">{agent.layFadeCount}</strong>
          </span>
          <span>
            ABSTAIN <strong className="text-[#FFB800]">{agent.abstainCount}</strong>
          </span>
        </div>
      </div>

      <div className="mt-3">
        <canvas
          ref={canvasRef}
          className="w-full h-[220px] block rounded-xl border border-white/[0.08]"
        />
      </div>
    </section>
  );
}
