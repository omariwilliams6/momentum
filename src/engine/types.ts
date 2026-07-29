/**
 * Core domain types.
 *
 * Everything here is deliberately provider-agnostic. Quote data arrives via a
 * `QuoteProvider` adapter (src/providers/types.ts) so swapping vendors never
 * touches the rules engine.
 */

/** Where a price came from in the trading day. Never render a price without it. */
export type PriceStage = 'pre-market' | 'open' | 'after-hours' | 'closed';

export interface Quote {
  symbol: string;
  /** Last traded price. */
  price: number;
  /** Percent change vs previous close, e.g. 213.1 for +213.10%. */
  changePct: number;
  previousClose: number;
  open: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  volume: number | null;
  /**
   * The as-of label. This is not decoration — a pre-market print on thin
   * volume is a different object from a live one, and the UI must say which.
   */
  stage: PriceStage;
  /** Epoch ms of the quote itself, not of our fetch. */
  asOf: number;
  /** Which adapter produced this. Shown in the UI so stale data is traceable. */
  source: string;
}

export interface Fundamentals {
  symbol: string;
  companyName: string | null;
  exchange: string | null;
  sector: string | null;
  industry: string | null;
  marketCap: number | null;
  sharesOutstanding: number | null;
  floatShares: number | null;
  averageVolume: number | null;
  /** Sum of cash + short-term investments, most recent period. */
  liquidAssets: number | null;
  /** Short-term + long-term debt, most recent period. */
  totalDebt: number | null;
  /** Negative number. Lifetime accumulated deficit. */
  retainedEarnings: number | null;
  revenueTtm: number | null;
  netIncome: number | null;
}

export interface SplitEvent {
  effectiveDate: string; // ISO date
  /** <1 is a reverse split. 0.008 === 1-for-125. */
  factor: number;
}

export type CatalystGrade = 'strong' | 'weak' | 'none';

export interface Catalyst {
  grade: CatalystGrade;
  headline: string | null;
  url: string | null;
  publishedAt: number | null;
}

export type HalalVerdict = 'pass' | 'review' | 'fail';

export interface HalalResult {
  verdict: HalalVerdict;
  /** Each ratio as a percentage of market cap, or null when uncomputable. */
  debtRatioPct: number | null;
  liquidRatioPct: number | null;
  nonCompliantIncomePct: number | null;
  /** Business-activity concerns found, e.g. 'defence', 'conventional banking'. */
  activityFlags: string[];
  /** Human-readable reasons, shown verbatim in the UI. */
  reasons: string[];
  /** True when we lacked data to compute a ratio. Never silently pass on this. */
  incomplete: boolean;
}

/** A single completed round trip, FIFO-matched from broker fills. */
export interface RoundTrip {
  sym: string;
  qty: number;
  entry_px: number;
  exit_px: number;
  pct: number;
  /** ISO timestamps, UTC. */
  entry: string;
  exit: string;
  hold_min: number;
  entry_sess: string;
  exit_sess: string;
  usd_pnl: number;
  entry_et: string;
  exit_et: string;
  exit_uk: string;
  day: string; // YYYY-MM-DD
}

export interface Candidate {
  symbol: string;
  quote: Quote | null;
  fundamentals: Fundamentals | null;
  splits: SplitEvent[];
  catalyst: Catalyst | null;
  halal: HalalResult | null;
  /** Relative volume: volume / averageVolume. Null when either is missing. */
  rvol: number | null;
  /** Signals we could not retrieve this run. Always surfaced, never swallowed. */
  missingSignals: string[];
}
