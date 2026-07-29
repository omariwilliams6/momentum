/**
 * The Worker.
 *
 * Two entry points:
 *   fetch()     — the API and the dashboard
 *   scheduled() — the cron. This is the "fetches constantly on its own" part:
 *                 the app scans whether or not anyone is looking at it, and
 *                 the dashboard reads the last stored scan.
 *
 * Routes:
 *   GET  /                  the dashboard
 *   GET  /api/scan          the last stored scan (fast, no vendor calls)
 *   GET  /api/scan?fresh=1  force a live scan
 *   GET  /api/deep/:SYMBOL  the full dossier for one name
 *   GET  /api/health        which feeds are actually connected
 */

import { CONFIG, marketClock, type Env } from './config.ts';
import { Cache, k } from './cache.ts';
import { buildRegistry } from './providers/registry.ts';
import { runScan, type ScanResult } from './engine/scan.ts';
import { deepDive } from './engine/deepdive.ts';
import { DASHBOARD } from './ui.ts';

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (path === '/') return html(DASHBOARD);
      if (path === '/api/health') return json(await health(env));
      if (path === '/api/scan') return json(await scanRoute(env, ctx, url.searchParams.has('fresh')));
      if (path.startsWith('/api/deep/')) return json(await deepRoute(env, path.slice('/api/deep/'.length), url));
      return json({ error: 'not found' }, 404);
    } catch (e) {
      // Never return a bare 500 with no reason — a silent failure is exactly
      // the thing this app exists to not do.
      return json({ error: (e as Error).message, stack: (e as Error).stack }, 500);
    }
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const clock = marketClock();
    // Outside the hunting window the cron is pointless: nothing is trading and
    // every call burns a budget that is only 25 a day.
    if (clock.isWeekend || clock.session === 'closed') return;
    ctx.waitUntil(scanRoute(env, ctx, true).then(() => undefined));
  },
};

// --- routes ------------------------------------------------------------------

async function scanRoute(env: Env, ctx: ExecutionContext, fresh: boolean): Promise<ScanResult & { cached: boolean }> {
  const cache = new Cache(env.CACHE);
  const clock = marketClock();

  if (!fresh) {
    const last = await cache.get<ScanResult>(k.lastScan());
    if (last) return { ...last, cached: true };
  }

  const spent = (await cache.get<number>(k.avBudget(clock.etDate))) ?? 0;
  const reg = buildRegistry(env, spent);

  const result = await runScan(reg, cache, {
    etMinutes: clock.etMinutes,
    etDate: clock.etDate,
    now: Date.now(),
  });

  ctx.waitUntil(cache.put(k.lastScan(), result, 300));
  if (reg.av) ctx.waitUntil(cache.put(k.avBudget(clock.etDate), reg.av.callsSpent, 26 * 60 * 60));

  return { ...result, cached: false };
}

async function deepRoute(env: Env, symbol: string, url: URL) {
  const clean = symbol.toUpperCase().replace(/[^A-Z.\-]/g, '').slice(0, 8);
  if (!clean) return { error: 'no symbol given' };

  const cache = new Cache(env.CACHE);
  const clock = marketClock();
  const spent = (await cache.get<number>(k.avBudget(clock.etDate))) ?? 0;
  const reg = buildRegistry(env, spent);

  const dossier = await deepDive(clean, reg, cache, {
    etMinutes: clock.etMinutes,
    now: Date.now(),
    reasonGiven: url.searchParams.get('reason') === '1',
    plannedExitTime: url.searchParams.get('exit'),
  });

  if (reg.av) await cache.put(k.avBudget(clock.etDate), reg.av.callsSpent, 26 * 60 * 60);
  return { ...dossier, clock, avCallsLeft: reg.av?.callsLeft ?? 0 };
}

/**
 * The honesty endpoint. It reports which feeds are actually connected, so the
 * dashboard can say "6 of 8 signals" instead of pretending it has all eight.
 */
async function health(env: Env) {
  const clock = marketClock();
  const cache = new Cache(env.CACHE);
  const spent = (await cache.get<number>(k.avBudget(clock.etDate))) ?? 0;
  const reg = buildRegistry(env, spent);

  return {
    clock,
    feeds: {
      fmp: !!env.FMP_API_KEY,
      alphaVantage: !!env.ALPHAVANTAGE_API_KEY,
      liveQuote: env.FMP_LIVE_QUOTE === 'true' || !!env.QUOTE_API_KEY,
      social: !!env.SOCIAL_API_KEY,
      shortInterest: !!env.SHORT_INTEREST_API_KEY,
    },
    alphaVantage: { spentToday: spent, budget: CONFIG.alphaVantageDailyBudget, left: Math.max(0, CONFIG.alphaVantageDailyBudget - spent) },
    unavailable: reg.missing,
  };
}

// --- helpers -----------------------------------------------------------------

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function html(body: string): Response {
  return new Response(body, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}
