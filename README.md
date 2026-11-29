# Trade Sprite — Live Dashboard

Paper-trading stock agent for **Fly.io Hacksgiving 2026**.
A public dashboard where anyone can see the agent work live: what stocks it
bought, at what price, when, why — and which tool it used, with full token usage.

> **Demo only. Simulated prices. No real money, no brokerage, no real trades.**
> Prices are simulated for the hackathon demo (US market is closed on Sunday
> 29 Nov 2026), and the page is labelled as such everywhere. Nothing here is
> investment advice.

## Run

```bash
npm install
npm run dev        # http://localhost:3000
# production check:
npm run build
npm start          # http://localhost:3000
```

Node 24 / npm 10.9.4 on this VM. No auth, no API keys, no external services.

## What you see

- **Header** — Trade Sprite, `PAPER TRADING • DEMO • SIMULATED PRICES` badge,
  LIVE pulsing dot, IST clock, virtual starting cash **$100,000**.
- **Portfolio cards** — Cash, Invested, Total Value, Total P&L ($ and %),
  Day P&L. Computed from trades + current prices, so cash + holdings always
  equals total value.
- **Watchlist** — BTC-USD, AAPL, NVDA, TSLA, ANT, GLD, MSFT (USD) and RELIANCE.NS, TCS.NS (INR,
  converted at ₹88.5/$ for portfolio maths). Simulated price ticks every few
  seconds, with change % and a sparkline.
- **Price chart** — pick a symbol (BTC-USD, AAPL, NVDA, TSLA, ANT, GLD, MSFT, …)
  for an SVG line/area chart of its real `history` from `/api/prices`, with a
  hover crosshair. BTC is labelled LIVE, US stocks Friday-close replay.
- **Agent universe (pick-one)** — the agent scores exactly 5 symbols each cycle
  (TSLA, NVDA, ANT, GLD, AAPL) and trades at most one — the best opportunity.
  SELL (≥3% gain) beats BUY (≥2% dip); the full ranking is logged in the
  activity log. ANT is Anthropic (Claude), public since 19 Nov 2026 (IPO $83,
  Nasdaq: ANT); GLD is SPDR Gold Shares. BTC-USD and MSFT are chart-only, not
  traded by the agent.
- **Trades table** — Time, Symbol, Side (BUY/SELL), Qty, Price, Total, Reason /
  strategy, Status (FILLED), Tool used.
- **Holdings** — Qty, Avg Price, Current Price, Market Value, Unrealised P&L.
- **Agent Activity log** — every tool call: tool name, model, prompt /
  completion / total tokens, latency ms, status, summary.
- **Token Usage panel** — total tokens, prompt vs completion split, breakdown
  by tool and by model, estimated cost (at $3 / $15 per 1M prompt / completion
  tokens), tokens per trade.

The page polls the API every **3 seconds**. Prices tick, and a simulated
paper trade + tool calls appear every **~60–90s**, so the page feels live
even before the real agent is connected.

## API routes

All under `app/api/*/route.ts`, backed by a file store at `data/db.json`
(seeded on first load, persists across restarts).

| Route | Method | What it does |
|---|---|---|
| `/api/portfolio` | GET | Cash, invested, total value, P&L, holdings (computed from trades + prices) |
| `/api/trades` | GET | All trades, newest first |
| `/api/trades` | POST | Log a trade (see shape below) |
| `/api/activity` | GET | All tool-call log entries, newest first |
| `/api/activity` | POST | Log a tool call (see shape below) |
| `/api/prices` | GET | Watchlist with simulated prices, change %, sparkline history |
| `/api/tokens` | GET | Token totals, by-tool / by-model breakdown, est. cost, tokens/trade |
| `/api/wallet` | GET | Virtual wallet book: $1,000 start, balance, full hash-chained ledger, verification + in/out totals |
| `/api/wallet/verify` | GET | Recompute the wallet hash chain + balances: `{ ok, brokenAtSeq, reason }` |
| `/api/wallet/entry` | POST | Append one ledger entry for a trade (server computes balanceAfter + hash) |

## JSON the agent must POST

### Log a trade — `POST /api/trades`

```json
{
  "symbol": "NVDA",
  "side": "BUY",
  "qty": 5,
  "price": 189.75,
  "reason": "RSI 41 — oversold bounce",
  "tool": "execute_paper_trade"
}
```

- `symbol` (string, required), `side` `"BUY" | "SELL"` (required),
  `qty` (number > 0, required), `price` (number > 0, required, in the
  symbol's native currency).
- `reason` / `tool` optional (defaults: `"Agent decision"` /
  `"execute_paper_trade"`).
- Currency is looked up from the watchlist (`.NS` symbols are INR at
  ₹88.5/$); `totalUsd` and `status: "FILLED"` are set by the server.
- Returns `201 { "trade": { … }, "walletEntry": { … } }`. The trade is appended to `data/db.json`
  and also adds an `execute_paper_trade` activity entry. **Enforced:** the wallet is checked
  server-side first — a BUY over the wallet balance is rejected with HTTP 402
  `insufficient wallet balance`, a SELL over the holding with HTTP 400 `insufficient holdings`
  — and the wallet DEBIT/CREDIT is written atomically with the trade (see "Virtual wallet
  book" above).

### Log a tool call — `POST /api/activity`

```json
{
  "tool": "analyze_stock",
  "summary": "Analysed NVDA: RSI 41 — oversold bounce",
  "model": "claude-sonnet-4.5 (via OpenRouter)",
  "promptTokens": 1240,
  "completionTokens": 380,
  "latencyMs": 1520,
  "status": "ok"
}
```

- `tool` (string, required), `summary` (string, required).
- `model`, `promptTokens`, `completionTokens`, `latencyMs`, `status`
  (`"ok" | "error"`) optional. `totalTokens` is computed server-side.
- Returns `201 { "activity": { … } }`.

Tool names the dashboard already understands (any string works, these are
the convention): `get_quote`, `analyze_stock`, `execute_paper_trade`,
`post_to_slack`, `log_to_github`.

## Virtual wallet book — $1,000 (hash-chained ledger, no cheating)

The agent trades from a **virtual wallet** in `data/wallet.json`, starting at **$1,000 USD**
— not from the old $100,000 seed portfolio. Every money movement is one append-only ledger
entry (`lib/wallet.ts`): `seq`, `time`, `type` (CREDIT = money in, DEBIT = money out), `amount`,
`balanceAfter`, `symbol`, `side`, `qty`, `price`, `tradeId`, `reason`, `source`, plus a **SHA-256
hash chained to the previous entry** (`prevHash`, genesis = `"GENESIS"`).

- **No cheating:** no entry can be edited or deleted — only appended. `GET /api/wallet/verify`
  recomputes the whole chain and every `balanceAfter` from scratch; changing any amount, balance,
  time or trade link anywhere makes it report `ok: false` with the `brokenAtSeq` where the chain
  first breaks. The dashboard shows a ✓ VERIFIED / ✗ BROKEN badge and the full ledger table.
- **Server-side only:** `POST /api/wallet/entry` validates the trade facts (amount > 0,
  total = amount, tradeId required, DEBIT = BUY / CREDIT = SELL, never negative) and computes
  `balanceAfter` + `hash` itself — a client-supplied hash or balance is never trusted. It is
  for manual/system adjustments only: it rejects `source: "agent"`, because agent trades are
  booked by `POST /api/trades` (below) and a second entry would double-book the money.
- **ENFORCEMENT — the wallet stops invented money.** `POST /api/trades` re-checks the wallet
  server-side before recording anything: a BUY whose total exceeds `wallet.balance` is
  rejected with **HTTP 402** `{ error: "insufficient wallet balance", walletBalance,
  attemptedTotal }` (wallet $300, agent tries $3,000 → blocked, no trade, no ledger entry,
  no holdings change); a SELL larger than the holding is rejected with **HTTP 400**
  `{ error: "insufficient holdings", heldQty, attemptedQty }`. The wallet DEBIT/CREDIT and
  the trade record are written in one serialised server step (in-process mutex, rollback of
  the wallet entry if the trade write fails), so two concurrent calls can't double-spend the
  same balance. A rejection is a hard stop for the agent: it logs it, posts an error activity
  entry, and does not retry with a smaller amount or claim success.
- **Seed honesty:** the 8 seed trades predate the wallet (they were made against the old $100k
  book) and are **not** in the ledger and are **not** rewritten as $1,000 trades. The ledger starts
  with one opening entry: seq 1, CREDIT $1,000, "Opening balance — virtual wallet". Every
  agent trade from the wallet's creation onward IS recorded. The portfolio cards and the wallet
  card are two separate books — shown side by side, never merged into one number.
  (The old $50M wallet could drive the $100k seed portfolio's cash to about −$49.9M on a
  single all-in buy — that artifact is gone now: the wallet's biggest possible trade is
  $1,000 all-in, far below the seed book's ~$87k cash, so the seed portfolio cash stays
  positive.)

## Seed data (29 Nov 2026)

8 demo trades, mixed BUY/SELL across the watchlist, with matching tool-call
entries (~1,400–2,400 tokens per decision). Maths reconciles:

- Buys $16,629.12, sells $3,557.50 → cash **$86,928.38**
- Holdings cost $13,149.12, market $13,426.62 → unrealised **+$277.50**
- Realised **+$77.50** → total P&L **+$355.00** (+0.36%), total value **$100,355.00**

## Files

- `app/page.tsx` — the dashboard (client component, 3s polling)
- `app/layout.tsx`, `app/globals.css` — shell + dark terminal styling
- `app/api/*/` — the API routes above (incl. `/api/wallet`, `/api/wallet/verify`, `/api/wallet/entry`)
- `lib/store.ts` — file store, seed data, portfolio maths, price ticking,
  simulated-trade generator, token summary
- `lib/wallet.ts` — virtual wallet book: hash-chained ledger, append + verify
- `data/wallet.json` — created on first load: opening CREDIT $1,000, then one entry per agent trade
- `data/db.json` — created on first load from the seed in `lib/store.ts`
