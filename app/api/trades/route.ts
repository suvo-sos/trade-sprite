import { NextResponse } from "next/server";
import { loadDb, ensureLive, saveDb, FX_INR, type Trade } from "@/lib/store";
import { loadWallet, appendWalletEntry, saveWallet, type WalletEntry } from "@/lib/wallet";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const db = ensureLive(loadDb());
  const trades = [...db.trades].sort((a, b) => +new Date(b.time) - +new Date(a.time));
  return NextResponse.json({ trades, count: trades.length });
}

// ---------------------------------------------------------------------------
// The wallet is the ENFORCER, not just a record book.
//
// POST /api/trades is the ONLY way an agent trade is recorded, and it
// enforces, server-side, before anything is written:
//
//   BUY:  trade total (qty × price, USD) must be <= wallet.balance.
//         Otherwise HTTP 402 { error: "insufficient wallet balance",
//         walletBalance, attemptedTotal } — no trade, no ledger entry,
//         no holdings change. The agent cannot invent money: if the
//         wallet has $300 and the agent tries to trade $3,000, it is
//         blocked here, whatever the agent's own cash check said.
//   SELL: the agent must actually hold >= qty of the symbol (holdings
//         computed from db.json trades). Otherwise HTTP 400
//         { error: "insufficient holdings", ... }.
//
// Atomicity: the wallet DEBIT/CREDIT and the trade record are written in
// ONE server step, serialised by an in-process mutex (tradeLock), so two
// concurrent calls cannot double-spend the same balance — the second one
// sees the already-debited balance and is rejected. If the trade write
// fails after the wallet entry was appended, the entry is rolled back
// (removed, balance restored) and a 500 is returned, so a debit never
// exists without its trade. Note the honest limit: this is a single
// file-backed process — true cross-instance atomicity would need a real
// database; a crash between the two file writes is the remaining window,
// narrowed to one synchronous step plus the rollback above.
// ---------------------------------------------------------------------------

// Serialises trade POSTs in this process so check + debit + write cannot
// interleave with another trade's check + debit + write.
let tradeLock: Promise<unknown> = Promise.resolve();

function holdingsQty(db: ReturnType<typeof loadDb>): Map<string, number> {
  const pos = new Map<string, number>();
  for (const t of db.trades) {
    pos.set(t.symbol, (pos.get(t.symbol) ?? 0) + (t.side === "BUY" ? t.qty : -t.qty));
  }
  return pos;
}

async function handlePost(req: Request) {
  try {
    const body = await req.json();
    const { symbol, side, qty, price, reason, tool, model, promptTokens, completionTokens, latencyMs } = body ?? {};
    // Which book the trade belongs to: "short" (70%, $700) or "long" (30%, $300). Defaults to "short" for old callers.
    const book: "short" | "long" = body?.book === "long" ? "long" : "short";
    if (typeof symbol !== "string" || !symbol) return NextResponse.json({ error: "symbol is required" }, { status: 400 });
    if (side !== "BUY" && side !== "SELL") return NextResponse.json({ error: "side must be BUY or SELL" }, { status: 400 });
    if (typeof qty !== "number" || qty <= 0) return NextResponse.json({ error: "qty must be a positive number" }, { status: 400 });
    if (typeof price !== "number" || price <= 0) return NextResponse.json({ error: "price must be a positive number" }, { status: 400 });

    const db = loadDb();
    const wallet = loadWallet();
    const known = db.prices.find((p) => p.symbol === symbol);
    const currency = known ? known.currency : symbol.endsWith(".NS") ? "INR" : "USD";
    const fx = currency === "INR" ? FX_INR : 1;
    const totalUsd = +((qty * price) / fx).toFixed(2);

    // --- ENFORCEMENT (before anything is written) ---
    if (side === "BUY" && totalUsd > wallet.balance) {
      return NextResponse.json(
        {
          error: "insufficient wallet balance",
          walletBalance: wallet.balance,
          attemptedTotal: totalUsd,
          symbol,
          side,
        },
        { status: 402 },
      );
    }
    if (side === "SELL") {
      const held = holdingsQty(db).get(symbol) ?? 0;
      if (qty > held) {
        return NextResponse.json(
          {
            error: "insufficient holdings",
            symbol,
            side,
            heldQty: held,
            attemptedQty: qty,
          },
          { status: 400 },
        );
      }
    }

    const tr: Trade = {
      id: `t${Date.now()}`,
      time: new Date().toISOString(),
      symbol,
      side,
      qty,
      price,
      currency,
      fx,
      totalUsd,
      reason: typeof reason === "string" && reason ? reason : "Agent decision",
      status: "FILLED",
      tool: typeof tool === "string" && tool ? tool : "execute_paper_trade",
      book,
    };

    // --- ATOMIC STEP: wallet entry + trade record, together ---
    // The wallet entry is appended FIRST (it re-validates the balance and
    // computes balanceAfter + hash server-side). If the trade write then
    // fails, the entry is rolled back so no debit exists without a trade.
    let walletEntry: WalletEntry;
    try {
      walletEntry = appendWalletEntry(wallet, {
        type: side === "BUY" ? "DEBIT" : "CREDIT",
        amount: totalUsd,
        symbol,
        side,
        qty,
        price,
        total: totalUsd,
        tradeId: tr.id,
        reason: tr.reason,
        source: "agent",
      });
    } catch (err) {
      return NextResponse.json({ error: String((err as Error).message || err) }, { status: 400 });
    }

    try {
      db.trades.push(tr);
      // TOKEN HONESTY: this auto-appended activity entry records the
      // trade's REAL source. The rule-based agent makes no LLM call, so
      // unless the caller reports real LLM usage (model + token counts
      // from an actual run), the entry is "rule-based (no LLM)" with
      // 0 tokens — never a fabricated "claude-sonnet-4.5 / 390 tokens".
      // A caller that did run an LLM passes its model and the usage the
      // API actually returned, and those numbers are recorded as given.
      const pt = typeof promptTokens === "number" && promptTokens >= 0 ? Math.floor(promptTokens) : 0;
      const ct = typeof completionTokens === "number" && completionTokens >= 0 ? Math.floor(completionTokens) : 0;
      const hasRealLlmUsage = typeof model === "string" && model.trim() !== "" && pt + ct > 0;
      db.activity.push({
        id: `a${Date.now()}x`,
        time: tr.time,
        tool: "execute_paper_trade",
        model: hasRealLlmUsage ? model.trim() : "rule-based (no LLM)",
        promptTokens: hasRealLlmUsage ? pt : 0,
        completionTokens: hasRealLlmUsage ? ct : 0,
        totalTokens: hasRealLlmUsage ? pt + ct : 0,
        latencyMs: typeof latencyMs === "number" && latencyMs >= 0 ? Math.floor(latencyMs) : 0,
        status: "ok",
        summary: `${side} ${qty} ${symbol} @ ${currency === "INR" ? "₹" : "$"}${price} — $${tr.totalUsd.toFixed(2)} (paper)`,
      });
      saveDb(db);
    } catch (err) {
      // Roll back the wallet entry: remove it, restore the balance.
      wallet.entries.pop();
      wallet.balance = wallet.entries[wallet.entries.length - 1]?.balanceAfter ?? wallet.startingBalance;
      wallet.updatedAt = new Date().toISOString();
      try {
        saveWallet(wallet);
      } catch {
        // Best effort — the error below still reports the failure.
      }
      return NextResponse.json(
        { error: `trade could not be recorded; wallet entry rolled back: ${String((err as Error).message || err)}` },
        { status: 500 },
      );
    }

    return NextResponse.json({ trade: tr, walletEntry }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
}

export async function POST(req: Request) {
  const task = tradeLock.then(() => handlePost(req));
  // Keep the chain alive even if this call fails.
  tradeLock = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}
