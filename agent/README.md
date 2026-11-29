# Trade Sprite Agent

Node.js paper-trading agent for the Fly.io Hacksgiving 2026 entry.
**PICK-ONE universe — exactly 5 symbols:** TSLA (Tesla, car), NVDA
(Nvidia, AI chips), **ANT (Anthropic, the Claude maker)**, GLD (SPDR Gold
Shares, gold), AAPL (Apple, Muse's pick). Every cycle the agent scores
all 5 on the same rule and trades **at most one** — the best opportunity.
BTC-USD and MSFT are **not** traded by the agent any more (BTC stays on
the dashboard chart for viewing only). No Indian stocks. Paper trades
only — no real money, no brokerage, no real orders.

**ANT is public — verified by web search 29 Nov 2026:** Anthropic IPO
priced **$83** on 18 Nov 2026, trading on Nasdaq as **ANT** from 19 Nov
2026, closed its first day at **$97.17 (+17%)**, largest IPO ever
($81.3B).

The dashboard is the Next.js app in the parent folder; this agent is the
worker that decides trades and posts them to the dashboard's API so anyone
can watch it work live at https://trade-sprite.fly.dev/.

## Strategy

Simple, explainable mean-reversion, scored across all 5 symbols once
per cycle. **At most 1 trade per cycle — the PICK.**

| Step | Rule |
| --- | --- |
| 1. SELL first | A holding up **≥ 3%** vs avg cost qualifies; the **biggest gain** wins. A qualifying SELL beats any BUY (exit first, free the cash). |
| 2. BUY | A symbol down **≥ 2%** vs prev close qualifies; the **biggest dip** wins (first affordable one if the top pick costs more than the wallet). |
| 3. Nothing qualifies | **No trade.** The ranking is logged: best BUY dip and best SELL gain, both under threshold. |

Every `analyze_stock` entry logs the full ranking (all 5 dips and all 5
gains), and every trade reason names the pick and why it beat the other
4 (e.g. *"picked TSLA — biggest dip −2.4% of the 5; NVDA −1.1%, ANT
−0.8%, GLD +0.3%, AAPL −1.5%"*).

| Rule | Condition | Size |
| --- | --- | --- |
| BUY | price down **≥ 2%** vs previous close | **ALL available cash** — `floor(cash / price)` |
| SELL | holding up **≥ 3%** vs average cost | **entire holding** (all-out) |

**Full buying power — no per-trade cap.** The old `$5,000/trade`
`MAX_TRADE_USD` cap was removed at the user's request ("give the agent
its own power to purchase as much as it can"). A BUY now uses the whole
virtual cash balance, and a SELL exits the whole position. This is
**all-in / all-out**.

**Quantity precision:** all 5 symbols trade in **whole shares**; sizing
is floored, never rounded up, so the agent can never spend more than
the cash on hand. (The BTC fractional-qty helpers remain in the code
but are unused for this universe.)

**Consequence, stated plainly:** one dip buy can use the *whole* $1,000
wallet, leaving nothing for other symbols until that position is sold.
If cash is $0, no BUY can fire — that is logged plainly ("cannot afford
even the minimum qty"). The agent holds one position at a time in
practice, and a single bad all-in buy can draw the whole portfolio down
until the 3% take-profit (or a later dip buy — impossible with no cash)
exits it.

Safety guards that remain: never spends cash it doesn't have, never
goes negative, never sells shares it doesn't hold, never trades a symbol
outside the list above, at most 1 trade per cycle.

## Price honesty — read this first

The US market is **closed on Sunday 29 Nov 2026** and opens Monday ~8pm
IST, *after* the 1:29pm IST Monday submission deadline. A live-market
demo in stocks before the deadline is therefore impossible, and this
agent never pretends otherwise — all 5 symbols are Friday-close replays
on a Sunday. (Bitcoin used to be the live exception, but BTC is no
longer in the agent's trading universe.)

- **Primary source: Yahoo Finance chart API** — no key needed. While the
  stock market is closed it returns the last close (Friday 27 Nov 2026),
  and every stock trade reason says so: e.g. *"Yahoo Finance —
  2026-11-27 close, market closed (replay, NOT live)"*. All 5 symbols
  are US-listed stocks/ETF, so all 5 are Friday-close replays on a
  Sunday — none is labelled live.
- **Prev-close fix (all symbols):** the agent takes the prev close
  from the previous completed daily candle (`closes[-2]`), because
  Yahoo's `meta.chartPreviousClose` was found inconsistent with the
  candles — e.g. AAPL meta $349.21 vs the 25 Nov candle close $355.58,
  and ANT meta $97.17 is the 19 Nov IPO-day close, not the previous
  trading day. It falls back to meta only when fewer than 2 candles
  exist. For ANT (listed 19 Nov 2026) the 5-day range holds just 5
  candles; if no usable quote exists, ANT is skipped that cycle with a
  logged reason — never invented. (The earlier BTC-only version of this
  fix used the same candle rule for the same reason: Yahoo meta was the
  first candle of the range, 4 days stale.)
- **If `FINNHUB_API_KEY` is set**, Finnhub is tried first, Yahoo second.
  Note: Finnhub's free quote endpoint uses exchange-prefixed crypto
  symbols (e.g. `BINANCE:BTCUSDT`), so plain `BTC-USD` may not resolve
  there — the agent falls back to Yahoo for BTC, which is the primary
  BTC source anyway.
- **If both live sources fail**, the agent falls back to the dashboard's
  last-known prevClose with a tiny deterministic replay drift (≤ 0.2%),
  labelled *"Replay of last close (Yahoo/Finnhub unreachable)"*. It still
  never calls that price live.
- **If even that fails, the agent makes no trade that cycle.** A price is
  never invented and called live.

### Verified 29 Nov 2026 (local test)

- BTC-USD live on Yahoo: **$58,360.20**, prev close **$59,321.42**
  (28 Nov), **−1.6%** — live, not a replay. Under the default 2% rule
  that is a no-trade; a verification run with `BUY_DIP_PCT=1` posted
  **BUY 0.0856 BTC-USD @ $58,360.20 ($4,995.63)**, then a run with
  `SELL_GAIN_PCT=0` posted **SELL 0.0428 BTC-USD @ $58,371.49
  ($2,498.30)** — exactly half the holding. Portfolio reconciled both
  times (cash + invested = total). The test trades were removed
  afterwards; the local db is back to the 8 seed trades / 26 activity,
  plus the BTC-USD watchlist row.
- BTC is also on the dashboard watchlist now (`lib/store.ts` seed and
  `data/db.json` prices; no seed trades added, no totals changed). The
  dashboard already renders fractional qty and 2dp prices correctly,
  so no `page.tsx` change was needed.

### Verified 29 Nov 2026 — full buying power (all-in / all-out)

The `$5,000/trade` cap was removed at the user's request. Verified
locally with production thresholds, then with `BUY_DIP_PCT=1` only to
exercise the all-in BUY path (BTC's live dip was −1.5%, below the
production 2% rule):

- **SELL (production rule): SELL ALL 10 AAPL @ $358.54 ($3,585.40)** —
  the entire holding, not half. Cash $87,444.19 → $91,029.59.
- **BUY (lowered 1% threshold, stated here): BUY 1.5579 BTC-USD @
  $58,430.78 ($91,029.31)** — the full cash balance of $91,029.59,
  leaving **$0.28 cash**, never negative. Portfolio reconciled both
  times (cash + invested = total). The test trades were removed
  afterwards; the local db is back to the 8 seed trades / 26 activity
  (md5 `4abb90ea7b84efa9092677e0ba0a6025`), BTC watchlist row present.

Consequence confirmed by the test: after the all-in BTC buy the agent
held $0.28 cash and could buy nothing else until a SELL fires.

One honest caveat about the seed data: the dashboard's seeded holdings
were bought at *simulated* prices (e.g. AAPL @ $256.80). Real Friday
closes are very different (AAPL $358.54 on 27 Nov), so the SELL rule can
fire on a seed holding with a large paper gain that is an artefact of the
fictional seed cost, not a real market move. The trade reason always shows
both the real price and the seed avg cost, so this is visible, not hidden.

### Verified 29 Nov 2026 — pick-one 5-symbol rebuild (TSLA, NVDA, ANT, GLD, AAPL)

- Yahoo Finance from this VM, Friday 27 Nov 2026 closes (prev close =
  25 Nov daily candle): **ANT $91.88** (prev $82.79, **+11.0%** — up,
  not a dip; IPO-day close was $97.17), **GLD $334.40** (prev $327.45,
  +2.1%), **TSLA $400.00** (prev $380.14, +5.2%), **NVDA $150.49**
  (prev $149.30, +0.8%), **AAPL $358.54** (prev $355.58, +0.8%).
- ANT and GLD price rows added to `lib/store.ts` seed and `data/db.json`
  with those real Yahoo prices (no trades seeded for them, no totals
  changed) and to the chart picker in `app/page.tsx` (BTC-USD stays the
  default chart symbol, for viewing only).
- **Dry run** `--once --dry-run`: no posts, counts unchanged. Ranking
  logged: SELL AAPL +39.6%, TSLA +18.2%, NVDA −17.5%, ANT −0.1% (sim
  holding, see below), GLD no holding; BUY dips all positive (NVDA/AAPL
  +0.8%, GLD +2.1%, TSLA +5.2%, ANT +11.0%) — no BUY qualified.
  **Decision: PICK SELL AAPL.**
- **Real run, production thresholds** `--once`: **SELL ALL 10 AAPL @
  $358.54 ($3,585.40)**, id `t1795951457442`. Wallet seq 2 CREDIT
  $3,585.40, balance **$1,000 → $4,585.40**, verify OK (hash
  `9397d4d9…`). Exactly 1 new trade (trades 9 → 10; the 9th was the
  dashboard sim-trader's ANT buy, restored away). Portfolio: cash
  $86,560.42 → $90,145.82 (+$3,585.40 exactly), cash + invested =
  total $101,322.79 ✓. The `analyze_stock` entry lists the full
  5-symbol ranking, rule-based, 0 tokens. The +39.6% is the known
  seed-cost artefact (seed AAPL cost $256.80 vs real Friday close
  $358.54), not a real market move — visible in the reason.
- One cosmetic bug found in the dry run and fixed: negative gains
  printed as `+-17.5%`; sign formatting fixed in `fmtGain`/`others`.
- Restored after testing: `data/db.json` md5
  `c9f01afd364066058dad9a2433b18f98` (**8 seed trades / 26 activity**,
  9 price rows incl. ANT + GLD), `data/wallet.json` md5
  `4c826d5e64b5131e12d90550187c6823` ($1,000, 1 opening entry).
  `npm run build` passes; `node --check` passes. Note: during testing
  the dashboard's sim-trader bought 4 ANT on the first API hit (it
  picks from all price rows); that trade was restored away — it is not
  an agent trade and not in the wallet ledger.

## Token honesty

This agent is **rule-based**. No LLM call is made unless
`OPENROUTER_API_KEY` is set:

- **Without a key (default):** every activity entry is posted with
  `model: "rule-based (no LLM)"` and **0 tokens**. Token counts are never
  fabricated and no model is pretended to have run.
- **With a key:** the analysis step calls OpenRouter (model from
  `OPENROUTER_MODEL`, default `openai/gpt-4o-mini`) and logs the **real**
  `usage.prompt_tokens` / `usage.completion_tokens` returned by the API.
  The trade decision itself is still the rule above — the LLM is advisory.

**Dashboard-side token fix (fixed 29 Nov 2026):**
`POST /api/trades` used to auto-append an activity entry claiming
`claude-sonnet-4.5 (via OpenRouter)` with 390 tokens, even for trades
posted by this rule-based agent. `app/api/trades/route.ts` now records
the trade's real source: `rule-based (no LLM)` / 0 tokens by default,
and only the model + usage the caller actually reports when an LLM
really ran. This agent forwards its `llmAnalysis` usage when one ran,
and nothing when it didn't.

The dashboard also adds a simulated trade of its own roughly every 75s
(`ensureLive` in `lib/store.ts`) when its API is hit. Those are the
dashboard's demo trades, not agent trades — agent trades are the ones
whose reason cites the rule *and* the price source.

## Run

```bash
# 1. Start the dashboard (from the trade-sprite folder)
npm run dev        # http://localhost:3000

# 2. In another terminal, from the trade-sprite folder:
node agent/index.js --once --dry-run   # one cycle, posts nothing
node agent/index.js --once             # one real cycle, posts to the dashboard
node agent/index.js                    # loop forever, ~60s between cycles

# With a live dashboard instead of localhost:
DASHBOARD_URL=https://trade-sprite.fly.dev node agent/index.js --once
```

No dependencies, no build step — plain Node.js (Node ≥ 20, built-in
`fetch`), `node agent/index.js` just runs.

## Options

| Flag / env | Default | Meaning |
| --- | --- | --- |
| `--once` | off | run one cycle, then exit |
| `--dry-run` / `DRY_RUN=1` | off | log decisions, post nothing |
| `--interval-ms N` / `AGENT_INTERVAL_MS` | `60000` | ms between cycles |
| `--dashboard URL` / `DASHBOARD_URL` | `http://localhost:3000` | dashboard base URL |
| `FINNHUB_API_KEY` | — | use Finnhub for quotes instead of Yahoo |
| `OPENROUTER_API_KEY` | — | enable LLM analysis (real usage logged) |
| `OPENROUTER_MODEL` | `openai/gpt-4o-mini` | model for the analysis call |
| `BUY_DIP_PCT` | `2` | buy threshold, % dip vs prev close |
| `SELL_GAIN_PCT` | `3` | sell threshold, % gain vs avg cost |

## Virtual wallet book — $1,000, hash-chained ledger

The agent trades from the **virtual wallet** (`data/wallet.json`, `lib/wallet.ts`), not from
the old $100k portfolio cash. Starting balance **$1,000 USD**.

**Wallet flow, every cycle:**
1. `GET /api/wallet` (falls back to reading `data/wallet.json` directly if the dashboard
   is unreachable) — the wallet `balance` is the cash used for all-in sizing. If the wallet
   cannot be read at all, the cycle is skipped: the agent never trades on a guessed balance.
2. Decide (2% dip BUY / 3% gain SELL, all-in / all-out) using wallet cash + portfolio holdings.
3. `POST /api/trades` — the server **enforces the wallet and books the ledger entry
   atomically with the trade** (BUY → DEBIT, SELL → CREDIT; `balanceAfter` and the SHA-256
   hash are computed server-side). The agent never books the wallet separately — in fact
   `POST /api/wallet/entry` rejects `source: "agent"` so the same money can't be
   double-booked.

**The wallet is the ENFORCER, not just a record.** The agent's own cash check is not
trusted: `POST /api/trades` re-checks the wallet server-side before writing anything.
- BUY total > wallet balance → **HTTP 402** `{ error: "insufficient wallet balance",
  walletBalance, attemptedTotal }`. No trade, no ledger entry, no holdings change. Wallet
  $300, agent tries $3,000 → blocked, whatever the agent thought it had.
- SELL qty > holding → **HTTP 400** `{ error: "insufficient holdings", heldQty, attemptedQty }`.
- Two concurrent trades can't double-spend the same balance: trade POSTs are serialised by
  an in-process mutex, so the second sees the already-debited balance. If the trade write
  fails after the wallet entry, the entry is rolled back. (Honest limit: single file-backed
  process — true cross-instance atomicity would need a real database.)
- **A rejection is a HARD STOP.** The agent logs it verbatim, posts an `error` activity
  entry, and does **not** retry — not with a smaller amount, not with the same decision —
  and never claims the trade succeeded.

**No cheating (audit trail):** the ledger is append-only and hash-chained (each entry's hash
covers the previous entry's hash, seq, time, type, amount, balanceAfter, symbol, qty, price,
tradeId). `GET /api/wallet` / `GET /api/wallet/verify` recompute the whole chain — edit any
amount and verification reports `BROKEN` at that seq. The ledger proves what happened; the
enforcement proves what **couldn't** happen. See the main README's "Virtual wallet book" section.

**Seed honesty:** the 8 seed trades predate the wallet and are NOT in its ledger. A SELL of a
seed holding (e.g. AAPL bought at $256.80 in the seed) still credits the wallet with the
proceeds and is recorded as such — the ledger records the money movement, it does not claim
the seed position was bought with wallet money.

**All-in at $1,000 scale:** a BUY now uses at most the whole $1,000 wallet — e.g. ~0.017 BTC
at ~$58k, or ~2–3 AAPL shares at ~$359. The old −$49.9M portfolio artifact is gone: a
$1,000 all-in buy can't push the ~$87k seed-book cash negative.

**Dry-run:** `--dry-run` posts no trade and no wallet entry.

## What the agent posts

- `POST /api/trades` — `{ symbol, side: "BUY"|"SELL", qty, price, reason,
  tool: "execute_paper_trade" }`. The reason always states the rule that
  fired and the price source.
- `POST /api/activity` — one `get_quote` entry per symbol per cycle and
  one `analyze_stock` entry per cycle, with real latency, 0 tokens when
  rule-based, and model `"rule-based (no LLM)"`.
- `POST /api/trades` returns `{ trade, walletEntry }` — the wallet entry booked
  atomically with the trade. `POST /api/wallet/entry` is NOT used by the agent (it
  rejects `source: "agent"`); it exists only for manual/system adjustments.

## Deploying (not done yet)

The agent is a plain Node process. To run it on Fly / a Sprite, run
`node agent/index.js` there with `DASHBOARD_URL` pointing at the live
dashboard. It needs no port, no build, and no secrets to run in its
default (Yahoo + rule-based) mode.
