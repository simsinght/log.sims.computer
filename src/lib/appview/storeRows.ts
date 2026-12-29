/**
 * What the appview's per-area SQL modules (./*Store.ts, composed by
 * ./store.ts) share: the statement-cache and transaction types they are
 * handed, and the typed row mappers. node:sqlite types every row as
 * Record<string, SQLOutputValue>; the mappers say what a query's columns
 * are, each in one place (scripts/appview-check.ts runs them against a real
 * database).
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import type { TxKind } from "../metrics/counters.ts";
import type { StatementSync } from "node:sqlite";
import type { WatchRow } from "./derive.ts";

/** The connection's cached prepare (one StatementSync per SQL text). */
export type Q = (sql: string) => StatementSync;
/**
 * One write transaction (nested calls join the outer one). `kind` names who
 * holds the write lock in the metrics (the module's own kind by default).
 */
export type Tx = <T>(fn: () => T, kind?: TxKind) => T;

export type Row = Record<string, unknown>;

export interface RawRecord {
  rkey: string;
  cid: string;
  value: Record<string, unknown>;
}

/** A `SELECT COUNT(*) AS n` row's count. */
export function countOf(row: Row | undefined): number {
  return (row as { n: number }).n;
}

/** Each row's `did` column. */
export function didsOf(rows: Row[]): string[] {
  return rows.map((r) => r.did as string);
}

/** A `SELECT rkey, cid, json` row as the record it holds. */
export function toRaw(r: Row): RawRecord {
  return { rkey: r.rkey as string, cid: r.cid as string, value: JSON.parse(r.json as string) as Record<string, unknown> };
}

// Sorted in JS rather than ORDER BY rkey: with it SQLite walks the account's
// whole primary key instead of the narrow secondary index (CROSS JOIN pins
// the indexed side as the outer loop). Byte order, like the PDS's.
export function byRkeyDesc(a: { rkey: string }, b: { rkey: string }): number {
  return a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0;
}

export function precisionOf(v: unknown): WatchRow["watchedAtPrecision"] {
  return v === "year" || v === "month" || v === "day" ? v : null;
}
