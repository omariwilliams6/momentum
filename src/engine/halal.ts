/**
 * The Sharia screen.
 *
 * This is a hard gate, not a score. A FAIL removes the name from the list
 * entirely — it is never shown with a warning next to it.
 *
 * Two halves, and both must pass:
 *
 *   1. What the business DOES — an alcohol company with a perfect balance
 *      sheet still fails. No ratio rescues a prohibited activity.
 *   2. What the balance sheet LOOKS LIKE — AAOIFI financial ratios, all
 *      measured against market cap.
 *
 * The AAOIFI thresholds:
 *   interest-bearing debt / market cap        < 30%
 *   cash + interest-bearing securities / mcap < 30%
 *   non-compliant income / total revenue      <  5%
 *
 * INCOMPLETE IS NOT A PASS. If a ratio cannot be computed the verdict carries
 * `incomplete: true`, and `evaluateBlocks` refuses to clear it. This is the
 * whole point: the failure mode of a screening tool is quietly passing
 * something it could not actually check.
 *
 * I am not a scholar and this is not a fatwa. It is instrumentation. Borderline
 * calls — anything returning REVIEW, and anything near a threshold — should be
 * cross-checked against Zoya or Musaffa and, where it matters, a qualified
 * scholar.
 */

import type { HalalResult } from './types.ts';

export const DEBT_LIMIT_PCT = 30;
export const LIQUID_LIMIT_PCT = 30;
export const NON_COMPLIANT_INCOME_LIMIT_PCT = 5;

/** How close to a threshold counts as "too close to call cleanly". */
const REVIEW_MARGIN_PCT = 3;

export interface HalalInput {
  symbol: string;
  marketCap: number | null;
  totalDebt: number | null;
  liquidAssets: number | null;
  /** Revenue over the trailing four quarters. */
  revenueTtm: number | null;
  /**
   * Revenue identified as coming from prohibited sources, if it can be
   * isolated. Usually null for a small cap — which is fine, because the
   * activity screen below is what catches those.
   */
  nonCompliantIncome: number | null;
  /** Sector, industry, company name and description — the activity screen's input. */
  sector: string | null;
  industry: string | null;
  companyName: string | null;
  description: string | null;
}

// --- the activity screen -----------------------------------------------------
//
// Matched against sector, industry, name and business description. Ordered so
// the most specific phrases win — "islamic banking" must not trip "banking".

interface ActivityRule { flag: string; terms: string[] }

const PROHIBITED: ActivityRule[] = [
  { flag: 'conventional banking / lending', terms: [
    'commercial bank', 'savings bank', 'consumer lending', 'mortgage lending',
    'payday', 'credit services', 'consumer finance', 'mortgage finance',
    'mortgage reit', 'banks—', 'banks -', 'credit union',
  ] },
  { flag: 'insurance (conventional)', terms: [
    'insurance—', 'insurance -', 'property & casualty insurance', 'life insurance',
    'reinsurance', 'insurance brokers',
  ] },
  { flag: 'alcohol', terms: ['brewer', 'brewery', 'distiller', 'winery', 'wines & spirits', 'beverages—brewers', 'alcoholic'] },
  { flag: 'tobacco / vaping', terms: ['tobacco', 'cigarette', 'vaping', 'e-cigarette', 'nicotine'] },
  { flag: 'gambling', terms: ['casino', 'gambling', 'igaming', 'sports betting', 'lottery', 'wagering', 'resorts & casinos'] },
  { flag: 'adult entertainment', terms: ['adult entertainment', 'pornograph'] },
  { flag: 'pork', terms: ['pork production', 'pork processing', 'ham and bacon'] },
  { flag: 'weapons / defence', terms: ['aerospace & defense', 'defense contractor', 'munitions', 'firearms', 'ammunition', 'weapons systems'] },
  { flag: 'interest-based capital markets', terms: ['interest income', 'loan portfolio', 'debt collection'] },
];

/** Things that look prohibited to a keyword match but are not. */
const EXEMPT = ['islamic bank', 'sharia', 'shariah', 'takaful', 'halal', 'sukuk'];

export function activityFlags(input: HalalInput): string[] {
  const hay = [input.sector, input.industry, input.companyName, input.description]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (!hay) return [];
  if (EXEMPT.some((e) => hay.includes(e))) return [];

  const flags: string[] = [];
  for (const rule of PROHIBITED) {
    if (rule.terms.some((t) => hay.includes(t))) flags.push(rule.flag);
  }
  return flags;
}

// --- the full screen ---------------------------------------------------------

export function screenHalal(input: HalalInput): HalalResult {
  const reasons: string[] = [];
  const flags = activityFlags(input);
  let incomplete = false;
  let worst: 'pass' | 'review' | 'fail' = 'pass';

  // Mutating `worst` from inside a closure defeats TS control-flow analysis
  // (it still thinks `worst` is 'pass' at the verdict line), so worsen
  // returns the new value and every call site reassigns.
  const worsen = (current: 'pass' | 'review' | 'fail', v: 'pass' | 'review' | 'fail') => {
    if (v === 'fail' || current === 'fail') return 'fail' as const;
    if (v === 'review' || current === 'review') return 'review' as const;
    return current;
  };

  // 1 — activity. No ratio rescues this.
  if (flags.length > 0) {
    worst = worsen(worst, 'fail');
    reasons.push(`business activity: ${flags.join(', ')}`);
  }

  // 2 — the ratios. All measured against market cap, per AAOIFI.
  const mcap = input.marketCap;
  if (mcap == null || mcap <= 0) {
    incomplete = true;
    reasons.push('market cap unavailable — the AAOIFI ratios cannot be computed');
  }

  const debtRatioPct = ratio(input.totalDebt, mcap);
  const liquidRatioPct = ratio(input.liquidAssets, mcap);
  const nonCompliantIncomePct = ratio(input.nonCompliantIncome, input.revenueTtm);

  if (debtRatioPct == null) {
    incomplete = true;
    reasons.push('total debt not reported — debt ratio unknown');
  } else {
    const v = check(debtRatioPct, DEBT_LIMIT_PCT);
    worst = worsen(worst, v);
    reasons.push(`debt/mcap ${debtRatioPct.toFixed(1)}% (limit ${DEBT_LIMIT_PCT}%)${suffix(v)}`);
  }

  if (liquidRatioPct == null) {
    incomplete = true;
    reasons.push('cash and short-term investments not reported — liquidity ratio unknown');
  } else {
    const v = check(liquidRatioPct, LIQUID_LIMIT_PCT);
    worst = worsen(worst, v);
    reasons.push(`liquid/mcap ${liquidRatioPct.toFixed(1)}% (limit ${LIQUID_LIMIT_PCT}%)${suffix(v)}`);
  }

  if (nonCompliantIncomePct == null) {
    // Very common for a pre-revenue small cap, and not automatically damning —
    // but it is still a gap, and gaps are reported.
    incomplete = true;
    reasons.push('non-compliant income could not be isolated from revenue');
  } else {
    const v = check(nonCompliantIncomePct, NON_COMPLIANT_INCOME_LIMIT_PCT);
    worst = worsen(worst, v);
    reasons.push(
      `non-compliant income ${nonCompliantIncomePct.toFixed(1)}% of revenue (limit ${NON_COMPLIANT_INCOME_LIMIT_PCT}%)${suffix(v)}`,
    );
  }

  // A clean-looking screen built on missing numbers is the dangerous case.
  // It never reports 'pass'.
  const verdict = worst === 'fail' ? 'fail' : incomplete ? 'review' : worst;

  return {
    verdict,
    debtRatioPct,
    liquidRatioPct,
    nonCompliantIncomePct,
    activityFlags: flags,
    reasons,
    incomplete,
  };
}

function ratio(part: number | null, whole: number | null): number | null {
  if (part == null || whole == null || whole <= 0) return null;
  return (part / whole) * 100;
}

function check(value: number, limit: number): 'pass' | 'review' | 'fail' {
  if (value > limit) return 'fail';
  if (value > limit - REVIEW_MARGIN_PCT) return 'review';
  return 'pass';
}

function suffix(v: 'pass' | 'review' | 'fail'): string {
  return v === 'fail' ? ' — FAIL' : v === 'review' ? ' — borderline, verify' : '';
}
