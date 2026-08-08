import { ensureSchema, getColumns, isTableName } from "@/lib/db";
import { ensureDictionary, columnDescription, tableDescription } from "@/lib/agent/schema-prompt";
import { queryTables, isGrouped, prettyColumn } from "@/lib/sql-columns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = { sql?: string; existing?: string[] };

/**
 * The "add a column" catalog (Jul 24 meeting): given the SQL behind a result,
 * list the fields the user could add — i.e. every column of the tables ALREADY
 * joined in that query, so no new join is needed.
 *
 * Columns already on screen come back flagged `shown` rather than omitted, so
 * the picker can grey them out instead of leaving the user wondering.
 */
export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const sql = (body.sql ?? "").trim();
  if (!sql) return Response.json({ error: "sql is required." }, { status: 400 });

  try {
    await ensureSchema();
    await ensureDictionary();

    const shown = new Set((body.existing ?? []).map((c) => c.toLowerCase()));
    const tables = queryTables(sql)
      .filter((t) => isTableName(t.table))
      // Same table joined twice under two aliases would be ambiguous to offer.
      .filter((t, i, all) => all.findIndex((x) => x.table === t.table) === i);

    const out = tables.map((t) => ({
      table: t.table,
      label: prettyColumn(t.table),
      note: tableDescription(t.table) ?? "",
      columns: getColumns(t.table)
        .map((c) => ({
          table: t.table,
          column: c.name,
          label: prettyColumn(c.name),
          description: columnDescription(t.table, c.name) ?? "",
          type: c.type,
          shown: shown.has(c.name.toLowerCase()),
        }))
        // Raw identifiers are rarely what someone wants, so they sort last —
        // still findable by search, just not in the way.
        .sort((a, b) => {
          const ai = /_id$/i.test(a.column) ? 1 : 0;
          const bi = /_id$/i.test(b.column) ? 1 : 0;
          return ai - bi || a.label.localeCompare(b.label);
        }),
    }));

    return Response.json({ tables: out, grouped: isGrouped(sql) });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not read the schema." },
      { status: 500 }
    );
  }
}
