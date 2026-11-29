"use client";

import { useEffect, useRef, useState } from "react";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";

export interface ChartCandle {
  time: number; // unix seconds (UTC), real Yahoo candle time
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface ChartPrice {
  symbol: string;
  price: number;
  prevClose: number;
  history: number[];
  /** Real unix timestamps for `history` (Yahoo candles). */
  historyTimes?: number[];
  /** Real OHLC candles (Yahoo). When present the chart is candlesticks. */
  candles?: ChartCandle[];
  source?: "live" | "replay" | "simulated";
  historyKind?: "intraday-5m" | "daily";
  asOf?: string;
  stale?: boolean;
}

type AnySeries = ISeriesApi<"Area"> | ISeriesApi<"Candlestick">;

/**
 * TradingView-style chart (TradingView Lightweight Charts).
 * REAL data only: when Yahoo OHLC candles are present this is a real
 * candlestick chart; otherwise it falls back to an area series over the
 * real close history. Times are the REAL candle timestamps from Yahoo —
 * never fake "1 minute apart ending now" ticks.
 */
export default function TradingChart({
  price,
  theme,
}: {
  price: ChartPrice | undefined;
  theme: "dark" | "light";
}) {
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<AnySeries | null>(null);
  const seriesKindRef = useRef<"candle" | "area" | null>(null);
  const prevCloseLineRef = useRef<ReturnType<AnySeries["createPriceLine"]> | null>(null);

  // Create / recreate the chart when the theme changes, the container
  // mounts, or the series kind changes (candles vs area).
  const useCandles = !!price?.candles && price.candles.length >= 2;
  useEffect(() => {
    const el = containerEl;
    if (!el) return;
    const dark = theme === "dark";
    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight,
      layout: {
        background: { type: ColorType.Solid, color: dark ? "#000000" : "#ffffff" },
        textColor: dark ? "#a1a1a1" : "#666666",
        fontSize: 12,
        fontFamily:
          '"Geist", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      },
      grid: {
        vertLines: { color: dark ? "#171717" : "#f5f5f5" },
        horzLines: { color: dark ? "#262626" : "#eaeaea" },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: dark ? "#262626" : "#eaeaea" },
      timeScale: {
        borderColor: dark ? "#262626" : "#eaeaea",
        timeVisible: true,
        secondsVisible: false,
      },
    });
    const series: AnySeries = useCandles
      ? chart.addSeries(CandlestickSeries, {
          upColor: "#17c964",
          downColor: "#f31260",
          borderVisible: false,
          wickUpColor: "#17c964",
          wickDownColor: "#f31260",
          priceLineVisible: true,
          lastValueVisible: true,
        })
      : chart.addSeries(AreaSeries, {
          lineColor: "#0070f3",
          topColor: "rgba(0, 112, 243, 0.28)",
          bottomColor: "rgba(0, 112, 243, 0.02)",
          lineWidth: 2,
          priceLineVisible: true,
          lastValueVisible: true,
          crosshairMarkerRadius: 5,
          crosshairMarkerBorderColor: "#0070f3",
          crosshairMarkerBackgroundColor: dark ? "#000000" : "#ffffff",
        });
    chartRef.current = chart;
    seriesRef.current = series;
    seriesKindRef.current = useCandles ? "candle" : "area";

    const ro = new ResizeObserver(() => {
      chart.applyOptions({ width: el.clientWidth, height: el.clientHeight });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      seriesKindRef.current = null;
      prevCloseLineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, containerEl, useCandles]);

  // Feed the REAL Yahoo data into the series whenever it changes.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series || !price) return;
    const kind = seriesKindRef.current;
    if (kind === "candle" && price.candles && price.candles.length >= 2) {
      const points = price.candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }));
      (series as ISeriesApi<"Candlestick">).setData(points);
      chartRef.current?.timeScale().setVisibleLogicalRange({ from: -2, to: points.length + 1 });
    } else {
      const data = price.history && price.history.length > 0 ? [...price.history] : [price.price];
      if (data[data.length - 1] !== price.price) data[data.length - 1] = price.price;
      if (data.length < 2) return;
      // Real timestamps when Yahoo supplied them; only fall back to
      // 1-minute spacing for legacy seed rows with no timestamps.
      const times = price.historyTimes && price.historyTimes.length === data.length
        ? price.historyTimes
        : (() => {
            const nowMin = Math.floor(Date.now() / 60000) * 60;
            return data.map((_, i) => nowMin - (data.length - 1 - i) * 60);
          })();
      const points = data.map((value, i) => ({ time: times[i] as UTCTimestamp, value }));
      (series as ISeriesApi<"Area">).setData(points);
      chartRef.current?.timeScale().setVisibleLogicalRange({ from: -2, to: points.length + 1 });
    }
    // Dashed prev-close reference line (remove the old one first — this
    // effect re-runs on every 3s poll).
    if (prevCloseLineRef.current) series.removePriceLine(prevCloseLineRef.current);
    prevCloseLineRef.current = series.createPriceLine({
      price: price.prevClose,
      color: "#999999",
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: "Prev close",
    });
  }, [price]);

  if (!price) return <div className="chart-empty">Pick a symbol above to see its chart.</div>;
  const data = price.history && price.history.length > 0 ? price.history : [price.price];
  if (data.length < 2 && !(price.candles && price.candles.length >= 2)) {
    return (
      <div className="chart-empty">
        Not enough data yet for {price.symbol} — only {data.length} price point
        so far. The chart appears once a few ticks have arrived.
      </div>
    );
  }
  return <div ref={setContainerEl} className="tv-chart" aria-label={`${price.symbol} price chart, ${useCandles ? "real Yahoo candles" : `${data.length} real price points`}`} />;
}
