/**
 * The eight signals, as one pluggable registry.
 *
 * This is the spine of the app. Each signal is an independent module that
 * either produces a reading or reports why it could not. Nothing is silently
 * absent — a signal with no source shows up in the UI as UNAVAILABLE with the
 * reason, every single run.
 *
 * Signals 5 (social acceleration) and 6 (short interest) have no feed yet.
 * They are declared here anyway, wired into the pipeline, and returning
 * `unavailable`. When a provider is found, it is one file in src/providers/
 * and one line in the registry below — no other code changes.
 */

import type { Candidate } from './types.ts';

export type SignalId =
  | 'price'          // 0 — live price with an as-of label
  | 'rvol'           // 1 — relative volume
  | 'float'          // 2 — float / share structure
  | 'catalyst'       // 3 — catalyst quality
  | 'dilution'       // 4 — dilution risk
  | 'social'         // 5 — social acceleration      (no feed yet)
  | 'shortInterest'  // 6 — short interest           (no feed yet)
  | 'clock'          // 7 — time of day
  | 'sympathy';      // 8 — sympathy plays

export interface SignalMeta {
  id: SignalId;
  /** Signal number as used throughout the project. */
  n: number;
  label: string;
  /** Why it matters, in one line. Rendered as the tooltip. */
  why: string;
  /** Weight in the composite ranking. Signals with no feed weigh 0 until wired. */
  weight: number;
}

export const SIGNALS: SignalMeta[] = [
  { id: 'price',         n: 0, label: 'Live price',           why: 'A close is yesterday\'s newspaper. Every price carries its as-of label.', weight: 0 },
  { id: 'rvol',          n: 1, label: 'Relative volume',      why: 'The primary filter. Under 3x normal is noise, not a mover.',             weight: 30 },
  { id: 'float',         n: 2, label: 'Float',                why: 'The bathtub effect — small water, big splash. Under 20M shares.',        weight: 20 },
  { id: 'catalyst',      n: 3, label: 'Catalyst quality',     why: 'A move with no findable reason is a warning, not a mystery.',            weight: 25 },
  { id: 'dilution',      n: 4, label: 'Dilution risk',        why: 'The small-cap killer. A shelf filing means they can sell into the run.', weight: 25 },
  { id: 'social',        n: 5, label: 'Social acceleration',  why: 'Retail attention arriving before the price does.',                       weight: 0 },
  { id: 'shortInterest', n: 6, label: 'Short interest',       why: 'Fuel. High short interest on a low float is what makes a squeeze.',      weight: 0 },
  { id: 'clock',         n: 7, label: 'The clock',            why: 'Pre-market to 10:30 ET is the hunting window. 11:30-2 is the dead zone.', weight: 10 },
  { id: 'sympathy',      n: 8, label: 'Sympathy plays',       why: 'If the catalyst is sector-wide, the peer that has not moved is the entry.', weight: 10 },
];

export const SIGNAL_BY_ID: Record<SignalId, SignalMeta> = Object.fromEntries(
  SIGNALS.map((s) => [s.id, s]),
) as Record<SignalId, SignalMeta>;

/** A signal's reading for one ticker. */
export type SignalReading =
  | {
      id: SignalId;
      state: 'ok';
      /** 0-100. How strongly this signal fires for this name. */
      strength: number;
      /** One line, shown in the UI. */
      display: string;
      /** The raw number, for sorting and charts. */
      value: number | null;
      source: string;
    }
  | {
      id: SignalId;
      state: 'unavailable';
      /** Always shown. Never swallowed. */
      reason: string;
      /** True when there is simply no provider wired for this signal yet. */
      noFeed: boolean;
    };

export function unavailable(id: SignalId, reason: string, noFeed = false): SignalReading {
  return { id, state: 'unavailable', reason, noFeed };
}

/**
 * Signals with no provider wired. These return `unavailable` on every run and
 * the UI prints them under "SIGNALS UNAVAILABLE THIS RUN". Removing a name
 * from this list is the whole job of plugging a new feed in.
 */
export const NO_FEED: Partial<Record<SignalId, string>> = {
  social: 'no social feed connected — LunarCrush needs a paid plan',
  shortInterest: 'no short-interest feed connected',
};

/**
 * A signal module. `read` gets everything already gathered about the name and
 * returns its own reading. Deliberately synchronous over an assembled
 * Candidate: fetching happens in the providers layer, judging happens here.
 */
export interface SignalModule {
  meta: SignalMeta;
  read(c: Candidate, ctx: SignalContext): SignalReading;
}

export interface SignalContext {
  /** Minutes since midnight, US Eastern. Passed in, never read from the clock. */
  etMinutes: number;
  /** Any S-1/S-3/424B3/424B5/placement/warrant filing inside 60 days, or null if unchecked. */
  dilutionFilingInLast60Days: boolean | null;
  /** Peers of this name that are also moving today, for the sympathy read. */
  movingPeers: string[];
  /** Peers that have NOT moved yet — often the better entry. */
  quietPeers: string[];
}

/** The composite. Only signals that actually reported contribute. */
export interface SignalPanel {
  symbol: string;
  readings: SignalReading[];
  /** Weighted 0-100 over the signals that reported. */
  compositeScore: number;
  /** Of the total possible weight, how much did we actually get data for. */
  coveragePct: number;
  /** Rendered verbatim under the shortlist, every run. */
  unavailable: { label: string; reason: string }[];
}

export function buildPanel(symbol: string, readings: SignalReading[]): SignalPanel {
  let got = 0;
  let possible = 0;
  let earned = 0;

  for (const r of readings) {
    const w = SIGNAL_BY_ID[r.id].weight;
    possible += w;
    if (r.state === 'ok') {
      got += w;
      earned += (r.strength / 100) * w;
    }
  }

  return {
    symbol,
    readings,
    // Scored against what we actually measured, so a missing feed does not
    // quietly drag a good name down — it shows as reduced coverage instead.
    compositeScore: got > 0 ? Math.round((earned / got) * 100) : 0,
    coveragePct: possible > 0 ? Math.round((got / possible) * 100) : 0,
    unavailable: readings
      .filter((r): r is Extract<SignalReading, { state: 'unavailable' }> => r.state === 'unavailable')
      .map((r) => ({ label: SIGNAL_BY_ID[r.id].label, reason: r.reason })),
  };
}
