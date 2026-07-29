/**
 * Financial Modeling Prep adapter.
 *
 * Covers: movers, volume, average volume, market cap, sector, exchange, float.
 *
 * WHAT IT DOES NOT COVER — read this before trusting a price:
 *
 * `/stable/profile` returns the LAST COMPLETED SESSION'S CLOSE, not a live
 * price. On 27 Jul 2026 it reported MTNB at $0.2414 while the broker showed
 * $0.3662 (+51.7%). So `getQuote` here deliberately stamps `stage: 'closed'`,
 * which makes the engine's block #5 fire and refuse to greenlight anything.
 *
 * That is intentional. The app should be visibly unable to trade until a real
 * quote feed is plugged in, rather than quietly showing yesterday's number.
 *
 * `/stable/quote` is the live endpoint and needs a paid FMP plan. If you have
 * one, set FMP_LIVE_QUOTE=true and it will be used instead.
 */

import type { Fundamentals, Quote } from '../engine/types.ts';
import {
  type FundamentalsProvider,
  type ProviderResult,
  type QuoteProvider,
  type ScreenerProvider,
  fail,
  ok,
} from './types.ts';

const BASE = 'https://financialmodelingprep.com/stable';

// One place to change if FMP moves an endpoint.
const EP = {
  gainers: 'biggest-gainers',
  actives: 'most-actives',
  profile: 'profile',
  float: 'shares-float',
  quote: 'quote',
  peers: 'stock-peers',
} as const;

export interface FmpOptions {
  apiKey: string;
  /** Set true only if your FMP plan includes the live quote endpoint. */
  liveQuote?: boolean;
  fetchImpl?: typeof fetch;
}

export class FmpProvider implements QuoteProvider, FundamentalsProvider, ScreenerProvider {
  readonly name = 'fmp';
  readonly extendedHours = false;

  // Written out longhand rather than as a parameter property: node's
  // --experimental-strip-types erases types only, and cannot synthesise a
  // field assignment. Keeping the whole repo runnable with no build step is
  // worth three extra lines.
  private opts: FmpOptions;
  constructor(opts: FmpOptions) {
    this.opts = opts;
  }

  /** 0 only when the paid live endpoint is enabled; otherwise this is a close. */
  get delayedMinutes(): number {
    return this.opts.liveQuote ? 0 : 24 * 60;
  }

  private async get<T>(endpoint: string, params: Record<string, string> = {}): Promise<ProviderResult<T>> {
    if (!this.opts.apiKey) return fail('FMP_API_KEY is not set', false);
    const url = new URL(`${BASE}/${endpoint}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('apikey', this.opts.apiKey);

    const f = this.opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await f(url.toString(), { headers: { accept: 'application/json' } });
    } catch (e) {
      return fail(`FMP network error: ${(e as Error).message}`);
    }

    if (res.status === 401 || res.status === 403) {
      return fail(`FMP ${res.status} — key rejected or endpoint not on your plan (${endpoint})`, false);
    }
    if (res.status === 429) return fail('FMP rate limit hit', true);
    if (!res.ok) return fail(`FMP ${res.status} on ${endpoint}`);

    try {
      const body = (await res.json()) as unknown;
      // FMP returns { "Error Message": ... } on plan/permission problems.
      if (body && typeof body === 'object' && 'Error Message' in body) {
        return fail(`FMP: ${String((body as Record<string, unknown>)['Error Message'])}`, false);
      }
      return ok(body as T, Date.now());
    } catch (e) {
      return fail(`FMP returned unparseable JSON: ${(e as Error).message}`);
    }
  }

  // --- screener ------------------------------------------------------------

  async getMovers(): Promise<ProviderResult<string[]>> {
    const [g, a] = await Promise.all([
      this.get<FmpMover[]>(EP.gainers),
      this.get<FmpMover[]>(EP.actives),
    ]);
    if (!g.ok && !a.ok) return fail(`no movers: ${g.reason}`, g.retryable);

    const syms = new Set<string>();
    for (const r of [g, a]) {
      if (!r.ok || !Array.isArray(r.value)) continue;
      for (const m of r.value) if (m?.symbol) syms.add(m.symbol.toUpperCase());
    }
    if (syms.size === 0) return fail('movers endpoints returned nothing');
    return ok([...syms], Date.now());
  }

  // --- quote ---------------------------------------------------------------

  async getQuote(symbol: string): Promise<ProviderResult<Quote>> {
    if (this.opts.liveQuote) {
      const r = await this.get<FmpQuote[]>(EP.quote, { symbol });
      if (r.ok) {
        const q = first(r.value);
        if (q) return ok(toQuoteFromQuote(symbol, q, this.name), r.fetchedAt);
      }
      // Fall through to the profile, but the stage below keeps it honest.
    }

    const r = await this.get<FmpProfile[]>(EP.profile, { symbol });
    if (!r.ok) return r;
    const p = first(r.value);
    if (!p) return fail(`FMP has no profile for ${symbol}`, false);

    const price = num(p.price);
    if (price == null) return fail(`FMP returned no price for ${symbol}`);

    return ok(
      {
        symbol,
        price,
        changePct: num(p.changePercentage) ?? 0,
        previousClose: price,
        open: null,
        dayHigh: null,
        dayLow: null,
        volume: num(p.volume),
        // The whole point. This is a close, so it is labelled a close, and the
        // engine will refuse to act on it.
        stage: 'closed',
        asOf: r.fetchedAt,
        source: 'fmp:profile (previous close, NOT live)',
      } satisfies Quote,
      r.fetchedAt,
    );
  }

  async getQuotes(symbols: string[]): Promise<Map<string, ProviderResult<Quote>>> {
    const out = new Map<string, ProviderResult<Quote>>();
    // Sequential in small batches — a Worker fanning out 40 parallel requests
    // to a free tier gets rate limited, and a 429 loses the whole scan.
    for (const batch of chunk(symbols, 5)) {
      const rs = await Promise.all(batch.map((s) => this.getQuote(s)));
      batch.forEach((s, i) => out.set(s, rs[i]));
    }
    return out;
  }

  // --- fundamentals --------------------------------------------------------

  async getFundamentals(symbol: string): Promise<ProviderResult<Fundamentals>> {
    const [p, f] = await Promise.all([
      this.get<FmpProfile[]>(EP.profile, { symbol }),
      this.get<FmpFloat[]>(EP.float, { symbol }),
    ]);
    if (!p.ok) return p;
    const prof = first(p.value);
    if (!prof) return fail(`FMP has no profile for ${symbol}`, false);
    const flt = f.ok ? first(f.value) : null;

    return ok(
      {
        symbol,
        companyName: prof.companyName ?? null,
        exchange: prof.exchange ?? prof.exchangeShortName ?? null,
        sector: prof.sector ?? null,
        industry: prof.industry ?? null,
        marketCap: num(prof.marketCap),
        sharesOutstanding: num(flt?.outstandingShares),
        floatShares: num(flt?.floatShares),
        averageVolume: num(prof.averageVolume),
        // Balance-sheet fields come from Alpha Vantage; FMP's are gated.
        liquidAssets: null,
        totalDebt: null,
        retainedEarnings: null,
        revenueTtm: null,
        netIncome: null,
      } satisfies Fundamentals,
      p.fetchedAt,
    );
  }

  async getPeers(symbol: string): Promise<ProviderResult<string[]>> {
    const r = await this.get<{ symbol?: string; peerSymbol?: string }[]>(EP.peers, { symbol });
    if (!r.ok) return r;
    const list = Array.isArray(r.value)
      ? r.value.map((p) => p.peerSymbol ?? p.symbol).filter((s): s is string => !!s)
      : [];
    return ok(list, r.fetchedAt);
  }

  /** True when the ticker is something the scanner should never rank. */
  static isJunk(p: FmpProfile): boolean {
    if (p.isEtf || p.isFund) return true;
    const name = (p.companyName ?? '').toLowerCase();
    const junkWords = [
      'etf', ' daily ', 'bull', 'bear', '2x', '3x', 'direxion', 'graniteshares',
      'leverage shares', 'proshares', 'ishares', 'index', 'trust units',
    ];
    if (junkWords.some((w) => name.includes(w))) return true;
    const ex = (p.exchange ?? p.exchangeShortName ?? '').toUpperCase();
    if (ex.includes('INDEX')) return true;
    return false;
  }
}

// --- wire shapes -------------------------------------------------------------

interface FmpMover { symbol?: string }

export interface FmpProfile {
  symbol?: string;
  price?: number | string;
  changePercentage?: number | string;
  volume?: number | string;
  averageVolume?: number | string;
  marketCap?: number | string;
  companyName?: string;
  exchange?: string;
  exchangeShortName?: string;
  sector?: string;
  industry?: string;
  isEtf?: boolean;
  isFund?: boolean;
}

interface FmpFloat { floatShares?: number | string; outstandingShares?: number | string }

interface FmpQuote {
  price?: number | string;
  changePercentage?: number | string;
  previousClose?: number | string;
  open?: number | string;
  dayHigh?: number | string;
  dayLow?: number | string;
  volume?: number | string;
  timestamp?: number;
}

function toQuoteFromQuote(symbol: string, q: FmpQuote, source: string): Quote {
  const price = num(q.price) ?? 0;
  return {
    symbol,
    price,
    changePct: num(q.changePercentage) ?? 0,
    previousClose: num(q.previousClose) ?? price,
    open: num(q.open),
    dayHigh: num(q.dayHigh),
    dayLow: num(q.dayLow),
    volume: num(q.volume),
    stage: 'open',
    asOf: q.timestamp ? q.timestamp * 1000 : Date.now(),
    source: `${source}:quote`,
  };
}

function first<T>(v: T[] | T | undefined): T | null {
  if (Array.isArray(v)) return v.length ? v[0] : null;
  return (v as T) ?? null;
}

export function num(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
