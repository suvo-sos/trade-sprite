"use client";

import { useEffect, useState } from "react";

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

function Sparkline({ data, up }: { data: number[]; up: boolean }) {
  if (!data || data.length < 2) return null;
  const min = Math.min(...data), max = Math.max(...data);
  const range = max - min || 1;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * 100},${34 - ((v - min) / range) * 30}`).join(" ");
  return (
    <svg width="100%" height="36" viewBox="0 0 100 36" preserveAspectRatio="none" style={{ marginTop: 6 }} aria-hidden="true">
      <polyline points={pts} fill="none" stroke={up ? "#22c55e" : "#ef4444"} strokeWidth="2" />
    </svg>
  );
}

const CHART_SYMBOLS = ["BTC-USD", "AAPL", "NVDA", "TSLA", "ANT", "GLD", "MSFT", "RELIANCE.NS", "TCS.NS"];

function PriceChart({ price }: { price: Price | undefined }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!price) return <div className="chart-empty">Pick a symbol above to see its chart.</div>;
  const data = price.history && price.history.length > 0 ? [...price.history] : [price.price];
  // history's last point is the current price; keep them in sync.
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
  const up = price.changePct >= 0;
  const stroke = up ? "#22c55e" : "#ef4444";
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
            <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {gridVals.map((v) => (
          <g key={v}>
            <line x1={PAD_L} x2={W - PAD_R} y1={y(v)} y2={y(v)} stroke="#1e293b" strokeWidth="1" />
            <text x={PAD_L - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#94a3b8">{fmtPrice(v, price.currency)}</text>
          </g>
        ))}
        <path d={area} fill="url(#chartFill)" />
        <path d={line} fill="none" stroke={stroke} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        {hoverIdx !== null && (
          <g>
            <line x1={x(hoverIdx)} x2={x(hoverIdx)} y1={PAD_T} y2={H - PAD_B} stroke="#64748b" strokeWidth="1" strokeDasharray="4 3" />
            <circle cx={x(hoverIdx)} cy={y(data[hoverIdx])} r="5" fill="#0f172a" stroke={stroke} strokeWidth="2.5" />
          </g>
        )}
        <circle cx={x(data.length - 1)} cy={y(data[data.length - 1])} r="5" fill={stroke} stroke="#0f172a" strokeWidth="2" />
        <text x={PAD_L} y={H - 6} fontSize="11" fill="#64748b">← earlier</text>
        <text x={W - PAD_R} y={H - 6} textAnchor="end" fontSize="11" fill="#64748b">latest →</text>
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
  const chartPrice = prices.find((p) => p.symbol === chartSymbol) ?? prices[0];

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

  return (
    <main className="wrap">
      <header className="top">
        <div>
          <span className="brand">Trade <span>Sprite</span></span>
          <span className="badge">PAPER TRADING • DEMO • SIMULATED PRICES</span>
        </div>
        <div style={{ textAlign: "right" }}>
          <div className="live"><span className="dot" /> LIVE — polling every 3s</div>
          <div className="clock">{now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })} IST</div>
          <div className="clock">Virtual starting cash: $100,000.00 — no real money</div>
        </div>
      </header>

      <p className="note">
        A paper-trading stock agent that lives on a Fly Sprite. It watches Bitcoin + US stocks, decides on
        prices, and places <b>demo trades only</b>. Bitcoin is <b>live (24/7)</b>; US stock prices here are
        <b> Friday-close replay</b> (US market is closed on Sunday 29 Nov 2026) — not live market data, and
        nothing here is investment advice. A new simulated trade appears every ~60–90s so you can watch it work.
        {error ? <span style={{ color: "#ef4444" }}> API error: {error}</span> : ""}
      </p>

      <div className="grid">
        <div className="card"><h3>Cash</h3><div className="big mono">{portfolio ? usd(portfolio.cash) : "…"}</div><div className="sub">Available to trade</div></div>
        <div className="card"><h3>Invested</h3><div className="big mono">{portfolio ? usd(portfolio.investedUsd) : "…"}</div><div className="sub">{portfolio?.holdings.length ?? 0} open positions</div></div>
        <div className="card"><h3>Total Value</h3><div className="big mono">{portfolio ? usd(portfolio.totalValue) : "…"}</div><div className="sub">Cash + holdings</div></div>
        <div className="card"><h3>Total P&amp;L</h3><div className={`big mono ${portfolio && portfolio.totalPnlUsd >= 0 ? "pos" : "neg"}`}>{portfolio ? `${portfolio.totalPnlUsd >= 0 ? "+" : ""}${usd(portfolio.totalPnlUsd)}` : "…"}</div><div className="sub">{portfolio ? `${pct(portfolio.totalPnlPct)} • realised ${usd(portfolio.realisedUsd)} • unrealised ${usd(portfolio.unrealisedUsd)}` : ""}</div></div>
        <div className="card"><h3>Day P&amp;L</h3><div className={`big mono ${portfolio && portfolio.dayPnlUsd >= 0 ? "pos" : "neg"}`}>{portfolio ? `${portfolio.dayPnlUsd >= 0 ? "+" : ""}${usd(portfolio.dayPnlUsd)}` : "…"}</div><div className="sub">{portfolio ? pct(portfolio.dayPnlPct) + " today (29 Nov 2026)" : ""}</div></div>
      </div>

      <h2>Virtual Wallet — $1,000 book ★ agent trades from here (separate from the $100k seed portfolio)</h2>
      <div className="grid">
        <div className="card"><h3>Wallet Balance</h3><div className="big mono">{wallet ? usd(wallet.balance) : "…"}</div><div className="sub">The agent trades from this balance — all-in buys use all of it</div></div>
        <div className="card"><h3>Starting Balance</h3><div className="big mono">{wallet ? usd(wallet.startingBalance) : "…"}</div><div className="sub">Opening balance, seq 1 — virtual USD, no real money</div></div>
        <div className="card"><h3>Money In / Out</h3><div className="big mono">{wallet ? `+${usd(wallet.totals.totalIn)} / −${usd(wallet.totals.totalOut)}` : "…"}</div><div className="sub">SELL proceeds in / BUY costs out (excl. opening balance)</div></div>
        <div className="card"><h3>Ledger Entries</h3><div className="big mono">{wallet ? wallet.entries.length : "…"}</div><div className="sub">Append-only, hash-chained — no entry can be edited or deleted</div></div>
        <div className="card"><h3>Ledger Check</h3><div className={`big mono ${wallet && wallet.verification.ok ? "pos" : "neg"}`}>{wallet ? (wallet.verification.ok ? "✓ VERIFIED" : "✗ BROKEN") : "…"}</div><div className="sub">{wallet ? (wallet.verification.ok ? "Hash chain + all balances recomputed OK" : `Broken at seq ${wallet.verification.brokenAtSeq}: ${wallet.verification.reason}`) : ""}</div></div>
      </div>
      <p className="note" style={{ marginTop: -8 }}>
        Every in/out is one ledger entry in <code>data/wallet.json</code>, hash-chained to the previous entry
        (SHA-256) — change any amount and the check above turns BROKEN. The 8 seed trades predate this wallet
        and are <b>not</b> in the ledger; every agent trade from the wallet&apos;s creation onward is.
        Verified at <code>GET /api/wallet/verify</code>.
      </p>
      <div className="card scroll" style={{ padding: 4, marginBottom: 20 }}>
        <table>
          <thead><tr><th>Seq</th><th>Time (IST)</th><th>Type</th><th>Symbol</th><th>Amount</th><th>Balance After</th><th>Trade</th><th>Hash</th></tr></thead>
          <tbody>
            {(wallet?.entries ?? []).slice().reverse().map((e) => (
              <tr key={e.id}>
                <td className="mono">{e.seq}</td>
                <td className="mono">{fmtTime(e.time)}</td>
                <td><span className={`pill ${e.type === "CREDIT" ? "buy" : "sell"}`}>{e.type}</span></td>
                <td><b>{e.symbol ?? "—"}</b></td>
                <td className={`mono ${e.type === "CREDIT" ? "pos" : "neg"}`}>{e.type === "CREDIT" ? "+" : "−"}{usd(e.amount)}</td>
                <td className="mono">{usd(e.balanceAfter)}</td>
                <td className="mono">{e.tradeId ?? "—"}</td>
                <td className="mono">{e.hash.slice(0, 12)}…</td>
              </tr>
            ))}
            {!wallet && <tr><td colSpan={8}>Loading wallet…</td></tr>}
          </tbody>
        </table>
      </div>

      <h2>Price Chart — pick a symbol</h2>
      <div className="card chart-card">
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
                <span className={chartPrice.changePct >= 0 ? "pos" : "neg"}> {pct(chartPrice.changePct)} vs prev close</span>
              </div>
            </div>
            <div className="chart-live">
              {chartPrice.symbol === "BTC-USD" ? (
                <span className="pill buy">● LIVE — Bitcoin trades 24/7</span>
              ) : chartPrice.currency === "INR" ? (
                <span className="pill filled">SIMULATED — demo prices</span>
              ) : (
                <span className="pill filled">FRIDAY-CLOSE REPLAY — US market closed Sun 29 Nov</span>
              )}
            </div>
          </div>
        )}
        <PriceChart price={chartPrice} />
        <div className="sub">Chart data: GET /api/prices — the symbol&apos;s real <code>history</code> array plus its current price. No points are invented. Hover the chart to inspect a point.</div>
      </div>

      <h2>Watchlist — tap a card to chart it</h2>
      <div className="watch">
        {prices.map((p) => (
          <div className={`card watch-card ${chartSymbol === p.symbol ? "selected" : ""}`} key={p.symbol}
            role="button" tabIndex={0} onClick={() => setChartSymbol(p.symbol)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setChartSymbol(p.symbol); }}
            title={`Show ${p.symbol} on the chart`}>
            <div className="sym">{p.symbol}{chartSymbol === p.symbol ? " ●" : ""}</div>
            <div className="nm">{p.name} • {p.currency}</div>
            <div className="px mono">{fmtPrice(p.price, p.currency)}</div>
            <div className={p.changePct >= 0 ? "pos" : "neg"}>{pct(p.changePct)} vs prev close</div>
            <Sparkline data={p.history} up={p.changePct >= 0} />
          </div>
        ))}
      </div>

      <div className="two">
        <div>
          <h2>Trades — what it bought, at what price, when</h2>
          <div className="card scroll" style={{ padding: 4 }}>
            <table>
              <thead><tr><th>Time (IST)</th><th>Symbol</th><th>Side</th><th>Qty</th><th>Price</th><th>Total</th><th>Reason</th><th>Status</th><th>Tool</th></tr></thead>
              <tbody>
                {trades.map((t, i) => (
                  <tr key={t.id} className={i === trades.length - 1 ? "latest-trade" : ""}>
                    <td className="mono">{fmtTime(t.time)}{i === trades.length - 1 ? " ★ latest" : ""}</td>
                    <td><b>{t.symbol}</b></td>
                    <td><span className={`pill ${t.side === "BUY" ? "buy" : "sell"}`}>{t.side}</span></td>
                    <td className="mono">{t.qty}</td>
                    <td className="mono">{fmtPrice(t.price, t.currency)}</td>
                    <td className="mono">{usd(t.totalUsd)}</td>
                    <td style={{ whiteSpace: "normal", minWidth: 160 }}>{t.reason}</td>
                    <td><span className="pill filled">{t.status}</span></td>
                    <td>{t.tool}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div>
          <h2>Holdings / Positions</h2>
          <div className="card scroll" style={{ padding: 4 }}>
            <table>
              <thead><tr><th>Symbol</th><th>Qty</th><th>Avg Price</th><th>Current</th><th>Market Value</th><th>Unrealised P&amp;L</th></tr></thead>
              <tbody>
                {(portfolio?.holdings ?? []).map((h) => (
                  <tr key={h.symbol}>
                    <td><b>{h.symbol}</b></td>
                    <td className="mono">{h.qty}</td>
                    <td className="mono">{fmtPrice(h.avgPrice, h.currency)}</td>
                    <td className="mono">{fmtPrice(h.currentPrice, h.currency)}</td>
                    <td className="mono">{usd(h.marketValueUsd)}</td>
                    <td className={`mono ${h.unrealisedUsd >= 0 ? "pos" : "neg"}`}>{h.unrealisedUsd >= 0 ? "+" : ""}{usd(h.unrealisedUsd)}</td>
                  </tr>
                ))}
                {(!portfolio || portfolio.holdings.length === 0) && <tr><td colSpan={6}>No open positions yet.</td></tr>}
              </tbody>
            </table>
          </div>

          <h2>Token Usage</h2>
          <div className="card">
            {tokens ? (
              <>
                <div className="big mono">{tokens.totalTokens.toLocaleString()} tokens</div>
                <div className="sub">{tokens.totalPrompt.toLocaleString()} prompt • {tokens.totalCompletion.toLocaleString()} completion • {tokens.calls} tool calls • {tokens.trades} trades • ~{tokens.tokensPerTrade.toLocaleString()} tokens / trade</div>
                <div className="bar"><div style={{ width: `${promptShare}%` }} /></div>
                <div className="sub">Prompt {promptShare.toFixed(0)}% / Completion {(100 - promptShare).toFixed(0)}% • Est. cost {usd(tokens.estimatedCostUsd)} (at $3 / $15 per 1M prompt / completion tokens)</div>
                <h3 style={{ marginTop: 14 }}>By tool</h3>
                {Object.entries(tokens.byTool).sort((a, b) => b[1].total - a[1].total).map(([tool, v]) => (
                  <div key={tool} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "3px 0" }}>
                    <span>{tool} ×{v.calls}</span><span className="mono">{v.total.toLocaleString()} tokens</span>
                  </div>
                ))}
                <h3 style={{ marginTop: 14 }}>By model</h3>
                {Object.entries(tokens.byModel).map(([model, v]) => (
                  <div key={model} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "3px 0" }}>
                    <span>{model}</span><span className="mono">{v.total.toLocaleString()} tokens</span>
                  </div>
                ))}
              </>
            ) : "Loading…"}
          </div>
        </div>
      </div>

      <h2>Agent Activity — every tool call, with tokens</h2>
      <div className="card scroll" style={{ padding: 4 }}>
        <table>
          <thead><tr><th>Time (IST)</th><th>Tool</th><th>Model</th><th>Prompt</th><th>Completion</th><th>Total</th><th>Latency</th><th>Status</th><th>What it did</th></tr></thead>
          <tbody>
            {activity.slice(0, 60).map((a) => (
              <tr key={a.id}>
                <td className="mono">{fmtTime(a.time)}</td>
                <td><b>{a.tool}</b></td>
                <td>{a.model}</td>
                <td className="mono">{a.promptTokens.toLocaleString()}</td>
                <td className="mono">{a.completionTokens.toLocaleString()}</td>
                <td className="mono"><b>{a.totalTokens.toLocaleString()}</b></td>
                <td className="mono">{a.latencyMs} ms</td>
                <td><span className={`pill ${a.status === "ok" ? "ok" : "sell"}`}>{a.status}</span></td>
                <td style={{ whiteSpace: "normal", minWidth: 220 }}>{a.summary}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <footer>
        Trade Sprite — Fly.io Hacksgiving 2026 entry. Paper trading only, simulated prices, no real money,
        no brokerage, no investment advice. Data: GET /api/portfolio, /api/trades, /api/activity, /api/prices,
        /api/tokens, /api/wallet, /api/wallet/verify • Agent writes: POST /api/trades, POST /api/activity,
        POST /api/wallet/entry (see README.md).
      </footer>
    </main>
  );
}
