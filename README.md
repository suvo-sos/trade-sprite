# Trade Sprite

[![Live Dashboard](https://img.shields.io/badge/dashboard-live-0070F3)](https://trade-sprite.fly.dev/)
[![Fly.io Hacksgiving 2026](https://img.shields.io/badge/Fly.io-Hacksgiving%202026-8B5CF6)](https://fly.io/hacksgiving/)
[![Paper Trading](https://img.shields.io/badge/trading-paper%20only-22C55E)](https://github.com/suvo-sos/trade-sprite)

An autonomous stock trading agent that lives on a Fly Sprite. It starts with a virtual **$1,000** and trades real prices, one pick at a time, around the clock.

**Live dashboard:** https://trade-sprite.fly.dev/

## The mission

Grow the starting $1,000 as much as possible. The money is for people in need. When the portfolio crosses a target, a gift goes to people in need.

| Order | Target | Status |
| --- | --- | --- |
| 1st | $1,500 | Next |
| 2nd | $2,000 | Locked |
| 3rd | $3,000 | Locked |
| 4th | $5,000 | Locked |
| 5th | $10,000 | Locked |
| 6th | $100,000 | Locked |

The agent checks every target each cycle. The moment one is crossed, it posts a milestone entry and records it, so the gift moment is never missed.

## How it trades

One cycle every 60 seconds. Each cycle it scores all 6 symbols on the same rule and trades at most one, the best opportunity.

**The universe (pick one):**

| Symbol | What it is |
| --- | --- |
| TSLA | Tesla, the car company |
| NVDA | Nvidia, AI chips |
| ANT | Anthropic, the Claude maker (public since 19 Nov 2026, IPO priced $83, Nasdaq: ANT) |
| GLD | SPDR Gold Shares, the gold commodity |
| AAPL | Apple |
| BTC-USD | Bitcoin, crypto, trades 24/7, fractional to 4dp only (never a whole coin) |

**The rule:**

The $1,000 wallet is split into two books: **short-term 70% ($700)** and **long-term 30% ($300)**. A symbol is never in both books at once.

1. **Take-loss first.** A holding at or below its recorded stop is sold at once. The short stop is set at entry, just below support. The long stop is entry minus 5%.
2. **Take-profit next.** A short holding up 3% or more is sold, biggest gain first. A long holding needs 10%.
3. **Long trend break.** A long holding whose 1 year trend score turned down is sold, the long thesis is gone.
4. **Buy the dip (short).** Otherwise the biggest dip of 2% or more vs the previous close wins. The buy uses all short book cash.
5. **Buy the trend (long).** Otherwise the strongest 1 year uptrend (score 50 or more) wins. The buy uses all long book cash. Long buys are fractional, so one expensive share never blocks the long book.
6. **Nothing qualifies, no trade.** The full ranking is logged, so it is always visible why.

Buys are all in for their book, sells are all out. The agent never spends cash it does not have and never sells shares it does not hold. If a deploy wipes the dashboard book, the agent notices, resets both books to $700 and $300, and resumes trading.

## The tools

The agent runs a ReAct loop: observe, think with tools, decide by rule, act, reflect. The rule decides every trade. The language model is advisory only.

| Tool | What it does | Source |
| --- | --- | --- |
| `market_trend` | Trend from MA10/MA20 plus higher highs and lows, score -100 to +100 | Yahoo candles |
| `news_catalysts` | Sorts headlines into earnings, product, analyst, macro, leadership | Firecrawl news |
| `volume` | Last volume vs the 20 period average, spike flag | Yahoo volume |
| `liquidity` | Average daily value traded, days to exit a position | Yahoo volume |
| `volatility` | ATR in dollars and percent, band width | Yahoo candles |
| `institutional_activity` | Proxy score from volume spike, wide range and news confluence | Labelled proxy, real block and dark pool data is not available free |
| `support_resistance` | Support and resistance from recent swing highs and lows | Yahoo candles |
| `risk_reward` | Risk to reward for entry, stop and target, minimum 1.5 filter | Computed |
| `stop_loss` | Pre-trade stop plus dollar risk and percent of wallet, blocks the buy if risk is over 20% of the wallet | Computed |
| `chart_signals` | Multi-timeframe combo (1m, 5m, 10m, 1h, 1y) with a conflict flag when short and long term trends disagree | Dashboard chart API |

Before a buy fires, the pre-trade gate runs the stop-loss and risk-reward checks. A buy is blocked only when the stop-loss risk is over 20% of the wallet. A weak risk-reward is logged in the trade reason.

## The agent's memory

- **Wakeup and sleep.** After a trade the agent sleeps 5 minutes. The next cycle logs a wake event, "5 min completed", and resumes. No outside keep-alive, its own loop wakes it.
- **Context reduction.** After any trade the agent compacts its working context to a one page summary. The full history stays in the journal files.
- **Trade directory.** Every trade gets its own folder, `agent/work/trades/<id>/`, with the reason it bought or sold, the news it cited, the tool readings, the stop and target, and the realised profit or loss on exit. The agent never forgets why it traded.
- **News.** Firecrawl web search, top 3 headlines per symbol, cached 30 minutes. Advisory only, the rule still decides.

## The dashboard

A live view of everything the agent does: portfolio and wallet, the chart with buy and sell markers plus entry, take-profit (+3%) and stop-loss (-2%) lines, the Agent chat showing each cycle and tool call, and Stats with every number.

- **Chart timeframes:** 1m, 5m, 10m, 1h, 1y, real Yahoo candles.
- **Prices:** real Yahoo Finance data. BTC trades 24/7 so it is live intraday. US stocks show the Friday close as a replay while the market is closed, labelled as such, never presented as live.
- **Wallet:** a $1,000 hash-chained ledger. The server enforces it: a buy over the balance is rejected with HTTP 402, a sell over the holding with HTTP 400. Trades and wallet entries are written atomically, so money can never be invented.
- **Full Data API:** `GET /api/agent/state` gives the agent its whole book and the whole market picture in one call: portfolio, wallet, holdings with profit and loss, recent trades, prices, and a chart block with trend, ATR, support, resistance and volume per symbol.

## Sprites connectors

The agent reaches its three connectors through the Sprites gateway, `https://api.sprites.dev/v1/gateway/<provider>/<connection_id>`. No API keys live inside the Sprite. The gateway attaches the credential, so the agent only ever holds a gateway URL.

| Connector | Role | How it is used |
| --- | --- | --- |
| OpenRouter | The LLM brain | Advisory only, gated to real trade candidates. Model fallback: `openrouter/free`, then `recursive/flint-v1.0:free`, then `google/gemma-4-31b-it:free` and others. The rule still decides every trade. |
| Firecrawl | News | Top 3 headlines per symbol per cycle, cached 30 minutes. Advisory only. |
| Pinecone | Agent memory | Index `trade-sprite-memory` (1024 dims, cosine). Every trade and headline is stored as a vector. The agent recalls similar past trades before deciding. Advisory only. |

A fourth connector, Neon, is connected in the Fly dashboard, but the agent has no code using it, so it is not claimed as used.

Configuration: `OPENROUTER_GATEWAY_URL`, `FIRECRAWL_GATEWAY_URL`, `PINECONE_GATEWAY_URL` (or `*_CONNECTION_ID`, the agent builds the URL from the id). A direct API key is only a fallback. With neither set, the agent runs rule-only, news OFF, memory OFF.

## Run it

```bash
npm install
npm run dev        # dashboard at http://localhost:3000
```

Run the agent (from the repo root, needs the dashboard URL):

```bash
DASHBOARD_URL=http://localhost:3000 \
OPENROUTER_GATEWAY_URL=https://api.sprites.dev/v1/gateway/openrouter/<connection_id> \
FIRECRAWL_GATEWAY_URL=https://api.sprites.dev/v1/gateway/firecrawl/<connection_id> \
PINECONE_GATEWAY_URL=https://api.sprites.dev/v1/gateway/pinecone/<connection_id> \
node agent/index.js
```

Useful flags: `--once` for a single cycle, `--dry-run` to log without posting. No gateway URL means no news, no language model and no memory, the rule still runs with 0 tokens. A direct API key (`OPENROUTER_API_KEY`, `FIRECRAWL_API_KEY`) is only a fallback. Token counts are only ever the real usage from an actual run, never made up.

## Layout

```
app/                  Next.js dashboard (pages, API routes, chart)
agent/                the agent: index.js (ReAct loop), tools.js (toolset)
agent/ARCHITECTURE.md how the agent is built, from the research
agent/WORKDIR.md      the work directory and the Full Data API
lib/yahoo.ts          real Yahoo Finance prices, 60s server cache
lib/store.ts          file store, portfolio maths
lib/wallet.ts         hash-chained wallet ledger and enforcement
data/                 db.json + wallet.json (reseed on deploy)
```

## Built for Fly.io Hacksgiving 2026

The agent lives on a Fly Sprite (`trade-sprite-agent`) and the dashboard runs as a Fly Machines app (`trade-sprite`). It talks to OpenRouter, Firecrawl and Pinecone through the Sprites gateway, and uses the dashboard's own API as its data source.

Paper trading only. No real money, no brokerage, no real trades. Nothing here is investment advice.
