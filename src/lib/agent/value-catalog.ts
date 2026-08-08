// V6: Value Catalog — real DISTINCT values for every low-cardinality text column.
// The model must never invent a filter literal: every string it compares against an
// enum-ish column has to exist here (or come via the get_column_values tool).
// Mirrors the V6-final notebook's build_value_catalog / values_block.

import { getPool, listTables, getColumns } from "../db";

const MAX_DISTINCT = 40;
const SCAN_CONCURRENCY = 8;

// Cached on globalThis so a Next.js dev hot-reload (which re-evaluates this
// module) does not throw the catalog away and re-scan the whole database.
type CatalogGlobal = { catalog: Map<string, string[]> | null; dateNote: string; promise: Promise<void> | null };
const g = globalThis as unknown as { __valueCatalog?: CatalogGlobal };
const store: CatalogGlobal = (g.__valueCatalog ??= {
  catalog: null,
  dateNote: "Dates are real DATE columns ('YYYY-MM-DD').",
  promise: null,
});

/** Text columns that are plausibly enum-ish, from the planner's own statistics —
 *  one query instead of a full DISTINCT scan per column. A column is dropped only
 *  when the stats prove it is high-cardinality; anything unanalyzed is kept. */
async function candidateColumns(): Promise<[string, string][]> {
  const pool = getPool();
  const all: [string, string][] = [];
  for (const t of listTables()) {
    let cols;
    try {
      cols = getColumns(t);
    } catch {
      continue;
    }
    for (const c of cols) {
      const ty = (c.type || "").toLowerCase();
      if (ty.includes("char") || ty.includes("text")) all.push([t, c.name]);
    }
  }
  const highCard = new Set<string>();
  try {
    const r = await pool.query<{ tablename: string; attname: string }>(
      `SELECT s.tablename, s.attname
         FROM pg_stats s
         JOIN pg_class c ON c.relname = s.tablename
        WHERE s.schemaname = 'public'
          AND (s.n_distinct > $1
               OR (s.n_distinct < 0 AND (-s.n_distinct) * GREATEST(c.reltuples, 1) > $1))`,
      [MAX_DISTINCT]
    );
    for (const row of r.rows) highCard.add(`${row.tablename}.${row.attname}`);
  } catch {
    /* no stats available — fall back to scanning everything */
  }
  return all.filter(([t, c]) => !highCard.has(`${t}.${c}`));
}

/** Build the catalog once at startup (after ensureSchema). */
export async function ensureValueCatalog(force = false): Promise<void> {
  if (store.catalog && !force) return;
  if (store.promise && !force) return store.promise;
  const run = (async () => {
    const pool = getPool();
    const cat = new Map<string, string[]>();
    const targets = await candidateColumns();

    // Identifiers MUST be double-quoted: this database uses mixed-case column
    // names, and an unquoted reference folds to lower case and errors out.
    let next = 0;
    const worker = async () => {
      for (let i = next++; i < targets.length; i = next++) {
        const [t, c] = targets[i];
        try {
          const r = await pool.query(
            `SELECT DISTINCT "${c}" AS v FROM "${t}" WHERE "${c}" IS NOT NULL LIMIT ${MAX_DISTINCT + 1}`
          );
          if (r.rows.length > 0 && r.rows.length <= MAX_DISTINCT) {
            cat.set(`${t}.${c}`, r.rows.map((x) => String(x.v)).sort());
          }
        } catch {
          /* column not queryable — skip */
        }
      }
    };
    await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, worker));
    store.catalog = cat;
    // derive the real data range instead of hardcoding it in the prompt
    try {
      const r = await pool.query(
        `SELECT MIN("Actual_Install_Date") AS mn, MAX("Actual_Install_Date") AS mx FROM "opportunity"`
      );
      const { mn, mx } = r.rows[0] ?? {};
      if (mn && mx) {
        const y = (v: unknown) => new Date(v as string).getFullYear();
        store.dateNote = `Dates are real DATE columns ('YYYY-MM-DD'); data spans ${y(mn)}-${y(mx)}.`;
      }
    } catch {
      /* keep default note */
    }
  })();
  // A failed build must not poison every later request with the same rejection.
  store.promise = run.catch((e) => {
    store.promise = null;
    throw e;
  });
  return store.promise;
}

/** Real values of one enum-ish column, if cataloged. Column match is
 *  case-insensitive so a quoted or differently-cased reference still resolves. */
export function catalogValues(table: string, column: string): string[] | undefined {
  const exact = store.catalog?.get(`${table}.${column}`);
  if (exact || !store.catalog) return exact;
  const want = `${table}.${column}`.toLowerCase();
  for (const [k, v] of store.catalog) if (k.toLowerCase() === want) return v;
  return undefined;
}

export function dateNote(): string {
  return store.dateNote;
}

export function catalogSize(): number {
  return store.catalog?.size ?? 0;
}

/** VALUES prompt block for the chosen tables. */
export function valuesBlock(tables: string[]): string {
  if (!store.catalog) return "";
  const lines: string[] = [];
  for (const [key, vals] of [...store.catalog.entries()].sort()) {
    if (tables.includes(key.split(".")[0])) lines.push(`  ${key} IN {${vals.join(", ")}}`);
  }
  if (!lines.length) return "";
  return (
    "VALUES (real data — every filter literal MUST come from here or from " +
    "get_column_values; anything else does not exist)\n" + lines.join("\n")
  );
}
