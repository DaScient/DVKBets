import { useCallback, useEffect, useRef, useState } from 'react';
import { STREAM_ENDPOINT } from '../services/api';
import type { StreamMover, StreamMoversPayload } from '../types/prediction';

export type StreamStatus = 'connecting' | 'live' | 'reconnecting' | 'paused' | 'error';

export interface MoversStreamState {
  movers: StreamMover[];
  status: StreamStatus;
  lastTickTs: number | null;
  tickCount: number;
  stale: boolean;
  errorMessage: string | null;
  paused: boolean;
  togglePause: () => void;
  reconnect: () => void;
}

export function useMoversStream(): MoversStreamState {
  const [movers, setMovers] = useState<StreamMover[]>([]);
  const [status, setStatus] = useState<StreamStatus>('connecting');
  const [lastTickTs, setLastTickTs] = useState<number | null>(null);
  const [tickCount, setTickCount] = useState(0);
  const [stale, setStale] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [nonce, setNonce] = useState(0);

  const prevSnapshotRef = useRef<Map<string, { confidence: number; prob: number }>>(new Map());

  useEffect(() => {
    if (paused) {
      setStatus('paused');
      return undefined;
    }

    setStatus('connecting');
    setErrorMessage(null);

    let es: EventSource | null = null;
    try {
      es = new EventSource(STREAM_ENDPOINT);
    } catch (err) {
      setStatus('error');
      setErrorMessage(err instanceof Error ? err.message : 'Unable to open live stream.');
      return undefined;
    }

    const onHello = () => {
      setStatus('live');
      setErrorMessage(null);
    };

    const onMovers = (event: MessageEvent) => {
      try {
        const payload = JSON.parse(event.data) as StreamMoversPayload;
        const incoming = Array.isArray(payload.items) ? payload.items : [];

        const prevMap = prevSnapshotRef.current;
        const enriched: StreamMover[] = incoming.map((item) => {
          const prev = prevMap.get(item.id);
          return {
            ...item,
            confidenceDelta: prev ? item.confidence - prev.confidence : 0,
            probDelta: prev ? Number((item.prob - prev.prob).toFixed(3)) : 0,
          };
        });

        const nextMap = new Map<string, { confidence: number; prob: number }>();
        for (const item of incoming) {
          nextMap.set(item.id, { confidence: item.confidence, prob: item.prob });
        }
        prevSnapshotRef.current = nextMap;

        setMovers(enriched);
        setLastTickTs(payload.ts || Date.now());
        setStale(Boolean(payload.stale));
        setTickCount((c) => c + 1);
        setStatus('live');
        setErrorMessage(null);
      } catch {
        // Ignore malformed tick payloads gracefully
      }
    };

    const onPing = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data) as { ts?: number };
        if (data.ts) setLastTickTs(data.ts);
      } catch {
        // Ignore
      }
      setStatus('live');
    };

    const onStreamErrorEvent = (event: MessageEvent) => {
      if (event.data) {
        try {
          const data = JSON.parse(event.data) as { message?: string };
          if (data.message) setErrorMessage(data.message);
        } catch {
          // Ignore
        }
      }
    };

    es.addEventListener('hello', onHello);
    es.addEventListener('movers', onMovers);
    es.addEventListener('ping', onPing);
    es.addEventListener('error', onStreamErrorEvent);

    es.onopen = () => {
      setStatus('live');
      setErrorMessage(null);
    };

    es.onerror = () => {
      // EventSource automatically attempts reconnection when readyState is CONNECTING
      if (es && es.readyState === EventSource.CLOSED) {
        setStatus('error');
        setErrorMessage('Stream closed by server.');
      } else {
        setStatus('reconnecting');
      }
    };

    return () => {
      if (es) {
        es.removeEventListener('hello', onHello);
        es.removeEventListener('movers', onMovers);
        es.removeEventListener('ping', onPing);
        es.removeEventListener('error', onStreamErrorEvent);
        es.close();
      }
    };
  }, [paused, nonce]);

  const togglePause = useCallback(() => {
    setPaused((p) => !p);
  }, []);

  const reconnect = useCallback(() => {
    setPaused(false);
    setNonce((n) => n + 1);
  }, []);

  return {
    movers,
    status,
    lastTickTs,
    tickCount,
    stale,
    errorMessage,
    paused,
    togglePause,
    reconnect,
  };
}
