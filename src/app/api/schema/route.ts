import { listTables, getColumns, getRowCount, foreignKeys, ensureSchema } from "@/lib/db";
import {
  ensureDictionary,
  tableDescription,
  columnDescription,
} from "@/lib/agent/schema-prompt";
import { TABLE_DESCRIPTIONS, TABLE_HELP } from "@/lib/table-meta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Full schema for the ER visualizer: columns (with PK flag + description) and
 * foreign keys per table.
 *
 * Everything here comes from the LIVE database — the table list, columns, types,
 * keys and row counts are introspected, and the prose comes from the `_schema_*`
 * dictionary tables that ship with the data. The hardcoded `table-meta.ts` is
 * only a fallback for anything the dictionary hasn't documented yet, so a
 * database reload can never leave the explorer describing tables that no longer
 * exist (or silently blank for new ones).
 */
export async function GET() {
  try {
    await ensureSchema();
    await ensureDictionary();

    const tables = await Promise.all(
      listTables().map(async (name) => {
        const dictDesc = tableDescription(name);
        const description = dictDesc ?? TABLE_DESCRIPTIONS[name] ?? "";
        return {
          name,
          description,
          help: TABLE_HELP[name] ?? description,
          rowCount: await getRowCount(name),
          columns: getColumns(name).map((c) => ({
            name: c.name,
            type: c.type,
            pk: c.pk,
            description: columnDescription(name, c.name) ?? "",
          })),
          foreignKeys: foreignKeys(name), // [{ from, table, to }]
        };
      })
    );

    return Response.json({ tables });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
