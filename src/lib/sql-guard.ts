// Defense-in-depth validation for LLM-generated SQL — exact replica of V3's
// validate_select() (PostgreSQL). SELECT/CTE only, single statement, expanded
// Postgres forbidden-keyword list, and an enforced LIMIT no greater than MAX_ROWS.

const FORBIDDEN =
  /\b(insert|update|delete|drop|alter|create|attach|detach|pragma|vacuum|reindex|truncate|grant|revoke|copy|set|do|call|execute|perform)\b/i;

// Three DIFFERENT caps, deliberately separate:
//   MAX_ROWS      — rows fetched for a normal answer, i.e. what the table shows.
//                   The table paginates these client-side (see DataTable).
//   EXPORT_ROWS   — ceiling for a "download the full result" request.
//                   Kept low until role-based access exists (#7 exfiltration);
//                   raise it per-role once SSO/UAM is wired up.
//   (the analyst's own cap lives in synthesize.ts — it reads far fewer rows.)
export const MAX_ROWS = 500;
export const EXPORT_ROWS = 1_000;

export type GuardResult = { ok: true; sql: string } | { ok: false; reason: string };

/** Validate a read-only SELECT and clamp its LIMIT. `cap` defaults to the normal
 *  display cap; the export route passes a higher one. */
export function validateSelect(raw: string, cap: number = MAX_ROWS): GuardResult {
  let sql = raw.trim().replace(/;\s*$/, "");

  if (!sql) return { ok: false, reason: "Empty query." };
  if (sql.includes(";")) return { ok: false, reason: "Multiple statements are not allowed." };
  if (!/^\s*(with|select)\b/i.test(sql)) {
    return { ok: false, reason: "Only SELECT/CTE queries are allowed." };
  }
  const m = FORBIDDEN.exec(sql);
  if (m) return { ok: false, reason: `Forbidden keyword '${m[0]}' found.` };

  // Enforce LIMIT (clamp an existing one over the cap, or append).
  const lm = sql.match(/\blimit\b\s+(\d+)/i);
  if (lm) {
    if (parseInt(lm[1], 10) > cap) sql = sql.replace(/\blimit\b\s+\d+/i, `LIMIT ${cap}`);
  } else {
    sql = `${sql}\nLIMIT ${cap}`;
  }

  return { ok: true, sql };
}
