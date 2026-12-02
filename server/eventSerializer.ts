import { type PredictionItem, type PredictionSignal } from '../src/types/prediction.ts';

export type ViewerTier = 'anonymous' | 'free' | 'pro' | 'admin';

export function serializeEventForClient(item: PredictionItem, viewerTier: ViewerTier): PredictionItem {
  const isGated = viewerTier === 'anonymous' || viewerTier === 'free';
  const gatingEnabled = process.env.ENABLE_EVENT_TIER_GATING !== 'false';

  // Deep clone to avoid mutating the cached internal object
  const serialized = JSON.parse(JSON.stringify(item)) as PredictionItem;

  if (serialized.prediction && serialized.prediction.signals) {
    serialized.prediction.signals = serialized.prediction.signals.map((s: PredictionSignal) => {
      if (viewerTier !== 'admin') {
        // Strip IP
        delete (s as any).weight;
        delete (s as any).quality;
        delete (s as any).prob;
      }
      return s;
    });
  }

  if (serialized.audit) {
    if (viewerTier !== 'admin') {
      delete (serialized.audit as any).rawProb;
      delete (serialized.audit as any).refusalGates;
      delete (serialized.audit as any).refusalReasons;
      // Also clean up rationale strings to remove raw lambda parameters if they exist
    }
  }

  if (isGated && gatingEnabled) {
    // Strip actionable multi-market IP
    if (serialized.markets) {
      for (const k of Object.keys(serialized.markets)) {
        const entry = serialized.markets[k as keyof typeof serialized.markets];
        if (entry) {
          delete (entry as any).edge_pct;
          delete (entry as any).ev_pct;
          delete (entry as any).stake_units;
          (entry as any).locked = true;
        }
      }
    }
    if (serialized.prediction) {
      delete (serialized.prediction as any).alternatives;
      delete (serialized.prediction as any).stakeUnits;
      delete (serialized.prediction as any).ev;
      delete (serialized.prediction as any).edge;
    }
    
    // Stub metadata for frontend handling
    (serialized as any).meta = { tier: 'free', gatedMarkets: true };
  }

  return serialized;
}
