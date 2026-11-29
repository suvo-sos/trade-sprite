import fs from "fs";
import path from "path";

// ---------------------------------------------------------------------------
// Types — these are the exact shapes the agent must POST later (see README).
// ---------------------------------------------------------------------------
export type Side = "BUY" | "SELL";

export interface Price {
  symbol: string;
  name: string;
  currency: "USD" | "INR";
  /** INR per USD, only used when currency === "INR" (RELIANCE.NS / TCS.NS). */
  fx: number;
  /** Price in native currency. */
  price: number;
  prevClose: number;
  /** Last ~20 simulated ticks, native currency, for the sparkline. */
  history: number[];
  /** Real unix timestamps for `history` (from Yahoo) — absent on seed rows. */
  historyTimes?: number[];
  /** Real OHLC candles (from Yahoo) — absent on seed rows. */
  candles?: { time: number; open: number; high: number; low: number; close: number }[];
  /** "live" = BTC intraday; "replay" = real Friday-close; "simulated" = seed fallback. */
  source?: "live" | "replay" | "simulated";
  /** "intraday-5m" for BTC, "daily" for equities. */
  historyKind?: "intraday-5m" | "daily";
  /** ISO time of the last real candle. */
  asOf?: string;
  /** True when Yahoo failed and this row is the last good value. */
  stale?: boolean;
}

export interface Trade {
  id: string;
  time: string; // ISO timestamp
  symbol: string;
  side: Side;
  qty: number;
  price: number; // native currency
  currency: "USD" | "INR";
  fx: number;
  totalUsd: number;
  reason: string;
  status: "FILLED";
  tool: string;
}

export interface Activity {
  id: string;
  time: string;
  tool: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  status: "ok" | "error";
  summary: string;
}

export interface Db {
  startingCash: number;
  prices: Price[];
  trades: Trade[];
  activity: Activity[];
  lastTickAt: string;
  lastSimTradeAt: string;
}

const DB_PATH = path.join(process.cwd(), "data", "db.json");
export const FX_INR = 88.5;
const MODEL = "claude-sonnet-4.5 (via OpenRouter)";

function historyFor(price: number, prevClose: number): number[] {
  const pts: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t = i / 19;
    // Gentle walk from prevClose toward the current price.
    pts.push(+(prevClose + (price - prevClose) * t + Math.sin(i * 1.3) * price * 0.001).toFixed(2));
  }
  pts[19] = price;
  return pts;
}

function priceRow(
  symbol: string,
  name: string,
  currency: "USD" | "INR",
  price: number,
  prevClose: number,
): Price {
  return { symbol, name, currency, fx: currency === "INR" ? FX_INR : 1, price, prevClose, history: historyFor(price, prevClose) };
}

function trade(
  id: string,
  time: string,
  symbol: string,
  side: Side,
  qty: number,
  price: number,
  currency: "USD" | "INR",
  reason: string,
): Trade {
  const fx = currency === "INR" ? FX_INR : 1;
  return {
    id,
    time,
    symbol,
    side,
    qty,
    price,
    currency,
    fx,
    totalUsd: +((qty * price) / fx).toFixed(2),
    reason,
    status: "FILLED",
    tool: "execute_paper_trade",
  };
}

// ---------------------------------------------------------------------------
// Seed — 29 Nov 2026, SIMULATED prices (US market closed on a Sunday).
// Maths checked: buys $16,629.12, sells $3,557.50, cash $86,928.38.
// Holdings cost $13,149.12, market $13,426.62, unrealised +$277.50,
// realised +$77.50, total P&L +$355.00, total value $100,355.00.
// (Portfolio is computed from trades + current prices at runtime, so it
//  always reconciles even as simulated prices tick.)
// ---------------------------------------------------------------------------
export function seedDb(): Db {
  const trades: Trade[] = [
    trade("t1", "2026-11-29T09:15:00+05:30", "AAPL", "BUY", 20, 256.8, "USD", "2.1% dip — mean-reversion buy"),
    trade("t2", "2026-11-29T09:42:00+05:30", "NVDA", "BUY", 15, 182.4, "USD", "Breakout above 20-day MA — momentum buy"),
    trade("t3", "2026-11-29T10:05:00+05:30", "RELIANCE.NS", "BUY", 30, 1485, "INR", "2.4% dip vs prev close — mean-reversion buy"),
    trade("t4", "2026-11-29T10:38:00+05:30", "TSLA", "BUY", 8, 338.5, "USD", "RSI 41 — oversold bounce"),
    trade("t5", "2026-11-29T11:12:00+05:30", "MSFT", "BUY", 10, 508.2, "USD", "Earnings momentum — trend follow"),
    trade("t6", "2026-11-29T11:47:00+05:30", "AAPL", "SELL", 10, 261.3, "USD", "RSI 68 — take profit (+1.8%)"),
    trade("t7", "2026-11-29T12:20:00+05:30", "TCS.NS", "BUY", 12, 3420, "INR", "1.9% dip — mean-reversion buy"),
    trade("t8", "2026-11-29T13:05:00+05:30", "NVDA", "SELL", 5, 188.9, "USD", "RSI 71 — take profit (+3.6%)"),
  ];

  // One decision = 3 tool calls, ~1,400–2,400 tokens each. Fixed numbers
  // (not random) so the seed is reproducible.
  const activity: Activity[] = [];
  trades.forEach((tr, i) => {
    const base = `2026-11-29T${tr.time.slice(11, 16)}:00+05:30`;
    const promptBase = 900 + i * 137;
    activity.push(
      {
        id: `a${i * 3 + 1}`,
        time: base,
        tool: "get_quote",
        model: MODEL,
        promptTokens: 320,
        completionTokens: 95,
        totalTokens: 415,
        latencyMs: 210 + i * 17,
        status: "ok",
        summary: `Fetched simulated quote for ${tr.symbol} @ ${tr.currency === "INR" ? "₹" : "$"}${tr.price}`,
      },
      {
        id: `a${i * 3 + 2}`,
        time: base,
        tool: "analyze_stock",
        model: MODEL,
        promptTokens: promptBase,
        completionTokens: 340 + i * 23,
        totalTokens: promptBase + 340 + i * 23,
        latencyMs: 1450 + i * 120,
        status: "ok",
        summary: `Analysed ${tr.symbol}: ${tr.reason}`,
      },
      {
        id: `a${i * 3 + 3}`,
        time: base,
        tool: "execute_paper_trade",
        model: MODEL,
        promptTokens: 280,
        completionTokens: 110,
        totalTokens: 390,
        latencyMs: 320 + i * 11,
        status: "ok",
        summary: `${tr.side} ${tr.qty} ${tr.symbol} @ ${tr.currency === "INR" ? "₹" : "$"}${tr.price} — $${tr.totalUsd.toFixed(2)} (paper)`,
      },
    );
  });
  // A couple of reporting calls after the trades.
  activity.push(
    {
      id: "a25",
      time: "2026-11-29T13:10:00+05:30",
      tool: "log_to_github",
      model: MODEL,
      promptTokens: 210,
      completionTokens: 60,
      totalTokens: 270,
      latencyMs: 480,
      status: "ok",
      summary: "Appended 8 trades to trade-log.md in the repo",
    },
    {
      id: "a26",
      time: "2026-11-29T13:12:00+05:30",
      tool: "post_to_slack",
      model: MODEL,
      promptTokens: 190,
      completionTokens: 75,
      totalTokens: 265,
      latencyMs: 390,
      status: "ok",
      summary: "Posted P&L summary to Slack: +$355.00 (+0.36%) today",
    },
  );

  return {
    startingCash: 100000,
    prices: [
      // BTC-USD first: the only live (24/7) market in the watchlist.
      // Seed price is the live Yahoo quote on 29 Nov 2026 (~$58,327);
      // prevClose is the 28 Nov daily close ($59,321.42). No BTC trades
      // are seeded, so this row changes no portfolio total.
      priceRow("BTC-USD", "Bitcoin", "USD", 58327, 59321.42),
      priceRow("AAPL", "Apple Inc.", "USD", 262.15, 256.8),
      priceRow("NVDA", "NVIDIA Corp.", "USD", 189.75, 182.4),
      priceRow("TSLA", "Tesla Inc.", "USD", 345.8, 338.5),
      // ANT: Anthropic — PUBLIC since 19 Nov 2026 (IPO $83, Nasdaq ANT).
      // Seed price is the real Yahoo Friday 27 Nov 2026 close ($91.88);
      // prevClose is the 25 Nov daily-candle close ($82.79). No ANT/GLD
      // trades are seeded, so these rows change no portfolio total.
      priceRow("ANT", "Anthropic", "USD", 91.88, 82.79),
      // GLD: SPDR Gold Shares — real Yahoo Friday 27 Nov 2026 close
      // ($334.40); prevClose is the 25 Nov daily-candle close ($327.45).
      priceRow("GLD", "SPDR Gold Shares", "USD", 334.4, 327.45),
      priceRow("MSFT", "Microsoft Corp.", "USD", 515.6, 508.2),
      priceRow("RELIANCE.NS", "Reliance Industries", "INR", 1512.4, 1485),
      priceRow("TCS.NS", "Tata Consultancy", "INR", 3485, 3420),
    ],
    trades,
    activity,
    lastTickAt: new Date().toISOString(),
    lastSimTradeAt: new Date().toISOString(),
  };
}

export function loadDb(): Db {
  try {
    if (fs.existsSync(DB_PATH)) {
      const db = JSON.parse(fs.readFileSync(DB_PATH, "utf-8")) as Db;
      if (db && Array.isArray(db.trades) && Array.isArray(db.prices)) return db;
    }
  } catch {
    // Corrupt file — fall through to re-seed.
  }
  const db = seedDb();
  saveDb(db);
  return db;
}

export function saveDb(db: Db): void {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

export function priceUsd(p: Price): number {
  return p.price / p.fx;
}

// ---------------------------------------------------------------------------
// Portfolio — computed from trades + current prices, so it always reconciles.
// ---------------------------------------------------------------------------
export interface Holding {
  symbol: string;
  qty: number;
  avgPrice: number; // native currency
  currency: "USD" | "INR";
  fx: number;
  currentPrice: number;
  marketValueUsd: number;
  costUsd: number;
  unrealisedUsd: number;
}

export interface Portfolio {
  startingCash: number;
  cash: number;
  investedUsd: number;
  totalValue: number;
  totalPnlUsd: number;
  totalPnlPct: number;
  dayPnlUsd: number;
  dayPnlPct: number;
  realisedUsd: number;
  unrealisedUsd: number;
  holdings: Holding[];
  tradeCount: number;
}

export function computePortfolio(db: Db): Portfolio {
  const priceBySymbol = new Map(db.prices.map((p) => [p.symbol, p]));
  let cash = db.startingCash;
  let realised = 0;
  const pos = new Map<string, { qty: number; costUsd: number; avgPrice: number; currency: "USD" | "INR"; fx: number }>();

  for (const t of db.trades) {
    const usd = t.totalUsd;
    if (t.side === "BUY") {
      cash -= usd;
      const cur = pos.get(t.symbol) ?? { qty: 0, costUsd: 0, avgPrice: t.price, currency: t.currency, fx: t.fx };
      const newQty = cur.qty + t.qty;
      cur.avgPrice = (cur.avgPrice * cur.qty + t.price * t.qty) / newQty;
      cur.qty = newQty;
      cur.costUsd += usd;
      pos.set(t.symbol, cur);
    } else {
      cash += usd;
      const cur = pos.get(t.symbol);
      if (cur && cur.qty > 0) {
        const soldCost = (cur.costUsd / cur.qty) * t.qty;
        realised += usd - soldCost;
        cur.qty -= t.qty;
        cur.costUsd -= soldCost;
        if (cur.qty <= 0) pos.delete(t.symbol);
        else pos.set(t.symbol, cur);
      }
    }
  }

  const holdings: Holding[] = [];
  let invested = 0;
  let unrealised = 0;
  for (const [symbol, h] of pos) {
    const p = priceBySymbol.get(symbol);
    const current = p ? p.price : h.avgPrice;
    const market = (h.qty * current) / h.fx;
    invested += market;
    unrealised += market - h.costUsd;
    holdings.push({
      symbol,
      qty: h.qty,
      avgPrice: +h.avgPrice.toFixed(2),
      currency: h.currency,
      fx: h.fx,
      currentPrice: current,
      marketValueUsd: +market.toFixed(2),
      costUsd: +h.costUsd.toFixed(2),
      unrealisedUsd: +(market - h.costUsd).toFixed(2),
    });
  }
  holdings.sort((a, b) => b.marketValueUsd - a.marketValueUsd);

  const totalValue = cash + invested;
  const totalPnl = totalValue - db.startingCash;
  return {
    startingCash: db.startingCash,
    cash: +cash.toFixed(2),
    investedUsd: +invested.toFixed(2),
    totalValue: +totalValue.toFixed(2),
    totalPnlUsd: +totalPnl.toFixed(2),
    totalPnlPct: +(totalPnl / db.startingCash * 100).toFixed(2),
    dayPnlUsd: +totalPnl.toFixed(2),
    dayPnlPct: +(totalPnl / db.startingCash * 100).toFixed(2),
    realisedUsd: +realised.toFixed(2),
    unrealisedUsd: +unrealised.toFixed(2),
    holdings,
    tradeCount: db.trades.length,
  };
}

// ---------------------------------------------------------------------------
// Live simulation: add a paper trade every ~75s so the dashboard feels
// live with no agent running yet.
//
// NOTE (29 Nov 2026): prices are NO LONGER random-walked here — they come
// from real Yahoo Finance data via /api/prices (lib/yahoo.ts). Random
// drift invented prices, so the tick block was removed. The sim-trader
// below still mints trades (kill/keep decision still open with the user),
// but it now trades at the REAL Yahoo price, not a drifted one.
// ---------------------------------------------------------------------------
const SIM_REASONS_BUY = [
  "1.8% dip — mean-reversion buy",
  "RSI 38 — oversold bounce",
  "Breakout above 20-day MA — momentum buy",
  "1.5% dip vs prev close — mean-reversion buy",
];
const SIM_REASONS_SELL = [
  "RSI 70 — take profit",
  "Hit +3% target — take profit",
  "Momentum fading — trim position",
];

export function ensureLive(db: Db): Db {
  const now = Date.now();
  let changed = false;

  if (now - new Date(db.lastSimTradeAt).getTime() > 75000) {
    const portfolio = computePortfolio(db);
    const candidates = db.prices.filter((p) => {
      const holding = portfolio.holdings.find((h) => h.symbol === p.symbol);
      return holding ? holding.qty >= 2 : portfolio.cash > priceUsd(p) * 2;
    });
    if (candidates.length > 0) {
      const p = candidates[Math.floor(Math.random() * candidates.length)];
      const holding = portfolio.holdings.find((h) => h.symbol === p.symbol);
      const sell = holding && holding.qty >= 3 && Math.random() < 0.4;
      const qty = sell ? 1 + Math.floor(Math.random() * Math.min(3, holding!.qty)) : 2 + Math.floor(Math.random() * 4);
      const reason = sell
        ? SIM_REASONS_SELL[Math.floor(Math.random() * SIM_REASONS_SELL.length)]
        : SIM_REASONS_BUY[Math.floor(Math.random() * SIM_REASONS_BUY.length)];
      const id = `t${Date.now()}`;
      const tr = trade(id, new Date(now).toISOString(), p.symbol, sell ? "SELL" : "BUY", qty, p.price, p.currency, reason);
      db.trades.push(tr);
      const prompt = 1000 + Math.floor(Math.random() * 900);
      const completion = 300 + Math.floor(Math.random() * 250);
      db.activity.push(
        {
          id: `a${Date.now()}q`,
          time: new Date(now).toISOString(),
          tool: "get_quote",
          model: MODEL,
          promptTokens: 320,
          completionTokens: 95,
          totalTokens: 415,
          latencyMs: 180 + Math.floor(Math.random() * 200),
          status: "ok",
          summary: `Fetched quote for ${p.symbol} @ ${p.currency === "INR" ? "₹" : "$"}${p.price} (real Yahoo price)`,
        },
        {
          id: `a${Date.now()}a`,
          time: new Date(now).toISOString(),
          tool: "analyze_stock",
          model: MODEL,
          promptTokens: prompt,
          completionTokens: completion,
          totalTokens: prompt + completion,
          latencyMs: 1200 + Math.floor(Math.random() * 900),
          status: "ok",
          summary: `Analysed ${p.symbol}: ${reason}`,
        },
        {
          id: `a${Date.now()}x`,
          time: new Date(now).toISOString(),
          tool: "execute_paper_trade",
          model: MODEL,
          promptTokens: 280,
          completionTokens: 110,
          totalTokens: 390,
          latencyMs: 250 + Math.floor(Math.random() * 200),
          status: "ok",
          summary: `${sell ? "SELL" : "BUY"} ${qty} ${p.symbol} @ ${p.currency === "INR" ? "₹" : "$"}${p.price} — $${tr.totalUsd.toFixed(2)} (paper)`,
        },
        {
          id: `a${Date.now()}g`,
          time: new Date(now).toISOString(),
          tool: "log_to_github",
          model: MODEL,
          promptTokens: 210,
          completionTokens: 60,
          totalTokens: 270,
          latencyMs: 400 + Math.floor(Math.random() * 200),
          status: "ok",
          summary: `Logged ${tr.side} ${qty} ${p.symbol} to trade-log.md`,
        },
      );
      db.lastSimTradeAt = new Date(now).toISOString();
      changed = true;
    }
  }

  if (changed) saveDb(db);
  return db;
}

export function tokenSummary(db: Db) {
  const byTool: Record<string, { calls: number; prompt: number; completion: number; total: number }> = {};
  const byModel: Record<string, { calls: number; prompt: number; completion: number; total: number }> = {};
  let prompt = 0;
  let completion = 0;
  for (const a of db.activity) {
    prompt += a.promptTokens;
    completion += a.completionTokens;
    const t = (byTool[a.tool] ??= { calls: 0, prompt: 0, completion: 0, total: 0 });
    t.calls += 1;
    t.prompt += a.promptTokens;
    t.completion += a.completionTokens;
    t.total += a.totalTokens;
    const m = (byModel[a.model] ??= { calls: 0, prompt: 0, completion: 0, total: 0 });
    m.calls += 1;
    m.prompt += a.promptTokens;
    m.completion += a.completionTokens;
    m.total += a.totalTokens;
  }
  const total = prompt + completion;
  // Rough blended estimate: $3 / 1M prompt tokens, $15 / 1M completion tokens.
  const estimatedCostUsd = +(prompt / 1_000_000 * 3 + completion / 1_000_000 * 15).toFixed(4);
  return {
    totalPrompt: prompt,
    totalCompletion: completion,
    totalTokens: total,
    estimatedCostUsd,
    calls: db.activity.length,
    trades: db.trades.length,
    tokensPerTrade: db.trades.length ? +(total / db.trades.length).toFixed(0) : 0,
    byTool,
    byModel,
  };
}
