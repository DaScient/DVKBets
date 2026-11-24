import { Check, Copy, ExternalLink, Moon, Rss, Sun } from 'lucide-react';
import { useState } from 'react';
import { getAbsoluteWorkerUrl, getRssFeedUrl } from '../services/api';
import { DOMAIN_CATALOG } from '../types/prediction';

interface SubscriptionsViewProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onSelectDomain: (domainKey: string) => void;
}

export function SubscriptionsView({
  theme,
  onToggleTheme,
  onSelectDomain,
}: SubscriptionsViewProps) {
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const copyFeed = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl((cur) => (cur === url ? null : cur)), 2000);
    } catch {
      setCopiedUrl(null);
    }
  };

  const opmlUrl = getAbsoluteWorkerUrl('/opml');
  const masterRssUrl = getAbsoluteWorkerUrl('/rss');
  const sourcesUrl = getAbsoluteWorkerUrl('/sources');

  return (
    <div className="px-4 sm:px-5 py-6 space-y-8">
      {/* Header */}
      <div className="border-b border-stone-200 dark:border-zinc-800 pb-5">
        <h2 className="font-display text-2xl font-bold text-stone-950 dark:text-zinc-50">
          RSS Subscriptions &amp; Reader Settings
        </h2>
        <p className="mt-1.5 text-sm text-stone-600 dark:text-zinc-400 max-w-2xl">
          Subscribe to the master wire, download the OPML bundle for NetNewsWire, Reeder, or Feedly, or copy any individual sport feed.
        </p>
      </div>

      {/* Appearance & Reader Preferences */}
      <section aria-label="Appearance" className="border-b border-stone-200 dark:border-zinc-800 pb-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
              Reading Theme
            </h3>
            <p className="text-sm text-stone-600 dark:text-zinc-400">
              Switch between daylight paper and dark ink surfaces.
            </p>
          </div>
          <button
            type="button"
            onClick={onToggleTheme}
            className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm font-medium text-stone-900 dark:text-zinc-100 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="w-4 h-4" />
                Light Mode
              </>
            ) : (
              <>
                <Moon className="w-4 h-4" />
                Dark Mode
              </>
            )}
          </button>
        </div>
      </section>

      {/* Master Bundles */}
      <section aria-label="Master feeds" className="space-y-3">
        <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
          Master Wire &amp; OPML Bundle
        </h3>

        <div className="divide-y divide-stone-200 dark:divide-zinc-800 border-y border-stone-200 dark:border-zinc-800">
          {[
            {
              title: 'Master RSS 2.0 Feed (All Domains)',
              desc: 'Every calibrated sports fixture, prediction market, and world desk item.',
              url: masterRssUrl,
            },
            {
              title: 'Complete OPML Feed Bundle',
              desc: 'Import all domains and leagues into your RSS client in one step.',
              url: opmlUrl,
            },
            {
              title: 'Upstream Provenance & Source Health',
              desc: 'Live upstream circuit status across ESPN, FanDuel, TheSportsDB, Polymarket, and Intel.',
              url: sourcesUrl,
            },
          ].map((entry) => (
            <div
              key={entry.url}
              className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <p className="font-medium text-stone-900 dark:text-zinc-100">{entry.title}</p>
                <p className="text-xs text-stone-600 dark:text-zinc-400 mt-0.5">{entry.desc}</p>
                <p className="font-mono text-xs text-stone-500 dark:text-zinc-500 truncate mt-1">
                  {entry.url}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void copyFeed(entry.url)}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-stone-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap"
                >
                  {copiedUrl === entry.url ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy URL
                    </>
                  )}
                </button>
                <a
                  href={entry.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors whitespace-nowrap"
                >
                  Open
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Per-domain feeds */}
      <section aria-label="Domain RSS feeds" className="space-y-3">
        <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
          Feeds by Domain
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 divide-y sm:divide-y-0 border-t border-stone-200 dark:border-zinc-800">
          {DOMAIN_CATALOG.filter((d) => d.key !== 'all').map((domain) => {
            const url = getRssFeedUrl(domain.key);
            const copied = copiedUrl === url;
            return (
              <div
                key={domain.key}
                className="flex items-center justify-between gap-3 py-3 border-b border-stone-200 dark:border-zinc-800"
              >
                <button
                  type="button"
                  onClick={() => onSelectDomain(domain.key)}
                  className="min-w-0 text-left py-1 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
                >
                  <div className="flex items-center gap-2">
                    <Rss className="w-3.5 h-3.5 text-stone-400 dark:text-zinc-500 shrink-0" />
                    <span className="font-medium text-sm text-stone-900 dark:text-zinc-100 group-hover:text-emerald-700 dark:group-hover:text-emerald-400 transition-colors">
                      {domain.label}
                    </span>
                    <span className="text-xs text-stone-400 dark:text-zinc-500">
                      · {domain.region}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-stone-500 dark:text-zinc-500 truncate pl-5 mt-0.5">
                    /feeds/{domain.key}.xml
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => void copyFeed(url)}
                  aria-label={`Copy ${domain.label} RSS URL`}
                  className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-stone-500 dark:text-zinc-400 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors shrink-0"
                >
                  {copied ? (
                    <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
