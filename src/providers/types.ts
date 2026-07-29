/**
 * Provider adapters.
 *
 * The engine never imports a vendor SDK. It asks these interfaces for data.
 * Swapping Finnhub for Polygon is a new file in this folder and one line in
 * the registry — nothing in src/engine/ changes.
 *
 * Every method returns a `ProviderResult`, never a bare value, because a
 * missing signal has to be *reportable*. Throwing loses the reason; returning
 * `{ ok: false, reason }` keeps it so the UI can print "no live price this
 * run" instead of silently showing a stale close.
 */

import type { Fundamentals, Quote, SplitEvent, Catalyst } from '../engine/types.ts';

export type ProviderResult<T> =
  | { ok: true; value: T; /** Epoch ms this data was fetched. */ fetchedAt: number }
  | { ok: false; reason: string; /** True when a retry might succeed. */ retryable: boolean };

export function ok<T>(value: T, fetchedAt: number): ProviderResult<T> {
  return { ok: true, value, fetchedAt };
}

export function fail<T>(reason: string, retryable = true): ProviderResult<T> {
  return { ok: false, reason, retryable };
}

/**
 * Live prices. This is the one that decides whether the app is real.
 *
 * A provider that returns a 15-minute-delayed print MUST still set
 * `Quote.stage` honestly and MUST report `delayedMinutes` here, so the UI can
 * label it. Delayed data is usable for research and useless for entry; the
 * app has to know which it is holding.
 */
export interface QuoteProvider {
  readonly name: string;
  /** 0 for real-time. 15 for the usual free-tier delay. */
  readonly delayedMinutes: number;
  /** Does this feed carry pre-market and after-hours prints? */
  readonly extendedHours: boolean;

  getQuote(symbol: string): Promise<ProviderResult<Quote>>;
  /** Batched where the vendor supports it; falls back to N calls otherwise. */
  getQuotes(symbols: string[]): Promise<Map<string, ProviderResult<Quote>>>;
}

/** Share structure and balance sheet. Slow-moving, cache aggressively. */
export interface FundamentalsProvider {
  readonly name: string;
  getFundamentals(symbol: string): Promise<ProviderResult<Fundamentals>>;
}

/**
 * Split history. Separated from fundamentals deliberately: the reverse-split
 * check is the highest-yield filter in the whole system, and the endpoint we
 * have (Alpha Vantage SPLITS) is *inconsistent between runs* — it returned
 * empty for DFNS in the morning and the full history the same afternoon.
 *
 * So an implementation MUST distinguish "no splits" from "we do not know".
 * `{ ok: true, value: [] }` is a claim. If the source cannot support that
 * claim, return `fail('unknown')` instead.
 */
export interface SplitProvider {
  readonly name: string;
  getSplits(symbol: string): Promise<ProviderResult<SplitEvent[]>>;
}

/** News, graded strong/weak/none by the engine, not by the vendor's sentiment score. */
export interface CatalystProvider {
  readonly name: string;
  getCatalyst(symbol: string): Promise<ProviderResult<Catalyst>>;
}

/** The universe of names to consider before any filtering. */
export interface ScreenerProvider {
  readonly name: string;
  getMovers(): Promise<ProviderResult<string[]>>;
}

export interface Providers {
  quote: QuoteProvider;
  fundamentals: FundamentalsProvider;
  splits: SplitProvider;
  catalyst: CatalystProvider;
  screener: ScreenerProvider;
}
