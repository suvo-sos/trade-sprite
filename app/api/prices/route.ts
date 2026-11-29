import { NextResponse } from "next/server";
import { loadDb, ensureLive, saveDb, priceUsd } from "@/lib/store";
import { getRealPrices } from "@/lib/yahoo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * REAL prices from Yahoo Finance (lib/yahoo.ts, server-side, 60s cache).
 *
 * - BTC-USD: live 5-minute intraday candles (trades 24/7).
 * - US + Indian equities: real daily candles; the last candle is the
 *   Friday 27 Nov 2026 close (market closed Sun 29 Nov) — labelled
 *   "replay", never live.
 * - If Yahoo fails for a symbol, the last good value is returned with
 *   stale: true. Prices are never invented. The fallback row is a real
 *   last-known Yahoo close, labelled stale — never "simulated".
 */
export async function GET() {
  const db = ensureLive(loadDb());
  const { bySymbol, fetchedAt, failed } = await getRealPrices();

  let changed = false;
  for (const p of db.prices) {
    const real = bySymbol.get(p.symbol);
    if (!real) {
      // No Yahoo data at all for this symbol (never fetched successfully)
      // — keep the last-known real close and label it stale, never simulated.
      if (p.source !== "replay" || !p.stale) {
        p.source = "replay";
        p.stale = true;
        changed = true;
      }
      continue;
    }
    if (
      p.price !== real.price ||
      p.prevClose !== real.prevClose ||
      p.source !== real.source ||
      p.asOf !== real.asOf ||
      p.stale !== real.stale
    ) {
      changed = true;
    }
    p.price = real.price;
    p.prevClose = real.prevClose;
    p.history = real.history;
    p.historyTimes = real.historyTimes;
    p.candles = real.candles;
    p.source = real.source;
    p.historyKind = real.historyKind;
    p.asOf = real.asOf;
    p.stale = real.stale;
  }
  if (changed) saveDb(db);

  const prices = db.prices.map((p) => ({
    ...p,
    priceUsd: +priceUsd(p).toFixed(2),
    changePct: +(((p.price - p.prevClose) / p.prevClose) * 100).toFixed(2),
  }));
  return NextResponse.json({
    prices,
    asOf: new Date(fetchedAt).toISOString(),
    source: "yahoo-finance",
    failedSymbols: failed,
    note: "Real Yahoo Finance prices. BTC-USD is live (5-min intraday, trades 24/7); US + Indian equities are the real Friday 27 Nov 2026 close (market closed Sun 29 Nov) — replay, not live. Stale rows are labelled stale, never invented.",
  });
}
