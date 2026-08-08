import { isTableName, getColumns, getRowCount, runSelect, ensureSchema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

export async function GET(
  req: Request,
  { params }: { params: Promise<{ name: string }> }
) {
  const { name } = await params;
  await ensureSchema();
  if (!isTableName(name)) {
    return Response.json({ error: `Unknown table: ${name}` }, { status: 404 });
  }

  const { searchParams } = new URL(req.url);
  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1);
  const offset = (page - 1) * PAGE_SIZE;

  try {
    const total = await getRowCount(name);
    const columns = getColumns(name);
    // Table name is validated against the introspected allowlist; values are constants.
    // Order by the PK if present, else ctid (Postgres physical row id) for stable paging.
    const pkCols = columns.filter((c) => c.pk).map((c) => `"${c.name}"`);
    const orderBy = pkCols.length ? pkCols.join(", ") : "ctid";
    const { rows } = await runSelect(
      `SELECT * FROM "${name}" ORDER BY ${orderBy} LIMIT ${PAGE_SIZE} OFFSET ${offset}`,
      PAGE_SIZE
    );
    return Response.json({
      name,
      columns: columns.map((c) => ({ name: c.name, type: c.type, pk: c.pk })),
      rows,
      page,
      pageSize: PAGE_SIZE,
      total,
      totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
