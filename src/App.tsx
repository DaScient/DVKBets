import {
  CreditCard,
  Lock,
  MessageSquare,
  Plus,
  Rss,
  Search,
  ShieldCheck,
  TableProperties,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArticleReader } from './components/ArticleReader';
import { DonationModal } from './components/DonationModal';
import { FeedItemRow } from './components/FeedItemRow';
import { IntelCenter } from './components/IntelCenter';
import {
  LegalComplianceModal,
  type LegalDocSection,
} from './components/LegalComplianceModal';
import { LiveMoversPanel } from './components/LiveMoversPanel';
import { LivePredictions } from './components/LivePredictions';
import { MadMoneyChatbot } from './components/MadMoneyChatbot';
import { PaymentModal, type TargetReleaseUnlockContext } from './components/PaymentModal';
import { SplashPricingView } from './components/SplashPricingView';
import { MembersPortal } from './components/members/MembersPortal';
import { useDonationPrompt } from './hooks/useDonationPrompt';
import { useMoversStream } from './hooks/useMoversStream';
import { usePredictions } from './hooks/usePredictions';
import { useReaderState } from './hooks/useReaderState';
import { fetchEventById, getRssFeedUrl } from './services/api';
import {
  cancelDvkChatJob,
  createDvkChatJob,
  fetchDvkChatJob,
  fetchDvkEventDetail,
  fetchDvkHealth,
  getDvkChatJobStreamUrl,
} from './services/dvkApi';
import type {
  AuditedEventRow,
  DvkChatJobSnapshot,
  DvkChatMessage,
  DvkChatMode,
  DvkConversation,
  WorkerHealthSummary,
} from './types/dvk';
import type { EngineStatusResponse } from './types/insights';
import {
  DOMAIN_CATALOG,
  type FeedFilters,
  type PredictionItem,
  type VerdictFilter,
} from './types/prediction';
import {
  clearSupabaseAuthCookie,
  ensurePublicConfigLoaded,
  fetchBillingWallet,
  getSupabaseBrowserClient,
  isSupabaseBrowserConfigured,
  subscribeSupabaseAuth,
  syncSupabaseAuthCookie,
  unlockReleaseReport,
  type PlanKey,
  type WalletResponse,
} from './lib/supabaseClient';
import { normalizeAssistantMessage } from './utils/dvkPayloadParser';
import {
  loadInitialSurfaceView,
  loadInitialUserState,
  persistSurfaceView,
  persistUserState,
} from './utils/userState';

type DvkTab = 'chat' | 'slate' | 'feed' | 'spec';

const STORAGE_KEY_CONVS = 'dvk.conversations.v1';
const STORAGE_KEY_BANKROLL = 'dvk.bankroll.v1';

const DEFAULT_FEED_FILTERS: FeedFilters = {
  domain: 'all',
  q: '',
  verdict: '',
  market: '',
  minConfidence: 0,
  sort: 'time',
  unreadOnly: false,
};

function createEmptyConversation(): DvkConversation {
  const now = new Date().toISOString();
  return {
    id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: 'New session',
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function loadStoredConversations(): DvkConversation[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CONVS);
    if (!raw) return [createEmptyConversation()];
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.length > 0) {
      return (parsed.slice(0, 20) as DvkConversation[]).map((conv) => ({
        ...conv,
        messages: Array.isArray(conv.messages)
          ? conv.messages.map((m) => normalizeAssistantMessage(m))
          : [],
      }));
    }
  } catch {
    // Fallback cleanly
  }
  return [createEmptyConversation()];
}

function loadStoredBankroll(): number | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_BANKROLL);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

const LEGAL_PATH_BY_SECTION: Record<LegalDocSection, string> = {
  terms: '/terms',
  privacy: '/privacy',
  responsible: '/responsible-gaming',
  contact: '/contact',
};

function resolveLegalDocFromLocation(): LegalDocSection | null {
  try {
    const pathname = window.location.pathname.toLowerCase().replace(/\/+$/, '');
    const query = new URLSearchParams(window.location.search).get('legal')?.toLowerCase();
    const token = query || pathname.replace(/^\//, '');
    if (token === 'terms' || token === 'tos') return 'terms';
    if (token === 'privacy' || token === 'privacy-policy') return 'privacy';
    if (token === 'responsible' || token === 'responsible-gaming') return 'responsible';
    if (token === 'contact' || token === 'contact-us' || token === 'affiliates' || token === 'partners') {
      return 'contact';
    }
  } catch {
    // Ignore non-browser environments
  }
  return null;
}

function resolveMembersRouteFromLocation(): boolean {
  try {
    const pathname = window.location.pathname.toLowerCase();
    if (/^\/members(?:\/|$)/i.test(pathname)) return true;
    const query = new URLSearchParams(window.location.search).get('members');
    return query === '1' || query === 'true';
  } catch {
    return false;
  }
}

export default function App() {
  const [surfaceView, setSurfaceView] = useState<'splash' | 'desk'>(() =>
    loadInitialSurfaceView()
  );
  const [activeTab, setActiveTab] = useState<DvkTab>('chat');
  const [conversations, setConversations] = useState<DvkConversation[]>(() =>
    loadStoredConversations()
  );
  const [activeConvId, setActiveConvId] = useState<string>(() => conversations[0]?.id ?? '');

  const [draftInput, setDraftInput] = useState('');
  const [mode, setMode] = useState<DvkChatMode>('dual');
  const [domainFocus, setDomainFocus] = useState('all');
  const [userState, setUserState] = useState<string>(() => loadInitialUserState());
  const [bankroll, setBankroll] = useState<number | null>(() => loadStoredBankroll());

  const [wallet, setWallet] = useState<WalletResponse | null>(null);
  const [slateRefreshNonce, setSlateRefreshNonce] = useState(0);
  const [paymentModal, setPaymentModal] = useState<{
    open: boolean;
    initialPlan: PlanKey;
    initialCoupon?: string;
    initialAuthMode?: 'signin' | 'signup';
    targetRelease: TargetReleaseUnlockContext | null;
  }>({
    open: false,
    initialPlan: 'clubhouse_weekly',
    targetRelease: null,
  });

  const handleUserStateChange = useCallback((nextState: string) => {
    const normalized = persistUserState(nextState);
    setUserState(normalized);
  }, []);

  const handleSwitchSurface = useCallback(
    (nextSurface: 'splash' | 'desk', nextTab?: DvkTab) => {
      setSurfaceView(nextSurface);
      persistSurfaceView(nextSurface);
      if (nextTab) {
        setActiveTab(nextTab);
      }
    },
    []
  );

  const openPaymentModal = useCallback(
    (
      initialPlan: PlanKey,
      targetRelease: TargetReleaseUnlockContext | null = null,
      options?: { couponCode?: string; authMode?: 'signin' | 'signup' },
    ) => {
      setPaymentModal({
        open: true,
        initialPlan,
        initialCoupon: options?.couponCode,
        initialAuthMode: options?.authMode,
        targetRelease,
      });
    },
    []
  );

  const [health, setHealth] = useState<WorkerHealthSummary | null>(null);
  const [engines, setEngines] = useState<EngineStatusResponse | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);

  // Secondary Signal Feed + Event Inspector drawer
  const [feedFilters, setFeedFilters] = useState<FeedFilters>(DEFAULT_FEED_FILTERS);
  const [selectedItem, setSelectedItem] = useState<PredictionItem | null>(null);
  const [loadingEventDetail, setLoadingEventDetail] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [legalDoc, setLegalDocState] = useState<LegalDocSection | null>(() =>
    resolveLegalDocFromLocation()
  );
  const [membersOpen, setMembersOpen] = useState<boolean>(() =>
    resolveMembersRouteFromLocation()
  );

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const setLegalDoc = useCallback((section: LegalDocSection | null) => {
    setLegalDocState(section);
    try {
      const nextUrl = section ? LEGAL_PATH_BY_SECTION[section] : '/';
      if (window.location.pathname !== nextUrl || window.location.search) {
        window.history.replaceState(null, '', nextUrl);
      }
    } catch {
      // Ignore history API restrictions in embedded frames
    }
  }, []);

  const openMembersPortal = useCallback(() => {
    setMembersOpen(true);
    try {
      if (!/^\/members(?:\/|$)/i.test(window.location.pathname)) {
        window.history.pushState(null, '', '/members');
      }
    } catch {
      // Ignore history API restrictions
    }
  }, []);

  const exitMembersPortal = useCallback(() => {
    setMembersOpen(false);
    try {
      if (/^\/members(?:\/|$)/i.test(window.location.pathname) || window.location.search) {
        window.history.pushState(null, '', '/');
      }
    } catch {
      // Ignore history API restrictions
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setLegalDocState(resolveLegalDocFromLocation());
      setMembersOpen(resolveMembersRouteFromLocation());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  type ActiveJobWatcher = {
    convId: string;
    msgId: string;
    jobId: string;
    pollNow: () => void;
    ensureStream: () => void;
    cleanup: () => void;
  };
  const jobWatchersRef = useRef<Map<string, ActiveJobWatcher>>(new Map());
  const conversationsRef = useRef<DvkConversation[]>(conversations);
  conversationsRef.current = conversations;

  const activeConversation = useMemo(() => {
    return conversations.find((c) => c.id === activeConvId) || conversations[0];
  }, [conversations, activeConvId]);

  const sending = useMemo(() => {
    return Boolean(
      activeConversation?.messages.some(
        (m) => m.role === 'assistant' && m.status === 'pending'
      )
    );
  }, [activeConversation]);

  const reader = useReaderState();
  const predictions = usePredictions(feedFilters);
  const stream = useMoversStream();
  const donationPrompt = useDonationPrompt({
    suppressed: Boolean(
      surfaceView === 'splash' ||
        paymentModal.open ||
        membersOpen ||
        legalDoc ||
        selectedItem ||
        loadingEventDetail ||
        sending
    ),
  });
  const { registerMeaningfulAction } = donationPrompt;

  const refreshWallet = useCallback(async () => {
    try {
      const next = await fetchBillingWallet();
      if (next.ok) {
        setWallet(next);
        setSlateRefreshNonce((n) => n + 1);
      }
    } catch {
      // Wallet fetch non-fatal when offline/unconfigured
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    const init = async () => {
      if (!isSupabaseBrowserConfigured()) {
        await ensurePublicConfigLoaded();
      }
      if (!active) return;

      const client = getSupabaseBrowserClient();
      if (client) {
        try {
          const { data } = await client.auth.getSession();
          if (data.session?.access_token) {
            await syncSupabaseAuthCookie(data.session.access_token);
          }
        } catch {
          // Ignore session bootstrap errors
        }
      }

      unsubscribe = subscribeSupabaseAuth((session, event) => {
        void (async () => {
          if (
            (event === 'SIGNED_IN' ||
              event === 'TOKEN_REFRESHED' ||
              event === 'INITIAL_SESSION') &&
            session?.access_token
          ) {
            await syncSupabaseAuthCookie(session.access_token);
          } else if (event === 'SIGNED_OUT') {
            await clearSupabaseAuthCookie();
          }
          if (active) {
            await refreshWallet();
          }
        })();
      });

      if (active) {
        await refreshWallet();
      }
    };
    void init();

    return () => {
      active = false;
      unsubscribe();
    };
  }, [refreshWallet]);

  // Persist conversations with quota-safe fallback so active pending jobIds are never dropped
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_CONVS, JSON.stringify(conversations.slice(0, 20)));
    } catch {
      try {
        const trimmed = conversations.slice(0, 8).map((c) => ({
          ...c,
          messages: c.messages.slice(-16).map((m) => ({
            ...m,
            deepseekReasoning: null,
          })),
        }));
        localStorage.setItem(STORAGE_KEY_CONVS, JSON.stringify(trimmed));
      } catch {
        // Ignore unrecoverable storage restrictions
      }
    }
  }, [conversations]);

  // Persist bankroll
  useEffect(() => {
    try {
      if (bankroll && bankroll > 0) {
        localStorage.setItem(STORAGE_KEY_BANKROLL, String(bankroll));
      } else {
        localStorage.removeItem(STORAGE_KEY_BANKROLL);
      }
    } catch {
      // Ignore storage errors
    }
  }, [bankroll]);

  // Load initial worker health + agent readiness
  const refreshHealth = useCallback(async (forceFresh = false) => {
    setLoadingHealth(true);
    try {
      const data = await fetchDvkHealth(forceFresh);
      if (data.ok) {
        setHealth(data.health);
        setEngines(data.engines);
        // Smart default: select available engine or fall back to embedded BetsWorker desk when no LLM keys are set
        if (!data.engines.gemini.configured && !data.engines.deepseek.configured) {
          setMode((prev) => (prev === 'dual' ? 'worker' : prev));
        } else if (!data.engines.deepseek.configured && data.engines.gemini.configured) {
          setMode((prev) => (prev === 'dual' ? 'gemini' : prev));
        } else if (!data.engines.gemini.configured && data.engines.deepseek.configured) {
          setMode((prev) => (prev === 'dual' ? 'deepseek' : prev));
        }
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingHealth(false);
    }
  }, []);

  useEffect(() => {
    void refreshHealth(false);
  }, [refreshHealth]);

  const updateAssistantMessage = useCallback(
    (
      convId: string,
      msgId: string,
      updater: (msg: DvkChatMessage) => DvkChatMessage
    ) => {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== convId) return c;
          let changed = false;
          const nextMessages = c.messages.map((m) => {
            if (m.id !== msgId) return m;
            changed = true;
            return updater(m);
          });
          if (!changed) return c;
          return {
            ...c,
            updatedAt: new Date().toISOString(),
            messages: nextMessages,
          };
        })
      );
    },
    []
  );

  const stopWatchingJob = useCallback((jobId: string) => {
    const existing = jobWatchersRef.current.get(jobId);
    if (existing) {
      existing.cleanup();
      jobWatchersRef.current.delete(jobId);
    }
  }, []);

  const applyJobSnapshot = useCallback(
    (convId: string, msgId: string, snap: DvkChatJobSnapshot) => {
      if (snap.status === 'running') {
        const stageText = snap.stageDetail
          ? `${snap.stage} (${snap.stageDetail})`
          : snap.stage;
        updateAssistantMessage(convId, msgId, (m) => ({
          ...m,
          status: 'pending',
          jobId: snap.jobId,
          pendingStage: stageText || m.pendingStage || 'Thinking…',
          error: null,
        }));
        return;
      }

      stopWatchingJob(snap.jobId);

      if (snap.status === 'completed' && snap.result) {
        const res = snap.result;
        if (res.health) {
          setHealth(res.health);
        }
        updateAssistantMessage(convId, msgId, (m) =>
          normalizeAssistantMessage({
            ...m,
            status: res.ok ? 'complete' : 'error',
            jobId: snap.jobId,
            pendingStage: null,
            content: res.ok ? res.reply : '',
            createdAt: res.generatedAt || m.createdAt,
            mode: res.mode,
            responseMode: res.responseMode,
            quoteTimestamp: res.quoteTimestamp,
            picks: res.picks,
            parlay: res.parlay,
            deskCards: res.deskCards ?? null,
            warnings: res.warnings,
            protocolSteps: res.protocolSteps,
            toolCalls: res.toolCalls,
            groundingSources: res.groundingSources,
            deepseekReasoning: res.deepseekReasoning,
            providers: res.providers,
            error: res.ok ? null : res.error || 'Unable to generate response.',
          })
        );
        if (res.ok) {
          registerMeaningfulAction();
        }
        return;
      }

      const errMessage =
        snap.status === 'cancelled'
          ? 'Request stopped before completion.'
          : snap.error || 'Unable to generate response.';

      updateAssistantMessage(convId, msgId, (m) => ({
        ...m,
        status: 'error',
        jobId: snap.jobId,
        pendingStage: null,
        error: errMessage,
      }));
    },
    [registerMeaningfulAction, stopWatchingJob, updateAssistantMessage]
  );

  const startWatchingJob = useCallback(
    (convId: string, msgId: string, jobId: string) => {
      if (!jobId || jobWatchersRef.current.has(jobId)) return;

      let stopped = false;
      let es: EventSource | null = null;
      let pollTimer: number | null = null;
      let inFlightPoll = false;

      const closeStream = () => {
        if (es) {
          try {
            es.close();
          } catch {
            // Ignore close errors
          }
          es = null;
        }
      };

      const cleanup = () => {
        stopped = true;
        closeStream();
        if (pollTimer != null) {
          window.clearInterval(pollTimer);
          pollTimer = null;
        }
      };

      const pollOnce = async () => {
        if (stopped || inFlightPoll) return;
        inFlightPoll = true;
        try {
          const { status, data } = await fetchDvkChatJob(jobId);
          if (stopped) return;
          if (status === 404 || status === 400) {
            stopWatchingJob(jobId);
            updateAssistantMessage(convId, msgId, (m) => ({
              ...m,
              status: 'error',
              pendingStage: null,
              error:
                'This background session expired or the server restarted before completion. Click Retry to run it again.',
            }));
            return;
          }
          if (data.ok && data.job) {
            applyJobSnapshot(convId, msgId, data.job);
          }
        } catch {
          // Transient network/background-tab error: stay pending and retry on next poll or visibility wakeup
        } finally {
          inFlightPoll = false;
        }
      };

      const ensureStream = () => {
        if (stopped || es || typeof EventSource === 'undefined') return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        try {
          const source = new EventSource(getDvkChatJobStreamUrl(jobId));
          es = source;

          source.addEventListener('job', (ev) => {
            if (stopped) return;
            try {
              const snap = JSON.parse((ev as MessageEvent).data) as DvkChatJobSnapshot;
              applyJobSnapshot(convId, msgId, snap);
            } catch {
              // Ignore malformed SSE frames
            }
          });

          source.onerror = () => {
            // Browser suspended SSE or network blipped; close cleanly and rely on poll/visibility recovery
            closeStream();
            if (!stopped && document.visibilityState === 'visible') {
              void pollOnce();
            }
          };
        } catch {
          closeStream();
        }
      };

      const watcher: ActiveJobWatcher = {
        convId,
        msgId,
        jobId,
        pollNow: () => void pollOnce(),
        ensureStream,
        cleanup,
      };

      jobWatchersRef.current.set(jobId, watcher);

      // Immediately fetch current state + open SSE stream
      void pollOnce();
      ensureStream();

      // Safety-net polling when SSE isn't open (or background throttle cleared)
      pollTimer = window.setInterval(() => {
        if (stopped) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (!es || es.readyState !== EventSource.OPEN) {
          void pollOnce();
          ensureStream();
        }
      }, 3500);
    },
    [applyJobSnapshot, stopWatchingJob, updateAssistantMessage]
  );

  // Rehydrate any pending background jobs on mount (e.g. user left the app or reloaded while a reply was running)
  useEffect(() => {
    const nowMs = Date.now();
    for (const conv of conversationsRef.current) {
      for (const msg of conv.messages) {
        if (msg.role === 'assistant' && msg.status === 'pending') {
          if (msg.jobId) {
            startWatchingJob(conv.id, msg.id, msg.jobId);
          } else {
            const ageMs = nowMs - (Date.parse(msg.createdAt) || 0);
            if (ageMs > 5000) {
              updateAssistantMessage(conv.id, msg.id, (m) => ({
                ...m,
                status: 'error',
                pendingStage: null,
                error:
                  'Connection was interrupted before the server queued this request. Click Retry to run it now.',
              }));
            }
          }
        }
      }
    }

    return () => {
      for (const watcher of jobWatchersRef.current.values()) {
        watcher.cleanup();
      }
      jobWatchersRef.current.clear();
    };
  }, [startWatchingJob, updateAssistantMessage]);

  // Instant recovery whenever the user switches back to this tab, unlocks mobile, or regains network
  useEffect(() => {
    const syncPendingJobs = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      for (const watcher of jobWatchersRef.current.values()) {
        watcher.pollNow();
        watcher.ensureStream();
      }
      // Also attach to any pending job created in another tab that is still running
      for (const conv of conversationsRef.current) {
        for (const msg of conv.messages) {
          if (
            msg.role === 'assistant' &&
            msg.status === 'pending' &&
            msg.jobId &&
            !jobWatchersRef.current.has(msg.jobId)
          ) {
            startWatchingJob(conv.id, msg.id, msg.jobId);
          }
        }
      }
    };

    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== STORAGE_KEY_CONVS || !ev.newValue) return;
      try {
        const parsed = JSON.parse(ev.newValue) as DvkConversation[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setConversations(
            parsed.slice(0, 20).map((conv) => ({
              ...conv,
              messages: Array.isArray(conv.messages)
                ? conv.messages.map((m) => normalizeAssistantMessage(m))
                : [],
            }))
          );
        }
      } catch {
        // Ignore cross-tab parse errors
      }
    };

    document.addEventListener('visibilitychange', syncPendingJobs);
    window.addEventListener('focus', syncPendingJobs);
    window.addEventListener('pageshow', syncPendingJobs);
    window.addEventListener('online', syncPendingJobs);
    window.addEventListener('storage', onStorage);

    return () => {
      document.removeEventListener('visibilitychange', syncPendingJobs);
      window.removeEventListener('focus', syncPendingJobs);
      window.removeEventListener('pageshow', syncPendingJobs);
      window.removeEventListener('online', syncPendingJobs);
      window.removeEventListener('storage', onStorage);
    };
  }, [startWatchingJob]);

  const handleNewConversation = useCallback(() => {
    // Switching to a new chat does NOT abort existing background jobs in other threads
    const fresh = createEmptyConversation();
    setConversations((prev) => [fresh, ...prev].slice(0, 20));
    setActiveConvId(fresh.id);
    setDraftInput('');
    setActiveTab('chat');
  }, []);

  const handleDeleteConversation = useCallback(
    (id: string) => {
      const target = conversationsRef.current.find((c) => c.id === id);
      if (target) {
        for (const msg of target.messages) {
          if (msg.role === 'assistant' && msg.status === 'pending' && msg.jobId) {
            stopWatchingJob(msg.jobId);
            void cancelDvkChatJob(msg.jobId);
          }
        }
      }

      setConversations((prev) => {
        const next = prev.filter((c) => c.id !== id);
        if (next.length === 0) {
          const fresh = createEmptyConversation();
          setActiveConvId(fresh.id);
          return [fresh];
        }
        if (id === activeConvId) {
          setActiveConvId(next[0].id);
        }
        return next;
      });
    },
    [activeConvId, stopWatchingJob]
  );

  const handleStopRequest = useCallback(() => {
    const conv = activeConversation;
    if (!conv) return;
    const pendingMsgs = conv.messages.filter(
      (m) => m.role === 'assistant' && m.status === 'pending'
    );
    for (const pm of pendingMsgs) {
      if (pm.jobId) {
        stopWatchingJob(pm.jobId);
        void cancelDvkChatJob(pm.jobId);
      }
      updateAssistantMessage(conv.id, pm.id, (m) => ({
        ...m,
        status: 'error',
        pendingStage: null,
        error: 'Request stopped by user.',
      }));
    }
  }, [activeConversation, stopWatchingJob, updateAssistantMessage]);

  const dispatchChatJob = useCallback(
    async (options: {
      targetConvId: string;
      assistantMsgId: string;
      text: string;
      effectiveDomain: string;
      priorHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
      clientRequestId: string;
    }) => {
      const {
        targetConvId,
        assistantMsgId,
        text,
        effectiveDomain,
        priorHistory,
        clientRequestId,
      } = options;

      const nowLocal = new Date();
      const localDateStr = `${nowLocal.getFullYear()}-${String(
        nowLocal.getMonth() + 1
      ).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;
      const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

      const payload = {
        message: text,
        history: priorHistory,
        mode,
        domainFocus: effectiveDomain,
        bankroll,
        userState,
        clientTimeZone: localTz,
        clientLocalDate: localDateStr,
        clientTzOffsetMin: nowLocal.getTimezoneOffset(),
        clientRequestId,
      };

      // Idempotent job creation with 1 automatic retry for flaky mobile transitions
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const job = await createDvkChatJob(payload);
          applyJobSnapshot(targetConvId, assistantMsgId, job);
          if (job.status === 'running') {
            startWatchingJob(targetConvId, assistantMsgId, job.jobId);
          }
          return;
        } catch (err) {
          lastErr = err;
          if (attempt === 0) {
            await new Promise((r) => window.setTimeout(r, 700));
          }
        }
      }

      updateAssistantMessage(targetConvId, assistantMsgId, (m) => ({
        ...m,
        status: 'error',
        pendingStage: null,
        error:
          lastErr instanceof Error
            ? lastErr.message
            : 'Request failed before Don’s Vegas Killer could start.',
      }));
    },
    [applyJobSnapshot, bankroll, mode, startWatchingJob, updateAssistantMessage, userState]
  );

  const handleSendMessage = useCallback(
    async (overrideText?: string, overrideDomain?: string) => {
      const text = (overrideText ?? draftInput).trim();
      if (text.length < 2 || sending) return;

      const targetConvId = activeConversation.id;
      const effectiveDomain = overrideDomain ?? domainFocus;
      if (overrideDomain) setDomainFocus(overrideDomain);

      const nowIso = new Date().toISOString();
      const clientRequestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const userMsg: DvkChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: text,
        createdAt: nowIso,
      };
      const assistantMsgId = `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const pendingAssistantMsg: DvkChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: nowIso,
        status: 'pending',
        jobId: null,
        clientRequestId,
        pendingStage: 'Thinking…',
        retryPrompt: text,
        retryDomain: effectiveDomain,
        mode,
      };

      const priorHistory = activeConversation.messages
        .filter((m) => m.status !== 'pending' && !m.error && m.content.trim().length > 0)
        .slice(-10)
        .map((m) => ({ role: m.role, content: m.content }));

      // Persist user message + pending assistant slot immediately so leaving/reloading never loses state
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== targetConvId) return c;
          const nextTitle =
            c.messages.length === 0
              ? text.length > 44
                ? `${text.slice(0, 44).trim()}…`
                : text
              : c.title;
          return {
            ...c,
            title: nextTitle,
            updatedAt: nowIso,
            messages: [...c.messages, userMsg, pendingAssistantMsg],
          };
        })
      );

      setDraftInput('');
      setActiveTab('chat');

      await dispatchChatJob({
        targetConvId,
        assistantMsgId,
        text,
        effectiveDomain,
        priorHistory,
        clientRequestId,
      });
    },
    [
      activeConversation,
      dispatchChatJob,
      domainFocus,
      draftInput,
      mode,
      sending,
    ]
  );

  const handleRetryMessage = useCallback(
    async (msgId: string) => {
      const conv = activeConversation;
      if (!conv || sending) return;
      const idx = conv.messages.findIndex((m) => m.id === msgId);
      if (idx === -1) return;
      const targetMsg = conv.messages[idx];

      // Derive prompt from stored retryPrompt or preceding user message
      let promptText = targetMsg.retryPrompt?.trim() || '';
      if (!promptText) {
        for (let i = idx - 1; i >= 0; i--) {
          if (conv.messages[i].role === 'user' && conv.messages[i].content.trim()) {
            promptText = conv.messages[i].content.trim();
            break;
          }
        }
      }
      if (promptText.length < 2) return;

      const effectiveDomain = targetMsg.retryDomain || domainFocus;
      const clientRequestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

      const priorHistory = conv.messages
        .slice(0, Math.max(0, idx - 1))
        .filter((m) => m.status !== 'pending' && !m.error && m.content.trim().length > 0)
        .slice(-10)
        .map((m) => ({ role: m.role, content: m.content }));

      updateAssistantMessage(conv.id, msgId, (m) => ({
        ...m,
        status: 'pending',
        jobId: null,
        clientRequestId,
        pendingStage: 'Retrying…',
        retryPrompt: promptText,
        retryDomain: effectiveDomain,
        mode,
        error: null,
        content: '',
      }));

      await dispatchChatJob({
        targetConvId: conv.id,
        assistantMsgId: msgId,
        text: promptText,
        effectiveDomain,
        priorHistory,
        clientRequestId,
      });
    },
    [activeConversation, dispatchChatJob, domainFocus, mode, sending, updateAssistantMessage]
  );

  const handleInspectEvent = useCallback(
    async (eventId: string) => {
      if (!eventId) return;
      setSelectedItem(null);
      setLoadingEventDetail(true);
      try {
        const detail =
          (await fetchDvkEventDetail(eventId)) || (await fetchEventById(eventId));
        if (detail) {
          reader.markRead(detail.id);
          setSelectedItem(detail);
        } else {
          const localMatch = predictions.items.find((i) => i.id === eventId);
          if (localMatch) {
            reader.markRead(localMatch.id);
            setSelectedItem(localMatch);
          }
        }
      } catch {
        const localMatch = predictions.items.find((i) => i.id === eventId);
        if (localMatch) {
          reader.markRead(localMatch.id);
          setSelectedItem(localMatch);
        }
      } finally {
        setLoadingEventDetail(false);
      }
    },
    [predictions.items, reader]
  );

  const handleAskAboutEvent = useCallback(
    (row: AuditedEventRow) => {
      const prompt = `Audit ${row.audit.eventName} (${row.audit.leagueName}, eventId:${row.audit.eventId}). Should I bet ${row.audit.pickLabel} (${row.audit.americanOdds || 'no line'}) or pass? Break down raw vs calibrated prob, de-vigged market edge, signal conflicts, live injury/news catalysts, and Kelly sizing.`;
      void handleSendMessage(prompt, row.audit.domain);
    },
    [handleSendMessage]
  );

  const handleUnlockRelease = useCallback(
    async (releaseId: string, convictionIndex: number, title?: string) => {
      const requiredPlan: PlanKey =
        convictionIndex >= 90
          ? 'apex_1'
          : convictionIndex >= 80
            ? 'sharp_1'
            : 'clubhouse_weekly';

      if (!wallet?.authenticated && !wallet?.operatorBypass) {
        openPaymentModal(requiredPlan, { releaseId, convictionIndex, title });
        return;
      }

      const res = await unlockReleaseReport(releaseId, convictionIndex);
      if (res.unlocked) {
        await refreshWallet();
        setSlateRefreshNonce((n) => n + 1);
        if (selectedItem?.id === releaseId) {
          try {
            const refreshed = await fetchDvkEventDetail(releaseId);
            if (refreshed) setSelectedItem(refreshed);
          } catch {
            // Non-fatal
          }
        }
        return;
      }

      const fallbackPlan: PlanKey =
        res.requiredTier === 'apex'
          ? 'apex_1'
          : res.requiredTier === 'sharp'
            ? 'sharp_1'
            : 'clubhouse_weekly';
      openPaymentModal(fallbackPlan, { releaseId, convictionIndex, title });
    },
    [
      openPaymentModal,
      refreshWallet,
      selectedItem?.id,
      wallet?.authenticated,
      wallet?.operatorBypass,
    ]
  );

  const moverIds = useMemo(
    () => new Set(stream.movers.map((m) => m.id)),
    [stream.movers]
  );

  const selectedLiveMover = useMemo(
    () =>
      selectedItem
        ? stream.movers.find((m) => m.id === selectedItem.id) ?? null
        : null,
    [selectedItem, stream.movers]
  );

  const navItems: Array<{ key: DvkTab; label: string }> = [
    { key: 'chat', label: 'Trading Desk' },
    { key: 'slate', label: 'Live Markets' },
    { key: 'feed', label: 'Signal Feed' },
    { key: 'spec', label: 'Intel & Health' },
  ];

  if (membersOpen) {
    return <MembersPortal onExitPortal={exitMembersPortal} />;
  }

  if (surfaceView === 'splash') {
    return (
      <>
        <SplashPricingView
          wallet={wallet}
          onEnterDesk={(tab) => handleSwitchSurface('desk', tab || 'slate')}
          onSelectPlan={(planKey) => openPaymentModal(planKey, null)}
          onOpenAuthModal={() => openPaymentModal('clubhouse_weekly', null)}
          onRedeemCoupon={(code) =>
            openPaymentModal('clubhouse_weekly', null, {
              couponCode: code || 'HOMIESAZ',
              authMode: 'signup',
            })
          }
          onWalletRefresh={refreshWallet}
          onOpenLegal={setLegalDoc}
        />
        <LegalComplianceModal
          activeSection={legalDoc}
          onSelectSection={setLegalDoc}
          onClose={() => setLegalDoc(null)}
        />
        <PaymentModal
          open={paymentModal.open}
          initialPlan={paymentModal.initialPlan}
          initialCoupon={paymentModal.initialCoupon}
          initialAuthMode={paymentModal.initialAuthMode}
          targetRelease={paymentModal.targetRelease}
          wallet={wallet}
          onClose={() => setPaymentModal((prev) => ({ ...prev, open: false }))}
          onWalletRefresh={refreshWallet}
          onReleaseUnlocked={() => setSlateRefreshNonce((n) => n + 1)}
        />
      </>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-stone-50 dark:bg-[#06080D] text-stone-900 dark:text-[#F4F6FA]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 h-14 bg-stone-50/95 dark:bg-[#06080D]/90 backdrop-blur-md border-b border-stone-200 dark:border-white/[0.08]">
        <div className="max-w-[1440px] mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className="font-display text-lg font-bold tracking-tight text-stone-950 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF01] rounded"
          >
            Don&apos;s Vegas Killer<sup className="text-[10px] text-emerald-700 dark:text-[#B8FF01] ml-0.5 font-mono">™</sup>
          </button>

          {/* Zone 2: 4 clean single-line text nav links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium"
          >
            {navItems.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.key);
                    registerMeaningfulAction();
                  }}
                  className={`py-1 whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF01] rounded ${
                    active
                      ? 'text-stone-950 dark:text-white underline underline-offset-8 decoration-2 decoration-emerald-600 dark:decoration-[#B8FF01]'
                      : 'text-stone-500 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Primary actions & live wallet */}
          <div className="flex items-center gap-2 shrink-0">
            {wallet?.operatorBypass ? (
              <span className="hidden lg:inline-flex items-center px-2 py-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 font-mono text-[11px] font-semibold text-emerald-300 whitespace-nowrap tabular-nums">
                OPERATOR BYPASS
              </span>
            ) : wallet?.authenticated && wallet?.user ? (
              wallet.user.lifetimeAllAccess ? (
                <span className="hidden lg:inline-flex items-center px-2.5 py-1 rounded-md border border-[#B8FF01]/45 bg-[#B8FF01]/10 font-mono text-[11px] font-semibold text-emerald-800 dark:text-[#B8FF01] whitespace-nowrap tabular-nums">
                  ALL-ACCESS LIFETIME
                </span>
              ) : (
                <div className="hidden lg:flex items-center gap-1 font-mono text-[11px] tabular-nums">
                  <span className="px-2 py-1 rounded-md border border-[#B8FF01]/40 bg-[#B8FF01]/10 text-[#B8FF01] whitespace-nowrap">
                    S:{wallet.user.sharpCredits}
                  </span>
                  <span className="px-2 py-1 rounded-md border border-[#FFB800]/40 bg-[#FFB800]/10 text-[#FFB800] whitespace-nowrap">
                    A:{wallet.user.apexCredits}
                  </span>
                </div>
              )
            ) : null}

            {!wallet?.user?.lifetimeAllAccess && (
              <button
                type="button"
                onClick={() => openPaymentModal('sharp_3', null)}
                className="min-h-[36px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#B8FF01]/50 bg-[#B8FF01]/10 hover:bg-[#B8FF01]/20 text-[#06080D] dark:text-[#B8FF01] text-xs font-mono font-semibold whitespace-nowrap shrink-0 transition-colors"
              >
                <span>+ Top Up</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => handleSwitchSurface('splash')}
              className="hidden sm:inline-flex min-h-[36px] items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-300 dark:border-white/15 bg-white dark:bg-[#0E131F] text-stone-700 dark:text-zinc-200 text-xs font-mono hover:bg-stone-100 dark:hover:border-white/30 transition-colors whitespace-nowrap shrink-0"
            >
              <CreditCard className="w-3 h-3" />
              <span>Plans</span>
            </button>

            <button
              type="button"
              onClick={openMembersPortal}
              title="Members-Only RL & GBDT Command Center"
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-300 dark:border-white/15 bg-white dark:bg-[#0E131F] text-stone-700 dark:text-zinc-200 text-xs font-mono hover:bg-stone-100 dark:hover:border-white/30 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF01]"
            >
              <Lock className="w-3 h-3" />
              <span>RL Lab</span>
            </button>
            <button
              type="button"
              onClick={handleNewConversation}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-stone-900 dark:bg-white text-white dark:text-[#06080D] text-xs font-semibold hover:bg-stone-800 dark:hover:bg-zinc-200 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF01]"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Chat</span>
            </button>
          </div>
        </div>
      </header>

      {/* Active Workspace Viewport */}
      <main
        className={`flex-1 flex flex-col min-h-0 ${
          activeTab === 'chat' ? 'h-[calc(100vh-56px)] pb-14 md:pb-0' : 'pb-20 md:pb-10'
        }`}
      >
        {activeTab === 'chat' && (
          <MadMoneyChatbot
            conversations={conversations}
            activeConversation={activeConversation}
            sending={sending}
            mode={mode}
            domainFocus={domainFocus}
            userState={userState}
            bankroll={bankroll}
            health={health}
            engines={engines}
            draftInput={draftInput}
            onDraftChange={setDraftInput}
            onModeChange={setMode}
            onDomainFocusChange={setDomainFocus}
            onUserStateChange={handleUserStateChange}
            onBankrollChange={setBankroll}
            onSelectConversation={(id) => setActiveConvId(id)}
            onNewConversation={handleNewConversation}
            onDeleteConversation={handleDeleteConversation}
            onSendMessage={(txt, dom) => void handleSendMessage(txt, dom)}
            onRetryMessage={(msgId) => void handleRetryMessage(msgId)}
            onStopRequest={handleStopRequest}
            onInspectEvent={(id) => void handleInspectEvent(id)}
            onUnlockRelease={(releaseId, convictionIndex, title) =>
              void handleUnlockRelease(releaseId, convictionIndex, title)
            }
            slateRefreshNonce={slateRefreshNonce}
            onOpenLegal={setLegalDoc}
            onOpenDonation={donationPrompt.openManually}
          />
        )}

        {activeTab === 'slate' && (
          <LivePredictions
            bankroll={bankroll}
            onAskAboutEvent={handleAskAboutEvent}
            onAskPrompt={(prompt, dom) => void handleSendMessage(prompt, dom)}
            onInspectEvent={(id) => void handleInspectEvent(id)}
            onUnlockRelease={(releaseId, convictionIndex, title) =>
              void handleUnlockRelease(releaseId, convictionIndex, title)
            }
            slateRefreshNonce={slateRefreshNonce}
          />
        )}

        {activeTab === 'feed' && (
          <div className="max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5">
            <div className="lg:grid lg:grid-cols-12 lg:gap-8">
              <div className="lg:col-span-8 rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-hidden">
                <div className="px-4 sm:px-5 py-4 border-b border-stone-200 dark:border-white/[0.08] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h1 className="font-display text-xl font-bold tracking-tight text-stone-950 dark:text-white">
                        Live Signal Feed
                      </h1>
                      <p className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5 font-mono tabular-nums">
                        {predictions.items.length} calibrated market signals
                        {feedFilters.domain !== 'all' ? ` · ${feedFilters.domain.toUpperCase()}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <a
                        href={getRssFeedUrl(feedFilters.domain)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200 dark:border-white/15 bg-white dark:bg-[#06080D] text-xs font-mono text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 transition-colors whitespace-nowrap"
                      >
                        <Rss className="w-3.5 h-3.5 text-amber-600 dark:text-[#FFB800]" />
                        <span>RSS</span>
                      </a>
                      <button
                        type="button"
                        onClick={predictions.refresh}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-stone-200 dark:border-white/15 bg-white dark:bg-[#06080D] text-xs font-mono text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 transition-colors whitespace-nowrap"
                      >
                        Refresh feed
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[180px]">
                      <Search className="w-3.5 h-3.5 text-stone-400 dark:text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={feedFilters.q}
                        onChange={(e) =>
                          setFeedFilters((prev) => ({ ...prev, q: e.target.value }))
                        }
                        placeholder="Filter teams, leagues, markets…"
                        aria-label="Filter predictions"
                        className="w-full min-h-[36px] pl-8 pr-3 py-1 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-stone-50/70 dark:bg-[#06080D] text-xs text-stone-900 dark:text-[#F4F6FA] placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#B8FF01]/40 focus:border-[#B8FF01]/60"
                      />
                    </div>
                    <select
                      aria-label="Filter by verdict"
                      value={feedFilters.verdict}
                      onChange={(e) =>
                        setFeedFilters((prev) => ({
                          ...prev,
                          verdict: e.target.value as VerdictFilter,
                        }))
                      }
                      className="min-h-[36px] px-2.5 py-1 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-stone-50/70 dark:bg-[#06080D] text-xs font-mono text-stone-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-[#B8FF01]/40"
                    >
                      <option value="">All verdicts</option>
                      <option value="bet">Bet</option>
                      <option value="lean">Lean</option>
                      <option value="pass">Pass</option>
                    </select>
                  </div>

                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                    {DOMAIN_CATALOG.map((d) => {
                      const active = feedFilters.domain === d.key;
                      return (
                        <button
                          key={d.key}
                          type="button"
                          onClick={() =>
                            setFeedFilters((prev) => ({ ...prev, domain: d.key }))
                          }
                          className={`min-h-[36px] px-3 py-1 rounded-lg font-mono text-xs whitespace-nowrap shrink-0 transition-colors ${
                            active
                              ? 'bg-stone-900 dark:bg-[#B8FF01] text-white dark:text-[#06080D] font-bold'
                              : 'bg-stone-100 dark:bg-[#06080D] border border-transparent dark:border-white/[0.08] text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-white'
                          }`}
                        >
                          {d.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {predictions.error && (
                  <div className="px-5 py-3 bg-rose-50/80 dark:bg-rose-500/10 border-b border-rose-200 dark:border-rose-500/35 text-xs text-rose-700 dark:text-rose-300">
                    {predictions.error}
                  </div>
                )}

                {predictions.loading ? (
                  <div className="p-6 text-xs text-stone-500 dark:text-zinc-400">
                    Loading live predictions…
                  </div>
                ) : predictions.items.length === 0 ? (
                  <div className="p-6 text-xs text-stone-500 dark:text-zinc-400">
                    No active fixtures match the current filter.
                  </div>
                ) : (
                  <div>
                    {predictions.items.map((item) => (
                      <FeedItemRow
                        key={item.id}
                        item={item}
                        isRead={reader.readSet.has(item.id)}
                        isSaved={reader.savedSet.has(item.id)}
                        isSelected={selectedItem?.id === item.id}
                        isLiveMover={moverIds.has(item.id)}
                        nowMs={nowMs}
                        onSelect={(it) => void handleInspectEvent(it.id)}
                        onToggleSave={reader.toggleSaved}
                      />
                    ))}
                  </div>
                )}
              </div>

              <aside className="hidden lg:block lg:col-span-4">
                <div className="sticky top-[76px]">
                  <LiveMoversPanel
                    stream={stream}
                    onSelectMover={(m) => void handleInspectEvent(m.id)}
                    selectedId={selectedItem?.id}
                    compact
                  />
                </div>
              </aside>
            </div>
          </div>
        )}

        {activeTab === 'spec' && (
          <IntelCenter
            health={health}
            engines={engines}
            loadingHealth={loadingHealth}
            theme={reader.theme}
            userState={userState}
            onUserStateChange={handleUserStateChange}
            onRefreshHealth={() => void refreshHealth(true)}
            onToggleTheme={reader.toggleTheme}
            onAskPrompt={(prompt, dom) => void handleSendMessage(prompt, dom)}
            onOpenLegal={setLegalDoc}
          />
        )}

        {/* Quiet Editorial Platform Footer on Scrollable Tabs */}
        {activeTab !== 'chat' && (
          <footer className="mt-auto border-t border-stone-200/80 dark:border-white/[0.08] bg-stone-50/60 dark:bg-[#06080D]">
            <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-[11px] text-stone-500 dark:text-zinc-400">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-semibold text-stone-700 dark:text-white">DVKbets<sup className="text-[9px] text-emerald-700 dark:text-[#B8FF01] ml-0.5 font-mono">™</sup></span>
                <span aria-hidden="true">·</span>
                <span>Informational &amp; statistical analytics only. Not a sportsbook.</span>
                <span aria-hidden="true">·</span>
                <span>18+ (21+ where required)</span>
                <span aria-hidden="true">·</span>
                <a
                  href="tel:18005224700"
                  className="font-mono tabular-nums hover:text-stone-900 dark:hover:text-zinc-200 transition-colors"
                >
                  Help: 1-800-522-4700
                </a>
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <button
                  type="button"
                  onClick={() => setLegalDoc('terms')}
                  className="hover:text-stone-900 dark:hover:text-zinc-200 underline-offset-2 hover:underline transition-colors whitespace-nowrap"
                >
                  Terms
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setLegalDoc('privacy')}
                  className="hover:text-stone-900 dark:hover:text-zinc-200 underline-offset-2 hover:underline transition-colors whitespace-nowrap"
                >
                  Privacy
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setLegalDoc('responsible')}
                  className="hover:text-stone-900 dark:hover:text-zinc-200 underline-offset-2 hover:underline transition-colors whitespace-nowrap"
                >
                  Responsible Gaming
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setLegalDoc('contact')}
                  className="hover:text-stone-900 dark:hover:text-zinc-200 underline-offset-2 hover:underline transition-colors whitespace-nowrap"
                >
                  Contact Us
                </button>
                <span aria-hidden="true">·</span>
                <a
                  href="mailto:affiliates@dvkbets.com"
                  className="hover:text-stone-900 dark:hover:text-zinc-200 underline-offset-2 hover:underline transition-colors whitespace-nowrap"
                >
                  Affiliates
                </a>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => handleSwitchSurface('splash')}
                  className="hover:text-stone-900 dark:hover:text-zinc-200 underline-offset-2 hover:underline transition-colors whitespace-nowrap"
                >
                  Plans &amp; Credits
                </button>
                <span aria-hidden="true">·</span>
                <a
                  href="mailto:support@dvkbets.com"
                  className="font-mono hover:text-stone-900 dark:hover:text-zinc-200 transition-colors whitespace-nowrap"
                >
                  support@dvkbets.com
                </a>
              </div>
            </div>
          </footer>
        )}
      </main>

      {/* Mobile Compact Bottom Tab Bar (under 15% mobile sticky cap) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-stone-50/95 dark:bg-[#06080D]/90 backdrop-blur-md border-t border-stone-200 dark:border-white/[0.08] pb-safe"
      >
        <div className="grid grid-cols-4 h-14">
          {[
            { key: 'chat' as DvkTab, label: 'Desk', icon: MessageSquare },
            { key: 'slate' as DvkTab, label: 'Markets', icon: TableProperties },
            { key: 'feed' as DvkTab, label: 'Feed', icon: Rss },
            { key: 'spec' as DvkTab, label: 'Intel', icon: ShieldCheck },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  setActiveTab(tab.key);
                  registerMeaningfulAction();
                }}
                aria-current={active ? 'page' : undefined}
                className={`flex flex-col items-center justify-center min-h-[44px] transition-colors ${
                  active
                    ? 'text-emerald-700 dark:text-[#B8FF01]'
                    : 'text-stone-500 dark:text-zinc-400'
                }`}
              >
                <Icon className="w-4 h-4" strokeWidth={active ? 2.25 : 1.75} />
                <span className="text-[11px] font-medium mt-0.5 whitespace-nowrap">
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Event Inspector Slide-Over Drawer */}
      <ArticleReader
        item={selectedItem}
        liveMover={selectedLiveMover}
        loadingItem={loadingEventDetail}
        isSaved={selectedItem ? reader.savedSet.has(selectedItem.id) : false}
        isRead={selectedItem ? reader.readSet.has(selectedItem.id) : false}
        disclaimer={predictions.disclaimer}
        onClose={() => {
          setSelectedItem(null);
          setLoadingEventDetail(false);
        }}
        onToggleSave={reader.toggleSaved}
        onToggleRead={reader.toggleRead}
        onUnlockRelease={(releaseId, convictionIndex, title) =>
          void handleUnlockRelease(releaseId, convictionIndex, title)
        }
        onOpenLegal={setLegalDoc}
      />

      {/* Legal, Privacy, Responsible Gaming & Company Directory Drawer */}
      <LegalComplianceModal
        activeSection={legalDoc}
        onSelectSection={setLegalDoc}
        onClose={() => setLegalDoc(null)}
      />

      {/* Occasional, Non-Intrusive Clubhouse & Research Credit Upgrade Modal */}
      <DonationModal
        open={donationPrompt.isOpen}
        onDismiss={donationPrompt.dismiss}
        onOptOut={donationPrompt.optOutPermanently}
        onDonateClick={() => {
          donationPrompt.recordDonateClick();
          openPaymentModal('clubhouse_weekly', null);
        }}
      />

      {/* Stripe Embedded Checkout & Inline Auth Modal */}
      <PaymentModal
        open={paymentModal.open}
        initialPlan={paymentModal.initialPlan}
        initialCoupon={paymentModal.initialCoupon}
        initialAuthMode={paymentModal.initialAuthMode}
        targetRelease={paymentModal.targetRelease}
        wallet={wallet}
        onClose={() => setPaymentModal((prev) => ({ ...prev, open: false }))}
        onWalletRefresh={refreshWallet}
        onReleaseUnlocked={() => setSlateRefreshNonce((n) => n + 1)}
      />
    </div>
  );
}
