import { Activity, FlaskConical, Gauge, Receipt, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { postBacktest, postCalibration, postClvLedger, postMovement } from '../../services/dvkApi';
import type { BacktestPayload, CalibrationPayload, ClvPayload, MovementPayload } from '../../services/dvkApi';
import {
  BACKTEST_PRESETS,
  CALIBRATION_PRESETS,
  CLV_PRESETS,
  MOVEMENT_PRESET,
} from '../../lib/spec/scoreboardPresets';
import type { Preset } from '../../lib/spec/scoreboardPresets';

/**
 * Scoreboard — the desk scoring its own prices.
 *
 * Every panel is built so the refusal is as visible as the answer: a thin sample
 * says `thin_sample`, a leaking backtest says unusable, and the movement read
 * always names its direction. Nothing here quotes a number it cannot support.
 */

type Board = 'movement' | 'calibration' | 'backtest' | 'clv';

interface Panel {
  key: Board;
  label: string;
  blurb: string;
  icon: typeof Activity;
}

const PANELS: Panel[] = [
  {
    key: 'movement',
    label: 'Line movement',
    blurb: 'Is the price moving away from us? Two ticks minimum, one side only.',
    icon: Activity,
  },
  {
    key: 'calibration',
    label: 'Calibration',
    blurb: 'Do our probabilities mean anything? Needs 100+ settled rows for a verdict.',
    icon: Gauge,
  },
  {
    key: 'backtest',
    label: 'Walk-forward backtest',
    blurb: 'Does the run leak the future? Leaking windows answer unusable.',
    icon: FlaskConical,
  },
  {
    key: 'clv',
    label: 'CLV ledger',
    blurb: 'Did we beat the close? Under 30 priced bets stays thin_sample.',
    icon: Receipt,
  },
];

const TICK_SPACING_MS = 60_000;

const VERDICT_TONE: Record<string, string> = {
  take_now: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30',
  wait: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:border-amber-500/40',
  neutral: 'bg-stone-50 text-stone-600 border-stone-200 dark:bg-[#06080D] dark:text-zinc-400 dark:border-white/[0.08]',
  calibrated: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30',
  beating: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30',
  over_confident: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/35',
  under_confident: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:border-amber-500/40',
  thin_sample: 'bg-stone-100 text-stone-600 border-stone-300 dark:bg-[#06080D] dark:text-zinc-300 dark:border-white/[0.15]',
  losing: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/35',
  flat: 'bg-stone-50 text-stone-600 border-stone-200 dark:bg-[#06080D] dark:text-zinc-400 dark:border-white/[0.08]',
};

const FLAG_TONE = 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:border-amber-500/40';
const CLEAR_TONE = 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30';

function Chip({ children, tone }: { children: React.ReactNode; tone: string }) {
  return <span className={`text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded border ${tone}`}>{children}</span>;
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-stone-700 dark:text-zinc-300">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-stone-500 dark:text-zinc-500">{hint}</span>}
    </label>
  );
}

const inputClass =
  'w-full font-mono text-xs p-2.5 rounded-xl border border-stone-200 dark:border-white/[0.12] bg-white dark:bg-[#06080D] text-stone-900 dark:text-[#F4F6FA] focus:outline-none focus:border-emerald-600 dark:focus:border-[#B8FF01]';

export function ScoreboardView() {
  const [board, setBoard] = useState<Board>('movement');

  const [prices, setPrices] = useState(MOVEMENT_PRESET);
  const [takenPrice, setTakenPrice] = useState('');
  const [movement, setMovement] = useState<MovementPayload | null>(null);

  const [calibrationBody, setCalibrationBody] = useState(CALIBRATION_PRESETS.over.body);
  const [calibration, setCalibration] = useState<CalibrationPayload | null>(null);

  const [backtestBody, setBacktestBody] = useState(BACKTEST_PRESETS.clean.body);
  const [backtest, setBacktest] = useState<BacktestPayload | null>(null);

  const [clvBody, setClvBody] = useState(CLV_PRESETS.beating.body);
  const [clv, setClv] = useState<ClvPayload | null>(null);

  const [busy, setBusy] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(which: Board) {
    setBusy(which);
    setError(null);
    try {
      if (which === 'movement') {
        const ticks = prices
          .split(',')
          .map((value) => Number(value.trim()))
          .filter((value) => Number.isFinite(value) && value > 1)
          .map((price, index) => ({ at: index * TICK_SPACING_MS, price }));
        const taken = Number(takenPrice);
        const payload = await postMovement({
          ticks,
          takenPrice: Number.isFinite(taken) && taken > 1 ? taken : undefined,
        });
        if (!payload.ok) throw new Error(payload.error ?? 'Movement read failed.');
        setMovement(payload);
        return;
      }
      const body = which === 'calibration' ? calibrationBody : which === 'backtest' ? backtestBody : clvBody;
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (which === 'calibration') {
        const payload = await postCalibration(parsed as Parameters<typeof postCalibration>[0]);
        if (!payload.ok) throw new Error(payload.error ?? 'Calibration run failed.');
        setCalibration(payload);
      } else if (which === 'backtest') {
        const payload = await postBacktest(parsed as Parameters<typeof postBacktest>[0]);
        if (!payload.ok) throw new Error(payload.error ?? 'Backtest run failed.');
        setBacktest(payload);
      } else {
        const payload = await postClvLedger(parsed as Parameters<typeof postClvLedger>[0]);
        if (!payload.ok) throw new Error(payload.error ?? 'CLV run failed.');
        setClv(payload);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Run failed.');
    } finally {
      setBusy(null);
    }
  }

  const presetRow = (
    presets: Record<string, Preset>,
    apply: (body: string) => void,
    source: Record<string, Preset>
  ) => (
    <div className="flex flex-wrap gap-1.5">
      {Object.entries(presets).map(([key, preset]) => (
        <button
          key={key}
          type="button"
          onClick={() => apply(source[key].body)}
          className="text-[11px] px-2.5 py-1 rounded-md border border-stone-200 dark:border-white/15 bg-white dark:bg-[#06080D] text-stone-700 dark:text-zinc-300 hover:bg-stone-50 dark:hover:border-white/30 transition-colors"
        >
          {preset.label}
        </button>
      ))}
    </div>
  );

  const runButton = (which: Board) => (
    <button
      type="button"
      onClick={() => void run(which)}
      disabled={busy === which}
      className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-stone-900 dark:bg-[#B8FF01] text-white dark:text-[#06080D] text-xs font-bold hover:bg-stone-800 dark:hover:bg-[#C8FF33] dark:shadow-[0_0_24px_rgba(184,255,1,0.22)] disabled:opacity-50 transition-colors whitespace-nowrap"
    >
      <RotateCcw className={`w-3 h-3 ${busy === which ? 'animate-spin' : ''}`} />
      {busy === which ? 'Scoring…' : 'Score it'}
    </button>
  );

  return (
    <div className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="pb-4 border-b border-stone-200 dark:border-white/[0.08]">
        <h1 className="font-display text-2xl font-bold tracking-tight text-stone-950 dark:text-white">Scoreboard</h1>
        <p className="text-sm text-stone-600 dark:text-zinc-400 mt-1">
          The desk scoring its own prices instead of the results. Each panel answers with a flag, and refuses
          on a sample too thin to carry one.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {PANELS.map((panel) => {
          const Icon = panel.icon;
          const active = board === panel.key;
          return (
            <button
              key={panel.key}
              type="button"
              onClick={() => setBoard(panel.key)}
              className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'border-stone-900 bg-stone-900 text-white dark:border-[#B8FF01] dark:bg-[#B8FF01] dark:text-[#06080D] dark:font-semibold'
                  : 'border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-stone-700 dark:text-zinc-300 hover:bg-stone-50 dark:hover:border-white/30'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {panel.label}
            </button>
          );
        })}
      </div>

      <p className="text-xs text-stone-600 dark:text-zinc-400">{PANELS.find((panel) => panel.key === board)?.blurb}</p>

      {error && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-500/35 bg-rose-50/70 dark:bg-rose-500/10 p-3 text-xs text-rose-800 dark:text-rose-200">
          {error}
        </div>
      )}

      {board === 'movement' && (
        <section className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Price track" hint="Comma-separated decimal prices, one minute apart, one side only.">
              <input value={prices} onChange={(event) => setPrices(event.target.value)} className={inputClass} />
            </Field>
            <Field label="Taken price (optional)" hint="Adds the against-the-bet reading.">
              <input
                value={takenPrice}
                onChange={(event) => setTakenPrice(event.target.value)}
                placeholder="e.g. 2.05"
                className={inputClass}
              />
            </Field>
          </div>
          {runButton('movement')}

          {movement && (
            <div className="space-y-2 pt-2 border-t border-stone-200 dark:border-white/[0.08]">
              <div className="flex flex-wrap items-center gap-2">
                <Chip tone={VERDICT_TONE[movement.movement.verdict]}>{movement.movement.verdict.replace('_', ' ')}</Chip>
                <Chip tone={movement.steam.alert === 'steam' ? FLAG_TONE : CLEAR_TONE}>{movement.steam.alert}</Chip>
                {movement.against?.against && <Chip tone={FLAG_TONE}>against the bet</Chip>}
                <span className="font-mono text-xs tabular-nums text-stone-700 dark:text-zinc-300">
                  drift {movement.movement.driftPts > 0 ? '+' : ''}
                  {movement.movement.driftPts} pts · {movement.movement.reversals} reversals
                </span>
              </div>
              <p className="text-xs text-stone-600 dark:text-zinc-400">{movement.movement.note}</p>
            </div>
          )}
        </section>
      )}

      {board === 'calibration' && (
        <section className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-5 space-y-3">
          {presetRow(CALIBRATION_PRESETS, setCalibrationBody, CALIBRATION_PRESETS)}
          <textarea
            value={calibrationBody}
            onChange={(event) => setCalibrationBody(event.target.value)}
            spellCheck={false}
            rows={6}
            className={inputClass}
          />
          {runButton('calibration')}

          {calibration && (
            <div className="space-y-2 pt-2 border-t border-stone-200 dark:border-white/[0.08]">
              <div className="flex flex-wrap items-center gap-2">
                <Chip tone={VERDICT_TONE[calibration.report.verdict]}>{calibration.report.verdict.replace('_', ' ')}</Chip>
                <span className="font-mono text-xs tabular-nums text-stone-700 dark:text-zinc-300">
                  n {calibration.report.n} · ECE {calibration.report.ece} · Brier {calibration.report.brier} · log loss{' '}
                  {calibration.report.logLoss}
                </span>
              </div>
              <p className="text-xs text-stone-600 dark:text-zinc-400">{calibration.report.note}</p>
              <table className="w-full text-left border-collapse text-[11px]">
                <thead>
                  <tr className="text-stone-500 dark:text-zinc-400 border-b border-stone-200 dark:border-white/[0.08]">
                    <th className="py-1.5 pr-3 font-medium">Bin</th>
                    <th className="py-1.5 pr-3 font-medium text-right">n</th>
                    <th className="py-1.5 pr-3 font-medium text-right">Quoted</th>
                    <th className="py-1.5 pr-3 font-medium text-right">Won</th>
                    <th className="py-1.5 font-medium text-right">Gap</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08] font-mono tabular-nums">
                  {calibration.report.bins.map((bin) => (
                    <tr key={bin.from}>
                      <td className="py-1 pr-3">
                        {bin.from.toFixed(2)}–{bin.to.toFixed(2)}
                      </td>
                      <td className="py-1 pr-3 text-right">{bin.n}</td>
                      <td className="py-1 pr-3 text-right">{bin.meanPredicted.toFixed(2)}</td>
                      <td className="py-1 pr-3 text-right">{bin.observedRate.toFixed(2)}</td>
                      <td className={`py-1 text-right ${bin.gap < 0 ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                        {bin.gap > 0 ? '+' : ''}
                        {bin.gap.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-[11px] text-stone-500 dark:text-zinc-500">
                {calibration.calibration.method} fit on {calibration.calibration.fitRows} rows, applied to{' '}
                {calibration.calibration.validateRows} · leakage{' '}
                {calibration.calibration.leakage.length === 0 ? 'none' : calibration.calibration.leakage.join(', ')}
                {calibration.calibration.probes.length > 0 &&
                  ` · recalibrated ${calibration.calibration.probes.map((probe) => probe.toFixed(2)).join(', ')}`}
              </p>
            </div>
          )}
        </section>
      )}

      {board === 'backtest' && (
        <section className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-5 space-y-3">
          {presetRow(BACKTEST_PRESETS, setBacktestBody, BACKTEST_PRESETS)}
          <textarea
            value={backtestBody}
            onChange={(event) => setBacktestBody(event.target.value)}
            spellCheck={false}
            rows={6}
            className={inputClass}
          />
          {runButton('backtest')}

          {backtest && (
            <div className="space-y-2 pt-2 border-t border-stone-200 dark:border-white/[0.08]">
              <div className="flex flex-wrap items-center gap-2">
                <Chip tone={backtest.usable ? CLEAR_TONE : FLAG_TONE}>{backtest.usable ? 'usable' : 'not usable'}</Chip>
                {backtest.flags.map((flag) => (
                  <Chip key={flag} tone={FLAG_TONE}>
                    {flag.replace(/_/g, ' ')}
                  </Chip>
                ))}
                {backtest.tally && (
                  <span className="font-mono text-xs tabular-nums text-stone-700 dark:text-zinc-300">
                    {backtest.tally.betCount} bets · yield {backtest.tally.yieldPct}% · ROI {backtest.tally.roiPct}%
                  </span>
                )}
              </div>
              <p className="text-xs text-stone-600 dark:text-zinc-400">{backtest.note}</p>
            </div>
          )}
        </section>
      )}

      {board === 'clv' && (
        <section className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-5 space-y-3">
          {presetRow(CLV_PRESETS, setClvBody, CLV_PRESETS)}
          <textarea
            value={clvBody}
            onChange={(event) => setClvBody(event.target.value)}
            spellCheck={false}
            rows={6}
            className={inputClass}
          />
          {runButton('clv')}

          {clv && (
            <div className="space-y-2 pt-2 border-t border-stone-200 dark:border-white/[0.08]">
              <div className="flex flex-wrap items-center gap-2">
                <Chip tone={VERDICT_TONE[clv.summary.verdict]}>{clv.summary.verdict.replace('_', ' ')}</Chip>
                <span className="font-mono text-xs tabular-nums text-stone-700 dark:text-zinc-300">
                  {clv.summary.priced}/{clv.summary.n} priced · mean CLV {clv.summary.meanClvPct}%
                </span>
              </div>
              <p className="text-xs text-stone-600 dark:text-zinc-400">
                {clv.summary.verdict === 'thin_sample'
                  ? `Thin sample — ${clv.minSample} priced entries before the calibration rate is worth reading.`
                  : `Beating the close on ${(clv.summary.beatRate * 100).toFixed(0)}% of priced entries.`}
              </p>
            </div>
          )}
        </section>
      )}

      <p className="font-mono text-[11px] text-stone-500 dark:text-zinc-500">
        DVK Conviction Index &amp; Calibration Accuracy diagnostics · Informational analytics only
        (not a sportsbook or financial advice).
      </p>
    </div>
  );
}
