// V3: Supabase Postgres data layer (replaces the SQLite/better-sqlite3 layer).
// Schema metadata (tables, columns, FKs) is introspected ONCE and cached so the
// agent's synchronous accessors (listTables/getColumns/foreignKeys) keep working
// during graph execution; queries (runSelect/dryRun) are async against the pool.
import { Pool } from "pg";

const DB_URL = process.env.SUPABASE_DB_URL || process.env.DB_URL || "";

let _pool: Pool | null = null;
export function getPool(): Pool {
  if (_pool) return _pool;
  if (!DB_URL) {
    throw new Error(
      "SUPABASE_DB_URL is not set. Add the Supabase Postgres (transaction pooler) URI to .env."
    );
  }
  _pool = new Pool({
    connectionString: DB_URL,
    ssl: { rejectUnauthorized: false }, // Supabase requires SSL; pooler cert is trusted upstream
    max: 10, // the value-catalog build fans out; 5 was the bottleneck
    idleTimeoutMillis: 30_000,
  });
  return _pool;
}

// ── cached schema metadata ──────────────────────────────────────────────────
export type ForeignKey = { from: string; table: string; to: string };
export type ColumnInfo = { name: string; type: string; pk: boolean };

type SchemaCache = {
  tables: string[];
  columns: Map<string, ColumnInfo[]>;
  fks: Map<string, ForeignKey[]>;
};
// Held on globalThis so a Next.js dev hot-reload does not drop the cache and
// force a full re-introspection on the next request.
type SchemaGlobal = { schema: SchemaCache | null; promise: Promise<SchemaCache> | null };
const _g = globalThis as unknown as { __dbSchema?: SchemaGlobal };
const _store: SchemaGlobal = (_g.__dbSchema ??= { schema: null, promise: null });

/** Introspect tables/columns/FKs from information_schema, once, and cache. */
export async function ensureSchema(force = false): Promise<SchemaCache> {
  if (_store.schema && !force) return _store.schema;
  if (_store.promise && !force) return _store.promise;
  const run = (async () => {
    const pool = getPool();
    // All four are independent. The database is ~127ms away (Tokyo), so issuing
    // them sequentially would cost four round trips instead of one.
    const [tablesRes, pkRes, colsRes, fkRes] = await Promise.all([
      pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables " +
        "WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name"
      ),
      pool.query<{ table_name: string; column_name: string }>(
        `SELECT tc.table_name, kcu.column_name
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
       WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = 'public'`
      ),
      pool.query<{ table_name: string; column_name: string; data_type: string }>(
        "SELECT table_name, column_name, data_type FROM information_schema.columns " +
          "WHERE table_schema='public' ORDER BY table_name, ordinal_position"
      ),
      pool.query<{ from_table: string; from_col: string; to_table: string; to_col: string }>(
        `SELECT tc.table_name AS from_table, kcu.column_name AS from_col,
                ccu.table_name AS to_table, ccu.column_name AS to_col
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
         JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
         WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`
      ),
    ]);

    // exclude internal meta tables (prefixed with _) — matches V3 list_tables()
    const tables = tablesRes.rows.map((r) => r.table_name).filter((t) => !t.startsWith("_"));

    const pks = new Map<string, Set<string>>();
    for (const r of pkRes.rows) {
      if (!pks.has(r.table_name)) pks.set(r.table_name, new Set());
      pks.get(r.table_name)!.add(r.column_name);
    }

    const columns = new Map<string, ColumnInfo[]>();
    for (const r of colsRes.rows) {
      if (!columns.has(r.table_name)) columns.set(r.table_name, []);
      columns.get(r.table_name)!.push({
        name: r.column_name,
        type: r.data_type,
        pk: pks.get(r.table_name)?.has(r.column_name) ?? false,
      });
    }

    const fks = new Map<string, ForeignKey[]>();
    for (const r of fkRes.rows) {
      if (!fks.has(r.from_table)) fks.set(r.from_table, []);
      fks.get(r.from_table)!.push({ from: r.from_col, table: r.to_table, to: r.to_col });
    }

    _store.schema = { tables, columns, fks };
    return _store.schema;
  })();
  _store.promise = run.catch((e) => {
    _store.promise = null;
    throw e;
  });
  return _store.promise;
}

function cache(): SchemaCache {
  if (!_store.schema) throw new Error("Schema not loaded — call ensureSchema() before using the agent.");
  return _store.schema;
}

export function listTables(): string[] {
  return cache().tables;
}
export function isTableName(name: string): boolean {
  return cache().tables.includes(name);
}
export function getColumns(table: string): ColumnInfo[] {
  return cache().columns.get(table) ?? [];
}
export function foreignKeys(table: string): ForeignKey[] {
  return cache().fks.get(table) ?? [];
}
export async function getRowCount(table: string): Promise<number> {
  if (!isTableName(table)) return 0;
  const r = await getPool().query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM "${table}"`);
  return r.rows[0]?.n ?? 0;
}

export type QueryResult = {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
};

/** EXPLAIN-only dry-run: validates the plan without scanning rows. Throws on a
 *  bad statement (syntax / unknown table or column). */
export async function dryRun(sql: string): Promise<void> {
  await getPool().query("EXPLAIN " + sql);
}

/** Execute a validated read-only SELECT; return at most maxRows rows. */
export async function runSelect(sql: string, maxRows = 1000): Promise<QueryResult> {
  const res = await getPool().query(sql);
  const all = res.rows as Record<string, unknown>[];
  const truncated = all.length > maxRows;
  const rows = all.slice(0, maxRows);
  const columns = res.fields?.map((f) => f.name) ?? (rows.length ? Object.keys(rows[0]) : []);
  return { columns, rows, rowCount: rows.length, truncated };
}
