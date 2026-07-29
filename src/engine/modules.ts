/**
 * The eight signal modules.
 *
 * Each one judges a single dimension and says how strongly it fires, 0-100.
 * They never fetch. They never throw. When the data is not there they return
 * `unavailable` with a reason, and that reason reaches the screen.
 *
 * `social` and `shortInterest` are real modules with real thresholds already
 * written — they just have no feed. When one arrives, delete its entry from
 * NO_FEED, give it a weight in SIGNALS, and the logic below starts running.
 */

import type { Candidate } from './types.ts';
import {
  type SignalContext,
  type SignalId,
  type SignalModule,
  type SignalReading,
  SIGNAL_BY_ID,
  NO_FEED,
  unavailable,
} from './signals.ts';

const ok = (
  id: SignalId,
  strength: number,
  display: string,
  value: number | null,
  source: string,
): SignalReading => ({ id, state: 'ok', strength: clamp(strength), display, value, source });

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

// 0 — Live price -------------------------------------------------------------
// Not a ranking signal (weight 0); it is a gate. But it still reports, because
// "we have no live price" is the single most important thing the UI can say.
export const priceSignal: SignalModule = {
  meta: SIGNAL_BY_ID.price,
  read(c) {
    if (!c.quote) return unavailable('price', 'live price fetch failed this run');
    const q = c.quote;
    const label =
      q.stage === 'pre-market' ? 'Pre-market'
      : q.stage === 'open' ? 'Market open'
      : q.stage === 'after-hours' ? 'After hours'
      : 'At close';
    if (q.stage === 'closed') {
      return unavailable('price', `only a previous close ($${q.price.toFixed(4)}) — not a live price`);
    }
    return ok('price', 50, `$${q.price.toFixed(4)}  ${sign(q.changePct)}%  (${label})`, q.price, q.source);
  },
};

// 1 — Relative volume --------------------------------------------------------
// The primary filter. Volume is the one thing that cannot be faked by a
// press release: it is people actually turning up.
export const rvolSignal: SignalModule = {
  meta: SIGNAL_BY_ID.rvol,
  read(c) {
    if (c.rvol == null) return unavailable('rvol', 'volume or average volume missing');
    const r = c.rvol;
    // 3x is the floor, 5x is the target, 20x saturates.
    const strength = r < 3 ? (r / 3) * 25 : r >= 20 ? 100 : 25 + ((r - 3) / 17) * 75;
    const verdict = r < 3 ? 'noise' : r < 5 ? 'moving' : 'unusual';
    return ok('rvol', strength, `${r.toFixed(1)}x normal — ${verdict}`, r, 'fundamentals');
  },
};

// 2 — Float ------------------------------------------------------------------
// The bathtub. The same amount of buying moves a small float far further.
export const floatSignal: SignalModule = {
  meta: SIGNAL_BY_ID.float,
  read(c) {
    const f = c.fundamentals?.floatShares ?? null;
    if (f == null || f <= 0) return unavailable('float', 'float not reported for this ticker');
    const m = f / 1e6;
    const strength = m < 5 ? 100 : m < 20 ? 85 : m <= 50 ? 55 : m <= 100 ? 25 : 5;
    const shape = m < 20 ? 'bathtub' : m <= 50 ? 'workable' : 'swimming pool';
    return ok('float', strength, `${m.toFixed(1)}M shares — ${shape}`, f, 'fundamentals');
  },
};

// 3 — Catalyst quality -------------------------------------------------------
// Graded by us, not by a vendor's sentiment number. A sentiment score tells
// you the tone of the coverage; it does not tell you whether anything happened.
export const catalystSignal: SignalModule = {
  meta: SIGNAL_BY_ID.catalyst,
  read(c) {
    if (!c.catalyst) return unavailable('catalyst', 'news lookup failed this run');
    const g = c.catalyst.grade;
    if (g === 'none') {
      return ok('catalyst', 0, 'no catalyst found — this is the warning, not a gap', null, 'news');
    }
    const strength = g === 'strong' ? 100 : 25;
    const head = c.catalyst.headline ?? g;
    return ok('catalyst', strength, `${g.toUpperCase()} — ${head}`, null, 'news');
  },
};

// 4 — Dilution risk ----------------------------------------------------------
// Inverted: this signal scores high when the company is NOT selling shares.
export const dilutionSignal: SignalModule = {
  meta: SIGNAL_BY_ID.dilution,
  read(_c, ctx: SignalContext) {
    if (ctx.dilutionFilingInLast60Days == null) {
      return unavailable('dilution', 'SEC filings not checked this run');
    }
    return ctx.dilutionFilingInLast60Days
      ? ok('dilution', 0, 'filing inside 60 days — they can sell into this run', 1, 'filings')
      : ok('dilution', 100, 'no dilution filing in 60 days', 0, 'filings');
  },
};

// 5 — Social acceleration ----------------------------------------------------
// NO FEED YET. The logic is written and waiting.
//
// What matters is the second derivative, not the level: a name going from 4
// mentions an hour to 60 is the signal. A name sitting at a steady 5,000 is a
// crowd that already arrived.
export interface SocialReading {
  mentionsPerHour: number;
  /** Current rate divided by the trailing 24h baseline. */
  accelerationX: number;
}

export const socialSignal: SignalModule = {
  meta: SIGNAL_BY_ID.social,
  read(c) {
    const s = (c as Candidate & { social?: SocialReading }).social;
    if (!s) return unavailable('social', NO_FEED.social!, true);
    const a = s.accelerationX;
    const strength = a < 2 ? (a / 2) * 30 : a >= 15 ? 100 : 30 + ((a - 2) / 13) * 70;
    return ok('social', strength, `${a.toFixed(1)}x baseline chatter (${Math.round(s.mentionsPerHour)}/hr)`, a, 'social');
  },
};

// 6 — Short interest ---------------------------------------------------------
// NO FEED YET. The logic is written and waiting.
//
// Short interest is fuel, not fire. It does nothing on its own; combined with
// a small float and a real catalyst it is what turns a 20% day into a 200% one.
// Days-to-cover matters more than the raw percentage: it is how long the
// shorts would need to get out, which is how long they can be squeezed.
export interface ShortReading {
  /** Shares short as a percent of float. */
  pctOfFloat: number;
  /** Shares short divided by average daily volume. */
  daysToCover: number;
  /** Settlement date of the report — this data is always stale, say how stale. */
  asOf: string;
}

export const shortInterestSignal: SignalModule = {
  meta: SIGNAL_BY_ID.shortInterest,
  read(c) {
    const s = (c as Candidate & { shortInterest?: ShortReading }).shortInterest;
    if (!s) return unavailable('shortInterest', NO_FEED.shortInterest!, true);
    const pct = s.pctOfFloat;
    const dtc = s.daysToCover;
    // 20%+ of float is high, 30%+ is extreme. Days-to-cover above 3 is real fuel.
    const pctScore = pct >= 30 ? 100 : pct >= 20 ? 75 : pct >= 10 ? 45 : (pct / 10) * 45;
    const dtcScore = dtc >= 5 ? 100 : dtc >= 3 ? 70 : (dtc / 3) * 70;
    return ok(
      'shortInterest',
      pctScore * 0.6 + dtcScore * 0.4,
      `${pct.toFixed(1)}% of float short, ${dtc.toFixed(1)} days to cover (as of ${s.asOf})`,
      pct,
      'short-interest',
    );
  },
};

// 7 — The clock --------------------------------------------------------------
export const OPEN_ET = 9 * 60 + 30;
export const WINDOW_CLOSE_ET = 10 * 60 + 30;
export const DEAD_ZONE_START_ET = 11 * 60 + 30;
export const DEAD_ZONE_END_ET = 14 * 60;
export const CLOSE_ET = 16 * 60;

export const clockSignal: SignalModule = {
  meta: SIGNAL_BY_ID.clock,
  read(_c, ctx: SignalContext) {
    const m = ctx.etMinutes;
    let strength: number;
    let phase: string;
    if (m < OPEN_ET) { strength = 90; phase = 'pre-market — prime hunting window'; }
    else if (m <= WINDOW_CLOSE_ET) { strength = 100; phase = 'first hour — prime hunting window'; }
    else if (m < DEAD_ZONE_START_ET) { strength = 60; phase = 'still tradeable, thinning'; }
    else if (m < DEAD_ZONE_END_ET) { strength = 10; phase = 'DEAD ZONE — most retail losses happen here'; }
    else if (m <= CLOSE_ET) { strength = 50; phase = 'afternoon — waking back up'; }
    else { strength = 20; phase = 'after hours — this is a prep list, not a live one'; }
    return ok('clock', strength, `${fmt(m)} ET — ${phase}`, m, 'clock');
  },
};

// 8 — Sympathy plays ---------------------------------------------------------
// If the catalyst is sector-wide, the peer that has NOT moved yet is often the
// better entry: same tailwind, none of the crowd.
export const sympathySignal: SignalModule = {
  meta: SIGNAL_BY_ID.sympathy,
  read(_c, ctx: SignalContext) {
    if (ctx.movingPeers.length === 0 && ctx.quietPeers.length === 0) {
      return unavailable('sympathy', 'peer list unavailable for this ticker');
    }
    if (ctx.movingPeers.length === 0) {
      return ok('sympathy', 20, 'no peers moving — this looks company-specific', 0, 'peers');
    }
    const quiet = ctx.quietPeers.slice(0, 3);
    const display = quiet.length
      ? `${ctx.movingPeers.length} peers moving — not yet moved: ${quiet.join(', ')}`
      : `${ctx.movingPeers.length} peers moving — whole sector already run`;
    return ok('sympathy', quiet.length ? 90 : 40, display, ctx.movingPeers.length, 'peers');
  },
};

export const ALL_MODULES: SignalModule[] = [
  priceSignal,
  rvolSignal,
  floatSignal,
  catalystSignal,
  dilutionSignal,
  socialSignal,
  shortInterestSignal,
  clockSignal,
  sympathySignal,
];

export function readAll(c: Candidate, ctx: SignalContext): SignalReading[] {
  return ALL_MODULES.map((m) => {
    try {
      return m.read(c, ctx);
    } catch (e) {
      // A broken module must never take the scan down, and must never look clean.
      return unavailable(m.meta.id, `signal module errored: ${(e as Error).message}`);
    }
  });
}

function fmt(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function sign(n: number): string {
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;
}
