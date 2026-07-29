/**
 * The six hard blocks.
 *
 * These are not advice and they do not get weighed against a good setup. A
 * blocked trade with a 90-point score is still a blocked trade. Every one of
 * them was derived from 62 real round trips, 6-17 July 2026 — they are his
 * measured leaks, not generic risk-management folklore.
 *
 * Pure functions, no I/O. The caller gathers the facts; this file only judges.
 */

import type { Candidate, RoundTrip } from './types.ts';

export const MAX_TRADES_PER_NAME_PER_DAY = 3;
export const REVERSE_SPLIT_LOOKBACK_MONTHS = 24;

export type BlockCode =
  | 'TRADE_CAP'
  | 'REENTRY_AFTER_LOSS'
  | 'HALAL_FAIL'
  | 'REVERSE_SPLIT'
  | 'NO_LIVE_PRICE'
  | 'NO_REASON';

export interface Block {
  code: BlockCode;
  /** Shown to the user verbatim. One line. */
  message: string;
  /** The number from his own record that justifies this block. */
  evidence: string;
}

/** What the caller must supply. Nothing here is fetched by this module. */
export interface BlockInput {
  candidate: Candidate;
  /** Completed trades in THIS ticker on THIS day, in order. */
  tradesTodayInName: { pnl: number }[];
  /** Has he written one sentence on why it is moving? */
  reasonGiven: boolean;
  /** Epoch ms. Passed in so the engine stays deterministic and testable. */
  now: number;
}

export function evaluateBlocks(input: BlockInput): Block[] {
  const blocks: Block[] = [];
  const { candidate: c, tradesTodayInName: today } = input;

  // 1 — the churn cap. Trade #4+ is 53% of his volume and 15% of his wins.
  if (today.length >= MAX_TRADES_PER_NAME_PER_DAY) {
    blocks.push({
      code: 'TRADE_CAP',
      message: `${today.length} trades already in ${c.symbol} today. The cap is ${MAX_TRADES_PER_NAME_PER_DAY}.`,
      evidence: '4th+ trade in a name, same day: 33 trades, 15.2% win, -$485.02',
    });
  }

  // 2 — the NXTC rule. Fires exactly when he most wants to override it.
  const last = today[today.length - 1];
  if (last && last.pnl < 0) {
    blocks.push({
      code: 'REENTRY_AFTER_LOSS',
      message: `The last ${c.symbol} trade today was a loss. No re-entry in this name today.`,
      evidence: 're-entry after a loss: 39 trades, 23% win, -$243. NXTC 14 Jul: 5 re-entries, -$382',
    });
  }

  // 3 — non-negotiable.
  if (c.halal?.verdict === 'fail') {
    blocks.push({
      code: 'HALAL_FAIL',
      message: `${c.symbol} fails the Sharia screen: ${c.halal.reasons.join('; ')}`,
      evidence: 'AAOIFI: debt/mcap < 30%, liquid/mcap < 30%, non-compliant income < 5%',
    });
  }
  if (!c.halal || c.halal.incomplete) {
    blocks.push({
      code: 'HALAL_FAIL',
      message: `Halal screen incomplete for ${c.symbol} — missing data, so it is not cleared.`,
      evidence: 'an unfinished screen is not a pass',
    });
  }

  // 4 — the highest-yield filter in the system.
  const split = recentReverseSplit(c, input.now);
  if (split.status === 'found') {
    blocks.push({
      code: 'REVERSE_SPLIT',
      message: `${c.symbol} reverse split on ${split.event.effectiveDate} (1-for-${Math.round(1 / split.event.factor)}).`,
      evidence: 'a post-reverse-split spike is a share-count artifact, not a rally',
    });
  } else if (split.status === 'unknown') {
    blocks.push({
      code: 'REVERSE_SPLIT',
      message: `Split history for ${c.symbol} could not be confirmed. Unknown is not clean.`,
      evidence: 'SPLITS returned empty for NDLS (1-for-8) and DFNS (1-for-125); both had split',
    });
  }

  // 5 — if the price is not live and labelled, you do not know the price.
  if (!c.quote) {
    blocks.push({
      code: 'NO_LIVE_PRICE',
      message: `No live price for ${c.symbol} this run.`,
      evidence: 'profile-symbol reported MTNB at $0.2414 while the broker showed $0.3662 (+51.7%)',
    });
  } else if (c.quote.stage === 'closed') {
    blocks.push({
      code: 'NO_LIVE_PRICE',
      message: `Only a previous close for ${c.symbol}. That is yesterday's newspaper.`,
      evidence: 'the price must carry a live as-of label',
    });
  }

  // 6 — "no catalyst found" is a finding, not a puzzle to solve optimistically.
  if (!input.reasonGiven || c.catalyst?.grade === 'none' || !c.catalyst) {
    blocks.push({
      code: 'NO_REASON',
      message: `No one-sentence reason why ${c.symbol} is moving.`,
      evidence: 'NXTC, in his words: "i should\'ve seen that company was not doing good by doing research"',
    });
  }

  return blocks;
}

type SplitCheck =
  | { status: 'clean' }
  | { status: 'unknown' }
  | { status: 'found'; event: { effectiveDate: string; factor: number } };

/**
 * A factor below 1.0 is a reverse split. An empty array is only "clean" if the
 * caller genuinely knows it — see SplitProvider's contract. An unknown split
 * history reaches here as an entry in `missingSignals`.
 */
export function recentReverseSplit(c: Candidate, now: number): SplitCheck {
  if (c.missingSignals.includes('splits')) return { status: 'unknown' };

  const cutoff = now - REVERSE_SPLIT_LOOKBACK_MONTHS * 30.44 * 24 * 60 * 60 * 1000;
  for (const s of c.splits) {
    if (s.factor >= 1) continue;
    const t = Date.parse(s.effectiveDate);
    if (Number.isNaN(t)) return { status: 'unknown' };
    if (t >= cutoff) return { status: 'found', event: s };
  }
  return { status: 'clean' };
}

/** Two or more reverse splits inside two years: drop permanently, not just today. */
export function isSerialDiluter(c: Candidate, now: number): boolean {
  const cutoff = now - REVERSE_SPLIT_LOOKBACK_MONTHS * 30.44 * 24 * 60 * 60 * 1000;
  return c.splits.filter((s) => s.factor < 1 && Date.parse(s.effectiveDate) >= cutoff).length >= 2;
}

// ---------------------------------------------------------------------------
// The trade cap, applied to history.
//
// This is the same rule as block #1, expressed over a list of completed trips.
// The app enforces it live; the test runs it over his real 62 trips and checks
// it reproduces +$424.10. If this function ever drifts from block #1, the test
// stops matching the real numbers, which is the point.
// ---------------------------------------------------------------------------

export interface CapResult {
  kept: RoundTrip[];
  dropped: RoundTrip[];
  keptPnl: number;
  droppedPnl: number;
}

export function applyTradeCap(trips: RoundTrip[], cap = MAX_TRADES_PER_NAME_PER_DAY): CapResult {
  const ordered = [...trips].sort((a, b) => a.entry.localeCompare(b.entry));
  const seen = new Map<string, number>();
  const kept: RoundTrip[] = [];
  const dropped: RoundTrip[] = [];

  for (const t of ordered) {
    const key = `${t.day}|${t.sym}`;
    const n = seen.get(key) ?? 0;
    if (n < cap) kept.push(t);
    else dropped.push(t);
    seen.set(key, n + 1);
  }

  return {
    kept,
    dropped,
    keptPnl: sum(kept),
    droppedPnl: sum(dropped),
  };
}

/** Trades that block #1 would have refused: the 4th and beyond in a name that day. */
export function overCapTrades(trips: RoundTrip[], cap = MAX_TRADES_PER_NAME_PER_DAY): RoundTrip[] {
  return applyTradeCap(trips, cap).dropped;
}

export function winRate(trips: RoundTrip[]): number {
  if (trips.length === 0) return 0;
  return (trips.filter((t) => t.usd_pnl > 0).length / trips.length) * 100;
}

export function sum(trips: RoundTrip[]): number {
  return trips.reduce((a, t) => a + t.usd_pnl, 0);
}
