/**
 * Real prices from Yahoo Finance (chart API, no key) — server-side only.
 *
 * Honesty rules:
 * - BTC-USD trades 24/7: intraday 5-minute candles are LIVE while the
 *   market is running. US + Indian equities are CLOSED on Sun 29 Nov
 *   2026, so their "price" is the real Friday 27 Nov 2026 close, and
 *   every label must say replay, never live. Indian prices are real
 *   Yahoo closes too (RELIANCE.NS / TCS.NS) — NOT simulated.
 * - Prev close comes from the previous completed daily candle
 *   (closes[-2]), because Yahoo's meta.chartPreviousClose is
 *   inconsistent with the candles (same finding as agent/index.js).
 * - Nothing is ever invented: if Yahoo fails for a symbol, that symbol
 *   is returned stale from the last good data (or the seed row) with
 *   stale: true. The dashboard labels stale rows instead of showing a
 *   made-up price.
 * - 60s server-side cache so the dashboard's 3s polling does not hammer
 *   Yahoo. The cache lives in module scope (one server process).
 */

export interface RealCandle {
  time: number; // unix seconds (UTC)
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface RealPrice {
  symbol: string;
  price: number;
  prevClose: number;
  /** Real closes, oldest → newest, matching historyTimes. */
  history: number[];
  /** Real unix timestamps for `history` (daily candles, or 5m for BTC). */
  historyTimes: number[];
  /** Real OHLC candles (daily, or 5m intraday for BTC). */
  candles: RealCandle[];
  /** "live" only for BTC intraday; everything else is a Friday-close replay. */
  source: "live" | "replay";
  /** "intraday-5m" for BTC, "daily" for everything else. */
  historyKind: "intraday-5m" | "daily";
  /** ISO time of the last candle. */
  asOf: string;
  stale: boolean;
}

export const YAHOO_SYMBOLS = [
  "BTC-USD",
  "AAPL",
  "NVDA",
  "TSLA",
  "ANT",
  "GLD",
  "MSFT",
  "RELIANCE.NS",
  "TCS.NS",
] as const;

const UA = { "User-Agent": "TradeSprite-Dashboard/1.0 (paper trading demo)" };

interface YahooResult {
  meta: { regularMarketPrice?: number; regularMarketTime?: number; chartPreviousClose?: number };
  timestamp?: number[];
  indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[] }[] };
}

async function fetchYahoo(symbol: string, range: string, interval: string): Promise<YahooResult> {
  const url = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status} for ${symbol}`);
  const data = await res.json();
  const result = data?.chart?.result?.[0] as YahooResult | undefined;
  if (!result) throw new Error(`Yahoo: no result for ${symbol}`);
  return result;
}

function candlesFrom(result: YahooResult): RealCandle[] {
  const ts = result.timestamp ?? [];
  const q = result.indicators?.quote?.[0] ?? {};
  const out: RealCandle[] = [];
  for (let i = 0; i < ts.length; i++) {
    const close = q.close?.[i];
    if (typeof close !== "number" || close <= 0) continue;
    const open = q.open?.[i];
    const high = q.high?.[i];
    const low = q.low?.[i];
    out.push({
      time: ts[i],
      open: typeof open === "number" ? open : close,
      high: typeof high === "number" ? high : close,
      low: typeof low === "number" ? low : close,
      close,
    });
  }
  return out;
}

async function fetchSymbol(symbol: string): Promise<RealPrice> {
  if (symbol === "BTC-USD") {
    // Live intraday 5m candles + daily candles for the prev close.
    const [intra, daily] = await Promise.all([
      fetchYahoo(symbol, "1d", "5m"),
      fetchYahoo(symbol, "5d", "1d"),
    ]);
    const candles = candlesFrom(intra);
    if (candles.length < 2) throw new Error("BTC-USD: not enough intraday candles");
    const dailyCloses = candlesFrom(daily).map((c) => c.close);
    const prevClose = dailyCloses.length >= 2 ? dailyCloses[dailyCloses.length - 2] : candles[0].close;
    const last = candles[candles.length - 1];
    return {
      symbol,
      price: last.close,
      prevClose,
      history: candles.map((c) => c.close),
      historyTimes: candles.map((c) => c.time),
      candles,
      source: "live",
      historyKind: "intraday-5m",
      asOf: new Date(last.time * 1000).toISOString(),
      stale: false,
    };
  }
  // Equities / ETF / Indian stocks: real daily candles, 1 month of history.
  const result = await fetchYahoo(symbol, "1mo", "1d");
  const candles = candlesFrom(result);
  if (candles.length < 2) throw new Error(`${symbol}: not enough daily candles`);
  const last = candles[candles.length - 1];
  const prevClose = candles[candles.length - 2].close;
  return {
    symbol,
    price: last.close,
    prevClose,
    history: candles.map((c) => c.close),
    historyTimes: candles.map((c) => c.time),
    candles,
    source: "replay",
    historyKind: "daily",
    asOf: new Date(last.time * 1000).toISOString(),
    stale: false,
  };
}

// 60s cache: { fetchedAt, bySymbol }
let cache: { at: number; bySymbol: Map<string, RealPrice> } | null = null;

export async function getRealPrices(): Promise<{ bySymbol: Map<string, RealPrice>; fetchedAt: number; failed: string[] }> {
  const now = Date.now();
  if (cache && now - cache.at < 60_000) {
    return { bySymbol: cache.bySymbol, fetchedAt: cache.at, failed: [] };
  }
  const bySymbol = new Map<string, RealPrice>(cache?.bySymbol);
  const failed: string[] = [];
  // Fetch all symbols in parallel; a failure for one symbol must not
  // kill the others — failed symbols keep their last good value.
  await Promise.all(
    YAHOO_SYMBOLS.map(async (symbol) => {
      try {
        bySymbol.set(symbol, await fetchSymbol(symbol));
      } catch (err) {
        failed.push(symbol);
        const prev = bySymbol.get(symbol);
        if (prev) bySymbol.set(symbol, { ...prev, stale: true });
        else console.warn(`[yahoo] ${symbol} failed (${(err as Error).message}) — no last good value`);
      }
    }),
  );
  cache = { at: now, bySymbol };
  return { bySymbol, fetchedAt: now, failed };
}
