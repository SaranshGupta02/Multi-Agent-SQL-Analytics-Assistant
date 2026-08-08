import { ensureSchema, getColumns, isTableName, runSelect } from "@/lib/db";
import { validateSelect } from "@/lib/sql-guard";
import { stripInternalColumns } from "@/lib/agent/output-columns";
import { addColumnsToSql, queryTables, isGrouped, uniqueAlias, type Addition } from "@/lib/sql-columns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Pick = { table?: string; column?: string };
type Body = { sql?: string; add?: Pick[]; existing?: string[] };

/**
 * Re-run a result with extra columns spliced into its SELECT.
 *
 * The client sends {table, column} PAIRS, never SQL: the qualified expression is
 * rebuilt here from the aliases actually present in the query, and each pick is
 * checked against the live schema. That keeps the same contract as every other
 * user-supplied filter — the browser can never inject a SQL fragment.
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
  const picks = (body.add ?? []).filter((p): p is Required<Pick> => !!p?.table && !!p?.column);
  if (!picks.length) return Response.json({ error: "No columns to add." }, { status: 400 });

  try {
    await ensureSchema();

    // Only tables actually in this query, addressed by the alias it uses.
    const aliasOf = new Map<string, string>();
    for (const t of queryTables(sql)) if (!aliasOf.has(t.table)) aliasOf.set(t.table, t.alias);

    const existing = body.existing ?? [];
    const taken = new Set(existing);
    const additions: Addition[] = [];

    for (const p of picks) {
      const alias = aliasOf.get(p.table);
      if (!alias || !isTableName(p.table)) {
        return Response.json(
          { error: `"${p.table}" isn't part of this result's query.` },
          { status: 400 }
        );
      }
      // Resolve against the real schema so the exact stored casing is used.
      const real = getColumns(p.table).find((c) => c.name.toLowerCase() === p.column.toLowerCase());
      if (!real) {
        return Response.json({ error: `"${p.column}" is not a column of ${p.table}.` }, { status: 400 });
      }
      const out = uniqueAlias(p.table, real.name, taken);
      taken.add(out);
      additions.push({ expr: `${alias}."${real.name}"`, alias: out });
    }

    const widened = addColumnsToSql(sql, additions);
    const guard = validateSelect(widened);
    if (!guard.ok) return Response.json({ error: guard.reason }, { status: 400 });

    const raw = await runSelect(guard.sql);
    // Keep what was already on screen plus what was just picked; anything else
    // internal stays hidden exactly as it was before.
    const result = stripInternalColumns(raw, "", [...existing, ...additions.map((a) => a.alias)]);

    return Response.json({
      sql: guard.sql,
      columns: result.columns,
      rows: result.rows,
      rowCount: result.rowCount,
      truncated: result.truncated,
      added: additions.map((a) => a.alias),
      regrouped: isGrouped(sql),
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not add those columns." },
      { status: 400 }
    );
  }
}
