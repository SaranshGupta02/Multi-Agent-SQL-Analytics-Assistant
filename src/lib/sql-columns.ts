// "Add columns to this result" (Jul 24 meeting, #1) — the SQL side.
//
// The user is looking at a table and wants one more field. The joins are already
// written, so we don't ask the model to rewrite the query: we splice the extra
// columns into the SELECT list deterministically. That makes it instant,
// repeatable, and testable.
//
// Everything here is depth-aware: a keyword only counts when it is real code
// (not inside a string, a quoted identifier, or a comment) AND at paren depth 0,
// so CTE bodies and subqueries never get mistaken for the outer query.

export type TableRef = { table: string; alias: string };
/** `expr` is the qualified source column; `alias` is the output column name. */
export type Addition = { expr: string; alias: string };

/** Words that can follow a table name but are never an alias. */
const RESERVED = new Set([
  "on", "where", "group", "order", "limit", "having", "join", "left", "right",
  "inner", "outer", "full", "cross", "natural", "union", "except", "intersect",
  "offset", "fetch", "window", "using", "and", "or", "as", "select", "from",
  "lateral", "with", "not",
]);

type Scanned = { code: boolean[]; depth: number[] };

/**
 * Classify every character: `code` is false inside literals/identifiers/comments,
 * and `depth` is the parenthesis nesting level (a matching pair sits at the same
 * depth as the text around it).
 */
export function scanSql(sql: string): Scanned {
  const n = sql.length;
  const code = new Array<boolean>(n).fill(false);
  const depth = new Array<number>(n).fill(0);
  let d = 0;
  let i = 0;

  while (i < n) {
    const ch = sql[i];
    const nx = i + 1 < n ? sql[i + 1] : "";

    // '...' string or "..." quoted identifier; the quote doubles to escape itself.
    if (ch === "'" || ch === '"') {
      const q = ch;
      depth[i] = d;
      i++;
      while (i < n) {
        if (sql[i] === q) {
          if (sql[i + 1] === q) {
            depth[i] = d;
            depth[i + 1] = d;
            i += 2;
            continue;
          }
          depth[i] = d;
          i++;
          break;
        }
        depth[i] = d;
        i++;
      }
      continue;
    }
    if (ch === "-" && nx === "-") {
      while (i < n && sql[i] !== "\n") {
        depth[i] = d;
        i++;
      }
      continue;
    }
    if (ch === "/" && nx === "*") {
      while (i < n && !(sql[i] === "*" && sql[i + 1] === "/")) {
        depth[i] = d;
        i++;
      }
      if (i < n) {
        depth[i] = d;
        depth[i + 1] = d;
        i += 2;
      }
      continue;
    }

    if (ch === "(") {
      depth[i] = d;
      code[i] = true;
      d++;
      i++;
      continue;
    }
    if (ch === ")") {
      d--;
      depth[i] = d;
      code[i] = true;
      i++;
      continue;
    }
    depth[i] = d;
    code[i] = true;
    i++;
  }
  return { code, depth };
}

/** Offsets where `re` matches as real, top-level code. */
function topLevel(sql: string, s: Scanned, re: RegExp): number[] {
  const out: number[] = [];
  const r = new RegExp(re.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = r.exec(sql)) !== null) {
    if (s.code[m.index] && s.depth[m.index] === 0) out.push(m.index);
    if (m.index === r.lastIndex) r.lastIndex++; // guard against a zero-width match
  }
  return out;
}

/**
 * The real tables in the outer query, with the alias each one is addressed by.
 * A derived table (`FROM (SELECT …) x`) is skipped — we can only offer columns
 * we can qualify against the live schema.
 */
export function queryTables(sql: string): TableRef[] {
  const s = scanSql(sql);
  const out: TableRef[] = [];
  const seen = new Set<string>();

  for (const i of topLevel(sql, s, /\b(?:from|join)\b/)) {
    const m = /^(?:from|join)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\s*(?:as\s+)?("?[A-Za-z_][A-Za-z0-9_]*"?)?/i.exec(
      sql.slice(i)
    );
    if (!m) continue;
    const table = m[1];
    let alias = (m[2] ?? "").replace(/"/g, "");
    if (!alias || RESERVED.has(alias.toLowerCase())) alias = table;
    const key = `${table}|${alias}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ table, alias });
  }
  return out;
}

/**
 * Every name a FROM/JOIN references, at ANY nesting depth.
 *
 * Deliberately different from `queryTables`, which is depth-0 only because it
 * answers "which columns can I offer to splice into this SELECT". This one
 * answers a safety question instead — "did the agent join a table nobody gave it
 * the schema for" (F5) — and a guessed join inside a CTE or a subquery is just as
 * much a guess as one in the outer query.
 *
 * Names introduced by a CTE are excluded: `WITH recent AS (…) SELECT … FROM recent`
 * references a query, not a table, and a CTE that happens to share a real table's
 * name must not read as one.
 */
export function referencedTables(sql: string): string[] {
  const s = scanSql(sql);
  const cte = cteNames(sql, s);
  const out: string[] = [];
  const re = /\b(?:from|join)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    if (!s.code[m.index]) continue; // inside a string, identifier or comment
    const name = m[1];
    if (cte.has(name.toLowerCase())) continue;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** Names bound by a WITH clause: `WITH a AS (…), b AS (…)`. */
function cteNames(sql: string, s: Scanned): Set<string> {
  const out = new Set<string>();
  const re = /(?:\bwith\b|,)\s*"?([A-Za-z_][A-Za-z0-9_]*)"?\s+as\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    // Only a WITH list at the top level binds a query name; a comma inside a
    // function call or a column list does not.
    if (!s.code[m.index] || s.depth[m.index] !== 0) continue;
    out.add(m[1].toLowerCase());
  }
  return out;
}

/** True when the outer query aggregates, so added columns must join the GROUP BY. */
export function isGrouped(sql: string): boolean {
  const s = scanSql(sql);
  return topLevel(sql, s, /\bgroup\s+by\b/).length > 0;
}

/**
 * Splice `additions` into an existing SELECT.
 *
 * A grouped query must group by every non-aggregated column, so the additions
 * are appended to GROUP BY as well — which can legitimately split rows. The UI
 * warns about that rather than silently wrapping the column in an aggregate.
 *
 * Throws (rather than emitting a broken query) when the shape isn't something
 * we can edit safely; the caller surfaces the message to the user.
 */
export function addColumnsToSql(sql: string, additions: Addition[]): string {
  if (!additions.length) return sql;
  const s = scanSql(sql);

  if (topLevel(sql, s, /\b(?:union|except|intersect)\b/).length) {
    throw new Error("This result combines several queries, so columns can't be added automatically.");
  }
  const selects = topLevel(sql, s, /\bselect\b/);
  if (selects.length !== 1) {
    throw new Error("This result's query is too complex to add columns to automatically.");
  }
  const froms = topLevel(sql, s, /\bfrom\b/).filter((i) => i > selects[0]);
  if (!froms.length) {
    throw new Error("This result's query has no table to add columns to.");
  }

  // Collected against the ORIGINAL offsets, then applied right-to-left so an
  // earlier edit can't shift a later one.
  const edits: Array<{ at: number; text: string }> = [];

  let selEnd = froms[0];
  while (selEnd > 0 && /\s/.test(sql[selEnd - 1])) selEnd--;
  edits.push({
    at: selEnd,
    text: ", " + additions.map((a) => `${a.expr} AS "${a.alias}"`).join(", "),
  });

  const groups = topLevel(sql, s, /\bgroup\s+by\b/).filter((i) => i > froms[0]);
  if (groups.length) {
    let end = sql.length;
    for (const re of [/\bhaving\b/, /\border\s+by\b/, /\blimit\b/, /\boffset\b/, /\bwindow\b/, /\bfetch\b/]) {
      for (const i of topLevel(sql, s, re)) if (i > groups[0] && i < end) end = i;
    }
    while (end > 0 && /\s/.test(sql[end - 1])) end--;
    edits.push({ at: end, text: ", " + additions.map((a) => a.expr).join(", ") });
  }

  edits.sort((a, b) => b.at - a.at);
  let out = sql;
  for (const e of edits) out = out.slice(0, e.at) + e.text + out.slice(e.at);
  return out;
}

/** A readable output name that doesn't collide with a column already on screen. */
export function uniqueAlias(table: string, column: string, taken: Set<string>): string {
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  if (!lower.has(column.toLowerCase())) return column;
  const qualified = `${table}_${column}`;
  if (!lower.has(qualified.toLowerCase())) return qualified;
  for (let i = 2; ; i++) if (!lower.has(`${qualified}_${i}`.toLowerCase())) return `${qualified}_${i}`;
}

/** "Product_Category" -> "Product Category" (for the picker's friendly labels). */
export function prettyColumn(name: string): string {
  return name.replace(/_/g, " ").replace(/\s+/g, " ").trim();
}
