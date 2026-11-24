import {
  AlertTriangle,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  History,
  MessageSquare,
  Plus,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  DvkChatMessage,
  DvkChatMode,
  DvkConversation,
  WorkerHealthSummary,
} from '../../types/dvk';
import type { EngineStatusResponse } from '../../types/insights';
import { DvkPickCards } from './DvkPickCards';
import { MarkdownProse } from './MarkdownProse';
import type { LegalDocSection } from '../LegalComplianceModal';
import { normalizeAssistantMessage } from '../../utils/dvkPayloadParser';

const STARTER_PROMPTS: Array<{ label: string; prompt: string; domain?: string }> = [
  {
    label: 'Best bet of the day',
    prompt: "What's your best bet of the day?",
  },
  {
    label: '3-leg early NFL parlay + prop audit',
    prompt:
      "Give me a 3-leg parlay for tomorrow's early games in NFL using moneyline, over/unders, and player props",
    domain: 'nfl',
  },
  {
    label: 'Audit NBA edges & flag traps',
    prompt:
      'Audit the top NBA edges right now, show calibrated vs raw EV, and flag any signal conflicts or traps.',
    domain: 'nba',
  },
  {
    label: 'Check FanDuel & worker health',
    prompt:
      'Check BetsWorker circuit health right now and tell me which markets have live FanDuel lines versus model-only reads.',
  },
];

const FOCUS_DOMAINS = [
  { key: 'all', label: 'All domains' },
  { key: 'nfl', label: 'NFL' },
  { key: 'nba', label: 'NBA' },
  { key: 'nhl', label: 'NHL' },
  { key: 'mlb', label: 'MLB' },
  { key: 'ncaaf', label: 'NCAAF' },
  { key: 'ncaab', label: 'NCAAB' },
  { key: 'soccer', label: 'Soccer' },
  { key: 'mma', label: 'MMA / UFC' },
  { key: 'tennis', label: 'Tennis' },
  { key: 'markets', label: 'Markets' },
];

function formatShortTime(iso?: string | null): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function providerSummaryLabel(msg: DvkChatMessage): string {
  const g = msg.providers?.gemini?.used;
  const d = msg.providers?.deepseek?.used;
  const w = msg.providers?.workerDesk?.used;
  if (w) return msg.providers?.workerDesk?.model || 'BetsWorker /api/chat';
  if (g && d) return 'Dual Agent (Gemini + DeepSeek)';
  if (d) return `DeepSeek (${msg.providers?.deepseek?.model || 'quant'})`;
  if (g) return 'Gemini (Web Grounded)';
  if (msg.mode === 'worker') return 'BetsWorker Desk';
  if (msg.mode === 'dual') return 'Dual Agent';
  if (msg.mode === 'deepseek') return 'DeepSeek';
  return 'Gemini';
}

interface AssistantAuditDrawerProps {
  message: DvkChatMessage;
}

function AssistantAuditDrawer({ message }: AssistantAuditDrawerProps) {
  const [open, setOpen] = useState(false);
  const [showReasoning, setShowReasoning] = useState(false);

  const stepCount = message.protocolSteps?.length ?? 0;
  const sourceCount = message.groundingSources?.length ?? 0;
  const hasReasoning = Boolean(message.deepseekReasoning);

  if (stepCount === 0 && sourceCount === 0 && !hasReasoning) return null;

  return (
    <div className="mt-3 pt-2.5 border-t border-stone-200/70 dark:border-zinc-800/70">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-500 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-100 transition-colors py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        <span>
          Audit trail
          {stepCount > 0 ? ` · ${stepCount} steps` : ''}
          {sourceCount > 0 ? ` · ${sourceCount} web sources` : ''}
          {hasReasoning ? ' · DeepSeek reasoning' : ''}
        </span>
      </button>

      {open && (
        <div className="mt-2.5 space-y-3 text-xs">
          {stepCount > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-stone-700 dark:text-zinc-300">Protocol execution</div>
              <ol className="space-y-1 text-stone-600 dark:text-zinc-400">
                {message.protocolSteps!.map((s, idx) => (
                  <li key={idx} className="flex items-baseline gap-2">
                    <span
                      className={`font-mono text-[11px] shrink-0 ${
                        s.status === 'warn'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {s.status === 'warn' ? 'WARN' : 'OK'}
                    </span>
                    <span className="font-medium text-stone-800 dark:text-zinc-200">{s.step}:</span>
                    <span className="text-stone-600 dark:text-zinc-400">{s.detail}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {sourceCount > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-stone-700 dark:text-zinc-300">
                Live web grounding sources
              </div>
              <ul className="space-y-1">
                {message.groundingSources!.map((src, idx) => (
                  <li key={idx}>
                    <a
                      href={src.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 hover:underline break-all"
                    >
                      <span>{src.title}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {hasReasoning && (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => setShowReasoning((v) => !v)}
                className="font-medium text-stone-700 dark:text-zinc-300 hover:text-stone-950 dark:hover:text-zinc-100 underline underline-offset-2"
              >
                {showReasoning ? 'Hide DeepSeek reasoning trace' : 'Show DeepSeek reasoning trace'}
              </button>
              {showReasoning && (
                <pre className="p-3 rounded-lg bg-stone-100 dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 text-[11px] leading-relaxed font-mono text-stone-700 dark:text-zinc-300 whitespace-pre-wrap overflow-x-auto max-h-64">
                  {message.deepseekReasoning}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface DvkChatWorkspaceProps {
  conversations: DvkConversation[];
  activeConversation: DvkConversation;
  sending: boolean;
  mode: DvkChatMode;
  domainFocus: string;
  bankroll: number | null;
  health: WorkerHealthSummary | null;
  engines: EngineStatusResponse | null;
  draftInput: string;
  onDraftChange: (value: string) => void;
  onModeChange: (mode: DvkChatMode) => void;
  onDomainFocusChange: (domain: string) => void;
  onBankrollChange: (bankroll: number | null) => void;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onDeleteConversation: (id: string) => void;
  onSendMessage: (overrideText?: string, overrideDomain?: string) => void;
  onStopRequest: () => void;
  onInspectEvent: (eventId: string) => void;
  onOpenLegal?: (section: LegalDocSection) => void;
}

export function DvkChatWorkspace({
  conversations,
  activeConversation,
  sending,
  mode,
  domainFocus,
  bankroll,
  health,
  engines,
  draftInput,
  onDraftChange,
  onModeChange,
  onDomainFocusChange,
  onBankrollChange,
  onSelectConversation,
  onNewConversation,
  onDeleteConversation,
  onSendMessage,
  onStopRequest,
  onInspectEvent,
  onOpenLegal,
}: DvkChatWorkspaceProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [bankrollDraft, setBankrollDraft] = useState(bankroll ? String(bankroll) : '');
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setBankrollDraft(bankroll ? String(bankroll) : '');
  }, [bankroll]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeConversation.messages.length, sending]);

  // Auto-resize composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(48, el.scrollHeight))}px`;
  }, [draftInput]);

  const handleBankrollBlur = () => {
    const cleaned = bankrollDraft.replace(/[^0-9.]/g, '');
    if (!cleaned) {
      onBankrollChange(null);
      return;
    }
    const n = Number(cleaned);
    if (Number.isFinite(n) && n >= 10 && n <= 10_000_000) {
      onBankrollChange(Math.round(n));
    } else {
      setBankrollDraft(bankroll ? String(bankroll) : '');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!sending && draftInput.trim().length >= 2) {
        onSendMessage();
      }
    }
  };

  const sidebarContent = (
    <div className="flex flex-col h-full">
      {/* New thread button */}
      <div className="p-4 border-b border-stone-200 dark:border-zinc-800 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            onNewConversation();
            setSidebarOpen(false);
          }}
          className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-xs font-semibold text-stone-900 dark:text-zinc-100 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New conversation</span>
        </button>
        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          aria-label="Close sidebar"
          className="lg:hidden min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-stone-900 dark:hover:text-zinc-100"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Conversation list */}
      <div className="flex-1 overflow-y-auto p-3 space-y-1">
        <div className="px-2 py-1 text-xs font-medium text-stone-500 dark:text-zinc-400">
          Conversations
        </div>
        {conversations.map((conv) => {
          const active = conv.id === activeConversation.id;
          return (
            <div
              key={conv.id}
              className={`group flex items-center gap-1 rounded-lg transition-colors ${
                active
                  ? 'bg-stone-200/80 dark:bg-zinc-800/90 text-stone-950 dark:text-zinc-50'
                  : 'text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-900'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onSelectConversation(conv.id);
                  setSidebarOpen(false);
                }}
                className="flex-1 min-w-0 min-h-[40px] px-2.5 py-2 text-left flex items-center gap-2 text-xs font-medium"
              >
                <MessageSquare className="w-3.5 h-3.5 shrink-0 text-stone-400 dark:text-zinc-500" />
                <span className="truncate">{conv.title}</span>
              </button>
              {conversations.length > 1 && (
                <button
                  type="button"
                  onClick={() => onDeleteConversation(conv.id)}
                  aria-label={`Delete ${conv.title}`}
                  className="min-h-[36px] min-w-[32px] inline-flex items-center justify-center text-stone-400 hover:text-rose-600 dark:hover:text-rose-400 opacity-70 group-hover:opacity-100 transition-opacity"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Bankroll cap & Live Worker Health footer inside sidebar */}
      <div className="p-4 border-t border-stone-200 dark:border-zinc-800 space-y-4">
        <div>
          <label
            htmlFor="dvk-bankroll"
            className="block text-xs font-medium text-stone-700 dark:text-zinc-300"
          >
            Bankroll cap (optional, 2% max)
          </label>
          <div className="mt-1.5 relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono text-stone-400 dark:text-zinc-500">
              $
            </span>
            <input
              id="dvk-bankroll"
              type="text"
              inputMode="numeric"
              value={bankrollDraft}
              onChange={(e) => setBankrollDraft(e.target.value)}
              onBlur={handleBankrollBlur}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleBankrollBlur();
              }}
              placeholder="Unit sizing only"
              className="w-full min-h-[38px] pl-6 pr-3 rounded-lg bg-white dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 text-xs font-mono tabular-nums text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-emerald-600"
            />
          </div>
          {bankroll && (
            <p className="mt-1 text-[11px] font-mono tabular-nums text-stone-500 dark:text-zinc-400">
              Single max: ${(bankroll * 0.02).toFixed(0)} · Parlay max: ${(bankroll * 0.015).toFixed(0)}
            </p>
          )}
        </div>

        {/* Real Worker & Agent Readiness Summary (unboxed text, zero decorative dots) */}
        <div className="space-y-1 text-[11px] text-stone-500 dark:text-zinc-400">
          <div className="font-medium text-stone-700 dark:text-zinc-300">Upstream &amp; Agents</div>
          <div className="flex items-center justify-between font-mono tabular-nums">
            <span>BetsWorker</span>
            <span className="text-emerald-700 dark:text-emerald-400">
              {health?.runtime === 'embedded' ? `Embedded v${health.version || '1.0'}` : health ? 'Online' : 'Checking'}
            </span>
          </div>
          <div className="flex items-center justify-between font-mono tabular-nums">
            <span>FanDuel</span>
            <span
              className={
                health?.fanduelCircuitOpen
                  ? 'text-rose-700 dark:text-rose-400 font-semibold'
                  : 'text-emerald-700 dark:text-emerald-400'
              }
            >
              {health ? (health.fanduelCircuitOpen ? 'Circuit Open' : 'Nominal') : 'Checking'}
            </span>
          </div>
          <div className="flex items-center justify-between font-mono tabular-nums">
            <span>ESPN</span>
            <span
              className={
                health?.espnCircuitOpen
                  ? 'text-rose-700 dark:text-rose-400 font-semibold'
                  : 'text-emerald-700 dark:text-emerald-400'
              }
            >
              {health ? (health.espnCircuitOpen ? 'Circuit Open' : 'Nominal') : 'Checking'}
            </span>
          </div>
          <div className="flex items-center justify-between font-mono tabular-nums">
            <span>Gemini</span>
            <span
              className={
                engines?.gemini.configured
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-700 dark:text-amber-400'
              }
            >
              {engines ? (engines.gemini.configured ? 'Ready' : 'Not set') : 'Checking'}
            </span>
          </div>
          <div className="flex items-center justify-between font-mono tabular-nums">
            <span>DeepSeek</span>
            <span
              className={
                engines?.deepseek.configured
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-700 dark:text-amber-400'
              }
            >
              {engines ? (engines.deepseek.configured ? 'Ready' : 'Not set') : 'Checking'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  const hasMessages = activeConversation.messages.length > 0;

  return (
    <div className="flex-1 flex min-h-0 max-w-[1440px] w-full mx-auto">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-[264px] shrink-0 border-r border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-Over Thread Drawer */}
      {sidebarOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[280px] max-w-[85vw] bg-stone-50 dark:bg-zinc-950 border-r border-stone-200 dark:border-zinc-800 h-full">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Conversational Canvas */}
      <section className="flex-1 flex flex-col min-w-0 bg-white dark:bg-zinc-950/60">
        {/* Mobile compact history bar */}
        <div className="lg:hidden flex items-center justify-between px-4 py-2 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/60 dark:bg-zinc-950">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="min-h-[38px] inline-flex items-center gap-1.5 text-xs font-medium text-stone-700 dark:text-zinc-300"
          >
            <History className="w-4 h-4" />
            <span className="truncate max-w-[200px]">{activeConversation.title}</span>
          </button>
          {health?.marketCircuitWarning && (
            <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
              Circuit alert
            </span>
          )}
        </div>

        {/* Circuit breaker banner if upstream market is tripped */}
        {health?.marketCircuitWarning && (
          <div className="px-4 sm:px-6 py-2.5 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200/80 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{health.marketCircuitWarning}</span>
          </div>
        )}

        {/* Message Scroll Area */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
          <div className="max-w-3xl mx-auto">
            {!hasMessages ? (
              <div className="py-8 sm:py-14 space-y-8">
                <div className="space-y-3">
                  <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-stone-950 dark:text-zinc-50">
                    Don&apos;s Vegas Killer
                  </h1>
                  <p className="text-sm sm:text-base text-stone-600 dark:text-zinc-400 max-w-2xl leading-relaxed">
                    Conversational quantitative desk powered by live{' '}
                    <span className="font-mono text-[13px] text-stone-800 dark:text-zinc-200">
                      BetsWorker
                    </span>{' '}
                    feeds, Gemini live web grounding, and DeepSeek calibrated edge auditing. Every
                    pick is shrunk toward de-vigged market prices, checked for signal conflicts,
                    and sized with fractional Kelly caps.
                  </p>
                </div>

                {/* Spec-Aligned Starter Prompts */}
                <div className="space-y-2.5">
                  <div className="text-xs font-medium text-stone-500 dark:text-zinc-400">
                    Ask the desk
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {STARTER_PROMPTS.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        disabled={sending}
                        onClick={() => onSendMessage(item.prompt, item.domain)}
                        className="text-left p-4 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50/50 dark:bg-zinc-900/40 hover:border-stone-300 dark:hover:border-zinc-700 hover:bg-stone-50 dark:hover:bg-zinc-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                      >
                        <div className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                          {item.label}
                        </div>
                        <p className="mt-1 text-xs text-stone-600 dark:text-zinc-400 line-clamp-2 leading-relaxed">
                          {item.prompt}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Concise Guardrail Note */}
                <div className="pt-4 border-t border-stone-200/80 dark:border-zinc-800/80 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs text-stone-600 dark:text-zinc-400">
                  <div>
                    <div className="font-semibold text-stone-800 dark:text-zinc-200">
                      Calibrated Shrinkage
                    </div>
                    <p className="mt-0.5 leading-relaxed">
                      Market-specific shrinkage toward two-way de-vigged FanDuel/ESPN lines (ML
                      0.55, Spread 0.45, Total 0.30) before EV.
                    </p>
                  </div>
                  <div>
                    <div className="font-semibold text-stone-800 dark:text-zinc-200">
                      Honest Prop &amp; Parlay Math
                    </div>
                    <p className="mt-0.5 leading-relaxed">
                      Cross-game correlation haircuts, 0.15x parlay Kelly, explicit agent-side prop
                      disclosures.
                    </p>
                  </div>
                  <div>
                    <div className="font-semibold text-stone-800 dark:text-zinc-200">
                      Hard Refusal Gates
                    </div>
                    <p className="mt-0.5 leading-relaxed">
                      Refuses sizing on model-only reads, data quality &lt;35%, conflicts, zero
                      total signals, palp/outliers (&gt;8.5 pts / &gt;12% EV), or negative EV.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-8 pb-4">
                {activeConversation.messages.map((msg) => {
                  if (msg.role === 'user') {
                    return (
                      <div key={msg.id} className="flex justify-end">
                        <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl bg-stone-900 dark:bg-zinc-100 text-white dark:text-zinc-950 px-4 py-3 text-sm sm:text-[15px] leading-relaxed">
                          {msg.content}
                        </div>
                      </div>
                    );
                  }

                  const normalizedMsg = normalizeAssistantMessage(msg);

                  return (
                    <article key={normalizedMsg.id} className="space-y-2">
                      {/* Clean unboxed assistant metadata line */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-zinc-400">
                        <span className="font-semibold text-stone-900 dark:text-zinc-100">
                          Don&apos;s Vegas Killer
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{providerSummaryLabel(normalizedMsg)}</span>
                        {normalizedMsg.quoteTimestamp && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              Quote {formatShortTime(normalizedMsg.quoteTimestamp)}
                            </span>
                          </>
                        )}
                      </div>

                      {normalizedMsg.error ? (
                        <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 p-4 text-sm text-rose-900 dark:text-rose-200">
                          {normalizedMsg.error}
                        </div>
                      ) : (
                        <>
                          {normalizedMsg.warnings && normalizedMsg.warnings.length > 0 && (
                            <div className="rounded-xl border border-amber-200/80 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5 space-y-1 text-xs text-amber-900 dark:text-amber-200">
                              {normalizedMsg.warnings.map((w, idx) => (
                                <div key={idx} className="flex items-start gap-2">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                  <span>{w}</span>
                                </div>
                              ))}
                            </div>
                          )}

                          <MarkdownProse content={normalizedMsg.content} />

                          <DvkPickCards
                            picks={normalizedMsg.picks || []}
                            parlay={normalizedMsg.parlay}
                            onInspectEvent={onInspectEvent}
                          />

                          <AssistantAuditDrawer message={normalizedMsg} />
                        </>
                      )}
                    </article>
                  );
                })}

                {sending && (
                  <div className="space-y-2 py-2">
                    <div className="flex items-center gap-2 text-xs text-stone-500 dark:text-zinc-400">
                      <span className="font-semibold text-stone-900 dark:text-zinc-100">
                        Don&apos;s Vegas Killer
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {mode === 'worker'
                          ? 'Querying embedded bets_worker.js /api/chat calibrated desk…'
                          : mode === 'dual'
                            ? 'Checking worker health, running calibration math, Gemini grounding & DeepSeek audit…'
                            : mode === 'gemini'
                              ? 'Fetching live slate, running calibration math & Gemini web grounding…'
                              : 'Fetching live slate, running calibration math & DeepSeek quant audit…'}
                      </span>
                    </div>
                    <div className="space-y-2 animate-pulse max-w-xl">
                      <div className="h-3.5 w-full rounded bg-stone-200 dark:bg-zinc-800" />
                      <div className="h-3.5 w-5/6 rounded bg-stone-200 dark:bg-zinc-800" />
                      <div className="h-3.5 w-2/3 rounded bg-stone-100 dark:bg-zinc-900" />
                    </div>
                  </div>
                )}

                <div ref={bottomRef} />
              </div>
            )}
          </div>
        </div>

        {/* Bottom Composer Dock */}
        <div className="border-t border-stone-200 dark:border-zinc-800 bg-stone-50/80 dark:bg-zinc-950/90 px-4 sm:px-8 py-3.5">
          <div className="max-w-3xl mx-auto space-y-2.5">
            <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 focus-within:border-stone-400 dark:focus-within:border-zinc-600 transition-colors p-2">
              <textarea
                ref={textareaRef}
                rows={1}
                value={draftInput}
                onChange={(e) => onDraftChange(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Ask for best bet of the day, a calibrated parlay, or a game edge audit…"
                aria-label="Message Don's Vegas Killer"
                className="w-full resize-none bg-transparent px-2.5 py-1.5 text-sm sm:text-[15px] text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none leading-relaxed"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 px-1 border-t border-stone-100 dark:border-zinc-800/80">
                <div className="flex flex-wrap items-center gap-2">
                  {/* Agent Engine Segmented Control */}
                  <div
                    role="group"
                    aria-label="Agent engine"
                    className="inline-flex items-center p-0.5 rounded-lg bg-stone-100 dark:bg-zinc-950 border border-stone-200/80 dark:border-zinc-800"
                  >
                    {(
                      [
                        { key: 'dual', label: 'Dual Agent' },
                        { key: 'gemini', label: 'Gemini' },
                        { key: 'deepseek', label: 'DeepSeek' },
                        { key: 'worker', label: 'Worker Desk' },
                      ] as Array<{ key: DvkChatMode; label: string }>
                    ).map((opt) => {
                      const active = mode === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => onModeChange(opt.key)}
                          className={`min-h-[30px] px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                            active
                              ? 'bg-white dark:bg-zinc-800 text-stone-950 dark:text-zinc-50 shadow-xs'
                              : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-100'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Domain Focus Select */}
                  <select
                    aria-label="Domain focus"
                    value={domainFocus}
                    onChange={(e) => onDomainFocusChange(e.target.value)}
                    className="min-h-[32px] px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-zinc-950 border border-stone-200/80 dark:border-zinc-800 text-xs font-medium text-stone-700 dark:text-zinc-300 focus:outline-none focus:border-emerald-600"
                  >
                    {FOCUS_DOMAINS.map((d) => (
                      <option key={d.key} value={d.key}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                {sending ? (
                  <button
                    type="button"
                    onClick={onStopRequest}
                    className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-rose-700 text-white text-xs font-semibold hover:bg-rose-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSendMessage()}
                    disabled={draftInput.trim().length < 2}
                    className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-700 dark:bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-800 dark:hover:bg-emerald-500 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>Send</span>
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-[11px] text-stone-500 dark:text-zinc-500 text-center">
              <span>
                Informational analytics only (not a sportsbook or financial advice) · 18+/21+
              </span>
              {onOpenLegal && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onOpenLegal('terms')}
                    className="hover:text-stone-900 dark:hover:text-zinc-200 underline-offset-2 hover:underline transition-colors"
                  >
                    Terms
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onOpenLegal('privacy')}
                    className="hover:text-stone-900 dark:hover:text-zinc-200 underline-offset-2 hover:underline transition-colors"
                  >
                    Privacy
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onOpenLegal('responsible')}
                    className="hover:text-stone-900 dark:hover:text-zinc-200 underline-offset-2 hover:underline transition-colors"
                  >
                    Responsible Gaming
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onOpenLegal('contact')}
                    className="hover:text-stone-900 dark:hover:text-zinc-200 underline-offset-2 hover:underline transition-colors"
                  >
                    Contact
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
