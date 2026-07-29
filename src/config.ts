/**
 * Environment and configuration.
 *
 * Keys NEVER live in this repo. They go into Worker secrets:
 *
 *   npx wrangler secret put FMP_API_KEY
 *   npx wrangler secret put ALPHAVANTAGE_API_KEY
 *
 * For local dev put them in `.dev.vars` (gitignored), not in wrangler.toml.
 */

export interface Env {
  DB: D1Database;
  CACHE?: KVNamespace;

  FMP_API_KEY?: string;
  ALPHAVANTAGE_API_KEY?: string;
  /** 'true' only if your FMP plan includes the real-time /quote endpoint. */
  FMP_LIVE_QUOTE?: string;

  /** Optional real-time quote feed. Until this is set the app has no live price. */
  QUOTE_PROVIDER?: string; // 'fmp' | 'finnhub' | 'polygon' | 'tiingo' | ...
  QUOTE_API_KEY?: string;

  /** Optional, for signals 5 and 6 when you find feeds. */
  SOCIAL_API_KEY?: string;
  SHORT_INTEREST_API_KEY?: string;

  /** Static assets binding for the dashboard. */
  ASSETS?: Fetcher;
}

export const CONFIG = {
  /** Names to consider before filtering. */
  maxMovers: 40,
  /** Names carried into the expensive research stage. */
  maxShortlist: 10,
  /** Names shown. A list of thirty is the same as no list. */
  maxDisplayed: 5,

  minRvol: 3,
  minPrice: 1,
  maxPrice: 20,

  /** Cache TTLs, seconds. Slow-moving data is cached hard; prices barely at all. */
  ttl: {
    quote: 30,
    fundamentals: 6 * 60 * 60,
    splits: 24 * 60 * 60,
    catalyst: 15 * 60,
    filings: 6 * 60 * 60,
    balanceSheet: 7 * 24 * 60 * 60,
  },

  /**
   * Alpha Vantage free tier is 25 calls/day. That is the binding constraint on
   * the whole app — it is why splits and balance sheets are cached for a day
   * and a week respectively, and why they run only on the final shortlist.
   */
  alphaVantageDailyBudget: 25,
} as const;

// ---------------------------------------------------------------------------
// The market clock.
//
// Everything downstream takes ET minutes as an argument rather than reading a
// clock, so the engine stays deterministic and testable. This is the only
// place that is allowed to ask what time it is.
// ---------------------------------------------------------------------------

export interface MarketClock {
  /** Minutes since midnight, US Eastern. */
  etMinutes: number;
  /** YYYY-MM-DD in ET — the trading date, not the UTC date. */
  etDate: string;
  /** HH:MM in Europe/London, because that is the clock he actually reads. */
  ukTime: string;
  isWeekend: boolean;
  session: 'pre-market' | 'open' | 'after-hours' | 'closed';
}

const OPEN = 9 * 60 + 30;
const CLOSE = 16 * 60;
const PRE_OPEN = 4 * 60;
const AFTER_CLOSE = 20 * 60;

export function marketClock(now: Date = new Date()): MarketClock {
  const et = parts(now, 'America/New_York');
  const etMinutes = et.hour * 60 + et.minute;
  const isWeekend = et.weekday === 'Sat' || et.weekday === 'Sun';

  let session: MarketClock['session'] = 'closed';
  if (!isWeekend) {
    if (etMinutes >= PRE_OPEN && etMinutes < OPEN) session = 'pre-market';
    else if (etMinutes >= OPEN && etMinutes < CLOSE) session = 'open';
    else if (etMinutes >= CLOSE && etMinutes < AFTER_CLOSE) session = 'after-hours';
  }

  const uk = parts(now, 'Europe/London');
  return {
    etMinutes,
    etDate: `${et.year}-${et.month}-${et.day}`,
    ukTime: `${pad(uk.hour)}:${pad(uk.minute)}`,
    isWeekend,
    session,
  };
}

function parts(d: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
  });
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(d)) o[p.type] = p.value;
  return {
    year: o.year, month: o.month, day: o.day,
    hour: Number(o.hour) % 24, minute: Number(o.minute),
    weekday: o.weekday,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
