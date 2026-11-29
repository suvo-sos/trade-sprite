# Agent work directory + inner API

The agent keeps its own paper trail on disk (in the Sprite, at `agent/work/`)
and reads its whole book through one inner API call. Nothing in `work/` is
committed — `agent/work/` is gitignored; it is runtime state, not source.

## Work directory (`agent/work/`, created on start)

| File | What it holds |
| --- | --- |
| `cycles.jsonl` | One JSON line per cycle: wallet + portfolio totals, all 5 quotes, holdings with P&L, the full ranking/decision, tool readings, chart signals, and the news headlines seen that cycle. |
| `decisions.jsonl` | One JSON line per trade actually posted: the trade, the reason, the news headlines cited for that symbol, and the wallet balance after. |
| `state.json` | Always current: last cycle number/time, last decision, wallet balance, portfolio total, holdings, latest news per symbol — plus `cooldownUntil` (post-trade sleep) and `openTrades` (trade id, entry, qty, stop, target per held symbol). |
| `context.md` / `context.json` | Compacted working context, rewritten after each trade (holdings, wallet, last trade + reason, open TP/SL levels, recent cycles). The full history stays in the journals; the working context stays small. |
| `news/<SYM>.json` | Cached Firecrawl headlines per symbol (30 min TTL): `{ symbol, fetchedAt, items: [{ title, url, date, snippet }] }`. |
| `trades/<id>/` | One directory per trade: `trade.md` (human-readable reason — why bought now / why sold, TP or SL hit, news cited, tool readings, entry + exit + realised P&L) and `data.json` (structured). A SELL updates the matching BUY folder with the exit. |

Override the location with `AGENT_WORK_DIR`.

## Wakeup / sleep

After a trade the agent sets `cooldownUntil` in `state.json` (now + 5 min).
Cycles during the cooldown only check the clock; when it passes, the next
cycle logs a WAKE event ("5 min completed"), posts a `wake` activity entry,
and resumes full analysis. No external keep-alive — the agent's own loop
wakes it.

## News (Firecrawl)

`FIRECRAWL_API_KEY` in the agent's environment enables it. Each cycle the
agent searches Firecrawl (`POST /v2/search`, `sources: [{type: "news"}]`,
query `"<Company> <SYM> stock news"`, top 3 headlines) for all 5 symbols,
cached 30 minutes per symbol so a 60-second cycle costs ~10 searches/hour.
Headlines go into the cycle log, a `get_news` activity entry (only when fresh
news arrives), and the LLM's prompt. News is advisory only — the rule
(SELL a holding up ≥3%, else BUY the biggest dip ≥2%, at most 1 trade)
still makes the decision. No key = no news, rule-only, no crash.

## Inner API — `GET /api/agent/state`

One call for the agent's whole book (the dashboard UI does not use it):

- `portfolio` — cash, invested, total, realised/unrealised P&L, and every
  open holding with per-symbol performance (`avgPrice`, `currentPrice`,
  `marketValueUsd`, `unrealisedUsd`, `pnlPct`).
- `wallet` — the enforcing $1,000 book: balance, hash-chain verification,
  in/out totals, ledger entry count.
- `recentTrades` — latest 10 trades, newest first.
- `prices` — current price + prev close per symbol (real Yahoo data).
- `chart` — per symbol, from the real Yahoo candles (60s server cache):
  last price, change %, trend (MA10/MA20, score −100..+100), volatility
  (ATR %), support / resistance, average + last volume, volume spike.
  This is the agent's "view the whole thing" block; its deep
  multi-timeframe look (1m/5m/10m/1h/1y combos) pulls `/api/prices` for
  the top candidate only.
- `activityCount`, `tradeCount` — liveness signals.

The agent calls this first each cycle and falls back to the separate
`/api/portfolio` + `/api/wallet` calls only if it fails.
