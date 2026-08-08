import { getPool, ensureSchema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Fixed headline metrics for the dashboard. Deliberately hardcoded (not
 * model-generated) so the numbers are stable and auditable.
 *
 * Data facts baked in here, all verified against this database:
 *  - flag columns are real booleans, so they compare to TRUE (not 1);
 *  - column names are CamelCase and must stay quoted;
 *  - 21% of commission rows (~$11.2M) have NO Opportunity_Id, and many linked
 *    deals have no install date. Anything filtered by date or product therefore
 *    EXCLUDES them — the response reports that coverage rather than hiding it;
 *  - only 111 of 402 payments join to a commission, so payment cards cannot be
 *    honestly filtered by division/product/date and say so.
 *
 * Filter values are never interpolated — they go through query parameters, and
 * division is additionally checked against the values that exist in the DB.
 */
type Fmt = "money" | "count" | "number";
type ChartKind = "bar" | "line" | "pie";

/** Which filters a card can honestly honour. */
type Applies = { period: boolean; division: boolean; product: boolean };

const ALL: Applies = { period: true, division: true, product: true };
const OPP_ONLY: Applies = { period: true, division: false, product: true };
const DIV_ONLY: Applies = { period: false, division: true, product: false };
const NONE: Applies = { period: false, division: false, product: false };

// ── filter parsing ──────────────────────────────────────────────────────────
const PRODUCTS: Record<string, string> = {
  solar: "Solar",
  roof: "Roof",
  battery: "Battery",
  rr: "R&R",
};

type Period = { key: string; label: string; start?: string; end?: string };

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function resolvePeriod(key: string): Period {
  const now = new Date();
  const y = now.getFullYear();
  switch (key) {
    case "this_year":
      return { key, label: `This year (${y})`, start: `${y}-01-01`, end: iso(now) };
    case "last_year":
      return { key, label: `Last year (${y - 1})`, start: `${y - 1}-01-01`, end: `${y - 1}-12-31` };
    case "last_12m": {
      const s = new Date(now);
      s.setMonth(s.getMonth() - 12);
      return { key, label: "Last 12 months", start: iso(s), end: iso(now) };
    }
    case "last_quarter": {
      const qStart = new Date(y, 3 * Math.floor(now.getMonth() / 3), 1);
      const end = new Date(qStart.getTime() - 86_400_000);
      const start = new Date(end.getFullYear(), 3 * Math.floor(end.getMonth() / 3), 1);
      return { key, label: "Last quarter", start: iso(start), end: iso(end) };
    }
    default:
      return { key: "all", label: "All time" };
  }
}

/** SQL builder for one card: assembles WHERE fragments from the active filters
 *  that the card actually supports, using bound parameters throughout. */
class Where {
  clauses: string[] = [];
  params: unknown[] = [];
  add(sql: string, ...vals: unknown[]) {
    // Renumber placeholders to this builder's parameter positions.
    let i = this.params.length;
    this.clauses.push(sql.replace(/\$\d+/g, () => `$${++i}`));
    this.params.push(...vals);
  }
  get sql() {
    return this.clauses.length ? " AND " + this.clauses.join(" AND ") : "";
  }
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const fresh = url.searchParams.get("fresh") === "1";
  const period = resolvePeriod(url.searchParams.get("period") ?? "all");
  const productKey = (url.searchParams.get("product") ?? "all").toLowerCase();
  const product = PRODUCTS[productKey];
  const divisionRaw = url.searchParams.get("division") ?? "all";

  const cacheKey = `${period.key}|${productKey}|${divisionRaw}`;
  if (!fresh) {
    const hit = _cache.get(cacheKey);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      return Response.json(hit.body, { headers: { "X-Cache": "hit" } });
    }
  }

  try {
    await ensureSchema();
    const pool = getPool();

    // Only accept a division that actually exists — no interpolation, and no
    // stale option surviving a schema reload.
    const divRes = await pool.query<{ v: string }>(
      `SELECT DISTINCT "Sales_Division" AS v FROM contact
       WHERE "Sales_Division" IS NOT NULL ORDER BY 1`
    );
    const divisions = divRes.rows.map((r) => r.v);
    const division = divisions.includes(divisionRaw) ? divisionRaw : undefined;

    const active = {
      period: period.key !== "all",
      division: !!division,
      product: !!product,
    };
    const anyActive = active.period || active.division || active.product;
    // Date/product filtering has to reach the opportunity, which excludes
    // commissions that aren't tied to an installed deal.
    const needsOpp = active.period || active.product;

    /** Build the filtered FROM/WHERE for commission-based cards. */
    const commissionFrom = (a: Applies) => {
      const w = new Where();
      let from = `FROM commission cm JOIN contact c ON cm."Contact_Id" = c."Contact_Id"`;
      if (needsOpp && (a.period || a.product)) {
        from += ` JOIN opportunity o ON cm."Opportunity_Id" = o."Opportunity_Id"`;
        if (active.period && a.period) {
          w.add(`o."Actual_Install_Date" BETWEEN $1::date AND $2::date`, period.start, period.end);
        }
        if (active.product && a.product) {
          w.add(`o."Product_Category" ILIKE $1`, `%${product}%`);
        }
      }
      if (active.division && a.division) w.add(`c."Sales_Division" = $1`, division);
      return { from, where: w };
    };

    /** Build the filtered FROM/WHERE for opportunity-only cards. */
    const oppFrom = (a: Applies) => {
      const w = new Where();
      if (active.period && a.period) {
        w.add(`o."Actual_Install_Date" BETWEEN $1::date AND $2::date`, period.start, period.end);
      }
      if (active.product && a.product) w.add(`o."Product_Category" ILIKE $1`, `%${product}%`);
      return { from: `FROM opportunity o`, where: w };
    };

    /** Which active filters a card is NOT honouring, so the UI can say so. */
    const ignored = (a: Applies) =>
      (["period", "division", "product"] as const).filter((k) => active[k] && !a[k]);

    // ── tiles ────────────────────────────────────────────────────────────────
    type TileDef = { key: string; label: string; hint?: string; format: Fmt; applies: Applies;
                     build: () => { sql: string; params: unknown[] } };

    const commissionAgg = (expr: string, a: Applies, extra = "") => () => {
      const { from, where } = commissionFrom(a);
      return { sql: `SELECT ${expr} AS v ${from} WHERE TRUE${where.sql}${extra}`, params: where.params };
    };
    const oppAgg = (expr: string, a: Applies, extra = "") => () => {
      const { from, where } = oppFrom(a);
      return { sql: `SELECT ${expr} AS v ${from} WHERE TRUE${where.sql}${extra}`, params: where.params };
    };

    const TILES: TileDef[] = [
      { key: "total_commission", label: "Total commission", format: "money", applies: ALL,
        build: commissionAgg(`COALESCE(SUM(cm."Commission_Amount"),0)`, ALL) },
      { key: "commission_records", label: "Commission records", format: "count", applies: ALL,
        build: commissionAgg(`COUNT(*)`, ALL) },
      { key: "avg_per_rep", label: "Avg per rep", format: "money", applies: ALL,
        hint: "Total commission divided across every rep with a record in scope",
        build: () => {
          const { from, where } = commissionFrom(ALL);
          return {
            sql: `SELECT COALESCE(AVG(t.s),0) AS v FROM (
                    SELECT cm."Contact_Id", SUM(cm."Commission_Amount") s
                    ${from} WHERE TRUE${where.sql} GROUP BY 1) t`,
            params: where.params,
          };
        } },
      { key: "reclaims", label: "Reclaims / clawbacks", format: "money", applies: ALL,
        hint: "Negative commission adjustments",
        build: commissionAgg(`COALESCE(SUM(cm."Commission_Amount"),0)`, ALL,
          ` AND cm."Commission_Amount" < 0`) },

      { key: "active_reps", label: "Active reps", format: "count", applies: DIV_ONLY,
        build: () => {
          const w = new Where();
          if (active.division) w.add(`"Sales_Division" = $1`, division);
          return { sql: `SELECT COUNT(*) AS v FROM contact
                         WHERE "Employment_Status" = 'Active'${w.sql}`, params: w.params };
        } },
      { key: "club_members", label: "Club members", format: "count", applies: DIV_ONLY,
        build: () => {
          const w = new Where();
          if (active.division) w.add(`c."Sales_Division" = $1`, division);
          return { sql: `SELECT COUNT(DISTINCT m."Contact_Id") AS v
                         FROM contact_rate_incentive_modifier m
                         JOIN contact c ON m."Contact_Id" = c."Contact_Id"
                         WHERE m."Club_Level" IS NOT NULL AND m."Active_Ind" = TRUE${w.sql}`,
                   params: w.params };
        } },
      { key: "opportunities", label: "Opportunities", format: "count", applies: OPP_ONLY,
        build: oppAgg(`COUNT(*)`, OPP_ONLY) },
      { key: "installed", label: "Installed deals", format: "count", applies: OPP_ONLY,
        build: oppAgg(`COUNT(*)`, OPP_ONLY, ` AND o."Actual_Install_Date" IS NOT NULL`) },

      { key: "total_kw", label: "Installed capacity (kW)", format: "number", applies: OPP_ONLY,
        build: oppAgg(`COALESCE(SUM(o."System_Size_kWdc"),0)`, OPP_ONLY,
          ` AND o."Actual_Install_Date" IS NOT NULL`) },
      { key: "finalized", label: "Finalized commissions", format: "count", applies: ALL,
        build: commissionAgg(`COUNT(*)`, ALL, ` AND cm."Commission_Finalized" = TRUE`) },
      { key: "approved_payments", label: "Approved payments", format: "money", applies: NONE,
        hint: "Payments rarely link back to a commission, so filters are not applied here",
        build: () => ({
          sql: `SELECT COALESCE(SUM(p."Amount"),0) AS v FROM payment p
                JOIN payment_status s ON p."Payment_Status_Id" = s."Payment_Status_Id"
                WHERE s."Payment_Status_Name" = 'Approved'`, params: [] }) },
      { key: "pending_payments", label: "Not yet approved", format: "money", applies: NONE,
        hint: "Payments created, on hold or rejected",
        build: () => ({
          sql: `SELECT COALESCE(SUM(p."Amount"),0) AS v FROM payment p
                JOIN payment_status s ON p."Payment_Status_Id" = s."Payment_Status_Id"
                WHERE s."Payment_Status_Name" <> 'Approved'`, params: [] }) },
    ];

    // ── charts ───────────────────────────────────────────────────────────────
    type ChartDef = { key: string; label: string; kind: ChartKind; format: Fmt; applies: Applies;
                      build: () => { sql: string; params: unknown[] } };

    const CHARTS: ChartDef[] = [
      { key: "monthly", label: "Commission over time", kind: "line", format: "money", applies: ALL,
        build: () => {
          // Always needs the opportunity for its month, whatever is filtered.
          const w = new Where();
          if (active.period) {
            w.add(`o."Actual_Install_Date" BETWEEN $1::date AND $2::date`, period.start, period.end);
          }
          if (active.product) w.add(`o."Product_Category" ILIKE $1`, `%${product}%`);
          if (active.division) w.add(`c."Sales_Division" = $1`, division);
          return {
            sql: `SELECT to_char(date_trunc('month', o."Actual_Install_Date"),'Mon YYYY') AS label,
                         date_trunc('month', o."Actual_Install_Date") AS ord,
                         COALESCE(SUM(cm."Commission_Amount"),0) AS value
                  FROM commission cm
                  JOIN opportunity o ON cm."Opportunity_Id" = o."Opportunity_Id"
                  JOIN contact c ON cm."Contact_Id" = c."Contact_Id"
                  WHERE o."Actual_Install_Date" IS NOT NULL${w.sql}
                  GROUP BY 1,2 ORDER BY ord DESC LIMIT 18`,
            params: w.params,
          };
        } },
      { key: "byDivision", label: "Commission by division", kind: "bar", format: "money", applies: ALL,
        build: () => {
          const { from, where } = commissionFrom(ALL);
          return { sql: `SELECT c."Sales_Division" AS label,
                                COALESCE(SUM(cm."Commission_Amount"),0) AS value
                         ${from} WHERE c."Sales_Division" IS NOT NULL${where.sql}
                         GROUP BY 1 ORDER BY value DESC LIMIT 8`, params: where.params };
        } },
      { key: "byType", label: "Commission by type", kind: "pie", format: "money", applies: ALL,
        build: () => {
          const { from, where } = commissionFrom(ALL);
          // Pie slices must be non-negative, so loss-making types are excluded.
          return { sql: `SELECT t."Commission_Type_Name" AS label,
                                COALESCE(SUM(cm."Commission_Amount"),0) AS value
                         ${from} JOIN commission_type t ON cm."Commission_Type_Id" = t."Commission_Type_Id"
                         WHERE TRUE${where.sql}
                         GROUP BY 1 HAVING SUM(cm."Commission_Amount") > 0
                         ORDER BY value DESC LIMIT 8`, params: where.params };
        } },
      { key: "topReps", label: "Top 10 reps by commission", kind: "bar", format: "money", applies: ALL,
        build: () => {
          const { from, where } = commissionFrom(ALL);
          return { sql: `SELECT c."Contact_Name" AS label,
                                COALESCE(SUM(cm."Commission_Amount"),0) AS value
                         ${from} WHERE c."Contact_Name" IS NOT NULL${where.sql}
                         GROUP BY 1 ORDER BY value DESC LIMIT 10`, params: where.params };
        } },
      { key: "territories", label: "Top territories by commission", kind: "bar", format: "money", applies: ALL,
        build: () => {
          const w = new Where();
          if (active.period) {
            w.add(`o."Actual_Install_Date" BETWEEN $1::date AND $2::date`, period.start, period.end);
          }
          if (active.product) w.add(`o."Product_Category" ILIKE $1`, `%${product}%`);
          if (active.division) w.add(`c."Sales_Division" = $1`, division);
          return { sql: `SELECT o."Sales_Territory" AS label,
                                COALESCE(SUM(cm."Commission_Amount"),0) AS value
                         FROM commission cm
                         JOIN opportunity o ON cm."Opportunity_Id" = o."Opportunity_Id"
                         JOIN contact c ON cm."Contact_Id" = c."Contact_Id"
                         WHERE o."Sales_Territory" IS NOT NULL${w.sql}
                         GROUP BY 1 ORDER BY value DESC LIMIT 8`, params: w.params };
        } },
      { key: "productMix", label: "Deals by product", kind: "pie", format: "count", applies: OPP_ONLY,
        build: () => {
          const { from, where } = oppFrom(OPP_ONLY);
          return { sql: `SELECT o."Product_Category" AS label, COUNT(*)::int AS value
                         ${from} WHERE o."Product_Category" IS NOT NULL${where.sql}
                         GROUP BY 1 ORDER BY value DESC LIMIT 6`, params: where.params };
        } },
      { key: "payStatus", label: "Payments by status", kind: "pie", format: "count", applies: NONE,
        build: () => ({
          sql: `SELECT s."Payment_Status_Name" AS label, COUNT(*)::int AS value
                FROM payment p JOIN payment_status s ON p."Payment_Status_Id" = s."Payment_Status_Id"
                GROUP BY 1 ORDER BY value DESC`, params: [] }) },
    ];

    // A failing card must never blank the dashboard.
    const tiles = await Promise.all(
      TILES.map(async (t) => {
        const base = { key: t.key, label: t.label, hint: t.hint, format: t.format, ignored: ignored(t.applies) };
        try {
          const { sql, params } = t.build();
          const r = await pool.query(sql, params as never[]);
          return { ...base, value: Number(r.rows[0]?.v ?? 0) };
        } catch {
          return { ...base, value: null };
        }
      })
    );

    const charts = await Promise.all(
      CHARTS.map(async (c) => {
        const base = { key: c.key, label: c.label, kind: c.kind, format: c.format, ignored: ignored(c.applies) };
        try {
          const { sql, params } = c.build();
          const r = await pool.query(sql, params as never[]);
          let rows = r.rows.map((x: { label: string; value: string }) => ({
            label: String(x.label ?? "—"),
            value: Number(x.value),
          }));
          if (c.key === "monthly") rows = rows.reverse(); // back to chronological
          return { ...base, rows };
        } catch {
          return { ...base, rows: [] };
        }
      })
    );

    // How much commission a date/product filter necessarily leaves out. Reported
    // rather than hidden, because ~21% of commission has no linked opportunity.
    let coverage: { included: number; total: number } | null = null;
    if (needsOpp) {
      try {
        const { from, where } = commissionFrom(ALL);
        const inc = await pool.query(
          `SELECT COALESCE(SUM(cm."Commission_Amount"),0) AS v ${from} WHERE TRUE${where.sql}`,
          where.params as never[]
        );
        const tot = await pool.query(`SELECT COALESCE(SUM("Commission_Amount"),0) AS v FROM commission`);
        coverage = { included: Number(inc.rows[0].v), total: Number(tot.rows[0].v) };
      } catch {
        /* coverage is advisory */
      }
    }

    const body = {
      tiles,
      charts,
      coverage,
      filters: {
        period: period.key,
        periodLabel: period.label,
        division: division ?? "all",
        product: productKey in PRODUCTS ? productKey : "all",
        anyActive,
        options: {
          periods: [
            { key: "all", label: "All time" },
            { key: "this_year", label: resolvePeriod("this_year").label },
            { key: "last_year", label: resolvePeriod("last_year").label },
            { key: "last_quarter", label: "Last quarter" },
            { key: "last_12m", label: "Last 12 months" },
          ],
          divisions,
          products: Object.entries(PRODUCTS).map(([key, label]) => ({ key, label })),
        },
      },
      generatedAt: new Date().toISOString(),
    };
    _cache.set(cacheKey, { at: Date.now(), body });
    return Response.json(body, { headers: { "X-Cache": "miss" } });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

// A dashboard doesn't need to be real-time and this fires ~20 queries. Cache per
// filter combination so a refresh doesn't hammer a database that is also being
// loaded into. `?fresh=1` bypasses it.
const CACHE_TTL_MS = 60_000;
const _cache = new Map<string, { at: number; body: unknown }>();
