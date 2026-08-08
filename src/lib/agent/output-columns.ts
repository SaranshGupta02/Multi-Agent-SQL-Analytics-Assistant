// #4 / #5 — user-facing column hygiene.
//
// The SQL agent needs raw IDs and internal flags to build JOINs and WHEREs, but
// once the query has run those columns are pure noise to the person reading the
// table: a Commission_Id or a Commission_Overridden boolean tells them nothing.
// We keep them server-side (the joins already used them) and strip them from the
// result the user sees.
//
// Deliberately gentle (the ask was "don't be too harsh"): we only drop raw
// identifier columns (…_Id), indicator booleans (…_Ind) and a tiny set of named
// internal flags — and only when the user didn't explicitly ask for them, and
// never when doing so would leave the table empty.
import type { QueryResult } from "../db";

const INTERNAL_FLAGS = new Set(["commission_finalized", "commission_overridden", "is_deleted"]);

/** A column that exists for the machine (joins/bookkeeping), not the reader. */
function isInternal(name: string): "id" | "flag" | null {
  const n = name.toLowerCase();
  if (/_id$/.test(n)) return "id";
  if (/_ind$/.test(n)) return "flag";
  if (INTERNAL_FLAGS.has(n)) return "flag";
  return null;
}

/**
 * Remove internal-only columns from a result before it is shown or summarised.
 * Respects an explicit request ("show the commission ids", "…finalized flag")
 * and refuses to strip everything.
 *
 * `always` lists columns that must survive regardless — used when a query is
 * re-run to add a column, so the columns already on screen (and the ones the
 * user just picked) don't get stripped out from under them.
 */
export function stripInternalColumns(
  result: QueryResult,
  question = "",
  always: string[] = []
): QueryResult {
  const q = question.toLowerCase();
  const askedForIds = /\bids?\b|identifier/.test(q);
  const pinned = new Set(always.map((c) => c.toLowerCase()));

  const keep = result.columns.filter((c) => {
    if (pinned.has(c.toLowerCase())) return true; // explicitly chosen or already shown
    const kind = isInternal(c);
    if (!kind) return true; // real, human-facing column — always keep
    if (kind === "id") return askedForIds; // raw IDs only when explicitly wanted
    // Named flag / indicator: keep only when the user names the concept itself
    // ("commission finalized"), not merely a word it contains ("commission").
    const base = c.toLowerCase().replace(/_ind$/, "").replace(/_/g, " ").trim();
    return base.length > 0 && q.includes(base);
  });

  // Never hand back an empty table, and skip the row rewrite when nothing changed.
  if (keep.length === 0 || keep.length === result.columns.length) return result;

  const rows = result.rows.map((r) => {
    const o: Record<string, unknown> = {};
    for (const k of keep) o[k] = r[k];
    return o;
  });
  return { ...result, columns: keep, rows };
}
