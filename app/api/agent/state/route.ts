import { NextResponse } from "next/server";
import { loadDb, ensureLive, computePortfolio } from "@/lib/store";
import { loadWallet, verifyWallet, walletTotals } from "@/lib/wallet";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ---------------------------------------------------------------------------
// INNER API — GET /api/agent/state
//
// One call that tells the agent everything about its own book, so it does
// not have to stitch together /api/portfolio + /api/wallet + /api/trades +
// /api/prices every cycle. Built for the agent (the dashboard UI does not
// use it); the agent calls this first each cycle and falls back to the
// separate endpoints only if this one fails.
//
//   portfolio: cash, invested, total, realised/unrealised P&L, and every
//     open holding with per-symbol performance (avg cost, current price,
//     market value, unrealised P&L in $ and %).
//   wallet: the enforcing $1,000 book — balance, hash-chain verification,
//     in/out totals, ledger entry count.
//   recentTrades: latest 10 trades, newest first.
//   prices: current price + prev close per symbol (real Yahoo data).
//   activity: how many agent activity entries exist (liveness signal).
// ---------------------------------------------------------------------------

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
    activityCount: db.activity.length,
    tradeCount: db.trades.length,
  });
}
