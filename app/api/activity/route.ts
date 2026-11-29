import { NextResponse } from "next/server";
import { loadDb, ensureLive, saveDb, type Activity } from "@/lib/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const db = ensureLive(loadDb());
  const activity = [...db.activity].sort((a, b) => +new Date(b.time) - +new Date(a.time));
  return NextResponse.json({ activity, count: activity.length });
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { tool, summary, model, promptTokens, completionTokens, latencyMs, status } = body ?? {};
    if (typeof tool !== "string" || !tool) return NextResponse.json({ error: "tool is required" }, { status: 400 });
    if (typeof summary !== "string" || !summary) return NextResponse.json({ error: "summary is required" }, { status: 400 });

    const db = loadDb();
    const pt = typeof promptTokens === "number" ? promptTokens : 0;
    const ct = typeof completionTokens === "number" ? completionTokens : 0;
    const entry: Activity = {
      id: `a${Date.now()}`,
      time: new Date().toISOString(),
      tool,
      model: typeof model === "string" && model ? model : "claude-sonnet-4.5 (via OpenRouter)",
      promptTokens: pt,
      completionTokens: ct,
      totalTokens: pt + ct,
      latencyMs: typeof latencyMs === "number" ? latencyMs : 0,
      status: status === "error" ? "error" : "ok",
      summary,
    };
    db.activity.push(entry);
    saveDb(db);
    return NextResponse.json({ activity: entry }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
}
