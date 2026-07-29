/**
 * Wiring. The one place that knows which vendor is behind which signal.
 *
 * Everything else in the app depends on the interfaces in ./types.ts, so
 * replacing a vendor is a new file here and one line below.
 *
 * Note what is deliberately absent: there is no live quote provider. FMP's
 * profile endpoint returns a previous close and says so, which makes block #5
 * fire. When a real-time feed is added, it goes in `quote` and nothing else
 * changes.
 */

import type { Env } from '../config.ts';
import { AlphaVantageProvider } from './alphavantage.ts';
import { FmpProvider } from './fmp.ts';
import type { CatalystProvider, QuoteProvider, ScreenerProvider, SplitProvider } from './types.ts';

export interface Registry {
  fmp: FmpProvider | null;
  av: AlphaVantageProvider | null;
  quote: QuoteProvider | null;
  screener: ScreenerProvider | null;
  splits: SplitProvider | null;
  catalyst: CatalystProvider | null;
  /** Feeds that are not configured, reported to the UI on every run. */
  missing: { signal: string; reason: string }[];
}

export function buildRegistry(env: Env, avSpentToday = 0): Registry {
  const missing: { signal: string; reason: string }[] = [];

  const fmp = env.FMP_API_KEY
    ? new FmpProvider({ apiKey: env.FMP_API_KEY, liveQuote: env.FMP_LIVE_QUOTE === 'true' })
    : null;
  if (!fmp) {
    missing.push({ signal: 'movers, float, volume', reason: 'FMP_API_KEY not set — get a free key at financialmodelingprep.com' });
  }

  const av = env.ALPHAVANTAGE_API_KEY
    ? new AlphaVantageProvider({ apiKey: env.ALPHAVANTAGE_API_KEY, spentToday: avSpentToday })
    : null;
  if (!av) {
    missing.push({ signal: 'splits, news, balance sheet', reason: 'ALPHAVANTAGE_API_KEY not set — get a free key at alphavantage.co' });
  }

  // The live price. Until QUOTE_PROVIDER is set this is FMP's previous close,
  // which the engine treats as no price at all.
  const quote: QuoteProvider | null = fmp;
  if (!fmp || env.FMP_LIVE_QUOTE !== 'true') {
    missing.push({
      signal: 'live price',
      reason: 'no real-time quote feed connected — prices are previous closes, so nothing can be greenlit',
    });
  }

  missing.push({ signal: 'social acceleration', reason: 'no social feed connected' });
  missing.push({ signal: 'short interest', reason: 'no short-interest feed connected' });

  return {
    fmp,
    av,
    quote,
    screener: fmp,
    splits: av,
    catalyst: av,
    missing,
  };
}
