import { NextResponse } from "next/server";
import { loadDb, ensureLive, priceUsd } from "@/lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const db = ensureLive(loadDb());
  const prices = db.prices.map((p) => ({
    ...p,
    priceUsd: +priceUsd(p).toFixed(2),
    changePct: +(((p.price - p.prevClose) / p.prevClose) * 100).toFixed(2),
  }));
  return NextResponse.json({ prices, asOf: new Date().toISOString(), simulated: true, note: "Simulated prices for the hackathon demo — not live market data." });
}
