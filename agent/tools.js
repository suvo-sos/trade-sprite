// Trade Sprite — trader toolset (agent/tools.js).
//
// Pure functions over REAL data only (Yahoo candles/quotes, Firecrawl news).
// Every tool has a never-throw contract: bad or missing data returns an
// empty observation, never an exception. Anything that is a proxy is
// labelled PROXY in its output — the agent never presents a proxy as fact.
//
// Design (from the web research): a tool registry with name + purpose +
// typed observations, a ReAct loop that reads them, step budgets, and an
// auditable trace (each call is logged as `tool: <name>`).

export const TOOLS = [
  { name: "market_trend", purpose: "Trend from MA10/MA20 + higher highs/lows, score -100..+100" },
  { name: "news_catalysts", purpose: "Classify Firecrawl headlines into catalysts (earnings, product, analyst, macro, CEO)" },
  { name: "volume", purpose: "Last volume vs 20-period average, spike flag" },
  { name: "liquidity", purpose: "Average daily value traded + days to exit a position of a given size" },
  { name: "volatility", purpose: "ATR in $ and %, band width" },
  { name: "institutional_activity", purpose: "PROXY: volume spike + wide range + news confluence (real block/dark-pool data is not available from Yahoo)" },
  { name: "support_resistance", purpose: "Support / resistance from recent swing highs and lows" },
  { name: "risk_reward", purpose: "R:R ratio for entry/stop/target, min 1.5 filter" },
  { name: "stop_loss", purpose: "Pre-trade stop from 1.5x ATR + $ risk + % of wallet; blocks the BUY if risk > 20% of wallet" },
  { name: "chart_signals", purpose: "Multi-timeframe (1m/5m/10m/1h/1y) trend combo + conflict flag" },
];

const closesOf = (candles) => (candles || []).map((c) => c.close).filter((x) => typeof x === "number" && x > 0);
const sma = (values, n) => {
  if (!values || values.length < n) return null;
  const slice = values.slice(-n);
  return slice.reduce((a, b) => a + b, 0) / n;
};
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Average True Range (ATR) over the last n candles. */
export function atr(candles, n = 14) {
  const cs = (candles || []).filter((c) => typeof c.close === "number");
  if (cs.length < 2) return null;
  const trs = [];
  for (let i = 1; i < cs.length; i++) {
    const h = cs[i].high ?? cs[i].close;
    const l = cs[i].low ?? cs[i].close;
    const prev = cs[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - prev), Math.abs(l - prev)));
  }
  const slice = trs.slice(-n);
  return slice.length ? slice.reduce((a, b) => a + b, 0) / slice.length : null;
}

/** 1. Market trend: MA10/MA20 + higher highs/lows. Score -100 (bearish) .. +100 (bullish). */
export function marketTrend(candles) {
  const closes = closesOf(candles);
  const last = closes[closes.length - 1];
  if (!last || closes.length < 10) return { tool: "market_trend", ok: false, summary: "not enough candles" };
  const ma10 = sma(closes, 10);
  const ma20 = closes.length >= 20 ? sma(closes, 20) : null;
  let score = 0;
  if (ma10) score += last > ma10 ? 25 : -25;
  if (ma20) score += last > ma20 ? 25 : -25;
  if (ma10 && ma20) score += ma10 > ma20 ? 20 : -20;
  // Higher highs / higher lows over the last 5 closes.
  const recent = closes.slice(-5);
  let hh = 0, hl = 0;
  for (let i = 1; i < recent.length; i++) { if (recent[i] > recent[i - 1]) hh++; else hl++; }
  score += (hh - hl) * 5;
  score = Math.max(-100, Math.min(100, score));
  const trend = score >= 30 ? "up" : score <= -30 ? "down" : "flat";
  return { tool: "market_trend", ok: true, trend, score, last, ma10: ma10 && +ma10.toFixed(2), ma20: ma20 && +ma20.toFixed(2), summary: `trend ${trend} (${score}) — price $${last} vs MA10 $${ma10?.toFixed(2)}${ma20 ? ` / MA20 $${ma20.toFixed(2)}` : ""}` };
}

/** 2. News catalysts: classify headlines by kind. */
const CATALYST_WORDS = {
  earnings: ["earnings", "revenue", "profit", "guidance", "quarter", "eps"],
  product: ["launch", "unveil", "release", "chip", "model", "product", "update", "feature"],
  analyst: ["analyst", "upgrade", "downgrade", "price target", "rating", "buy", "sell rating"],
  macro: ["fed", "rate", "inflation", "cpi", "tariff", "recession", "gdp"],
  leadership: ["ceo", "founder", "executive", "resign", "appoint"],
};
export function newsCatalysts(items) {
  const list = (items || []).map((it) => {
    const text = `${it.title || ""} ${it.snippet || ""}`.toLowerCase();
    const kinds = Object.entries(CATALYST_WORDS).filter(([, words]) => words.some((w) => text.includes(w))).map(([k]) => k);
    return { title: it.title, url: it.url, kinds: kinds.length ? kinds : ["general"] };
  });
  const kinds = [...new Set(list.flatMap((x) => x.kinds))];
  return { tool: "news_catalysts", ok: true, count: list.length, kinds, items: list, summary: list.length ? `${list.length} headlines → catalysts: ${kinds.join(", ")}` : "no headlines" };
}

/** 3. Volume: last volume vs 20-period average. */
export function volumeTool(candles) {
  const vols = (candles || []).map((c) => c.volume).filter((v) => typeof v === "number" && v > 0);
  if (vols.length < 5) return { tool: "volume", ok: false, summary: "no volume data in candles" };
  const last = vols[vols.length - 1];
  const avgVol = avg(vols.slice(-21, -1)) ?? avg(vols.slice(0, -1));
  const ratio = avgVol ? last / avgVol : null;
  const spike = ratio !== null && ratio >= 1.5;
  return { tool: "volume", ok: true, last, avg: Math.round(avgVol || 0), ratio: ratio && +ratio.toFixed(2), spike, summary: `volume ${last.toLocaleString()} vs 20-avg ${Math.round(avgVol || 0).toLocaleString()} (${ratio?.toFixed(2)}x)${spike ? " — SPIKE" : ""}` };
}

/** 4. Liquidity: average daily value traded + days to exit a position. */
export function liquidityTool(candles, price, qty) {
  const vols = (candles || []).map((c) => c.volume).filter((v) => typeof v === "number" && v > 0);
  if (!vols.length || !price) return { tool: "liquidity", ok: false, summary: "no volume data" };
  const avgVol = avg(vols.slice(-20));
  const avgValue = avgVol * price;
  const positionValue = (qty || 0) * price;
  const daysToExit = avgVol ? positionValue / (avgVol * price) : null;
  const verdict = avgValue >= 10_000_000 ? "liquid" : avgValue >= 1_000_000 ? "ok" : "thin";
  return { tool: "liquidity", ok: true, avgDailyVolume: Math.round(avgVol), avgDailyValue: Math.round(avgValue), daysToExit: daysToExit !== null ? +daysToExit.toFixed(2) : null, verdict, summary: `liquidity ${verdict} — avg daily value $${Math.round(avgValue).toLocaleString()}, position $${Math.round(positionValue).toLocaleString()} ≈ ${daysToExit?.toFixed(2)} days of volume to exit` };
}

/** 5. Volatility: ATR in $ and % + band width (std dev of closes / price). */
export function volatilityTool(candles) {
  const closes = closesOf(candles);
  const last = closes[closes.length - 1];
  const a = atr(candles, 14);
  if (!a || !last) return { tool: "volatility", ok: false, summary: "not enough candles" };
  const mean = avg(closes.slice(-20));
  const sd = mean ? Math.sqrt(avg(closes.slice(-20).map((x) => (x - mean) ** 2))) : null;
  const atrPct = (a / last) * 100;
  const bandPct = sd ? (sd / last) * 100 : null;
  return { tool: "volatility", ok: true, atr: +a.toFixed(2), atrPct: +atrPct.toFixed(2), bandPct: bandPct !== null ? +bandPct.toFixed(2) : null, summary: `volatility ATR $${a.toFixed(2)} (${atrPct.toFixed(2)}% of price)${bandPct !== null ? `, band ±${bandPct.toFixed(2)}%` : ""}` };
}

/** 6. Institutional activity — PROXY. Real block/dark-pool/13F data is not
 *  available from Yahoo; this scores volume spike + wide range + news
 *  confluence and says so in every output. */
export function institutionalActivity(candles, catalystCount) {
  const v = volumeTool(candles);
  const a = atr(candles, 14);
  const closes = closesOf(candles);
  const last = closes[closes.length - 1];
  let score = 0;
  const signals = [];
  if (v.ok && v.ratio) { score += Math.min(40, Math.round((v.ratio - 1) * 40)); if (v.spike) signals.push(`volume ${v.ratio}x avg`); }
  if (a && last) {
    const lastRange = ((candles[candles.length - 1].high ?? last) - (candles[candles.length - 1].low ?? last)) / last;
    const atrPct = a / last;
    if (lastRange > 1.5 * atrPct) { score += 30; signals.push("wide-range candle (>1.5x ATR)"); }
  }
  if (catalystCount > 0) { score += Math.min(30, catalystCount * 10); signals.push(`${catalystCount} news catalyst(s)`); }
  score = Math.max(0, Math.min(100, score));
  const verdict = score >= 60 ? "unusual activity" : score >= 30 ? "some activity" : "quiet";
  return { tool: "institutional_activity", ok: true, proxy: true, score, verdict, signals, summary: `institutional activity (PROXY): ${verdict} (${score}/100)${signals.length ? " — " + signals.join("; ") : ""}. Real block/dark-pool flow is NOT available from Yahoo.` };
}

/** 7. Support / resistance from recent swing highs and lows (last 20 candles). */
export function supportResistance(candles) {
  const cs = (candles || []).filter((c) => typeof c.close === "number");
  const last = cs.length ? cs[cs.length - 1].close : null;
  if (!last || cs.length < 6) return { tool: "support_resistance", ok: false, summary: "not enough candles" };
  const window = cs.slice(-20);
  const swingLows = [], swingHighs = [];
  for (let i = 1; i < window.length - 1; i++) {
    if (window[i].low <= window[i - 1].low && window[i].low <= window[i + 1].low) swingLows.push(window[i].low);
    if (window[i].high >= window[i - 1].high && window[i].high >= window[i + 1].high) swingHighs.push(window[i].high);
  }
  const supports = swingLows.filter((x) => x < last).sort((a, b) => b - a);
  const resistances = swingHighs.filter((x) => x > last).sort((a, b) => a - b);
  const support = supports[0] ?? Math.min(...window.map((c) => c.low));
  const resistance = resistances[0] ?? Math.max(...window.map((c) => c.high));
  return { tool: "support_resistance", ok: true, support: +support.toFixed(2), resistance: +resistance.toFixed(2), distanceToSupportPct: +(((last - support) / last) * 100).toFixed(2), distanceToResistancePct: +(((resistance - last) / last) * 100).toFixed(2), summary: `support $${support.toFixed(2)} (${(((last - support) / last) * 100).toFixed(1)}% below) / resistance $${resistance.toFixed(2)} (${(((resistance - last) / last) * 100).toFixed(1)}% above)` };
}

/** 8. Risk-reward: R:R for entry/stop/target. Real traders want ≥ 1.5. */
export function riskReward(entry, stop, target) {
  if (!entry || !stop || !target || entry <= stop || target <= entry) {
    return { tool: "risk_reward", ok: false, summary: "bad levels for R:R" };
  }
  const risk = entry - stop;
  const reward = target - entry;
  const rr = reward / risk;
  return { tool: "risk_reward", ok: true, ratio: +rr.toFixed(2), pass: rr >= 1.5, summary: `R:R 1:${rr.toFixed(2)} (risk $${risk.toFixed(2)} / reward $${reward.toFixed(2)})${rr >= 1.5 ? " — PASS" : " — below 1.5, FAIL"}` };
}

/** 9. Stop-loss (pre-trade gate): stop just below the nearest support
 *  (a real trader's placement — the level the trade idea is wrong below),
 *  falling back to entry − 1.5× ATR when no support sits below the entry.
 *  Blocks the BUY if the $ risk exceeds 20% of the wallet. */
export function stopLoss(entry, candles, walletBalance, qty, support = null) {
  const a = atr(candles, 14);
  if (!entry) return { tool: "stop_loss", ok: false, summary: "no entry price — cannot set a stop" };
  let stop, basis;
  if (typeof support === "number" && support > 0 && support < entry) {
    stop = +(support * 0.99).toFixed(2);
    basis = "support";
  } else if (a) {
    stop = +(entry - 1.5 * a).toFixed(2);
    basis = "atr";
  } else {
    return { tool: "stop_loss", ok: false, summary: "no support and no ATR — cannot set a stop" };
  }
  const riskUsd = (qty || 0) * (entry - stop);
  const riskPct = walletBalance ? (riskUsd / walletBalance) * 100 : null;
  const block = riskPct !== null && riskPct > 20;
  return { tool: "stop_loss", ok: true, stop, basis, atr: a ? +a.toFixed(2) : null, riskUsd: +riskUsd.toFixed(2), riskPct: riskPct !== null ? +riskPct.toFixed(2) : null, block, summary: `stop $${stop} (${basis === "support" ? `just below support $${support.toFixed(2)}` : `entry $${entry} − 1.5×ATR $${a.toFixed(2)}`}), risk $${riskUsd.toFixed(2)}${riskPct !== null ? ` (${riskPct.toFixed(1)}% of wallet)` : ""}${block ? " — BLOCKED: risk > 20% of wallet" : ""}` };
}

/** 10. Chart signals: multi-timeframe combo. `perTimeframe` is
 *  { "1m": candles, "5m": candles, "10m": candles, "1h": candles, "1y": candles }.
 *  Combined score weights the long timeframes more; a conflict flag fires
 *  when the short-term trend disagrees with the long-term one. */
export function chartSignals(perTimeframe) {
  const weights = { "1y": 0.4, "1h": 0.3, "5m": 0.2, "10m": 0.05, "1m": 0.05 };
  const per = {};
  let combined = 0, weightSum = 0;
  for (const [tf, candles] of Object.entries(perTimeframe || {})) {
    const t = marketTrend(candles);
    if (!t.ok) continue;
    per[tf] = { trend: t.trend, score: t.score };
    const w = weights[tf] ?? 0.1;
    combined += t.score * w;
    weightSum += w;
  }
  if (!weightSum) return { tool: "chart_signals", ok: false, summary: "no timeframe had enough candles" };
  combined = Math.round(combined / weightSum);
  const longTrend = per["1y"]?.trend ?? per["1h"]?.trend;
  const shortTrend = per["5m"]?.trend ?? per["1m"]?.trend;
  const conflict = !!longTrend && !!shortTrend && longTrend !== "flat" && shortTrend !== "flat" && longTrend !== shortTrend;
  return { tool: "chart_signals", ok: true, per, combined, conflict, summary: `chart combo ${combined} (${Object.entries(per).map(([tf, v]) => `${tf}:${v.trend} ${v.score}`).join(", ")})${conflict ? " — TIMEFRAME CONFLICT (short vs long disagree)" : ""}` };
}
