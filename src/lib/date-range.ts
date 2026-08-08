// A user-picked custom date range, shared by the Preferences panel, the
// clarification form, and the server-side default resolver.
//
// The SQL fragment is ALWAYS built here from two validated ISO dates — never
// taken from the client verbatim — so a stored/posted range can't smuggle
// anything into the query contract.

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "2025-01-01" -> "1 Jan 2025" (locale-independent, no timezone shifting). */
function pretty(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1];
  return `${d} ${month} ${y}`;
}

/** True for a real calendar date in ISO form (rejects 2025-02-31, 2025-13-01…). */
export function isValidIsoDate(s: unknown): s is string {
  if (typeof s !== "string" || !ISO_DATE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * Build the {label, sql} for a custom range. Returns null when the input isn't
 * a usable range, so callers can simply ignore invalid/partial input.
 * Both ends inclusive; `from` and `to` may be equal (a single day).
 */
export function buildDateRange(from?: unknown, to?: unknown): { label: string; sql: string } | null {
  if (!isValidIsoDate(from) || !isValidIsoDate(to)) return null;
  if (from > to) return null; // ISO dates compare correctly as strings
  const label = from === to ? pretty(from) : `${pretty(from)} – ${pretty(to)}`;
  return { label, sql: `BETWEEN '${from}' AND '${to}'` };
}
