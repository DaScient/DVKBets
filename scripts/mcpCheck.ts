/**
 * MCP smoke test — the surface the assistant actually sees.
 *
 * Drives the real stdio server through the real client, because "a tool exists"
 * is not the same claim as "a tool is reachable and refuses correctly". The
 * spending refusals are the point: a docstring asking for confirmation is not a
 * guardrail, so they are asserted here and in the conformance vectors.
 *
 * No network: `dvk_prepare` is exercised only through its refusals, plus one
 * call whose worker fetch is allowed to fail closed.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let failures = 0;

function check(name: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`PASS ${name}`);
    return;
  }
  failures += 1;
  console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
}

async function main() {
  const client = new Client({ name: 'dvk-mcp-check', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({ command: 'node_modules/.bin/tsx', args: ['scripts/mcp.ts'], cwd: process.cwd(), stderr: 'pipe' }),
  );

  const tools = (await client.listTools()).tools;
  const names = tools.map((tool) => tool.name);
  check('exposes the quote tools', ['dvk_quote', 'dvk_parse_american', 'dvk_devig', 'dvk_kelly'].every((name) => names.includes(name)), names.join(','));
  check('exposes the spending pair', names.includes('dvk_estimate_preparation') && names.includes('dvk_prepare'));
  check('marks prepare as the only spending tool', tools.filter((tool) => tool.annotations?.readOnlyHint === false).map((tool) => tool.name).join(',') === 'dvk_prepare');
  check('every tool carries a description', tools.every((tool) => (tool.description ?? '').length > 20));

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
    const text = result.content[0]?.text ?? '';
    return { text, isError: result.isError === true, json: safe(text) };
  };

  const parsed = await call('dvk_parse_american', { value: '+150' });
  check('parses +150 to 2.5 decimal', parsed.json?.decimal === 2.5, parsed.text);
  check('a bare 50 is read as -50, not +50', (await call('dvk_parse_american', { value: 50 })).json?.american === '-50');
  check('an unparseable price errors', (await call('dvk_parse_american', { value: 'EVENISH' })).isError);

  const devig = await call('dvk_devig', { prices: [1.91, 1.91] });
  check('de-vigs a pick-em to two halves', Math.abs((devig.json?.probs?.[0] ?? 0) - 0.5) < 1e-9, devig.text);
  check('warns that one price is not a market', (await call('dvk_devig', { prices: [1.91] })).json?.warning != null);

  const stake = await call('dvk_kelly', { prob: 0.55, price: 2.1, bankroll: 100_000 });
  check('sizes a stake in integer cents', Number.isInteger(stake.json?.cents), stake.text);
  check('quarter-Kelly cap holds at 3u', (stake.json?.units ?? 99) <= 3, stake.text);

  const estimate = await call('dvk_estimate_preparation', { eventIds: ['a', 'b', 'c'] });
  check('estimate prices three metered items at 3 credits', estimate.json?.cost === 3, estimate.text);
  check('estimate names the next call', String(estimate.json?.next ?? '').includes('confirm_cost=3'));

  const unconfirmed = await call('dvk_prepare', { eventIds: ['a', 'b', 'c'] });
  check('prepare refuses without a confirmation', unconfirmed.isError && unconfirmed.json?.refusal === 'unconfirmed', unconfirmed.text);
  check('the refusal names the real cost', String(unconfirmed.json?.error ?? '').includes('3 credits'), unconfirmed.text);

  const mismatch = await call('dvk_prepare', { eventIds: ['a', 'b', 'c'], confirm_cost: 2 });
  check('prepare refuses a confirmation below the real cost', mismatch.isError && mismatch.json?.refusal === 'mismatch', mismatch.text);

  const free = await call('dvk_prepare', { eventIds: [], confirm_cost: undefined });
  check('an empty preparation is free, not refused as unconfirmed', free.json?.ok === true, free.text);

  const held = await call('dvk_estimate_preparation', { eventIds: ['a', 'b', 'c'], held: 3 });
  check('held items cost nothing', held.json?.cost === 0, held.text);

  // The HTTP bridge calls `callTool` directly, so it must apply the same zod
  // defaults the SDK applies; otherwise omitted args crash instead of defaulting.
  const { callTool } = await import('../src/mcp/tools');
  const bare = await callTool('dvk_prepare', { eventIds: ['a', 'b', 'c'] });
  const bareJson = safe(bare.content[0].text);
  check('omitted args default on the direct path', bareJson?.refusal === 'unconfirmed' && bareJson?.cost === 3, bare.content[0].text);
  const bogus = await callTool('dvk_kelly', { prob: 'nope' });
  check('bad args are a named error, not a crash', bogus.isError === true && String(bogus.content[0].text).includes('Invalid arguments'), bogus.content[0].text);

  // Cached items must price free without anyone claiming `held`, and an expired
  // hit must be charged again rather than served as if it were fresh.
  const { put, cacheKey, clear, CACHE_TTL_MS } = await import('../src/lib/spec/prepareCache');
  clear();
  const ids = ['c1', 'c2', 'c3'];
  const estimateOf = async (eventIds: string[]) => safe((await callTool('dvk_estimate_preparation', { eventIds })).content[0].text);

  const warm = await estimateOf(ids);
  check('a cold estimate prices every item', warm?.cost === 3 && warm?.cached === 0, JSON.stringify(warm));
  ids.forEach((id) => put(cacheKey(undefined, id), { id }));
  const warmHit = await estimateOf(ids);
  check('cached items cost nothing without a held claim', warmHit?.cost === 0 && warmHit?.cached === 3, JSON.stringify(warmHit));
  ids.forEach((id) => put(cacheKey(undefined, id), { id }, Date.now() - CACHE_TTL_MS - 1));
  const stale = await estimateOf(ids);
  check('an expired hit is priced as a fetch again', stale?.cost === 3 && stale?.expired === 3, JSON.stringify(stale));

  // A quote is a cap: over-confirming spends the real figure, under-confirming refuses.
  ids.forEach((id) => put(cacheKey(undefined, id), { id }, Date.now() - CACHE_TTL_MS - 1));
  const over = await callTool('dvk_prepare', { eventIds: ids, confirm_cost: 9 });
  const overJson = safe(over.content[0].text);
  check('an over-confirmed cap proceeds at the real cost', over.isError !== true && overJson?.spent === 3 && overJson?.overConfirmed === 6, over.content[0].text);
  const short = await callTool('dvk_prepare', { eventIds: ids, confirm_cost: 1 });
  check('a short confirmation still refuses', short.isError === true && safe(short.content[0].text)?.refusal === 'mismatch', short.content[0].text);
  clear();

  await client.close();
  console.log(failures === 0 ? 'MCP SMOKE OK' : `MCP SMOKE ${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}

function safe(text: string): Record<string, any> | null {
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    return null;
  }
}

main().catch((err) => {
  console.error('mcp check crashed:', err);
  process.exitCode = 1;
});
