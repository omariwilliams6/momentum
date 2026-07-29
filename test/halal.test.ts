/**
 * The halal screen.
 *
 * The assertions that matter most are the negative ones: a screen built on
 * missing numbers must never come back 'pass'. A screening tool's real failure
 * mode is not being wrong — it is being silently unsure and looking certain.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { activityFlags, screenHalal, type HalalInput } from '../src/engine/halal.ts';
import { evaluateBlocks } from '../src/engine/rules.ts';
import type { Candidate } from '../src/engine/types.ts';

const base: HalalInput = {
  symbol: 'TEST',
  marketCap: 100_000_000,
  totalDebt: 10_000_000,     // 10%
  liquidAssets: 20_000_000,  // 20%
  revenueTtm: 50_000_000,
  nonCompliantIncome: 0,
  sector: 'Healthcare',
  industry: 'Biotechnology',
  companyName: 'Test Biotherapeutics Inc',
  description: null,
};

test('a clean small-cap biotech with every number present passes', () => {
  const r = screenHalal(base);
  assert.equal(r.verdict, 'pass');
  assert.equal(r.incomplete, false);
  assert.equal(r.activityFlags.length, 0);
});

test('debt over 30% of market cap fails', () => {
  const r = screenHalal({ ...base, totalDebt: 40_000_000 });
  assert.equal(r.verdict, 'fail');
  assert.ok(r.reasons.some((x) => x.includes('debt/mcap 40.0%')));
});

test('a ratio just under the line is REVIEW, not a clean pass', () => {
  const r = screenHalal({ ...base, totalDebt: 28_500_000 }); // 28.5% vs a 30% limit
  assert.equal(r.verdict, 'review');
  assert.ok(r.reasons.some((x) => x.includes('borderline')));
});

test('a prohibited activity fails no matter how good the balance sheet is', () => {
  const r = screenHalal({
    ...base,
    totalDebt: 0,
    liquidAssets: 0,
    sector: 'Consumer Cyclical',
    industry: 'Resorts & Casinos',
    companyName: 'Golden Palace Casino Corp',
  });
  assert.equal(r.verdict, 'fail');
  assert.deepEqual(r.activityFlags, ['gambling']);
});

test('an islamic bank is not caught by the banking keyword', () => {
  assert.deepEqual(
    activityFlags({ ...base, industry: 'Banks—Regional', companyName: 'Al Rayan Islamic Bank' }),
    [],
  );
});

test('missing balance-sheet data never reports pass — it reports review + incomplete', () => {
  const r = screenHalal({ ...base, totalDebt: null, liquidAssets: null });
  assert.equal(r.incomplete, true);
  assert.notEqual(r.verdict, 'pass');
  assert.equal(r.verdict, 'review');
  assert.ok(r.reasons.some((x) => x.includes('total debt not reported')));
});

test('a missing market cap makes every ratio uncomputable and says so', () => {
  const r = screenHalal({ ...base, marketCap: null });
  assert.equal(r.incomplete, true);
  assert.equal(r.debtRatioPct, null);
  assert.equal(r.liquidRatioPct, null);
  assert.ok(r.reasons.some((x) => x.includes('market cap unavailable')));
});

test('an incomplete screen is refused by the rules engine, not just flagged', () => {
  const halal = screenHalal({ ...base, totalDebt: null });
  const c: Candidate = {
    symbol: 'TEST', quote: null, fundamentals: null, splits: [],
    catalyst: null, halal, rvol: 8, missingSignals: [],
  };
  const blocks = evaluateBlocks({ candidate: c, tradesTodayInName: [], reasonGiven: true, now: Date.now() });
  assert.ok(blocks.some((b) => b.code === 'HALAL_FAIL'));
});

test('non-compliant income above 5% of revenue fails', () => {
  const r = screenHalal({ ...base, nonCompliantIncome: 5_000_000 }); // 10%
  assert.equal(r.verdict, 'fail');
});
