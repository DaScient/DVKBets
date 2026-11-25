/**
 * Shared HTTP 402 Billing / Credit Depletion Circuit Breaker for Live Web Grounding.
 *
 * Used across both `server/dvkEngine.ts` and `server/intelligence.ts` so that a 402
 * prepayment/credit failure on the live web grounding step immediately activates an
 * explicit degraded-mode flag, trips a 5-minute cooldown circuit breaker, and surfaces
 * a clear alert in health, engine status, telemetry, and UI banners rather than failing silently.
 */

export const GROUNDING_402_COOLDOWN_MS = 5 * 60_000;

export interface GroundingCircuitState {
  open: boolean;
  degradedMode: boolean;
  openUntil: number;
  reason: string | null;
  alert: string | null;
}

let groundingCircuitOpenUntil = 0;
let groundingCircuitReason: string | null = null;

export function isBilling402Error(err: unknown): boolean {
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (rec.status === 402 || rec.statusCode === 402 || rec.code === 402 || rec.code === '402') {
      return true;
    }
    if (typeof rec.message === 'string') {
      if (
        rec.message.includes('402') ||
        /prepayment credits|billing|insufficient.*credit|payment required/i.test(rec.message)
      ) {
        return true;
      }
    }
  }
  const raw = err instanceof Error ? err.message : String(err);
  return (
    raw.includes('402') ||
    /prepayment credits|billing|insufficient.*credit|payment required/i.test(raw)
  );
}

export function tripGrounding402Circuit(
  reason: string,
  cooldownMs: number = GROUNDING_402_COOLDOWN_MS
): void {
  groundingCircuitOpenUntil = Date.now() + Math.max(1_000, cooldownMs);
  groundingCircuitReason = reason.trim().slice(0, 240) || 'HTTP 402 billing/credit depletion';
}

export function getGroundingCircuitState(nowMs: number = Date.now()): GroundingCircuitState {
  const open = nowMs < groundingCircuitOpenUntil;
  const reason = open ? groundingCircuitReason : null;
  const alert = open
    ? `Live web grounding degraded (HTTP 402 billing/credit depletion): ${reason || 'credits exhausted'}. Operating in explicit degraded mode using free ESPN/RSS context feeds until credits are restored.`
    : null;
  return {
    open,
    degradedMode: open,
    openUntil: open ? groundingCircuitOpenUntil : 0,
    reason,
    alert,
  };
}

export function resetGroundingCircuitForTests(): void {
  groundingCircuitOpenUntil = 0;
  groundingCircuitReason = null;
}
