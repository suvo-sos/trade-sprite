# Pinecone memory: setup

Pinecone is the agent's MEMORY (vector search over past trades and news),
not the trades ledger. The wallet and trades still live in the dashboard
files + Fly volume. The agent works fine without Pinecone (rule-only);
with it on, each cycle recalls similar past trades before deciding.

## What to do (about 10 minutes)

1. Create a free Pinecone account at pinecone.io and make an API key
   (free Starter plan is enough for this agent).
2. Create the index in the Pinecone console (do this by hand: the
   connector cannot delete indexes, and console creation is the
   reliable route):
   - Name: `trade-sprite-memory`
   - Type: Serverless
   - Dimension: `1024`
   - Metric: `cosine`
   - Cloud/region: any (aws us-east-1 is fine)
   The dimension must be 1024 because the agent embeds with Pinecone's
   hosted model `llama-text-embed-v2` (1024 dims). Do not use 384 or 1536.
3. In the Fly.io dashboard, open org `suvo-935`, then Sprites >
   Connectors > Add connection > Pinecone. Paste the API key from step 1.
4. On the connector detail page, grant access to the agent Sprite:
   set Name Prefix to `trade-sprite-agent` (or Allow all sprites).
   Without a policy the connector refuses every Sprite (deny by default).
   The connector detail page shows the gateway URL. Copy it.
5. Set the env vars in the Sprite and restart the agent:
   `sprite exec -s trade-sprite-agent -- bash -c 'cd ~/trade-sprite && git pull && PINECONE_GATEWAY_URL=https://api.sprites.dev/v1/gateway/pinecone/<connection_id> DASHBOARD_URL=https://trade-sprite.fly.dev nohup node agent/index.js >> /home/sprite/agent.log 2>&1 & disown'`
   Replace `<connection_id>` with the id from the gateway URL in step 4.
   (Set the vars on the long-running process, not just in the shell.)
   Optional vars: `PINECONE_INDEX` (default trade-sprite-memory),
   `PINECONE_NAMESPACE` (default trade-sprite),
   `PINECONE_RERANK=1` (off by default; Starter plan allows 500
   reranks a month, so leave it off unless recall looks noisy).

## How to tell it is on

The agent startup log prints:
`Pinecone memory: ON - index trade-sprite-memory (1024 dims, cosine,
ns trade-sprite), gateway <id-prefix>, embed llama-text-embed-v2`
and each cycle with a recall hit logs `memory <SYM>: memory: N similar
records (...)`. The analyze_stock activity entry gains a `memory: ...`
field. The key never appears in the Sprite, the logs, or the repo.

## If it is off

Startup prints `Pinecone memory: OFF - no PINECONE_GATEWAY_URL or
PINECONE_CONNECTION_ID set`. The agent keeps trading rule-only.
A failed gateway call logs one `[pinecone] ... failed` line and the
cycle continues. Common causes: no access policy on the connector
(403), wrong index name, or an index dimension other than 1024.
