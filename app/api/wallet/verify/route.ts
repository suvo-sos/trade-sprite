import { NextResponse } from "next/server";
import { loadWallet, verifyWallet } from "@/lib/wallet";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/wallet/verify — recompute the whole hash chain and every
// balanceAfter from scratch. { ok: true } means no entry was edited,
// deleted or inserted after it was written; ok: false names the seq
// where the chain first breaks.
export async function GET() {
  const wallet = loadWallet();
  return NextResponse.json(verifyWallet(wallet));
}
