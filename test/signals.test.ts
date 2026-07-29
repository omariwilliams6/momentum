/**
 * The signal modules, including the two with no feed.
 *
 * The important assertions here are the negative ones: a missing feed must
 * surface as UNAVAILABLE with a reason, never as a zero, and never as silence.
 * A zero says "we looked and there was nothing". Silence says nothing at all.
 * Only one of those is true when the feed does not exist.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readAll } from '../src/engine/modules.ts';
import { buildPanel, SIGNALS, NO_FEED, type SignalContext, type SignalReading } from '../src/engine/signals.ts';
import type { Candidate } from '../src/engine/types.ts';

const NOW = Date.parse('2026-07-27T13:45:00Z');

const ctx = (over: Partial<SignalContext> = {}): SignalContext => ({
  etMinutes: 9 * 60 + 45,
  dilutionFilingInLast60Days: false,
  movingPeers: ['AAA', 'BBB'],
  quietPeers: ['CCC'],
  ...over,
});

function candidate(over: Partial<Candidate> = {}): Candidate {
  return {
    symbol: 'BIYA',
    quote: {
      symbol: 'BIYA', price: 4.33, changePct: 124.35, previousClose: 1.93, open: 2.935,
      dayHigh: 4.9, dayLow: 2.72, volume: 40e6, stage: 'open', asOf: NOW, source: 'test',
    },
    fundamentals: {
      symbol: 'BIYA', companyName: 'Test Co', exchange: 'NASDAQ', sector: null, industry: null,
      marketCap: 40e6, sharesOutstanding: 9e6, floatShares: 4.2e6, averageVolume: 2e6,
      liquidAssets: null, totalDebt: null, retainedEarnings: null, revenueTtm: null, netIncome: null,
    },
    splits: [],
    catalyst: { grade: 'strong', headline: 'Named contract', url: null, publishedAt: NOW },
    halal: { verdict: 'pass', debtRatioPct: 3, liquidRatioPct: 12, nonCompliantIncomePct: 0, activityFlags: [], reasons: [], incomplete: false },
    rvol: 20,
    missingSignals: [],
    ...over,
  };
}

const by = (rs: SignalReading[], id: string) => rs.find((r) => r.id === id)!;

test('all eight signals report on every run — nine readings, none missing', () => {
  const rs = readAll(candidate(), ctx());
  assert.equal(rs.length, SIGNALS.length);
  for (const s of SIGNALS) assert.ok(by(rs, s.id), `${s.id} did not report`);
});

test('social acceleration reports UNAVAILABLE with a reason, not a zero', () => {
  const r = by(readAll(candidate(), ctx()), 'social');
  assert.equal(r.state, 'unavailable');
  if (r.state === 'unavailable') {
    assert.equal(r.noFeed, true);
    assert.equal(r.reason, NO_FEED.social);
  }
});

test('short interest reports UNAVAILABLE with a reason, not a zero', () => {
  const r = by(readAll(candidate(), ctx()), 'shortInterest');
  assert.equal(r.state, 'unavailable');
  if (r.state === 'unavailable') assert.equal(r.noFeed, true);
});

test('plugging a short-interest feed in makes the module start working', () => {
  // This is the whole point of the slot: attach the data, nothing else changes.
  const c = candidate() as Candidate & { shortInterest: unknown };
  c.shortInterest = { pctOfFloat: 34, daysToCover: 6.2, asOf: '2026-07-15' };
  const r = by(readAll(c, ctx()), 'shortInterest');
  assert.equal(r.state, 'ok');
  if (r.state === 'ok') {
    assert.ok(r.strength > 90, `expected extreme squeeze fuel, got ${r.strength}`);
    assert.match(r.display, /34\.0% of float short/);
    assert.match(r.display, /as of 2026-07-15/); // always say how stale it is
  }
});

test('plugging a social feed in makes the module start working', () => {
  const c = candidate() as Candidate & { social: unknown };
  c.social = { mentionsPerHour: 240, accelerationX: 12 };
  const r = by(readAll(c, ctx()), 'social');
  assert.equal(r.state, 'ok');
  if (r.state === 'ok') assert.ok(r.strength > 75);
});

test('social scores acceleration, not popularity', () => {
  const busy = candidate() as Candidate & { social: unknown };
  busy.social = { mentionsPerHour: 5000, accelerationX: 1.1 }; // huge crowd, already arrived
  const quiet = candidate() as Candidate & { social: unknown };
  quiet.social = { mentionsPerHour: 60, accelerationX: 14 }; // small crowd, arriving fast

  const b = by(readAll(busy, ctx()), 'social');
  const q = by(readAll(quiet, ctx()), 'social');
  assert.ok(b.state === 'ok' && q.state === 'ok' && q.strength > b.strength);
});

test('rvol under 3x is scored as noise', () => {
  const r = by(readAll(candidate({ rvol: 1.4 }), ctx()), 'rvol');
  assert.ok(r.state === 'ok' && r.strength < 25 && /noise/.test(r.display));
});

test('a previous close is reported as no live price, not as a price', () => {
  const c = candidate();
  c.quote!.stage = 'closed';
  const r = by(readAll(c, ctx()), 'price');
  assert.equal(r.state, 'unavailable');
});

test('the live price always carries its as-of label', () => {
  const r = by(readAll(candidate(), ctx()), 'price');
  assert.ok(r.state === 'ok' && /\(Market open\)/.test(r.display));
});

test('the dead zone scores near zero and says so', () => {
  const r = by(readAll(candidate(), ctx({ etMinutes: 12 * 60 + 30 })), 'clock');
  assert.ok(r.state === 'ok' && r.strength <= 10 && /DEAD ZONE/.test(r.display));
});

test('sympathy names the peer that has not moved yet', () => {
  const r = by(readAll(candidate(), ctx()), 'sympathy');
  assert.ok(r.state === 'ok' && /not yet moved: CCC/.test(r.display));
});

test('a dilution filing inside 60 days zeroes the signal', () => {
  const r = by(readAll(candidate(), ctx({ dilutionFilingInLast60Days: true })), 'dilution');
  assert.ok(r.state === 'ok' && r.strength === 0);
});

test('unchecked filings report unavailable rather than passing clean', () => {
  const r = by(readAll(candidate(), ctx({ dilutionFilingInLast60Days: null })), 'dilution');
  assert.equal(r.state, 'unavailable');
});

test('the panel lists every unavailable signal for display', () => {
  const panel = buildPanel('BIYA', readAll(candidate(), ctx()));
  const labels = panel.unavailable.map((u) => u.label);
  assert.ok(labels.includes('Social acceleration'));
  assert.ok(labels.includes('Short interest'));
});

test('a strong name scores high and reports full coverage of weighted signals', () => {
  const panel = buildPanel('BIYA', readAll(candidate(), ctx()));
  assert.ok(panel.compositeScore > 80, `got ${panel.compositeScore}`);
  assert.equal(panel.coveragePct, 100);
});

test('missing weighted data shows as reduced coverage, not a silently lower score', () => {
  const c = candidate();
  c.fundamentals!.floatShares = null;
  const panel = buildPanel('BIYA', readAll(c, ctx({ dilutionFilingInLast60Days: null })));
  assert.ok(panel.coveragePct < 100);
  assert.ok(panel.unavailable.some((u) => u.label === 'Float'));
});

test('a module that throws degrades to unavailable, it never looks clean', () => {
  const c = candidate();
  // rvol is a getter that blows up mid-read.
  Object.defineProperty(c, 'rvol', { get() { throw new Error('boom'); } });
  const r = by(readAll(c, ctx()), 'rvol');
  assert.equal(r.state, 'unavailable');
  if (r.state === 'unavailable') assert.match(r.reason, /errored: boom/);
});
