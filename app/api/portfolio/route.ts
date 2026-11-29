import { NextResponse } from "next/server";
import { loadDb, ensureLive, computePortfolio } from "@/lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const db = ensureLive(loadDb());
  return NextResponse.json({
    ...computePortfolio(db),
    asOf: new Date().toISOString(),
    priceSource: "yahoo-finance (real closes; BTC live, US Friday 27 Nov close replay)",
  });
}
