import { ArrowLeft, KeyRound, Lock, ShieldAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { loginMembersSession } from '../../services/membersRlApi';

interface MembersAuthGateProps {
  usingDevFallback?: boolean;
  onAuthenticated: (expiresAt?: number) => void;
  onBackToDesk: () => void;
}

export function MembersAuthGate({
  usingDevFallback = false,
  onAuthenticated,
  onBackToDesk,
}: MembersAuthGateProps) {
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await loginMembersSession(password);
      if (res.ok && res.authenticated) {
        setPassword('');
        onAuthenticated(res.expiresAt);
      } else {
        setError(res.error || 'Access denied.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication request failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#06080D] text-[#F4F6FA] flex flex-col justify-between p-4 sm:p-8 selection:bg-[#B8FF01] selection:text-[#06080D]">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 opacity-70"
        style={{
          backgroundImage:
            'radial-gradient(circle at 12% 12%, rgba(184,255,1,0.11), transparent 36%), radial-gradient(circle at 88% 10%, rgba(255,184,0,0.09), transparent 36%)',
        }}
      />
      <div className="relative flex items-center justify-between max-w-5xl w-full mx-auto">
        <button
          type="button"
          onClick={onBackToDesk}
          className="min-h-[36px] inline-flex items-center gap-2 text-xs font-mono text-zinc-400 hover:text-white transition-colors whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>RETURN TO PUBLIC DESK</span>
        </button>
        <div className="text-[11px] font-mono text-zinc-400 uppercase tracking-wider tabular-nums">
          DVKbets<sup className="text-[#B8FF01] ml-0.5">™</sup> · QUANT RL BOUNDARY
        </div>
      </div>

      <main className="relative w-full max-w-md mx-auto my-auto py-12">
        <div className="bg-[#0E131F] border border-[#B8FF01]/30 rounded-2xl p-6 sm:p-7 shadow-[0_0_32px_rgba(184,255,1,0.08)]">
          <div className="flex items-center gap-2.5 text-[11px] font-mono text-zinc-400 uppercase tracking-wider">
            <Lock className="w-3.5 h-3.5 text-emerald-400" />
            <span>Cryptographic Access Gate</span>
          </div>

          <h1 className="mt-3 font-display text-2xl font-bold tracking-tight leading-[1.08] text-white">
            DVKbets RL &amp; GBDT Command Center
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-zinc-300">
            Restricted quantitative simulation arena, sport-isolated replay buffers, and live policy
            promotion terminal.
          </p>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="members-passcode"
                className="block text-[11px] font-mono uppercase tracking-wider text-zinc-400 mb-1.5"
              >
                Operator Passphrase
              </label>
              <div className="relative">
                <KeyRound className="w-3.5 h-3.5 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="members-passcode"
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter DVK_MEMBERS_PASSWORD"
                  className="w-full min-h-[44px] pl-9 pr-3 bg-[#06080D] border border-white/[0.12] rounded-xl text-sm font-mono text-[#F4F6FA] placeholder:text-zinc-500 focus:outline-none focus:border-[#B8FF01] transition-colors"
                />
              </div>
            </div>

            {error && (
              <div className="flex items-start gap-2 p-2.5 bg-amber-500/10 border border-amber-500/40 rounded-lg text-xs text-amber-200 font-mono">
                <ShieldAlert className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !password.trim()}
              className="w-full min-h-[44px] bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] disabled:opacity-40 text-xs font-mono font-bold uppercase tracking-wider rounded-xl shadow-[0_0_24px_rgba(184,255,1,0.22)] transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Verifying scrypt + HMAC…' : 'Unlock Command Center'}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-zinc-500">
            <span>SCRYPT · TIMING-SAFE · HTTPONLY HMAC-SHA256</span>
            {usingDevFallback && (
              <span className="text-[#FFB800]">DEV FALLBACK ACTIVE</span>
            )}
          </div>
        </div>
      </main>

      <div className="relative max-w-5xl w-full mx-auto text-[11px] font-mono text-zinc-500 flex flex-wrap items-center justify-between gap-2">
        <span>MARKET ISOLATION ENFORCED</span>
        <span>RATE-LIMITED · ZERO LOOKAHEAD INVARIANT</span>
      </div>
    </div>
  );
}
