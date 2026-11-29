// ---------------------------------------------------------------------------
// Persistent data directory — where the live book lives.
//
// Local dev: DATA_DIR unset → ./data (unchanged behaviour).
// Fly: fly.toml sets DATA_DIR=/data, which is a persistent Fly volume
// (trade_sprite_data), so data/db.json and data/wallet.json survive
// deploys and machine restarts. Before this, they lived inside the
// container image and every deploy reseeded the book — wiping the agent's
// live trades (e.g. the first real AAPL trade, 29 Nov 2026, gone 11s
// after it posted). Never point DATA_DIR at the image path on Fly again.
// ---------------------------------------------------------------------------
import path from "path";

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(process.cwd(), "data");
