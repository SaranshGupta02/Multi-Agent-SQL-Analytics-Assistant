/**
 * Per-column filtering for the result table (Jul 24 meeting, #4).
 *
 * A single tick-list of distinct values only makes sense for a *label* column
 * ("Sales Division"). On an amount you want `> 100000`; on a date you want
 * "after 1 Jan". So the column's type decides which control the header shows,
 * and this module holds the type sniffing + matching so it stays testable.
 */

// Postgres hands dates back as ISO strings over the wire.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

export function parseDate(v: unknown): Date | null {
  // The pg driver hands back real Dates server-side; the browser sees the ISO
  // string they serialise to. Accept both so the type sniffing agrees either way.
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v !== "string") return null;
  const s = v.trim();
  const plain = ISO_DATE.test(s);
  if (!plain && !ISO_DATETIME.test(s)) return null;
  // A plain date carries no zone; anchor it to local midnight so it can't drift a day.
  const d = new Date(plain ? s + "T00:00:00" : s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Render a date the way a person reads it; null when the value isn't a date. */
export function formatDateValue(v: unknown): string | null {
  const d = parseDate(v);
  if (!d) return null;
  const date = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const hasTime = d.getHours() || d.getMinutes() || d.getSeconds();
  return hasTime
    ? `${date}, ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`
    : date;
}

/** Postgres returns numerics as strings, so a clean numeric string counts as a number. */
export function asNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

/**
 * The calendar day of a value as "YYYY-MM-DD" — comparing these as plain
 * strings is chronological, and it matches what `<input type="date">` emits.
 */
export function dayKey(v: unknown): string | null {
  const d = parseDate(v);
  if (!d) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const isBlank = (v: unknown) => v === null || v === undefined || v === "";

export type ColType = "number" | "date" | "text";

/**
 * Sniff a column's type from its values. Dates are checked first: an ISO date
 * is never a bare number, so there's no ambiguity to resolve.
 */
export function detectType(column: string, rows: Record<string, unknown>[]): ColType {
  let seen = false;
  let allNum = true;
  let allDate = true;
  for (const r of rows) {
    const v = r[column];
    if (isBlank(v)) continue;
    seen = true;
    if (allDate && parseDate(v) === null) allDate = false;
    if (allNum && asNumber(v) === null) allNum = false;
    if (!allNum && !allDate) break;
  }
  if (!seen) return "text";
  if (allDate) return "date";
  return allNum ? "number" : "text";
}

export function detectTypes(
  columns: string[],
  rows: Record<string, unknown>[]
): Record<string, ColType> {
  const out: Record<string, ColType> = {};
  for (const c of columns) out[c] = detectType(c, rows);
  return out;
}

export type NumOp = "=" | "!=" | ">" | ">=" | "<" | "<=" | "between";
export type DateOp = "on" | "before" | "after" | "between";

export const NUM_OPS: { op: NumOp; label: string }[] = [
  { op: ">", label: "greater than" },
  { op: ">=", label: "at least" },
  { op: "<", label: "less than" },
  { op: "<=", label: "at most" },
  { op: "=", label: "equals" },
  { op: "!=", label: "not equal to" },
  { op: "between", label: "between" },
];

export const DATE_OPS: { op: DateOp; label: string }[] = [
  { op: "after", label: "on or after" },
  { op: "before", label: "on or before" },
  { op: "on", label: "on" },
  { op: "between", label: "between" },
];

export type ColFilter =
  | { kind: "values"; values: string[] }
  | { kind: "number"; op: NumOp; a: string; b: string }
  | { kind: "date"; op: DateOp; a: string; b: string };

/** What the tick-list matches on — null and undefined collapse to one "blank". */
export const valueKey = (v: unknown) => (isBlank(v) ? "" : String(v));

export function emptyFilter(type: ColType): ColFilter {
  if (type === "number") return { kind: "number", op: ">", a: "", b: "" };
  if (type === "date") return { kind: "date", op: "after", a: "", b: "" };
  return { kind: "values", values: [] };
}

/** A half-typed condition shouldn't filter anything out yet. */
export function isActive(f: ColFilter | undefined): boolean {
  if (!f) return false;
  if (f.kind === "values") return f.values.length > 0;
  // "between" stays useful with only one end filled, so either bound arms it.
  return f.op === "between" ? f.a !== "" || f.b !== "" : f.a !== "";
}

export function matches(f: ColFilter, raw: unknown): boolean {
  if (f.kind === "values") return f.values.includes(valueKey(raw));

  if (f.kind === "number") {
    const n = asNumber(raw);
    if (n === null) return false; // a blank can't satisfy a numeric comparison
    if (f.op === "between") {
      const lo = f.a === "" ? null : Number(f.a);
      const hi = f.b === "" ? null : Number(f.b);
      if (lo !== null && !Number.isNaN(lo) && n < lo) return false;
      if (hi !== null && !Number.isNaN(hi) && n > hi) return false;
      return true;
    }
    const a = Number(f.a);
    if (f.a === "" || Number.isNaN(a)) return true;
    switch (f.op) {
      case "=":
        return n === a;
      case "!=":
        return n !== a;
      case ">":
        return n > a;
      case ">=":
        return n >= a;
      case "<":
        return n < a;
      case "<=":
        return n <= a;
    }
  }

  const day = dayKey(raw);
  if (day === null) return false;
  if (f.op === "between") {
    if (f.a && day < f.a) return false;
    if (f.b && day > f.b) return false;
    return true;
  }
  if (!f.a) return true;
  switch (f.op) {
    case "on":
      return day === f.a;
    case "before":
      return day <= f.a;
    case "after":
      return day >= f.a;
  }
}

const shortDate = (d: string) => formatDateValue(d) ?? d;

/** The one-line summary shown on the active-filter chips. */
export function describe(f: ColFilter): string {
  if (f.kind === "values") {
    if (f.values.length === 1) return f.values[0] === "" ? "is blank" : `is ${f.values[0]}`;
    return `${f.values.length} selected`;
  }
  const fmt = f.kind === "date" ? shortDate : (s: string) => s;
  if (f.op === "between") {
    if (f.a && f.b) return `${fmt(f.a)} – ${fmt(f.b)}`;
    return f.a ? `≥ ${fmt(f.a)}` : `≤ ${fmt(f.b)}`;
  }
  const label =
    f.kind === "number"
      ? (NUM_OPS.find((o) => o.op === f.op)?.label ?? f.op)
      : (DATE_OPS.find((o) => o.op === f.op)?.label ?? f.op);
  return `${label} ${fmt(f.a)}`;
}

/**
 * "first_actual_install_date" -> "First Actual Install Date".
 * The picker already shows friendly names; the headers should agree.
 */
export function prettyHeader(name: string): string {
  if (/[a-z]/.test(name) && /[A-Z]/.test(name) && !name.includes("_")) return name; // already CamelCase
  return name
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

/** Auto-detect ID and sensitive database key columns (e.g. rep_id, uuid, pk). */
export function isIdColumn(col: string): boolean {
  return /(^|_)id$/i.test(col) || /uuid|guid|^pk$|^fk$/i.test(col);
}

/** Automatically hide ID/key columns by default so tables focus on human-readable labels and metrics. */
export function defaultHiddenColumns(columns: string[]): string[] {
  const ids = columns.filter(isIdColumn);
  // Never hide every column! If all columns are ID columns, keep at least the first one shown.
  if (ids.length === columns.length && columns.length > 0) {
    return ids.slice(1);
  }
  return ids;
}

