#!/usr/bin/env node
/**
 * Trade Sprite agent — Node.js, autonomous paper trading.
 *
 * Fly.io Hacksgiving 2026. Paper trades only. No real money, no brokerage.
 *
 * PICK-ONE universe — exactly these 5 symbols, fixed by the user:
 *   TSLA — Tesla (car company)
 *   NVDA — Nvidia (AI chips)
 *   ANT  — Anthropic, the Claude maker. PUBLIC: IPO priced $83 on
 *          18 Nov 2026, trading on Nasdaq as ANT from 19 Nov 2026,
 *          closed its first day at $97.17 (+17%), largest IPO ever
 *          ($81.3B). Do NOT call it private.
 *   GLD  — SPDR Gold Shares (gold commodity ETF)
 *   AAPL — Apple (Muse's pick)
 * BTC-USD and MSFT are NOT traded by this agent any more (BTC-USD stays
 * on the dashboard chart for viewing only).
 *
 * Strategy (simple, explainable mean-reversion, ALL-IN / ALL-OUT,
 * PICK-ONE per cycle):
 *   Every cycle the agent fetches all 5 quotes, scores them on the same
 *   rule, and trades AT MOST ONE symbol — the best opportunity:
 *   - SELL candidates: a holding up >= 3% vs its average cost, ranked by
 *     gain % (biggest gain first). A qualifying SELL takes priority over
 *     any BUY (exit first, free the cash).
 *   - BUY candidates: a symbol down >= 2% vs its previous close, ranked
 *     by dip % (biggest dip first).
 *   - BUY uses ALL available cash (full buying power, no per-trade cap);
 *     SELL sells the ENTIRE holding.
 *   - If nothing qualifies, no trade — the ranking is logged so it is
 *     visible why (best BUY dip and best SELL gain, both under threshold).
 *   Never spends cash it doesn't have, never sells shares it doesn't
 *   hold. All 5 symbols trade in whole shares. (The BTC fractional-qty
 *   helpers remain in the code but are unused for this universe.)
 *   Consequence: one dip buy can use the whole virtual cash balance,
 *   leaving nothing for other symbols until the position is sold.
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
 *   This agent is RULE-BASED. No LLM is called unless OPENROUTER_API_KEY is
 *   set. Without a key, every activity entry is logged with 0 tokens and
 *   model "rule-based (no LLM)" — token counts are never fabricated. With a
 *   key, the analysis step calls OpenRouter and logs the REAL usage returned
 *   by the API; the trade decision itself is still the rule above.
 *
 *   NOTE (fixed 29 Nov 2026): POST /api/trades used to auto-append an
 *   activity entry claiming "claude-sonnet-4.5 (via OpenRouter)" with
 *   390 tokens for every trade. It now records the trade's real source:
 *   rule-based / 0 tokens unless the caller passes real LLM usage from
 *   an actual run (this agent forwards its llmAnalysis usage when one
 *   ran, and nothing when it didn't).
 *
 * Usage:
 *   node agent/index.js [--once] [--dry-run] [--interval-ms 60000]
 *                        [--dashboard http://localhost:3000]
 *
 * Env: DASHBOARD_URL (default http://localhost:3000)
 *      AGENT_INTERVAL_MS (default 60000)
 *      DRY_RUN=1
 *      FINNHUB_API_KEY (optional — use Finnhub instead of Yahoo)
 *      OPENROUTER_API_KEY (optional — LLM analysis; off by default)
 *      OPENROUTER_MODEL (default openai/gpt-4o-mini)
 *      BUY_DIP_PCT (default 2) / SELL_GAIN_PCT (default 3)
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

// PICK-ONE universe — exactly these 5, in the user's listed order.
// All are whole-share equities/ETF; `crypto` is false for all of them
// (the BTC fractional helpers below are kept but unused for this list).
const SYMBOLS = [
  { symbol: "TSLA", name: "Tesla Inc.", crypto: false, decimals: 0 },
  { symbol: "NVDA", name: "NVIDIA Corp.", crypto: false, decimals: 0 },
  { symbol: "ANT", name: "Anthropic", crypto: false, decimals: 0 },
  { symbol: "GLD", name: "SPDR Gold Shares", crypto: false, decimals: 0 },
  { symbol: "AAPL", name: "Apple Inc.", crypto: false, decimals: 0 },
];

const BUY_DIP_PCT = Number(process.env.BUY_DIP_PCT || 2); // buy when down >= this % vs prev close
const SELL_GAIN_PCT = Number(process.env.SELL_GAIN_PCT || 3); // sell when up >= this % vs avg cost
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
//   work/state.json       last cycle summary (always current)
//   work/news/<SYM>.json  cached Firecrawl headlines per symbol (30 min)
// ---------------------------------------------------------------------------
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORK_DIR = process.env.AGENT_WORK_DIR || path.join(__dirname, "work");
function ensureWorkDir() {
  try {
    fs.mkdirSync(path.join(WORK_DIR, "news"), { recursive: true });
  } catch { /* journaling is best-effort; a cycle never fails over it */ }
}
function journal(file, record) {
  try {
    fs.appendFileSync(path.join(WORK_DIR, file), JSON.stringify(record) + "\n");
  } catch { /* best-effort */ }
}
function saveState(state) {
  try {
    fs.writeFileSync(path.join(WORK_DIR, "state.json"), JSON.stringify(state, null, 2));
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
const NEWS_CACHE_TTL_MS = 30 * 60 * 1000;
const newsCache = new Map();
async function getNews(def) {
  if (!FIRECRAWL_API_KEY) return { items: [], fresh: false, disabled: true };
  const cached = newsCache.get(def.symbol);
  if (cached && Date.now() - cached.at < NEWS_CACHE_TTL_MS) {
    return { items: cached.items, fresh: false };
  }
  try {
    const { data } = await fetchJson("https://api.firecrawl.dev/v2/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${FIRECRAWL_API_KEY}` },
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
    log(`  news ${def.symbol}: Firecrawl failed (${err.message}) — continuing without fresh news`);
    return { items: cached?.items || [], fresh: false };
  }
}

if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node agent/index.js [--once] [--dry-run] [--interval-ms N] [--dashboard URL]");
  console.log("Env: DASHBOARD_URL, AGENT_INTERVAL_MS, DRY_RUN, FINNHUB_API_KEY,");
  console.log("     BUY_DIP_PCT, SELL_GAIN_PCT");
  console.log("     OPENROUTER_API_KEY, OPENROUTER_MODEL");
  console.log("     FIRECRAWL_API_KEY (news; off when unset), AGENT_WORK_DIR (default agent/work/)");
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

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

async function getPortfolio() {
  const { data } = await fetchJson(`${DASHBOARD_URL}/api/portfolio`);
  return data;
}

// ---------------------------------------------------------------------------
// INNER API — GET /api/agent/state: one call for the whole book (portfolio
// + wallet + per-holding performance + recent trades + prices). Preferred
// over the separate /api/portfolio + /api/wallet calls; falls back to them
// if the endpoint is missing (e.g. dashboard deploy lagging behind).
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
async function postTrade({ symbol, side, qty, price, reason }, llm) {
  if (DRY_RUN) {
    log(`  [dry-run] trade NOT posted: ${side} ${qty} ${symbol} @ $${price} — ${reason}`);
    return null;
  }
  try {
    // Pass the cycle's REAL LLM usage through when one actually ran
    // (llmAnalysis return); otherwise send nothing and the server
    // records the trade as rule-based, 0 tokens. Never fabricate
    // model/token numbers here.
    const body = { symbol, side, qty, price, reason, tool: "execute_paper_trade" };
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
// Optional LLM analysis (only when OPENROUTER_API_KEY is set).
// Advisory only — the rule below still makes the trade decision.
// Returns real usage or null.
// ---------------------------------------------------------------------------
async function llmAnalysis(quotes, holdings, newsDigest = "") {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return null;
  const model = process.env.OPENROUTER_MODEL || "openai/gpt-4o-mini";
  try {
    const lines = quotes.map((q) => {
      const h = holdings[q.symbol];
      return `${q.symbol}: $${q.price} (prev close $${q.prevClose}), holding ${h ? `${h.qty} @ avg $${h.avgPrice}` : "none"}`;
    });
    const newsBlock = newsDigest ? `\nLatest headlines (Firecrawl news):\n${newsDigest}` : "";
    const { data } = await fetchJson("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
        "HTTP-Referer": DASHBOARD_URL,
        "X-Title": "Trade Sprite (paper trading demo)",
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: "You are a paper-trading assistant. Reply in one short sentence per stock: BUY, SELL or HOLD and why. No real money is involved." },
          { role: "user", content: `Quotes (TSLA, NVDA, ANT, GLD, AAPL — paper trading, Friday-close replay, US market closed):\n${lines.join("\n")}${newsBlock}\nRule: score all 5, SELL first if a holding is up >=3% vs avg cost, else BUY the biggest dip >=2% vs prev close. At most 1 trade.` },
        ],
        max_tokens: 300,
      }),
    });
    const usage = data?.usage || {};
    return {
      model: `${model} (via OpenRouter)`,
      promptTokens: usage.prompt_tokens || 0,
      completionTokens: usage.completion_tokens || 0,
      text: data?.choices?.[0]?.message?.content?.trim().slice(0, 300) || "",
    };
  } catch (err) {
    log(`  OpenRouter analysis failed (${err.message}) — falling back to rule-only, 0 tokens`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// PICK-ONE decision — score all 5 symbols on the same rule, trade at most
// one. SELL priority: a qualifying SELL (holding up >= 3% vs avg cost,
// ranked by gain %) beats any BUY. Otherwise the best BUY (biggest dip
// >= 2% vs prev close) wins. Every outcome logs the full ranking so the
// pick — or the no-trade — is auditable.
// ---------------------------------------------------------------------------

function decide(quotes, portfolio) {
  const holdings = {};
  for (const h of portfolio.holdings || []) holdings[h.symbol] = h;
  const cash = portfolio.cash ?? 0;

  // Score every quoted symbol once, in universe order.
  const scored = quotes.map((q) => {
    const holding = holdings[q.symbol] || null;
    const dipPct = ((q.price - q.prevClose) / q.prevClose) * 100;
    const gainPct = holding ? ((q.price - holding.avgPrice) / holding.avgPrice) * 100 : null;
    return { q, def: symbolDef(q.symbol), dipPct, gainPct, holding, sourceNote: marketLabel(q) };
  });
  const fmtDip = (s) => `${s.q.symbol} ${s.dipPct >= 0 ? "+" : ""}${s.dipPct.toFixed(1)}% dip`;
  const fmtGain = (s) =>
    s.gainPct === null ? `${s.q.symbol} no holding` : `${s.q.symbol} ${s.gainPct >= 0 ? "+" : ""}${s.gainPct.toFixed(1)}% vs avg cost`;
  const ranking =
    `RANKING (5 symbols) — SELL by gain: ${scored.map(fmtGain).join(", ")} | ` +
    `BUY by dip: ${[...scored].sort((a, b) => a.dipPct - b.dipPct).map(fmtDip).join(", ")}`;
  const others = (picked) =>
    scored
      .filter((s) => s.q.symbol !== picked)
      .map((s) => `${s.q.symbol} ${s.dipPct >= 0 ? "+" : ""}${s.dipPct.toFixed(1)}% dip${s.gainPct === null ? "" : `, ${s.gainPct >= 0 ? "+" : ""}${s.gainPct.toFixed(1)}% vs cost`}`)
      .join("; ");

  // 1) SELL first — biggest gain among qualifying holdings wins.
  const sellCandidates = scored
    .filter((s) => s.holding && s.gainPct >= SELL_GAIN_PCT)
    .sort((a, b) => b.gainPct - a.gainPct);
  if (sellCandidates.length > 0) {
    const s = sellCandidates[0];
    const qty = Math.max(minQty(s.def), roundQty(s.def, s.holding.qty));
    const qtyStr = fmtQty(s.def, qty);
    return {
      symbol: s.q.symbol,
      side: "SELL",
      qty,
      price: s.q.price,
      reason:
        `SELL ${qtyStr} ${s.q.symbol} @ $${s.q.price} — picked: biggest gain +${s.gainPct.toFixed(1)}% vs avg cost $${s.holding.avgPrice} ` +
        `(>=${SELL_GAIN_PCT}% take-profit rule, all-out — entire holding; SELL beats any BUY). Others: ${others(s.q.symbol)}; price: ${s.sourceNote}`,
      detail: `PICK: SELL ${s.q.symbol} (biggest gain +${s.gainPct.toFixed(1)}%, SELL priority) — ${ranking}`,
      ranking,
    };
  }

  // 2) BUY — biggest dip among qualifying symbols, first affordable one.
  const buyCandidates = scored
    .filter((s) => s.dipPct <= -BUY_DIP_PCT)
    .sort((a, b) => a.dipPct - b.dipPct);
  for (const s of buyCandidates) {
    const affordable = roundQty(s.def, cash / s.q.price);
    if (affordable < minQty(s.def)) continue; // cannot afford even 1 share — try the next candidate
    const qtyStr = fmtQty(s.def, affordable);
    return {
      symbol: s.q.symbol,
      side: "BUY",
      qty: affordable,
      price: s.q.price,
      reason:
        `BUY ${qtyStr} ${s.q.symbol} @ $${s.q.price} — picked: biggest dip ${s.dipPct.toFixed(1)}% vs prev close $${s.q.prevClose} ` +
        `(>=${BUY_DIP_PCT}% mean-reversion rule, all-in — full cash $${cash.toFixed(2)}). Others: ${others(s.q.symbol)}; price: ${s.sourceNote}`,
      detail: `PICK: BUY ${s.q.symbol} (biggest dip ${s.dipPct.toFixed(1)}%) — ${ranking}`,
      ranking,
    };
  }
  if (buyCandidates.length > 0) {
    return {
      noTrade: true,
      detail: `No trade — best BUY candidate ${buyCandidates[0].q.symbol} at ${buyCandidates[0].dipPct.toFixed(1)}% dip but cannot afford even the minimum qty (cash $${cash}) — ${ranking}`,
      ranking,
    };
  }

  // 3) Nothing qualified.
  const bestBuy = [...scored].sort((a, b) => a.dipPct - b.dipPct)[0];
  const held = scored.filter((s) => s.gainPct !== null);
  const bestSell = held.length ? held.sort((a, b) => b.gainPct - a.gainPct)[0] : null;
  return {
    noTrade: true,
    detail:
      `No trade — best BUY candidate ${bestBuy.q.symbol} at ${bestBuy.dipPct.toFixed(1)}% dip (<${BUY_DIP_PCT}%), ` +
      `best SELL candidate ${bestSell ? `${bestSell.q.symbol} at +${bestSell.gainPct.toFixed(1)}% gain (<${SELL_GAIN_PCT}%)` : "none (no holdings in the 5-symbol universe)"} — ${ranking}`,
    ranking,
  };
}

// ---------------------------------------------------------------------------
// One cycle
// ---------------------------------------------------------------------------

async function runCycle(n) {
  log(`--- cycle ${n} ---`);
  // INNER API first: one call for the whole book. Falls back to the
  // separate /api/portfolio + /api/wallet calls if it is unavailable.
  let portfolio;
  let wallet;
  try {
    const state = await getAgentState();
    portfolio = state.portfolio;
    wallet = { balance: state.wallet.balance, entries: state.wallet.entries, verified: state.wallet.verified };
  } catch (err) {
    log(`  inner API /api/agent/state failed (${err.message}) — falling back to /api/portfolio + /api/wallet`);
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
      log(`  news ${s.symbol}: Firecrawl key not set — no news this cycle`);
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
  }

  const holdings = {};
  for (const h of portfolio.holdings || []) holdings[h.symbol] = h;
  const decision = decide(quotes, portfolio);

  // Optional LLM analysis (advisory; decision stays with the rule).
  const llm = await llmAnalysis(quotes, holdings, newsDigest);
  await postActivity({
    tool: "analyze_stock",
    model: llm ? llm.model : RULE_MODEL,
    promptTokens: llm ? llm.promptTokens : 0,
    completionTokens: llm ? llm.completionTokens : 0,
    latencyMs: 0,
    status: "ok",
    summary: llm
      ? `Analysed ${quotes.map((q) => q.symbol).join(", ")}: ${decision.detail}. LLM: ${llm.text}${newsDigest ? ` News: ${newsDigestLines.join(" | ")}` : ""}`
      : `Analysed ${quotes.map((q) => q.symbol).join(", ")} (rule-based, no LLM): ${decision.detail}${newsDigest ? ` News: ${newsDigestLines.join(" | ")}` : ""}`,
  });

  // Journal the cycle to the work directory (quotes, ranking, decision,
  // news) and refresh state.json — the agent's own paper trail on disk.
  journal("cycles.jsonl", {
    cycle: n,
    time: ts(),
    walletBalance: wallet.balance,
    portfolioTotal: portfolio.totalValue,
    quotes: quotes.map((q) => ({ symbol: q.symbol, price: q.price, prevClose: q.prevClose, source: q.source })),
    holdings: (portfolio.holdings || []).map((h) => ({ symbol: h.symbol, qty: h.qty, avgPrice: h.avgPrice, currentPrice: h.currentPrice, unrealisedUsd: h.unrealisedUsd })),
    decision: decision.detail,
    news: newsBySymbol,
  });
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
  journal("decisions.jsonl", {
    cycle: n,
    time: ts(),
    trade: { id: trade.id, symbol: trade.symbol, side: trade.side, qty: trade.qty, price: trade.price, totalUsd: trade.totalUsd },
    reason: decision.reason,
    newsCited: (newsBySymbol[trade.symbol] || []).map((x) => x.title),
    walletAfter: walletEntry ? walletEntry.balanceAfter : null,
  });
}

// ---------------------------------------------------------------------------

async function main() {
  ensureWorkDir();
  log(`Trade Sprite agent starting — dashboard ${DASHBOARD_URL}, interval ${INTERVAL_MS}ms, dry-run=${DRY_RUN}, once=${ONCE}`);
  log(`Symbols (PICK-ONE): ${SYMBOLS.map((s) => s.symbol).join(", ")} — score all 5 each cycle, trade at most 1 | SELL gain >= ${SELL_GAIN_PCT}% (priority, ALL-OUT) | BUY dip >= ${BUY_DIP_PCT}% (biggest dip, ALL-IN full WALLET cash) | no per-trade cap | cash = wallet balance ($1,000 start)`);
  log(`Price source: ${process.env.FINNHUB_API_KEY ? "Finnhub (key set)" : "Yahoo Finance (no key)"} | LLM analysis: ${process.env.OPENROUTER_API_KEY ? "OpenRouter (key set)" : "OFF — rule-based, 0 tokens"}`);
  log(`News: ${FIRECRAWL_API_KEY ? "Firecrawl (key set, 30-min cache per symbol)" : "OFF — no FIRECRAWL_API_KEY"} | Work dir: ${WORK_DIR} (cycles.jsonl, decisions.jsonl, state.json, news/) | Inner API: GET /api/agent/state`);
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
