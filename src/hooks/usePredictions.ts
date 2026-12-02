import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchPredictions } from '../services/api';
import type { FeedFilters, PredictionItem } from '../types/prediction';

export interface PredictionsState {
  items: PredictionItem[];
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  generatedAt: string | null;
  stale: boolean;
  failedDomains: string[];
  disclaimer: string;
  refresh: () => void;
}

const DEFAULT_DISCLAIMER =
  'Model output, not financial advice. Markets move; verify live price before staking. 18+/21+ where applicable.';

export function usePredictions(filters: FeedFilters): PredictionsState {
  const [items, setItems] = useState<PredictionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generatedAt, setGeneratedAt] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [failedDomains, setFailedDomains] = useState<string[]>([]);
  const [disclaimer, setDisclaimer] = useState(DEFAULT_DISCLAIMER);

  const abortRef = useRef<AbortController | null>(null);
  const hasLoadedRef = useRef(false);

  const load = useCallback(
    async (isManualRefresh = false) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      if (hasLoadedRef.current || isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const res = await fetchPredictions(filters, ctrl.signal);
        const list = Array.isArray(res.items) ? [...res.items] : [];

        // Client-side sort ensures consistent order even when cached responses return default order
        if (filters.sort === 'confidence') {
          list.sort((a, b) => (b.prediction?.confidence ?? 0) - (a.prediction?.confidence ?? 0));
        } else if (filters.sort === 'edge') {
          list.sort((a, b) => (b.prediction?.edge ?? -9) - (a.prediction?.edge ?? -9));
        } else if (filters.sort === 'ev') {
          list.sort((a, b) => (b.prediction?.ev ?? -9) - (a.prediction?.ev ?? -9));
        }

        setItems(list);
        setGeneratedAt(res.generatedAt || new Date().toISOString());
        setStale(Boolean(res.stale));
        setFailedDomains(res.failedDomains || []);
        if (res.disclaimer) setDisclaimer(res.disclaimer);
        hasLoadedRef.current = true;
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to reach prediction feed.');
      } finally {
        if (abortRef.current === ctrl) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [
      filters.domain,
      filters.q,
      filters.verdict,
      filters.market,
      filters.minConfidence,
      filters.sort,
    ]
  );

  // Debounce search typing while responding immediately to filter/tab changes
  const prevQRef = useRef(filters.q);
  useEffect(() => {
    const qChanged = prevQRef.current !== filters.q;
    prevQRef.current = filters.q;

    if (qChanged) {
      const timer = setTimeout(() => {
        void load(false);
      }, 280);
      return () => clearTimeout(timer);
    }

    void load(false);
    return undefined;
  }, [load, filters.q]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const refresh = useCallback(() => {
    void load(true);
  }, [load]);

  return {
    items,
    loading,
    refreshing,
    error,
    generatedAt,
    stale,
    failedDomains,
    disclaimer,
    refresh,
  };
}
