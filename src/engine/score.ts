/**
 * The 100-point rubric.
 *
 * Only reached when `evaluateBlocks` returns empty. A score is not a buy
 * signal — it is a measure of how closely this setup resembles the handful of
 * trades that actually made him money.
 *
 * The 15 points for a written exit time are not padding. Held under 5 minutes:
 * 32 trades, 3% win, -$628. Held over 2 hours: 5 trades, 60% win, +$727.
 * That single line is the difference between those two buckets.
 */

import type { Candidate } from './types.ts';

export interface ScoreInput {
  candidate: Candidate;
  /** A clock time he has committed to before entry, e.g. "16:00 UK". Not a feeling. */
  plannedExitTime: string | null;
  /** Any S-1/S-3/424B3/424B5/placement/warrant filing inside 60 days. */
  dilutionFilingInLast60Days: boolean | null;
  /** Minutes since midnight, US Eastern. */
  etMinutesNow: number;
}

export interface ScoreLine {
  label: string;
  points: number;
  max: number;
  note: string;
}

export interface ScoreResult {
  total: number;
  lines: ScoreLine[];
  /** 75+ tradeable, 50-74 reduced size, under 50 pass. */
  read: 'tradeable' | 'reduced-size' | 'pass';
  /** Signals that could not be scored because the data was missing. */
  unscored: string[];
}

export const ENTRY_WINDOW_CLOSES_ET = 10 * 60 + 30; // 10:30 ET

export function score(input: ScoreInput): ScoreResult {
  const { candidate: c } = input;
  const lines: ScoreLine[] = [];
  const unscored: string[] = [];

  // 25 — relative volume. The primary filter. Under 3x is noise, not a mover.
  if (c.rvol == null) {
    unscored.push('relative volume');
    lines.push({ label: 'Relative volume', points: 0, max: 25, note: 'no volume data this run' });
  } else if (c.rvol >= 5) {
    lines.push({ label: 'Relative volume', points: 25, max: 25, note: `${c.rvol.toFixed(1)}x normal` });
  } else if (c.rvol >= 3) {
    lines.push({ label: 'Relative volume', points: 15, max: 25, note: `${c.rvol.toFixed(1)}x normal` });
  } else {
    lines.push({ label: 'Relative volume', points: 0, max: 25, note: `${c.rvol.toFixed(1)}x — under 3x is noise` });
  }

  // 20 — catalyst quality. Graded by us, not by a vendor sentiment score.
  const grade = c.catalyst?.grade;
  if (grade === 'strong') {
    lines.push({ label: 'Catalyst', points: 20, max: 20, note: c.catalyst?.headline ?? 'strong' });
  } else if (grade === 'weak') {
    lines.push({ label: 'Catalyst', points: 5, max: 20, note: 'weak — pivots and MOUs fade same-day' });
  } else {
    lines.push({ label: 'Catalyst', points: 0, max: 20, note: 'none found (block 6 fires)' });
  }

  // 15 — float. The bathtub effect.
  const f = c.fundamentals?.floatShares ?? null;
  if (f == null) {
    unscored.push('float');
    lines.push({ label: 'Float', points: 0, max: 15, note: 'no float data this run' });
  } else if (f < 20e6) {
    lines.push({ label: 'Float', points: 15, max: 15, note: `${(f / 1e6).toFixed(1)}M — bathtub` });
  } else if (f <= 50e6) {
    lines.push({ label: 'Float', points: 8, max: 15, note: `${(f / 1e6).toFixed(1)}M — workable` });
  } else if (f <= 100e6) {
    lines.push({ label: 'Float', points: 4, max: 15, note: `${(f / 1e6).toFixed(1)}M — needs a bigger reason` });
  } else {
    lines.push({ label: 'Float', points: 0, max: 15, note: `${(f / 1e6).toFixed(1)}M — swimming pool` });
  }

  // 15 — dilution. The small-cap killer.
  if (input.dilutionFilingInLast60Days == null) {
    unscored.push('dilution filings');
    lines.push({ label: 'Dilution', points: 0, max: 15, note: 'filings not checked this run' });
  } else if (input.dilutionFilingInLast60Days) {
    lines.push({ label: 'Dilution', points: 0, max: 15, note: 'filing inside 60 days — they are selling' });
  } else {
    lines.push({ label: 'Dilution', points: 15, max: 15, note: 'no filing in 60 days' });
  }

  // 15 — the exit time. The whole ballgame.
  const hasExit = !!input.plannedExitTime && input.plannedExitTime.trim().length > 0;
  lines.push({
    label: 'Exit time written',
    points: hasExit ? 15 : 0,
    max: 15,
    note: hasExit ? input.plannedExitTime!.trim() : 'not named — no plan, no trade',
  });

  // 10 — the clock.
  const early = input.etMinutesNow <= ENTRY_WINDOW_CLOSES_ET;
  lines.push({
    label: 'Clock',
    points: early ? 10 : 0,
    max: 10,
    note: early ? `${fmtEt(input.etMinutesNow)} ET — hunting window` : `${fmtEt(input.etMinutesNow)} ET — past 10:30`,
  });

  const total = lines.reduce((a, l) => a + l.points, 0);
  return {
    total,
    lines,
    read: total >= 75 ? 'tradeable' : total >= 50 ? 'reduced-size' : 'pass',
    unscored,
  };
}

function fmtEt(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
