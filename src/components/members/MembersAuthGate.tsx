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
    <div className="min-h-screen bg-[#090A0C] text-[#F3F4F6] flex flex-col justify-between p-4 sm:p-8">
      <div className="flex items-center justify-between max-w-5xl w-full mx-auto">
        <button
          type="button"
          onClick={onBackToDesk}
          className="inline-flex items-center gap-2 text-xs font-mono text-[#9CA3AF] hover:text-[#F3F4F6] transition-colors whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>RETURN TO PUBLIC DESK</span>
        </button>
        <div className="text-[11px] font-mono text-[#4B5563] uppercase tracking-wider tabular-nums">
          DVKBETS · QUANT RL BOUNDARY
        </div>
      </div>

      <main className="w-full max-w-md mx-auto my-auto py-12">
        <div className="bg-[#0E1014] border border-white/[0.08] rounded-md p-6 sm:p-7">
          <div className="flex items-center gap-2.5 text-xs font-mono text-[#9CA3AF] uppercase tracking-wider">
            <Lock className="w-3.5 h-3.5 text-[#10B981]" />
            <span>Cryptographic Access Gate</span>
          </div>

          <h1 className="mt-3 font-display text-xl font-semibold tracking-tight text-[#F3F4F6]">
            DVKBets RL &amp; GBDT Command Center
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-[#9CA3AF]">
            Restricted quantitative simulation arena, sport-isolated replay buffers, and live policy
            promotion terminal.
          </p>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="members-passcode"
                className="block text-[11px] font-mono uppercase tracking-wider text-[#9CA3AF] mb-1.5"
              >
                Operator Passphrase
              </label>
              <div className="relative">
                <KeyRound className="w-3.5 h-3.5 text-[#4B5563] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="members-passcode"
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter DVK_MEMBERS_PASSWORD"
                  className="w-full h-10 pl-9 pr-3 bg-[#090A0C] border border-white/[0.08] rounded text-sm font-mono text-[#F3F4F6] placeholder:text-[#4B5563] focus:outline-none focus:border-[#10B981]"
                />
              </div>
            </div>

            {error && (
              <div className="flex items-start gap-2 p-2.5 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded text-xs text-[#EF4444] font-mono">
                <ShieldAlert className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !password.trim()}
              className="w-full h-10 bg-[#F3F4F6] text-[#090A0C] hover:bg-white disabled:opacity-40 text-xs font-mono font-semibold uppercase tracking-wider rounded transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Verifying scrypt + HMAC…' : 'Unlock Command Center'}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#4B5563]">
            <span>SCRYPT · TIMING-SAFE · HTTPONLY HMAC-SHA256</span>
            {usingDevFallback && (
              <span className="text-[#F59E0B]">DEV FALLBACK ACTIVE</span>
            )}
          </div>
        </div>
      </main>

      <div className="max-w-5xl w-full mx-auto text-[11px] font-mono text-[#4B5563] flex flex-wrap items-center justify-between gap-2">
        <span>MARKET ISOLATION ENFORCED</span>
        <span>RATE-LIMITED · ZERO LOOKAHEAD INVARIANT</span>
      </div>
    </div>
  );
}
