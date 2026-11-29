"use client";

import { useEffect, useRef, useState } from "react";
import {
  AreaSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";

export interface ChartPrice {
  symbol: string;
  price: number;
  prevClose: number;
  history: number[];
}

/**
 * TradingView-style chart (TradingView Lightweight Charts, area series).
 * Real library, real rendering — no fake candlesticks: the API only gives
 * price points (no OHLC), so this is an area series over the symbol's
 * real `history` ticks. Times are the tick times: the last tick is now,
 * earlier ticks are 1 minute apart. No points are invented.
 *
 * NOTE: the container element is held in state (callback ref), not a
 * plain ref — the chart div only mounts once prices have loaded, and a
 * plain-ref effect with [theme] deps would never re-run after that mount.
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
  const seriesRef = useRef<ISeriesApi<"Area"> | null>(null);
  const prevCloseLineRef = useRef<ReturnType<ISeriesApi<"Area">["createPriceLine"]> | null>(null);

  // Create / recreate the chart when the theme changes or the container mounts.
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
    const series = chart.addSeries(AreaSeries, {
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

    const ro = new ResizeObserver(() => {
      chart.applyOptions({ width: el.clientWidth, height: el.clientHeight });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      prevCloseLineRef.current = null;
    };
  }, [theme, containerEl]);

  // Feed the real history into the series whenever it changes.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series || !price) return;
    const data = price.history && price.history.length > 0 ? [...price.history] : [price.price];
    if (data[data.length - 1] !== price.price) data[data.length - 1] = price.price;
    if (data.length < 2) return;
    const nowMin = Math.floor(Date.now() / 60000) * 60;
    const points = data.map((value, i) => ({
      time: (nowMin - (data.length - 1 - i) * 60) as UTCTimestamp,
      value,
    }));
    series.setData(points);
    // Dashed prev-close reference line, TradingView-style (remove the
    // old one first — this effect re-runs on every 3s poll).
    if (prevCloseLineRef.current) series.removePriceLine(prevCloseLineRef.current);
    prevCloseLineRef.current = series.createPriceLine({
      price: price.prevClose,
      color: "#999999",
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: "Prev close",
    });
    chartRef.current?.timeScale().setVisibleLogicalRange({
      from: -2,
      to: points.length + 1,
    });
  }, [price]);

  if (!price) return <div className="chart-empty">Pick a symbol above to see its chart.</div>;
  const data = price.history && price.history.length > 0 ? price.history : [price.price];
  if (data.length < 2) {
    return (
      <div className="chart-empty">
        Not enough data yet for {price.symbol} — only {data.length} price point
        so far. The chart appears once a few ticks have arrived.
      </div>
    );
  }
  return <div ref={setContainerEl} className="tv-chart" aria-label={`${price.symbol} price chart, ${data.length} ticks`} />;
}
