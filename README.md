# Momentum

A hunting instrument for high-momentum NASDAQ/NYSE names. It scans on its own
schedule, ranks what it finds, and will research any single name in depth.

It is not a bot and it does not place orders. It is a set of eyes that never
gets bored, plus a set of rules that never gets excited.

**Not financial advice.** Halal readings here are instrumentation, not a fatwa.
Cross-check anything borderline against Zoya or Musaffa, and where it matters,
a qualified scholar.

---

## The one idea

Most scanners fail by being confidently wrong. This one is built so it cannot
be: **every signal reports on every run, and a signal with no data says so.**
There is no code path where a missing feed quietly becomes a zero.

That is why the app ships blocked. Without a real-time quote feed, the price it
has is yesterday's close, so it labels it a close, so block #5 fires and nothing
gets greenlit. That is the system working. A dashboard showing yesterday's price
in green is worse than no dashboard.

---

## The eight signals

| # | Signal | Feed | Status |
|---|---|---|---|
| 0 | Live price | — | **needs a real-time feed** |
| 1 | Relative volume | FMP | ready |
| 2 | Float | FMP | ready |
| 3 | Catalyst quality | Alpha Vantage `NEWS_SENTIMENT` | ready |
| 4 | Dilution risk | SEC filings | **not wired** |
| 5 | Social acceleration | — | **slot open** |
| 6 | Short interest | — | **slot open** |
| 7 | The clock | local | ready |
| 8 | Sympathy plays | FMP peers | ready |

Signals 5 and 6 are fully written — thresholds, scoring curves, display strings,
unit tests. They just have nothing to read. Plugging one in is:

1. a provider file in `src/providers/`
2. delete its line from `NO_FEED` in `src/engine/signals.ts`
3. give it a weight in `SIGNALS`

Nothing else changes. The tests in `test/signals.test.ts` already specify the
shape a feed has to expose:

- **social** must give an *acceleration ratio* (current rate ÷ 24h baseline),
  not a raw mention count. 4 mentions/hr going to 60 is the signal; a steady
  5,000 is a crowd that already arrived.
- **short interest** must give percent-of-float, days-to-cover, and a
  settlement date. The date is not optional — this data is always stale and the
  UI has to say how stale.

---

## Setup

### 1. Keys

```bash
cp .dev.vars.example .dev.vars
```

Then fill in two free keys:

- **FMP** — https://site.financialmodelingprep.com/developer/docs
  Movers, float, volume, market cap, sector, peers.
- **Alpha Vantage** — https://www.alphavantage.co/support/#api-key
  Splits, news, balance sheet, income statement.
  **25 calls per DAY.** Not per minute. That single number is the reason the
  cache TTLs are what they are and the reason the deep dive runs on one ticker
  at a time rather than the whole list.

`.dev.vars` is gitignored. Keep it that way. In production these are secrets,
never `wrangler.toml`:

```bash
npx wrangler secret put FMP_API_KEY
npx wrangler secret put ALPHAVANTAGE_API_KEY
```

### 2. Storage

```bash
npm install
npx wrangler kv namespace create CACHE     # paste the id into wrangler.toml
npx wrangler d1 execute trade-journal --remote --file=schema.sql
```

### 3. Run

```bash
npm run dev       # http://localhost:8787
npm test          # 66 tests, no network
npm run deploy
```

---

## Routes

| Route | What it does |
|---|---|
| `/` | the dashboard |
| `/api/scan` | last stored scan — fast, spends nothing |
| `/api/scan?fresh=1` | forces a live scan |
| `/api/deep/SYMBOL` | full dossier on one name |
| `/api/health` | which feeds are actually connected, and Alpha Vantage budget left |

Start at `/api/health`. It tells you exactly what the app can and cannot see.

The cron in `wrangler.toml` runs every 5 minutes on weekdays. The scheduled
handler exits immediately outside US market hours, so nights and weekends cost
nothing.

---

## How it is put together

```
src/
  config.ts              Env, tuning constants, and the ONLY clock in the app
  cache.ts               two-layer cache — a rationing device, not an optimisation
  index.ts               the Worker: routes + cron
  ui.ts                  the dashboard, one inlined file
  providers/
    types.ts             the adapter contracts. The engine imports no vendor code.
    registry.ts          the one place that knows which vendor backs which signal
    fmp.ts               movers, float, volume, peers
    alphavantage.ts      splits, news, balance sheet — with the 25/day budget
  engine/
    types.ts             domain types
    signals.ts           the eight-signal registry — the spine
    modules.ts           nine pure judges, one per signal. Never fetch, never throw.
    scan.ts              stage one: wide, cheap, throws almost everything away
    deepdive.ts          stage two: one name, everything findable
    halal.ts             AAOIFI screen — activity gate + three ratios
    rules.ts             the six hard blocks
    score.ts             the 100-point rubric
```

Everything downstream of `config.ts` takes the time as an argument rather than
reading a clock, which is why the whole engine is testable with no mocking.

---

## The six hard blocks

These are not weighed against a good setup. A blocked trade with a 90-point
score is still a blocked trade. Each one came out of 62 real round trips.

1. **Trade cap** — 3 per name per day. Trade #4+ was 33 trades, 15.2% win, −$485.
2. **No re-entry after a loss in the same name, same day** — 39 trades, 23% win, −$243.
3. **Halal fail** — and an *incomplete* screen is not a pass.
4. **Reverse split inside 24 months** — and *unknown* split history blocks too.
5. **No live price** — a previous close is not a price.
6. **No written reason** — one sentence on why it is moving, before entry.

`test/rules.test.ts` runs these over the real trip history and asserts the
cap turns −$60.92 into +$424.10. If a rule change breaks those numbers, the
change is wrong.

---

## Known gaps, stated plainly

- **No real-time price.** FMP's free profile endpoint returns the previous
  close. On 27 Jul 2026 it showed MTNB at $0.2414 while the broker showed
  $0.3662 (+51.7%). Until a real-time feed is wired, nothing can be greenlit.
- **Dilution filings are not wired.** Signal 4 reports `UNAVAILABLE — SEC
  filings not checked this run`, which is honest, but it is the highest-value
  gap left.
- **No social feed, no short-interest feed.** Slots open.
- **Non-compliant income cannot be isolated** from most small-cap filings, so
  the halal screen usually returns REVIEW rather than PASS. That is the correct
  answer, not a bug — but it means the activity screen is doing most of the work.
