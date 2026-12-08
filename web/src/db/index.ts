import { drizzle } from "drizzle-orm/bun-sql";
import { SQL } from "bun";
import type { SQLWrapper } from "drizzle-orm";
import * as schema from "./schema";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set — check dashboard/.env");

// Bun's built-in postgres client — one less dependency. prepare:false because
// Supabase's pooler runs transaction-mode pgbouncer (named prepared statements
// break there), same reason the old postgres-js client had it. Flip to true
// only on a direct or session-pooler connection.
// Cached on globalThis so HMR re-evals of this module (they happen constantly
// while editing) reuse one pool instead of leaking a new one per reload —
// a fresh pool per eval exhausts Postgres max_connections in minutes.
const globalStore = globalThis as { __basaltSqlClient?: SQL };
const client = globalStore.__basaltSqlClient ?? new SQL(url, { prepare: false });
globalStore.__basaltSqlClient = client;

export const db = drizzle(client, { schema });

/** Typed raw SQL. Drizzle's bun-sql driver pins its result HKT to
 *  Record<string, any>[] so db.execute<T>() silently loses the row type —
 *  this wrapper restores it. SQLWrapper-only on purpose: a plain string can
 *  never reach the driver, so SQL must go through the parameterized sql``
 *  template (hand-built strings are a compile error, not an injection risk). */
export async function raw<T extends Record<string, unknown>>(query: SQLWrapper): Promise<T[]> {
	return db.execute(query) as Promise<T[]>;
}
