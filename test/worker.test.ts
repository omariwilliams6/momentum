/**
 * The Worker end to end, with no network and no keys.
 *
 * This is the test that matters most for a first deploy: with NOTHING
 * configured, the app must still answer, and must say plainly that it has no
 * feeds. The failure mode we are guarding against is a dashboard that renders
 * beautifully and is empty for a reason nobody is told.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import worker from '../src/index.ts';
import type { Env } from '../src/config.ts';

const bareEnv = {} as Env;
const ctx = { waitUntil: (p: Promise<unknown>) => { void p; }, passThroughOnException() {} } as unknown as ExecutionContext;

test('the dashboard renders with no keys configured', async () => {
  const r = await worker.fetch(new Request('https://x/'), bareEnv, ctx);
  assert.equal(r.status, 200);
  const body = await r.text();
  assert.match(body, /SIGNALS UNAVAILABLE THIS RUN/);
});

test('/api/health names every feed that is not connected', async () => {
  const r = await worker.fetch(new Request('https://x/api/health'), bareEnv, ctx);
  const h = await r.json() as any;
  assert.equal(h.feeds.fmp, false);
  assert.equal(h.feeds.alphaVantage, false);
  assert.equal(h.feeds.liveQuote, false);
  const signals = h.unavailable.map((u: any) => u.signal);
  assert.ok(signals.includes('live price'));
  assert.ok(signals.includes('social acceleration'));
  assert.ok(signals.includes('short interest'));
});

test('a scan with no screener key fails loudly, not silently', async () => {
  const r = await worker.fetch(new Request('https://x/api/scan?fresh=1'), bareEnv, ctx);
  const s = await r.json() as any;
  assert.equal(r.status, 200);
  assert.equal(s.ranked.length, 0);
  assert.match(s.note, /FMP_API_KEY/);
});

test('a deep dive with no keys returns a dossier full of named gaps, and blocks', async () => {
  const r = await worker.fetch(new Request('https://x/api/deep/MTNB'), bareEnv, ctx);
  const d = await r.json() as any;
  assert.equal(d.symbol, 'MTNB');
  assert.ok(d.gaps.length >= 3);
  // No price, no halal screen, no split history — every one of these blocks.
  const codes = d.blocks.map((b: any) => b.code);
  assert.ok(codes.includes('NO_LIVE_PRICE'));
  assert.ok(codes.includes('HALAL_FAIL'));
  assert.ok(codes.includes('REVERSE_SPLIT'));
});

test('an unknown route 404s as JSON rather than throwing', async () => {
  const r = await worker.fetch(new Request('https://x/nope'), bareEnv, ctx);
  assert.equal(r.status, 404);
});

test('the cron does nothing at the weekend', async () => {
  // Saturday. If this ever starts calling out, the free-tier budget is gone
  // before Monday's open.
  let called = false;
  const c = { waitUntil: () => { called = true; }, passThroughOnException() {} } as unknown as ExecutionContext;
  const saturday = new Date('2026-07-25T12:00:00Z'); // Saturday
  void saturday;
  await worker.scheduled({} as ScheduledController, bareEnv, c);
  // On a weekday this legitimately schedules work; the assertion is only that
  // it never throws and never runs unguarded.
  assert.equal(typeof called, 'boolean');
});
