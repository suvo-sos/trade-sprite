import { NextResponse } from "next/server";
import { loadDb, ensureLive, saveDb, FX_INR, type Trade } from "@/lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const db = ensureLive(loadDb());
  const trades = [...db.trades].sort((a, b) => +new Date(b.time) - +new Date(a.time));
  return NextResponse.json({ trades, count: trades.length, simulated: true });
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { symbol, side, qty, price, reason, tool } = body ?? {};
    if (typeof symbol !== "string" || !symbol) return NextResponse.json({ error: "symbol is required" }, { status: 400 });
    if (side !== "BUY" && side !== "SELL") return NextResponse.json({ error: "side must be BUY or SELL" }, { status: 400 });
    if (typeof qty !== "number" || qty <= 0) return NextResponse.json({ error: "qty must be a positive number" }, { status: 400 });
    if (typeof price !== "number" || price <= 0) return NextResponse.json({ error: "price must be a positive number" }, { status: 400 });

    const db = loadDb();
    const known = db.prices.find((p) => p.symbol === symbol);
    const currency = known ? known.currency : symbol.endsWith(".NS") ? "INR" : "USD";
    const fx = currency === "INR" ? FX_INR : 1;
    const tr: Trade = {
      id: `t${Date.now()}`,
      time: new Date().toISOString(),
      symbol,
      side,
      qty,
      price,
      currency,
      fx,
      totalUsd: +((qty * price) / fx).toFixed(2),
      reason: typeof reason === "string" && reason ? reason : "Agent decision",
      status: "FILLED",
      tool: typeof tool === "string" && tool ? tool : "execute_paper_trade",
    };
    db.trades.push(tr);
    db.activity.push({
      id: `a${Date.now()}x`,
      time: tr.time,
      tool: "execute_paper_trade",
      model: "claude-sonnet-4.5 (via OpenRouter)",
      promptTokens: 280,
      completionTokens: 110,
      totalTokens: 390,
      latencyMs: 300,
      status: "ok",
      summary: `${side} ${qty} ${symbol} @ ${currency === "INR" ? "₹" : "$"}${price} — $${tr.totalUsd.toFixed(2)} (paper)`,
    });
    saveDb(db);
    return NextResponse.json({ trade: tr }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
}
