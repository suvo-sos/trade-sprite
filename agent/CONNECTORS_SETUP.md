# Sprites connectors: setup

The agent talks to OpenRouter, Firecrawl and Pinecone through the Fly
Sprites gateway. No API key ever enters the Sprite: the key lives in
the Fly org, the gateway attaches it, and the agent only knows the
gateway URL. The agent works fine with all three off (rule-only, 0
tokens, no news, no memory). Gateway wins over a direct key when both
are set; with neither set the feature is off.

Base shape for every connector:
`https://api.sprites.dev/v1/gateway/<provider>/<connection_id>`
The connector detail page in the dashboard shows the exact URL.
Copy it from there, do not build it by hand.

## 1. OpenRouter (the LLM, advisory only)

What it does: the LLM analysis step, only when the rule has a real
trade candidate. Free router `openrouter/free` first, then Flint,
Gemma 4 31B, Gemma 4 26B, LFM 3 1.7B (all `:free`).

Steps:
1. In the Fly.io dashboard, open org `suvo-935`, then Sprites >
   Connectors > Add connection > OpenRouter.
2. Pick one:
   - Managed (easiest): one click, no key, no OpenRouter account.
     Usage bills to the Sprites plan.
   - BYOK: paste your own OpenRouter API key.
3. On the connector detail page, grant access to the agent Sprite:
   set Name Prefix to `trade-sprite-agent` (or Allow all sprites).
   Without a policy the connector refuses every Sprite (deny by
   default). Copy the gateway URL.
4. Set the env var in the Sprite (step 4 below) and restart.

Env var: `OPENROUTER_GATEWAY_URL=https://api.sprites.dev/v1/gateway/openrouter/<connection_id>`
(or just `OPENROUTER_CONNECTION_ID=<connection_id>`).
Call: `<gateway>/v1/chat/completions`, no Authorization header.
Old direct path still works: `OPENROUTER_API_KEY` (gateway wins).

How to tell it is on: startup prints
`LLM analysis: OpenRouter via Sprites gateway (<id-prefix>)`.
A failed call logs `OpenRouter analysis failed via gateway ...` and
the cycle falls back to rule-only, 0 tokens.

## 2. Firecrawl (news, advisory only)

What it does: one search per symbol each cycle (top 3 headlines,
cached 30 min), fed to the log, the Agent chat and the LLM prompt.
The rule still decides every trade.

Steps:
1. Create a free Firecrawl account at firecrawl.dev and make an API
   key (firecrawl.dev/app/api-keys).
2. In the Fly.io dashboard, open org `suvo-935`, then Sprites >
   Connectors > Add connection > Firecrawl. Paste the key.
3. On the connector detail page, grant access to the agent Sprite:
   set Name Prefix to `trade-sprite-agent` (or Allow all sprites).
   Copy the gateway URL.
4. Set the env var in the Sprite (step 4 below) and restart.

Env var: `FIRECRAWL_GATEWAY_URL=https://api.sprites.dev/v1/gateway/firecrawl/<connection_id>`
(or just `FIRECRAWL_CONNECTION_ID=<connection_id>`).
Call: `<gateway>/v2/search`, no Authorization header. Only POST
/v2/scrape, /v2/search, /v2/map and GET /v2/team/credit-usage are
forwarded by the connector (Fly ecosystem page, "Use Sprites with
Firecrawl"); the agent uses /v2/search, the same path as its direct
call. Old direct path still works: `FIRECRAWL_API_KEY` (gateway wins).

How to tell it is on: startup prints
`News: Firecrawl via Sprites gateway (<id-prefix>, 30-min cache per symbol)`
and each cycle logs `news <SYM>: <headline>`. A gateway failure logs
once and news is skipped for that cycle; the cycle never blocks on news.

## 3. Pinecone (agent memory, advisory only)

What it does: every trade and fresh headline is stored as a vector;
before each decision the agent recalls similar past trades. The rule
still decides. Pinecone is NOT the trades ledger (that stays in the
dashboard files + Fly volume).

Steps:
1. Create a free Pinecone account at pinecone.io and make an API key
   (free Starter plan is enough).
2. Create the index in the Pinecone console (by hand: the connector
   cannot delete indexes, console creation is the reliable route):
   - Name: `trade-sprite-memory`
   - Type: Serverless
   - Dimension: `1024`
   - Metric: `cosine`
   - Cloud/region: any (aws us-east-1 is fine)
   The dimension must be 1024 because the agent embeds with Pinecone's
   hosted model `llama-text-embed-v2` (1024 dims). Do not use 384 or 1536.
3. In the Fly.io dashboard, open org `suvo-935`, then Sprites >
   Connectors > Add connection > Pinecone. Paste the API key.
4. On the connector detail page, grant access to the agent Sprite:
   set Name Prefix to `trade-sprite-agent` (or Allow all sprites).
   Copy the gateway URL.
5. Set the env var in the Sprite (step 4 below) and restart.

Env var: `PINECONE_GATEWAY_URL=https://api.sprites.dev/v1/gateway/pinecone/<connection_id>`
(or just `PINECONE_CONNECTION_ID=<connection_id>`).
Calls: `<gateway>/embed`, `/indexes/trade-sprite-memory/upsert`,
`/indexes/trade-sprite-memory/query`, `/indexes/trade-sprite-memory/fetch`,
`/rerank` (off by default; Starter allows 500 reranks a month).
Optional vars: `PINECONE_INDEX` (default trade-sprite-memory),
`PINECONE_NAMESPACE` (default trade-sprite), `PINECONE_RERANK=1`
(off by default).

How to tell it is on: startup prints
`Pinecone memory: ON - index trade-sprite-memory (1024 dims, cosine,
ns trade-sprite), gateway <id-prefix>, embed llama-text-embed-v2`
and each cycle with a recall hit logs `memory <SYM>: memory: N similar
records (...)`. Full detail lives in agent/PINECONE_SETUP.md and
agent/pinecone.js.

## 4. Restart the agent in the Sprite (all three)

One restart switches on every connector whose env var is set:

`sprite exec -s trade-sprite-agent -- bash -c 'cd ~/trade-sprite && git pull && OPENROUTER_GATEWAY_URL=https://api.sprites.dev/v1/gateway/openrouter/<openrouter_id> FIRECRAWL_GATEWAY_URL=https://api.sprites.dev/v1/gateway/firecrawl/<firecrawl_id> PINECONE_GATEWAY_URL=https://api.sprites.dev/v1/gateway/pinecone/<pinecone_id> DASHBOARD_URL=https://trade-sprite.fly.dev nohup node agent/index.js >> /home/sprite/agent.log 2>&1 & disown'`

Replace each `<..._id>` with the connection id from that connector's
gateway URL. Set the vars on the long-running process, not just in the
shell. Leave out any connector that is not set up yet; the agent runs
without it.

## If a connector is off

Startup prints `OFF` for that connector and the agent keeps trading
rule-only. Common causes: no access policy on the connector (403
"connection denies all sprites by default"), wrong connection id in
the env var, or (Pinecone only) an index dimension other than 1024.
Check the startup lines in `/home/sprite/agent.log` first: they show
the route of all three connectors (gateway / direct / off) with only
a short connection-id prefix, never a key or a full URL.
