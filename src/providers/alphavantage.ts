/**
 * Alpha Vantage adapter.
 *
 * Covers: split history, news, balance sheet, income statement, overview.
 *
 * THE BINDING CONSTRAINT: the free tier is 25 calls PER DAY. Not per minute —
 * per day. That is roughly two full deep dives. Every call in here goes
 * through `spend()`, which refuses once the budget is gone and says so rather
 * than silently returning nothing. The caller sees `fail('daily budget spent')`
 * and the UI prints it.
 *
 * WHAT IT CANNOT DO: live US prices. GLOBAL_QUOTE, REALTIME_BULK_QUOTES and
 * REALTIME_BULK_BID_ASK_PRICES all return "not entitled" on the free tier.
 * There is no quote provider in this file for that reason.
 *
 * THE SPLITS TRAP: SPLITS returned `{}` for NDLS (1-for-8) and DFNS
 * (1-for-125) one morning, then returned DFNS's full history the same
 * afternoon. So an empty response here is `fail('unknown')`, NEVER
 * `{ ok: true, value: [] }`. Unknown is not clean.
 */

import type { Catalyst, SplitEvent } from '../engine/types.ts';
import {
  type CatalystProvider,
  type ProviderResult,
  type SplitProvider,
  fail,
  ok,
} from './types.ts';
import { num } from './fmp.ts';

const BASE = 'https://www.alphavantage.co/query';

export interface AlphaVantageOptions {
  apiKey: string;
  /** Calls already spent today, restored from KV so the budget survives restarts. */
  spentToday?: number;
  dailyBudget?: number;
  fetchImpl?: typeof fetch;
}

/** Balance-sheet and income figures used by the halal screen and survival check. */
export interface Financials {
  symbol: string;
  liquidAssets: number | null;
  totalDebt: number | null;
  retainedEarnings: number | null;
  totalRevenue: number | null;
  netIncome: number | null;
  /** Most recent operating cash burn per quarter, negative when burning. */
  operatingCashFlow: number | null;
  fiscalDateEnding: string | null;
}

export class AlphaVantageProvider implements SplitProvider, CatalystProvider {
  readonly name = 'alphavantage';
  private opts: AlphaVantageOptions;
  private spent: number;
  private readonly budget: number;

  constructor(opts: AlphaVantageOptions) {
    this.opts = opts;
    this.spent = opts.spentToday ?? 0;
    this.budget = opts.dailyBudget ?? 25;
  }

  /** How many calls are left today. The caller stores this back into KV. */
  get callsSpent(): number { return this.spent; }
  get callsLeft(): number { return Math.max(0, this.budget - this.spent); }

  private async get<T>(fn: string, params: Record<string, string>): Promise<ProviderResult<T>> {
    if (!this.opts.apiKey) return fail('ALPHAVANTAGE_API_KEY is not set', false);
    if (this.spent >= this.budget) {
      return fail(`Alpha Vantage daily budget spent (${this.budget} calls) — ${fn} skipped`, false);
    }

    const url = new URL(BASE);
    url.searchParams.set('function', fn);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('apikey', this.opts.apiKey);

    const f = this.opts.fetchImpl ?? fetch;
    this.spent += 1; // Count it before the await — a failed call still costs.

    let res: Response;
    try {
      res = await f(url.toString(), { headers: { accept: 'application/json' } });
    } catch (e) {
      return fail(`Alpha Vantage network error: ${(e as Error).message}`);
    }
    if (!res.ok) return fail(`Alpha Vantage ${res.status} on ${fn}`);

    let body: Record<string, unknown>;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch (e) {
      return fail(`Alpha Vantage returned unparseable JSON: ${(e as Error).message}`);
    }

    // Alpha Vantage returns HTTP 200 with an error string in the body.
    if (typeof body['Error Message'] === 'string') {
      return fail(`Alpha Vantage: ${body['Error Message']}`, false);
    }
    if (typeof body['Note'] === 'string') {
      return fail(`Alpha Vantage rate limit: ${body['Note']}`, true);
    }
    if (typeof body['Information'] === 'string') {
      // This is what "not entitled" and "daily limit reached" both look like.
      return fail(`Alpha Vantage: ${body['Information']}`, false);
    }
    return ok(body as T, Date.now());
  }

  // --- splits --------------------------------------------------------------

  /**
   * The highest-yield filter in the system, and the least reliable endpoint.
   * An empty or missing `data` array is reported as UNKNOWN, not as clean,
   * because we have watched this endpoint be wrong in exactly that way.
   */
  async getSplits(symbol: string): Promise<ProviderResult<SplitEvent[]>> {
    const r = await this.get<AvSplits>('SPLITS', { symbol });
    if (!r.ok) return r;

    const rows = Array.isArray(r.value?.data) ? r.value.data : null;
    if (!rows || rows.length === 0) {
      // The whole reason SplitProvider exists as its own interface.
      return fail(
        `split history for ${symbol} came back empty — unknown, not clean ` +
        '(SPLITS returned empty for NDLS 1-for-8 and DFNS 1-for-125, both of which had split)',
        true,
      );
    }

    const events: SplitEvent[] = [];
    for (const row of rows) {
      const factor = num(row.split_factor);
      const date = row.effective_date;
      if (factor == null || !date) continue;
      events.push({ effectiveDate: date, factor });
    }
    if (events.length === 0) return fail(`split rows for ${symbol} were unparseable`, false);
    return ok(events, r.fetchedAt);
  }

  // --- catalyst ------------------------------------------------------------

  /**
   * News, graded here rather than by the vendor's sentiment score. A sentiment
   * number tells you the tone of the coverage. It does not tell you whether
   * anything actually happened, which is the only thing that matters.
   */
  async getCatalyst(symbol: string): Promise<ProviderResult<Catalyst>> {
    const r = await this.get<AvNews>('NEWS_SENTIMENT', { tickers: symbol, limit: '10', sort: 'LATEST' });
    if (!r.ok) return r;

    const feed = Array.isArray(r.value?.feed) ? r.value.feed : [];
    if (feed.length === 0) {
      return ok(
        { grade: 'none', headline: null, url: null, publishedAt: null } satisfies Catalyst,
        r.fetchedAt,
      );
    }

    let best: Catalyst = { grade: 'none', headline: null, url: null, publishedAt: null };
    for (const item of feed) {
      const title = item.title ?? '';
      const summary = item.summary ?? '';
      const grade = gradeHeadline(`${title} ${summary}`);
      if (rank(grade) > rank(best.grade) || best.headline == null) {
        if (rank(grade) >= rank(best.grade)) {
          best = {
            grade,
            headline: title || null,
            url: item.url ?? null,
            publishedAt: parseAvTime(item.time_published),
          };
        }
      }
      if (best.grade === 'strong') break;
    }
    return ok(best, r.fetchedAt);
  }

  // --- financials ----------------------------------------------------------

  /**
   * Two calls: BALANCE_SHEET and INCOME_STATEMENT. Both are expensive against
   * a 25/day budget, so they run only on the final shortlist and are cached
   * for a week — a balance sheet does not change intraday.
   */
  async getFinancials(symbol: string): Promise<ProviderResult<Financials>> {
    const bs = await this.get<AvBalanceSheet>('BALANCE_SHEET', { symbol });
    if (!bs.ok) return bs;
    const b = bs.value?.quarterlyReports?.[0];
    if (!b) return fail(`no balance sheet reported for ${symbol}`, false);

    const cash = num(b.cashAndCashEquivalentsAtCarryingValue);
    const sti = num(b.shortTermInvestments);
    const liquidAssets = cash == null && sti == null ? null : (cash ?? 0) + (sti ?? 0);

    const shortDebt = num(b.shortTermDebt);
    const longDebt = num(b.longTermDebt);
    const totalDebt =
      num(b.shortLongTermDebtTotal) ??
      (shortDebt == null && longDebt == null ? null : (shortDebt ?? 0) + (longDebt ?? 0));

    // Income statement is a second call. Skip it rather than fail the whole
    // screen if the budget is gone — the halal ratios that need it will simply
    // report incomplete, which blocks, which is the safe direction.
    const is = await this.get<AvIncomeStatement>('INCOME_STATEMENT', { symbol });
    const i = is.ok ? is.value?.quarterlyReports?.slice(0, 4) : null;

    return ok(
      {
        symbol,
        liquidAssets,
        totalDebt,
        retainedEarnings: num(b.retainedEarnings),
        totalRevenue: i ? sumField(i, 'totalRevenue') : null,
        netIncome: i ? sumField(i, 'netIncome') : null,
        operatingCashFlow: null,
        fiscalDateEnding: b.fiscalDateEnding ?? null,
      } satisfies Financials,
      bs.fetchedAt,
    );
  }

  /** OVERVIEW gives sector, description and shares outstanding in one call. */
  async getOverview(symbol: string): Promise<ProviderResult<AvOverview>> {
    const r = await this.get<AvOverview>('OVERVIEW', { symbol });
    if (!r.ok) return r;
    if (!r.value || !r.value.Symbol) return fail(`no overview for ${symbol}`, false);
    return r;
  }
}

// --- catalyst grading --------------------------------------------------------

/**
 * Strong means something happened that changes what the company is worth.
 * Weak means something was announced that changes how it sounds.
 */
const STRONG = [
  'fda approval', 'fda approves', 'fda clearance', 'fda cleared', 'breakthrough therapy',
  'phase 3', 'phase iii', 'phase 2 data', 'topline results', 'met primary endpoint',
  'acquisition', 'to be acquired', 'merger agreement', 'buyout', 'takeover',
  'definitive agreement', 'tender offer',
  'awarded contract', 'contract award', 'purchase order', 'supply agreement',
  'earnings beat', 'raises guidance', 'raised guidance', 'record revenue',
  'nasdaq compliance regained', 'patent granted',
];

const WEAK = [
  'partnership', 'mou', 'memorandum of understanding', 'letter of intent',
  'ai strategy', 'blockchain', 'crypto', 'quantum', 'pivot', 'rebrand',
  'name change', 'analyst', 'price target', 'initiates coverage', 'joins index',
  'announces plans', 'exploring', 'evaluating', 'intends to',
];

export function gradeHeadline(text: string): Catalyst['grade'] {
  const t = text.toLowerCase();
  if (STRONG.some((k) => t.includes(k))) return 'strong';
  if (WEAK.some((k) => t.includes(k))) return 'weak';
  return 'none';
}

const rank = (g: Catalyst['grade']) => (g === 'strong' ? 2 : g === 'weak' ? 1 : 0);

/** Alpha Vantage stamps news as `20260727T133000`. */
export function parseAvTime(s: string | undefined): number | null {
  if (!s || s.length < 15) return null;
  const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

function sumField(rows: Record<string, string>[], field: string): number | null {
  let total = 0;
  let got = 0;
  for (const r of rows) {
    const v = num(r[field]);
    if (v != null) { total += v; got += 1; }
  }
  return got === 0 ? null : total;
}

// --- wire shapes -------------------------------------------------------------

interface AvSplits { data?: { effective_date?: string; split_factor?: string }[] }

interface AvNews {
  feed?: { title?: string; summary?: string; url?: string; time_published?: string }[];
}

interface AvBalanceSheet { quarterlyReports?: Record<string, string>[] }
interface AvIncomeStatement { quarterlyReports?: Record<string, string>[] }

export interface AvOverview {
  Symbol?: string;
  Name?: string;
  Description?: string;
  Sector?: string;
  Industry?: string;
  MarketCapitalization?: string;
  SharesOutstanding?: string;
  RevenueTTM?: string;
  EBITDA?: string;
}
