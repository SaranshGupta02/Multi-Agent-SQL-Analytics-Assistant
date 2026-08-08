import { listTables, getColumns, getRowCount, ensureSchema } from "@/lib/db";
import { TABLE_DESCRIPTIONS } from "@/lib/table-meta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await ensureSchema();
    const tables = await Promise.all(
      listTables().map(async (name) => ({
        name,
        description: TABLE_DESCRIPTIONS[name] ?? "",
        rowCount: await getRowCount(name),
        columns: getColumns(name).map((c) => c.name),
      }))
    );
    return Response.json({ tables });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
