// Identifier casing/quoting for PostgreSQL.
//
// The live database uses CamelCase column names (Commission_Amount), while the
// clarify catalog is written in readable lowercase (commission.commission_amount).
// PostgreSQL folds unquoted identifiers to lowercase, so a CamelCase column only
// resolves when it is double-quoted.
//
// Rather than hand-rewriting every catalog fragment (and re-doing it if the
// upload's casing ever changes), fragments stay lowercase and are translated
// here against the INTROSPECTED schema. If the DB is ever normalised to
// lowercase, `quoteCol` becomes a no-op and everything keeps working.

import { getColumns, listTables } from "../db";

/** lowercase column name -> real column name, per table. Built from the live schema. */
const _map = new Map<string, Map<string, string>>();

function columnMap(table: string): Map<string, string> {
  let m = _map.get(table);
  if (m) return m;
  m = new Map();
  try {
    for (const c of getColumns(table)) m.set(c.name.toLowerCase(), c.name);
  } catch {
    /* schema not loaded yet — fall through with an empty map */
  }
  _map.set(table, m);
  return m;
}

/** Drop cached maps (call after a schema re-introspection). */
export function resetIdentifierCache(): void {
  _map.clear();
}

/** The real, correctly-cased column name, or null when the table/column is unknown. */
export function realColumn(table: string, column: string): string | null {
  return columnMap(table).get(column.toLowerCase()) ?? null;
}

/** Quote an identifier unless it is already quoted or is safely all-lowercase. */
export function quoteIdent(name: string): string {
  if (name.startsWith('"')) return name;
  return /[A-Z]/.test(name) ? `"${name}"` : name;
}

/** `table.column` rendered with the real casing and quoted when needed. */
export function qualify(table: string, column: string): string {
  const real = realColumn(table, column);
  return `${table}.${quoteIdent(real ?? column)}`;
}

const TABLE_REF = /\b([a-z_][a-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\b/g;

/**
 * Rewrite every `table.column` reference in a SQL fragment to its real, quoted
 * form. Text inside single-quoted literals is left untouched so values like
 * 'Sales- Direct' are never rewritten. Unknown tables/columns pass through
 * unchanged, so prose fragments and comments survive intact.
 */
export function qualifyFragment(fragment: string): string {
  if (!fragment) return fragment;
  // Never throw: if the schema isn't introspected yet there is nothing to
  // translate against, so the fragment passes through untouched.
  let tables: Set<string>;
  try {
    tables = new Set(listTables());
  } catch {
    return fragment;
  }

  // Split on single-quoted literals, keeping them, and only rewrite the gaps.
  const parts = fragment.split(/('(?:[^']|'')*')/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part; // a quoted literal
      return part.replace(TABLE_REF, (whole, tbl: string, col: string) => {
        if (!tables.has(tbl)) return whole;
        const real = realColumn(tbl, col);
        return real ? `${tbl}.${quoteIdent(real)}` : whole;
      });
    })
    .join("");
}
