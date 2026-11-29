"use client";

import { useEffect, useState } from "react";

interface Price { symbol: string; name: string; currency: "USD" | "INR"; fx: number; price: number; prevClose: number; history: number[]; priceUsd: number; changePct: number; }
interface Trade { id: string; time: string; symbol: string; side: "BUY" | "SELL"; qty: number; price: number; currency: "USD" | "INR"; totalUsd: number; reason: string; status: string; tool: string; }
interface Holding { symbol: string; qty: number; avgPrice: number; currency: "USD" | "INR"; currentPrice: number; marketValueUsd: number; unrealisedUsd: number; }
interface Portfolio { startingCash: number; cash: number; investedUsd: number; totalValue: number; totalPnlUsd: number; totalPnlPct: number; dayPnlUsd: number; dayPnlPct: number; realisedUsd: number; unrealisedUsd: number; holdings: Holding[]; tradeCount: number; }
interface Activity { id: string; time: string; tool: string; model: string; promptTokens: number; completionTokens: number; totalTokens: number; latencyMs: number; status: string; summary: string; }
interface Tokens { totalPrompt: number; totalCompletion: number; totalTokens: number; estimatedCostUsd: number; calls: number; trades: number; tokensPerTrade: number; byTool: Record<string, { calls: number; prompt: number; completion: number; total: number }>; byModel: Record<string, { calls: number; prompt: number; completion: number; total: number }>; }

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
    <svg width="100%" height="36" viewBox="0 0 100 36" preserveAspectRatio="none" style={{ marginTop: 6 }}>
      <polyline points={pts} fill="none" stroke={up ? "#22c55e" : "#ef4444"} strokeWidth="2" />
    </svg>
  );
}

export default function Home() {
  const [prices, setPrices] = useState<Price[]>([]);
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [tokens, setTokens] = useState<Tokens | null>(null);
  const [now, setNow] = useState(new Date());
  const [error, setError] = useState("");

  useEffect(() => {
    const tick = () => setNow(new Date());
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [pr, pf, tr, ac, tk] = await Promise.all([
          fetch("/api/prices").then((r) => r.json()),
          fetch("/api/portfolio").then((r) => r.json()),
          fetch("/api/trades").then((r) => r.json()),
          fetch("/api/activity").then((r) => r.json()),
          fetch("/api/tokens").then((r) => r.json()),
        ]);
        if (cancelled) return;
        setPrices(pr.prices ?? []);
        setPortfolio(pf);
        setTrades(tr.trades ?? []);
        setActivity(ac.activity ?? []);
        setTokens(tk);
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
        A paper-trading stock agent that lives on a Fly Sprite. It watches US + Indian stocks, decides on
        live-style prices, and places <b>demo trades only</b>. Prices on this page are <b>simulated for the
        hackathon demo</b> (US market is closed on Sunday 29 Nov 2026) — not live market data, and nothing here
        is investment advice. A new simulated trade appears every ~60–90s so you can watch it work.
        {error ? <span style={{ color: "#ef4444" }}> API error: {error}</span> : ""}
      </p>

      <div className="grid">
        <div className="card"><h3>Cash</h3><div className="big mono">{portfolio ? usd(portfolio.cash) : "…"}</div><div className="sub">Available to trade</div></div>
        <div className="card"><h3>Invested</h3><div className="big mono">{portfolio ? usd(portfolio.investedUsd) : "…"}</div><div className="sub">{portfolio?.holdings.length ?? 0} open positions</div></div>
        <div className="card"><h3>Total Value</h3><div className="big mono">{portfolio ? usd(portfolio.totalValue) : "…"}</div><div className="sub">Cash + holdings</div></div>
        <div className="card"><h3>Total P&amp;L</h3><div className={`big mono ${portfolio && portfolio.totalPnlUsd >= 0 ? "pos" : "neg"}`}>{portfolio ? `${portfolio.totalPnlUsd >= 0 ? "+" : ""}${usd(portfolio.totalPnlUsd)}` : "…"}</div><div className="sub">{portfolio ? `${pct(portfolio.totalPnlPct)} • realised ${usd(portfolio.realisedUsd)} • unrealised ${usd(portfolio.unrealisedUsd)}` : ""}</div></div>
        <div className="card"><h3>Day P&amp;L</h3><div className={`big mono ${portfolio && portfolio.dayPnlUsd >= 0 ? "pos" : "neg"}`}>{portfolio ? `${portfolio.dayPnlUsd >= 0 ? "+" : ""}${usd(portfolio.dayPnlUsd)}` : "…"}</div><div className="sub">{portfolio ? pct(portfolio.dayPnlPct) + " today (29 Nov 2026)" : ""}</div></div>
      </div>

      <h2>Watchlist — simulated prices</h2>
      <div className="watch">
        {prices.map((p) => (
          <div className="card" key={p.symbol}>
            <div className="sym">{p.symbol}</div>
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
                {trades.map((t) => (
                  <tr key={t.id}>
                    <td className="mono">{fmtTime(t.time)}</td>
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
        /api/tokens • Agent writes: POST /api/trades, POST /api/activity (see README.md).
      </footer>
    </main>
  );
}
