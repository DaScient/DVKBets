import fs from 'fs';

const oldStr = `export function applyPostGateAuditToItem(
  item: PredictionItem,
  audit: CalibratedAudit
): PredictionItem {
  const gatedVerdict: 'bet' | 'lean' | 'pass' =
    audit.auditedStatus === 'qualifies' && audit.refusalGates.length === 0
      ? 'bet'
      : audit.auditedStatus === 'lean'
        ? 'lean'
        : 'pass';

  const nextStatus =
    audit.isExpiredOrLive && (!item.status?.state || item.status.state === 'pre')
      ? {
          ...item.status,
          state: 'in',
          detail: 'LIVE / EXPIRED (cutoff reached)',
        }
      : item.status;

  const nextBand =
    gatedVerdict === 'pass' && (item.prediction.band === 'high' || item.prediction.band === 'strong')
      ? 'review'
      : item.prediction.band;

  const activeMarketKey = (item.selected_pick?.market_type || audit.market || item.prediction.market) as keyof NonNullable<
    PredictionItem['markets']
  >;
  const gameWideBlock =
    audit.isExpiredOrLive ||
    audit.refusalGates.includes('SIGN_MISMATCH') ||
    audit.refusalGates.includes('LOW_DATA_QUALITY') ||
    audit.refusalGates.includes('LIVE_OR_EXPIRED');
  const nextMarkets = item.markets ? { ...item.markets } : undefined;
  if (nextMarkets) {
    if (gameWideBlock) {
      for (const k of Object.keys(nextMarkets) as Array<keyof typeof nextMarkets>) {
        const entry = nextMarkets[k];
        if (entry && entry.verdict === 'bet') {
          nextMarkets[k] = { ...entry, verdict: 'pass', stake_units: 0, band: nextBand };
        }
      }
    }
    if (nextMarkets[activeMarketKey]) {
      const existing = nextMarkets[activeMarketKey]!;
      nextMarkets[activeMarketKey] = {
        ...existing,
        model_prob: audit.calibratedProb,
        market_devigged_prob: audit.deviggedImpliedProb,
        edge_pct: audit.calibratedEdge != null ? Number((audit.calibratedEdge * 100).toFixed(1)) : null,
        ev_pct: audit.calibratedEv != null ? Number((audit.calibratedEv * 100).toFixed(1)) : null,
        stake_units: audit.calibratedStakeUnits,
        verdict: gatedVerdict,
        band: nextBand,
        data_quality: audit.dataQuality,
      };
    }
  }`;

const newStr = `function syncRationaleString(rationale: string[] | undefined, prob: number, edge: number | null, ev: number | null): string[] {
  if (!rationale) return [];
  return rationale.map((str) => {
    let res = str;
    res = res.replace(/vs model \\d+(?:\\.\\d+)?%/, \`vs model \${(prob * 100).toFixed(1)}%\`);
    if (edge != null) {
      res = res.replace(/— edge [+-]?\\d+(?:\\.\\d+)?%/, \`— edge \${edge >= 0 ? '+' : ''}\${(edge * 100).toFixed(1)}%\`);
    }
    if (ev != null) {
      res = res.replace(/\\(EV [+-]?\\d+(?:\\.\\d+)?%\\)/, \`(EV \${ev >= 0 ? '+' : ''}\${(ev * 100).toFixed(1)}%)\`);
    }
    return res;
  });
}

export function applyPostGateAuditToItem(
  item: PredictionItem,
  audit: CalibratedAudit
): PredictionItem {
  const gatedVerdict: 'bet' | 'lean' | 'pass' =
    audit.auditedStatus === 'qualifies' && audit.refusalGates.length === 0
      ? 'bet'
      : audit.auditedStatus === 'lean'
        ? 'lean'
        : 'pass';

  const nextStatus =
    audit.isExpiredOrLive && (!item.status?.state || item.status.state === 'pre')
      ? {
          ...item.status,
          state: 'in',
          detail: 'LIVE / EXPIRED (cutoff reached)',
        }
      : item.status;

  const nextBand =
    gatedVerdict === 'pass' && (item.prediction.band === 'high' || item.prediction.band === 'strong')
      ? 'review'
      : item.prediction.band;

  const activeMarketKey = (item.selected_pick?.market_type || audit.market || item.prediction.market) as keyof NonNullable<
    PredictionItem['markets']
  >;
  const gameWideBlock =
    audit.isExpiredOrLive ||
    audit.refusalGates.includes('SIGN_MISMATCH') ||
    audit.refusalGates.includes('LOW_DATA_QUALITY') ||
    audit.refusalGates.includes('LIVE_OR_EXPIRED');
  
  const nextMarkets = item.markets ? { ...item.markets } : undefined;
  if (nextMarkets) {
    if (gameWideBlock) {
      for (const k of Object.keys(nextMarkets) as Array<keyof typeof nextMarkets>) {
        const entry = nextMarkets[k];
        if (entry && entry.verdict === 'bet') {
          nextMarkets[k] = { ...entry, verdict: 'pass', stake_units: 0, band: nextBand };
        }
      }
    }
    
    // Sync numerical fields and rationale text for ALL markets for consistency
    for (const k of Object.keys(nextMarkets) as Array<keyof typeof nextMarkets>) {
      const entry = nextMarkets[k];
      if (!entry) continue;

      let mAudit = audit;
      if (k !== activeMarketKey) {
        // Run audit on alternative market strictly to retrieve calibrated edge/ev/prob
        const mockItem = { 
          ...item, 
          selected_pick: { 
            market_type: k, 
            selection_side: entry.selection_side || item.prediction.pick,
            selection: entry.selection || item.prediction.pickName,
            line_value: entry.line ?? item.prediction.line 
          },
          prediction: {
            ...item.prediction,
            market: k,
            pick: entry.selection_side || item.prediction.pick,
            pickName: entry.selection || item.prediction.pickName,
            line: entry.line ?? item.prediction.line
          }
        };
        mAudit = auditPredictionItem(mockItem as PredictionItem, { 
          // Re-use same options if available on audit, though it's primarily health/timestamp
        }); 
      }
      
      const mGatedVerdict = mAudit.auditedStatus === 'qualifies' && mAudit.refusalGates.length === 0
        ? 'bet' : mAudit.auditedStatus === 'lean' ? 'lean' : 'pass';
      
      const mBand = mGatedVerdict === 'pass' && (entry.band === 'high' || entry.band === 'strong') 
        ? 'review' : entry.band;

      nextMarkets[k] = {
        ...entry,
        model_prob: mAudit.calibratedProb,
        market_devigged_prob: mAudit.deviggedImpliedProb,
        edge_pct: mAudit.calibratedEdge != null ? Number((mAudit.calibratedEdge * 100).toFixed(1)) : null,
        ev_pct: mAudit.calibratedEv != null ? Number((mAudit.calibratedEv * 100).toFixed(1)) : null,
        stake_units: mAudit.calibratedStakeUnits,
        verdict: gameWideBlock && entry.verdict === 'bet' ? 'pass' : mGatedVerdict,
        band: gameWideBlock && entry.verdict === 'bet' ? nextBand : mBand,
        data_quality: mAudit.dataQuality,
        rationale: syncRationaleString(entry.rationale, mAudit.calibratedProb, mAudit.calibratedEdge, mAudit.calibratedEv)
      };
    }
  }`;

const file = fs.readFileSync('server/dvkMath.ts', 'utf8');
fs.writeFileSync('server/dvkMath.ts', file.replace(oldStr, newStr));
