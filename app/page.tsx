"use client";

import { useEffect, useState } from "react";
import { Card, CardHeader, CardTitle } from "../components/ui/card";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";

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

function PriceChart({ price }: { price: Price | undefined }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!price) return <div className="chart-empty">Pick a symbol above to see its chart.</div>;
  const data = price.history && price.history.length > 0 ? [...price.history] : [price.price];
  if (data[data.length - 1] !== price.price) data[data.length - 1] = price.price;
  if (data.length < 2) {
    return (
      <div className="chart-empty">
        Not enough data yet for {price.symbol} — only {data.length} price point
        so far. The chart appears once a few ticks have arrived.
      </div>
    );
  }
  const W = 600, H = 220, PAD_L = 62, PAD_R = 12, PAD_T = 14, PAD_B = 26;
  const min = Math.min(...data), max = Math.max(...data);
  const pad = (max - min) * 0.12 || 1;
  const lo = min - pad, hi = max + pad;
  const x = (i: number) => PAD_L + (i / (data.length - 1)) * (W - PAD_L - PAD_R);
  const y = (v: number) => PAD_T + (1 - (v - lo) / (hi - lo)) * (H - PAD_T - PAD_B);
  const line = data.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line} L${x(data.length - 1).toFixed(1)},${H - PAD_B} L${x(0).toFixed(1)},${H - PAD_B} Z`;
  const gridVals = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + (hi - lo) * f);
  const hoverIdx = hover !== null ? Math.max(0, Math.min(data.length - 1, hover)) : null;
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const idx = Math.round(((px - PAD_L) / (W - PAD_L - PAD_R)) * (data.length - 1));
    setHover(Math.max(0, Math.min(data.length - 1, idx)));
  };
  return (
    <div>
      <svg className="chart-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
        aria-label={`${price.symbol} price chart, ${data.length} points, low ${fmtPrice(min, price.currency)}, high ${fmtPrice(max, price.currency)}`}
        onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <defs>
          <linearGradient id="chartFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0070f3" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#0070f3" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {gridVals.map((v) => (
          <g key={v}>
            <line x1={PAD_L} x2={W - PAD_R} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
            <text x={PAD_L - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--foreground-muted)">{fmtPrice(v, price.currency)}</text>
          </g>
        ))}
        <path d={area} fill="url(#chartFill)" />
        <path d={line} fill="none" stroke="#0070f3" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        {hoverIdx !== null && (
          <g>
            <line x1={x(hoverIdx)} x2={x(hoverIdx)} y1={PAD_T} y2={H - PAD_B} stroke="var(--foreground-subtle)" strokeWidth="1" strokeDasharray="4 3" />
            <circle cx={x(hoverIdx)} cy={y(data[hoverIdx])} r="5" fill="var(--background)" stroke="#0070f3" strokeWidth="2.5" />
          </g>
        )}
        <circle cx={x(data.length - 1)} cy={y(data[data.length - 1])} r="5" fill="#0070f3" stroke="var(--background)" strokeWidth="2" />
        <text x={PAD_L} y={H - 6} fontSize="11" fill="var(--foreground-subtle)">← earlier</text>
        <text x={W - PAD_R} y={H - 6} textAnchor="end" fontSize="11" fill="var(--foreground-subtle)">latest →</text>
      </svg>
      <div className="chart-stats">
        <span>Low <b className="mono">{fmtPrice(min, price.currency)}</b></span>
        <span>High <b className="mono">{fmtPrice(max, price.currency)}</b></span>
        <span>Prev close <b className="mono">{fmtPrice(price.prevClose, price.currency)}</b></span>
        <span>{data.length} points</span>
        {hoverIdx !== null && <span className="chart-hover">Point {hoverIdx + 1}: <b className="mono">{fmtPrice(data[hoverIdx], price.currency)}</b></span>}
      </div>
    </div>
  );
}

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
            <span className="clock">{now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })} IST</span>
            <Button variant="ghost" onClick={toggleTheme} aria-label="Toggle light / dark mode">
              {theme === "dark" ? "☀ Light" : "☾ Dark"}
            </Button>
          </div>
        </div>
      </header>

      <main className="wrap">
        <p className="intro">
          A paper-trading stock agent that lives on a Fly Sprite. It watches Bitcoin + US stocks, decides on
          prices, and places <b>demo trades only</b>. Bitcoin is <b>live (24/7)</b>; US stock prices here are
          <b> Friday-close replay</b> (US market closed Sun 29 Nov 2026) — not live market data, and nothing
          here is investment advice.
          {error ? <span style={{ color: "var(--destructive)" }}> API error: {error}</span> : ""}
        </p>

        {/* Hero — the two books, clearly separate */}
        <div className="hero">
          <Card>
            <CardHeader>
              <CardTitle>Portfolio — $100k seed book</CardTitle>
              <Badge variant={portfolio && portfolio.totalPnlUsd >= 0 ? "success" : "danger"}>
                {portfolio ? `${portfolio.totalPnlUsd >= 0 ? "+" : ""}${usd(portfolio.totalPnlUsd)} (${pct(portfolio.totalPnlPct)})` : "…"}
              </Badge>
            </CardHeader>
            <div className="big mono">{portfolio ? usd(portfolio.totalValue) : "…"}</div>
            <div className="sub">Total value — cash + holdings. Seed demo book, separate from the wallet below.</div>
            <div className="hero-stats">
              <div><div className="stat-label">Cash</div><div className="stat-value mono">{portfolio ? usd(portfolio.cash) : "…"}</div></div>
              <div><div className="stat-label">Invested</div><div className="stat-value mono">{portfolio ? usd(portfolio.investedUsd) : "…"}</div></div>
              <div><div className="stat-label">Day P&amp;L</div><div className={`stat-value mono ${portfolio && portfolio.dayPnlUsd >= 0 ? "pos" : "neg"}`}>{portfolio ? `${portfolio.dayPnlUsd >= 0 ? "+" : ""}${usd(portfolio.dayPnlUsd)}` : "…"}</div></div>
            </div>
            <div className="hero-note">Realised {portfolio ? usd(portfolio.realisedUsd) : "…"} • Unrealised {portfolio ? usd(portfolio.unrealisedUsd) : "…"} • {portfolio?.holdings.length ?? 0} open positions</div>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Wallet — $1,000 agent book</CardTitle>
              {wallet ? (
                wallet.verification.ok
                  ? <Badge variant="success">✓ VERIFIED</Badge>
                  : <Badge variant="danger">✗ BROKEN</Badge>
              ) : <Badge>…</Badge>}
            </CardHeader>
            <div className="big mono">{wallet ? usd(wallet.balance) : "…"}</div>
            <div className="sub">The agent trades from this balance — all-in buys use all of it. Enforced server-side.</div>
            <div className="hero-stats">
              <div><div className="stat-label">Started</div><div className="stat-value mono">{wallet ? usd(wallet.startingBalance) : "…"}</div></div>
              <div><div className="stat-label">Money in</div><div className="stat-value mono">{wallet ? `+${usd(wallet.totals.totalIn)}` : "…"}</div></div>
              <div><div className="stat-label">Money out</div><div className="stat-value mono">{wallet ? `−${usd(wallet.totals.totalOut)}` : "…"}</div></div>
            </div>
            <div className="hero-note">
              {wallet ? wallet.entries.length : "…"} ledger entries, append-only and hash-chained (SHA-256) — change any
              amount and the check turns BROKEN. {wallet && !wallet.verification.ok ? `Broken at seq ${wallet.verification.brokenAtSeq}: ${wallet.verification.reason}` : "Hash chain + all balances recomputed OK."} The 8 seed trades predate this wallet and are not in the ledger.
            </div>
          </Card>
        </div>

        {/* Chart + watchlist */}
        <section className="section">
          <div className="two" style={{ gridTemplateColumns: "1.7fr 1fr" }}>
            <Card className="chart-card">
              <CardHeader>
                <CardTitle>Price chart</CardTitle>
                {chartPrice && (
                  chartPrice.symbol === "BTC-USD"
                    ? <Badge variant="accent">● LIVE — Bitcoin trades 24/7</Badge>
                    : chartPrice.currency === "INR"
                      ? <Badge>SIMULATED — demo prices</Badge>
                      : <Badge>FRIDAY-CLOSE REPLAY — US market closed Sun 29 Nov</Badge>
                )}
              </CardHeader>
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
              {chartPrice && (
                <div className="chart-head">
                  <div>
                    <div className="chart-sym">{chartPrice.symbol} <span className="chart-name">{chartPrice.name}</span></div>
                    <div className="chart-price mono">{fmtPrice(chartPrice.price, chartPrice.currency)}
                      <span className={chartPrice.changePct >= 0 ? "pos" : "neg"}>{pct(chartPrice.changePct)} vs prev close</span>
                    </div>
                  </div>
                </div>
              )}
              <PriceChart price={chartPrice} />
              <div className="sub">Chart data: GET /api/prices — the symbol&apos;s real <code>history</code> array plus its current price. No points are invented. Hover the chart to inspect a point.</div>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Watchlist</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>Tap a row to chart it</span>
              </CardHeader>
              <div>
                {prices.map((p) => (
                  <div className={`watch-row ${chartSymbol === p.symbol ? "selected" : ""}`} key={p.symbol}
                    role="button" tabIndex={0} onClick={() => setChartSymbol(p.symbol)}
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
          </div>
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
