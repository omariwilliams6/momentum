/**
 * The scan pipeline, against a fake FMP.
 *
 * The assertions are mostly about what gets THROWN AWAY and whether the reason
 * survives. A scanner is only as good as its dropped list — silent filtering is
 * how it hides its own mistakes.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { runScan, isJunkName, relativeVolume } from '../src/engine/scan.ts';
import { FmpProvider } from '../src/providers/fmp.ts';
import { Cache } from '../src/cache.ts';
import type { Registry } from '../src/providers/registry.ts';
import type { Fundamentals } from '../src/engine/types.ts';

interface Row {
  symbol: string; price: number; volume: number; averageVolume: number;
  companyName: string; exchange: string; float: number;
}

const rows: Row[] = [
  // The one that should survive: cheap, tiny float, 12x volume.
  { symbol: 'GOOD', price: 3.4, volume: 60e6, averageVolume: 5e6, companyName: 'Good Therapeutics Inc', exchange: 'NASDAQ', float: 4e6 },
  // Real move but a swimming pool float — survives the sieve, ranks lower.
  { symbol: 'BIGF', price: 8, volume: 40e6, averageVolume: 5e6, companyName: 'Bigfloat Corp', exchange: 'NASDAQ', float: 400e6 },
  { symbol: 'NOISE', price: 5, volume: 6e6, averageVolume: 5e6, companyName: 'Quiet Corp', exchange: 'NASDAQ', float: 10e6 },
  { symbol: 'PENNY', price: 0.4, volume: 90e6, averageVolume: 3e6, companyName: 'Subdollar Inc', exchange: 'NASDAQ', float: 3e6 },
  { symbol: 'RICH', price: 240, volume: 90e6, averageVolume: 3e6, companyName: 'Expensive Inc', exchange: 'NYSE', float: 3e6 },
  { symbol: 'TQQQ', price: 60, volume: 90e6, averageVolume: 3e6, companyName: 'ProShares UltraPro QQQ ETF', exchange: 'NASDAQ', float: 3e6 },
  { symbol: 'FOREIGN', price: 4, volume: 90e6, averageVolume: 3e6, companyName: 'Overseas Ltd', exchange: 'LSE', float: 3e6 },
];

const byName = new Map(rows.map((r) => [r.symbol, r]));

const fakeFetch: typeof fetch = async (input) => {
  const url = new URL(String(input));
  const sym = url.searchParams.get('symbol') ?? '';
  const r = byName.get(sym);
  const body = (() => {
    if (url.pathname.endsWith('/biggest-gainers')) return rows.map((x) => ({ symbol: x.symbol }));
    if (url.pathname.endsWith('/most-actives')) return [];
    if (url.pathname.endsWith('/shares-float')) return r ? [{ floatShares: r.float, outstandingShares: r.float * 2 }] : [];
    if (url.pathname.endsWith('/profile')) {
      return r ? [{
        symbol: r.symbol, price: r.price, changePercentage: 30, volume: r.volume,
        averageVolume: r.averageVolume, marketCap: r.price * r.float,
        companyName: r.companyName, exchange: r.exchange, sector: 'Healthcare', industry: 'Biotechnology',
      }] : [];
    }
    return [];
  })();
  return new Response(JSON.stringify(body), { status: 200 });
};

function registry(): Registry {
  const fmp = new FmpProvider({ apiKey: 'x', fetchImpl: fakeFetch });
  return { fmp, av: null, quote: fmp, screener: fmp, splits: null, catalyst: null, missing: [] };
}

const opts = { etMinutes: 10 * 60, etDate: '2026-07-27' };

test('the sieve keeps the real mover and drops the rest with reasons', async () => {
  const r = await runScan(registry(), new Cache(), opts);
  const kept = r.ranked.map((x) => x.symbol);
  assert.ok(kept.includes('GOOD'));

  const why = (s: string) => r.dropped.find((d) => d.symbol === s)?.reason ?? '';
  assert.match(why('NOISE'), /under 3x is noise/);
  assert.match(why('PENNY'), /under \$1/);
  assert.match(why('RICH'), /over \$20/);
  assert.match(why('TQQQ'), /not a tradeable momentum name/);
  assert.match(why('FOREIGN'), /not NASDAQ\/NYSE/);
});

test('every dropped name carries a reason — none are dropped silently', async () => {
  const r = await runScan(registry(), new Cache(), opts);
  assert.ok(r.dropped.length > 0);
  for (const d of r.dropped) assert.ok(d.reason.length > 5, `${d.symbol} dropped with no reason`);
});

test('the tiny float outranks the swimming pool on the same volume story', async () => {
  const r = await runScan(registry(), new Cache(), opts);
  const good = r.ranked.findIndex((x) => x.symbol === 'GOOD');
  const big = r.ranked.findIndex((x) => x.symbol === 'BIGF');
  assert.ok(good >= 0 && big >= 0);
  assert.ok(good < big, 'a 4M float should rank above a 400M float');
});

test('the scan never claims a live price — every name reports price UNAVAILABLE', async () => {
  const r = await runScan(registry(), new Cache(), opts);
  for (const n of r.ranked) {
    const price = n.panel.readings.find((x) => x.id === 'price')!;
    assert.equal(price.state, 'unavailable');
  }
});

test('social and short interest report as no-feed on every ranked name', async () => {
  const r = await runScan(registry(), new Cache(), opts);
  for (const n of r.ranked) {
    for (const id of ['social', 'shortInterest'] as const) {
      const s = n.panel.readings.find((x) => x.id === id)!;
      assert.equal(s.state, 'unavailable');
      assert.equal(s.state === 'unavailable' && s.noFeed, true);
    }
  }
});

test('an empty market is reported as a real answer, not an error', async () => {
  const quiet: Registry = { ...registry() };
  const fmp = new FmpProvider({
    apiKey: 'x',
    fetchImpl: async (i) => new Response(JSON.stringify(
      String(i).includes('biggest-gainers') ? [{ symbol: 'NOISE' }] : byName.has('NOISE') && String(i).includes('profile')
        ? [{ symbol: 'NOISE', price: 5, volume: 6e6, averageVolume: 5e6, companyName: 'Quiet Corp', exchange: 'NASDAQ' }]
        : [],
    ), { status: 200 }),
  });
  quiet.fmp = fmp; quiet.quote = fmp; quiet.screener = fmp;
  const r = await runScan(quiet, new Cache(), opts);
  assert.equal(r.ranked.length, 0);
  assert.match(r.note ?? '', /nothing with volume above 3x/);
});

test('relative volume needs both numbers, and says so when it does not have them', () => {
  const f = { averageVolume: 1e6 } as Fundamentals;
  assert.equal(relativeVolume(f, null), null);
  assert.equal(relativeVolume({ averageVolume: null } as Fundamentals, { volume: 1e6 } as never), null);
  assert.equal(relativeVolume(f, { volume: 5e6 } as never), 5);
});

test('leveraged ETFs and index entries are junk regardless of how they move', () => {
  assert.equal(isJunkName({ companyName: 'Direxion Daily Bull 3X', exchange: 'NYSE' } as Fundamentals), true);
  assert.equal(isJunkName({ companyName: 'Normal Biotech Inc', exchange: 'NASDAQ' } as Fundamentals), false);
});
