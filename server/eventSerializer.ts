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
    }
  }

  const shouldGateMarkets = isGated && gatingEnabled;

  if (serialized.markets && typeof serialized.markets === 'object') {
    for (const [marketKey, marketVal] of Object.entries(serialized.markets as Record<string, any>)) {
      if (!marketVal || typeof marketVal !== 'object') continue;
      
      if (shouldGateMarkets) {
        (serialized.markets as Record<string, any>)[marketKey] = {
          locked: true,
          market_type: marketVal.market_type ?? marketKey,
          verdict: marketVal.verdict ?? 'pass',
        };
      } else if (viewerTier !== 'admin' && Array.isArray(marketVal.signals)) {
        // Strip weight, quality, prob from ALL nested market signals dynamically
        marketVal.signals = marketVal.signals.map(
          ({ weight: _w, quality: _q, prob: _p, ...safeSignal }: Record<string, unknown>) => safeSignal
        );
      }
    }
  }

  if (shouldGateMarkets) {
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
