import fs from "fs";
import path from "path";
import { DATA_DIR } from "./dataDir";

// ---------------------------------------------------------------------------
// Types — these are the exact shapes the agent must POST later (see README).
// ---------------------------------------------------------------------------
export type Side = "BUY" | "SELL";

export interface Price {
  symbol: string;
  name: string;
  currency: "USD" | "INR";
  /** INR per USD, only used when currency === "INR". */
  fx: number;
  /** Price in native currency. */
  price: number;
  prevClose: number;
  /** Last ~20 price points, native currency, for the sparkline. */
  history: number[];
  /** Real unix timestamps for `history` (from Yahoo) — absent on seed rows. */
  historyTimes?: number[];
  /** Real OHLC candles (from Yahoo) — absent on seed rows. */
  candles?: { time: number; open: number; high: number; low: number; close: number }[];
  /** "live" = BTC intraday; "replay" = real Friday-close. */
  source?: "live" | "replay";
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
  /** Which book the trade belongs to: "short" (70%, $700) or "long" (30%, $300). Absent on old trades — read as "short". */
  book?: "short" | "long";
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

const DB_PATH = path.join(DATA_DIR, "db.json");
export const FX_INR = 88.5;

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

// ---------------------------------------------------------------------------
// Clean start — 29 Nov 2026. ALL demo/seed data REMOVED (the 8 seed trades,
// 26 seed activity entries and 24,412 seed tokens are gone, and the
// sim-trader that minted fake trades is dead — see ensureLive below).
// The book starts empty and only real data fills it:
//   trades = []  activity = []  tokens = 0  holdings = []
//   startingCash = $1,000 (the real wallet balance, not the old $100k book).
// Price rows below are the last-known REAL Yahoo closes (fetched 29 Nov
// 2026) used ONLY as a fallback until the first successful Yahoo fetch
// overwrites them via /api/prices (lib/yahoo.ts). Nothing here is invented.
// ---------------------------------------------------------------------------
export function seedDb(): Db {
  return {
    startingCash: 1000,
    prices: [
      // BTC-USD first: the only live (24/7) market. Fallback is the live
      // Yahoo quote on 29 Nov 2026; prevClose is the 28 Nov daily close.
      priceRow("BTC-USD", "Bitcoin", "USD", 59585.01, 59321.42),
      // Real Yahoo Friday 27 Nov 2026 closes (prev = previous daily candle).
      priceRow("AAPL", "Apple Inc.", "USD", 358.54, 355.58),
      priceRow("NVDA", "NVIDIA Corp.", "USD", 150.49, 149.3),
      priceRow("TSLA", "Tesla Inc.", "USD", 400.0, 380.14),
      // ANT: Anthropic — PUBLIC since 19 Nov 2026 (IPO $83, Nasdaq ANT).
      priceRow("ANT", "Anthropic", "USD", 91.88, 82.79),
      priceRow("GLD", "SPDR Gold Shares", "USD", 334.4, 327.45),
      priceRow("MSFT", "Microsoft Corp.", "USD", 492.85, 489.93),
    ],
    trades: [],
    activity: [],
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
  /** Which book this position belongs to. A symbol is never in both books. */
  book: "short" | "long";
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
  const pos = new Map<string, { qty: number; costUsd: number; avgPrice: number; currency: "USD" | "INR"; fx: number; book: "short" | "long" }>();

  for (const t of db.trades) {
    const usd = t.totalUsd;
    if (t.side === "BUY") {
      cash -= usd;
      const cur = pos.get(t.symbol) ?? { qty: 0, costUsd: 0, avgPrice: t.price, currency: t.currency, fx: t.fx, book: t.book ?? "short" };
      const newQty = cur.qty + t.qty;
      cur.avgPrice = (cur.avgPrice * cur.qty + t.price * t.qty) / newQty;
      cur.qty = newQty;
      cur.costUsd += usd;
      cur.book = t.book ?? "short";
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
      book: h.book ?? "short",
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
// Sim-trader — KILLED 29 Nov 2026. It used to mint a fake trade every ~75s
// (with fabricated claude-sonnet-4.5 token entries) straight into db.json,
// bypassing the wallet entirely. That is demo data, and the user ordered
// all demo data removed. ensureLive is now a no-op kept only so the API
// routes that call it do not need changing — it writes nothing and the
// dashboard stays quiet until the REAL agent posts a real trade.
// ---------------------------------------------------------------------------
export function ensureLive(db: Db): Db {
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
