import { NextResponse } from "next/server";
import { loadWallet, verifyWallet, walletTotals } from "@/lib/wallet";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/wallet — wallet + full ledger + verification result.
// The wallet is a SEPARATE book from the old $100k portfolio in /api/portfolio:
// seed trades predate the wallet and are NOT in this ledger.
export async function GET() {
  const wallet = loadWallet();
  return NextResponse.json({
    ...wallet,
    verification: verifyWallet(wallet),
    totals: walletTotals(wallet),
  });
}
