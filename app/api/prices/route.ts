import { NextResponse } from "next/server";
import { loadDb, ensureLive, saveDb, priceUsd } from "@/lib/store";
import { getRealPrices, getChartData, TIMEFRAMES, YAHOO_SYMBOLS, type Timeframe } from "@/lib/yahoo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * REAL prices from Yahoo Finance (lib/yahoo.ts, server-side, 60s cache).
 *
 * - No query params: all symbols, default view — BTC-USD live 5-minute
 *   intraday candles (trades 24/7); US + Indian equities real daily
 *   candles, last candle the Friday 27 Nov 2026 close (market closed
 *   Sun 29 Nov) — labelled "replay", never live.
 * - ?symbol=X&timeframe=1m|5m|10m|1h|1y: real Yahoo candles for that
 *   symbol + timeframe. 1m/10m = intraday (10m aggregates real 5m
 *   candles, Yahoo has no 10m interval), 1h = 5-day hourly, 1y = 1-year
 *   daily. If a timeframe has no data (closed market), the real daily
 *   closes are returned with a fallbackNote — never invented candles.
 * - If Yahoo fails for a symbol, the last good value is returned with
 *   stale: true. Prices are never invented. The fallback row is a real
 *   last-known Yahoo close, labelled stale — never "simulated".
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = searchParams.get("symbol");
  const tfParam = searchParams.get("timeframe");
  if (symbol) {
    const timeframe: Timeframe = (TIMEFRAMES as string[]).includes(tfParam ?? "")
      ? (tfParam as Timeframe)
      : "5m";
    if (!(YAHOO_SYMBOLS as readonly string[]).includes(symbol)) {
      return NextResponse.json({ error: `unknown symbol ${symbol}` }, { status: 400 });
    }
    try {
      const data = await getChartData(symbol, timeframe);
      return NextResponse.json({ ...data, sourceApi: "yahoo-finance" });
    } catch (err) {
      // Even the daily fallback failed — serve the default view so the
      // chart still has real data instead of erroring.
      const { bySymbol } = await getRealPrices();
      const p = bySymbol.get(symbol);
      if (!p) return NextResponse.json({ error: (err as Error).message }, { status: 502 });
      return NextResponse.json({
        symbol, timeframe, price: p.price, prevClose: p.prevClose,
        history: p.history, historyTimes: p.historyTimes, candles: p.candles,
        source: p.source, historyKind: p.historyKind, asOf: p.asOf, stale: true,
        fallbackNote: `Yahoo ${timeframe} data unavailable — showing the last good real data.`,
        sourceApi: "yahoo-finance",
      });
    }
  }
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
