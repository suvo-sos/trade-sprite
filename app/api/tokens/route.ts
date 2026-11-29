import { NextResponse } from "next/server";
import { loadDb, ensureLive, tokenSummary } from "@/lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const db = ensureLive(loadDb());
  return NextResponse.json(tokenSummary(db));
}
