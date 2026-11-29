import { NextResponse } from "next/server";
import { loadWallet, appendWalletEntry, verifyWallet } from "@/lib/wallet";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/wallet/entry — append ONE ledger entry for a MANUAL / SYSTEM
// adjustment only. Agent trades must NOT use this endpoint: POST /api/trades
// books the wallet entry atomically with the trade, and a second entry here
// would double-book the same money. A request with source "agent" is
// rejected for exactly that reason.
// Server-side only: the caller supplies the money facts; balanceAfter and
// hash are computed here and never trusted from the client.
//
// Body: { type: "CREDIT"|"DEBIT", amount, symbol, side: "BUY"|"SELL",
//         qty, price, total, tradeId, reason?, source? ("system" | "seed") }
// DEBIT must be a BUY, CREDIT must be a SELL, total must equal amount,
// tradeId is required, and a DEBIT may never take the balance negative.
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { type, amount, symbol, side, qty, price, total, tradeId, reason, source } = body ?? {};
    if (type !== "CREDIT" && type !== "DEBIT") {
      return NextResponse.json({ error: "type must be CREDIT or DEBIT" }, { status: 400 });
    }
    if (typeof symbol !== "string" || !symbol) {
      return NextResponse.json({ error: "symbol is required" }, { status: 400 });
    }
    if (side !== "BUY" && side !== "SELL") {
      return NextResponse.json({ error: "side must be BUY or SELL" }, { status: 400 });
    }
    if (typeof qty !== "number" || qty <= 0) {
      return NextResponse.json({ error: "qty must be a positive number" }, { status: 400 });
    }
    if (typeof price !== "number" || price <= 0) {
      return NextResponse.json({ error: "price must be a positive number" }, { status: 400 });
    }
    if (source === "agent") {
      return NextResponse.json(
        { error: "agent trades are booked atomically by POST /api/trades — do not post them here or the money will be double-booked" },
        { status: 400 },
      );
    }

    const wallet = loadWallet();
    try {
      const entry = appendWalletEntry(wallet, {
        type,
        amount,
        symbol,
        side,
        qty,
        price,
        total,
        tradeId,
        reason: typeof reason === "string" && reason ? reason : `${side} ${qty} ${symbol}`,
        source: source === "seed" ? "seed" : "system",
      });
      return NextResponse.json({ entry, verification: verifyWallet(wallet) }, { status: 201 });
    } catch (err) {
      return NextResponse.json({ error: String((err as Error).message || err) }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
}
