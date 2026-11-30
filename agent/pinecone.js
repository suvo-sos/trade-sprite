/**
 * Pinecone memory for the Trade Sprite agent — via the Fly Sprites gateway.
 *
 * Pinecone is the agent's MEMORY (a vector database), NOT the trades
 * ledger — the ledger stays in the wallet/db files + the Fly volume.
 * Every trade and every fresh news headline is stored as a vector with
 * metadata; before each decision the agent queries for similar past
 * trades and uses them as advisory context (like the LLM and the news).
 * The rule still decides every trade. Pinecone never blocks a trade.
 *
 * How it works (Fly Sprites connector, first-party Pinecone connector):
 *   The Sprite never holds the Pinecone API key. Calls go through the
 *   Sprites gateway:
 *     https://api.sprites.dev/v1/gateway/pinecone/<connection_id>/<path>
 *   No Authorization header — the gateway identifies the calling Sprite
 *   from Fly.io's request signature and attaches the stored credential.
 *   Discovery: GET https://api.sprites.dev/v1/gateway/list returns the
 *   connected providers with their gateway_base_url.
 *   Paths used (VERIFIED live from inside the Sprite, 2026-11-30 —
 *   the gateway forwards path-for-path to the Pinecone data plane,
 *   so the shapes mix: query is at the index root, the rest under
 *   /vectors/ — that is Pinecone's own API layout):
 *     POST /embed                                  hosted embeddings (llama-text-embed-v2)
 *     POST /indexes/<name>/vectors/upsert         store vectors
 *     POST /indexes/<name>/query                  similar-vector search
 *     GET  /indexes/<name>/vectors/fetch?ids=...  read a vector back (for outcome updates)
 *     POST /indexes/<name>/vectors/delete         delete vectors by id
 *     POST /rerank                                bge-reranker-v2-m3 (optional, OFF by default)
 *   NOTE: the first version of this file used /indexes/<name>/upsert
 *   and /fetch without /vectors/ — the gateway rejected them
 *   (403 "endpoint is not supported", 404 "could not resolve the
 *   upstream resource"). Fixed 2026-11-30. /indexes/<name>/vectors/query
 *   is NOT supported (403) — query stays at /indexes/<name>/query.
 *   Rerank takes query as a plain string, not { text } (422 otherwise).
 *   Upsert-to-query freshness: a just-upserted vector may take a few
 *   seconds to appear in query results — that is normal, not an error.
 *   Index creation via the connector (POST /indexes) now works, but the
 *   index is created by the user in the Pinecone console — the agent
 *   never creates or deletes indexes.
 *
 * Index: trade-sprite-memory, serverless, 1024 dimensions (llama-text-embed-v2),
 * metric cosine, namespace "trade-sprite".
 *
 * Env:
 *   PINECONE_GATEWAY_URL  full gateway base, e.g.
 *                         https://api.sprites.dev/v1/gateway/pinecone/<connection_id>
 *   PINECONE_CONNECTION_ID  alternative: just the connection id, the base
 *                         URL is built from it
 *   PINECONE_INDEX        default trade-sprite-memory
 *   PINECONE_NAMESPACE    default trade-sprite
 *   PINECONE_EMBED_MODEL  default llama-text-embed-v2 (1024 dims)
 *   PINECONE_RERANK       default 0 — set to 1 to rerank recall hits
 *                         (Starter plan: 500 reranks/month, so off by default)
 *
 * Degradation contract — this module NEVER throws and NEVER blocks a
 * cycle: no env vars = OFF (logged once at startup); any gateway failure
 * = that call returns null and the agent continues rule-only. Failures
 * are logged once per operation so the log is not spammed every 60s.
 */

const GATEWAY_BASE = (process.env.PINECONE_GATEWAY_URL || "").replace(/\/$/, "") ||
  (process.env.PINECONE_CONNECTION_ID
    ? `https://api.sprites.dev/v1/gateway/pinecone/${process.env.PINECONE_CONNECTION_ID}`
    : "");

export const INDEX = process.env.PINECONE_INDEX || "trade-sprite-memory";
export const NAMESPACE = process.env.PINECONE_NAMESPACE || "trade-sprite";
export const EMBED_MODEL = process.env.PINECONE_EMBED_MODEL || "llama-text-embed-v2";
export const EMBED_DIMS = 1024; // llama-text-embed-v2 — the index must match
export const RERANK_MODEL = "bge-reranker-v2-m3";
export const RERANK_ON = process.env.PINECONE_RERANK === "1";

export const enabled = Boolean(GATEWAY_BASE);

// Short, safe identifier for logs (connection id prefix only — never the
// full gateway URL, which is not a secret by itself but stays out of logs).
function gatewayLabel() {
  if (!GATEWAY_BASE) return "none";
  const tail = GATEWAY_BASE.split("/").pop() || "";
  return tail.length > 8 ? `${tail.slice(0, 4)}…${tail.slice(-4)}` : tail || "set";
}

export function statusLine() {
  if (!enabled) {
    return "OFF — no PINECONE_GATEWAY_URL or PINECONE_CONNECTION_ID set (rule-only, memory disabled)";
  }
  return `ON — index ${INDEX} (${EMBED_DIMS} dims, cosine, ns ${NAMESPACE}), gateway ${gatewayLabel()}, embed ${EMBED_MODEL}, rerank ${RERANK_ON ? "on" : "off"}`;
}

// Log a failure once per operation key, then stay quiet.
const warned = new Set();
function logOnce(key, msg) {
  if (warned.has(key)) return;
  warned.add(key);
  console.log(`[pinecone] ${msg} (further failures of this kind will not be logged)`);
}

async function gateway(path, body) {
  const res = await fetch(`${GATEWAY_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`gateway ${path} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

// GET through the gateway (Pinecone's fetch is a GET endpoint).
async function gatewayGet(path) {
  const res = await fetch(`${GATEWAY_BASE}${path}`, {
    method: "GET",
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`gateway ${path} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

// Embed one or more texts with Pinecone's hosted model. Returns an array
// of number[] in input order, or null on any failure.
export async function embed(texts, inputType = "passage") {
  if (!enabled) return null;
  const list = (Array.isArray(texts) ? texts : [texts]).filter(Boolean);
  if (!list.length) return null;
  try {
    const data = await gateway("/embed", {
      model: EMBED_MODEL,
      inputs: list.map((text) => ({ text })),
      parameters: { input_type: inputType, truncate: "END" },
    });
    const vectors = (data?.data || []).map((d) => d.values).filter((v) => Array.isArray(v) && v.length === EMBED_DIMS);
    if (vectors.length !== list.length) {
      logOnce("embed-dim", `embed returned ${vectors.length}/${list.length} usable ${EMBED_DIMS}-dim vectors — memory degraded`);
      return vectors.length ? vectors : null;
    }
    return vectors;
  } catch (err) {
    logOnce("embed", `embed failed (${err.message}) — memory degraded`);
    return null;
  }
}

function hashId(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = ((h * 31) + str.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

// Upsert one batch of vectors. Each record: { id, values, metadata }.
// Metadata must be flat primitives only (Pinecone rejects nulls, so they
// are stripped here). Returns true/false, never throws.
export async function upsert(records) {
  if (!enabled) return false;
  const vectors = (records || []).filter((r) => r && r.id && Array.isArray(r.values)).map((r) => {
    const metadata = {};
    for (const [k, v] of Object.entries(r.metadata || {})) {
      if (v !== null && v !== undefined && (typeof v === "string" || typeof v === "number" || typeof v === "boolean")) metadata[k] = v;
    }
    return { id: r.id, values: r.values, metadata };
  });
  if (!vectors.length) return false;
  try {
    await gateway(`/indexes/${INDEX}/vectors/upsert`, { vectors, namespace: NAMESPACE });
    return true;
  } catch (err) {
    logOnce("upsert", `upsert failed (${err.message}) — memory write skipped`);
    return false;
  }
}

// Recall: embed the query text, then search the index. `filter` is a
// Pinecone metadata filter, e.g. { symbol: { $eq: "AAPL" } }.
// Returns [{ id, score, metadata, text }] (text = the stored snippet),
// or [] when Pinecone is off or the call fails.
export async function recall(queryText, { topK = 3, filter = null } = {}) {
  if (!enabled) return [];
  const vectors = await embed([queryText], "query");
  if (!vectors || !vectors.length) return [];
  try {
    const body = { vector: vectors[0], topK, includeMetadata: true, includeValues: false, namespace: NAMESPACE };
    if (filter) body.filter = filter;
    const data = await gateway(`/indexes/${INDEX}/query`, body);
    let matches = (data?.matches || []).map((m) => ({
      id: m.id,
      score: typeof m.score === "number" ? m.score : 0,
      metadata: m.metadata || {},
      text: (m.metadata && (m.metadata.text || m.metadata.title)) || "",
    }));
    if (RERANK_ON && matches.length > 1) {
      try {
        const ranked = await gateway("/rerank", {
          model: RERANK_MODEL,
          query: queryText,
          documents: matches.map((m) => ({ id: m.id, text: m.text || m.id })),
          top_n: Math.min(matches.length, topK),
          return_documents: true,
        });
        const order = new Map((ranked?.data || []).map((d) => [d.document?.id || d.index, d.score]));
        matches = matches
          .map((m) => ({ ...m, score: order.has(m.id) ? order.get(m.id) : m.score }))
          .sort((a, b) => b.score - a.score);
      } catch (err) {
        logOnce("rerank", `rerank failed (${err.message}) — using raw query order`);
      }
    }
    return matches;
  } catch (err) {
    logOnce("query", `query failed (${err.message}) — recall skipped this cycle`);
    return [];
  }
}

// One-line summary of recall hits for the cycle log / activity entry /
// LLM prompt, e.g. "memory: 3 similar trades, best AAPL +4.1%".
export function recallSummary(matches) {
  if (!matches || !matches.length) return "";
  const trades = matches.filter((m) => m.metadata?.type === "trade");
  const best = trades
    .filter((m) => typeof m.metadata?.realisedPct === "number")
    .sort((a, b) => b.metadata.realisedPct - a.metadata.realisedPct)[0];
  const bestBit = best
    ? `, best ${best.metadata.symbol} ${best.metadata.realisedPct >= 0 ? "+" : ""}${best.metadata.realisedPct.toFixed(1)}%`
    : "";
  return `memory: ${matches.length} similar ${matches.length === 1 ? "record" : "records"} (${trades.length} past trades${bestBit})`;
}

// ---------------------------------------------------------------------------
// What gets remembered
// ---------------------------------------------------------------------------

export function tradeText(trade, reason) {
  return `${trade.side} ${trade.qty} ${trade.symbol} @ $${trade.price} (${trade.book || "short"} book, $${trade.totalUsd}) — ${reason || ""}`.slice(0, 1000);
}

// Remember a posted trade. Fire-and-forget from the cycle: awaited by the
// caller but never throws, never blocks the trade itself.
export async function rememberTrade(trade, { reason = "", stop = null, target = null } = {}) {
  if (!enabled) return false;
  const vectors = await embed([tradeText(trade, reason)]);
  if (!vectors) return false;
  const metadata = {
    type: "trade",
    text: tradeText(trade, reason),
    symbol: trade.symbol,
    side: trade.side,
    book: trade.book || "short",
    qty: trade.qty,
    price: trade.price,
    totalUsd: trade.totalUsd,
    time: trade.time || new Date().toISOString(),
    status: "open",
  };
  if (typeof stop === "number") metadata.stop = stop;
  if (typeof target === "number") metadata.target = target;
  const ok = await upsert([{ id: `trade-${trade.id}`, values: vectors[0], metadata }]);
  if (ok) console.log(`[pinecone] remembered trade ${trade.id} (${trade.side} ${trade.symbol})`);
  return ok;
}

// Remember the day's fresh headlines (top headline per symbol, batched:
// one embed call + one upsert call for the whole batch).
export async function rememberNews(items) {
  if (!enabled) return false;
  const list = (items || []).filter((n) => n && n.title);
  if (!list.length) return false;
  const texts = list.map((n) => `${n.symbol}: ${n.title}${n.snippet ? ` — ${n.snippet}` : ""}`.slice(0, 1000));
  const vectors = await embed(texts);
  if (!vectors) return false;
  const records = list.map((n, i) => ({
    id: `news-${n.symbol}-${hashId(n.title + (n.date || ""))}`,
    values: vectors[i],
    metadata: {
      type: "news",
      text: texts[i],
      symbol: n.symbol,
      title: n.title.slice(0, 300),
      time: new Date().toISOString(),
    },
  })).filter((r, i) => vectors[i]);
  const ok = await upsert(records);
  if (ok) console.log(`[pinecone] remembered ${records.length} news headline(s)`);
  return ok;
}

// When a position closes, update its trade vector with the realised
// outcome so the memory learns what worked: fetch the vector back,
// re-upsert it with status closed + realised P&L. Best-effort.
export async function updateTradeOutcome(tradeId, realisedUsd, exitKind) {
  if (!enabled || !tradeId) return false;
  try {
    const data = await gatewayGet(`/indexes/${INDEX}/vectors/fetch?ids=${encodeURIComponent(`trade-${tradeId}`)}&namespace=${encodeURIComponent(NAMESPACE)}`);
    const vec = data?.vectors?.[`trade-${tradeId}`];
    if (!vec || !Array.isArray(vec.values)) {
      logOnce("fetch", `outcome update: trade ${tradeId} not found in Pinecone — skipping`);
      return false;
    }
    const entry = (vec.metadata?.price && vec.metadata?.qty) ? vec.metadata : {};
    const costUsd = (entry.price || 0) * (entry.qty || 0);
    const metadata = { ...vec.metadata, status: "closed", exitKind: exitKind || "sell", realisedUsd: +realisedUsd.toFixed(2) };
    if (costUsd > 0) metadata.realisedPct = +((realisedUsd / costUsd) * 100).toFixed(2);
    const ok = await upsert([{ id: `trade-${tradeId}`, values: vec.values, metadata }]);
    if (ok) console.log(`[pinecone] trade ${tradeId} closed in memory (${exitKind}, realised $${realisedUsd.toFixed(2)})`);
    return ok;
  } catch (err) {
    logOnce("fetch", `outcome update failed (${err.message}) — memory keeps the open record`);
    return false;
  }
}
