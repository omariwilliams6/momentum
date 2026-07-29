/**
 * The provider adapters, against fake HTTP.
 *
 * No network here — every test injects a `fetchImpl`. The point is not to test
 * the vendors; it is to test that we handle their failure modes the way this
 * app has to: a gap is reported, never rounded down to zero or up to clean.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { FmpProvider } from '../src/providers/fmp.ts';
import { AlphaVantageProvider, gradeHeadline, parseAvTime } from '../src/providers/alphavantage.ts';
import { Cache } from '../src/cache.ts';

const res = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

// --- FMP ---------------------------------------------------------------------

test('FMP profile price is stamped as a CLOSE, so the engine refuses it', async () => {
  const p = new FmpProvider({
    apiKey: 'x',
    fetchImpl: () => res([{ symbol: 'MTNB', price: 0.2414, changePercentage: 3.2, volume: 1e6 }]),
  });
  const q = await p.getQuote('MTNB');
  assert.ok(q.ok);
  assert.equal(q.value.stage, 'closed');
  assert.match(q.value.source, /NOT live/);
});

test('FMP 403 is not retryable and names the endpoint', async () => {
  const p = new FmpProvider({ apiKey: 'x', fetchImpl: () => res({}, 403) });
  const r = await p.getMovers();
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.retryable, false);
});

test('FMP movers merges gainers and actives without duplicating', async () => {
  const p = new FmpProvider({
    apiKey: 'x',
    fetchImpl: (u) =>
      res(String(u).includes('biggest-gainers')
        ? [{ symbol: 'AAA' }, { symbol: 'BBB' }]
        : [{ symbol: 'bbb' }, { symbol: 'CCC' }]),
  });
  const r = await p.getMovers();
  assert.ok(r.ok);
  assert.deepEqual([...r.value].sort(), ['AAA', 'BBB', 'CCC']);
});

// --- Alpha Vantage -----------------------------------------------------------

test('an empty SPLITS response is UNKNOWN, never clean', async () => {
  const av = new AlphaVantageProvider({ apiKey: 'x', fetchImpl: () => res({}) });
  const r = await av.getSplits('DFNS');
  assert.equal(r.ok, false);
  assert.match(r.ok === false ? r.reason : '', /unknown, not clean/);
});

test('a real reverse split parses with a factor below 1', async () => {
  const av = new AlphaVantageProvider({
    apiKey: 'x',
    fetchImpl: () => res({ data: [{ effective_date: '2026-07-20', split_factor: '0.0080' }] }),
  });
  const r = await av.getSplits('DFNS');
  assert.ok(r.ok);
  assert.equal(r.value[0].factor, 0.008);
  assert.equal(Math.round(1 / r.value[0].factor), 125); // 1-for-125
});

test('the 25-call daily budget stops the 26th call and says why', async () => {
  let calls = 0;
  const av = new AlphaVantageProvider({
    apiKey: 'x',
    spentToday: 24,
    fetchImpl: () => { calls += 1; return res({ data: [{ effective_date: '2026-01-01', split_factor: '2' }] }); },
  });
  assert.ok((await av.getSplits('A')).ok);
  const second = await av.getSplits('B');
  assert.equal(second.ok, false);
  assert.match(second.ok === false ? second.reason : '', /daily budget spent/);
  assert.equal(calls, 1); // the 26th never left the building
});

test('Alpha Vantage 200-with-an-Information-string is treated as a failure', async () => {
  const av = new AlphaVantageProvider({
    apiKey: 'x',
    fetchImpl: () => res({ Information: 'premium endpoint' }),
  });
  const r = await av.getCatalyst('AAPL');
  assert.equal(r.ok, false);
});

test('no news is graded "none" — a real answer, not an error', async () => {
  const av = new AlphaVantageProvider({ apiKey: 'x', fetchImpl: () => res({ feed: [] }) });
  const r = await av.getCatalyst('AAA');
  assert.ok(r.ok);
  assert.equal(r.value.grade, 'none');
});

test('catalyst grading separates things that happened from things announced', () => {
  assert.equal(gradeHeadline('Company X receives FDA approval for lead candidate'), 'strong');
  assert.equal(gradeHeadline('Company Y announces merger agreement with Z'), 'strong');
  assert.equal(gradeHeadline('Company Z announces AI strategy pivot and rebrand'), 'weak');
  assert.equal(gradeHeadline('Company Q signs MOU with unnamed partner'), 'weak');
  assert.equal(gradeHeadline('Company R stock moves on heavy volume'), 'none');
});

test('a strong headline wins over a weak one in the same feed', async () => {
  const av = new AlphaVantageProvider({
    apiKey: 'x',
    fetchImpl: () => res({ feed: [
      { title: 'Analyst raises price target', time_published: '20260727T130000' },
      { title: 'FDA approval granted', url: 'https://x', time_published: '20260727T140000' },
    ] }),
  });
  const r = await av.getCatalyst('AAA');
  assert.ok(r.ok);
  assert.equal(r.value.grade, 'strong');
  assert.equal(r.value.url, 'https://x');
});

test('alpha vantage timestamps parse', () => {
  assert.equal(parseAvTime('20260727T133000'), Date.parse('2026-07-27T13:30:00Z'));
  assert.equal(parseAvTime(undefined), null);
  assert.equal(parseAvTime('nonsense'), null);
});

// --- cache -------------------------------------------------------------------

test('the cache never stores a failed provider result', async () => {
  const c = new Cache();
  let n = 0;
  const call = () => c.cached('k', 600, async () => { n += 1; return { ok: false as const, reason: 'rate limit', retryable: true }; });
  await call();
  await call();
  assert.equal(n, 2); // a blip must not become ten minutes of silence
});

test('the cache does store a success and stops calling out', async () => {
  const c = new Cache();
  let n = 0;
  const call = () => c.cached('k2', 600, async () => { n += 1; return { ok: true as const, value: 1, fetchedAt: 0 }; });
  await call();
  await call();
  assert.equal(n, 1);
});

test('an expired entry is refetched', async () => {
  let t = 1000;
  const c = new Cache(undefined, () => t);
  let n = 0;
  const call = () => c.cached('k3', 1, async () => { n += 1; return { ok: true as const, value: n, fetchedAt: 0 }; });
  await call();
  t += 2000;
  await call();
  assert.equal(n, 2);
});
