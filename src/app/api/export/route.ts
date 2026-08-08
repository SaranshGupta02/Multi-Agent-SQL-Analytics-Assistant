import { ensureSchema, runSelect } from "@/lib/db";
import { validateSelect, EXPORT_ROWS } from "@/lib/sql-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = { sql?: string; filename?: string; columns?: string[] };

/** RFC4180-ish escaping: quote when the value contains a delimiter, quote or newline. */
function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Full-result CSV download. The on-screen table is capped for rendering; this
 * re-runs the SAME query with a much higher ceiling so the file holds every row.
 *
 * The SQL still goes through the identical read-only guard as the chat path
 * (SELECT/CTE only, single statement, forbidden-keyword list) — only the row
 * cap differs.
 */
export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const raw = (body.sql ?? "").trim();
  if (!raw) return Response.json({ error: "sql is required." }, { status: 400 });

  const guard = validateSelect(raw, EXPORT_ROWS);
  if (!guard.ok) return Response.json({ error: guard.reason }, { status: 400 });

  try {
    await ensureSchema();
    const result = await runSelect(guard.sql, EXPORT_ROWS);

    // Honour the user's hidden-column choices when they were sent along.
    const wanted =
      body.columns?.length
        ? result.columns.filter((c) => body.columns!.includes(c))
        : result.columns;

    const lines = [wanted.map(csvCell).join(",")];
    for (const row of result.rows) lines.push(wanted.map((c) => csvCell(row[c])).join(","));

    const name = (body.filename ?? "result").replace(/[^a-z0-9_-]+/gi, "_").slice(0, 60);
    return new Response("﻿" + lines.join("\r\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
