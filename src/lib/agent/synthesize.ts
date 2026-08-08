import { SystemMessage, HumanMessage } from "@langchain/core/messages";
import { z } from "zod";
import { routerModel, synthModel, ROUTER_MODEL, SYNTH_MODEL } from "./models";
import { usageOf, type UsageEntry } from "./usage";
import { timeContext, NON_TECHNICAL_AUDIENCE } from "./schema-prompt";
import type { QueryResult } from "../db";

type OnUsage = (u: UsageEntry | null) => void;

// Layer C: cap how many rows reach the summary/chart writer (NOT the table — the UI
// table always renders the full result). Kept high so the analyst reads the whole
// result for typical sizes and its totals match the table; only very large results
// get sampled, and when they do the analyst is told the true total (see streamSummary).
export const DISPLAY_ROW_CAP = 100;
export type DisplayResult = QueryResult & { totalRowCount: number; displayNote: string };

/** Capped view of a result for display: at most `cap` rows + the true total +
 *  a human-readable note when rows were cut. Does not mutate the original. */
export function shapeForDisplay(result: QueryResult, cap: number = DISPLAY_ROW_CAP): DisplayResult {
  const total = result.rowCount ?? result.rows.length;
  const rows = result.rows.slice(0, cap);
  // The UI table renders the FULL result (all `total` rows), so the only case where
  // the user genuinely isn't seeing everything is when the QUERY itself hit the row
  // cap (result.truncated). The `cap` here only limits what the summary writer reads —
  // it must never surface as a user-facing "showing top N" note, or it contradicts the
  // table (which already shows every row).
  const displayNote = result.truncated
    ? `This is capped at the first ${total.toLocaleString()} rows — add a filter or narrow your question to see the rest.`
    : "";
  return {
    columns: result.columns,
    rows,
    rowCount: rows.length,
    totalRowCount: total,
    truncated: result.truncated,
    displayNote,
  };
}

// What kind of artifact the UI should render for a result set.
export const ArtifactSchema = z.object({
  kind: z.enum(["table", "bar", "line", "pie", "metric"]),
  title: z.string().describe("Short title for the artifact."),
  xKey: z.string().nullable().describe("For charts: the category/x-axis column name."),
  yKeys: z.array(z.string()).describe("Numeric column name(s) to plot, or to highlight for metric."),
});
export type ArtifactSpec = z.infer<typeof ArtifactSchema>;

/** Structured call deciding how to visualize the result (V3 prompt + 1-row guardrail). */
export async function decideArtifact(
  question: string,
  result: QueryResult,
  onUsage?: OnUsage
): Promise<ArtifactSpec> {
  if (result.rowCount === 0) return { kind: "table", title: "No results", xKey: null, yKeys: [] };

  // Layer C deterministic guardrail: a single row is never worth a bar/line/pie chart.
  if (result.rowCount === 1) {
    const numericCols = result.columns.filter(
      (c) => result.rows[0] && typeof result.rows[0][c] === "number"
    );
    if (numericCols.length) return { kind: "metric", title: "Result", xKey: null, yKeys: numericCols };
  }

  const inferFallback = (title: string): ArtifactSpec => {
    const numericCols = result.columns.filter((c) => result.rows.some((r) => typeof r[c] === "number"));
    const catCols = result.columns.filter((c) => !numericCols.includes(c));
    if (catCols.length >= 1 && numericCols.length >= 1 && result.rowCount <= 500) {
      const xKey = catCols[0];
      const cleanNumeric = numericCols.filter((k) => !/avg|variance|pct|percent|rank|total|diff/i.test(k));
      const yKeys = [cleanNumeric[0] || numericCols[0]];
      const isDate = /date|time|month|year|day|quarter/i.test(xKey) || /^\d{4}[-/]\d{2}/.test(String(result.rows[0]?.[xKey] || ""));
      const positive = result.rows.every((r) => Number(r[yKeys[0]]) >= 0);
      const kind = isDate ? "line" : (result.rowCount <= 10 && positive ? "bar" : "bar");
      return { kind, title, xKey, yKeys };
    }
    return { kind: "table", title, xKey: null, yKeys: [] };
  };

  const model = routerModel().withStructuredOutput(ArtifactSchema, { name: "artifact", includeRaw: true });
  const sys = new SystemMessage(
    "You are a Senior Data Visualization Architect. Choose the best artifact visualization:\n" +
    "- 'bar': Perfect for comparing categories (reps, products, divisions, stages, regions) against numeric metrics (commission, revenue, deals).\n" +
    "- 'pie': Great for part-to-whole distributions (up to 15 categories).\n" +
    "- 'line': Essential for time-series and trends over dates, months, or quarters.\n" +
    "- 'metric': Exactly 1 row and 1 numeric value.\n" +
    "- 'table': Use ONLY when data has no clear category/metric relationship or too many text columns.\n" +
    "IMPORTANT: Strongly prefer 'bar', 'pie', or 'line' over 'table' whenever there is at least one category/date column (xKey) and at least one numeric column (yKeys). For xKey, strongly prefer categorization dimensions (Product_Category, Lead_Source, Sales_Territory, Purchase_Method, etc.) over high-cardinality customer/deal names (Opportunity_Name, Deal_Name). xKey/yKeys MUST be exact column names from the result."
  );
  const user = new HumanMessage(
    `Question: ${question}\nColumns: ${result.columns.join(", ")}\n` +
    `Rows: ${result.rowCount}\n` +
    `Sample: ${JSON.stringify(result.rows.slice(0, 5))}`
  );
  try {
    const out = await model.invoke([sys, user]);
    onUsage?.(usageOf("Chart agent", ROUTER_MODEL, out.raw));
    const spec = out.parsed;
    const valid = (k: string) => result.columns.includes(k);
    let yKeys = spec.yKeys.filter(valid);
    if (yKeys.length > 1) {
      const primary = yKeys.filter((k) => !/avg|variance|pct|percent|rank|total|diff/i.test(k));
      if (primary.length > 0) yKeys = primary;
    }
    const xKey = spec.xKey && valid(spec.xKey) ? spec.xKey : null;
    if (spec.kind !== "table" && spec.kind !== "metric" && (!xKey || yKeys.length === 0)) {
      return inferFallback(spec.title || "Results");
    }
    if (spec.kind === "table") {
      const fb = inferFallback(spec.title || "Results");
      if (fb.kind !== "table") return fb;
    }
    return { ...spec, xKey, yKeys };
  } catch {
    return inferFallback("Results");
  }
}

/** Streams the natural-language summary (V3 write_summary prompt + audience). The
 *  `result` passed in should be the shaped (capped) view from shapeForDisplay. */
export async function* streamSummary(
  question: string,
  result: DisplayResult | QueryResult,
  sql: string,
  onUsage?: OnUsage
): AsyncGenerator<string> {
  const displayNote = "displayNote" in result ? result.displayNote : "";
  const total = "totalRowCount" in result ? result.totalRowCount : result.rows.length;
  const shown = result.rows.length;
  // Rows were capped for the summary writer only — the user still sees all `total`
  // rows in the table/export above.
  const sampled = total > shown;
  const sys = new SystemMessage(
    "You are a strategic business and data intelligence analyst. " + timeContext() + "\n" +
    "Provide a brief, high-impact executive summary of the SQL result in maximum 3 sentences or 2 concise bullet points.\n" +
    "Avoid dense walls of text or run-on sentences. Keep your wording sharp, clear, and easy to scan at a glance.\n" +
    "Strike a balance between the headline benchmark and strategic business takeaway: state the overall total/average first, then explain the key driver or outlier without listing individual rows.\n" +
    "The COMPLETE result is already displayed in an interactive table/chart above, so never repeat raw row numbers.\n" +
    "NEVER print or explain the raw SQL query. Do not explain how the query was filtered. Focus ONLY on the business insights.\n" +
    "Bold key figures, format money as USD ($). Use today's date above to label years correctly.\n" +
    "If given a sample of rows, describe patterns qualitatively without asking for the rest.\n" +
    NON_TECHNICAL_AUDIENCE
  );
  const note = sampled
    ? `\n\n(You are shown ${shown} of ${total} rows as a sample; the user already sees all ${total} rows above. Summarize the whole result — do not ask for the rest.)`
    : "";
  const user = new HumanMessage(
    `Question: ${question}\nSQL:\n${sql}\nRows: ${JSON.stringify(result.rows)}${note}`
  );

  const stream = await synthModel().stream([sys, user]);
  let lastUsage: UsageEntry | null = null;
  for await (const chunk of stream) {
    const u = usageOf("Analyst", SYNTH_MODEL, chunk);
    if (u) lastUsage = u;
    const text =
      typeof chunk.content === "string"
        ? chunk.content
        : Array.isArray(chunk.content)
          ? chunk.content.map((c) => ("text" in c ? c.text : "")).join("")
          : "";
    if (text) yield text;
  }
  if (displayNote) yield `\n\n*${displayNote}*`;
  onUsage?.(lastUsage);
}
