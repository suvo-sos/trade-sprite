/**
 * Real prices from Yahoo Finance (chart API, no key) — server-side only.
 *
 * Honesty rules:
 * - BTC-USD trades 24/7: intraday 5-minute candles are LIVE while the
 *   market is running. US equities are CLOSED on Sun 29 Nov
 *   2026, so their "price" is the real Friday 27 Nov 2026 close, and
 *   every label must say replay, never live.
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
  /** Real traded volume for the candle (Yahoo quote.volume), when present. */
  volume?: number;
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

/** Chart timeframes the dashboard offers. Yahoo has no 10m interval, so
 *  10m candles are built by aggregating real 5m candles (2 → 1) — still
 *  real data, never invented. */
export type Timeframe = "1m" | "5m" | "10m" | "1h" | "1y";
export const TIMEFRAMES: Timeframe[] = ["1m", "5m", "10m", "1h", "1y"];

export interface ChartData {
  symbol: string;
  timeframe: Timeframe;
  price: number;
  prevClose: number;
  history: number[];
  historyTimes: number[];
  candles: RealCandle[];
  source: "live" | "replay";
  historyKind: string;
  asOf: string;
  stale: boolean;
  /** Set when the requested timeframe had no real data (e.g. 1m for a
   *  closed market) and daily closes were shown instead — honest label. */
  fallbackNote?: string;
}

export const YAHOO_SYMBOLS = [
  "BTC-USD",
  "AAPL",
  "NVDA",
  "TSLA",
  "ANT",
  "GLD",
  "MSFT",
] as const;

const UA = { "User-Agent": "TradeSprite-Dashboard/1.0 (paper trading)" };

interface YahooResult {
  meta: { regularMarketPrice?: number; regularMarketTime?: number; chartPreviousClose?: number };
  timestamp?: number[];
  indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }[] };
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
    const volume = q.volume?.[i];
    out.push({
      time: ts[i],
      open: typeof open === "number" ? open : close,
      high: typeof high === "number" ? high : close,
      low: typeof low === "number" ? low : close,
      close,
      volume: typeof volume === "number" && volume > 0 ? volume : undefined,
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
  // Equities / ETF: real daily candles, 1 month of history.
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

/** Aggregate real candles into wider buckets (e.g. 5m → 10m).
 *  open = first open, high = max high, low = min low, close = last close. */
function aggregateCandles(candles: RealCandle[], bucketSeconds: number): RealCandle[] {
  const buckets = new Map<number, RealCandle>();
  for (const c of candles) {
    const t = Math.floor(c.time / bucketSeconds) * bucketSeconds;
    const b = buckets.get(t);
    if (!b) {
      buckets.set(t, { time: t, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume });
    } else {
      b.high = Math.max(b.high, c.high);
      b.low = Math.min(b.low, c.low);
      b.close = c.close;
      if (typeof c.volume === "number") b.volume = (b.volume ?? 0) + c.volume;
    }
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

/** Prev close from real daily candles (closes[-2]), same rule as the
 *  default fetch — Yahoo's meta.chartPreviousClose is inconsistent. */
async function dailyPrevClose(symbol: string): Promise<number | null> {
  try {
    const daily = candlesFrom(await fetchYahoo(symbol, "5d", "1d"));
    return daily.length >= 2 ? daily[daily.length - 2].close : null;
  } catch {
    return null;
  }
}

/** Daily candles (1 month) — the honest fallback when an intraday
 *  timeframe has no data because the market is closed. */
async function dailyCandles(symbol: string): Promise<RealCandle[]> {
  return candlesFrom(await fetchYahoo(symbol, "1mo", "1d"));
}

/**
 * Real Yahoo candles for one symbol + timeframe.
 * - 1m: 1-day / 1-minute intraday (BTC 24/7; equities fall back to daily
 *   closes with a note when the market is closed — no intraday data exists).
 * - 5m: the default — BTC live intraday, equities daily closes.
 * - 10m: real 5m candles aggregated 2 → 1 (Yahoo has no 10m interval).
 * - 1h: 5-day / 60-minute candles (BTC 24/7; equities = last 5 trading days).
 * - 1y: 1-year / daily candles.
 * Never invents candles: if an intraday fetch returns < 2 candles, the
 * daily closes are shown instead with fallbackNote set.
 */
export async function fetchChartData(symbol: string, timeframe: Timeframe): Promise<ChartData> {
  const isBtc = symbol === "BTC-USD";
  let candles: RealCandle[] = [];
  let historyKind = "daily";
  let source: "live" | "replay" = "replay";
  let fallbackNote: string | undefined;

  try {
    if (timeframe === "1y") {
      candles = candlesFrom(await fetchYahoo(symbol, "1y", "1d"));
      historyKind = "daily";
    } else if (timeframe === "1h") {
      candles = candlesFrom(await fetchYahoo(symbol, "5d", "60m"));
      historyKind = "intraday-1h";
      if (candles.length >= 2 && isBtc) source = "live";
    } else if (timeframe === "1m" || timeframe === "10m") {
      const interval = timeframe === "1m" ? "1m" : "5m";
      candles = candlesFrom(await fetchYahoo(symbol, "1d", interval));
      historyKind = timeframe === "1m" ? "intraday-1m" : "intraday-10m";
      if (timeframe === "10m" && candles.length >= 2) candles = aggregateCandles(candles, 600);
      if (candles.length >= 2 && isBtc) source = "live";
    }
  } catch {
    // Intraday fetch failed (e.g. market closed) — fall through to the
    // daily fallback below instead of failing the chart.
    candles = [];
  }

  if (timeframe !== "5m" && candles.length < 2) {
    // No intraday data (market closed, or Yahoo returned nothing) — show
    // the real daily closes instead and say so, never an empty chart.
    candles = await dailyCandles(symbol);
    historyKind = "daily";
    source = "replay";
    fallbackNote = `No ${timeframe} data — market closed. Showing real daily closes instead (last close ${candles.length ? new Date(candles[candles.length - 1].time * 1000).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "n/a"}).`;
  }

  if (timeframe === "5m") {
    // Default view = the same data as getRealPrices() for this symbol.
    const p = await fetchSymbol(symbol);
    return {
      symbol, timeframe, price: p.price, prevClose: p.prevClose,
      history: p.history, historyTimes: p.historyTimes, candles: p.candles,
      source: p.source, historyKind: p.historyKind, asOf: p.asOf, stale: p.stale,
    };
  }

  if (candles.length < 2) throw new Error(`${symbol} ${timeframe}: not enough real candles`);
  const last = candles[candles.length - 1];
  const prevClose = timeframe === "1y"
    ? candles[candles.length - 2].close
    : (await dailyPrevClose(symbol)) ?? candles[candles.length - 2].close;
  return {
    symbol, timeframe, price: last.close, prevClose,
    history: candles.map((c) => c.close),
    historyTimes: candles.map((c) => c.time),
    candles, source, historyKind,
    asOf: new Date(last.time * 1000).toISOString(),
    stale: false, fallbackNote,
  };
}

// 60s cache per symbol+timeframe for chart data.
const tfCache = new Map<string, { at: number; data: ChartData }>();

export async function getChartData(symbol: string, timeframe: Timeframe): Promise<ChartData> {
  const key = `${symbol}:${timeframe}`;
  const hit = tfCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.data;
  const data = await fetchChartData(symbol, timeframe);
  tfCache.set(key, { at: Date.now(), data });
  return data;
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
