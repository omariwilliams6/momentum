/**
 * THE DEEP DIVE — stage two.
 *
 * One ticker, everything we can find out about it. Expensive on purpose: it
 * spends Alpha Vantage calls, and there are only 25 a day, so it never runs
 * over a whole scan — only over a name you have chosen to look at.
 *
 * The scan asks "is anything moving?". The deep dive asks the questions that
 * actually stop losses:
 *
 *   Did they reverse split?            — is this move even real
 *   Why is it moving?                  — catalyst, graded
 *   Are they selling shares into it?   — dilution
 *   Can they survive?                  — cash, burn, runway, deficit
 *   Is it halal?                       — hard gate
 *
 * Anything it could not establish lands in `missingSignals`, which the rules
 * engine reads. An unanswered question blocks. It does not get benefit of the
 * doubt.
 */

import { CONFIG } from '../config.ts';
import { Cache, k } from '../cache.ts';
import type { Registry } from '../providers/registry.ts';
import { screenHalal } from './halal.ts';
import { buildPanel, type SignalContext, type SignalPanel } from './signals.ts';
import { readAll } from './modules.ts';
import { evaluateBlocks, isSerialDiluter, type Block } from './rules.ts';
import { score, type ScoreResult } from './score.ts';
import type { Candidate, Fundamentals, Quote, SplitEvent } from './types.ts';

export interface Survival {
  /** Cash + short-term investments, most recent quarter. */
  cash: number | null;
  /** Quarterly net loss expressed as a positive burn number. */
  quarterlyBurn: number | null;
  /** Months of cash left at the current burn. Under 12 is why they dilute. */
  runwayMonths: number | null;
  /** Lifetime accumulated deficit. A large one means they have always raised. */
  accumulatedDeficit: number | null;
  asOf: string | null;
  notes: string[];
}

export interface Dossier {
  symbol: string;
  candidate: Candidate;
  panel: SignalPanel;
  blocks: Block[];
  scoreResult: ScoreResult;
  survival: Survival;
  serialDiluter: boolean;
  peers: { symbol: string; moving: boolean }[];
  /** Everything we tried and could not get, printed verbatim. */
  gaps: string[];
  fetchedAt: number;
}

export interface DeepDiveOptions {
  etMinutes: number;
  now: number;
  /** Trades already completed in this name today, for blocks 1 and 2. */
  tradesTodayInName?: { pnl: number }[];
  /** Has he written the one sentence on why it is moving? */
  reasonGiven?: boolean;
  /** A committed clock time for the exit. Worth 15 points and most of the edge. */
  plannedExitTime?: string | null;
}

export async function deepDive(
  symbol: string,
  reg: Registry,
  cache: Cache,
  opts: DeepDiveOptions,
): Promise<Dossier> {
  const sym = symbol.toUpperCase();
  const gaps: string[] = [];
  const missingSignals: string[] = [];

  // --- price and structure -------------------------------------------------
  let quote: Quote | null = null;
  let fundamentals: Fundamentals | null = null;

  if (reg.quote && reg.fmp) {
    const [q, f] = await Promise.all([
      cache.cached(k.quote(sym), CONFIG.ttl.quote, () => reg.quote!.getQuote(sym)),
      cache.cached(k.fundamentals(sym), CONFIG.ttl.fundamentals, () => reg.fmp!.getFundamentals(sym)),
    ]);
    if (q.ok) quote = q.value; else { gaps.push(`price: ${q.reason}`); missingSignals.push('price'); }
    if (f.ok) fundamentals = f.value; else { gaps.push(`fundamentals: ${f.reason}`); missingSignals.push('fundamentals'); }
  } else {
    gaps.push('price and fundamentals: FMP_API_KEY not set');
    missingSignals.push('price', 'fundamentals');
  }

  // --- splits — run this first on any big move -----------------------------
  let splits: SplitEvent[] = [];
  if (reg.splits) {
    const s = await cache.cached(k.splits(sym), CONFIG.ttl.splits, () => reg.splits!.getSplits(sym));
    if (s.ok) splits = s.value;
    else {
      // Unknown is not clean. This lands in missingSignals and block #4 fires.
      gaps.push(`split history: ${s.reason}`);
      missingSignals.push('splits');
    }
  } else {
    gaps.push('split history: ALPHAVANTAGE_API_KEY not set');
    missingSignals.push('splits');
  }

  // --- catalyst ------------------------------------------------------------
  let catalyst: Candidate['catalyst'] = null;
  if (reg.catalyst) {
    const c = await cache.cached(k.catalyst(sym), CONFIG.ttl.catalyst, () => reg.catalyst!.getCatalyst(sym));
    if (c.ok) catalyst = c.value;
    else { gaps.push(`catalyst: ${c.reason}`); missingSignals.push('catalyst'); }
  } else {
    gaps.push('catalyst: ALPHAVANTAGE_API_KEY not set');
    missingSignals.push('catalyst');
  }

  // --- financials, survival and halal --------------------------------------
  const survival: Survival = {
    cash: null, quarterlyBurn: null, runwayMonths: null,
    accumulatedDeficit: null, asOf: null, notes: [],
  };

  let halal: Candidate['halal'] = null;
  if (reg.av) {
    const fin = await cache.cached(k.financials(sym), CONFIG.ttl.balanceSheet, () => reg.av!.getFinancials(sym));
    if (fin.ok) {
      const v = fin.value;
      survival.cash = v.liquidAssets;
      survival.accumulatedDeficit = v.retainedEarnings;
      survival.asOf = v.fiscalDateEnding;

      // Burn = the quarterly net loss, made positive. Crude, and honest about
      // being crude: it is the number that tells you whether the next raise is
      // months away or weeks away.
      if (v.netIncome != null && v.netIncome < 0) {
        survival.quarterlyBurn = Math.abs(v.netIncome) / 4;
        if (survival.cash != null && survival.quarterlyBurn > 0) {
          survival.runwayMonths = (survival.cash / survival.quarterlyBurn) * 3;
          if (survival.runwayMonths < 12) {
            survival.notes.push(
              `${survival.runwayMonths.toFixed(0)} months of cash left — under a year is why companies dilute into a spike`,
            );
          }
        }
      } else if (v.netIncome != null) {
        survival.notes.push('profitable over the trailing four quarters — no burn to measure');
      } else {
        survival.notes.push('net income not reported — runway could not be computed');
        gaps.push('survival: net income missing, runway unknown');
      }

      halal = screenHalal({
        symbol: sym,
        marketCap: fundamentals?.marketCap ?? null,
        totalDebt: v.totalDebt,
        liquidAssets: v.liquidAssets,
        revenueTtm: v.totalRevenue,
        nonCompliantIncome: null,
        sector: fundamentals?.sector ?? null,
        industry: fundamentals?.industry ?? null,
        companyName: fundamentals?.companyName ?? null,
        description: null,
      });
    } else {
      gaps.push(`financials: ${fin.reason}`);
      missingSignals.push('financials', 'halal');
      survival.notes.push('balance sheet unavailable this run');
    }
  } else {
    gaps.push('financials and halal screen: ALPHAVANTAGE_API_KEY not set');
    missingSignals.push('financials', 'halal');
  }

  // --- peers, for the sympathy read ----------------------------------------
  const peers: { symbol: string; moving: boolean }[] = [];
  if (reg.fmp) {
    const p = await cache.cached(k.peers(sym), CONFIG.ttl.fundamentals, () => reg.fmp!.getPeers(sym));
    if (p.ok) {
      for (const peer of p.value.slice(0, 6)) {
        const pq = await cache.cached(k.quote(peer), CONFIG.ttl.quote, () => reg.quote!.getQuote(peer));
        peers.push({ symbol: peer, moving: pq.ok ? Math.abs(pq.value.changePct) >= 5 : false });
      }
    } else {
      gaps.push(`peers: ${p.reason}`);
    }
  }

  // --- assemble ------------------------------------------------------------
  const rvol = fundamentals && quote?.volume != null && fundamentals.averageVolume
    ? quote.volume / fundamentals.averageVolume
    : null;

  const candidate: Candidate = {
    symbol: sym, quote, fundamentals, splits, catalyst, halal, rvol,
    missingSignals,
  };

  const ctx: SignalContext = {
    etMinutes: opts.etMinutes,
    // Filings are not wired yet. `null` means "not checked", which reads as
    // UNAVAILABLE rather than as "clean" — the difference that matters.
    dilutionFilingInLast60Days: null,
    movingPeers: peers.filter((p) => p.moving).map((p) => p.symbol),
    quietPeers: peers.filter((p) => !p.moving).map((p) => p.symbol),
  };

  const panel = buildPanel(sym, readAll(candidate, ctx));

  const blocks = evaluateBlocks({
    candidate,
    tradesTodayInName: opts.tradesTodayInName ?? [],
    reasonGiven: opts.reasonGiven ?? false,
    now: opts.now,
  });

  const scoreResult = score({
    candidate,
    plannedExitTime: opts.plannedExitTime ?? null,
    dilutionFilingInLast60Days: null,
    etMinutesNow: opts.etMinutes,
  });

  return {
    symbol: sym,
    candidate,
    panel,
    blocks,
    scoreResult,
    survival,
    serialDiluter: isSerialDiluter(candidate, opts.now),
    peers,
    gaps,
    fetchedAt: opts.now,
  };
}
