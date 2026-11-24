import { useCallback, useEffect, useRef, useState } from 'react';
import {
  askLiveDesk,
  fetchEngineStatus,
  fetchSlateInsights,
} from '../services/insightsApi';
import type {
  AskInsightResponse,
  EngineStatusResponse,
  InsightEngineMode,
  SlateInsightsResponse,
} from '../types/insights';
import type { PredictionItem, StreamMover } from '../types/prediction';

export interface SlateBriefingState {
  status: EngineStatusResponse | null;
  mode: InsightEngineMode;
  setMode: (mode: InsightEngineMode) => void;
  briefing: SlateInsightsResponse | null;
  loading: boolean;
  error: string | null;
  generate: (overrideMode?: InsightEngineMode) => Promise<void>;
  qaAnswer: AskInsightResponse | null;
  qaQuestion: string;
  qaLoading: boolean;
  qaError: string | null;
  askQuestion: (question: string) => Promise<void>;
}

export function useSlateBriefing(
  domain: string,
  items: PredictionItem[],
  movers: StreamMover[]
): SlateBriefingState {
  const [status, setStatus] = useState<EngineStatusResponse | null>(null);
  const [mode, setMode] = useState<InsightEngineMode>('dual');
  const [briefing, setBriefing] = useState<SlateInsightsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [qaAnswer, setQaAnswer] = useState<AskInsightResponse | null>(null);
  const [qaQuestion, setQaQuestion] = useState('');
  const [qaLoading, setQaLoading] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);

  const briefingAbortRef = useRef<AbortController | null>(null);
  const qaAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchEngineStatus(ctrl.signal)
      .then((res) => {
        setStatus(res);
        // Automatically align default mode if only one engine is configured
        if (res.gemini.configured && !res.deepseek.configured) {
          setMode('gemini');
        } else if (!res.gemini.configured && res.deepseek.configured) {
          setMode('deepseek');
        }
      })
      .catch(() => {
        // Ignore transient status fetch failure
      });
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    return () => {
      briefingAbortRef.current?.abort();
      qaAbortRef.current?.abort();
    };
  }, []);

  const generate = useCallback(
    async (overrideMode?: InsightEngineMode) => {
      if (items.length === 0 && movers.length === 0) {
        setError('Wait for the live feed to load before generating a predictive briefing.');
        return;
      }

      briefingAbortRef.current?.abort();
      const ctrl = new AbortController();
      briefingAbortRef.current = ctrl;

      const activeMode = overrideMode ?? mode;
      setLoading(true);
      setError(null);

      try {
        const res = await fetchSlateInsights(
          {
            domain,
            items: items.slice(0, 24),
            movers: movers.slice(0, 15),
            mode: activeMode,
          },
          ctrl.signal
        );
        if (res.ok) {
          setBriefing(res);
        } else {
          setError(res.error || 'Unable to generate live briefing.');
        }
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to reach intelligence server.');
      } finally {
        if (briefingAbortRef.current === ctrl) {
          setLoading(false);
        }
      }
    },
    [domain, items, movers, mode]
  );

  const askQuestion = useCallback(
    async (question: string) => {
      const trimmed = question.trim();
      if (!trimmed) return;

      qaAbortRef.current?.abort();
      const ctrl = new AbortController();
      qaAbortRef.current = ctrl;

      setQaQuestion(trimmed);
      setQaLoading(true);
      setQaError(null);

      try {
        const res = await askLiveDesk(
          {
            question: trimmed,
            mode,
            scope: 'slate',
            items: items.slice(0, 20),
            movers: movers.slice(0, 12),
          },
          ctrl.signal
        );
        if (res.ok) {
          setQaAnswer(res);
        } else {
          setQaError(res.error || 'Unable to answer question right now.');
        }
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        setQaError(err instanceof Error ? err.message : 'Unable to reach intelligence desk.');
      } finally {
        if (qaAbortRef.current === ctrl) {
          setQaLoading(false);
        }
      }
    },
    [items, movers, mode]
  );

  return {
    status,
    mode,
    setMode,
    briefing,
    loading,
    error,
    generate,
    qaAnswer,
    qaQuestion,
    qaLoading,
    qaError,
    askQuestion,
  };
}
