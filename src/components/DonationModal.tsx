import { ArrowRight, Sparkles, X, Zap } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect } from 'react';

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
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onDismiss]);

  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          role="dialog"
          aria-modal="false"
          aria-labelledby="dvk-clubhouse-upsell-title"
          aria-describedby="dvk-clubhouse-upsell-desc"
          initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          className="fixed z-40 bottom-[68px] left-4 right-4 sm:left-auto sm:right-5 sm:bottom-5 sm:w-[372px] rounded-2xl border border-white/[0.12] bg-[#0E131F]/95 backdrop-blur-md shadow-2xl p-4 text-[#F4F6FA]"
        >
          {/* Header Row */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-mono text-[11px] text-[#B8FF01] flex items-center gap-1.5">
                <Sparkles className="w-3 h-3" />
                <span>DVKbets™ · Clubhouse Pass</span>
              </p>
              <h2
                id="dvk-clubhouse-upsell-title"
                className="font-display text-base font-bold tracking-tight text-white mt-0.5"
              >
                Unlock All 0–79 Reports + 1 Free Sharp Credit
              </h2>
            </div>

            <button
              type="button"
              onClick={onDismiss}
              aria-label="Close upgrade dialog"
              className="min-h-[36px] min-w-[36px] -mr-1.5 -mt-1 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <p
            id="dvk-clubhouse-upsell-desc"
            className="mt-2 text-xs leading-relaxed text-zinc-300"
          >
            Activate the <span className="font-mono text-white font-semibold">$5/wk Clubhouse Pass</span>{' '}
            for sub-80 Intelligence Reports and receive{' '}
            <span className="font-mono text-[#B8FF01] font-semibold">+1 Sharp Research Credit ($50 value)</span>{' '}
            upon your first paid card charge.
          </p>

          <p className="mt-2 font-mono text-[10px] text-zinc-400">
            Informational analytics only (not a sportsbook or financial advice).
          </p>

          <div className="mt-3 space-y-2">
            <button
              type="button"
              onClick={onDonateClick}
              className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] text-xs font-bold transition-colors shadow-[0_0_24px_rgba(184,255,1,0.22)] whitespace-nowrap"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>Join Clubhouse ($5/wk)</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>

            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <button
                type="button"
                onClick={onDismiss}
                className="py-1 hover:text-white transition-colors whitespace-nowrap rounded"
              >
                Maybe later
              </button>
              <button
                type="button"
                onClick={onOptOut}
                className="py-1 hover:text-white transition-colors whitespace-nowrap rounded"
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
