import { useCallback, useEffect, useRef, useState } from 'react';

export const DONATION_URL = 'https://cash.app/$DVKBets';
export const DONATION_CASHTAG = '$DVKBets';

const STORAGE_KEY = 'dvk.donationPrompt.v1';
const SESSION_SHOWN_KEY = 'dvk.donationPrompt.sessionShown.v1';

// Frequency & patience budgets — never fires on arrival, and only occasionally over time
const DISMISS_COOLDOWN_MS = 72 * 60 * 60 * 1000; // 3 days after dismiss
const DONATE_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000; // 14 days after opening Cash App
const INITIAL_DWELL_MS = 35_000; // 35s dwell before first gentle prompt
const REPEAT_DWELL_MS = 75_000; // 75s dwell on later eligible visits
const MIN_INTERACTIONS = 2; // Requires real engagement before surfacing
const REPEAT_OCCASIONAL_PROBABILITY = 0.35; // ~1 in 3 eligible return sessions

interface StoredDonationState {
  dismissedAt?: number;
  donatedAt?: number;
  optOut?: boolean;
  impressions?: number;
  lastShownAt?: number;
}

function readStoredState(): StoredDonationState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object') {
      return parsed as StoredDonationState;
    }
  } catch {
    // Ignore storage access errors
  }
  return {};
}

function writeStoredState(patch: Partial<StoredDonationState>): StoredDonationState {
  const next: StoredDonationState = { ...readStoredState(), ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota / storage errors
  }
  return next;
}

function wasShownThisSession(): boolean {
  try {
    return sessionStorage.getItem(SESSION_SHOWN_KEY) === '1';
  } catch {
    return false;
  }
}

function markShownThisSession(): void {
  try {
    sessionStorage.setItem(SESSION_SHOWN_KEY, '1');
  } catch {
    // Ignore storage errors
  }
}

function isUserActivelyTyping(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return (el as HTMLElement).isContentEditable === true;
}

function isEligibleForAutoPrompt(state: StoredDonationState, now: number): boolean {
  if (state.optOut) return false;
  if (wasShownThisSession()) return false;
  if (state.donatedAt && now - state.donatedAt < DONATE_COOLDOWN_MS) return false;
  if (state.dismissedAt && now - state.dismissedAt < DISMISS_COOLDOWN_MS) return false;
  if (state.lastShownAt && now - state.lastShownAt < DISMISS_COOLDOWN_MS) return false;
  return true;
}

export interface UseDonationPromptOptions {
  /** Suppresses automatic popups while another modal/drawer is open or a desk query is streaming. */
  suppressed?: boolean;
}

export function useDonationPrompt({ suppressed = false }: UseDonationPromptOptions = {}) {
  const [isOpen, setIsOpen] = useState(false);
  const [triggerSource, setTriggerSource] = useState<'auto' | 'manual'>('auto');

  const suppressedRef = useRef(suppressed);
  suppressedRef.current = suppressed;

  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const mountedAtRef = useRef<number>(Date.now());
  const interactionsRef = useRef<number>(0);
  const lastPassiveInteractionAtRef = useRef<number>(0);

  // Decide once per session whether a returning eligible session rolls into the occasional cohort
  const sessionCohortAllowedRef = useRef<boolean | null>(null);
  if (sessionCohortAllowedRef.current === null) {
    const stored = readStoredState();
    const priorImpressions = stored.impressions ?? 0;
    if (priorImpressions === 0) {
      sessionCohortAllowedRef.current = true;
    } else {
      sessionCohortAllowedRef.current = Math.random() < REPEAT_OCCASIONAL_PROBABILITY;
    }
  }

  const tryAutoOpen = useCallback(() => {
    if (isOpenRef.current || suppressedRef.current) return;
    if (!sessionCohortAllowedRef.current) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (isUserActivelyTyping()) return;

    const now = Date.now();
    const stored = readStoredState();
    if (!isEligibleForAutoPrompt(stored, now)) return;

    const requiredDwell = (stored.impressions ?? 0) === 0 ? INITIAL_DWELL_MS : REPEAT_DWELL_MS;
    const elapsed = now - mountedAtRef.current;
    if (elapsed < requiredDwell) return;
    if (interactionsRef.current < MIN_INTERACTIONS) return;

    markShownThisSession();
    writeStoredState({
      impressions: (stored.impressions ?? 0) + 1,
      lastShownAt: now,
    });
    setTriggerSource('auto');
    setIsOpen(true);
  }, []);

  const registerMeaningfulAction = useCallback(() => {
    interactionsRef.current += 1;
    // Slight delay so we never pop up mid-click transition
    window.setTimeout(() => {
      tryAutoOpen();
    }, 900);
  }, [tryAutoOpen]);

  useEffect(() => {
    const onPassiveInteract = () => {
      const now = Date.now();
      // Throttle passive gestures (e.g. scrolling/clicking) so a single gesture counts once
      if (now - lastPassiveInteractionAtRef.current < 4_000) return;
      lastPassiveInteractionAtRef.current = now;
      interactionsRef.current += 1;
    };

    window.addEventListener('pointerdown', onPassiveInteract, { passive: true });
    window.addEventListener('scroll', onPassiveInteract, { passive: true, capture: true });

    const intervalId = window.setInterval(() => {
      tryAutoOpen();
    }, 10_000);

    return () => {
      window.removeEventListener('pointerdown', onPassiveInteract);
      window.removeEventListener('scroll', onPassiveInteract, { capture: true });
      window.clearInterval(intervalId);
    };
  }, [tryAutoOpen]);

  const openManually = useCallback(() => {
    setTriggerSource('manual');
    setIsOpen(true);
  }, []);

  const dismiss = useCallback(() => {
    setIsOpen(false);
    markShownThisSession();
    writeStoredState({ dismissedAt: Date.now() });
  }, []);

  const optOutPermanently = useCallback(() => {
    setIsOpen(false);
    markShownThisSession();
    writeStoredState({ optOut: true, dismissedAt: Date.now() });
  }, []);

  const recordDonateClick = useCallback(() => {
    markShownThisSession();
    writeStoredState({ donatedAt: Date.now(), dismissedAt: Date.now() });
    setIsOpen(false);
  }, []);

  return {
    isOpen,
    triggerSource,
    openManually,
    dismiss,
    optOutPermanently,
    recordDonateClick,
    registerMeaningfulAction,
  };
}
