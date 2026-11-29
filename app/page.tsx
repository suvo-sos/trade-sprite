"use client";

import { useEffect, useState } from "react";
import { Card, CardHeader, CardTitle } from "../components/ui/card";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import TradingChart from "../components/TradingChart";

interface ChartCandle { time: number; open: number; high: number; low: number; close: number; }
interface Price { symbol: string; name: string; currency: "USD" | "INR"; fx: number; price: number; prevClose: number; history: number[]; historyTimes?: number[]; candles?: ChartCandle[]; source?: "live" | "replay" | "simulated"; historyKind?: "intraday-5m" | "daily"; asOf?: string; stale?: boolean; priceUsd: number; changePct: number; }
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
  const [tab, setTab] = useState<"agent" | "wallet" | "trades">("agent");
  const [showHelp, setShowHelp] = useState(false);
  const [walletFilter, setWalletFilter] = useState<"all" | "in" | "out" | "agent">("all");
  useEffect(() => {
    if (!showHelp) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setShowHelp(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showHelp]);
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
  // Full trade list, latest first (the old "Recent trades" block is gone —
  // this list replaces it, so no trade appears twice).
  const tradesDesc = trades.slice().reverse();

  // --- REAL agent data vs seed/demo data (nothing silently mixed) ---
  // A trade is a REAL agent trade only if it has a wallet ledger entry
  // (POST /api/trades books the wallet atomically with the trade; the
  // sim-trader bypasses the wallet, and the 8 seed trades predate it).
  const agentTradeIds = new Set((wallet?.entries ?? []).map((e) => e.tradeId).filter(Boolean) as string[]);
  const isSeedTrade = (t: Trade) => /^t[1-8]$/.test(t.id);
  const tradeSource = (t: Trade): "AGENT" | "SEED DEMO" | "SIM" =>
    agentTradeIds.has(t.id) ? "AGENT" : isSeedTrade(t) ? "SEED DEMO" : "SIM";
  const agentTrades = trades.filter((t) => tradeSource(t) === "AGENT");
  const seedTrades = trades.filter((t) => tradeSource(t) === "SEED DEMO");
  const simTrades = trades.filter((t) => tradeSource(t) === "SIM");
  // Real agent activity = entries the rule-based agent actually posted
  // (model "rule-based (no LLM)": get_quote / analyze_stock per cycle,
  // execute_paper_trade). Seed + sim activity is claude-sonnet-4.5.
  const agentActivity = activity.filter((a) => a.model === "rule-based (no LLM)");
  const seedActivity = activity.filter((a) => a.model !== "rule-based (no LLM)");
  const agentTokens = agentActivity.reduce((s, a) => s + a.totalTokens, 0);
  const seedTokens = seedActivity.reduce((s, a) => s + a.totalTokens, 0);
  const lastAgentMs = Math.max(0, ...[...agentActivity.map((a) => new Date(a.time).getTime()), ...agentTrades.map((t) => new Date(t.time).getTime())].filter((n) => !Number.isNaN(n)));
  const lastAgentCycle = lastAgentMs ? fmtTime(new Date(lastAgentMs).toISOString()) : null;
  // The agent loops every 60s — a real cycle within the last 10 minutes
  // means it is actually running right now. Anything older means it is
  // stopped (e.g. Fly trial limit) and the panel must say so, not fake
  // a "last cycle now" from seed/sim timestamps.
  const agentLive = lastAgentMs > 0 && Date.now() - lastAgentMs < 10 * 60 * 1000;
  const lastAnalysis = agentActivity.find((a) => a.tool === "analyze_stock") ?? null;
  const TOOL_INFO: Record<string, string> = {
    get_quote: "Fetches a real price quote (Yahoo Finance) for one symbol — the input the agent decides on.",
    analyze_stock: "Scores all 5 symbols on the rule (SELL ≥3% gain first, else BUY ≥2% dip) and logs the full ranking — the decision step.",
    execute_paper_trade: "Posts the one picked trade. The wallet enforces it server-side (402 if over balance, 400 if overselling).",
    log_to_github: "Logs the trade to GitHub (seed demo activity — the live rule-based agent does not call this).",
    post_to_slack: "Posts a trade alert to Slack (seed demo activity — the live rule-based agent does not call this).",
  };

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
  // Chart labels from the REAL price row: BTC is live intraday, equities
  // are the real Friday 27 Nov 2026 close (replay), stale rows are labelled.
  const chartAsOf = chartPrice?.asOf ? new Date(chartPrice.asOf).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : null;
  const chartDataLabel = chartPrice
    ? chartPrice.source === "live"
      ? `Live — ${chartPrice.candles?.length ?? chartPrice.history.length} × 5-min candles, last ${chartAsOf ?? ""}`
      : chartPrice.source === "replay"
        ? `${chartPrice.candles?.length ?? chartPrice.history.length} daily candles • last close ${chartAsOf ?? ""} (real Yahoo data)`
        : "Simulated fallback — Yahoo unreachable"
    : "";

  const walletEntries = wallet?.entries ?? [];
  const walletIn = walletEntries.filter((e) => e.type === "CREDIT");
  const walletOut = walletEntries.filter((e) => e.type === "DEBIT");
  const walletAgent = walletEntries.filter((e) => e.tradeId);
  const walletFiltered = walletFilter === "in" ? walletIn : walletFilter === "out" ? walletOut : walletFilter === "agent" ? walletAgent : walletEntries;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-name">Trade <span>Sprite</span></span>
            <Badge>PAPER TRADING • DEMO • REAL PRICES (YAHOO)</Badge>
          </div>
          <div className="topbar-right">
            <span className="live"><span className="dot" /> LIVE — every 3s</span>
            <span className="clock">{mounted ? now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) + " IST" : "… IST"}</span>
            <Button variant="ghost" onClick={toggleTheme} aria-label="Toggle light / dark mode">
              {theme === "dark" ? "☀ Light" : "☾ Dark"}
            </Button>
            <button className="help-btn" onClick={() => setShowHelp(true)} aria-label="About Trade Sprite" title="About Trade Sprite">?</button>
          </div>
        </div>
      </header>

      {showHelp && (
        <div className="modal-overlay" onClick={() => setShowHelp(false)} role="presentation">
          <div className="modal-card" role="dialog" aria-modal="true" aria-label="About Trade Sprite" onClick={(e) => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowHelp(false)} aria-label="Close">×</button>
            <h3>About Trade Sprite</h3>
            <p>A paper-trading stock agent that lives on a Fly Sprite. It watches Bitcoin + US stocks, decides on prices, and places demo trades only. Prices are real Yahoo Finance data: Bitcoin is live (24/7); US + Indian stock prices here are the real Friday 27 Nov 2026 closes (replay — markets closed Sun 29 Nov 2026), not live market data, and nothing here is investment advice.</p>
          </div>
        </div>
      )}

      {/* Two columns only: sidebar (40%, all content) + chart (60%, sticky) */}
      <section className="top-row" id="chart">
        <aside className="agent-sidebar" aria-label="Agent stats and all dashboard content">
          {/* TAB GROUP — top of the sidebar. Switches what the sidebar shows; chart stays put. */}
          <div className="tab-group" role="tablist" aria-label="Sidebar sections">
            <button role="tab" aria-selected={tab === "agent"} className={`tab-btn ${tab === "agent" ? "active" : ""}`} onClick={() => setTab("agent")}>Agent</button>
            <button role="tab" aria-selected={tab === "wallet"} className={`tab-btn ${tab === "wallet" ? "active" : ""}`} onClick={() => setTab("wallet")}>Wallet</button>
            <button role="tab" aria-selected={tab === "trades"} className={`tab-btn ${tab === "trades" ? "active" : ""}`} onClick={() => setTab("trades")}>Trades</button>
          </div>
          {error ? <div className="sub" style={{ color: "var(--destructive)" }}>API error: {error}</div> : ""}

          {/* Watchlist — always visible, drives the chart */}
          <Card>
            <CardHeader>
              <CardTitle>Watchlist</CardTitle>
              <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>Tap a row to chart it</span>
            </CardHeader>
            <div>
              {prices.map((p) => (
                <div className={`watch-row ${chartSymbol === p.symbol ? "selected" : ""}`} key={p.symbol}
                  role="button" tabIndex={0}
                  onClick={() => setChartSymbol(p.symbol)}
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

          {tab === "agent" && (<>
            {/* Agent status — real, never faked LIVE */}
            <Card>
              <CardHeader>
                <CardTitle>Agent — {agentLive ? "live" : "stopped"}</CardTitle>
                {agentLive ? <Badge variant="accent">● LIVE</Badge> : <Badge variant="danger">■ STOPPED</Badge>}
              </CardHeader>
              <div className="sub" style={{ marginTop: 0 }}>
                {agentLive
                  ? "Rule-based (no LLM) — picks one of 5 symbols a cycle, all-in with the $1,000 wallet. Running right now, one cycle every 60s."
                  : "Rule-based (no LLM) — picks one of 5 symbols a cycle, all-in with the $1,000 wallet. The agent machine is currently stopped (Fly trial limit), so it is not trading right now — the numbers below are the last real cycles, not a live feed."}
              </div>
              <div style={{ marginTop: 12 }}>
                <div className="kv"><span className="k">Model</span><span className="v mono">rule-based (no LLM)</span></div>
                <div className="kv"><span className="k">Tokens / cycle</span><span className="v mono">0</span></div>
                <div className="kv"><span className="k">Loop</span><span className="v mono">every 60s</span></div>
                <div className="kv"><span className="k">Last real cycle</span><span className="v mono">{lastAgentCycle ?? "no live cycle yet"}</span></div>
                <div className="kv"><span className="k">Agent trades (real)</span><span className="v mono">{agentTrades.length}</span></div>
                <div className="kv"><span className="k">Seed demo trades</span><span className="v mono">{seedTrades.length}</span></div>
                <div className="kv"><span className="k">Sim-trader trades</span><span className="v mono">{simTrades.length}</span></div>
                <div className="kv"><span className="k">Agent tool calls (real)</span><span className="v mono">{agentActivity.length}</span></div>
              </div>
            </Card>

            {/* What the agent is doing right now */}
            <Card>
              <CardHeader>
                <CardTitle>What the agent is doing</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>{agentLive ? "right now" : "last cycle"}</span>
              </CardHeader>
              <div className="sub" style={{ marginTop: 0 }}>
                Rule: score all 5 symbols each cycle — SELL first if a holding is up ≥3% vs its average cost
                (biggest gain wins), else BUY the biggest dip ≥2% vs prev close. At most 1 trade per cycle,
                all-in buy, all-out sell. {agentPick ? `Current pick: ${agentPickKind} ${agentPick} — best of the 5 this cycle.` : "No symbol meets the 2% dip / 3% gain rule right now."}
              </div>
              {lastAnalysis && (
                <div style={{ marginTop: 12 }}>
                  <div className="kv"><span className="k">Last analysis</span><span className="v mono">{fmtTime(lastAnalysis.time)}</span></div>
                  <div className="trade-reason" style={{ marginTop: 6 }}>{lastAnalysis.summary}</div>
                </div>
              )}
              {!lastAnalysis && <div className="sub">No agent analysis logged yet.</div>}
            </Card>

            {/* Universe */}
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

            {/* Tools the agent uses — with model, context, tokens */}
            <Card>
              <CardHeader>
                <CardTitle>Tools the agent uses</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>agent is using tools</span>
              </CardHeader>
              <div>
                {Object.entries(TOOL_INFO).map(([tool, desc]) => {
                  const calls = activity.filter((a) => a.tool === tool).length;
                  const realCalls = agentActivity.filter((a) => a.tool === tool).length;
                  return (
                    <div key={tool} className="trade-row">
                      <div className="trade-line1"><span><b>{tool}</b></span><span className="mono" style={{ fontSize: 12 }}>{realCalls} real • {calls} total</span></div>
                      <div className="trade-reason">{desc}</div>
                    </div>
                  );
                })}
              </div>
              <div className="sub">Real calls are the rule-based agent (model “rule-based (no LLM)”, 0 tokens). log_to_github / post_to_slack appear only in seed demo activity.</div>
            </Card>

            {/* Agent tool calls — previous inputs, model, context, tokens */}
            <Card>
              <CardHeader>
                <CardTitle>Agent tool calls — inputs &amp; context</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>{agentActivity.length} real calls</span>
              </CardHeader>
              <div style={{ maxHeight: 480, overflowY: "auto" }}>
                {agentActivity.slice(0, 40).map((a) => (
                  <div key={a.id} className="trade-row">
                    <div className="trade-line1">
                      <span><b>{a.tool}</b> <span style={{ color: "var(--foreground-muted)" }}>{a.model}</span></span>
                      <span className="mono trade-total"><b>{a.totalTokens.toLocaleString()}</b> tok</span>
                    </div>
                    <div className="trade-line2 mono">{fmtTime(a.time)} • {a.promptTokens.toLocaleString()} prompt • {a.completionTokens.toLocaleString()} completion • {a.latencyMs} ms • <span className={`pill ${a.status === "ok" ? "pill-buy" : "pill-sell"}`}>{a.status}</span></div>
                    <div className="trade-reason">{a.summary}</div>
                  </div>
                ))}
                {agentActivity.length === 0 && <div className="sub">No real agent tool calls logged yet — the agent has not run a live cycle since the last deploy.</div>}
              </div>
              {seedActivity.length > 0 && <div className="sub">{seedActivity.length} seed/sim activity entries are not shown here — they are demo data, not agent work.</div>}
            </Card>

            {/* Token usage — lives in the Agent tab (it is agent tool use) */}
            <Card>
              <CardHeader>
                <CardTitle>Token usage</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>real agent: {agentTokens.toLocaleString()} tok • seed demo: {seedTokens.toLocaleString()} tok</span>
              </CardHeader>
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
                  <div className="sub">Real agent calls log 0 tokens (rule-based, no LLM) — {agentTokens.toLocaleString()} real agent tokens vs {seedTokens.toLocaleString()} seed demo tokens in the total above. Seed demo activity is labelled, not counted as agent work.</div>
                </>
              ) : "Loading…"}
            </Card>
          </>)}

          {tab === "wallet" && (<>
            {/* Wallet — money in / out */}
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
              <div className="sub">Enforced server-side — a buy over the balance is blocked (402). Hash-chained, append-only. Every deduction and addition below is a real ledger entry.</div>
            </Card>

            {/* Portfolio summary — the money picture in one place */}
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

            {/* Wallet ledger — full money history, every in / out */}
            <Card>
              <CardHeader>
                <CardTitle>Money history — every in / out</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>{wallet ? `${wallet.entries.length} entries` : ""}</span>
              </CardHeader>
              <div className="filter-group" role="group" aria-label="Filter money history">
                <button className={`filter-btn ${walletFilter === "all" ? "active" : ""}`} onClick={() => setWalletFilter("all")}>All ({walletEntries.length})</button>
                <button className={`filter-btn ${walletFilter === "in" ? "active" : ""}`} onClick={() => setWalletFilter("in")}>In ({walletIn.length})</button>
                <button className={`filter-btn ${walletFilter === "out" ? "active" : ""}`} onClick={() => setWalletFilter("out")}>Out ({walletOut.length})</button>
                <button className={`filter-btn ${walletFilter === "agent" ? "active" : ""}`} onClick={() => setWalletFilter("agent")}>Agent ({walletAgent.length})</button>
              </div>
              <div>
                {walletFiltered.slice().reverse().map((e) => (
                  <div key={e.id} className="trade-row">
                    <div className="trade-line1">
                      <span><span className={`pill ${e.type === "CREDIT" ? "pill-buy" : "pill-sell"}`}>{e.type}</span> <b>{e.symbol ?? "—"}</b> <span className="mono">#{e.seq}</span>{e.qty !== null && e.price !== null ? <span className="mono"> {e.qty} @ {fmtPrice(e.price, "USD")}</span> : ""}</span>
                      <span className={`mono trade-total ${e.type === "CREDIT" ? "pos" : "neg"}`}>{e.type === "CREDIT" ? "+" : "−"}{usd(e.amount)}</span>
                    </div>
                    <div className="trade-line2 mono">{fmtTime(e.time)} • Balance after {usd(e.balanceAfter)} • {e.tradeId ?? "no trade"}</div>
                    <div className="trade-reason">{e.reason}</div>
                    <div className="trade-reason mono">hash {e.hash.slice(0, 12)}…</div>
                  </div>
                ))}
                {!wallet && <div className="sub">Loading wallet…</div>}
                {wallet && wallet.entries.length === 0 && <div className="sub">No money movements yet — only the opening balance.</div>}
                {wallet && wallet.entries.length > 0 && walletFiltered.length === 0 && <div className="sub">No entries in this part of the log yet.</div>}
              </div>
            </Card>
          </>)}

          {tab === "trades" && (<>
            {/* Full trade history */}
            <Card>
              <CardHeader>
                <CardTitle>Trades — what it bought, at what price, when</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>{trades.length} trades • {agentTrades.length} agent / {seedTrades.length} seed / {simTrades.length} sim</span>
              </CardHeader>
              {latestTrade && <div className="sub" style={{ marginTop: 0 }}>Latest: {latestTrade.side} {latestTrade.qty} {latestTrade.symbol} @ {fmtPrice(latestTrade.price, latestTrade.currency)} • {fmtTime(latestTrade.time)}</div>}
              <div style={{ marginTop: 8 }}>
                {tradesDesc.map((t, i) => (
                  <div key={t.id} className={`trade-row ${i === 0 ? "latest-trade" : ""}`}>
                    <div className="trade-line1">
                      <span><span className={`pill ${t.side === "BUY" ? "pill-buy" : "pill-sell"}`}>{t.side}</span> <b>{t.symbol}</b> <span className="mono">{t.qty} @ {fmtPrice(t.price, t.currency)}</span>{i === 0 ? " ★ latest" : ""}</span>
                      <span className="mono trade-total">{usd(t.totalUsd)}</span>
                    </div>
                    <div className="trade-line2 mono">{fmtTime(t.time)} • <span className="pill pill-muted">{t.status}</span> • {t.tool} • <span className="pill pill-muted">{tradeSource(t)}</span></div>
                    <div className="trade-reason">{t.reason}</div>
                  </div>
                ))}
                {trades.length === 0 && <div className="sub">No trades logged yet.</div>}
              </div>
            </Card>

            {/* Holdings / Positions */}
            <Card>
              <CardHeader>
                <CardTitle>Holdings / Positions</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>{(portfolio?.holdings ?? []).length} positions</span>
              </CardHeader>
              <div>
                {(portfolio?.holdings ?? []).map((h) => (
                  <div key={h.symbol} className="trade-row">
                    <div className="trade-line1">
                      <span><b>{h.symbol}</b> <span className="mono">{h.qty} × {fmtPrice(h.avgPrice, h.currency)}</span></span>
                      <span className="mono trade-total">{usd(h.marketValueUsd)}</span>
                    </div>
                    <div className="trade-line2 mono">Current {fmtPrice(h.currentPrice, h.currency)} • Unrealised <span className={h.unrealisedUsd >= 0 ? "pos" : "neg"}>{h.unrealisedUsd >= 0 ? "+" : ""}{usd(h.unrealisedUsd)}</span></div>
                  </div>
                ))}
                {(!portfolio || portfolio.holdings.length === 0) && <div className="sub">No open positions yet.</div>}
              </div>
            </Card>
          </>)}

          {/* Footer — always visible */}
          <footer>
            Trade Sprite — Fly.io Hacksgiving 2026 entry. Paper trading only, no real money,
            no brokerage, no investment advice. Prices: real Yahoo Finance data (BTC live,
            US/Indian Friday 27 Nov 2026 close replay). Data: GET /api/portfolio, /api/trades, /api/activity, /api/prices,
            /api/tokens, /api/wallet, /api/wallet/verify • Agent writes: POST /api/trades, POST /api/activity,
            POST /api/wallet/entry (see README.md).
          </footer>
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
              chartPrice.source === "live"
                ? <Badge variant="accent">● LIVE — Bitcoin trades 24/7 (real Yahoo intraday)</Badge>
                : chartPrice.source === "replay"
                  ? <Badge>REAL YAHOO — {chartAsOf ?? "Fri 27 Nov 2026"} close (replay, market closed)</Badge>
                  : chartPrice.stale
                    ? <Badge>STALE — Yahoo unreachable, last good price</Badge>
                    : <Badge>SIMULATED — demo prices</Badge>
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
              <span>{chartDataLabel}</span>
              <span>{chartPrice.candles && chartPrice.candles.length >= 2 ? "Real Yahoo OHLC candles — no points invented." : "Area chart — real Yahoo closes. Data: GET /api/prices (Yahoo Finance), no points invented."}</span>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
