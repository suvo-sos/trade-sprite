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
- **Watchlist** — AAPL, NVDA, TSLA, MSFT (USD) and RELIANCE.NS, TCS.NS (INR,
  converted at ₹88.5/$ for portfolio maths). Simulated price ticks every few
  seconds, with change % and a sparkline.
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
- Returns `201 { "trade": { … } }`. The trade is appended to `data/db.json`
  and also adds an `execute_paper_trade` activity entry.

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

## Seed data (29 Nov 2026)

8 demo trades, mixed BUY/SELL across the watchlist, with matching tool-call
entries (~1,400–2,400 tokens per decision). Maths reconciles:

- Buys $16,629.12, sells $3,557.50 → cash **$86,928.38**
- Holdings cost $13,149.12, market $13,426.62 → unrealised **+$277.50**
- Realised **+$77.50** → total P&L **+$355.00** (+0.36%), total value **$100,355.00**

## Files

- `app/page.tsx` — the dashboard (client component, 3s polling)
- `app/layout.tsx`, `app/globals.css` — shell + dark terminal styling
- `app/api/*/` — the five API routes above
- `lib/store.ts` — file store, seed data, portfolio maths, price ticking,
  simulated-trade generator, token summary
- `data/db.json` — created on first load from the seed in `lib/store.ts`
