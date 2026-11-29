import { NextResponse } from "next/server";
import { loadDb, ensureLive, computePortfolio } from "@/lib/store";
import { loadWallet, verifyWallet, walletTotals } from "@/lib/wallet";
import { getRealPrices, type RealCandle } from "@/lib/yahoo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ---------------------------------------------------------------------------
// FULL DATA API — GET /api/agent/state
//
// One call that tells the agent everything about its own book AND the whole
// market picture, so it does not have to stitch together /api/portfolio +
// /api/wallet + /api/trades + /api/prices every cycle. Built for the agent
// (the dashboard UI does not use it); the agent calls this first each cycle
// and falls back to the separate endpoints only if this one fails.
//
//   portfolio: cash, invested, total, realised/unrealised P&L, and every
//     open holding with per-symbol performance (avg cost, current price,
//     market value, unrealised P&L in $ and %).
//   wallet: the enforcing $1,000 book — balance, hash-chain verification,
//     in/out totals, ledger entry count.
//   recentTrades: latest 10 trades, newest first.
//   prices: current price + prev close per symbol (real Yahoo data).
//   activity: how many agent activity entries exist (liveness signal).
//   chart: per symbol, from the real Yahoo candles (60s server cache) —
//     last price, change %, trend (MA10/MA20), volatility (ATR %), support /
//     resistance (recent swing levels), average + last volume, volume spike.
//     This is the agent's "view the whole thing" block; its deep
//     multi-timeframe look (1m/5m/10m/1h/1y combos) pulls /api/prices for
//     the top candidate only.
// ---------------------------------------------------------------------------

function sma(values: number[], n: number): number | null {
  if (values.length < n) return null;
  const s = values.slice(-n);
  return s.reduce((a, b) => a + b, 0) / n;
}

function atrOf(candles: RealCandle[], n = 14): number | null {
  if (candles.length < 2) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high ?? candles[i].close;
    const l = candles[i].low ?? candles[i].close;
    trs.push(Math.max(h - l, Math.abs(h - candles[i - 1].close), Math.abs(l - candles[i - 1].close)));
  }
  const s = trs.slice(-n);
  return s.length ? s.reduce((a, b) => a + b, 0) / s.length : null;
}

function chartSummary(candles: RealCandle[], history: number[]) {
  const closes = history.filter((x) => typeof x === "number" && x > 0);
  const last = closes[closes.length - 1];
  if (!last || closes.length < 10) return null;
  const ma10 = sma(closes, 10);
  const ma20 = sma(closes, 20);
  let score = 0;
  if (ma10) score += last > ma10 ? 25 : -25;
  if (ma20) score += last > ma20 ? 25 : -25;
  if (ma10 && ma20) score += ma10 > ma20 ? 20 : -20;
  const recent = closes.slice(-5);
  let hh = 0, hl = 0;
  for (let i = 1; i < recent.length; i++) { if (recent[i] > recent[i - 1]) hh++; else hl++; }
  score += (hh - hl) * 5;
  score = Math.max(-100, Math.min(100, score));
  const a = atrOf(candles);
  const vols = candles.map((c) => c.volume).filter((v): v is number => typeof v === "number" && v > 0);
  const avgVol = vols.length >= 5 ? vols.slice(-21, -1).reduce((x, y) => x + y, 0) / Math.max(1, vols.slice(-21, -1).length) : null;
  const lastVol = vols.length ? vols[vols.length - 1] : null;
  const window = candles.slice(-20);
  const swingLows: number[] = [], swingHighs: number[] = [];
  for (let i = 1; i < window.length - 1; i++) {
    if (window[i].low <= window[i - 1].low && window[i].low <= window[i + 1].low) swingLows.push(window[i].low);
    if (window[i].high >= window[i - 1].high && window[i].high >= window[i + 1].high) swingHighs.push(window[i].high);
  }
  const support = swingLows.filter((x) => x < last).sort((x, y) => y - x)[0] ?? Math.min(...window.map((c) => c.low));
  const resistance = swingHighs.filter((x) => x > last).sort((x, y) => x - y)[0] ?? Math.max(...window.map((c) => c.high));
  return {
    last,
    changePct: closes.length >= 2 ? +(((last - closes[closes.length - 2]) / closes[closes.length - 2]) * 100).toFixed(2) : 0,
    trend: score >= 30 ? "up" : score <= -30 ? "down" : "flat",
    trendScore: score,
    ma10: ma10 ? +ma10.toFixed(2) : null,
    ma20: ma20 ? +ma20.toFixed(2) : null,
    atr: a ? +a.toFixed(2) : null,
    atrPct: a ? +((a / last) * 100).toFixed(2) : null,
    support: +support.toFixed(2),
    resistance: +resistance.toFixed(2),
    avgVolume: avgVol ? Math.round(avgVol) : null,
    lastVolume: lastVol ?? null,
    volumeSpike: avgVol && lastVol ? lastVol >= 1.5 * avgVol : false,
  };
}

export async function GET() {
  const db = ensureLive(loadDb());
  const portfolio = computePortfolio(db);
  const wallet = loadWallet();
  const verification = verifyWallet(wallet);
  const holdings = portfolio.holdings.map((h) => ({
    ...h,
    pnlPct: h.costUsd ? +((h.unrealisedUsd / h.costUsd) * 100).toFixed(2) : 0,
  }));
  const recentTrades = [...db.trades]
    .sort((a, b) => +new Date(b.time) - +new Date(a.time))
    .slice(0, 10);
  // Full-data chart block: real Yahoo candles via the 60s server cache.
  const { bySymbol } = await getRealPrices();
  const chart: Record<string, unknown> = {};
  for (const [symbol, p] of bySymbol) {
    const summary = chartSummary(p.candles, p.history);
    if (summary) chart[symbol] = { ...summary, source: p.source, asOf: p.asOf };
  }
  return NextResponse.json({
    asOf: new Date().toISOString(),
    portfolio: { ...portfolio, holdings },
    wallet: {
      balance: wallet.balance,
      startingBalance: wallet.startingBalance,
      currency: wallet.currency,
      entries: wallet.entries.length,
      verified: verification.ok,
      totals: walletTotals(wallet),
    },
    recentTrades,
    prices: db.prices.map((p) => ({ symbol: p.symbol, price: p.price, prevClose: p.prevClose })),
    chart,
    activityCount: db.activity.length,
    tradeCount: db.trades.length,
  });
}
