import fs from "fs";
import path from "path";
import crypto from "crypto";
import { DATA_DIR } from "./dataDir";

// ---------------------------------------------------------------------------
// Virtual wallet book — $1,000 starting balance, tamper-evident ledger.
//
// Every money movement is ONE append-only ledger entry, hash-chained to the
// previous entry. No entry may ever be edited or deleted — only appended.
// If anyone changes an amount, a balance, a time or a trade link anywhere
// in the file, verifyWallet() reports BROKEN at that sequence number,
// because every later hash in the chain no longer matches.
//
// Hash input (exact, do not change — changing it invalidates old entries):
//   prevHash | seq | time | type | amount(2dp) | balanceAfter(2dp)
//            | symbol | qty | price(2dp) | tradeId
// Genesis (seq 1) uses prevHash = "GENESIS".
//
// Honest seed note: the 8 seed trades in data/db.json were made against
// the OLD $100,000 book and predate this wallet. They are NOT rewritten
// as $1,000 trades and are NOT in this ledger. The ledger starts with the
// opening balance below; every trade from the wallet's creation onward
// IS recorded here. The old $100k portfolio and this $1,000 wallet are two
// separate books — the dashboard shows both, never merged into one
// misleading total.
// ---------------------------------------------------------------------------

export const WALLET_ID = "trade-sprite-wallet";
export const WALLET_CURRENCY = "USD";
export const STARTING_BALANCE = 1_000;

export type WalletEntryType = "CREDIT" | "DEBIT";
export type WalletSource = "agent" | "seed" | "system";

export interface WalletEntry {
  id: string; // e.g. "w1", "w2" — same as seq, for readability
  seq: number; // 1, 2, 3 … strictly increasing, no gaps
  time: string; // ISO timestamp
  type: WalletEntryType; // CREDIT adds money, DEBIT removes money
  amount: number; // USD, always > 0, 2dp
  balanceAfter: number; // USD, 2dp — wallet balance right after this entry
  symbol: string | null; // e.g. "BTC-USD", null for the opening balance
  side: "BUY" | "SELL" | null; // null for the opening balance
  qty: number | null;
  price: number | null; // USD per unit
  total: number | null; // USD — equals amount for trade entries
  tradeId: string | null; // links to the trade in /api/trades
  reason: string;
  source: WalletSource;
  prevHash: string; // hash of the previous entry, or "GENESIS" for seq 1
  hash: string; // SHA-256 hex of the canonical string above
}

export interface Wallet {
  id: string;
  currency: "USD";
  startingBalance: number;
  balance: number; // == last entry's balanceAfter
  createdAt: string;
  updatedAt: string;
  entries: WalletEntry[];
}

const WALLET_PATH = path.join(DATA_DIR, "wallet.json");

function round2(n: number): number {
  return +n.toFixed(2);
}

/** Canonical hash input — keep exactly this format. */
export function hashEntryInput(
  prevHash: string,
  seq: number,
  time: string,
  type: WalletEntryType,
  amount: number,
  balanceAfter: number,
  symbol: string | null,
  qty: number | null,
  price: number | null,
  tradeId: string | null,
): string {
  return [
    prevHash,
    String(seq),
    time,
    type,
    amount.toFixed(2),
    balanceAfter.toFixed(2),
    symbol ?? "",
    qty === null ? "" : String(qty),
    price === null ? "" : price.toFixed(2),
    tradeId ?? "",
  ].join("|");
}

export function computeHash(
  prevHash: string,
  seq: number,
  time: string,
  type: WalletEntryType,
  amount: number,
  balanceAfter: number,
  symbol: string | null,
  qty: number | null,
  price: number | null,
  tradeId: string | null,
): string {
  return crypto
    .createHash("sha256")
    .update(
      hashEntryInput(prevHash, seq, time, type, amount, balanceAfter, symbol, qty, price, tradeId),
      "utf-8",
    )
    .digest("hex");
}

function makeEntry(
  prev: WalletEntry | null,
  fields: Omit<WalletEntry, "id" | "seq" | "prevHash" | "hash" | "balanceAfter"> & { balanceAfter: number },
): WalletEntry {
  const seq = prev ? prev.seq + 1 : 1;
  const prevHash = prev ? prev.hash : "GENESIS";
  const hash = computeHash(
    prevHash,
    seq,
    fields.time,
    fields.type,
    fields.amount,
    fields.balanceAfter,
    fields.symbol,
    fields.qty,
    fields.price,
    fields.tradeId,
  );
  return { id: `w${seq}`, seq, prevHash, hash, ...fields };
}

export function seedWallet(): Wallet {
  const now = new Date().toISOString();
  const opening = makeEntry(null, {
    time: now,
    type: "CREDIT",
    amount: STARTING_BALANCE,
    balanceAfter: STARTING_BALANCE,
    symbol: null,
    side: null,
    qty: null,
    price: null,
    total: null,
    tradeId: null,
    reason: "Opening balance — virtual wallet",
    source: "system",
  });
  return {
    id: WALLET_ID,
    currency: WALLET_CURRENCY,
    startingBalance: STARTING_BALANCE,
    balance: STARTING_BALANCE,
    createdAt: now,
    updatedAt: now,
    entries: [opening],
  };
}

export function loadWallet(): Wallet {
  try {
    if (fs.existsSync(WALLET_PATH)) {
      const w = JSON.parse(fs.readFileSync(WALLET_PATH, "utf-8")) as Wallet;
      if (w && w.id === WALLET_ID && Array.isArray(w.entries) && w.entries.length > 0) return w;
    }
  } catch {
    // Corrupt file — fall through to re-seed (the old file is overwritten).
  }
  const w = seedWallet();
  saveWallet(w);
  return w;
}

export function saveWallet(w: Wallet): void {
  fs.mkdirSync(path.dirname(WALLET_PATH), { recursive: true });
  fs.writeFileSync(WALLET_PATH, JSON.stringify(w, null, 2));
}

/**
 * Append a trade entry. Server-side only: the caller supplies the money
 * facts (type/amount/trade link); balanceAfter and hash are computed HERE,
 * never trusted from the caller. Throws on any validation failure, so a
 * bad entry is never written.
 */
export function appendWalletEntry(
  w: Wallet,
  fields: {
    type: WalletEntryType;
    amount: number;
    symbol: string;
    side: "BUY" | "SELL";
    qty: number;
    price: number;
    total: number;
    tradeId: string;
    reason: string;
    source: WalletSource;
    time?: string;
  },
): WalletEntry {
  if (typeof fields.amount !== "number" || !(fields.amount > 0)) {
    throw new Error("amount must be a positive number");
  }
  if (typeof fields.total !== "number" || Math.abs(fields.total - fields.amount) > 0.01) {
    throw new Error("total must equal amount");
  }
  if (!fields.tradeId) throw new Error("tradeId is required — every wallet entry must link to a trade");
  if ((fields.type === "DEBIT" && fields.side !== "BUY") || (fields.type === "CREDIT" && fields.side !== "SELL")) {
    throw new Error("DEBIT must be a BUY and CREDIT must be a SELL");
  }
  const amount = round2(fields.amount);
  const balanceAfter = round2(
    fields.type === "DEBIT" ? w.balance - amount : w.balance + amount,
  );
  if (balanceAfter < 0) throw new Error("insufficient wallet balance — entry would go negative");
  const prev = w.entries[w.entries.length - 1];
  const entry = makeEntry(prev, {
    time: fields.time ?? new Date().toISOString(),
    type: fields.type,
    amount,
    balanceAfter,
    symbol: fields.symbol,
    side: fields.side,
    qty: fields.qty,
    price: fields.price,
    total: round2(fields.total),
    tradeId: fields.tradeId,
    reason: fields.reason || `${fields.side} ${fields.qty} ${fields.symbol}`,
    source: fields.source,
  });
  w.entries.push(entry);
  w.balance = entry.balanceAfter;
  w.updatedAt = entry.time;
  saveWallet(w);
  return entry;
}

// ---------------------------------------------------------------------------
// Verification — recompute the whole chain and every balance from scratch.
// ---------------------------------------------------------------------------

export interface VerifyResult {
  ok: boolean;
  entries: number;
  balance: number;
  startingBalance: number;
  brokenAtSeq: number | null;
  reason: string | null;
}

export function verifyWallet(w: Wallet): VerifyResult {
  const fail = (seq: number | null, reason: string): VerifyResult => ({
    ok: false,
    entries: w.entries.length,
    balance: w.balance,
    startingBalance: w.startingBalance,
    brokenAtSeq: seq,
    reason,
  });

  if (!w.entries.length) return fail(null, "wallet has no entries");
  // The opening entry must BE the starting balance: a CREDIT of exactly
  // startingBalance, seq 1, chained from GENESIS. This is what makes the
  // check work for any starting balance (including a $300 test wallet):
  // you cannot inflate the starting balance without also rewriting the
  // opening entry, which breaks its hash — and rewriting the opening
  // entry breaks every later hash in the chain. The production wallet's
  // starting balance is STARTING_BALANCE ($1,000), enforced when the
  // wallet is created by seedWallet(), not by this verifier.
  const first = w.entries[0];
  if (first.seq !== 1 || first.prevHash !== "GENESIS" || first.type !== "CREDIT") {
    return fail(1, "opening entry must be seq 1, CREDIT, chained from GENESIS");
  }
  if (Math.abs(w.startingBalance - first.amount) > 0.01 || Math.abs(w.startingBalance - first.balanceAfter) > 0.01) {
    return fail(1, `startingBalance $${w.startingBalance} does not match opening entry amount $${first.amount}`);
  }

  let expectedBalance = 0;
  let prevHash = "GENESIS";
  for (const e of w.entries) {
    if (e.seq !== (w.entries.indexOf(e) + 1)) {
      return fail(e.seq, `seq out of order: expected ${w.entries.indexOf(e) + 1}, found ${e.seq}`);
    }
    if (e.prevHash !== prevHash) {
      return fail(e.seq, `prevHash mismatch at seq ${e.seq} — chain was broken or an entry was removed`);
    }
    const recomputed = computeHash(
      e.prevHash,
      e.seq,
      e.time,
      e.type,
      e.amount,
      e.balanceAfter,
      e.symbol,
      e.qty,
      e.price,
      e.tradeId,
    );
    if (recomputed !== e.hash) {
      return fail(e.seq, `hash mismatch at seq ${e.seq} — this entry was edited after it was written`);
    }
    expectedBalance = round2(expectedBalance + (e.type === "CREDIT" ? e.amount : -e.amount));
    if (Math.abs(expectedBalance - e.balanceAfter) > 0.01) {
      return fail(
        e.seq,
        `balanceAfter mismatch at seq ${e.seq}: chain says $${expectedBalance.toFixed(2)}, entry says $${e.balanceAfter.toFixed(2)}`,
      );
    }
    prevHash = e.hash;
  }
  if (Math.abs(w.balance - expectedBalance) > 0.01) {
    return fail(null, `wallet balance $${w.balance} does not match the ledger total $${expectedBalance.toFixed(2)}`);
  }
  return {
    ok: true,
    entries: w.entries.length,
    balance: w.balance,
    startingBalance: w.startingBalance,
    brokenAtSeq: null,
    reason: null,
  };
}

export function walletTotals(w: Wallet) {
  let totalIn = 0;
  let totalOut = 0;
  for (const e of w.entries) {
    if (e.seq === 1) continue; // opening balance is neither in nor out
    if (e.type === "CREDIT") totalIn += e.amount;
    else totalOut += e.amount;
  }
  return { totalIn: round2(totalIn), totalOut: round2(totalOut) };
}
