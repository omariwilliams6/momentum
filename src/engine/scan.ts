/**
 * THE SCAN — stage one of the hunt.
 *
 * Wide and cheap. It looks at everything moving and throws away almost all of
 * it, using only data that costs nothing per name. It is a sieve, not a
 * microscope: the expensive work (news, filings, balance sheets, halal) happens
 * in the deep dive, on the handful that survive.
 *
 * Order matters, and it is deliberately cheapest-filter-first:
 *
 *   movers  →  junk filter    (free, string matching)
 *           →  price band     (one profile call, already fetched)
 *           →  relative volume(same call — the primary filter)
 *           →  float          (one extra call, only for names past rvol)
 *           →  rank
 *
 * Every name that gets dropped is recorded with its reason. Silent filtering
 * is how a scanner hides its own mistakes.
 */

import { CONFIG } from '../config.ts';
import { Cache, k } from '../cache.ts';
import type { Registry } from '../providers/registry.ts';
import type { Candidate, Fundamentals, Quote } from './types.ts';
import { buildPanel, type SignalPanel, type SignalContext } from './signals.ts';
import { readAll } from './modules.ts';

export interface Dropped {
  symbol: string;
  reason: string;
}

export interface ScanResult {
  etDate: string;
  etMinutes: number;
  ranked: RankedName[];
  dropped: Dropped[];
  /** Feeds that were not available this run. Printed verbatim under the list. */
  unavailable: { signal: string; reason: string }[];
  /** How many names came out of the screener before any filtering. */
  universeSize: number;
  /** Set when the scan produced nothing and that is the honest answer. */
  note: string | null;
}

export interface RankedName {
  symbol: string;
  candidate: Candidate;
  panel: SignalPanel;
}

export interface ScanOptions {
  etMinutes: number;
  etDate: string;
  now?: number;
}

export async function runScan(
  reg: Registry,
  cache: Cache,
  opts: ScanOptions,
): Promise<ScanResult> {
  const dropped: Dropped[] = [];
  const unavailable = [...reg.missing];

  if (!reg.screener) {
    return empty(opts, unavailable, 'no screener configured — set FMP_API_KEY');
  }

  // --- movers --------------------------------------------------------------
  const moversRes = await cache.cached(k.movers(), 60, () => reg.screener!.getMovers());
  if (!moversRes.ok) {
    return empty(opts, unavailable, `could not fetch movers: ${moversRes.reason}`);
  }
  const universe = moversRes.value.slice(0, CONFIG.maxMovers * 2);

  // --- fundamentals (one call per name, gives price, volume, avg volume) ----
  const fundResults = new Map<string, Fundamentals | null>();
  const quotes = new Map<string, Quote | null>();

  for (const batch of chunks(universe, 5)) {
    await Promise.all(
      batch.map(async (sym) => {
        const f = await cache.cached(
          k.fundamentals(sym),
          CONFIG.ttl.fundamentals,
          () => reg.fmp!.getFundamentals(sym),
        );
        fundResults.set(sym, f.ok ? f.value : null);
        if (!f.ok) dropped.push({ symbol: sym, reason: `fundamentals unavailable: ${f.reason}` });

        const q = await cache.cached(
          k.quote(sym),
          CONFIG.ttl.quote,
          () => reg.quote!.getQuote(sym),
        );
        quotes.set(sym, q.ok ? q.value : null);
      }),
    );
  }

  // --- the sieve -----------------------------------------------------------
  const survivors: { symbol: string; fundamentals: Fundamentals; quote: Quote | null; rvol: number }[] = [];

  for (const sym of universe) {
    const f = fundResults.get(sym);
    const q = quotes.get(sym) ?? null;
    if (!f) continue; // already recorded above

    if (isJunkName(f)) {
      dropped.push({ symbol: sym, reason: `not a tradeable momentum name (${f.companyName ?? 'fund/ETF/index'})` });
      continue;
    }

    const exch = (f.exchange ?? '').toUpperCase();
    if (exch && !/NASDAQ|NYSE|AMEX/.test(exch)) {
      dropped.push({ symbol: sym, reason: `${f.exchange} — not NASDAQ/NYSE` });
      continue;
    }

    const price = q?.price ?? null;
    if (price == null) {
      dropped.push({ symbol: sym, reason: 'no price of any kind this run' });
      continue;
    }
    if (price < CONFIG.minPrice) {
      dropped.push({ symbol: sym, reason: `$${price.toFixed(2)} — under $${CONFIG.minPrice}, delisting territory` });
      continue;
    }
    if (price > CONFIG.maxPrice) {
      dropped.push({ symbol: sym, reason: `$${price.toFixed(2)} — over $${CONFIG.maxPrice}, needs too much capital to matter` });
      continue;
    }

    const rvol = relativeVolume(f, q);
    if (rvol == null) {
      dropped.push({ symbol: sym, reason: 'volume or average volume missing — rvol uncomputable' });
      continue;
    }
    if (rvol < CONFIG.minRvol) {
      dropped.push({ symbol: sym, reason: `${rvol.toFixed(1)}x volume — under ${CONFIG.minRvol}x is noise, not a mover` });
      continue;
    }

    survivors.push({ symbol: sym, fundamentals: f, quote: q, rvol });
  }

  // Rank by rvol before spending anything else — it is the signal that
  // matters most and it is already paid for.
  survivors.sort((a, b) => b.rvol - a.rvol);
  const shortlist = survivors.slice(0, CONFIG.maxShortlist);
  for (const s of survivors.slice(CONFIG.maxShortlist)) {
    dropped.push({ symbol: s.symbol, reason: `${s.rvol.toFixed(1)}x volume — outside the top ${CONFIG.maxShortlist}` });
  }

  // --- build candidates and read the signals -------------------------------
  const ranked: RankedName[] = shortlist.map((s) => {
    const candidate: Candidate = {
      symbol: s.symbol,
      quote: s.quote,
      fundamentals: s.fundamentals,
      splits: [],
      catalyst: null,
      halal: null,
      rvol: s.rvol,
      // The scan is deliberately shallow. Everything it did not check is named
      // here, so the deep dive knows what it owes and the UI knows what it
      // does not yet know.
      missingSignals: ['splits', 'catalyst', 'halal', 'dilution'],
    };
    const ctx: SignalContext = {
      etMinutes: opts.etMinutes,
      dilutionFilingInLast60Days: null,
      movingPeers: [],
      quietPeers: [],
    };
    return { symbol: s.symbol, candidate, panel: buildPanel(s.symbol, readAll(candidate, ctx)) };
  });

  ranked.sort((a, b) => b.panel.compositeScore - a.panel.compositeScore);

  return {
    etDate: opts.etDate,
    etMinutes: opts.etMinutes,
    ranked: ranked.slice(0, CONFIG.maxDisplayed),
    dropped,
    unavailable,
    universeSize: universe.length,
    note: ranked.length === 0
      // This is a real answer, not a failure. Most days there is nothing.
      ? `nothing with volume above ${CONFIG.minRvol}x in the $${CONFIG.minPrice}-$${CONFIG.maxPrice} band today`
      : null,
  };
}

// --- helpers -----------------------------------------------------------------

export function relativeVolume(f: Fundamentals, q: Quote | null): number | null {
  const vol = q?.volume ?? null;
  const avg = f.averageVolume;
  if (vol == null || avg == null || avg <= 0) return null;
  return vol / avg;
}

const JUNK_WORDS = [
  'etf', ' daily ', 'bull', 'bear', '2x', '3x', 'direxion', 'graniteshares',
  'leverage shares', 'proshares', 'ishares', 'index', 'trust units', 'defiance',
];

/** ETFs move because their underlying moved. That is not a signal about anything. */
export function isJunkName(f: Fundamentals): boolean {
  const name = (f.companyName ?? '').toLowerCase();
  if (JUNK_WORDS.some((w) => name.includes(w))) return true;
  if ((f.exchange ?? '').toUpperCase().includes('INDEX')) return true;
  return false;
}

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function empty(opts: ScanOptions, unavailable: ScanResult['unavailable'], note: string): ScanResult {
  return {
    etDate: opts.etDate,
    etMinutes: opts.etMinutes,
    ranked: [],
    dropped: [],
    unavailable,
    universeSize: 0,
    note,
  };
}
