# Trade Sprite — Agent Architecture v2 (Super Agent)

**Mission:** grow the starting $1,000 as much as possible — for people in
need. Targets: $1,500 → $2,000 → $3,000 → $5,000 → $10,000 → $100,000.
Crossing a target means a gift goes to people in need; the agent checks
every cycle and posts a `milestone` entry the moment one is crossed.

Built from web research on multi-tool agents (ReAct, Yao et al. 2023; Anthropic's
"agents vs workflows" guidance; production trading-agent tool patterns).

## 1. The loop: ReAct (Reason → Act → Observe)

One cycle is one ReAct iteration, not a fixed pipeline:

```
OBSERVE   Full Data API (/api/agent/state) + live quotes (Yahoo) + news (Firecrawl)
THINK     Tool suite runs over the candidates (see §3) — each tool returns a
          typed observation, logged with its name so the trace is auditable
DECIDE    The deterministic rule (pick-one, two books 70% short / 30% long:
          take-loss first, then take-profit +3% short / +10% long, then long
          trend break, then BUY biggest dip ≥2% with short cash, else BUY
          strongest 1y trend ≥50 with long cash) reads the tool
          observations; the LLM is advisory only and never executes a
          trade by itself. A symbol is never in both books. Long buys are
          fractional (3dp). Wipe-recovery: if the dashboard book is reset
          (0 holdings, $1,000 wallet) while the agent remembers open
          trades, the agent clears them and resets the books to $700/$300.
ACT       At most 1 trade per cycle, via POST /api/trades (wallet-enforced)
REFLECT   Journal the cycle, write the trade record, reduce context (see §5)
```

Guardrails (from the research: "ReAct is brittle without step limits, budgets,
logging, stopping criteria"): max 1 trade/cycle, max 5 tool calls per symbol per
cycle, every tool has a timeout and a never-throw contract (a failed tool returns
an empty observation, the cycle continues), the rule — not the LLM — decides.

## 2. Tool registry

`agent/tools.js` exports `TOOLS`: every tool has a name, a purpose, inputs, and
a pure function over real data. The agent (and the Agent chat) logs each call as
`tool: <name>` so judges can see the agent *using* tools. Tools never fetch
anything the dashboard didn't already get from a real source (Yahoo / Firecrawl);
anything that is a proxy is labelled PROXY in its output.

## 3. The trader toolset (what a real trader gets)

| Tool | Real source | What it returns |
| --- | --- | --- |
| `market_trend` | Yahoo candles (MA10/MA20 + higher highs/lows) | trend: up/down/flat + score −100..+100 |
| `news_catalysts` | Firecrawl headlines | catalysts (earnings, product, analyst, macro, CEO) |
| `volume` | Yahoo candle volume (real) | last vs 20-period avg, spike flag |
| `liquidity` | Yahoo volume + price | avg daily value traded, days to exit a position |
| `volatility` | Yahoo candles (ATR) | ATR in $ and %, Bollinger-style band width |
| `institutional_activity` | volume spike + range + news confluence | PROXY score — real block/dark-pool data is not available from Yahoo; the output says so |
| `support_resistance` | Yahoo candles (swing highs/lows) | support / resistance levels |
| `risk_reward` | entry, stop, target | R:R ratio, min 1.5 filter |
| `stop_loss` | ATR at entry | stop price (just below support, else entry − 1.5× ATR) + $ risk + % of wallet; blocks the BUY if risk > 20% of wallet |
| `chart_signals` | /api/prices per timeframe (1m/5m/10m/1h/1y) | per-timeframe trend + combined score + timeframe-conflict flag |

## 4. Wakeup / sleep

After the agent places a trade it **sleeps 5 minutes**: it writes
`cooldownUntil = now + 5 min` into `work/state.json` (survives restarts) and
stops trading. Cycles during the cooldown only check the clock. When the 5
minutes pass, the next cycle logs a **WAKE event — "5 min completed"** — posts a
`wake` activity entry and resumes full analysis. The wake input is a real event
in the journal (`cycles.jsonl`), not a timer hidden in code.

## 5. Memory: three tiers, and context reduction

- **Working context (in-memory):** the current cycle's observations + the last
  few cycle summaries. This is what the LLM prompt is built from.
- **Episodic memory (disk):** `work/cycles.jsonl` (every cycle) and
  `work/decisions.jsonl` (every trade decision) — the full trace, never deleted.
- **Trade memory (disk):** `work/trades/<tradeId>/` — one directory per trade
  with `trade.md` (human-readable reason: why bought now / why sold / TP or SL
  hit) and `data.json` (structured). A SELL updates the matching BUY directory
  with the exit + realised P&L, so the agent never forgets a buy/sell reason.

**Context reduction:** after any trade (BUY, SELL, take-profit, take-loss) the
agent compacts its working context: it writes a short summary
(`work/context.md` + `work/context.json` — holdings, wallet, last trade +
reason, open TP/SL levels, key news) and clears the in-memory context log and
news cache. The episodic journal keeps the full history; the *working* context
stays small. Log line: `context reduced: N entries → summary`.

## 6. Full Data API

`GET /api/agent/state` is the agent's single source of truth. It returns
portfolio, wallet, holdings with P&L%, recent trades, prices, activity counts,
**and a `chart` block**: per symbol, from the real Yahoo candles (60s server
cache) — last price, change %, trend (MA10/MA20), volatility (ATR %), support /
resistance, average + last volume, volume spike. The agent's deep multi-timeframe
look (`chart_signals`) pulls `1m/5m/10m/1h/1y` candles from `/api/prices` for
the top candidate only.

## 7. What the agent can NOT do (honesty)

- No real money, no real broker — paper trades only, wallet-enforced.
- No real institutional flow data (no 13F / dark pool / block feed on a free
  tier) — `institutional_activity` is a labelled proxy from volume + range +
  news confluence.
- US equities are Friday-close replay on weekends (market closed); only BTC is
  live intraday. The tools label replay vs live.
- The LLM is advisory. The deterministic rule executes. A trade the tools
  disagree with is logged with the disagreement, not hidden.
