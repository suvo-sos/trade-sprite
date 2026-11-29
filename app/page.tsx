"use client";

import { useEffect, useState } from "react";
import { Card, CardHeader, CardTitle } from "../components/ui/card";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import TradingChart from "../components/TradingChart";

interface Price { symbol: string; name: string; currency: "USD" | "INR"; fx: number; price: number; prevClose: number; history: number[]; priceUsd: number; changePct: number; }
interface Trade { id: string; time: string; symbol: string; side: "BUY" | "SELL"; qty: number; price: number; currency: "USD" | "INR"; totalUsd: number; reason: string; status: string; tool: string; }
interface Holding { symbol: string; qty: number; avgPrice: number; currency: "USD" | "INR"; currentPrice: number; marketValueUsd: number; unrealisedUsd: number; }
interface Portfolio { startingCash: number; cash: number; investedUsd: number; totalValue: number; totalPnlUsd: number; totalPnlPct: number; dayPnlUsd: number; dayPnlPct: number; realisedUsd: number; unrealisedUsd: number; holdings: Holding[]; tradeCount: number; }
interface Activity { id: string; time: string; tool: string; model: string; promptTokens: number; completionTokens: number; totalTokens: number; latencyMs: number; status: string; summary: string; }
interface Tokens { totalPrompt: number; totalCompletion: number; totalTokens: number; estimatedCostUsd: number; calls: number; trades: number; tokensPerTrade: number; byTool: Record<string, { calls: number; prompt: number; completion: number; total: number }>; byModel: Record<string, { calls: number; prompt: number; completion: number; total: number }>; }
interface WalletEntry { id: string; seq: number; time: string; type: "CREDIT" | "DEBIT"; amount: number; balanceAfter: number; symbol: string | null; side: string | null; qty: number | null; price: number | null; tradeId: string | null; reason: string; source: string; hash: string; }
interface Wallet { id: string; currency: string; startingBalance: number; balance: number; entries: WalletEntry[]; verification: { ok: boolean; brokenAtSeq: number | null; reason: string | null }; totals: { totalIn: number; totalOut: number }; }

const usd = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPrice = (n: number, cur: string) => (cur === "INR" ? "₹" : "$") + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtTime = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const pct = (n: number) => (n >= 0 ? "+" : "") + n.toFixed(2) + "%";

function Sparkline({ data }: { data: number[] }) {
  if (!data || data.length < 2) return null;
  const min = Math.min(...data), max = Math.max(...data);
  const range = max - min || 1;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * 100},${34 - ((v - min) / range) * 30}`).join(" ");
  return (
    <svg width="90" height="28" viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth="2" />
    </svg>
  );
}

const CHART_SYMBOLS = ["BTC-USD", "AAPL", "NVDA", "TSLA", "ANT", "GLD", "MSFT", "RELIANCE.NS", "TCS.NS"];

export default function Home() {
  const [prices, setPrices] = useState<Price[]>([]);
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [tokens, setTokens] = useState<Tokens | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [now, setNow] = useState(new Date());
  const [error, setError] = useState("");
  const [chartSymbol, setChartSymbol] = useState("BTC-USD");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  // Clock is client-only: rendering `new Date()` during SSR mismatches the
  // prerendered HTML and breaks hydration (React error #418).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const chartPrice = prices.find((p) => p.symbol === chartSymbol) ?? prices[0];

  useEffect(() => {
    const saved = typeof window !== "undefined" ? window.localStorage.getItem("trade-sprite-theme") : null;
    const initial = saved === "light" || saved === "dark" ? saved : "dark";
    setTheme(initial);
    document.documentElement.setAttribute("data-theme", initial);
  }, []);
  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    window.localStorage.setItem("trade-sprite-theme", next);
  };

  useEffect(() => {
    const tick = () => setNow(new Date());
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [pr, pf, tr, ac, tk, wa] = await Promise.all([
          fetch("/api/prices").then((r) => r.json()),
          fetch("/api/portfolio").then((r) => r.json()),
          fetch("/api/trades").then((r) => r.json()),
          fetch("/api/activity").then((r) => r.json()),
          fetch("/api/tokens").then((r) => r.json()),
          fetch("/api/wallet").then((r) => r.json()).catch(() => null),
        ]);
        if (cancelled) return;
        setPrices(pr.prices ?? []);
        setPortfolio(pf);
        setTrades(tr.trades ?? []);
        setActivity(ac.activity ?? []);
        setTokens(tk);
        if (wa) setWallet(wa);
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    };
    load();
    const id = setInterval(load, 3000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  const promptShare = tokens && tokens.totalTokens ? (tokens.totalPrompt / tokens.totalTokens) * 100 : 0;
  const latestTrade = trades[trades.length - 1];

  // Sidebar derivations — all from the same fetched API data, nothing invented.
  const UNIVERSE = ["TSLA", "NVDA", "ANT", "GLD", "AAPL"];
  const holdingBySym = new Map((portfolio?.holdings ?? []).map((h) => [h.symbol, h]));
  const universeRows = UNIVERSE.map((sym) => {
    const price = prices.find((x) => x.symbol === sym);
    const h = holdingBySym.get(sym);
    const vsCost = price && h ? ((price.price - h.avgPrice) / h.avgPrice) * 100 : null;
    return { symbol: sym, price, vsCost };
  });
  const sellPick = universeRows.filter((r) => r.vsCost !== null && (r.vsCost as number) >= 3).sort((a, b) => (b.vsCost as number) - (a.vsCost as number))[0];
  const buyPick = universeRows.filter((r) => r.price && r.price.changePct <= -2).sort((a, b) => (a.price as Price).changePct - (b.price as Price).changePct)[0];
  const agentPick = sellPick?.symbol ?? buyPick?.symbol ?? null;
  const agentPickKind = sellPick ? "SELL" : buyPick ? "BUY" : null;
  const lastCycleMs = Math.max(0, ...[...activity.map((a) => new Date(a.time).getTime()), ...trades.map((t) => new Date(t.time).getTime())].filter((n) => !Number.isNaN(n)));
  const lastCycle = lastCycleMs ? fmtTime(new Date(lastCycleMs).toISOString()) : null;
  const recentTrades = trades.slice(-5).reverse();

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-name">Trade <span>Sprite</span></span>
            <Badge>PAPER TRADING • DEMO • SIMULATED PRICES</Badge>
          </div>
          <div className="topbar-right">
            <span className="live"><span className="dot" /> LIVE — every 3s</span>
            <span className="clock">{mounted ? now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) + " IST" : "… IST"}</span>
            <Button variant="ghost" onClick={toggleTheme} aria-label="Toggle light / dark mode">
              {theme === "dark" ? "☀ Light" : "☾ Dark"}
            </Button>
          </div>
        </div>
      </header>

      {/* Top row — agent sidebar (40%) + chart (60%), same height */}
      <section className="top-row" id="chart">
        <aside className="agent-sidebar" aria-label="Agent stats">
          <Card>
            <CardHeader>
              <CardTitle>Agent — live</CardTitle>
              <Badge variant="accent">● LIVE</Badge>
            </CardHeader>
            <div className="sub" style={{ marginTop: 0 }}>Rule-based (no LLM) — picks one of 5 symbols a cycle, all-in with the $1,000 wallet.</div>
            <div style={{ marginTop: 12 }}>
              <div className="kv"><span className="k">Model</span><span className="v mono">rule-based (no LLM)</span></div>
              <div className="kv"><span className="k">Tokens / cycle</span><span className="v mono">0</span></div>
              <div className="kv"><span className="k">Loop</span><span className="v mono">every 60s</span></div>
              <div className="kv"><span className="k">Last cycle</span><span className="v mono">{lastCycle ?? "…"}</span></div>
              <div className="kv"><span className="k">Trades logged</span><span className="v mono">{trades.length}</span></div>
              <div className="kv"><span className="k">Tool calls logged</span><span className="v mono">{activity.length}</span></div>
            </div>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Wallet — $1,000 agent book</CardTitle>
              {wallet ? (wallet.verification.ok ? <Badge variant="success">✓ VERIFIED</Badge> : <Badge variant="danger">✗ BROKEN</Badge>) : <Badge>…</Badge>}
            </CardHeader>
            <div className="big mono" style={{ fontSize: 28 }}>{wallet ? usd(wallet.balance) : "…"}</div>
            <div style={{ marginTop: 10 }}>
              <div className="kv"><span className="k">Started</span><span className="v mono">{wallet ? usd(wallet.startingBalance) : "…"}</span></div>
              <div className="kv"><span className="k">Money in</span><span className="v mono">{wallet ? `+${usd(wallet.totals.totalIn)}` : "…"}</span></div>
              <div className="kv"><span className="k">Money out</span><span className="v mono">{wallet ? `−${usd(wallet.totals.totalOut)}` : "…"}</span></div>
              <div className="kv"><span className="k">Ledger entries</span><span className="v mono">{wallet ? wallet.entries.length : "…"}</span></div>
            </div>
            <div className="sub">Enforced server-side — a buy over the balance is blocked (402). Hash-chained, append-only.</div>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Portfolio — $100k seed book</CardTitle>
              <Badge variant={portfolio && portfolio.totalPnlUsd >= 0 ? "success" : "danger"}>
                {portfolio ? `${portfolio.totalPnlUsd >= 0 ? "+" : ""}${usd(portfolio.totalPnlUsd)} (${pct(portfolio.totalPnlPct)})` : "…"}
              </Badge>
            </CardHeader>
            <div className="big mono" style={{ fontSize: 28 }}>{portfolio ? usd(portfolio.totalValue) : "…"}</div>
            <div style={{ marginTop: 10 }}>
              <div className="kv"><span className="k">Cash</span><span className="v mono">{portfolio ? usd(portfolio.cash) : "…"}</span></div>
              <div className="kv"><span className="k">Invested</span><span className="v mono">{portfolio ? usd(portfolio.investedUsd) : "…"}</span></div>
              <div className="kv"><span className="k">Day P&amp;L</span><span className={`v mono ${portfolio && portfolio.dayPnlUsd >= 0 ? "pos" : "neg"}`}>{portfolio ? `${portfolio.dayPnlUsd >= 0 ? "+" : ""}${usd(portfolio.dayPnlUsd)}` : "…"}</span></div>
            </div>
            <div className="sub">Seed demo book — separate from the wallet. Realised {portfolio ? usd(portfolio.realisedUsd) : "…"} • Unrealised {portfolio ? usd(portfolio.unrealisedUsd) : "…"}</div>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Universe — what the agent trades</CardTitle>
              <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>BUY ≥2% dip • SELL ≥3% gain</span>
            </CardHeader>
            <div>
              {universeRows.map((r) => (
                <div key={r.symbol} className={`universe-row ${agentPick === r.symbol ? "picked" : ""}`}>
                  <div><div className="sym"><b>{r.symbol}</b></div><div className="nm">{r.price ? r.price.name : "…"}</div></div>
                  <div className="px mono">{r.price ? fmtPrice(r.price.price, r.price.currency) : "…"}</div>
                  <div className={`chg ${r.price && r.price.changePct >= 0 ? "pos" : "neg"}`}>{r.price ? pct(r.price.changePct) : "…"}</div>
                  <div className="pick-badge">
                    {agentPick === r.symbol
                      ? <Badge variant="accent">{agentPickKind} PICK</Badge>
                      : r.vsCost !== null
                        ? <span className={`mono ${r.vsCost >= 0 ? "pos" : "neg"}`} style={{ fontSize: 12 }}>{r.vsCost >= 0 ? "+" : ""}{r.vsCost.toFixed(1)}% vs cost</span>
                        : <span style={{ fontSize: 12, color: "var(--foreground-subtle)" }}>no holding</span>}
                  </div>
                </div>
              ))}
            </div>
            <div className="sub">{agentPick ? `Agent pick: ${agentPickKind} ${agentPick} — best of the 5 this cycle.` : "No symbol meets the 2% dip / 3% gain rule right now."}</div>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Recent trades</CardTitle>
              <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>latest first</span>
            </CardHeader>
            {recentTrades.length === 0 ? <div className="sub">No trades logged yet.</div> : recentTrades.map((t) => (
              <div key={t.id} className="kv">
                <span className="k"><span className={`pill ${t.side === "BUY" ? "pill-buy" : "pill-sell"}`}>{t.side}</span> <b>{t.symbol}</b> {t.qty} @ <span className="mono">{fmtPrice(t.price, t.currency)}</span></span>
                <span className="v mono">{fmtTime(t.time)}</span>
              </div>
            ))}
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Token usage</CardTitle>
              <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>includes seed demo activity</span>
            </CardHeader>
            <div className="big mono" style={{ fontSize: 26 }}>{tokens ? tokens.totalTokens.toLocaleString() : "…"} <span style={{ fontSize: 14, color: "var(--foreground-muted)", fontWeight: 400 }}>tokens</span></div>
            <div style={{ marginTop: 8 }}>
              <div className="kv"><span className="k">Tool calls</span><span className="v mono">{tokens ? tokens.calls : "…"}</span></div>
              <div className="kv"><span className="k">Trades</span><span className="v mono">{tokens ? tokens.trades : "…"}</span></div>
              <div className="kv"><span className="k">Est. cost</span><span className="v mono">{tokens ? usd(tokens.estimatedCostUsd) : "…"}</span></div>
            </div>
            <div className="sub">New agent trades log 0 tokens (rule-based, no LLM) — the total above is mostly kept seed demo activity.</div>
          </Card>
        </aside>

        <div className="chart-col">
          <div className="chart-top">
            <div>
              <div className="chart-sym">
                {chartPrice ? chartPrice.symbol : "—"} <span className="chart-name">{chartPrice ? chartPrice.name : ""}</span>
              </div>
              {chartPrice && (
                <div className="chart-price mono">
                  {fmtPrice(chartPrice.price, chartPrice.currency)}
                  <span className={chartPrice.changePct >= 0 ? "pos" : "neg"}>{pct(chartPrice.changePct)} vs prev close</span>
                </div>
              )}
            </div>
            {chartPrice && (
              chartPrice.symbol === "BTC-USD"
                ? <Badge variant="accent">● LIVE — Bitcoin trades 24/7</Badge>
                : chartPrice.currency === "INR"
                  ? <Badge>SIMULATED — demo prices</Badge>
                  : <Badge>FRIDAY-CLOSE REPLAY — US market closed Sun 29 Nov</Badge>
            )}
          </div>
          <div className="picker" role="tablist" aria-label="Chart symbol">
            {CHART_SYMBOLS.map((s) => {
              const p = prices.find((x) => x.symbol === s);
              return (
                <button key={s} role="tab" aria-selected={chartSymbol === s} disabled={!p}
                  className={`picker-btn ${chartSymbol === s ? "active" : ""}`}
                  onClick={() => setChartSymbol(s)} title={p ? `${p.name} — ${fmtPrice(p.price, p.currency)}` : `${s} — no data yet`}>
                  {s}
                </button>
              );
            })}
          </div>
          <TradingChart price={chartPrice} theme={theme} />
          {chartPrice && chartPrice.history && chartPrice.history.length >= 2 && (
            <div className="chart-stats">
              <span>Low <b className="mono">{fmtPrice(Math.min(...chartPrice.history), chartPrice.currency)}</b></span>
              <span>High <b className="mono">{fmtPrice(Math.max(...chartPrice.history), chartPrice.currency)}</b></span>
              <span>Prev close <b className="mono">{fmtPrice(chartPrice.prevClose, chartPrice.currency)}</b></span>
              <span>{chartPrice.history.length} ticks • last tick is now, 1 min apart</span>
              <span>Area chart — no OHLC data, so no fake candles. Data: GET /api/prices, no points invented.</span>
            </div>
          )}
        </div>
      </section>


      <main className="wrap">
        <p className="intro">
          A paper-trading stock agent that lives on a Fly Sprite. It watches Bitcoin + US stocks, decides on
          prices, and places <b>demo trades only</b>. Bitcoin is <b>live (24/7)</b>; US stock prices here are
          <b> Friday-close replay</b> (US market closed Sun 29 Nov 2026) — not live market data, and nothing
          here is investment advice.
          {error ? <span style={{ color: "var(--destructive)" }}> API error: {error}</span> : ""}
        </p>

        {/* Watchlist — tap a row to chart it (scrolls to the chart on top) */}
        <section className="section">
          <Card>
            <CardHeader>
              <CardTitle>Watchlist</CardTitle>
              <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>Tap a row to chart it</span>
            </CardHeader>
            <div className="watch-grid">
              {prices.map((p) => (
                <div className={`watch-row ${chartSymbol === p.symbol ? "selected" : ""}`} key={p.symbol}
                  role="button" tabIndex={0}
                  onClick={() => { setChartSymbol(p.symbol); document.getElementById("chart")?.scrollIntoView({ behavior: "smooth" }); }}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setChartSymbol(p.symbol); }}
                  title={`Show ${p.symbol} on the chart`}>
                  <div><div className="sym">{p.symbol}{chartSymbol === p.symbol ? <span className="dot-sel"> ●</span> : ""}</div><div className="nm">{p.name} • {p.currency}</div></div>
                  <div className="px mono">{fmtPrice(p.price, p.currency)}</div>
                  <div className={`chg ${p.changePct >= 0 ? "pos" : "neg"}`}>{pct(p.changePct)}</div>
                  <div className="watch-spark"><Sparkline data={p.history} /></div>
                </div>
              ))}
              {prices.length === 0 && <div className="sub">Loading prices…</div>}
            </div>
          </Card>
        </section>

        {/* Trades */}
        <section className="section">
          <div className="section-head">
            <h2>Trades — what it bought, at what price, when</h2>
            {latestTrade && <span className="hint">Latest: {latestTrade.side} {latestTrade.qty} {latestTrade.symbol} @ {fmtPrice(latestTrade.price, latestTrade.currency)} • {fmtTime(latestTrade.time)}</span>}
          </div>
          <Card style={{ padding: 0 }}>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Time (IST)</th><th>Symbol</th><th>Side</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Total</th><th>Reason</th><th>Status</th><th>Tool</th></tr></thead>
                <tbody>
                  {trades.map((t, i) => (
                    <tr key={t.id} className={i === trades.length - 1 ? "latest-trade" : ""}>
                      <td className="mono">{fmtTime(t.time)}{i === trades.length - 1 ? " ★ latest" : ""}</td>
                      <td><b>{t.symbol}</b></td>
                      <td><span className={`pill ${t.side === "BUY" ? "pill-buy" : "pill-sell"}`}>{t.side}</span></td>
                      <td className="num mono">{t.qty}</td>
                      <td className="num mono">{fmtPrice(t.price, t.currency)}</td>
                      <td className="num mono">{usd(t.totalUsd)}</td>
                      <td style={{ whiteSpace: "normal", minWidth: 180 }}>{t.reason}</td>
                      <td><span className="pill pill-muted">{t.status}</span></td>
                      <td>{t.tool}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </section>

        {/* Holdings + tokens */}
        <section className="section">
          <div className="two">
            <div>
              <div className="section-head"><h2>Holdings / Positions</h2></div>
              <Card style={{ padding: 0 }}>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Symbol</th><th className="num">Qty</th><th className="num">Avg Price</th><th className="num">Current</th><th className="num">Market Value</th><th className="num">Unrealised P&amp;L</th></tr></thead>
                    <tbody>
                      {(portfolio?.holdings ?? []).map((h) => (
                        <tr key={h.symbol}>
                          <td><b>{h.symbol}</b></td>
                          <td className="num mono">{h.qty}</td>
                          <td className="num mono">{fmtPrice(h.avgPrice, h.currency)}</td>
                          <td className="num mono">{fmtPrice(h.currentPrice, h.currency)}</td>
                          <td className="num mono">{usd(h.marketValueUsd)}</td>
                          <td className={`num mono ${h.unrealisedUsd >= 0 ? "pos" : "neg"}`}>{h.unrealisedUsd >= 0 ? "+" : ""}{usd(h.unrealisedUsd)}</td>
                        </tr>
                      ))}
                      {(!portfolio || portfolio.holdings.length === 0) && <tr><td colSpan={6}>No open positions yet.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
            <div>
              <div className="section-head"><h2>Token usage</h2></div>
              <Card>
                {tokens ? (
                  <>
                    <div className="big mono" style={{ fontSize: 26 }}>{tokens.totalTokens.toLocaleString()} <span style={{ fontSize: 14, color: "var(--foreground-muted)", fontWeight: 400 }}>tokens</span></div>
                    <div className="sub">{tokens.totalPrompt.toLocaleString()} prompt • {tokens.totalCompletion.toLocaleString()} completion • {tokens.calls} tool calls • {tokens.trades} trades • ~{tokens.tokensPerTrade.toLocaleString()} / trade</div>
                    <div className="bar"><div style={{ width: `${promptShare}%` }} /></div>
                    <div className="sub">Prompt {promptShare.toFixed(0)}% / Completion {(100 - promptShare).toFixed(0)}% • Est. cost {usd(tokens.estimatedCostUsd)}</div>
                    <div style={{ marginTop: 12 }}>
                      {Object.entries(tokens.byTool).sort((a, b) => b[1].total - a[1].total).map(([tool, v]) => (
                        <div key={tool} className="kv"><span className="k">{tool} ×{v.calls}</span><span className="v mono">{v.total.toLocaleString()} tokens</span></div>
                      ))}
                      {Object.entries(tokens.byModel).map(([model, v]) => (
                        <div key={model} className="kv"><span className="k">{model}</span><span className="v mono">{v.total.toLocaleString()} tokens</span></div>
                      ))}
                    </div>
                  </>
                ) : "Loading…"}
              </Card>
            </div>
          </div>
        </section>

        {/* Wallet ledger + activity — collapsed so they don't dominate */}
        <section className="section">
          <details className="panel">
            <summary><span>Wallet ledger — every in / out, hash-chained</span><span className="chev">{wallet ? `${wallet.entries.length} entries` : ""} ▾</span></summary>
            <div className="panel-body" style={{ padding: 0 }}>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Seq</th><th>Time (IST)</th><th>Type</th><th>Symbol</th><th className="num">Amount</th><th className="num">Balance After</th><th>Trade</th><th>Hash</th></tr></thead>
                  <tbody>
                    {(wallet?.entries ?? []).slice().reverse().map((e) => (
                      <tr key={e.id}>
                        <td className="mono">{e.seq}</td>
                        <td className="mono">{fmtTime(e.time)}</td>
                        <td><span className={`pill ${e.type === "CREDIT" ? "pill-buy" : "pill-sell"}`}>{e.type}</span></td>
                        <td><b>{e.symbol ?? "—"}</b></td>
                        <td className={`num mono ${e.type === "CREDIT" ? "pos" : "neg"}`}>{e.type === "CREDIT" ? "+" : "−"}{usd(e.amount)}</td>
                        <td className="num mono">{usd(e.balanceAfter)}</td>
                        <td className="mono">{e.tradeId ?? "—"}</td>
                        <td className="mono">{e.hash.slice(0, 12)}…</td>
                      </tr>
                    ))}
                    {!wallet && <tr><td colSpan={8}>Loading wallet…</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </details>
        </section>

        <section className="section">
          <details className="panel">
            <summary><span>Agent activity — every tool call, with tokens</span><span className="chev">{activity.length} entries ▾</span></summary>
            <div className="panel-body" style={{ padding: 0 }}>
              <div className="table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
                <table>
                  <thead><tr><th>Time (IST)</th><th>Tool</th><th>Model</th><th className="num">Prompt</th><th className="num">Completion</th><th className="num">Total</th><th className="num">Latency</th><th>Status</th><th>What it did</th></tr></thead>
                  <tbody>
                    {activity.slice(0, 60).map((a) => (
                      <tr key={a.id}>
                        <td className="mono">{fmtTime(a.time)}</td>
                        <td><b>{a.tool}</b></td>
                        <td>{a.model}</td>
                        <td className="num mono">{a.promptTokens.toLocaleString()}</td>
                        <td className="num mono">{a.completionTokens.toLocaleString()}</td>
                        <td className="num mono"><b>{a.totalTokens.toLocaleString()}</b></td>
                        <td className="num mono">{a.latencyMs} ms</td>
                        <td><span className={`pill ${a.status === "ok" ? "pill-buy" : "pill-sell"}`}>{a.status}</span></td>
                        <td style={{ whiteSpace: "normal", minWidth: 220 }}>{a.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </details>
        </section>

        <footer>
          Trade Sprite — Fly.io Hacksgiving 2026 entry. Paper trading only, simulated prices, no real money,
          no brokerage, no investment advice. Data: GET /api/portfolio, /api/trades, /api/activity, /api/prices,
          /api/tokens, /api/wallet, /api/wallet/verify • Agent writes: POST /api/trades, POST /api/activity,
          POST /api/wallet/entry (see README.md).
        </footer>
      </main>
    </>
  );
}
