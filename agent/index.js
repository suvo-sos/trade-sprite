#!/usr/bin/env node
/**
 * Trade Sprite agent v2 — "Super Agent". Node.js, autonomous paper trading.
 *
 * Fly.io Hacksgiving 2026. Paper trades only. No real money, no brokerage.
 *
 * ARCHITECTURE (see agent/ARCHITECTURE.md — researched from ReAct + production
 * trading-agent tool patterns): one cycle is one ReAct iteration:
 *   OBSERVE  Full Data API (/api/agent/state) + live quotes (Yahoo) + news
 *   THINK    Tool suite (agent/tools.js) over every candidate + a deep
 *            multi-timeframe chart look at the picked symbol
 *   DECIDE   The deterministic rule (pick-one) reads the tool observations;
 *            the LLM is advisory only and never executes a trade by itself.
 *            A BUY must pass the pre-trade gate (stop-loss risk check).
 *   ACT      At most 1 trade per cycle, via POST /api/trades (wallet-enforced)
 *   REFLECT  Journal the cycle, write the trade record, reduce context,
 *            and — after a trade — sleep 5 minutes (wakeup, see below)
 *
 * PICK-ONE universe — exactly these 6 symbols, fixed by the user:
 *   TSLA — Tesla (car company)
 *   NVDA — Nvidia (AI chips)
 *   ANT  — Anthropic, the Claude maker. PUBLIC: IPO priced $83 on
 *          18 Nov 2026, trading on Nasdaq as ANT from 19 Nov 2026,
 *          closed its first day at $97.17 (+17%), largest IPO ever
 *          ($81.3B). Do NOT call it private.
 *   GLD  — SPDR Gold Shares (gold commodity ETF)
 *   AAPL — Apple (Muse's pick)
 *   BTC-USD — Bitcoin (crypto, trades 24/7, fractional to 4dp only —
 *          never a whole coin; one whole BTC is ~$60k, far above the books)
 * MSFT is NOT traded by this agent (it stays on the dashboard chart
 * for viewing only).
 *
 * MISSION — the reason the agent trades:
 *   Grow the starting $1,000 as much as possible. The money is not for
 *   keeping — when the portfolio crosses a target, a gift goes to people
 *   in need. Targets, in order:
 *     $1,500 (1st) → $2,000 (2nd) → $3,000 → $5,000 → $10,000 → $100,000.
 *   The agent tracks these targets every cycle (see checkMilestones):
 *   the moment the portfolio total crosses one, it posts a `milestone`
 *   activity entry and records it in work/state.json, so the gift moment
 *   is never missed. The mission is part of the agent's instructions
 *   (header + LLM system prompt), not just a comment.
 *
 * Strategy (simple, explainable mean-reversion, ALL-IN / ALL-OUT,
 * PICK-ONE per cycle):
 *   Every cycle the agent fetches all 6 quotes, scores them on the same
 *   rule, and trades AT MOST ONE symbol — the best opportunity:
 *   - TAKE-LOSS first: a holding at or below its recorded stop (set at
 *     entry: just below the nearest support, else entry − 1.5× ATR) is
 *     sold immediately — risk control.
 *   - TAKE-PROFIT next: a holding up >= 3% vs its average cost, ranked by
 *     gain % (biggest gain first). A qualifying SELL takes priority over
 *     any BUY (exit first, free the cash).
 *   - BUY candidates: a symbol down >= 2% vs its previous close, ranked
 *     by dip % (biggest dip first). Before a BUY fires, the pre-trade
 *     gate runs: stop-loss (1.5× ATR) + risk-reward (target = next
 *     resistance). The BUY is BLOCKED only if the stop-loss $ risk exceeds
 *     20% of the wallet; a weak R:R is logged in the trade reason.
 *   - BUY uses ALL available cash (full buying power, no per-trade cap);
 *     SELL sells the ENTIRE holding.
 *   - If nothing qualifies, no trade — the ranking is logged so it is
 *     visible why (best BUY dip and best SELL gain, both under threshold).
 *   Never spends cash it doesn't have, never sells shares it doesn't
 *   hold. The 5 stocks trade in whole shares; BTC-USD trades fractional
 *   to 4dp, never a whole coin.
 *   Consequence: one dip buy can use the whole virtual cash balance,
 *   leaving nothing for other symbols until the position is sold.
 *
 * WAKEUP / SLEEP — after the agent places a trade it sleeps 5 minutes:
 *   it writes cooldownUntil = now + 5 min into work/state.json (survives
 *   restarts) and stops trading. Cycles during the cooldown only check
 *   the clock. When the 5 minutes pass, the next cycle logs a WAKE event
 *   ("5 min completed"), posts a `wake` activity entry, and resumes full
 *   analysis. The wake input is a real event in the journal, not a hidden
 *   timer. No external keep-alive: the agent's own loop wakes it.
 *
 * CONTEXT REDUCTION — after any trade (BUY, SELL, take-profit, take-loss)
 *   the agent compacts its working context: it writes a short summary
 *   (work/context.md + work/context.json — holdings, wallet, last trade +
 *   reason, open TP/SL levels, key news) and clears the in-memory context
 *   log and news cache. The episodic journal (cycles.jsonl, decisions.jsonl)
 *   keeps the full history; the WORKING context stays small.
 *
 * TRADE DIRECTORY — one directory per trade, work/trades/<tradeId>/:
 *   trade.md  (human-readable: why bought now / why sold, TP or SL hit,
 *              news cited, tool readings, entry + exit + realised P&L)
 *   data.json (structured). A SELL updates the matching BUY directory
 *   with the exit, so the agent never forgets a buy/sell reason.
 *
 * Price honesty:
 *   - Primary source: Yahoo Finance chart API (no key needed).
 *   - If FINNHUB_API_KEY is set, Finnhub is tried first instead.
 *   - The US stock market is closed on weekends, so a stock quote fetched
 *     while the market is closed is the LAST close (Friday), and every
 *     reason string says so explicitly: "Friday close / market closed —
 *     replay". A price is NEVER presented as live when it isn't.
 *   - Prev close: Yahoo's meta.chartPreviousClose was found to be
 *     inconsistent with the daily candles (e.g. AAPL meta $349.21 vs the
 *     25 Nov candle close $355.58; ANT meta $97.17 is the 19 Nov IPO-day
 *     close, not the previous trading day), so the agent takes the prev
 *     close from the previous completed daily candle (closes[-2]) for
 *     every symbol, falling back to meta only when fewer than 2 candles
 *     exist. For ANT — listed only on 19 Nov 2026 — that means the 5-day
 *     range holds just 5 candles; if no usable quote exists, ANT is
 *     skipped that cycle with a logged reason, never invented.
 *   - If both quote sources fail, the agent falls back to the dashboard's
 *     last-known prevClose with a tiny deterministic replay drift, labels
 *     the source as a replay, and still never claims it is live.
 *   - If even that fails, the agent makes NO trade that cycle.
 *
 * Token honesty:
 *   This agent is RULE-BASED. No LLM is called unless OPENROUTER_API_KEY
 *   or OPENROUTER_GATEWAY_URL (or OPENROUTER_CONNECTION_ID) is set. The
 *   gateway route is preferred: the call goes to the Sprites gateway
 *   (no key in the Sprite, no Authorization header) and the gateway
 *   attaches the stored credential. Without either, every activity entry
 *   is logged with 0 tokens and model "rule-based (no LLM)" — token
 *   counts are never fabricated. With a key or gateway, the analysis step
 *   calls OpenRouter on the FREE router
 *   (openrouter/free — auto-picks a free model, $0) and logs the REAL usage
 *   returned by the API, including the model that actually served the call;
 *   the trade decision itself is still the rule above. The LLM only runs
 *   when the rule has a real trade candidate, so the free allowance is not
 *   burned on the ~1,400 empty no-trade cycles a day.
 *
 * Usage:
 *   node agent/index.js [--once] [--dry-run] [--interval-ms 60000]
 *                        [--dashboard http://localhost:3000]
 *
 * Env: DASHBOARD_URL (default http://localhost:3000)
 *      AGENT_INTERVAL_MS (default 60000)
 *      DRY_RUN=1
 *      FINNHUB_API_KEY (optional — use Finnhub instead of Yahoo)
 *      OPENROUTER_API_KEY (optional — LLM analysis direct, off by default)
 *      OPENROUTER_GATEWAY_URL or OPENROUTER_CONNECTION_ID (optional —
 *        LLM analysis via the Sprites OpenRouter connector; wins over the
 *        direct key when set, no key in the Sprite. Managed connector
 *        needs no key at all. Gateway base:
 *        https://api.sprites.dev/v1/gateway/openrouter/<connection_id>)
 *      OPENROUTER_MODEL (default openrouter/free — the Free Models Router,
 *        auto-picks a free model, $0; note openrouter/auto is NOT free, it
 *        routes to paid models and bills at their rate)
 *      FIRECRAWL_GATEWAY_URL or FIRECRAWL_CONNECTION_ID (optional —
 *        news via the Sprites Firecrawl connector; wins over the direct
 *        key when set, no key in the Sprite. Gateway base:
 *        https://api.sprites.dev/v1/gateway/firecrawl/<connection_id>,
 *        search path /v2/search)
 *      PINECONE_GATEWAY_URL or PINECONE_CONNECTION_ID (optional — agent
 *        memory via the Sprites Pinecone connector; off by default, the
 *        agent runs rule-only when it is absent, see agent/pinecone.js)
 *      BUY_DIP_PCT (default 2) / SELL_GAIN_PCT (default 3)
 *      SLEEP_AFTER_TRADE_MS (default 300000 = 5 min)
 *   No per-trade cap: a BUY uses ALL available cash (see decide()).
 *
 * Virtual wallet book ($1,000, hash-chained ledger — see
 * lib/wallet.ts and agent/README.md "Virtual wallet book"):
 *   The agent's cash is the WALLET balance (GET /api/wallet), NOT the
 *   old $100k portfolio cash in /api/portfolio. Every trade it posts is
 *   booked in the wallet right after: BUY → DEBIT, SELL → CREDIT, via
 *   POST /api/wallet/entry (balanceAfter + hash computed server-side).
 *   If the wallet entry fails, the trade is NOT booked — the agent logs
 *   an error and does not claim the trade is in the book. The 8 seed
 *   trades predate the wallet and are NOT in its ledger.
 *
 *   ENFORCEMENT (added 29 Nov 2026): the wallet is the ENFORCER, not just
 *   a record. POST /api/trades checks the wallet server-side before
 *   recording anything — a BUY larger than the wallet balance is REJECTED
 *   (HTTP 402 "insufficient wallet balance"), a SELL larger than the
 *   holding is REJECTED (HTTP 400 "insufficient holdings") — and the
 *   trade + wallet DEBIT/CREDIT are written atomically in that one call.
 *   The agent never books the wallet separately (POST /api/wallet/entry
 *   rejects source "agent" so the money can't be double-booked).
 *   A wallet rejection is a HARD STOP: the agent logs it, posts an error
 *   activity entry, and does NOT retry — not with a smaller amount, and
 *   never claims the trade succeeded.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import * as Tools from "./tools.js";
import * as Pinecone from "./pinecone.js";

// PICK-ONE universe — exactly these 6, in the user's listed order.
// The 5 stocks are whole-share equities/ETF; BTC-USD is crypto,
// fractional to 4dp (never whole — one coin costs far more than either book).
const SYMBOLS = [
  { symbol: "TSLA", name: "Tesla Inc.", crypto: false, decimals: 0 },
  { symbol: "NVDA", name: "NVIDIA Corp.", crypto: false, decimals: 0 },
  { symbol: "ANT", name: "Anthropic", crypto: false, decimals: 0 },
  { symbol: "GLD", name: "SPDR Gold Shares", crypto: false, decimals: 0 },
  { symbol: "AAPL", name: "Apple Inc.", crypto: false, decimals: 0 },
  { symbol: "BTC-USD", name: "Bitcoin", crypto: true, decimals: 4 },
];

const BUY_DIP_PCT = Number(process.env.BUY_DIP_PCT || 2); // buy when down >= this % vs prev close
const SELL_GAIN_PCT = Number(process.env.SELL_GAIN_PCT || 3); // sell when up >= this % vs avg cost
const SLEEP_AFTER_TRADE_MS = Number(process.env.SLEEP_AFTER_TRADE_MS || 5 * 60 * 1000); // 5 min wakeup

// CAPITAL SPLIT — 70% short-term, 30% long-term (user's rule, 29 Nov 2026).
// Two books inside the one $1,000 wallet. A symbol can never be in both
// books at once, so every holding (and every chart line) belongs to exactly
// one book. SHORT ($700): the existing fast rule (dip >= 2%, sell +3% or
// stop). LONG ($300): one position, strongest 1y uptrend (score >= 50),
// sell +10%, stop -5%, or when the 1y trend turns down.
const START_CAPITAL = 1000;
const SHORT_PCT = 70;
const LONG_PCT = 30;
const SHORT_CAPITAL = (START_CAPITAL * SHORT_PCT) / 100; // $700
const LONG_CAPITAL = (START_CAPITAL * LONG_PCT) / 100; // $300
const LONG_TREND_MIN = 50; // 1y trend score to open a long position
const LONG_TAKE_PROFIT_PCT = 10;
const LONG_STOP_PCT = 5; // long stop = entry - 5%
const LONG_TREND_EXIT = 0; // sell the long position if 1y trend score falls below this

// MISSION — grow the starting $1,000 as much as possible, for people in
// need. Targets in order; crossing one means a gift goes to people in need.
const MISSION_TARGETS = [1500, 2000, 3000, 5000, 10000, 100000];
const MISSION =
  "Grow the starting $1,000 as much as possible. The money is for people in need: " +
  "when the portfolio crosses a target — $1,500 first, then $2,000, $3,000, $5,000, $10,000, $100,000 — " +
  "a gift goes to people in need. Trade to reach the next target.";
// No per-trade cap (MAX_TRADE_USD removed at the user's request): a BUY
// uses ALL available cash. The only limits left are the hard guards —
// never spend more than the cash on hand, never go negative, never sell
// what isn't held. If cash is $0, no BUY can fire.
const RULE_MODEL = "rule-based (no LLM)";

const args = process.argv.slice(2);
const ONCE = args.includes("--once");
const DRY_RUN = args.includes("--dry-run") || process.env.DRY_RUN === "1";
const intervalIdx = args.indexOf("--interval-ms");
const intervalFlag = intervalIdx >= 0 ? args[intervalIdx + 1] : undefined;
const dashboardIdx = args.indexOf("--dashboard");
const dashboardFlag = dashboardIdx >= 0 ? args[dashboardIdx + 1] : undefined;
const DASHBOARD_URL = (dashboardFlag || process.env.DASHBOARD_URL || "http://localhost:3000").replace(/\/$/, "");
const INTERVAL_MS = Number(intervalFlag || process.env.AGENT_INTERVAL_MS || 60000);

// ---------------------------------------------------------------------------
// Agent work directory — the agent's own filing cabinet on disk (inside the
// Sprite, never committed: agent/work/ is gitignored). Everything the agent
// learns and decides lands here so a restart, a demo, or a judge can see
// the whole trail, not just the dashboard:
//   work/cycles.jsonl     one JSON line per cycle (quotes, ranking, decision)
//   work/decisions.jsonl  one JSON line per trade decision (with news cited)
//   work/state.json       last cycle summary + cooldownUntil + open trades
//   work/context.md/.json compacted working context after each trade
//   work/news/<SYM>.json  cached Firecrawl headlines per symbol (30 min)
//   work/trades/<id>/     one directory per trade (trade.md + data.json)
// ---------------------------------------------------------------------------
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORK_DIR = process.env.AGENT_WORK_DIR || path.join(__dirname, "work");
function ensureWorkDir() {
  try {
    fs.mkdirSync(path.join(WORK_DIR, "news"), { recursive: true });
    fs.mkdirSync(path.join(WORK_DIR, "trades"), { recursive: true });
  } catch { /* journaling is best-effort; a cycle never fails over it */ }
}
function journal(file, record) {
  try {
    fs.appendFileSync(path.join(WORK_DIR, file), JSON.stringify(record) + "\n");
  } catch { /* best-effort */ }
}

// Persistent agent state (survives restarts): the post-trade sleep
// (cooldownUntil), the open trades (symbol -> { tradeId, entry, qty,
// stop, target, book }), the per-book cash (short $700 / long $300 at the
// start — updated on every trade the agent posts), and the mission
// milestones already hit.
let agentState = { cooldownUntil: 0, openTrades: {}, milestonesHit: [], books: { short: { cash: SHORT_CAPITAL }, long: { cash: LONG_CAPITAL } } };
function loadAgentState() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(WORK_DIR, "state.json"), "utf-8"));
    const bookCash = (v, dflt) => (typeof v === "number" && v >= 0 ? v : dflt);
    agentState = {
      cooldownUntil: typeof s.cooldownUntil === "number" ? s.cooldownUntil : 0,
      openTrades: s.openTrades && typeof s.openTrades === "object" ? s.openTrades : {},
      milestonesHit: Array.isArray(s.milestonesHit) ? s.milestonesHit : [],
      books: {
        short: { cash: bookCash(s.books?.short?.cash, SHORT_CAPITAL) },
        long: { cash: bookCash(s.books?.long?.cash, LONG_CAPITAL) },
      },
    };
  } catch { agentState = { cooldownUntil: 0, openTrades: {}, milestonesHit: [], books: { short: { cash: SHORT_CAPITAL }, long: { cash: LONG_CAPITAL } } }; }
}
function saveState(state) {
  try {
    fs.writeFileSync(
      path.join(WORK_DIR, "state.json"),
      JSON.stringify({ ...state, cooldownUntil: agentState.cooldownUntil, openTrades: agentState.openTrades, milestonesHit: agentState.milestonesHit, books: agentState.books }, null, 2),
    );
  } catch { /* best-effort */ }
}

// MISSION milestones — when the portfolio total crosses a target, the
// agent posts a `milestone` activity entry (a gift goes to people in
// need) and records it so it fires exactly once per target.
async function checkMilestones(totalValue) {
  for (const target of MISSION_TARGETS) {
    if (totalValue >= target && !agentState.milestonesHit.includes(target)) {
      agentState.milestonesHit.push(target);
      log(`  MILESTONE REACHED: portfolio $${totalValue} crossed $${target.toLocaleString()} — a gift goes to people in need`);
      await postActivity({
        tool: "milestone",
        model: RULE_MODEL,
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: 0,
        status: "ok",
        summary: `MILESTONE REACHED: portfolio $${totalValue.toLocaleString()} crossed the $${target.toLocaleString()} target — a gift goes to people in need`,
      });
      journal("decisions.jsonl", { type: "milestone", time: ts(), target, portfolioTotal: totalValue });
    }
  }
}
function nextMilestone() {
  return MISSION_TARGETS.find((t) => !agentState.milestonesHit.includes(t)) ?? null;
}

// ---------------------------------------------------------------------------
// Working context (in-memory) — the current cycle's observations + the last
// few cycle one-liners. This is what the LLM prompt is built from. After a
// trade it is REDUCED to a short summary (see reduceContext): the full
// history stays in the journal files, the working context stays small.
// ---------------------------------------------------------------------------
let contextLog = [];
function reduceContext(afterTrade) {
  const before = contextLog.length;
  const summary = {
    reducedAt: new Date().toISOString(),
    afterTrade: afterTrade ? `${afterTrade.side} ${afterTrade.qty} ${afterTrade.symbol} @ $${afterTrade.price}` : null,
    walletBalance: afterTrade?.walletAfter ?? null,
    openTrades: agentState.openTrades,
    recentCycles: contextLog.slice(-3),
  };
  try {
    fs.writeFileSync(path.join(WORK_DIR, "context.json"), JSON.stringify(summary, null, 2));
    const lines = [
      "# Agent context (compacted after a trade)",
      "",
      `- Reduced: ${new Date().toISOString()} — ${before} cycle entries -> summary`,
      afterTrade ? `- Last trade: ${afterTrade.side} ${afterTrade.qty} ${afterTrade.symbol} @ $${afterTrade.price} (id ${afterTrade.id})` : "- Last trade: none",
      afterTrade?.walletAfter !== undefined && afterTrade?.walletAfter !== null ? `- Wallet after: $${afterTrade.walletAfter}` : "",
      `- Open positions: ${Object.keys(agentState.openTrades).length ? Object.entries(agentState.openTrades).map(([sym, t]) => `${sym} ${t.qty} @ $${t.entry} (stop $${t.stop}, target $${t.target})`).join("; ") : "none"}`,
      `- Recent cycles: ${contextLog.slice(-3).join(" | ") || "none"}`,
      "",
      "Full history lives in cycles.jsonl / decisions.jsonl / trades/.",
    ].filter(Boolean);
    fs.writeFileSync(path.join(WORK_DIR, "context.md"), lines.join("\n") + "\n");
  } catch { /* best-effort */ }
  contextLog = [];
  newsCache.clear();
  log(`  context reduced: ${before} entries -> summary (context.md) + news cache cleared`);
}

// ---------------------------------------------------------------------------
// Trade directory — one folder per trade, work/trades/<tradeId>/:
//   trade.md  human-readable reason (why bought now / why sold, TP or SL,
//             news cited, tool readings, entry + exit + realised P&L)
//   data.json structured record. A SELL updates the matching BUY folder.
// ---------------------------------------------------------------------------
function writeTradeDir(trade, info) {
  const dir = path.join(WORK_DIR, "trades", String(trade.id));
  const data = {
    id: trade.id,
    symbol: trade.symbol,
    side: trade.side,
    qty: trade.qty,
    price: trade.price,
    totalUsd: trade.totalUsd,
    time: trade.time,
    reason: info.reason,
    newsCited: info.newsCited || [],
    tools: info.tools || {},
    stop: info.stop ?? null,
    target: info.target ?? null,
    exitKind: info.exitKind ?? null,
    status: "open",
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "data.json"), JSON.stringify(data, null, 2));
    const md = [
      `# ${trade.side} ${trade.qty} ${trade.symbol} @ $${trade.price}`,
      "",
      `- Trade id: ${trade.id}`,
      `- Time: ${trade.time}`,
      `- Total: $${trade.totalUsd}`,
      `- Reason: ${info.reason}`,
      info.stop !== undefined && info.stop !== null ? `- Stop-loss: $${info.stop} (set at entry)` : "",
      info.target !== undefined && info.target !== null ? `- Target: $${info.target}` : "",
      info.tools && Object.keys(info.tools).length ? `- Tools: ${Object.entries(info.tools).map(([k, v]) => `${k}: ${typeof v === "object" ? v.summary || JSON.stringify(v) : v}`).join(" | ")}` : "",
      info.newsCited?.length ? `- News cited: ${info.newsCited.map((t) => `"${t}"`).join("; ")}` : "",
      "",
      "## Exit",
      "",
      "Not exited yet.",
      "",
    ].filter(Boolean);
    fs.writeFileSync(path.join(dir, "trade.md"), md.join("\n") + "\n");
  } catch { /* best-effort */ }
  return dir;
}

function closeTradeDir(openTrade, sellTrade, realisedUsd) {
  const dir = path.join(WORK_DIR, "trades", String(openTrade.tradeId));
  try {
    const dataPath = path.join(dir, "data.json");
    const data = JSON.parse(fs.readFileSync(dataPath, "utf-8"));
    data.status = "closed";
    data.exit = { tradeId: sellTrade.id, side: sellTrade.side, qty: sellTrade.qty, price: sellTrade.price, totalUsd: sellTrade.totalUsd, time: sellTrade.time, exitKind: sellTrade.exitKind || "take-profit", realisedUsd };
    fs.writeFileSync(dataPath, JSON.stringify(data, null, 2));
    const mdPath = path.join(dir, "trade.md");
    const md = fs.readFileSync(mdPath, "utf-8").replace("Not exited yet.", [
      `- Exit: SELL ${sellTrade.qty} @ $${sellTrade.price} on ${sellTrade.time} (${sellTrade.exitKind || "take-profit"})`,
      `- Realised P&L: $${realisedUsd.toFixed(2)}`,
      `- Exit reason: ${sellTrade.reason || ""}`,
    ].join("\n"));
    fs.writeFileSync(mdPath, md);
  } catch { /* best-effort */ }
}

// ---------------------------------------------------------------------------
// Firecrawl news — the agent's eyes on the market. One search per symbol
// (company name + ticker), top 3 headlines, cached 30 min per symbol on
// disk + in memory so a 60s cycle does not burn 5 searches a minute.
// News is ADVISORY: it goes into the cycle log, the Agent chat, and the
// LLM's prompt — the rule (SELL >=3% / BUY dip >=2%) still makes the
// trade decision. No key = no news, rule-only, no crash.
// ---------------------------------------------------------------------------
const FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY || "";

// ---------------------------------------------------------------------------
// Sprites gateway routes — OpenRouter + Firecrawl via the Fly Sprites
// connector gateway (no keys in the Sprite), same pattern as
// agent/pinecone.js:
//   OPENROUTER_GATEWAY_URL = https://api.sprites.dev/v1/gateway/openrouter/<connection_id>
//   FIRECRAWL_GATEWAY_URL  = https://api.sprites.dev/v1/gateway/firecrawl/<connection_id>
// Or set just the connection id (OPENROUTER_CONNECTION_ID /
// FIRECRAWL_CONNECTION_ID) and the base URL is built from it. The gateway
// wins over a direct key when both are set; with neither set the feature
// is off (rule-only / no news). No Authorization header is ever sent to
// the gateway — it identifies the Sprite from Fly.io's request signature
// and attaches the stored credential. Docs: docs.fly.io/sprites/concepts/
// connectors (gateway shape) and the Fly ecosystem page "Use Sprites with
// Firecrawl" (only POST /v2/scrape, /v2/search, /v2/map and GET
// /v2/team/credit-usage are forwarded — the agent uses /v2/search, the
// same path as its direct call).
// ---------------------------------------------------------------------------
const OPENROUTER_GATEWAY_BASE = (process.env.OPENROUTER_GATEWAY_URL || "").replace(/\/$/, "") ||
  (process.env.OPENROUTER_CONNECTION_ID
    ? `https://api.sprites.dev/v1/gateway/openrouter/${process.env.OPENROUTER_CONNECTION_ID}`
    : "");
const FIRECRAWL_GATEWAY_BASE = (process.env.FIRECRAWL_GATEWAY_URL || "").replace(/\/$/, "") ||
  (process.env.FIRECRAWL_CONNECTION_ID
    ? `https://api.sprites.dev/v1/gateway/firecrawl/${process.env.FIRECRAWL_CONNECTION_ID}`
    : "");

// Short, safe identifier for logs (connection id prefix only — never the
// full gateway URL, which is not a secret by itself but stays out of logs).
function gatewayLabel(base) {
  if (!base) return "none";
  const tail = base.split("/").pop() || "";
  return tail.length > 8 ? `${tail.slice(0, 4)}…${tail.slice(-4)}` : tail || "set";
}

// OpenRouter route: "gateway" | "direct" | "off".
function openRouterRoute() {
  if (OPENROUTER_GATEWAY_BASE) return "gateway";
  if (process.env.OPENROUTER_API_KEY) return "direct";
  return "off";
}

const NEWS_CACHE_TTL_MS = 30 * 60 * 1000;
const newsCache = new Map();
// A gateway failure is logged once, then news is skipped quietly for the
// rest of the run (the cycle never blocks on news).
let firecrawlGatewayWarned = false;
async function getNews(def) {
  const viaGateway = Boolean(FIRECRAWL_GATEWAY_BASE);
  if (!FIRECRAWL_API_KEY && !viaGateway) return { items: [], fresh: false, disabled: true };
  const cached = newsCache.get(def.symbol);
  if (cached && Date.now() - cached.at < NEWS_CACHE_TTL_MS) {
    return { items: cached.items, fresh: false };
  }
  try {
    const url = viaGateway ? `${FIRECRAWL_GATEWAY_BASE}/v2/search` : "https://api.firecrawl.dev/v2/search";
    const headers = { "Content-Type": "application/json" };
    if (!viaGateway) headers.Authorization = `Bearer ${FIRECRAWL_API_KEY}`;
    const { data } = await fetchJson(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ query: `${def.name} ${def.symbol} stock news`, limit: 3, sources: [{ type: "news" }] }),
    });
    const items = (data?.data?.news || data?.news || []).slice(0, 3).map((n) => ({
      title: n.title || "",
      url: n.url || "",
      date: n.date || "",
      snippet: (n.snippet || "").replace(/\s+/g, " ").slice(0, 180),
    }));
    newsCache.set(def.symbol, { at: Date.now(), items });
    try {
      fs.writeFileSync(
        path.join(WORK_DIR, "news", `${def.symbol}.json`),
        JSON.stringify({ symbol: def.symbol, fetchedAt: new Date().toISOString(), items }, null, 2),
      );
    } catch { /* cache file is best-effort */ }
    return { items, fresh: true };
  } catch (err) {
    if (viaGateway) {
      if (!firecrawlGatewayWarned) {
        firecrawlGatewayWarned = true;
        log(`  news ${def.symbol}: Firecrawl gateway failed (${err.message}) — news skipped, will not log again`);
      }
    } else {
      log(`  news ${def.symbol}: Firecrawl failed (${err.message}) — continuing without fresh news`);
    }
    return { items: cached?.items || [], fresh: false };
  }
}

if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node agent/index.js [--once] [--dry-run] [--interval-ms N] [--dashboard URL]");
  console.log("Env: DASHBOARD_URL, AGENT_INTERVAL_MS, DRY_RUN, FINNHUB_API_KEY,");
  console.log("     BUY_DIP_PCT, SELL_GAIN_PCT, SLEEP_AFTER_TRADE_MS (default 300000)");
  console.log("     OPENROUTER_API_KEY (direct) or OPENROUTER_GATEWAY_URL /");
  console.log("     OPENROUTER_CONNECTION_ID (Sprites gateway, preferred), OPENROUTER_MODEL");
  console.log("     FIRECRAWL_API_KEY (direct) or FIRECRAWL_GATEWAY_URL /");
  console.log("     FIRECRAWL_CONNECTION_ID (Sprites gateway, preferred; news off when unset)");
  console.log("     PINECONE_GATEWAY_URL / PINECONE_CONNECTION_ID (memory; off when unset)");
  console.log("     AGENT_WORK_DIR (default agent/work/)");
  console.log("     No per-trade cap: BUY uses ALL available cash; SELL sells the whole holding.");
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = () => new Date().toISOString();
const log = (...m) => console.log(`[${ts()}]`, ...m);

async function fetchJson(url, opts = {}) {
  const t0 = Date.now();
  const res = await fetch(url, {
    ...opts,
    headers: { "User-Agent": "TradeSprite-Agent/1.0 (paper trading demo)", ...(opts.headers || {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    // Keep the server's error body — wallet rejections (HTTP 402/400)
    // carry the exact reason and numbers, and the agent logs them verbatim.
    const body = await res.text().catch(() => "");
    const err = new Error(`HTTP ${res.status} from ${url}: ${body.slice(0, 300)}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return { data: await res.json(), latencyMs: Date.now() - t0 };
}

// ---------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------

/**
 * Yahoo Finance chart API — no key. Returns the last close when the market is closed.
 * Prev close comes from the previous completed daily candle (closes[-2]):
 * meta.chartPreviousClose was found inconsistent with the candles (AAPL
 * meta $349.21 vs the 25 Nov candle close $355.58; ANT meta $97.17 is the
 * 19 Nov IPO-day close, not the previous trading day). Falls back to meta
 * only when fewer than 2 candles exist — for ANT, listed 19 Nov 2026,
 * the 5-day range holds just 5 candles, which is enough.
 */
async function quoteFromYahoo(symbol, isCrypto = false) {
  const url = `https://query2.finance.yahoo.com/v8/finance/chart/${symbol}?range=5d&interval=1d`;
  const { data, latencyMs } = await fetchJson(url);
  const result = data?.chart?.result?.[0];
  const meta = result?.meta;
  if (!meta || typeof meta.regularMarketPrice !== "number") throw new Error("Yahoo: no price in response");
  const closes = (result?.indicators?.quote?.[0]?.close || []).filter((c) => typeof c === "number");
  // Last candle is the latest close; the one before it is the previous
  // completed trading day's close.
  let prevClose = closes.length >= 2 ? closes[closes.length - 2] : meta.chartPreviousClose;
  if (typeof prevClose !== "number" || prevClose <= 0) throw new Error("Yahoo: no prev close in response");
  const asOf = new Date((meta.regularMarketTime || 0) * 1000);
  return {
    symbol,
    price: meta.regularMarketPrice,
    prevClose,
    asOf,
    latencyMs,
    source: "Yahoo Finance",
    crypto: isCrypto,
  };
}

/** Finnhub — only used when FINNHUB_API_KEY is set. Plain equity/ETF
 *  symbols (TSLA, NVDA, ANT, GLD, AAPL) resolve directly. */
async function quoteFromFinnhub(symbol, isCrypto = false) {
  const key = process.env.FINNHUB_API_KEY;
  const url = `https://finnhub.io/api/v1/quote?symbol=${symbol}&token=${encodeURIComponent(key)}`;
  const { data, latencyMs } = await fetchJson(url);
  if (typeof data.c !== "number" || data.c <= 0) throw new Error("Finnhub: no price in response");
  return {
    symbol,
    price: data.c,
    prevClose: data.pc,
    asOf: new Date((data.t || 0) * 1000),
    latencyMs,
    source: "Finnhub",
    crypto: isCrypto,
  };
}

/**
 * Last-resort replay: dashboard's last-known prevClose with a tiny
 * deterministic drift (<=0.2%, derived from symbol + day, not random).
 * Labelled as a replay everywhere it is used.
 */
async function quoteFromReplay(symbol, isCrypto = false) {
  const { data } = await fetchJson(`${DASHBOARD_URL}/api/prices`);
  const row = data?.prices?.find((p) => p.symbol === symbol);
  if (!row || typeof row.prevClose !== "number") throw new Error("Replay: no prevClose on dashboard");
  const seed = [...symbol].reduce((a, c) => a + c.charCodeAt(0), 0) + new Date().getUTCDate();
  const drift = ((seed % 41) - 20) / 10000; // -0.20% .. +0.20%
  return {
    symbol,
    price: +(row.prevClose * (1 + drift)).toFixed(2),
    prevClose: row.prevClose,
    asOf: new Date(),
    latencyMs: 0,
    source: "Replay of last close (Yahoo/Finnhub unreachable)",
    crypto: isCrypto,
  };
}

async function getQuote(def) {
  const { symbol, crypto } = def;
  const useFinnhub = !!process.env.FINNHUB_API_KEY;
  try {
    return useFinnhub ? await quoteFromFinnhub(symbol, crypto) : await quoteFromYahoo(symbol, crypto);
  } catch (err) {
    log(`  quote ${symbol}: ${useFinnhub ? "Finnhub" : "Yahoo"} failed (${err.message}) — trying the other source`);
    try {
      return useFinnhub ? await quoteFromYahoo(symbol, crypto) : await quoteFromFinnhub(symbol, crypto).catch(() => {
        throw new Error("no Finnhub key");
      });
    } catch {
      log(`  quote ${symbol}: both live sources failed — replay fallback`);
      return quoteFromReplay(symbol, crypto);
    }
  }
}

function marketLabel(quote) {
  const ageMin = Math.round((Date.now() - quote.asOf.getTime()) / 60000);
  // Crypto trades 24/7: a fresh quote is live even on a weekend. Stocks are
  // closed on weekends and a quote older than ~6h is the last close.
  const closed = quote.source.startsWith("Replay")
    || (quote.crypto ? ageMin > 120 : ageMin > 360 || [0, 6].includes(new Date().getUTCDay()));
  const dateStr = quote.asOf.toISOString().slice(0, 10);
  return closed
    ? `${quote.source} — ${dateStr} close, market closed (replay, NOT live)`
    : `${quote.source} — live, as of ${quote.asOf.toISOString()}`;
}

// ---------------------------------------------------------------------------
// Quantity helpers — stocks are whole shares, BTC is fractional to 4dp.
// ---------------------------------------------------------------------------

function symbolDef(symbol) {
  return SYMBOLS.find((s) => s.symbol === symbol) ?? { symbol, crypto: false, decimals: 0 };
}

/** Round a quantity down to the symbol's precision (floor, never up). */
function roundQty(def, qty) {
  const factor = 10 ** def.decimals;
  return Math.floor(qty * factor) / factor;
}

function minQty(def) {
  return def.decimals > 0 ? 1 / 10 ** def.decimals : 1;
}

function fmtQty(def, qty) {
  return def.decimals > 0 ? qty.toFixed(def.decimals) : String(qty);
}

// LONG-book buys are fractional to 3dp (paper trading): one AAPL share
// costs more than the $300 long book, so a whole-share long book could
// only ever buy NVDA/ANT. A long position sells with its exact qty, so a
// fractional long holding always sells in full. BTC keeps its own 4dp
// (never coarser): longQtyDef takes the finer of the two precisions.
const LONG_QTY_DECIMALS = 3;
function longQtyDef(def) {
  return { ...def, decimals: Math.max(LONG_QTY_DECIMALS, def.decimals) };
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

async function getPortfolio() {
  const { data } = await fetchJson(`${DASHBOARD_URL}/api/portfolio`);
  return data;
}

// ---------------------------------------------------------------------------
// FULL DATA API — GET /api/agent/state: one call for the whole book AND the
// whole market picture (portfolio + wallet + per-holding performance +
// recent trades + prices + chart block). Preferred over the separate
// /api/portfolio + /api/wallet calls; falls back to them if the endpoint
// is missing (e.g. dashboard deploy lagging behind).
// ---------------------------------------------------------------------------
async function getAgentState() {
  const { data } = await fetchJson(`${DASHBOARD_URL}/api/agent/state`);
  if (!data?.portfolio || !data?.wallet) throw new Error("incomplete /api/agent/state response");
  return data;
}

// ---------------------------------------------------------------------------
// Virtual wallet book — the agent's cash is the wallet balance.
// GET /api/wallet first; if the dashboard is unreachable, fall back to
// reading data/wallet.json directly (agent runs from the repo folder).
// Throws if neither works — the agent must NOT trade on a guessed balance.
// ---------------------------------------------------------------------------
async function getWalletCash() {
  try {
    const { data } = await fetchJson(`${DASHBOARD_URL}/api/wallet`);
    if (typeof data?.balance !== "number") throw new Error("no balance in /api/wallet response");
    return { balance: data.balance, entries: data.entries?.length ?? 0, verified: data.verification?.ok === true };
  } catch (apiErr) {
    try {
      const here = path.dirname(fileURLToPath(import.meta.url));
      const walletPath = path.join(here, "..", "data", "wallet.json");
      const w = JSON.parse(fs.readFileSync(walletPath, "utf-8"));
      if (typeof w?.balance !== "number") throw new Error("no balance in wallet.json");
      log(`  wallet: API unreachable (${apiErr.message}) — read data/wallet.json directly`);
      return { balance: w.balance, entries: w.entries?.length ?? 0, verified: false };
    } catch {
      throw new Error(`cannot read wallet balance (API: ${apiErr.message}; local file also unreadable)`);
    }
  }
}

/**
 * Post a trade. POST /api/trades enforces the wallet server-side and
 * books the wallet DEBIT/CREDIT atomically with the trade — the agent
 * never books the wallet separately.
 *
 * Returns { trade, walletEntry } on success, or
 * { rejected: true, status, message } on a wallet rejection (HTTP 402
 * insufficient balance / 400 insufficient holdings). A rejection is a
 * HARD STOP for the caller: no retry, no smaller trade, no success claim.
 */
async function postTrade({ symbol, side, qty, price, reason, book }, llm) {
  if (DRY_RUN) {
    log(`  [dry-run] trade NOT posted: ${side} ${qty} ${symbol} @ $${price} (${(book || "short").toUpperCase()} book) — ${reason}`);
    return null;
  }
  try {
    // Pass the cycle's REAL LLM usage through when one actually ran
    // (llmAnalysis return); otherwise send nothing and the server
    // records the trade as rule-based, 0 tokens. Never fabricate
    // model/token numbers here.
    const body = { symbol, side, qty, price, reason, tool: "execute_paper_trade", book: book === "long" ? "long" : "short" };
    if (llm) {
      body.model = llm.model;
      body.promptTokens = llm.promptTokens;
      body.completionTokens = llm.completionTokens;
    }
    const { data } = await fetchJson(`${DASHBOARD_URL}/api/trades`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { trade: data.trade, walletEntry: data.walletEntry ?? null };
  } catch (err) {
    return { rejected: true, status: err.status ?? 0, message: err.message };
  }
}

async function postActivity({ tool, model, promptTokens, completionTokens, latencyMs, status, summary }) {
  if (DRY_RUN) {
    log(`  [dry-run] activity NOT posted: ${tool} — ${summary}`);
    return null;
  }
  const { data } = await fetchJson(`${DASHBOARD_URL}/api/activity`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tool, model, promptTokens, completionTokens, latencyMs, status, summary }),
  });
  return data.activity;
}

// ---------------------------------------------------------------------------
// Optional LLM analysis (only when OPENROUTER_API_KEY or the Sprites
// OpenRouter gateway is set — gateway wins when both are set).
// Advisory only — the rule below still makes the trade decision.
// Returns real usage or null. The prompt is built from the REDUCED
// working context (last few cycle one-liners) + the tool observations,
// never the full journal.
// ---------------------------------------------------------------------------
async function llmAnalysis(quotes, holdings, newsDigest = "", toolDigest = "", missionLine = "", memoryDigest = "") {
  const route = openRouterRoute();
  if (route === "off") return null;
  const model = process.env.OPENROUTER_MODEL || "openrouter/free";
  try {
    const lines = quotes.map((q) => {
      const h = holdings[q.symbol];
      return `${q.symbol}: $${q.price} (prev close $${q.prevClose}), holding ${h ? `${h.qty} @ avg $${h.avgPrice}` : "none"}`;
    });
    const newsBlock = newsDigest ? `\nLatest headlines (Firecrawl news):\n${newsDigest}` : "";
    const toolBlock = toolDigest ? `\nTool readings:\n${toolDigest}` : "";
    const memoryBlock = memoryDigest ? `\nMemory (Pinecone — similar past trades, advisory only):\n${memoryDigest}` : "";
    const contextBlock = contextLog.length ? `\nRecent context:\n${contextLog.slice(-5).join("\n")}` : "";
    const missionBlock = missionLine ? `\nMission: ${missionLine}` : "";
    // Gateway route: no Authorization header — the gateway attaches the
    // stored credential. Direct route: Bearer key as before.
    const url = route === "gateway" ? `${OPENROUTER_GATEWAY_BASE}/v1/chat/completions` : "https://openrouter.ai/api/v1/chat/completions";
    const headers = {
      "Content-Type": "application/json",
      "HTTP-Referer": DASHBOARD_URL,
      "X-Title": "Trade Sprite (paper trading demo)",
    };
    if (route === "direct") headers.Authorization = `Bearer ${process.env.OPENROUTER_API_KEY}`;
    const { data } = await fetchJson(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        // Fallbacks, tried in order if the router's pick is down or
        // rate-limited, so the call does not fail on one bad free model.
        // All were free in the live OpenRouter catalog on 29 Nov 2026
        // (gemma-4-31b-it:free was verified with a real call that day).
        // Flint first — the user's pick.
        models: [
          "recursive/flint-v1.0:free",
          "google/gemma-4-31b-it:free",
          "google/gemma-4-26b-a4b-it:free",
          "liquid/lfm-3-1.7b:free",
        ],
        messages: [
          { role: "system", content: `You are a paper-trading assistant. ${MISSION} Reply in one short sentence per stock: BUY, SELL or HOLD and why. No real money is involved.` },
          { role: "user", content: `Quotes (TSLA, NVDA, ANT, GLD, AAPL, BTC-USD — paper trading, Friday-close replay, US market closed; BTC is live 24/7):\n${lines.join("\n")}${newsBlock}${toolBlock}${memoryBlock}${contextBlock}${missionBlock}\nRule: score all 6, SELL first if a holding is up >=3% vs avg cost or at its stop-loss, else BUY the biggest dip >=2% vs prev close. At most 1 trade.` },
        ],
        max_tokens: 300,
      }),
    });
    const usage = data?.usage || {};
    // The Free Router picks a different free model per call; report the
    // model that actually served this request, not the router slug.
    const servedModel = data?.model || model;
    return {
      model: `${servedModel} (via OpenRouter)`,
      promptTokens: usage.prompt_tokens || 0,
      completionTokens: usage.completion_tokens || 0,
      text: data?.choices?.[0]?.message?.content?.trim().slice(0, 300) || "",
    };
  } catch (err) {
    log(`  OpenRouter analysis failed via ${route} (${err.message}) — falling back to rule-only, 0 tokens`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// PICK-ONE decision — score all 6 symbols on the same rule, trade at most
// one. Two books, 70% short / 30% long. Priority: (0) TAKE-LOSS — a holding
// at/below its recorded stop (either book); (1) TAKE-PROFIT — short holding
// up >= 3%, long holding up >= 10%, biggest gain wins; (2) LONG TREND
// BREAK — a long holding whose 1y trend score turned down (< 0);
// (3) BUY SHORT — biggest dip >= 2%, all-in the SHORT book cash ($700);
// (4) BUY LONG — strongest 1y uptrend (score >= 50), all-in the LONG book
// cash ($300). A symbol held in one book is never bought in the other.
// Every outcome logs the full ranking so the pick — or the no-trade — is
// auditable. `stops` maps symbol -> { stop, tradeId, book } from the
// open-trade records; `books` is { short: { cash }, long: { cash } };
// `trendScores` maps symbol -> 1y trend score (-100..+100).
// ---------------------------------------------------------------------------

function decide(quotes, portfolio, stops = {}, books = null, trendScores = {}) {
  const holdings = {};
  for (const h of portfolio.holdings || []) holdings[h.symbol] = h;
  const bookCash = {
    short: books?.short && typeof books.short.cash === "number" ? books.short.cash : SHORT_CAPITAL,
    long: books?.long && typeof books.long.cash === "number" ? books.long.cash : LONG_CAPITAL,
  };
  const bookOf = (symbol) => stops[symbol]?.book ?? holdings[symbol]?.book ?? null;

  // Score every quoted symbol once, in universe order.
  const scored = quotes.map((q) => {
    const holding = holdings[q.symbol] || null;
    const dipPct = ((q.price - q.prevClose) / q.prevClose) * 100;
    const gainPct = holding ? ((q.price - holding.avgPrice) / holding.avgPrice) * 100 : null;
    return { q, def: symbolDef(q.symbol), dipPct, gainPct, holding, book: bookOf(q.symbol), sourceNote: marketLabel(q) };
  });
  const fmtDip = (s) => `${s.q.symbol} ${s.dipPct >= 0 ? "+" : ""}${s.dipPct.toFixed(1)}% dip`;
  const fmtGain = (s) =>
    s.gainPct === null ? `${s.q.symbol} no holding` : `${s.q.symbol} ${s.gainPct >= 0 ? "+" : ""}${s.gainPct.toFixed(1)}% vs avg cost`;
  const ranking =
    `RANKING (6 symbols) — SELL by gain: ${scored.map(fmtGain).join(", ")} | ` +
    `BUY by dip: ${[...scored].sort((a, b) => a.dipPct - b.dipPct).map(fmtDip).join(", ")}`;
  const others = (picked) =>
    scored
      .filter((s) => s.q.symbol !== picked)
      .map((s) => `${s.q.symbol} ${s.dipPct >= 0 ? "+" : ""}${s.dipPct.toFixed(1)}% dip${s.gainPct === null ? "" : `, ${s.gainPct >= 0 ? "+" : ""}${s.gainPct.toFixed(1)}% vs cost`}`)
      .join("; ");

  // 0) TAKE-LOSS first — risk control: a holding at or below the stop set
  // at its entry (entry − 1.5× ATR) is sold immediately.
  const stopCandidates = scored
    .filter((s) => s.holding && stops[s.q.symbol] && s.q.price <= stops[s.q.symbol].stop)
    .sort((a, b) => (a.q.price - stops[a.q.symbol].stop) - (b.q.price - stops[b.q.symbol].stop));
  if (stopCandidates.length > 0) {
    const s = stopCandidates[0];
    const qdef = s.book === "long" ? longQtyDef(s.def) : s.def;
    const qty = Math.max(minQty(qdef), roundQty(qdef, s.holding.qty));
    const qtyStr = fmtQty(qdef, qty);
    const stop = stops[s.q.symbol];
    return {
      symbol: s.q.symbol,
      side: "SELL",
      qty,
      price: s.q.price,
      book: s.book ?? "short",
      exitKind: "take-loss",
      reason:
        `SELL ${qtyStr} ${s.q.symbol} @ $${s.q.price} — TAKE-LOSS (${(s.book ?? "short").toUpperCase()} book): price hit the stop $${stop.stop} set at entry $${stop.entry} (${stop.basis === "support" ? "just below support" : stop.basis === "long-5pct" ? "entry - 5% (long stop)" : "entry − 1.5× ATR"}) ` +
        `— loss ${(s.gainPct !== null ? s.gainPct.toFixed(1) : "?")}% vs avg cost $${s.holding.avgPrice}, all-out. Others: ${others(s.q.symbol)}; price: ${s.sourceNote}`,
      detail: `PICK: SELL ${s.q.symbol} (TAKE-LOSS at stop $${stop.stop}, ${(s.book ?? "short").toUpperCase()} book) — ${ranking}`,
      ranking,
    };
  }

  if (stopCandidates.length > 0) {
    const s = stopCandidates[0];
    const qty = Math.max(minQty(s.def), roundQty(s.def, s.holding.qty));
    const qtyStr = fmtQty(s.def, qty);
    const stop = stops[s.q.symbol];
    return {
      symbol: s.q.symbol,
      side: "SELL",
      qty,
      price: s.q.price,
      book: s.book ?? "short",
      exitKind: "take-loss",
      reason:
        `SELL ${qtyStr} ${s.q.symbol} @ $${s.q.price} — TAKE-LOSS (${(s.book ?? "short").toUpperCase()} book): price hit the stop $${stop.stop} set at entry $${stop.entry} (${stop.basis === "support" ? "just below support" : stop.basis === "long-5pct" ? "entry - 5% (long stop)" : "entry − 1.5× ATR"}) ` +
        `— loss ${(s.gainPct !== null ? s.gainPct.toFixed(1) : "?")}% vs avg cost $${s.holding.avgPrice}, all-out. Others: ${others(s.q.symbol)}; price: ${s.sourceNote}`,
      detail: `PICK: SELL ${s.q.symbol} (TAKE-LOSS at stop $${stop.stop}, ${(s.book ?? "short").toUpperCase()} book) — ${ranking}`,
      ranking,
    };
  }

  // 1) TAKE-PROFIT — biggest gain among qualifying holdings wins.
  // Short book: >= 3%. Long book: >= 10%.
  const sellCandidates = scored
    .filter((s) => s.holding && s.gainPct >= (s.book === "long" ? LONG_TAKE_PROFIT_PCT : SELL_GAIN_PCT))
    .sort((a, b) => b.gainPct - a.gainPct);
  if (sellCandidates.length > 0) {
    const s = sellCandidates[0];
    const qdef = s.book === "long" ? longQtyDef(s.def) : s.def;
    const qty = Math.max(minQty(qdef), roundQty(qdef, s.holding.qty));
    const qtyStr = fmtQty(qdef, qty);
    const tpPct = s.book === "long" ? LONG_TAKE_PROFIT_PCT : SELL_GAIN_PCT;
    return {
      symbol: s.q.symbol,
      side: "SELL",
      qty,
      price: s.q.price,
      book: s.book ?? "short",
      exitKind: "take-profit",
      reason:
        `SELL ${qtyStr} ${s.q.symbol} @ $${s.q.price} — picked: biggest gain +${s.gainPct.toFixed(1)}% vs avg cost $${s.holding.avgPrice} ` +
        `(>=${tpPct}% take-profit rule, ${(s.book ?? "short").toUpperCase()} book, all-out — entire holding; SELL beats any BUY). Others: ${others(s.q.symbol)}; price: ${s.sourceNote}`,
      detail: `PICK: SELL ${s.q.symbol} (biggest gain +${s.gainPct.toFixed(1)}%, ${(s.book ?? "short").toUpperCase()} book, SELL priority) — ${ranking}`,
      ranking,
    };
  }

  // 2) LONG TREND BREAK — a long holding whose 1y trend turned down
  // (score < 0) is sold even below its +10% target; the long thesis is gone.
  const trendBreak = scored
    .filter((s) => s.holding && s.book === "long" && typeof trendScores[s.q.symbol] === "number" && trendScores[s.q.symbol] < LONG_TREND_EXIT)
    .sort((a, b) => trendScores[a.q.symbol] - trendScores[b.q.symbol]);
  if (trendBreak.length > 0) {
    const s = trendBreak[0];
    const qdef = longQtyDef(s.def);
    const qty = Math.max(minQty(qdef), roundQty(qdef, s.holding.qty));
    const qtyStr = fmtQty(qdef, qty);
    return {
      symbol: s.q.symbol,
      side: "SELL",
      qty,
      price: s.q.price,
      book: "long",
      exitKind: "trend-break",
      reason:
        `SELL ${qtyStr} ${s.q.symbol} @ $${s.q.price} — TREND BREAK (LONG book): 1y trend score ${trendScores[s.q.symbol]} turned down (< ${LONG_TREND_EXIT}), the long thesis is gone — all-out. Gain ${(s.gainPct !== null ? s.gainPct.toFixed(1) : "?")}% vs avg cost $${s.holding.avgPrice}. Others: ${others(s.q.symbol)}; price: ${s.sourceNote}`,
      detail: `PICK: SELL ${s.q.symbol} (TREND BREAK, LONG book, 1y trend ${trendScores[s.q.symbol]}) — ${ranking}`,
      ranking,
    };
  }

  // 3) BUY SHORT — biggest dip among qualifying symbols, first affordable
  // one. All-in the SHORT book cash ($700). Never buys a symbol already
  // held in either book.
  const buyCandidates = scored
    .filter((s) => !s.holding && s.dipPct <= -BUY_DIP_PCT)
    .sort((a, b) => a.dipPct - b.dipPct);
  for (const s of buyCandidates) {
    const affordable = roundQty(s.def, bookCash.short / s.q.price);
    if (affordable < minQty(s.def)) continue; // cannot afford even 1 share — try the next candidate
    const qtyStr = fmtQty(s.def, affordable);
    return {
      symbol: s.q.symbol,
      side: "BUY",
      qty: affordable,
      price: s.q.price,
      book: "short",
      reason:
        `BUY ${qtyStr} ${s.q.symbol} @ $${s.q.price} — picked: biggest dip ${s.dipPct.toFixed(1)}% vs prev close $${s.q.prevClose} ` +
        `(>=${BUY_DIP_PCT}% mean-reversion rule, SHORT book, all-in — full short cash $${bookCash.short.toFixed(2)} of $700). Others: ${others(s.q.symbol)}; price: ${s.sourceNote}`,
      detail: `PICK: BUY ${s.q.symbol} (biggest dip ${s.dipPct.toFixed(1)}%, SHORT book) — ${ranking}`,
      ranking,
    };
  }

  // 4) BUY LONG — strongest 1y uptrend (score >= 50), all-in the LONG book
  // cash ($300). One long position at a time; never buys a symbol already
  // held in either book. Fixed stop entry - 5%, target entry + 10%.
  const longCandidates = scored
    .filter((s) => !s.holding && typeof trendScores[s.q.symbol] === "number" && trendScores[s.q.symbol] >= LONG_TREND_MIN)
    .sort((a, b) => trendScores[b.q.symbol] - trendScores[a.q.symbol]);
  for (const s of longCandidates) {
    const qdef = longQtyDef(s.def);
    const affordable = roundQty(qdef, bookCash.long / s.q.price);
    if (affordable < minQty(qdef)) continue;
    const qtyStr = fmtQty(qdef, affordable);
    const stop = +(s.q.price * (1 - LONG_STOP_PCT / 100)).toFixed(2);
    const target = +(s.q.price * (1 + LONG_TAKE_PROFIT_PCT / 100)).toFixed(2);
    return {
      symbol: s.q.symbol,
      side: "BUY",
      qty: affordable,
      price: s.q.price,
      book: "long",
      stop,
      target,
      reason:
        `BUY ${qtyStr} ${s.q.symbol} @ $${s.q.price} — picked: strongest 1y uptrend (score ${trendScores[s.q.symbol]} >= ${LONG_TREND_MIN}), ` +
        `LONG book, all-in — full long cash $${bookCash.long.toFixed(2)} of $300. Stop $${stop} (entry - ${LONG_STOP_PCT}%), target $${target} (entry + ${LONG_TAKE_PROFIT_PCT}%). Others: ${others(s.q.symbol)}; price: ${s.sourceNote}`,
      detail: `PICK: BUY ${s.q.symbol} (strongest 1y trend ${trendScores[s.q.symbol]}, LONG book) — ${ranking}`,
      ranking,
    };
  }
  if (buyCandidates.length > 0) {
    return {
      noTrade: true,
      detail: `No trade — best BUY candidate ${buyCandidates[0].q.symbol} at ${buyCandidates[0].dipPct.toFixed(1)}% dip but cannot afford even the minimum qty (short cash $${bookCash.short.toFixed(2)}) — ${ranking}`,
      ranking,
    };
  }

  // 5) Nothing qualified.
  const bestBuy = [...scored].sort((a, b) => a.dipPct - b.dipPct)[0];
  const held = scored.filter((s) => s.gainPct !== null);
  const bestSell = held.length ? held.sort((a, b) => b.gainPct - a.gainPct)[0] : null;
  const bestTrend = [...scored].sort((a, b) => (trendScores[b.q.symbol] ?? -101) - (trendScores[a.q.symbol] ?? -101))[0];
  return {
    noTrade: true,
    detail:
      `No trade — best BUY candidate ${bestBuy.q.symbol} at ${bestBuy.dipPct.toFixed(1)}% dip (<${BUY_DIP_PCT}%), ` +
      `best SELL candidate ${bestSell ? `${bestSell.q.symbol} at +${bestSell.gainPct.toFixed(1)}% gain (<${bestSell.book === "long" ? LONG_TAKE_PROFIT_PCT : SELL_GAIN_PCT}%)` : "none (no holdings in the 5-symbol universe)"}, ` +
      `best LONG candidate ${bestTrend.q.symbol} at 1y trend ${trendScores[bestTrend.q.symbol] ?? "n/a"} (<${LONG_TREND_MIN}) — short cash $${bookCash.short.toFixed(2)}, long cash $${bookCash.long.toFixed(2)} — ${ranking}`,
    ranking,
  };
}

// ---------------------------------------------------------------------------
// Tool suite (THINK phase) — runs the trader tools over every candidate on
// real 1-year daily candles from /api/prices (server-cached 60s). One
// compact log line per symbol + one `tool_suite` activity entry per cycle
// (not one per tool — the Agent chat stays readable; the detail lives in
// the log + cycles.jsonl).
// ---------------------------------------------------------------------------
async function runToolSuite(quotes, newsBySymbol, walletBalance) {
  const obs = {};
  const lines = [];
  for (const s of SYMBOLS) {
    const q = quotes.find((x) => x.symbol === s.symbol);
    if (!q) continue;
    let candles = [];
    try {
      const { data } = await fetchJson(`${DASHBOARD_URL}/api/prices?symbol=${s.symbol}&timeframe=1y`);
      candles = data.candles || [];
    } catch (err) {
      log(`  tools ${s.symbol}: chart fetch failed (${err.message}) — tools skipped for this symbol`);
      continue;
    }
    const news = newsBySymbol[s.symbol] || [];
    const catalysts = Tools.newsCatalysts(news);
    const qtyEst = roundQty(s, walletBalance / q.price); // whole shares for stocks, fractional for BTC
    const trend = Tools.marketTrend(candles);
    const vol = Tools.volumeTool(candles);
    const liq = Tools.liquidityTool(candles, q.price, qtyEst);
    const volat = Tools.volatilityTool(candles);
    const inst = Tools.institutionalActivity(candles, catalysts.count);
    const sr = Tools.supportResistance(candles);
    obs[s.symbol] = { candles, trend, volume: vol, liquidity: liq, volatility: volat, institutional: inst, supportResistance: sr, catalysts };
    lines.push(`${s.symbol}: ${trend.ok ? `trend ${trend.trend} ${trend.score}` : "trend n/a"} | ${vol.ok ? `vol ${vol.ratio}x${vol.spike ? " SPIKE" : ""}` : "vol n/a"} | ${volat.ok ? `ATR ${volat.atrPct}%` : "ATR n/a"} | ${sr.ok ? `S $${sr.support} / R $${sr.resistance}` : "S/R n/a"} | ${inst.ok ? `inst ${inst.score} (${inst.verdict}, PROXY)` : "inst n/a"} | catalysts: ${catalysts.kinds.join(",") || "none"}`);
  }
  for (const l of lines) log(`  tools ${l}`);
  if (lines.length) {
    await postActivity({
      tool: "tool_suite",
      model: RULE_MODEL,
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: 0,
      status: "ok",
      summary: `Tool suite (${Tools.TOOLS.length} tools) — ${lines.join(" || ")}`,
    });
  }
  return obs;
}

// Deep multi-timeframe look at the picked symbol: 1m/5m/10m/1h/1y candles
// from /api/prices, combined into one signal + a conflict flag.
async function deepChartLook(symbol) {
  const perTf = {};
  for (const tf of ["1m", "5m", "10m", "1h", "1y"]) {
    try {
      const { data } = await fetchJson(`${DASHBOARD_URL}/api/prices?symbol=${symbol}&timeframe=${tf}`);
      if (data.candles?.length) perTf[tf] = data.candles;
    } catch { /* one timeframe failing must not kill the look */ }
  }
  const sig = Tools.chartSignals(perTf);
  if (sig.ok) log(`  chart ${symbol}: ${sig.summary}`);
  else log(`  chart ${symbol}: ${sig.summary}`);
  return sig;
}

// Pre-trade gate for a BUY: stop-loss (1.5x ATR) + risk-reward (target =
// next resistance, else +3% TP). BLOCKS only when the stop-loss $ risk
// exceeds 20% of the wallet; a weak R:R is logged in the trade reason.
function preTradeGate(decision, obs, walletBalance) {
  const o = obs[decision.symbol];
  if (!o) return { ok: true, stop: null, target: null, note: "no tool data — gate skipped" };
  const stop = Tools.stopLoss(decision.price, o.candles, walletBalance, decision.qty, o.supportResistance.ok ? o.supportResistance.support : null);
  const target = o.supportResistance.ok && o.supportResistance.resistance > decision.price
    ? o.supportResistance.resistance
    : +(decision.price * (1 + SELL_GAIN_PCT / 100)).toFixed(2);
  const rr = stop.ok ? Tools.riskReward(decision.price, stop.stop, target) : { ok: false, summary: "no stop — no R:R" };
  const note = [
    stop.ok ? stop.summary : "stop: n/a",
    rr.ok ? rr.summary : "R:R: n/a",
    `target $${target}`,
  ].join(" | ");
  log(`  gate ${decision.symbol}: ${note}`);
  if (stop.ok && stop.block) return { ok: false, stop, target, rr, note };
  return { ok: true, stop: stop.ok ? stop : null, target, rr, note };
}

// ---------------------------------------------------------------------------
// One cycle — ReAct: OBSERVE -> THINK -> DECIDE -> ACT -> REFLECT.
// ---------------------------------------------------------------------------

async function runCycle(n) {
  log(`--- cycle ${n} ---`);

  // WAKEUP: after a trade the agent sleeps 5 min. During the cooldown the
  // cycle only checks the clock. When the 5 minutes pass, the next cycle
  // logs a WAKE event ("5 min completed") and resumes full analysis.
  if (agentState.cooldownUntil && Date.now() < agentState.cooldownUntil) {
    const leftSec = Math.ceil((agentState.cooldownUntil - Date.now()) / 1000);
    log(`  sleeping (post-trade cooldown — wakes in ${leftSec}s, at ${new Date(agentState.cooldownUntil).toISOString()})`);
    journal("cycles.jsonl", { cycle: n, time: ts(), sleeping: true, wakesInSec: leftSec });
    return;
  }
  if (agentState.cooldownUntil && Date.now() >= agentState.cooldownUntil) {
    agentState.cooldownUntil = 0;
    log(`  WAKE — 5 min completed, resuming full analysis`);
    await postActivity({
      tool: "wake",
      model: RULE_MODEL,
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: 0,
      status: "ok",
      summary: "WAKE — 5 min post-trade sleep completed, re-evaluating the 5-symbol universe",
    });
  }

  // OBSERVE — Full Data API first: one call for the whole book AND the
  // whole market picture. Falls back to the separate /api/portfolio +
  // /api/wallet calls if it is unavailable.
  let portfolio;
  let wallet;
  let fullState = null;
  try {
    const state = await getAgentState();
    fullState = state;
    portfolio = state.portfolio;
    wallet = { balance: state.wallet.balance, entries: state.wallet.entries, verified: state.wallet.verified };
    if (state.chart) {
      const chartLines = Object.entries(state.chart).map(([sym, c]) => `${sym} trend ${c.trend} ${c.trendScore} | ATR ${c.atrPct}% | S $${c.support} / R $${c.resistance}${c.volumeSpike ? " | VOL SPIKE" : ""}`);
      log(`  full data API: chart — ${chartLines.join(" || ")}`);
    }
  } catch (err) {
    log(`  full data API /api/agent/state failed (${err.message}) — falling back to /api/portfolio + /api/wallet`);
    try {
      portfolio = await getPortfolio();
    } catch (err2) {
      log(`  ERROR: cannot reach dashboard ${DASHBOARD_URL} (${err2.message}) — skipping cycle`);
      return;
    }
    // The agent trades from the WALLET book ($1,000), not the old $100k
    // portfolio book. If the wallet can't be read, do not trade at all.
    try {
      wallet = await getWalletCash();
    } catch (err2) {
      log(`  ERROR: ${err2.message} — skipping cycle (will not trade on a guessed balance)`);
      return;
    }
  }
  log(`  wallet: balance $${wallet.balance.toLocaleString("en-US", { minimumFractionDigits: 2 })} (${wallet.entries} ledger entries, verified=${wallet.verified}) — this is the trading cash`);
  log(`  portfolio (real book): cash $${portfolio.cash}, invested $${portfolio.investedUsd}, total $${portfolio.totalValue}, trades ${portfolio.tradeCount}`);
  // MISSION — check the giving targets every cycle (fires once per target).
  await checkMilestones(portfolio.totalValue);
  const target = nextMilestone();
  const missionLine = target
    ? `${MISSION} Next target: $${target.toLocaleString()} (portfolio now $${portfolio.totalValue.toLocaleString()}).`
    : `${MISSION} All targets reached — portfolio $${portfolio.totalValue.toLocaleString()}.`;
  // Per-holding performance from the inner API (avg cost vs now, P&L $/%).
  for (const h of portfolio.holdings || []) {
    const pnlPct = typeof h.pnlPct === "number" ? h.pnlPct : (h.costUsd ? ((h.unrealisedUsd / h.costUsd) * 100) : 0);
    log(`  holding ${h.symbol}: ${h.qty} @ avg $${h.avgPrice}, now $${h.currentPrice}, P&L ${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}% ($${h.unrealisedUsd})`);
  }
  portfolio = { ...portfolio, cash: wallet.balance };

  const quotes = [];
  for (const s of SYMBOLS) {
    const t0 = Date.now();
    try {
      const q = await getQuote(s);
      quotes.push(q);
      const dipPct = (((q.price - q.prevClose) / q.prevClose) * 100).toFixed(1);
      log(`  ${s.symbol}: $${q.price} (prev $${q.prevClose}, ${dipPct >= 0 ? "+" : ""}${dipPct}%) — ${marketLabel(q)}`);
      await postActivity({
        tool: "get_quote",
        model: RULE_MODEL,
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: Date.now() - t0,
        status: "ok",
        summary: `Fetched ${s.symbol} @ $${q.price} — ${marketLabel(q)}`,
      });
    } catch (err) {
      log(`  ${s.symbol}: quote FAILED (${err.message}) — skipping symbol`);
      await postActivity({
        tool: "get_quote",
        model: RULE_MODEL,
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: Date.now() - t0,
        status: "error",
        summary: `Quote failed for ${s.symbol}: ${err.message}`,
      });
    }
  }
  if (quotes.length === 0) {
    log("  no quotes at all — no trade this cycle");
    return;
  }

  // NEWS (Firecrawl) — one search per symbol, cached 30 min, fetched
  // SEQUENTIALLY with a 1s gap: the key's plan allows ~10 req/min and a
  // parallel burst of 5 plus any retry can trip it (HTTP 429). Advisory
  // only: headlines go into the log, the Agent chat, and the LLM prompt.
  // The rule still decides the trade.
  const newsBySymbol = {};
  let freshNews = false;
  const newsResults = [];
  for (const s of SYMBOLS) {
    newsResults.push(await getNews(s));
    await sleep(1000);
  }
  const newsDigestLines = [];
  for (let i = 0; i < SYMBOLS.length; i++) {
    const s = SYMBOLS[i];
    const r = newsResults[i];
    newsBySymbol[s.symbol] = r.items;
    if (r.fresh) freshNews = true;
    const top = r.items[0];
    if (top) {
      log(`  news ${s.symbol}: ${top.title}${top.date ? ` (${top.date})` : ""}`);
      newsDigestLines.push(`${s.symbol}: ${top.title}`);
    } else if (r.disabled) {
      log(`  news ${s.symbol}: Firecrawl not configured (no key, no gateway) — no news this cycle`);
    } else {
      log(`  news ${s.symbol}: no fresh headlines`);
    }
  }
  const newsDigest = newsDigestLines.join("\n");
  if (freshNews) {
    await postActivity({
      tool: "get_news",
      model: RULE_MODEL,
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: 0,
      status: "ok",
      summary: `News refresh (Firecrawl): ${newsDigestLines.join(" | ") || "no headlines"}`,
    });
    // PINECONE memory: remember the fresh top headline per symbol
    // (batched: one embed + one upsert). Best-effort — a failure here
    // never affects the cycle.
    const freshHeadlines = [];
    for (let i = 0; i < SYMBOLS.length; i++) {
      if (newsResults[i]?.fresh && newsResults[i].items?.[0]) {
        freshHeadlines.push({ symbol: SYMBOLS[i].symbol, ...newsResults[i].items[0] });
      }
    }
    if (freshHeadlines.length) await Pinecone.rememberNews(freshHeadlines);
  }

  // THINK — run the trader tool suite over every candidate.
  const toolObs = await runToolSuite(quotes, newsBySymbol, wallet.balance);
  const toolDigest = Object.entries(toolObs).map(([sym, o]) => {
    const parts = [];
    if (o.trend.ok) parts.push(`trend ${o.trend.trend} ${o.trend.score}`);
    if (o.volume.ok) parts.push(`vol ${o.volume.ratio}x${o.volume.spike ? " SPIKE" : ""}`);
    if (o.volatility.ok) parts.push(`ATR ${o.volatility.atrPct}%`);
    if (o.supportResistance.ok) parts.push(`S $${o.supportResistance.support}/R $${o.supportResistance.resistance}`);
    if (o.institutional.ok) parts.push(`inst ${o.institutional.score} (PROXY)`);
    if (o.catalysts.count) parts.push(`catalysts: ${o.catalysts.kinds.join(",")}`);
    return `${sym}: ${parts.join(", ") || "no tool data"}`;
  }).join("\n");

  // DECIDE — the rule reads the quotes + the open-trade stops.
  // WIPE-RECOVERY: a dashboard redeploy/restart reseeds the wallet to
  // $1,000 with 0 holdings, but the agent's own state still remembers its
  // open trades. If the dashboard says "no holdings, full $1,000" while
  // the agent remembers open trades, the book was wiped — clear the stale
  // open trades and reset both books to $700/$300 instead of trying to
  // sell holdings the dashboard no longer has (which the wallet would
  // reject with HTTP 400).
  if ((portfolio.holdings || []).length === 0 && (wallet.balance ?? 0) >= 999.99 && Object.keys(agentState.openTrades).length > 0) {
    log(`  BOOK WIPED on the dashboard (holdings 0, wallet back to $${wallet.balance}) — clearing ${Object.keys(agentState.openTrades).length} stale open trade(s), resetting books to SHORT $700 / LONG $300`);
    agentState.openTrades = {};
    agentState.books = { short: { cash: SHORT_CAPITAL }, long: { cash: LONG_CAPITAL } };
  }
  const holdings = {};
  for (const h of portfolio.holdings || []) holdings[h.symbol] = h;
  const stops = {};
  for (const [sym, t] of Object.entries(agentState.openTrades)) {
    if (typeof t.stop === "number") stops[sym] = t;
  }
  const trendScores = {};
  for (const [sym, o] of Object.entries(toolObs)) {
    if (o.trend && o.trend.ok && typeof o.trend.score === "number") trendScores[sym] = o.trend.score;
  }
  const decision = decide(quotes, portfolio, stops, agentState.books, trendScores);

  // Deep multi-timeframe look at the picked symbol (or the best candidate
  // when there is no trade) — the agent "sees" the chart across timeframes.
  let chartSig = null;
  const lookSymbol = decision.noTrade
    ? [...quotes].sort((a, b) => ((a.price - a.prevClose) / a.prevClose) - ((b.price - b.prevClose) / b.prevClose))[0]?.symbol
    : decision.symbol;
  if (lookSymbol) chartSig = await deepChartLook(lookSymbol);

  // PINECONE memory — recall similar past trades for the symbol the
  // agent is looking at (advisory only, like the LLM and the news: the
  // rule still decides). One embed + one query per cycle, only when the
  // connector is on. Off = empty digest, no log spam.
  let memoryDigest = "";
  let memorySummary = "";
  if (lookSymbol) {
    const q = quotes.find((x) => x.symbol === lookSymbol);
    const dipTxt = q ? `${((q.price - q.prevClose) / q.prevClose * 100).toFixed(1)}% vs prev close` : "";
    const hits = await Pinecone.recall(
      `${lookSymbol} ${decision.noTrade ? "no-trade candidate" : `${decision.side} candidate`} ${dipTxt} ${newsBySymbol[lookSymbol]?.[0]?.title || ""}`.trim(),
      { topK: 3, filter: { symbol: { $eq: lookSymbol } } },
    );
    if (hits.length) {
      memorySummary = Pinecone.recallSummary(hits);
      memoryDigest = hits.map((h) => `- ${h.metadata?.symbol || lookSymbol} ${h.metadata?.side || ""} @ $${h.metadata?.price ?? "?"} (${h.metadata?.book || ""} book${typeof h.metadata?.realisedPct === "number" ? `, realised ${h.metadata.realisedPct >= 0 ? "+" : ""}${h.metadata.realisedPct.toFixed(1)}%` : ", still open"}; score ${h.score.toFixed(2)}): ${h.text.slice(0, 140)}`).join("\n");
      log(`  memory ${lookSymbol}: ${memorySummary}`);
    }
  }

  // Optional LLM analysis (advisory; decision stays with the rule).
  // Only runs when the rule has a real trade candidate — the free router
  // is rate-limited, so empty no-trade cycles stay rule-only at 0 tokens.
  const llm = decision.noTrade ? null : await llmAnalysis(quotes, holdings, newsDigest, toolDigest, missionLine, memoryDigest);
  await postActivity({
    tool: "analyze_stock",
    model: llm ? llm.model : RULE_MODEL,
    promptTokens: llm ? llm.promptTokens : 0,
    completionTokens: llm ? llm.completionTokens : 0,
    latencyMs: 0,
    status: "ok",
    summary: llm
      ? `Analysed ${quotes.map((q) => q.symbol).join(", ")}: ${decision.detail}. LLM: ${llm.text}${memorySummary ? ` ${memorySummary}` : ""}${newsDigest ? ` News: ${newsDigestLines.join(" | ")}` : ""}${chartSig?.ok ? ` Chart: ${chartSig.summary}` : ""}`
      : `Analysed ${quotes.map((q) => q.symbol).join(", ")} (rule-based, no LLM): ${decision.detail}${memorySummary ? ` ${memorySummary}` : ""}${newsDigest ? ` News: ${newsDigestLines.join(" | ")}` : ""}${chartSig?.ok ? ` Chart: ${chartSig.summary}` : ""}`,
  });

  // REFLECT (journal) — the cycle goes to the work directory with the
  // ranking, the tool readings, and the news.
  const cycleRecord = {
    cycle: n,
    time: ts(),
    walletBalance: wallet.balance,
    portfolioTotal: portfolio.totalValue,
    quotes: quotes.map((q) => ({ symbol: q.symbol, price: q.price, prevClose: q.prevClose, source: q.source })),
    holdings: (portfolio.holdings || []).map((h) => ({ symbol: h.symbol, qty: h.qty, avgPrice: h.avgPrice, currentPrice: h.currentPrice, unrealisedUsd: h.unrealisedUsd })),
    decision: decision.detail,
    tools: Object.fromEntries(Object.entries(toolObs).map(([sym, o]) => [sym, {
      trend: o.trend.ok ? `${o.trend.trend} ${o.trend.score}` : null,
      volumeRatio: o.volume.ok ? o.volume.ratio : null,
      atrPct: o.volatility.ok ? o.volatility.atrPct : null,
      support: o.supportResistance.ok ? o.supportResistance.support : null,
      resistance: o.supportResistance.ok ? o.supportResistance.resistance : null,
      institutionalProxy: o.institutional.ok ? o.institutional.score : null,
      catalysts: o.catalysts.kinds,
    }])),
    chartSignals: chartSig?.ok ? chartSig.summary : null,
    memory: memorySummary || null,
    news: newsBySymbol,
  };
  journal("cycles.jsonl", cycleRecord);
  contextLog.push(`cycle ${n}: ${decision.detail.slice(0, 160)}`);
  if (contextLog.length > 20) contextLog = contextLog.slice(-20);
  saveState({
    lastCycle: n,
    lastCycleAt: ts(),
    lastDecision: decision.detail,
    walletBalance: wallet.balance,
    portfolioTotal: portfolio.totalValue,
    holdings: portfolio.holdings || [],
    news: newsBySymbol,
  });

  if (decision.noTrade) {
    log(`  ${decision.detail}`);
    return;
  }

  // Pre-trade gate for a SHORT BUY: stop-loss risk check (hard block) +
  // R:R, measured against the SHORT book cash ($700), not the whole wallet.
  // A LONG BUY has no gate — its stop is fixed at entry - 5% and its
  // target at entry + 10%, so the most it can lose is 5% of $300 ($15).
  let gate = null;
  if (decision.side === "BUY" && decision.book === "long") {
    gate = {
      ok: true,
      stop: { stop: decision.stop, basis: "long-5pct", atr: null },
      target: decision.target,
      note: `long stop $${decision.stop} (entry - ${LONG_STOP_PCT}%), target $${decision.target} (entry + ${LONG_TAKE_PROFIT_PCT}%) — max loss $${(LONG_CAPITAL * LONG_STOP_PCT / 100).toFixed(2)}`,
    };
    log(`  gate ${decision.symbol}: ${gate.note}`);
    decision.reason += ` Tools: ${gate.note}.`;
  } else if (decision.side === "BUY") {
    gate = preTradeGate(decision, toolObs, agentState.books.short.cash);
    if (!gate.ok) {
      log(`  GATE BLOCKED the BUY: ${gate.note} — no trade this cycle`);
      await postActivity({
        tool: "pre_trade_gate",
        model: RULE_MODEL,
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: 0,
        status: "error",
        summary: `BUY ${decision.symbol} BLOCKED by pre-trade gate: ${gate.note}`,
      });
      return;
    }
    decision.reason += ` Tools: ${gate.note}.`;
  }

  log(`  DECISION: ${decision.detail}`);
  const result = await postTrade(decision, llm);
  if (!result) {
    log(`  (dry-run: trade not posted)`);
    return;
  }
  // WALLET REJECTION = HARD STOP. The server blocked the trade (e.g.
  // insufficient wallet balance, insufficient holdings). Log it verbatim,
  // record an ERROR activity entry, and do NOT retry — not with a smaller
  // amount, not with the same decision — and never claim it succeeded.
  if (result.rejected) {
    log(`  WALLET REJECTED (HTTP ${result.status}): ${result.message} — hard stop, no retry, trade NOT placed`);
    await postActivity({
      tool: "execute_paper_trade",
      model: RULE_MODEL,
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: 0,
      status: "error",
      summary: `Trade REJECTED by wallet enforcement (HTTP ${result.status}): ${decision.detail}. ${result.message}`,
    });
    return;
  }
  const { trade, walletEntry } = result;
  log(`  TRADE POSTED: ${trade.side} ${trade.qty} ${trade.symbol} @ $${trade.price} (id ${trade.id}, $${trade.totalUsd})`);
  if (walletEntry) {
    log(`  WALLET BOOKED (atomically with the trade): seq ${walletEntry.seq} ${walletEntry.type} $${walletEntry.amount} — balance after $${walletEntry.balanceAfter.toLocaleString("en-US", { minimumFractionDigits: 2 })} (hash ${walletEntry.hash.slice(0, 12)}…)`);
  } else {
    log(`  WARNING: trade posted but the server returned no wallet entry — check the wallet ledger`);
  }

  // REFLECT (trade) — trade directory + open-trade records + context
  // reduction + the 5-minute sleep (wakeup).
  const tradeInfo = {
    reason: decision.reason,
    newsCited: (newsBySymbol[trade.symbol] || []).map((x) => x.title),
    tools: toolObs[trade.symbol] ? {
      trend: toolObs[trade.symbol].trend.summary,
      volume: toolObs[trade.symbol].volume.summary,
      volatility: toolObs[trade.symbol].volatility.summary,
      supportResistance: toolObs[trade.symbol].supportResistance.summary,
      institutional: toolObs[trade.symbol].institutional.summary,
      chartSignals: chartSig?.summary,
    } : {},
    stop: gate?.stop?.stop ?? null,
    target: gate?.target ?? (decision.side === "BUY" ? +(decision.price * (1 + SELL_GAIN_PCT / 100)).toFixed(2) : null),
    exitKind: decision.exitKind ?? null,
  };
  // Which book this trade belongs to: a BUY uses its own decision book,
  // a SELL returns to the book the position belonged to. (Declared here,
  // before the Pinecone remember call below — it used to sit after it,
  // which threw a ReferenceError and aborted the post-trade bookkeeping.)
  const tradeBook = decision.side === "BUY" ? (decision.book ?? "short") : (agentState.openTrades[trade.symbol]?.book ?? decision.book ?? "short");
  writeTradeDir(trade, tradeInfo);
  // PINECONE memory: remember the trade (advisory memory only — the
  // trade is already posted and booked; a memory failure changes nothing).
  await Pinecone.rememberTrade({ ...trade, book: tradeBook }, { reason: decision.reason, stop: tradeInfo.stop, target: tradeInfo.target });
  // Book cash: a BUY spends its own book's cash, a SELL returns the
  // proceeds to the book the position belonged to. The two books always
  // add up to the wallet balance.
  if (decision.side === "BUY") {
    agentState.books[tradeBook].cash = Math.max(0, +(agentState.books[tradeBook].cash - trade.totalUsd).toFixed(2));
  } else {
    agentState.books[tradeBook].cash = +(agentState.books[tradeBook].cash + trade.totalUsd).toFixed(2);
  }
  if (decision.side === "BUY") {
    agentState.openTrades[trade.symbol] = {
      tradeId: trade.id,
      entry: trade.price,
      qty: trade.qty,
      stop: tradeInfo.stop,
      basis: gate?.stop?.basis ?? null,
      atr: gate?.stop?.atr ?? null,
      target: tradeInfo.target,
      book: tradeBook,
    };
    log(`  open trade recorded: ${trade.symbol} ${trade.qty} @ $${trade.price} (${tradeBook.toUpperCase()} book), stop $${tradeInfo.stop ?? "n/a"}, target $${tradeInfo.target ?? "n/a"} — ${tradeBook} cash now $${agentState.books[tradeBook].cash}`);
  } else {
    // SELL — close the matching BUY folder with the exit + realised P&L.
    const open = agentState.openTrades[trade.symbol];
    if (open) {
      const realisedUsd = trade.totalUsd - open.qty * open.entry;
      closeTradeDir(open, { ...trade, exitKind: decision.exitKind, reason: decision.reason }, realisedUsd);
      log(`  trade ${open.tradeId} closed (${decision.exitKind || "sell"}, ${(open.book ?? tradeBook).toUpperCase()} book): realised P&L $${realisedUsd.toFixed(2)} — ${tradeBook} cash now $${agentState.books[tradeBook].cash}`);
      // PINECONE memory: the position closed — update its vector with the
      // realised P&L so the memory learns what worked.
      await Pinecone.updateTradeOutcome(open.tradeId, realisedUsd, decision.exitKind);
      delete agentState.openTrades[trade.symbol];
    }
  }
  journal("decisions.jsonl", {
    cycle: n,
    time: ts(),
    trade: { id: trade.id, symbol: trade.symbol, side: trade.side, qty: trade.qty, price: trade.price, totalUsd: trade.totalUsd, exitKind: decision.exitKind ?? null },
    reason: decision.reason,
    newsCited: (newsBySymbol[trade.symbol] || []).map((x) => x.title),
    walletAfter: walletEntry ? walletEntry.balanceAfter : null,
  });
  // Sleep 5 minutes after a trade, then wake with a "5 min completed" input.
  agentState.cooldownUntil = Date.now() + SLEEP_AFTER_TRADE_MS;
  saveState({
    lastCycle: n,
    lastCycleAt: ts(),
    lastDecision: decision.detail,
    walletBalance: wallet.balance,
    portfolioTotal: portfolio.totalValue,
    holdings: portfolio.holdings || [],
    news: newsBySymbol,
  });
  log(`  sleeping ${SLEEP_AFTER_TRADE_MS / 1000}s after the trade — next cycle wakes with "5 min completed"`);
  reduceContext({ ...trade, walletAfter: walletEntry ? walletEntry.balanceAfter : null });
}

// ---------------------------------------------------------------------------

async function main() {
  ensureWorkDir();
  loadAgentState();
  log(`Trade Sprite agent v2 starting — dashboard ${DASHBOARD_URL}, interval ${INTERVAL_MS}ms, dry-run=${DRY_RUN}, once=${ONCE}`);
  log(`MISSION: ${MISSION} Targets: ${MISSION_TARGETS.map((t) => "$" + t.toLocaleString()).join(" → ")} | Next: ${nextMilestone() ? "$" + nextMilestone().toLocaleString() : "all reached"} | Hit so far: ${agentState.milestonesHit.map((t) => "$" + t.toLocaleString()).join(", ") || "none"}`);
  log(`Symbols (PICK-ONE): ${SYMBOLS.map((s) => s.symbol).join(", ")} — score all 6 each cycle, trade at most 1 | Books: SHORT 70% ($700) dip >= ${BUY_DIP_PCT}% buy, sell +${SELL_GAIN_PCT}% / stop | LONG 30% ($300) strongest 1y trend >= ${LONG_TREND_MIN}, sell +${LONG_TAKE_PROFIT_PCT}% / stop -${LONG_STOP_PCT}% / trend break | cash = wallet balance ($1,000 start)`);
  const llmRoute = openRouterRoute();
  log(`Price source: ${process.env.FINNHUB_API_KEY ? "Finnhub (key set)" : "Yahoo Finance (no key)"} | LLM analysis: ${llmRoute === "gateway" ? `OpenRouter via Sprites gateway (${gatewayLabel(OPENROUTER_GATEWAY_BASE)})` : llmRoute === "direct" ? "OpenRouter direct (key set)" : "OFF — rule-based, 0 tokens"}`);
  log(`News: ${FIRECRAWL_GATEWAY_BASE ? `Firecrawl via Sprites gateway (${gatewayLabel(FIRECRAWL_GATEWAY_BASE)}, 30-min cache per symbol)` : FIRECRAWL_API_KEY ? "Firecrawl direct (key set, 30-min cache per symbol)" : "OFF — no FIRECRAWL_API_KEY or FIRECRAWL_GATEWAY_URL"} | Pinecone memory: ${Pinecone.statusLine()} | Work dir: ${WORK_DIR} (cycles.jsonl, decisions.jsonl, state.json, news/, trades/, context.md) | Full Data API: GET /api/agent/state | Tools: ${Tools.TOOLS.map((t) => t.name).join(", ")}`);
  log(`Wakeup: sleep ${SLEEP_AFTER_TRADE_MS / 1000}s after each trade, wake with "5 min completed" | Open trades on disk: ${Object.keys(agentState.openTrades).join(", ") || "none"}${agentState.cooldownUntil ? ` | sleeping until ${new Date(agentState.cooldownUntil).toISOString()}` : ""}`);
  let n = 0;
  for (;;) {
    n += 1;
    try {
      await runCycle(n);
    } catch (err) {
      log(`  cycle ${n} ERROR: ${err.message}`);
    }
    if (ONCE) break;
    await sleep(INTERVAL_MS);
  }
  log("Agent stopped.");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
