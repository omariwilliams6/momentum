/**
 * The engine is proved against his own money, not against invented cases.
 *
 * `trips.fixture.json` is 62 FIFO-matched round trips from his real Trading
 * 212 statements, 6-17 July 2026. If a change to the rules stops reproducing
 * these numbers, the rules have drifted away from the evidence that produced
 * them and the change is wrong.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { applyTradeCap, overCapTrades, sum, winRate, recentReverseSplit, evaluateBlocks } from '../src/engine/rules.ts';
import type { Candidate, RoundTrip } from '../src/engine/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const trips: RoundTrip[] = JSON.parse(readFileSync(join(here, 'trips.fixture.json'), 'utf8'));

const round = (n: number) => Math.round(n * 100) / 100;

test('the fixture is the real 62 trips', () => {
  assert.equal(trips.length, 62);
  assert.equal(round(sum(trips)), -60.92);
});

test('the 4th+ trade in a name is 33 trades, 15.2% win, -$485.02', () => {
  const over = overCapTrades(trips);
  assert.equal(over.length, 33);
  assert.equal(Math.round(winRate(over) * 10) / 10, 15.2); // 5 of 33

  assert.equal(round(sum(over)), -485.02);
});

test('capping at 3 trades per name per day turns -$60.92 into +$424.10', () => {
  const r = applyTradeCap(trips);
  assert.equal(r.kept.length, 29);
  assert.equal(round(r.keptPnl), 424.1);
  assert.equal(round(r.droppedPnl), -485.02);
  // Same picks, same days, same entries. Only the churn removed.
  assert.equal(round(r.keptPnl + r.droppedPnl), round(sum(trips)));
});

test('the cap keeps the first three of a name, not the best three', () => {
  const day = trips.filter((t) => t.day === '2026-07-14' && t.sym === 'NXTC');
  if (day.length > 3) {
    const kept = applyTradeCap(day).kept;
    assert.equal(kept.length, 3);
    const byTime = [...day].sort((a, b) => a.entry.localeCompare(b.entry)).slice(0, 3);
    assert.deepEqual(kept.map((t) => t.entry), byTime.map((t) => t.entry));
  }
});

// --- blocks -----------------------------------------------------------------

const NOW = Date.parse('2026-07-27T14:00:00Z');

function clean(over: Partial<Candidate> = {}): Candidate {
  return {
    symbol: 'TEST',
    quote: {
      symbol: 'TEST', price: 3, changePct: 40, previousClose: 2.14, open: 2.2,
      dayHigh: 3.1, dayLow: 2.0, volume: 5e6, stage: 'open', asOf: NOW, source: 'test',
    },
    fundamentals: null,
    splits: [],
    catalyst: { grade: 'strong', headline: 'FDA approval', url: null, publishedAt: NOW },
    halal: {
      verdict: 'pass', debtRatioPct: 4, liquidRatioPct: 11, nonCompliantIncomePct: 0,
      activityFlags: [], reasons: [], incomplete: false,
    },
    rvol: 9,
    missingSignals: [],
    ...over,
  };
}

const codes = (c: Candidate, extra: Partial<Parameters<typeof evaluateBlocks>[0]> = {}) =>
  evaluateBlocks({ candidate: c, tradesTodayInName: [], reasonGiven: true, now: NOW, ...extra }).map((b) => b.code);

test('a clean candidate is not blocked', () => {
  assert.deepEqual(codes(clean()), []);
});

test('block 1 — three trades already in the name today', () => {
  assert.ok(codes(clean(), { tradesTodayInName: [{ pnl: 1 }, { pnl: 1 }, { pnl: 1 }] }).includes('TRADE_CAP'));
  assert.ok(!codes(clean(), { tradesTodayInName: [{ pnl: 1 }, { pnl: 1 }] }).includes('TRADE_CAP'));
});

test('block 2 — the NXTC rule fires after a loss in the name', () => {
  assert.ok(codes(clean(), { tradesTodayInName: [{ pnl: -12 }] }).includes('REENTRY_AFTER_LOSS'));
  assert.ok(!codes(clean(), { tradesTodayInName: [{ pnl: 12 }] }).includes('REENTRY_AFTER_LOSS'));
});

test('block 3 — halal fail, and an incomplete screen is not a pass', () => {
  const failed = clean({ halal: { verdict: 'fail', debtRatioPct: 283, liquidRatioPct: 167, nonCompliantIncomePct: null, activityFlags: [], reasons: ['debt 283% of market cap'], incomplete: false } });
  assert.ok(codes(failed).includes('HALAL_FAIL'));
  assert.ok(codes(clean({ halal: null })).includes('HALAL_FAIL'));
  const partial = clean();
  partial.halal!.incomplete = true;
  assert.ok(codes(partial).includes('HALAL_FAIL'));
});

test('block 4 — a reverse split inside 24 months, and unknown is not clean', () => {
  const dfns = clean({ splits: [{ effectiveDate: '2026-07-20', factor: 0.008 }] });
  assert.ok(codes(dfns).includes('REVERSE_SPLIT'));
  // Older than the lookback: not a block.
  assert.ok(!codes(clean({ splits: [{ effectiveDate: '2021-01-04', factor: 0.1 }] })).includes('REVERSE_SPLIT'));
  // Forward split is not a reverse split.
  assert.ok(!codes(clean({ splits: [{ effectiveDate: '2026-07-20', factor: 4 }] })).includes('REVERSE_SPLIT'));
  // SPLITS came back empty and we could not confirm — unknown, so blocked.
  assert.ok(codes(clean({ missingSignals: ['splits'] })).includes('REVERSE_SPLIT'));
});

test('block 5 — no live price, and a previous close is not a live price', () => {
  assert.ok(codes(clean({ quote: null })).includes('NO_LIVE_PRICE'));
  const stale = clean();
  stale.quote!.stage = 'closed';
  assert.ok(codes(stale).includes('NO_LIVE_PRICE'));
});

test('block 6 — no reason, and "no catalyst found" is itself the block', () => {
  assert.ok(codes(clean(), { reasonGiven: false }).includes('NO_REASON'));
  assert.ok(codes(clean({ catalyst: { grade: 'none', headline: null, url: null, publishedAt: null } })).includes('NO_REASON'));
});

test('recentReverseSplit reports unknown rather than guessing on a bad date', () => {
  const c = clean({ splits: [{ effectiveDate: 'not-a-date', factor: 0.5 }] });
  assert.equal(recentReverseSplit(c, NOW).status, 'unknown');
});
