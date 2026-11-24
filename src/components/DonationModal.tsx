import { Check, Copy, ExternalLink, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import { DONATION_CASHTAG, DONATION_URL } from '../hooks/useDonationPrompt';

interface DonationModalProps {
  open: boolean;
  onDismiss: () => void;
  onOptOut: () => void;
  onDonateClick: () => void;
}

export function DonationModal({
  open,
  onDismiss,
  onOptOut,
  onDonateClick,
}: DonationModalProps) {
  const [copied, setCopied] = useState(false);
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onDismiss]);

  useEffect(() => {
    if (!open) setCopied(false);
  }, [open]);

  const handleCopyCashtag = async () => {
    try {
      await navigator.clipboard.writeText(DONATION_CASHTAG);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard permission errors cleanly
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          role="dialog"
          aria-modal="false"
          aria-labelledby="dvk-donation-title"
          aria-describedby="dvk-donation-desc"
          initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          className="fixed z-40 bottom-[68px] left-4 right-4 sm:left-auto sm:right-5 sm:bottom-5 sm:w-[356px] rounded-xl border border-stone-200 dark:border-zinc-800 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md shadow-lg shadow-stone-950/8 dark:shadow-black/40 p-4 text-stone-900 dark:text-zinc-100"
        >
          {/* Header Row */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] text-stone-500 dark:text-zinc-400">
                DVKbets™ <span aria-hidden="true">·</span> Reader Supported
              </p>
              <h2
                id="dvk-donation-title"
                className="font-display text-base font-bold tracking-tight text-stone-950 dark:text-zinc-50 mt-0.5"
              >
                Make Your Donation
              </h2>
            </div>

            <button
              type="button"
              onClick={onDismiss}
              aria-label="Close donation dialog"
              className="min-h-[36px] min-w-[36px] -mr-1.5 -mt-1 inline-flex items-center justify-center rounded-lg text-stone-400 hover:text-stone-900 dark:text-zinc-500 dark:hover:text-zinc-100 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Concise Copy */}
          <p
            id="dvk-donation-desc"
            className="mt-2 text-xs leading-relaxed text-stone-600 dark:text-zinc-400"
          >
            Help keep live multi-book odds feeds, latency audits, and quantitative desk tools
            independent and free to access.
          </p>

          {/* Cash App Handle Row */}
          <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-stone-200/90 dark:border-zinc-800 bg-stone-50/80 dark:bg-zinc-950/70 px-3 py-2">
            <div className="min-w-0">
              <div className="text-[11px] text-stone-500 dark:text-zinc-400">Cash App</div>
              <div className="font-mono text-xs font-semibold text-stone-950 dark:text-zinc-50 truncate">
                {DONATION_CASHTAG}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleCopyCashtag()}
              className="min-h-[32px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-xs font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>

          {/* Primary Action & Quiet Dismissal Controls */}
          <div className="mt-3 space-y-2">
            <a
              href={DONATION_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onDonateClick}
              className="w-full min-h-[40px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-zinc-900"
            >
              <span>Donate on Cash App</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>

            <div className="flex items-center justify-between text-[11px] text-stone-500 dark:text-zinc-400">
              <button
                type="button"
                onClick={onDismiss}
                className="py-1 hover:text-stone-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
              >
                Maybe later
              </button>
              <button
                type="button"
                onClick={onOptOut}
                className="py-1 hover:text-stone-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
              >
                Don&apos;t show again
              </button>
            </div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
