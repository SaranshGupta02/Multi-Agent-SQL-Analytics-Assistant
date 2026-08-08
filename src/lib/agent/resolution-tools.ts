// V5-final port: the SQL-generation agent's tools.
//
// V5-final inverts the V4 design: instead of 5 auto-resolving resolve_* tools, the
// agent gets 9 pure DATA-FETCHER tools (get_*) that return each category's options
// as JSON — no resolution, no UI — plus ONE human-in-the-loop tool (ask_user).
//
// The agent's ambiguity-mapping prompt tells it to evaluate all 9 categories, call
// the relevant get_* to see options, auto-resolve when the question is clear, and
// call ask_user only when genuinely stuck — writing its own natural question and
// passing a 2-4 option subset. ask_user is NOT executed here: the graph intercepts
// the call, suspends the request, shows the question in the UI, and resumes the
// tool loop with the user's answer (the message array is the checkpoint).

import { tool, type StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod";
import { CLARIFY_FLAT, CLARIFY_DATE, avail, type ClarifyOption } from "./clarify-lookup";
import { qualifyFragment } from "./identifiers";
import { catalogValues } from "./value-catalog";
import { getPool, isTableName, getColumns } from "../db";

/** Convert a CLARIFY option map to the clean list the agent sees. */
function buildOpts(options: Record<string, ClarifyOption>, includeWho = false) {
  const a = avail(options);
  return Object.entries(a).map(([key, v]) => {
    const opt: Record<string, string> = { key, label: v.label, resolves_to: v.sql };
    if (includeWho && v.who && v.who !== "--" && v.who !== "") opt.who_pays = v.who;
    return opt;
  });
}

/** Build the 10 tools bound to the SQL model: 9 get_* fetchers + ask_user. */
export function buildSqlTools(): StructuredToolInterface[] {
  const getDateOptions = tool(
    async ({ context }: { context: string }) => {
      const key = (context ?? "").toLowerCase().trim();
      const ctxKey = key && CLARIFY_DATE.contexts[key] ? key : "commission";
      const ctx = CLARIFY_DATE.contexts[ctxKey];
      return JSON.stringify({
        context: ctxKey, label: ctx.label, note: ctx.note,
        options: buildOpts(ctx.options, true), default: ctx.default,
      });
    },
    {
      name: "get_date_options",
      description:
        "Returns available date-column options for a context. context is one of " +
        "'commission', 'payment', 'pipeline', 'rep', or '' (defaults to commission). " +
        "AUTO-RESOLVE without ask_user when the date is obvious: 'lead generator'/'outreach'/'demo' " +
        "-> demo_date; 'battery' -> battery_install_date; 'roofing' -> roofing_install_date; " +
        "'r&r'/'reinstall' -> reinstall_date; 'trinity'/'solar install' -> actual_install_date; " +
        "'contract signed' -> date_contract_signed. Returns JSON with options[].resolves_to = exact column.",
      schema: z.object({ context: z.string().describe("commission | payment | pipeline | rep | ''") }),
    }
  );

  const getMetricOptions = tool(
    async () => {
      const cat = CLARIFY_FLAT.metric;
      return JSON.stringify({ label: cat.label, note: cat.note, options: buildOpts(cat.options), default: cat.default });
    },
    {
      name: "get_metric_options",
      description:
        "Returns available financial-figure options. AUTO-RESOLVE (skip ask_user) when clear: " +
        "'commission earned'/'gross'/'total commission' -> SUM(commission_amount); 'net'/'after deductions' " +
        "-> gross minus reductions; 'approved payments'/'paid out' -> SUM(payment.amount) WHERE approved; " +
        "'deal count'/'how many deals' -> COUNT(opportunity_id). Returns JSON; resolves_to = SELECT expression.",
      schema: z.object({}),
    }
  );

  const getProductOptions = tool(
    async () => {
      const cat = CLARIFY_FLAT.product;
      return JSON.stringify({ label: cat.label, note: cat.note, options: buildOpts(cat.options), default: cat.default });
    },
    {
      name: "get_product_options",
      description:
        "Returns product-line filter options. AUTO-RESOLVE when explicit: 'solar' -> ILIKE '%Solar%'; " +
        "'roofing' -> '%Roof%'; 'battery' -> '%Battery%'; 'r&r'/'reinstall' -> '%R&R%'. " +
        "Returns JSON; resolves_to = WHERE fragment.",
      schema: z.object({}),
    }
  );

  const getRepRoleOptions = tool(
    async () => {
      const cat = CLARIFY_FLAT.rep_role;
      const a = avail(cat.options);
      const opts = Object.entries(a).map(([key, v]) => {
        const sql = v.sql;
        // Join SQL is handed to the agent verbatim, so it must carry the DB's
        // real column casing/quoting.
        let joinSql: string;
        if (sql.includes("->")) {
          const [tbl, col] = sql.split("->")[0].trim().split(".");
          joinSql = qualifyFragment(`JOIN contact c ON ${tbl}.${col} = contact.contact_id`).replace(
            /\bcontact\.(?="|\w)/g,
            "c."
          );
        } else if (sql.includes("GROUP BY")) {
          joinSql = qualifyFragment(
            "JOIN commission_rule cr ON commission.commission_rule_id = commission_rule.commission_rule_id " +
              "JOIN commission_rule_trigger crt ON commission_rule.commission_rule_trigger_id = commission_rule_trigger.commission_rule_trigger_id"
          )
            .replace(/\bcommission_rule_trigger\.(?="|\w)/g, "crt.")
            .replace(/\bcommission_rule\.(?="|\w)/g, "cr.");
        } else {
          joinSql = qualifyFragment(
            "JOIN contact c ON commission.contact_id = contact.contact_id"
          ).replace(/\bcontact\.(?="|\w)/g, "c.");
        }
        const nameCol = qualifyFragment("contact.contact_name").replace(/^contact\./, "c.");
        return { key, label: v.label, resolves_to: qualifyFragment(sql), join_sql: joinSql, name_select: nameCol };
      });
      return JSON.stringify({ label: cat.label, note: cat.note, options: opts, default: cat.default });
    },
    {
      name: "get_rep_role_options",
      description:
        "Returns rep-role options with the exact JOIN for each. AUTO-RESOLVE when a role is named " +
        "('lead generator', 'trinity', 'roofing salesperson', 'battery salesperson', 'sdr', 'all reps'). " +
        "Use join_sql EXACTLY — do NOT add a WHERE filtering the same FK column. Returns JSON.",
      schema: z.object({}),
    }
  );

  const getDivisionOptions = tool(
    async () => {
      const cat = CLARIFY_FLAT.division;
      const a = avail(cat.options);
      const opts = Object.entries(a).map(([key, v]) => {
        let dateCol: string, dateRule: string;
        if (v.label.includes("Outreach")) {
          dateCol = "demo_date"; dateRule = "Outreach: use demo_date";
        } else if (key === "1") {
          dateCol = "USE_CASE_EXPRESSION"; dateRule = "Direct+Traditional: actual_install_date, Outreach: demo_date";
        } else {
          dateCol = "actual_install_date"; dateRule = "Direct/Traditional: use actual_install_date";
        }
        return { key, label: v.label, resolves_to: v.sql, date_column: dateCol, date_rule: dateRule };
      });
      return JSON.stringify({ label: cat.label, note: cat.note, options: opts, default: cat.default });
    },
    {
      name: "get_division_options",
      description:
        "Returns sales-division options with the correct date column per division (business rule: " +
        "Direct/Traditional -> actual_install_date, Outreach -> demo_date). When date_column = " +
        "USE_CASE_EXPRESSION, write a CASE covering all divisions. Returns JSON.",
      schema: z.object({}),
    }
  );

  const getPaymentStatusOptions = tool(
    async () => {
      const cat = CLARIFY_FLAT.payment_status;
      return JSON.stringify({ label: cat.label, note: cat.note, options: buildOpts(cat.options), default: cat.default });
    },
    {
      name: "get_payment_status_options",
      description:
        "Returns payment-status filter options. AUTO-RESOLVE: 'approved'/'paid' -> Approved; " +
        "'all payments' -> no filter. Returns JSON; resolves_to = WHERE fragment.",
      schema: z.object({}),
    }
  );

  const getEmploymentOptions = tool(
    async () => {
      const cat = CLARIFY_FLAT.employment;
      return JSON.stringify({ label: cat.label, note: cat.note, options: buildOpts(cat.options), default: cat.default });
    },
    {
      name: "get_employment_options",
      description:
        "Returns employment-status filter options. AUTO-RESOLVE: 'active'/'current reps' -> Active; " +
        "'all reps' (no qualifier) -> no filter; 'former'/'inactive' -> Inactive/Not Active. Returns JSON.",
      schema: z.object({}),
    }
  );

  const getStageOptions = tool(
    async () => {
      const cat = CLARIFY_FLAT.stage;
      return JSON.stringify({ label: cat.label, note: cat.note, options: buildOpts(cat.options), default: cat.default });
    },
    {
      name: "get_stage_options",
      description: "Returns deal-stage filter options (pipeline / in-progress / complete / lost). Returns JSON.",
      schema: z.object({}),
    }
  );

  const getLocationOptions = tool(
    async () => {
      const cat = CLARIFY_FLAT.location;
      return JSON.stringify({ label: cat.label, note: cat.note, options: buildOpts(cat.options), default: cat.default });
    },
    {
      name: "get_location_options",
      description:
        "Returns location/territory field options. AUTO-RESOLVE: 'territory'/'region' -> " +
        "opportunity.sales_territory; 'office' -> contact.sales_office. Returns JSON.",
      schema: z.object({}),
    }
  );

  // V6: on-demand value lookup (replaces the in-loop ask_user HITL tool —
  // clarification now happens BEFORE this agent runs, in the batched gate).
  const getColumnValues = tool(
    async ({ table, column }: { table: string; column: string }) => {
      const t = table.trim();
      const c = column.trim();
      if (!isTableName(t)) return JSON.stringify({ error: `unknown table ${t}` });
      let cols: string[];
      try {
        cols = getColumns(t).map((x) => x.name);
      } catch {
        return JSON.stringify({ error: `schema unavailable for ${t}` });
      }
      if (!cols.includes(c)) return JSON.stringify({ error: `no column ${c} on ${t}. Columns: ${cols.join(", ")}` });
      const cached = catalogValues(t, c);
      if (cached) return JSON.stringify({ table: t, column: c, values: cached });
      try {
        // identifiers must be quoted — this database uses mixed-case names
        const r = await getPool().query(`SELECT DISTINCT "${c}" AS v FROM "${t}" WHERE "${c}" IS NOT NULL LIMIT 40`);
        return JSON.stringify({ table: t, column: c, values: r.rows.map((x) => String(x.v)) });
      } catch (e) {
        return JSON.stringify({ error: String(e).slice(0, 200) });
      }
    },
    {
      name: "get_column_values",
      description:
        "Return the real DISTINCT values of a column (up to 40). Call this whenever you need a string " +
        "literal for a WHERE filter and it is not already in the VALUES section of the schema — never " +
        "invent a value.",
      schema: z.object({
        table: z.string().describe("Table name, e.g. plan_header"),
        column: z.string().describe("Column name, e.g. plan_name"),
      }),
    }
  );

  return [
    getDateOptions, getMetricOptions, getProductOptions, getRepRoleOptions, getDivisionOptions,
    getPaymentStatusOptions, getEmploymentOptions, getStageOptions, getLocationOptions, getColumnValues,
  ];
}
