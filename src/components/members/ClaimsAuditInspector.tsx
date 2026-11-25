import type { ClaimAuditRow } from '../../lib/rl/types';

interface ClaimsAuditInspectorProps {
  rows: readonly ClaimAuditRow[];
  agentId: string;
}

export function ClaimsAuditInspector({ rows, agentId }: ClaimsAuditInspectorProps) {
  return (
    <section className="bg-[#0E1014] border border-white/[0.08] rounded-md p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
        <div>
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#F3F4F6]">
            Counterfactual Claims &amp; Gradient Update Ledger
          </h2>
          <p className="text-[11px] font-mono text-[#9CA3AF] mt-0.5 tabular-nums">
            Showing latest {rows.length} out-of-sample settled transitions for {agentId} · Strictly zero lookahead
          </p>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto max-h-[320px] overflow-y-auto border border-white/[0.06] rounded bg-[#090A0C]">
        <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
          <thead className="sticky top-0 bg-[#0E1014] border-b border-white/[0.08] text-[#9CA3AF]">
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
                  ? 'text-[#10B981]'
                  : row.agentAction.side === 'LAY_FADE'
                    ? 'text-[#EF4444]'
                    : 'text-[#F59E0B]';
              const tagColor =
                row.confusionTag === 'TP' || row.confusionTag === 'TN'
                  ? 'text-[#10B981]'
                  : row.confusionTag === 'FP' || row.confusionTag === 'FN'
                    ? 'text-[#EF4444]'
                    : 'text-[#9CA3AF]';

              return (
                <tr key={row.claimId} className="border-b border-white/[0.04] last:border-0 hover:bg-white/[0.02]">
                  <td className="py-1.5 px-2.5 text-[#F3F4F6] whitespace-nowrap">{row.eventName}</td>
                  <td className="py-1.5 px-2.5 text-[#9CA3AF] uppercase">{row.marketType}</td>
                  <td className="py-1.5 px-2.5 text-[#9CA3AF] whitespace-nowrap">
                    {row.dvkOriginalSide} ({row.dvkOriginalUnits.toFixed(1)}u)
                  </td>
                  <td className={`py-1.5 px-2.5 whitespace-nowrap ${sideColor}`}>
                    {row.agentAction.side} · {row.agentAction.stakeTier}x
                  </td>
                  <td className="py-1.5 px-2.5 text-[#F3F4F6]">
                    {row.deviggedEdge >= 0 ? '+' : ''}
                    {(row.deviggedEdge * 100).toFixed(2)}pp
                  </td>
                  <td className="py-1.5 px-2.5 text-[#9CA3AF] whitespace-nowrap">
                    {row.closingDecimalOdds.toFixed(2)} ({row.clvPct >= 0 ? '+' : ''}
                    {row.clvPct.toFixed(1)}%)
                  </td>
                  <td className={`py-1.5 px-2.5 font-semibold ${tagColor}`}>{row.confusionTag}</td>
                  <td
                    className={`py-1.5 px-2.5 ${
                      row.netBankrollDelta > 0
                        ? 'text-[#10B981]'
                        : row.netBankrollDelta < 0
                          ? 'text-[#EF4444]'
                          : 'text-[#9CA3AF]'
                    }`}
                  >
                    {row.netBankrollDelta >= 0 ? '+' : ''}
                    {row.netBankrollDelta.toFixed(2)}
                  </td>
                  <td className="py-1.5 px-2.5 text-[#9CA3AF]">{row.parameterDeltaL2.toFixed(4)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
