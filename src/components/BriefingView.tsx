import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  RefreshCw,
  Send,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { SlateBriefingState } from '../hooks/useSlateBriefing';
import type { InsightEngineMode, MoverInsight, SlateRecommendation } from '../types/insights';
import { DOMAIN_CATALOG } from '../types/prediction';

interface BriefingViewProps {
  domain: string;
  eventsCount: number;
  moversCount: number;
  state: SlateBriefingState;
  onOpenEventById: (eventId: string) => void;
}

const ENGINE_OPTIONS: { key: InsightEngineMode; label: string; hint: string }[] = [
  {
    key: 'dual',
    label: 'Dual Engine',
    hint: 'Gemini live web grounding feeds DeepSeek quantitative edge audit',
  },
  {
    key: 'gemini',
    label: 'Gemini Live',
    hint: 'Real-time Google Search catalysts and verified web citations',
  },
  {
    key: 'deepseek',
    label: 'DeepSeek Quant',
    hint: 'Probability calibration, Kelly sizing, and conflict stress-testing',
  },
];

const QUICK_PROMPTS = [
  'Build a disciplined 3-unit card from today’s highest-EV edges',
  'Which live movers look like sharp steam versus overreaction?',
  'Identify the riskiest high-confidence pick on this slate and why',
];

function actionTone(action: SlateRecommendation['action']): string {
  switch (action) {
    case 'Strong Play':
      return 'text-emerald-700 dark:text-emerald-400 font-semibold';
    case 'Selective Play':
      return 'text-emerald-600 dark:text-emerald-300 font-semibold';
    case 'Fade Risk':
      return 'text-rose-700 dark:text-rose-400 font-semibold';
    default:
      return 'text-amber-700 dark:text-amber-400 font-semibold';
  }
}

function moverTone(classification: MoverInsight['classification']): string {
  switch (classification) {
    case 'Sharp Steam':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'News Driven':
      return 'text-sky-700 dark:text-sky-400';
    case 'Mean Reversion':
      return 'text-amber-700 dark:text-amber-400';
    default:
      return 'text-rose-700 dark:text-rose-400';
  }
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function BriefingView({
  domain,
  eventsCount,
  moversCount,
  state,
  onOpenEventById,
}: BriefingViewProps) {
  const [questionInput, setQuestionInput] = useState('');
  const [showReasoning, setShowReasoning] = useState(false);
  const [showQaReasoning, setShowQaReasoning] = useState(false);

  const domainLabel =
    DOMAIN_CATALOG.find((d) => d.key === domain)?.label || 'All Feeds';
  const activeOption =
    ENGINE_OPTIONS.find((opt) => opt.key === state.mode) || ENGINE_OPTIONS[0];
  const { briefing } = state;

  const handleAsk = (e: FormEvent) => {
    e.preventDefault();
    if (!questionInput.trim() || state.qaLoading) return;
    void state.askQuestion(questionInput);
  };

  const runQuickPrompt = (prompt: string) => {
    setQuestionInput(prompt);
    void state.askQuestion(prompt);
  };

  return (
    <div className="px-4 sm:px-5 py-6 space-y-8">
      {/* Editorial Header & Controls */}
      <header className="space-y-4 pb-5 border-b border-stone-200 dark:border-zinc-800">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <h2 className="font-display text-2xl font-bold tracking-tight text-stone-950 dark:text-zinc-50">
              Live Predictive Briefing
            </h2>
            <p className="text-xs text-stone-500 dark:text-zinc-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-medium text-stone-700 dark:text-zinc-300">{domainLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{eventsCount} feed events</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{moversCount} live movers</span>
              {briefing?.generatedAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    Updated{' '}
                    {new Date(briefing.generatedAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </>
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void state.generate()}
            disabled={state.loading || (eventsCount === 0 && moversCount === 0)}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-stone-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-semibold hover:bg-stone-800 dark:hover:bg-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${state.loading ? 'animate-spin' : ''}`} />
            <span>
              {state.loading
                ? 'Analyzing Live Slate…'
                : briefing
                  ? 'Refresh Briefing'
                  : 'Generate Briefing'}
            </span>
          </button>
        </div>

        {/* Engine Mode Segmented Control */}
        <div className="space-y-1.5">
          <div
            role="radiogroup"
            aria-label="Intelligence engine mode"
            className="inline-flex items-center gap-1 p-1 rounded-lg bg-stone-100 dark:bg-zinc-900 max-w-full overflow-x-auto no-scrollbar"
          >
            {ENGINE_OPTIONS.map((opt) => {
              const active = state.mode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => state.setMode(opt.key)}
                  className={`min-h-[36px] px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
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
          <p className="text-xs text-stone-500 dark:text-zinc-400">
            {activeOption.hint}
            {state.status && (
              <>
                {' · '}
                <span className="font-mono text-[11px]">
                  Gemini ({state.status.gemini.configured ? state.status.gemini.model : 'not set'}) / DeepSeek (
                  {state.status.deepseek.configured ? state.status.deepseek.model : 'not set'})
                </span>
              </>
            )}
          </p>
        </div>
      </header>

      {/* Error Surface */}
      {state.error && (
        <div
          role="alert"
          className="p-4 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-sm text-rose-800 dark:text-rose-200 space-y-1"
        >
          <p className="font-medium">Briefing could not be completed</p>
          <p className="text-xs leading-relaxed opacity-90">{state.error}</p>
        </div>
      )}

      {/* Loading Skeleton */}
      {state.loading && (
        <div className="space-y-4 py-2" aria-live="polite">
          <p className="text-xs font-mono text-stone-500 dark:text-zinc-400">
            {state.mode === 'dual'
              ? 'Step 1/2: Grounding breaking news via Gemini Search · Step 2/2: Auditing EV & risk via DeepSeek…'
              : state.mode === 'gemini'
                ? 'Searching real-time catalysts and verifying citations with Gemini…'
                : 'Auditing probabilities, vig, and Kelly sizing with DeepSeek…'}
          </p>
          <div className="space-y-3 animate-pulse">
            <div className="h-24 rounded-xl bg-stone-100 dark:bg-zinc-900" />
            <div className="h-32 rounded-xl bg-stone-100 dark:bg-zinc-900" />
            <div className="h-32 rounded-xl bg-stone-100 dark:bg-zinc-900" />
          </div>
        </div>
      )}

      {/* Initial Ready State (before first generation) */}
      {!state.loading && !briefing && !state.error && (
        <section className="p-5 sm:p-6 rounded-xl bg-stone-100/70 dark:bg-zinc-900/80 border border-stone-200 dark:border-zinc-800 space-y-4">
          <div className="space-y-1.5">
            <h3 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
              Dual-Engine Slate Synthesis
            </h3>
            <p className="text-sm leading-relaxed text-stone-600 dark:text-zinc-400 max-w-2xl">
              Combine live real-world news grounding from Gemini with quantitative probability, EV, and Kelly-sizing audits from DeepSeek across your active {domainLabel.toLowerCase()} feed and real-time movers wire.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-stone-200 dark:border-zinc-800 text-xs leading-relaxed text-stone-600 dark:text-zinc-400">
            <div>
              <p className="font-semibold text-stone-900 dark:text-zinc-100 mb-0.5">
                Gemini Live Grounding
              </p>
              <p>
                Scans late injury news, confirmed lineups, weather updates, and market headlines via Google Search and returns verifiable source links.
              </p>
            </div>
            <div>
              <p className="font-semibold text-stone-900 dark:text-zinc-100 mb-0.5">
                DeepSeek Quantitative Audit
              </p>
              <p>
                Evaluates model vs. market edge, penalizes signal conflicts and thin liquidity, and produces entry price guardrails and invalidation triggers.
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Active Briefing Results */}
      {!state.loading && briefing && (
        <div className="space-y-8">
          {/* Partial provider warning if one engine errored while the other succeeded */}
          {(briefing.providers.gemini.error || briefing.providers.deepseek.error) && (
            <div className="p-3.5 rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 space-y-1">
              {briefing.providers.gemini.error && (
                <p>Gemini note: {briefing.providers.gemini.error}</p>
              )}
              {briefing.providers.deepseek.error && (
                <p>DeepSeek note: {briefing.providers.deepseek.error}</p>
              )}
            </div>
          )}

          {/* Executive Wire Summary */}
          <section
            aria-label="Executive briefing summary"
            className="p-5 rounded-xl bg-stone-100/80 dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-500 dark:text-zinc-400">
              <span className="font-semibold text-stone-800 dark:text-zinc-200">
                Executive Wire Brief
              </span>
              <span className="font-mono tabular-nums">
                {[
                  briefing.providers.gemini.used
                    ? `Gemini (${((briefing.providers.gemini.latencyMs ?? 0) / 1000).toFixed(1)}s)`
                    : null,
                  briefing.providers.deepseek.used
                    ? `DeepSeek ${briefing.providers.deepseek.model === 'deepseek-reasoner' ? 'R1' : 'Chat'} (${((briefing.providers.deepseek.latencyMs ?? 0) / 1000).toFixed(1)}s)`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>

            <p className="text-[15px] leading-relaxed text-stone-900 dark:text-zinc-100">
              {briefing.executiveSummary}
            </p>

            {briefing.marketPulse && briefing.marketPulse !== briefing.executiveSummary && (
              <div className="pt-3 border-t border-stone-200 dark:border-zinc-800 text-xs leading-relaxed text-stone-600 dark:text-zinc-400">
                <span className="font-semibold text-stone-800 dark:text-zinc-200">
                  Live Web Pulse (Gemini):{' '}
                </span>
                {briefing.marketPulse}
              </div>
            )}
          </section>

          {/* Ranked Predictive Recommendations */}
          {briefing.recommendations.length > 0 && (
            <section aria-label="Top predictive recommendations" className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
                  Top Predictive Recommendations
                </h3>
                <span className="font-mono tabular-nums text-xs text-stone-500 dark:text-zinc-400">
                  {briefing.recommendations.length} ranked plays
                </span>
              </div>

              <div className="divide-y divide-stone-200 dark:divide-zinc-800 border-y border-stone-200 dark:border-zinc-800">
                {briefing.recommendations.map((rec, idx) => (
                  <article key={`${rec.eventId}-${idx}`} className="py-4 space-y-2.5">
                    {/* Unboxed Metadata Line */}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-zinc-400">
                      <span className="font-mono tabular-nums text-stone-400 dark:text-zinc-500">
                        {String(idx + 1).padStart(2, '0')}.
                      </span>
                      <span className={`font-mono uppercase tracking-wide ${actionTone(rec.action)}`}>
                        {rec.action}
                      </span>
                      {rec.league && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{rec.league}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-stone-700 dark:text-zinc-300">
                        {rec.calibratedConfidence}/100 calibrated
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums font-medium text-stone-800 dark:text-zinc-200">
                        {rec.suggestedUnits.toFixed(2)}u
                      </span>
                    </div>

                    {/* Event & Pick Header (clickable to open ArticleReader) */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <button
                          type="button"
                          onClick={() => onOpenEventById(rec.eventId)}
                          className="text-left group inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
                        >
                          <h4 className="font-display text-base sm:text-[17px] font-bold text-stone-950 dark:text-zinc-50 group-hover:text-emerald-700 dark:group-hover:text-emerald-400 transition-colors">
                            {rec.eventName}
                          </h4>
                          <ChevronRight className="w-4 h-4 text-stone-400 group-hover:text-emerald-700 dark:group-hover:text-emerald-400 shrink-0" />
                        </button>
                        <p className="text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                          {rec.pick}{' '}
                          <span className="font-mono text-xs font-normal text-stone-500 dark:text-zinc-400">
                            / Guardrail: {rec.maxEntryPrice}
                          </span>
                        </p>
                      </div>
                    </div>

                    {/* Dual-Engine Rationale Grid */}
                    <div className="space-y-1.5 text-sm leading-relaxed text-stone-700 dark:text-zinc-300">
                      {rec.quantRationale && (
                        <p>
                          <span className="font-medium text-stone-900 dark:text-zinc-100">
                            Quantitative Edge:{' '}
                          </span>
                          {rec.quantRationale}
                        </p>
                      )}
                      {rec.liveContext && (
                        <p className="text-stone-600 dark:text-zinc-400">
                          <span className="font-medium text-stone-800 dark:text-zinc-200">
                            Live Context:{' '}
                          </span>
                          {rec.liveContext}
                        </p>
                      )}
                    </div>

                    {rec.invalidationTrigger && (
                      <p className="text-xs text-stone-500 dark:text-zinc-400 pt-1">
                        <span className="font-medium text-stone-700 dark:text-zinc-300">
                          Invalidation trigger:{' '}
                        </span>
                        {rec.invalidationTrigger}
                      </p>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )}

          {/* Live Movers Divergence Analysis */}
          {briefing.moverInsights.length > 0 && (
            <section aria-label="Live mover stream analysis" className="space-y-3">
              <h3 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
                Live Mover Divergence
              </h3>
              <ul className="divide-y divide-stone-200 dark:divide-zinc-800 border-y border-stone-200 dark:border-zinc-800">
                {briefing.moverInsights.map((m, idx) => (
                  <li key={`${m.eventId}-${idx}`} className="py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenEventById(m.eventId)}
                        className="text-sm font-semibold text-stone-950 dark:text-zinc-50 hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors inline-flex items-center gap-1"
                      >
                        <span>{m.eventName}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-stone-400" />
                      </button>
                      <span className={`font-mono text-xs font-semibold ${moverTone(m.classification)}`}>
                        {m.classification}
                      </span>
                    </div>
                    <p className="text-sm text-stone-600 dark:text-zinc-400 mt-1 leading-relaxed">
                      {m.summary}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Risk & Contrarian Trap Warnings */}
          {briefing.riskWarnings.length > 0 && (
            <section aria-label="Contrarian risk warnings" className="space-y-2.5">
              <h3 className="font-display text-base font-bold text-stone-950 dark:text-zinc-50 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Risk &amp; Trap Warnings</span>
              </h3>
              <ul className="space-y-2.5">
                {briefing.riskWarnings.map((rw, idx) => (
                  <li
                    key={`${rw.eventId}-${idx}`}
                    className="p-3.5 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-900/50 text-sm"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenEventById(rw.eventId)}
                      className="font-semibold text-stone-900 dark:text-zinc-100 hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors"
                    >
                      {rw.eventName}
                    </button>
                    <p className="text-xs leading-relaxed text-stone-600 dark:text-zinc-400 mt-1">
                      {rw.warning}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Optional DeepSeek Chain-of-Thought Disclosure */}
          {briefing.deepseekReasoning && (
            <section className="border-t border-stone-200 dark:border-zinc-800 pt-4">
              <button
                type="button"
                onClick={() => setShowReasoning((v) => !v)}
                className="min-h-[40px] inline-flex items-center gap-1.5 text-xs font-medium text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100 transition-colors"
              >
                {showReasoning ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
                <span>
                  {showReasoning ? 'Hide DeepSeek quantitative reasoning' : 'Show DeepSeek quantitative reasoning'}
                </span>
              </button>
              {showReasoning && (
                <pre className="mt-2 p-3.5 rounded-xl bg-stone-100/80 dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 text-xs font-mono leading-relaxed text-stone-700 dark:text-zinc-300 whitespace-pre-wrap overflow-x-auto max-h-72 overflow-y-auto">
                  {briefing.deepseekReasoning}
                </pre>
              )}
            </section>
          )}

          {/* Grounded Web Citations from Gemini Search */}
          {briefing.groundingSources.length > 0 && (
            <section
              aria-label="Grounded web sources"
              className="border-t border-stone-200 dark:border-zinc-800 pt-4 space-y-2"
            >
              <h3 className="text-xs font-semibold text-stone-700 dark:text-zinc-300">
                Verified Web Sources (Gemini Search Grounding)
              </h3>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-stone-600 dark:text-zinc-400">
                {briefing.groundingSources
                  .filter((src) => isSafeHttpUrl(src.uri))
                  .map((src) => (
                    <a
                      key={src.uri}
                      href={src.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 underline decoration-stone-300 dark:decoration-zinc-700 underline-offset-2 hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors"
                    >
                      <span className="truncate max-w-[240px]">{src.title}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Interactive Live Desk Q&A */}
      <section
        aria-label="Ask the live predictive desk"
        className="pt-6 border-t border-stone-200 dark:border-zinc-800 space-y-4"
      >
        <div>
          <h3 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
            Interrogate the Live Slate
          </h3>
          <p className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5">
            Ask for custom portfolio cards, injury stress-tests, or specific mover checks grounded in today’s live data.
          </p>
        </div>

        {/* Starter Prompts */}
        <div className="flex flex-wrap gap-2">
          {QUICK_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => runQuickPrompt(prompt)}
              disabled={state.qaLoading}
              className="min-h-[38px] text-left px-3 py-1.5 rounded-lg border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-900 text-xs text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors"
            >
              {prompt}
            </button>
          ))}
        </div>

        <form onSubmit={handleAsk} className="flex items-center gap-2">
          <input
            type="text"
            value={questionInput}
            onChange={(e) => setQuestionInput(e.target.value)}
            maxLength={500}
            placeholder="Ask about live edges, line traps, unit allocation, or breaking news…"
            aria-label="Ask a question about the live feed"
            className="flex-1 min-w-0 min-h-[44px] px-3.5 rounded-xl bg-stone-100 dark:bg-zinc-900 border border-transparent focus:border-stone-300 dark:focus:border-zinc-700 text-sm text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none transition-colors"
          />
          <button
            type="submit"
            disabled={state.qaLoading || !questionInput.trim()}
            className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl bg-stone-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-semibold hover:bg-stone-800 dark:hover:bg-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{state.qaLoading ? 'Analyzing…' : 'Ask Desk'}</span>
          </button>
        </form>

        {state.qaError && (
          <p className="text-xs text-rose-700 dark:text-rose-400">{state.qaError}</p>
        )}

        {state.qaAnswer && (
          <div className="p-4 sm:p-5 rounded-xl bg-stone-100/80 dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-500 dark:text-zinc-400">
              <span className="font-medium text-stone-800 dark:text-zinc-200">
                Q: {state.qaQuestion}
              </span>
              <span className="font-mono text-[11px]">
                {[
                  state.qaAnswer.providers.gemini.used ? 'Gemini' : null,
                  state.qaAnswer.providers.deepseek.used ? 'DeepSeek' : null,
                ]
                  .filter(Boolean)
                  .join(' + ')}
              </span>
            </div>

            <div className="text-sm leading-relaxed text-stone-800 dark:text-zinc-200 whitespace-pre-wrap">
              {state.qaAnswer.answer}
            </div>

            {state.qaAnswer.keyTakeaways.length > 0 && (
              <ul className="space-y-1.5 pt-2 border-t border-stone-200 dark:border-zinc-800 text-xs text-stone-700 dark:text-zinc-300">
                {state.qaAnswer.keyTakeaways.map((takeaway, idx) => (
                  <li key={idx} className="flex gap-2">
                    <span className="font-mono text-stone-400 dark:text-zinc-500">
                      {String(idx + 1).padStart(2, '0')}.
                    </span>
                    <span>{takeaway}</span>
                  </li>
                ))}
              </ul>
            )}

            {state.qaAnswer.referencedEventIds.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-stone-200 dark:border-zinc-800">
                <span className="text-xs text-stone-500 dark:text-zinc-400">Open event:</span>
                {state.qaAnswer.referencedEventIds.map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onOpenEventById(id)}
                    className="min-h-[34px] px-2.5 py-1 rounded-md border border-stone-300 dark:border-zinc-700 text-xs font-mono text-stone-800 dark:text-zinc-200 hover:bg-stone-200/70 dark:hover:bg-zinc-800 transition-colors"
                  >
                    {id.slice(0, 28)}
                  </button>
                ))}
              </div>
            )}

            {state.qaAnswer.deepseekReasoning && (
              <div className="pt-2 border-t border-stone-200 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => setShowQaReasoning((v) => !v)}
                  className="text-xs font-medium text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100 inline-flex items-center gap-1"
                >
                  {showQaReasoning ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  <span>{showQaReasoning ? 'Hide reasoning' : 'Show DeepSeek reasoning'}</span>
                </button>
                {showQaReasoning && (
                  <pre className="mt-2 p-3 rounded-lg bg-white/80 dark:bg-zinc-950 border border-stone-200 dark:border-zinc-800 text-xs font-mono text-stone-600 dark:text-zinc-300 whitespace-pre-wrap max-h-56 overflow-y-auto">
                    {state.qaAnswer.deepseekReasoning}
                  </pre>
                )}
              </div>
            )}

            {state.qaAnswer.groundingSources.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2 border-t border-stone-200 dark:border-zinc-800 text-xs text-stone-500 dark:text-zinc-400">
                {state.qaAnswer.groundingSources
                  .filter((src) => isSafeHttpUrl(src.uri))
                  .map((src) => (
                    <a
                      key={src.uri}
                      href={src.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-emerald-700 dark:hover:text-emerald-400"
                    >
                      <span className="truncate max-w-[200px]">{src.title}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
