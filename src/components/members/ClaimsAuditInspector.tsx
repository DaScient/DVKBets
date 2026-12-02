import type { ClaimAuditRow } from '../../lib/rl/types';

interface ClaimsAuditInspectorProps {
  rows: readonly ClaimAuditRow[];
  agentId: string;
}

export function ClaimsAuditInspector({ rows, agentId }: ClaimsAuditInspectorProps) {
  return (
    <section className="bg-[#0E131F] border border-white/[0.08] rounded-2xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
        <div>
          <h2 className="text-[11px] font-mono uppercase tracking-wider text-white font-semibold">
            Counterfactual Claims &amp; Gradient Update Ledger
          </h2>
          <p className="text-[11px] font-mono text-zinc-400 mt-0.5 tabular-nums">
            Showing latest {rows.length} out-of-sample settled transitions for {agentId} · Strictly zero lookahead
          </p>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto max-h-[320px] overflow-y-auto border border-white/[0.08] rounded-xl bg-[#06080D]">
        <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
          <thead className="sticky top-0 bg-[#0E131F] border-b border-white/[0.08] text-zinc-400">
            <tr>
              <th className="py-2 px-2.5">EVENT</th>
              <th className="py-2 px-2.5">MKT</th>
              <th className="py-2 px-2.5">DVK CLAIM</th>
              <th className="py-2 px-2.5">AGENT ACTION</th>
              <th className="py-2 px-2.5">EDGE</th>
              <th className="py-2 px-2.5">CLOSE / CLV</th>
              <th className="py-2 px-2.5">CLASS</th>
              <th className="py-2 px-2.5">ΔW ($)</th>
              <th className="py-2 px-2.5">||Δθ||₂</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const sideColor =
                row.agentAction.side === 'BACK'
                  ? 'text-emerald-400'
                  : row.agentAction.side === 'LAY_FADE'
                    ? 'text-rose-400'
                    : 'text-[#FFB800]';
              const tagColor =
                row.confusionTag === 'TP' || row.confusionTag === 'TN'
                  ? 'text-emerald-400'
                  : row.confusionTag === 'FP' || row.confusionTag === 'FN'
                    ? 'text-rose-400'
                    : 'text-zinc-400';

              return (
                <tr key={row.claimId} className="border-b border-white/[0.05] last:border-0 hover:bg-white/[0.03]">
                  <td className="py-1.5 px-2.5 text-[#F4F6FA] whitespace-nowrap">{row.eventName}</td>
                  <td className="py-1.5 px-2.5 text-zinc-400 uppercase">{row.marketType}</td>
                  <td className="py-1.5 px-2.5 text-zinc-400 whitespace-nowrap">
                    {row.dvkOriginalSide} ({row.dvkOriginalUnits.toFixed(1)}u)
                  </td>
                  <td className={`py-1.5 px-2.5 whitespace-nowrap ${sideColor}`}>
                    {row.agentAction.side} · {row.agentAction.stakeTier}x
                  </td>
                  <td className="py-1.5 px-2.5 text-[#F4F6FA]">
                    {row.deviggedEdge >= 0 ? '+' : ''}
                    {(row.deviggedEdge * 100).toFixed(2)}pp
                  </td>
                  <td className="py-1.5 px-2.5 text-zinc-400 whitespace-nowrap">
                    {row.closingDecimalOdds.toFixed(2)} ({row.clvPct >= 0 ? '+' : ''}
                    {row.clvPct.toFixed(1)}%)
                  </td>
                  <td className={`py-1.5 px-2.5 font-semibold ${tagColor}`}>{row.confusionTag}</td>
                  <td
                    className={`py-1.5 px-2.5 ${
                      row.netBankrollDelta > 0
                        ? 'text-emerald-400'
                        : row.netBankrollDelta < 0
                          ? 'text-rose-400'
                          : 'text-zinc-400'
                    }`}
                  >
                    {row.netBankrollDelta >= 0 ? '+' : ''}
                    {row.netBankrollDelta.toFixed(2)}
                  </td>
                  <td className="py-1.5 px-2.5 text-zinc-400">{row.parameterDeltaL2.toFixed(4)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
