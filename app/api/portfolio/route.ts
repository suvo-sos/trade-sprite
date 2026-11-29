import { NextResponse } from "next/server";
import { loadDb, ensureLive, computePortfolio } from "@/lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const db = ensureLive(loadDb());
  return NextResponse.json({ ...computePortfolio(db), asOf: new Date().toISOString(), simulated: true });
}
