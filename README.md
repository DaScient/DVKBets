<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/176e595f-6c04-4e52-95be-5a68eb9f0a6a

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## Agent surface (MCP)

The desk's maths is exposed to assistants over MCP on stdio:

```bash
npm run mcp
```

Register it with a client as `npx tsx scripts/mcp.ts` from the repo root. Tools: `dvk_parse_american`,
`dvk_quote`, `dvk_devig`, `dvk_kelly`, `dvk_spec_conformance`, and the spending pair
`dvk_estimate_preparation` / `dvk_prepare`.

**The spending rule.** `dvk_prepare` can bill a metered odds source, so it refuses unless `confirm_cost`
covers the figure the estimate quoted. A refusal names the real cost and the shortfall; a free preparation
needs no confirmation. The gate lives in code (`src/lib/spec/spend.ts`), not in a tool description — a
docstring asking a model to check first is not a guardrail.

The confirmation is a **cap, not an equality**. Prepared items are cached for 12 minutes
(`src/lib/spec/prepareCache.ts`), so they are never fetched or charged twice: a retry after a partial
failure quotes only what is still missing, and a run that comes in under the quote spends the real figure
and reports `overConfirmed`. Only the overspend direction refuses. Expired entries are priced as fetches
again rather than served as if they were fresh, and `held` is now a hint for sources the cache cannot
see rather than the figure the bill is computed from.

The same tools are reachable in the browser at `GET /api/mcp/tools` and `POST /api/mcp/call`, and are
listed in the desk's Spec Health view.

Checks:

```bash
npm run check:spec   # conformance vectors, including the spending refusals
npm run check:mcp    # stdio smoke test through a real MCP client
npm run check:routes # sources and scouting routes, including the mount check
```

## Sources & scouting

The desk carries its own source registry and scouting composite rather than only proxying the worker.

| Route | Behaviour |
| --- | --- |
| `GET /api/dvk/sources` | Registry filtered by `sport` / `command`, with the trust floor |
| `POST /api/dvk/sources/trust` | Finalize a scrape summary; the rate divides by *requested* URLs |
| `POST /api/dvk/scouting/scrape` | Parse oddsharvester rows into a board, thinnest match first |
| `POST /api/dvk/scouting/predictor` | Expert probability band, agreement and leave-one-out accuracy |
| `POST /api/dvk/scouting/recommend` | The composite call; a withheld bet answers **422** |
| `GET /api/dvk/quote/:id?side=` | Stale-odds fallback ladder, always labelled with its rung |

A partial scrape is never reported clean: `successful / requested` means a run that loses half its pages
reads 50%, and `degraded` stays set while any row sits in `failed[]`. The recommendation refuses more than
it fires — thin field, wide band, price short of the fair, a parity-derived price (flagged with
`needsDevig`), or a degraded feed halving the stake. `GET /api/dvk/event/:id?side=` returns the same ladder
inline, so a caller asking for a price never has to guess whether the number was live.

## Scoreboard — movement, calibration, backtest, CLV

The desk scores its own prices, not just the result. Every route below answers with a flag rather than a
bare number, and each one refuses to speak on a thin sample.

| Route | Behaviour |
| --- | --- |
| `POST /api/dvk/movement` | Read a price track: drift, steam, reversals, against-the-bet |
| `POST /api/dvk/calibration` | Reliability bins, Brier, log loss, ECE, plus optional recalibration |
| `POST /api/dvk/backtest` | Walk-forward tally with leak and thin-sample flags |
| `POST /api/dvk/clv` | Closing-line value ledger, `thin_sample` under 30 priced bets |

Movement is measured on one side's implied probability so a change of vig cannot read as a change of
opinion. A shortening price is `take_now` — it will not come back — while drift is `wait`; a two-point step
inside three minutes raises `steam`, and half that is a `watch`.

Calibration needs 100 settled rows before it names a verdict; below that it says `thin_sample` and quotes
nothing it cannot support. The recalibrator is always fit on one half of the split and applied to the
other, with `leakage` reported as an index list, so a calibrator scored on its own answers is visible.

`POST /api/dvk/backtest` refuses a run whose betting window opens before the test window closes
(`betting_before_test`) or outruns the whole warm-up (`overlapping_windows`) — those answer `usable:
false`. A thin sample or an oversized average stake flags but stays readable.

All four are readable in the app under **Intel Center → Scoreboard**, with a preset per behaviour so the
refusals are as visible as the answers: a 40-row calibration says `thin_sample`, a leaking backtest says
`not usable`, and the movement read always names its direction.

`scripts/analyticsCheck.ts` (`npm run check:analytics`) drives all four shapers, boots the server to prove
the mounts, and posts every Scoreboard preset over the wire — a preset that renders but cannot score is
useless, so the check covers the UI path too.
