"use client";

import { useEffect, useRef, useState } from "react";
import { Card, CardHeader, CardTitle } from "../components/ui/card";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import TradingChart from "../components/TradingChart";
import { HugeiconsIcon } from "@hugeicons/react";
import { RobotIcon, AiBrainIcon, TimerIcon, HistoryIcon, RefreshIcon, TargetIcon, TradeUpIcon, WrenchIcon, CpuIcon, Cash01Icon, LayersIcon, TrendingUpIcon, TrendingDownIcon, ReceiptIcon, GaugeIcon, ArrowDownLeft, ArrowUpRight, HashIcon, BanknoteIcon, ActivityIcon, SearchIcon, ChartCandlestickIcon, DatabaseIcon, ZapIcon, CheckmarkBadge01Icon } from "@hugeicons/core-free-icons";

interface ChartCandle { time: number; open: number; high: number; low: number; close: number; }
interface Price { symbol: string; name: string; currency: "USD" | "INR"; fx: number; price: number; prevClose: number; history: number[]; historyTimes?: number[]; candles?: ChartCandle[]; source?: "live" | "replay"; historyKind?: "intraday-5m" | "daily"; asOf?: string; stale?: boolean; priceUsd: number; changePct: number; }
interface Trade { id: string; time: string; symbol: string; side: "BUY" | "SELL"; qty: number; price: number; currency: "USD" | "INR"; totalUsd: number; reason: string; status: string; tool: string; book?: "short" | "long"; }
interface Holding { symbol: string; qty: number; avgPrice: number; currency: "USD" | "INR"; currentPrice: number; marketValueUsd: number; unrealisedUsd: number; book?: "short" | "long"; }
interface Portfolio { startingCash: number; cash: number; investedUsd: number; totalValue: number; totalPnlUsd: number; totalPnlPct: number; dayPnlUsd: number; dayPnlPct: number; realisedUsd: number; unrealisedUsd: number; holdings: Holding[]; tradeCount: number; }
interface Activity { id: string; time: string; tool: string; model: string; promptTokens: number; completionTokens: number; totalTokens: number; latencyMs: number; status: string; summary: string; }
interface Tokens { totalPrompt: number; totalCompletion: number; totalTokens: number; estimatedCostUsd: number; calls: number; trades: number; tokensPerTrade: number; byTool: Record<string, { calls: number; prompt: number; completion: number; total: number }>; byModel: Record<string, { calls: number; prompt: number; completion: number; total: number }>; }
interface WalletEntry { id: string; seq: number; time: string; type: "CREDIT" | "DEBIT"; amount: number; balanceAfter: number; symbol: string | null; side: string | null; qty: number | null; price: number | null; tradeId: string | null; reason: string; source: string; hash: string; }
interface Wallet { id: string; currency: string; startingBalance: number; balance: number; entries: WalletEntry[]; verification: { ok: boolean; brokenAtSeq: number | null; reason: string | null }; totals: { totalIn: number; totalOut: number }; }

const usd = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPrice = (n: number, cur: string) => (cur === "INR" ? "₹" : "$") + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtTime = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const pct = (n: number) => (n >= 0 ? "+" : "") + n.toFixed(2) + "%";

const CHART_SYMBOLS = ["BTC-USD", "AAPL", "NVDA", "TSLA", "ANT", "GLD", "MSFT"];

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
  const TIMEFRAMES = ["1m", "5m", "10m", "1h", "1y"] as const;
  type Timeframe = typeof TIMEFRAMES[number];
  const [timeframe, setTimeframe] = useState<Timeframe>("5m");
  interface TfData { candles?: ChartCandle[]; history: number[]; historyTimes?: number[]; source?: "live" | "replay"; historyKind?: string; asOf?: string; fallbackNote?: string; }
  const [chartTf, setChartTf] = useState<TfData | null>(null);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [view, setView] = useState<"agent" | "stats">("agent");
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

  // Chart timeframe data: real Yahoo candles for the chosen symbol +
  // timeframe (1m/10m intraday, 1h hourly, 1y daily). Refreshed every
  // 60s — the server caches Yahoo for 60s, so polling faster is pointless.
  useEffect(() => {
    let cancelled = false;
    const loadTf = async () => {
      try {
        const r = await fetch(`/api/prices?symbol=${chartSymbol}&timeframe=${timeframe}`).then((r) => r.json());
        if (!cancelled && r.candles) setChartTf(r);
      } catch { /* keep the previous timeframe data */ }
    };
    setChartTf(null);
    loadTf();
    const id = setInterval(loadTf, 60000);
    return () => { cancelled = true; clearInterval(id); };
  }, [chartSymbol, timeframe]);

  // The chart shows the timeframe data when it has arrived; until then it
  // falls back to the default 5m/daily candles from the main prices fetch.
  const chartForChart: Price | undefined = chartPrice
    ? {
        ...chartPrice,
        candles: chartTf?.candles ?? chartPrice.candles,
        history: chartTf?.history ?? chartPrice.history,
        historyTimes: chartTf?.historyTimes ?? chartPrice.historyTimes,
        source: chartTf?.source ?? chartPrice.source,
        historyKind: (chartTf?.historyKind as Price["historyKind"]) ?? chartPrice.historyKind,
        asOf: chartTf?.asOf ?? chartPrice.asOf,
      }
    : undefined;

  const promptShare = tokens && tokens.totalTokens ? (tokens.totalPrompt / tokens.totalTokens) * 100 : 0;
  // Full trade list, latest first (the old "Recent trades" block is gone —
  // this list replaces it, so no trade appears twice).
  const tradesDesc = trades.slice().reverse();

  // Every trade in the book is a real agent trade: POST /api/trades books
  // the wallet atomically with the trade, and there is no other writer.
  // (The old seed trades and the sim-trader that minted fake trades were
  // removed 29 Nov 2026, so there is no SEED/SIM category left.)
  const agentTradeIds = new Set((wallet?.entries ?? []).map((e) => e.tradeId).filter(Boolean) as string[]);
  const agentTrades = trades.filter((t) => agentTradeIds.has(t.id));
  // Real agent activity = entries the agent actually posted. The only
  // seed model ever was claude-sonnet-4.5 (the old fabricated entries);
  // a real OpenRouter call logs "<model> (via OpenRouter)" and is agent
  // work, not seed — it must never be muted as SEED DEMO.
  const agentActivity = activity.filter((a) => a.model !== "claude-sonnet-4.5");
  const agentTokens = agentActivity.reduce((s, a) => s + a.totalTokens, 0);
  const lastAgentMs = Math.max(0, ...[...agentActivity.map((a) => new Date(a.time).getTime()), ...agentTrades.map((t) => new Date(t.time).getTime())].filter((n) => !Number.isNaN(n)));
  const lastAgentCycle = lastAgentMs ? fmtTime(new Date(lastAgentMs).toISOString()) : null;
  // The agent loops every 60s — a real cycle within the last 10 minutes
  // means it is actually running right now. Anything older means it is
  // stopped (e.g. Fly trial limit) and the panel must say so, not fake
  // a "last cycle now" from seed/sim timestamps.
  const agentLive = lastAgentMs > 0 && Date.now() - lastAgentMs < 10 * 60 * 1000;
  const lastAnalysis = agentActivity.find((a) => a.tool === "analyze_stock") ?? null;

  const agentModelLabel = agentActivity.find((a) => a.model.includes("(via OpenRouter)"))?.model ?? "rule-based (no LLM)";
  const agentModelShort = agentModelLabel.includes("(via OpenRouter)")
    ? agentModelLabel.replace(" (via OpenRouter)", "").replace(/^[^/]+\//, "")
    : "rule-based";
  const TOOL_ICONS: Record<string, typeof SearchIcon> = { get_quote: SearchIcon, analyze_stock: ChartCandlestickIcon, execute_paper_trade: TradeUpIcon, log_to_github: DatabaseIcon, post_to_slack: ZapIcon };
  // --- Agent chat feed (read-only, newest at the bottom) ---
  const chatFeedRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = chatFeedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activity, trades, view]);
  type ChatMsg = { id: string; time: string; kind: "analysis" | "trade" | "quotes" | "tool" | "seed"; tool: string; model: string; tokens: number; latencyMs: number; status: string; summary: string; muted: boolean; };
  const chatMessages: ChatMsg[] = (() => {
    const asc = [...agentActivity].sort((a, b) => +new Date(a.time) - +new Date(b.time));
    const msgs: ChatMsg[] = [];
    let quoteGroup: ChatMsg | null = null;
    const flushQuotes = () => { if (quoteGroup) { msgs.push(quoteGroup); quoteGroup = null; } };
    for (const a of asc) {
      if (a.tool === "get_quote") {
        const m = a.summary.match(/Fetched (\S+) @ \$([\d,.]+)/);
        const label = m ? `${m[1]} $${m[2]}` : a.summary;
        if (quoteGroup && quoteGroup.time.slice(0, 16) === a.time.slice(0, 16)) {
          quoteGroup.summary += ` • ${label}`;
          quoteGroup.tokens += a.totalTokens;
        } else {
          flushQuotes();
          quoteGroup = { id: `q-${a.id}`, time: a.time, kind: "quotes", tool: "get_quote", model: a.model, tokens: a.totalTokens, latencyMs: a.latencyMs, status: a.status, summary: `Fetched quotes: ${label}`, muted: false };
        }
        continue;
      }
      flushQuotes();
      msgs.push({ id: a.id, time: a.time, kind: a.tool === "analyze_stock" ? "analysis" : a.tool === "execute_paper_trade" ? "trade" : "tool", tool: a.tool, model: a.model, tokens: a.totalTokens, latencyMs: a.latencyMs, status: a.status, summary: a.summary, muted: false });
    }
    flushQuotes();
    return msgs.sort((a, b) => +new Date(a.time) - +new Date(b.time)).slice(-60);
  })();
  const TOOL_INFO: Record<string, string> = {
    get_quote: "Fetches a real price quote (Yahoo Finance) for one symbol — the input the agent decides on.",
    analyze_stock: "Scores all 5 symbols on the rule (SELL ≥3% gain first, else BUY ≥2% dip) and logs the full ranking — the decision step.",
    execute_paper_trade: "Posts the one picked trade. The wallet enforces it server-side (402 if over balance, 400 if overselling).",
    log_to_github: "Logs the trade to GitHub.",
    post_to_slack: "Posts a trade alert to Slack.",
  };

  // Sidebar derivations — all from the same fetched API data, nothing invented.
  const UNIVERSE = ["TSLA", "NVDA", "ANT", "GLD", "AAPL"];
  const holdingBySym = new Map((portfolio?.holdings ?? []).map((h) => [h.symbol, h]));
  // Trades + open position for the chart symbol only — drawn on the chart
  // as buy/sell markers and Entry / TP +3% / SL -2% price lines.
  const chartTrades = trades.filter((t) => t.symbol === chartSymbol);
  const chartHolding = holdingBySym.get(chartSymbol) ?? null;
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
  const tfCandleCount = chartTf?.candles?.length ?? chartPrice?.candles?.length ?? chartPrice?.history.length ?? 0;
  // Label follows the TIMEFRAME data's source, not the header price's:
  // 1y daily candles are history ("replay") even for BTC, while 1m/10m/1h
  // BTC intraday is genuinely live.
  const tfSource = chartTf?.source ?? chartPrice?.source;
  const chartDataLabel = chartPrice
    ? tfSource === "live"
      ? `${timeframe} • Live — ${tfCandleCount} candles, last ${chartAsOf ?? ""}`
      : tfSource === "replay"
        ? `${timeframe} • ${tfCandleCount} candles • last close ${chartAsOf ?? ""} (real Yahoo data)`
        : "Last good price — Yahoo unreachable"
    : "";

  const walletEntries = wallet?.entries ?? [];
  const walletIn = walletEntries.filter((e) => e.type === "CREDIT");
  const walletOut = walletEntries.filter((e) => e.type === "DEBIT");
  const walletAgent = walletEntries.filter((e) => e.tradeId);
  const walletFiltered = walletFilter === "in" ? walletIn : walletFilter === "out" ? walletOut : walletFilter === "agent" ? walletAgent : walletEntries;

  // 70/30 split, computed from the trades themselves: each book started
  // with its allocation ($700 short / $300 long), every BUY debits its
  // book and every SELL credits it back, so book cash = allocation -
  // buys + sells. Invested (market value) comes from the holdings, which
  // carry their book. The two books always add up to the wallet.
  const bookCash = (book: "short" | "long") => {
    const alloc = book === "short" ? 700 : 300;
    let cash = alloc;
    for (const t of trades) {
      if ((t.book ?? "short") !== book) continue;
      cash += t.side === "BUY" ? -t.totalUsd : t.totalUsd;
    }
    return cash;
  };
  const bookInvested = (book: "short" | "long") =>
    (portfolio?.holdings ?? []).filter((h) => (h.book ?? "short") === book).reduce((s, h) => s + h.marketValueUsd, 0);

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-name">Trade <span>Sprite</span></span>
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
            <p>A paper-trading stock agent that lives on a Fly Sprite. It watches Bitcoin + US stocks, decides on prices, and places paper trades only. Prices are real Yahoo Finance data: Bitcoin is live (24/7); US stock prices here are the real Friday 27 Nov 2026 closes (replay — markets closed Sun 29 Nov 2026), not live market data, and nothing here is investment advice.</p>
          </div>
        </div>
      )}

      {/* Two columns only: sidebar (40%, all content) + chart (60%, sticky) */}
      <section className="top-row" id="chart">
        <aside className="agent-sidebar" aria-label="Agent stats and all dashboard content">
          {/* GROUP BUTTON — one shadcn-style control, two views. Switches the sidebar; chart stays put. */}
          <div className="tab-group" role="tablist" aria-label="Sidebar view">
            <button role="tab" aria-selected={view === "agent"} className={`tab-btn ${view === "agent" ? "active" : ""}`} onClick={() => setView("agent")}>Agent</button>
            <button role="tab" aria-selected={view === "stats"} className={`tab-btn ${view === "stats" ? "active" : ""}`} onClick={() => setView("stats")}>Stats</button>
          </div>
{error ? <div className="sub" style={{ color: "var(--destructive)" }}>API error: {error}</div> : ""}

                    {view === "agent" && (<>
            {/* Agent chat — read-only feed of what the agent actually did.
                Agent stats (status, model, tokens, cycles, tool calls) live
                in the Stats view now, not here. */}
            <Card>
              <CardHeader>
                <CardTitle>Agent chat</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>read-only • newest at the bottom</span>
              </CardHeader>
              <div className="chat-status">
                {agentLive ? "● Agent is working live — new messages appear here as it works." : `■ Agent stopped — last real cycle ${lastAgentCycle ?? "none yet"}. Showing the last real cycles below.`}
              </div>
              <div ref={chatFeedRef} className="chat-feed" style={{ maxHeight: 560, overflowY: "auto" }}>
                {chatMessages.map((m) => (
                  <div key={m.id} className="chat-msg">
                    <div className="chat-avatar">A</div>
                    <div className="chat-body">
                      <div className="chat-head">
                        <b>Trade Sprite agent</b>
                        <span className="chat-time mono">{fmtTime(m.time)}</span>
                        {m.kind === "trade" && <span className="pill pill-buy">TRADE</span>}
                      </div>
                      <div className="chat-text">{m.summary}</div>
                      <div className="chat-tool mono"><span className="pill pill-muted">TOOL</span> {m.tool} • {m.model} • {m.tokens.toLocaleString()} tok • {m.latencyMs} ms • {m.status}</div>
                    </div>
                  </div>
                ))}
                {chatMessages.length === 0 && <div className="sub">No agent activity logged yet — the agent has not run a live cycle since the last deploy.</div>}
              </div>
              <div className="sub">Read-only · no message box.</div>
            </Card>
          </>)}

          {view === "stats" && (<>
            {/* Agent stats — icon tiles, no paragraphs. */}
            <Card>
              <CardHeader>
                <CardTitle>Agent stats</CardTitle>
                {agentLive ? <Badge variant="accent">● LIVE</Badge> : <Badge variant="danger">■ STOPPED</Badge>}
              </CardHeader>
              <div className="stat-grid">
                <div className="stat-tile"><HugeiconsIcon icon={RobotIcon} size={20} strokeWidth={1.8} /><div className="stat-value" style={{ color: agentLive ? "var(--success)" : "var(--destructive)" }}>{agentLive ? "LIVE" : "STOPPED"}</div><div className="stat-label">Status</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={AiBrainIcon} size={20} strokeWidth={1.8} /><div className="stat-value stat-value-sm">{agentModelShort}</div><div className="stat-label">Model</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={TimerIcon} size={20} strokeWidth={1.8} /><div className="stat-value">60s</div><div className="stat-label">Loop</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={HistoryIcon} size={20} strokeWidth={1.8} /><div className="stat-value stat-value-sm">{lastAgentCycle ?? "—"}</div><div className="stat-label">Last cycle</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={RefreshIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{agentActivity.filter((a) => a.tool === "analyze_stock").length}</div><div className="stat-label">Cycles</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={TargetIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{agentPick ? `${agentPickKind} ${agentPick}` : "—"}</div><div className="stat-label">Pick</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={TradeUpIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{agentTrades.length}</div><div className="stat-label">Trades</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={WrenchIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{agentActivity.length}</div><div className="stat-label">Tool calls</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={CpuIcon} size={20} strokeWidth={1.8} /><div className="stat-value">0</div><div className="stat-label">Tokens / cycle</div></div>
              </div>
              {tokens && Object.keys(tokens.byTool).length > 0 && (
                <div className="stat-chips">
                  {Object.entries(tokens.byTool).sort((a, b) => b[1].calls - a[1].calls).map(([tool, v]) => (
                    <span key={tool} className="stat-chip"><HugeiconsIcon icon={TOOL_ICONS[tool] ?? WrenchIcon} size={14} strokeWidth={1.8} />{tool} ×{v.calls}</span>
                  ))}
                </div>
              )}
            </Card>

            {/* Wallet & Portfolio — ONE box now. They are the same $1,000
                book: the wallet balance is the portfolio cash, invested is
                what the agent actually bought with it. */}
            <Card>
              <CardHeader>
                <CardTitle>Wallet &amp; Portfolio</CardTitle>
                {wallet ? (wallet.verification.ok ? <Badge variant="success"><HugeiconsIcon icon={CheckmarkBadge01Icon} size={13} strokeWidth={2} /> VERIFIED</Badge> : <Badge variant="danger">✗ BROKEN</Badge>) : <Badge>…</Badge>}
              </CardHeader>
              <div className="big mono" style={{ fontSize: 28 }}>{portfolio ? usd(portfolio.totalValue) : "…"}</div>
              {/* 70/30 split — two books inside the one $1,000 wallet. */}
              <div className="book-split">
                <div className="book-row"><span className="pill pill-muted">SHORT 70%</span><span className="mono">Cash {usd(bookCash("short"))} • Invested {usd(bookInvested("short"))}</span></div>
                <div className="book-row"><span className="pill pill-long">LONG 30%</span><span className="mono">Cash {usd(bookCash("long"))} • Invested {usd(bookInvested("long"))}</span></div>
              </div>
              <div className="stat-grid">
                <div className="stat-tile"><HugeiconsIcon icon={Cash01Icon} size={20} strokeWidth={1.8} /><div className="stat-value">{portfolio ? usd(portfolio.cash) : "…"}</div><div className="stat-label">Cash</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={LayersIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{portfolio ? usd(portfolio.investedUsd) : "…"}</div><div className="stat-label">Invested</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={portfolio && portfolio.totalPnlUsd >= 0 ? TrendingUpIcon : TrendingDownIcon} size={20} strokeWidth={1.8} /><div className={`stat-value ${portfolio && portfolio.totalPnlUsd >= 0 ? "pos" : "neg"}`}>{portfolio ? `${portfolio.totalPnlUsd >= 0 ? "+" : ""}${usd(portfolio.totalPnlUsd)}` : "…"}</div><div className="stat-label">P&amp;L</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={GaugeIcon} size={20} strokeWidth={1.8} /><div className={`stat-value ${portfolio && portfolio.dayPnlUsd >= 0 ? "pos" : "neg"}`}>{portfolio ? `${portfolio.dayPnlUsd >= 0 ? "+" : ""}${usd(portfolio.dayPnlUsd)}` : "…"}</div><div className="stat-label">Day P&amp;L</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={ReceiptIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{portfolio ? usd(portfolio.realisedUsd) : "…"}</div><div className="stat-label">Realised</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={GaugeIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{portfolio ? usd(portfolio.unrealisedUsd) : "…"}</div><div className="stat-label">Unrealised</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={HistoryIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{wallet ? usd(wallet.startingBalance) : "…"}</div><div className="stat-label">Started</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={ArrowDownLeft} size={20} strokeWidth={1.8} /><div className="stat-value pos">{wallet ? `+${usd(wallet.totals.totalIn)}` : "…"}</div><div className="stat-label">In</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={ArrowUpRight} size={20} strokeWidth={1.8} /><div className="stat-value neg">{wallet ? `−${usd(wallet.totals.totalOut)}` : "…"}</div><div className="stat-label">Out</div></div>
                <div className="stat-tile"><HugeiconsIcon icon={HashIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{wallet ? wallet.entries.length : "…"}</div><div className="stat-label">Entries</div></div>
              </div>
            </Card>

            {/* Universe */}
            <Card>
              <CardHeader>
                <CardTitle>Universe — what the agent trades</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>SHORT: BUY ≥2% dip • SELL ≥3% gain • LONG: trend ≥50, sell +10%</span>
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
            </Card>

            {/* Full trade history */}
            <Card>
              <CardHeader>
                <CardTitle>Trades — what it bought, at what price, when</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>{trades.length} trades • {agentTrades.length} agent</span>
              </CardHeader>
              <div style={{ marginTop: 8 }}>
                {tradesDesc.map((t, i) => (
                  <div key={t.id} className={`trade-row ${i === 0 ? "latest-trade" : ""}`}>
                    <div className="trade-line1">
                      <span><span className={`pill ${t.side === "BUY" ? "pill-buy" : "pill-sell"}`}>{t.side}</span> <span className={`pill ${(t.book ?? "short") === "long" ? "pill-long" : "pill-muted"}`}>{(t.book ?? "short").toUpperCase()}</span> <b>{t.symbol}</b> <span className="mono">{t.qty} @ {fmtPrice(t.price, t.currency)}</span></span>
                      <span className="mono trade-total">{usd(t.totalUsd)}</span>
                    </div>
                    <div className="trade-line2 mono">{fmtTime(t.time)} • <span className="pill pill-muted">{t.status}</span> • {t.tool} • <span className="pill pill-muted">AGENT</span></div>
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
                      <span><b>{h.symbol}</b> <span className={`pill ${(h.book ?? "short") === "long" ? "pill-long" : "pill-muted"}`}>{(h.book ?? "short").toUpperCase()}</span> <span className="mono">{h.qty} × {fmtPrice(h.avgPrice, h.currency)}</span></span>
                      <span className="mono trade-total">{usd(h.marketValueUsd)}</span>
                    </div>
                    <div className="trade-line2 mono">Current {fmtPrice(h.currentPrice, h.currency)} • Unrealised <span className={h.unrealisedUsd >= 0 ? "pos" : "neg"}>{h.unrealisedUsd >= 0 ? "+" : ""}{usd(h.unrealisedUsd)}</span></div>
                  </div>
                ))}
                {(!portfolio || portfolio.holdings.length === 0) && <div className="sub">No open positions yet.</div>}
              </div>
            </Card>
{/* Token usage — lives here in Stats with the other agent stats */}
            <Card>
              <CardHeader>
                <CardTitle>Token usage</CardTitle>
                <span className="hint" style={{ fontSize: 12, color: "var(--foreground-muted)" }}>real agent: {agentTokens.toLocaleString()} tok</span>
              </CardHeader>
              {tokens ? (
                <>
                  <div className="stat-grid">
                    <div className="stat-tile"><HugeiconsIcon icon={CpuIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{tokens.totalTokens.toLocaleString()}</div><div className="stat-label">Tokens</div></div>
                    <div className="stat-tile"><HugeiconsIcon icon={BanknoteIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{usd(tokens.estimatedCostUsd)}</div><div className="stat-label">Cost</div></div>
                    <div className="stat-tile"><HugeiconsIcon icon={ActivityIcon} size={20} strokeWidth={1.8} /><div className="stat-value">{tokens.calls}</div><div className="stat-label">Calls</div></div>
                    <div className="stat-tile"><HugeiconsIcon icon={GaugeIcon} size={20} strokeWidth={1.8} /><div className="stat-value">~{tokens.tokensPerTrade.toLocaleString()}</div><div className="stat-label">Per trade</div></div>
                  </div>
                  <div className="bar"><div style={{ width: `${promptShare}%` }} /></div>
                  <div className="stat-chips">
                    {Object.entries(tokens.byTool).sort((a, b) => b[1].total - a[1].total).map(([tool, v]) => (
                      <span key={tool} className="stat-chip"><HugeiconsIcon icon={TOOL_ICONS[tool] ?? WrenchIcon} size={14} strokeWidth={1.8} />{tool} · {v.total.toLocaleString()}</span>
                    ))}
                    {Object.entries(tokens.byModel).map(([model, v]) => (
                      <span key={model} className="stat-chip"><HugeiconsIcon icon={AiBrainIcon} size={14} strokeWidth={1.8} />{model} · {v.total.toLocaleString()}</span>
                    ))}
                  </div>
                </>
              ) : "Loading…"}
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
                  : <Badge>STALE — Yahoo unreachable, last good price</Badge>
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
          <div className="tf-row" role="tablist" aria-label="Chart timeframe">
            <span className="tf-label">Timeframe</span>
            {TIMEFRAMES.map((tf) => (
              <button key={tf} role="tab" aria-selected={timeframe === tf}
                className={`picker-btn ${timeframe === tf ? "active" : ""}`}
                onClick={() => setTimeframe(tf)}
                title={tf === "1m" ? "1-minute intraday (BTC live; equities fall back to daily closes when the market is closed)" : tf === "5m" ? "5-minute intraday (default)" : tf === "10m" ? "10-minute candles, built from real 5-minute candles" : tf === "1h" ? "Hourly candles, last 5 trading days" : "Daily candles, last 1 year"}>
                {tf}
              </button>
            ))}
          </div>
          <TradingChart price={chartForChart} theme={theme} trades={chartTrades} position={chartHolding} />
          {chartPrice && chartPrice.history && chartPrice.history.length >= 2 && (
            <div className="chart-stats">
              <span>Low <b className="mono">{fmtPrice(Math.min(...(chartForChart?.history ?? chartPrice.history)), chartPrice.currency)}</b></span>
              <span>High <b className="mono">{fmtPrice(Math.max(...(chartForChart?.history ?? chartPrice.history)), chartPrice.currency)}</b></span>
              <span>Prev close <b className="mono">{fmtPrice(chartPrice.prevClose, chartPrice.currency)}</b></span>
              <span>{chartDataLabel}</span>
              {chartTf?.fallbackNote && <span>{chartTf.fallbackNote}</span>}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
