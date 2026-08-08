// V6-final replica of the LangGraph pipeline (ported from
// OneReport_Chatbot_V6___final___.ipynb).
//
// Flow: route -> loadSchema -> ambiguityMap -> clarify (batched gate, ⇄ suspends
//       for the form) -> generateSql -> validateSql (pre-flight) -> sqlReview
//       (auto) -> executeSql (0-row diagnosis)
//
// Detection is structural: ONE mapper call returns a forced verdict per category.
// All independent ambiguous categories are asked together (Round 1); the date
// column (trimmed by product/division) + timeframe follow in Round 2. Resolved
// answers become a hard contract the generated SQL is deterministically checked
// against. The SQL agent has NO ask_user — it only writes SQL under constraints.
import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { SystemMessage, HumanMessage, ToolMessage, type AIMessage, type BaseMessage } from "@langchain/core/messages";
import { z } from "zod";
import { routerModel, sqlToolModel, ROUTER_MODEL, SQL_MODEL } from "./models";
import { buildSqlTools } from "./resolution-tools";
import {
  tableCatalog, schemaFor, expandWithNeighbors, timeContext,
  NON_TECHNICAL_AUDIENCE, DB_NAME,
} from "./schema-prompt";
import {
  runAmbiguityMapper, resolveHybrid, buildContract, resolutionConditions,
  probeCount, diagnoseZero, applyConfig, forbiddenFilters, violatedFilters,
  type AmbMap, type FormQuestion, type Resolutions, type Config,
  type Sources, type Reasons, type DecidedItem, type PriorTurn,
} from "./ambiguity";
import {
  matchedBusinessRules, blockedRules, blockedMessage, businessRulesBlock,
  businessRuleTables, bindingTokens, tablesInFragment,
} from "./business-rules";
import { catalogValues, ensureValueCatalog } from "./value-catalog";
import { referencedTables } from "../sql-columns";
import { validateSelect } from "../sql-guard";
import { runSelect, dryRun, listTables, isTableName, getColumns, type QueryResult } from "../db";
import { stripInternalColumns } from "./output-columns";
import { usageOf, type UsageEntry } from "./usage";

export type ChatTurn = { role: "user" | "assistant"; content: string };
export type Decision = "query" | "answer" | "refuse";

const MAX_SQL_ATTEMPTS = 3; // V6: was 2
const MAX_SCHEMA_EXPANSIONS = 2;
const MAX_TOOL_ITERS = 8;

const State = Annotation.Root({
  question: Annotation<string>,
  history: Annotation<ChatTurn[]>({ reducer: (_a, b) => b, default: () => [] }),
  decision: Annotation<Decision>,
  routerMessage: Annotation<string>,
  complex: Annotation<boolean>({ reducer: (_a, b) => b, default: () => false }),
  tables: Annotation<string[]>({ reducer: (_a, b) => b, default: () => [] }),
  schemaTables: Annotation<string[]>({ reducer: (_a, b) => b, default: () => [] }),
  needMoreTables: Annotation<string[]>({ reducer: (_a, b) => b, default: () => [] }),
  schemaExpansions: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }),
  // ── V6 batched clarification ────────────────────────────────────────────────
  ambiguityMap: Annotation<AmbMap>({ reducer: (_a, b) => b, default: () => ({}) }),
  clarifySelections: Annotation<Resolutions>({ reducer: (_a, b) => b, default: () => ({}) }),
  config: Annotation<Config>({ reducer: (_a, b) => b, default: () => ({}) }),
  // Earlier turns in this chat, oldest first (the client sends at most 3).
  // Names only — question, resolutions, SQL, column names, summary. No rows.
  priorTurns: Annotation<PriorTurn[]>({ reducer: (_a, b) => b, default: () => [] }),
  appliedDefaults: Annotation<string[]>({ reducer: (_a, b) => b, default: () => [] }),
  awaitingClarify: Annotation<boolean>({ reducer: (_a, b) => b, default: () => false }),
  clarifyRound: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }),
  clarifyQuestions: Annotation<FormQuestion[]>({ reducer: (_a, b) => b, default: () => [] }),
  resolutions: Annotation<Resolutions>({ reducer: (_a, b) => b, default: () => ({}) }),
  sources: Annotation<Sources>({ reducer: (_a, b) => b, default: () => ({}) }),
  reasons: Annotation<Reasons>({ reducer: (_a, b) => b, default: () => ({}) }),
  clarifyConfirming: Annotation<boolean>({ reducer: (_a, b) => b, default: () => false }),
  clarifyDecided: Annotation<DecidedItem[]>({ reducer: (_a, b) => b, default: () => [] }),
  resolvedText: Annotation<string>({ reducer: (_a, b) => b, default: () => "" }),
  mustTokens: Annotation<string[]>({ reducer: (_a, b) => b, default: () => [] }),
  probeConds: Annotation<Array<[string, string]>>({ reducer: (_a, b) => b, default: () => [] }),
  probeZero: Annotation<boolean>({ reducer: (_a, b) => b, default: () => false }),
  zeroReason: Annotation<string>({ reducer: (_a, b) => b, default: () => "" }),
  // The ambiguity mapper is fired concurrently with the router (it only needs the
  // question), so its ~6s overlaps the router's instead of following it.
  ambTask: Annotation<AmbTask | null>({ reducer: (_a, b) => b, default: () => null }),
  sql: Annotation<string>,
  explanation: Annotation<string>,
  sqlError: Annotation<string>,
  attempts: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }),
  result: Annotation<QueryResult | null>({ reducer: (_a, b) => b, default: () => null }),
  usage: Annotation<UsageEntry[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
});
export type GraphState = typeof State.State;

function historyText(history: ChatTurn[]): string {
  if (!history.length) return "(no prior conversation)";
  return history.slice(-6).map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content}`).join("\n");
}

/** The most recent earlier turn, or null on the first question of a chat. */
function lastTurn(state: GraphState): PriorTurn | null {
  const t = state.priorTurns ?? [];
  return t.length ? t[t.length - 1] : null;
}

/**
 * Earlier turns rendered for a prompt.
 *
 * This is what makes a follow-up work at all. Carrying the resolutions alone is
 * not enough: a filter like the PPA-bonus commission rule was never a category
 * — it lives in the QUERY TEXT, resolved from the business dictionary. So the
 * previous SQL has to travel with it, or "now show me that per opportunity"
 * loses the PPA-bonus filter and silently returns every solar deal.
 *
 * Names only — never rows.
 */
function priorContextBlock(turns: PriorTurn[]): string {
  if (!turns.length) return "";
  const parts = turns.slice(-3).map((t, i) => {
    const lines = [`--- Earlier question ${i + 1}: ${t.question}`];
    const res = Object.entries(t.resolutions ?? {})
      .map(([c, r]) => `${c.replace(/_/g, " ")} = ${r.label}`)
      .join("; ");
    if (res) lines.push(`  settled then: ${res}`);
    if (t.sql) lines.push(`  the SQL that answered it:\n${t.sql.replace(/^/gm, "    ")}`);
    if (t.columns?.length) lines.push(`  columns shown: ${t.columns.join(", ")}`);
    if (typeof t.rowCount === "number") lines.push(`  rows returned: ${t.rowCount}`);
    return lines.join("\n");
  });
  return (
    "=== EARLIER IN THIS CONVERSATION ===\n" +
    parts.join("\n") +
    "\n\nThe latest question may BUILD ON the above (\"now show that per opportunity\", " +
    "\"break it down by rep\", \"same thing but monthly\"). When it does, keep every filter and " +
    "business rule from the earlier SQL — including ones that came from business terms and are " +
    "not listed as settled values — and change only what the new question asks to change. " +
    "If the new question is plainly about something else, ignore the above entirely.\n"
  );
}

type AmbTask = Promise<{ amb: AmbMap; usage: UsageEntry[] }>;

/** Prior turns for the mapper: questions and settled values only, no SQL — it
 *  needs to understand what "that commission" refers to, not write a query. */
function priorBrief(turns: PriorTurn[]): string {
  return turns
    .slice(-3)
    .map((t) => {
      const res = Object.entries(t.resolutions ?? {})
        .map(([c, r]) => `${c.replace(/_/g, " ")} = ${r.label}`)
        .join("; ");
      return `  Q: ${t.question}` + (res ? `\n     settled: ${res}` : "");
    })
    .join("\n");
}

/** Kick the ambiguity mapper off without awaiting it. */
function startAmbiguityMapper(question: string, brief = ""): AmbTask {
  const usage: UsageEntry[] = [];
  const p = runAmbiguityMapper(
    question,
    (u) => {
      if (u) usage.push(u);
    },
    brief
  ).then((amb) => ({ amb, usage }));
  p.catch(() => {}); // a rejection is re-thrown at the await in mapAmbiguityNode
  return p;
}

// ── router (V6: never clarifies — the batched gate owns all clarification) ────
async function routeNode(state: GraphState): Promise<Partial<GraphState>> {
  // F4/G6: the dictionary can say outright that a term's data is NOT IN DATASET
  // (today: "forge counter"). That convention has always been in the data and no
  // code has ever read it, so the pipeline did the one thing it must not — handed
  // the model a list of options and let it pick one, producing a confident answer
  // about something we do not hold. Say so instead, before spending any call.
  const blocked = blockedRules(matchedBusinessRules(state.question));
  if (blocked.length) {
    return {
      decision: "answer" as Decision,
      routerMessage: blockedMessage(blocked),
      tables: [],
      complex: false,
      usage: [],
    };
  }

  // Start the mapper first: it depends only on the question, so both LLM calls
  // are in flight at once. Wasted only when the router answers/refuses.
  const ambTask = startAmbiguityMapper(state.question, priorBrief(state.priorTurns ?? []));
  const hist = historyText(state.history);
  const names = listTables();
  const RouterSchema = z.object({
    action: z.enum(["query", "answer", "refuse"]),
    tables: z.array(z.enum(names as [string, ...string[]]))
      .describe("Minimal relevant table names (for query action)."),
    complex: z.boolean().describe("True for multi-table / heavy aggregation / unsure."),
    message: z.string().describe("Reply text for answer/refuse; empty for query."),
  });
  const model = routerModel().withStructuredOutput(RouterSchema, { name: "route", includeRaw: true });
  const sys = new SystemMessage(
    "You are the router for an assistant answering ONLY about: " + DB_NAME + ".\n\n" +
    "Available tables (name: what it holds):\n" + tableCatalog() + "\n\n" +
    timeContext() + "\n\n" +
    "Classify into: query (needs data; pick the MINIMAL relevant tables), " +
    "answer (greeting/what-can-you-do), refuse (off-topic).\n" +
    "NEVER ask for clarification — route all data questions directly to query. " +
    "The clarification gate downstream handles all ambiguity.\n" +
    "TIME SCOPE: always route to query — the time period is clarified downstream " +
    "in the follow-up round, not by you.\n" +
    "Set complex=true for multi-table / heavy-aggregation / unsure questions; " +
    "false for simple single-table lookups.\n" +
    NON_TECHNICAL_AUDIENCE +
    " This applies to the 'message' field (answer/refuse text) — " +
    "the 'tables' field can and should still use real table names internally."
  );
  const user = new HumanMessage("Recent:\n" + hist + "\n\nLatest: " + state.question);
  const out = await model.invoke([sys, user]);
  const u = usageOf("Routing agent", ROUTER_MODEL, out.raw);

  return {
    decision: out.parsed.action as Decision,
    tables: out.parsed.tables ?? [],
    complex: out.parsed.complex ?? false,
    routerMessage: out.parsed.message ?? "",
    ambTask,
    usage: u ? [u] : [],
  };
}

function loadSchemaNode(state: GraphState): Partial<GraphState> {
  // F5: the router is asked for the MINIMAL tables and is a non-deterministic
  // call, so it can simply omit one — and a table it omits is a table the SQL
  // agent has no columns for, which is when the agent guesses instead of asking
  // (a second, independent path to I3, and why the advance/payment_type clause
  // could vanish). The tables a matched business term needs are knowable without
  // a model, so they are unioned in rather than hoped for.
  const fromRules = businessRuleTables(matchedBusinessRules(state.question));
  return { schemaTables: expandWithNeighbors([...(state.tables ?? []), ...fromRules]) };
}

// ── V6 Ambiguity Mapper: one structured call, forced verdict on every category ─
async function ambiguityMapNode(state: GraphState): Promise<Partial<GraphState>> {
  // Normally already resolved — routeNode started it in parallel.
  const { amb, usage } = await (state.ambTask ??
    startAmbiguityMapper(state.question, priorBrief(state.priorTurns ?? [])));
  return { ambiguityMap: amb, ambTask: null, usage };
}

// ── V6 clarify gate: batched Round 1 / Round 2 over HTTP round-trips ──────────
async function clarifyNode(state: GraphState): Promise<Partial<GraphState>> {
  const selections = state.clarifySelections ?? {};
  const config = state.config ?? {};

  // Surface which saved defaults were auto-applied — only on the first pass
  // (selections empty) so multi-round clarifications don't re-announce them.
  const firstPass = Object.keys(selections).length === 0;
  const applied = firstPass ? applyConfig(state.ambiguityMap, config, state.question) : {};
  const appliedDefaults = Object.entries(applied).map(
    ([cat, r]) => `${cat.replace(/_/g, " ")}: ${r.label}`
  );

  const usage: UsageEntry[] = [];
  const outcome = await resolveHybrid(
    state.question,
    state.ambiguityMap,
    selections,
    config,
    (u) => {
      if (u) usage.push(u);
    },
    lastTurn(state)
  );
  if (outcome.kind === "ask") {
    return {
      awaitingClarify: true,
      clarifyRound: outcome.round,
      clarifyQuestions: outcome.questions,
      clarifyConfirming: outcome.confirming,
      clarifyDecided: outcome.decided,
      resolutions: outcome.resolutions,
      sources: outcome.sources,
      reasons: outcome.reasons,
      appliedDefaults,
      usage,
    };
  }
  const { text, mustTokens } = buildContract(outcome.resolutions);
  const conds = resolutionConditions(outcome.resolutions);
  const n = await probeCount(conds); // data-driven contradiction pre-check

  // F5, second half: the contract can require a table the router never picked —
  // the metric can force SUM(payment.Amount) while `payment` was not loaded, which
  // is exactly what screenshot 2 showed. Resolutions only exist after this node,
  // so the union happens here rather than in loadSchema.
  const fromResolutions: string[] = [];
  for (const r of Object.values(outcome.resolutions)) {
    for (const t of tablesInFragment(r?.sql ?? "")) {
      if (!fromResolutions.includes(t)) fromResolutions.push(t);
    }
  }

  return {
    awaitingClarify: false,
    clarifyQuestions: [],
    schemaTables: expandWithNeighbors([...(state.schemaTables ?? []), ...fromResolutions]),
    resolutions: outcome.resolutions,
    sources: outcome.sources,
    reasons: outcome.reasons,
    resolvedText: text,
    mustTokens,
    probeConds: conds,
    probeZero: n === 0,
    appliedDefaults,
    usage,
  };
}

// ── sql generation (V6: no ask_user — contract on top, checked afterwards) ────
function parseSqlResponse(text: string): { sql: string; requestTables: string[] } {
  let requestTables: string[] = [];
  for (const line of text.split("\n")) {
    const s = line.trim();
    if (s.toUpperCase().startsWith("REQUEST_TABLES:")) {
      requestTables = s.slice("REQUEST_TABLES:".length).split(",").map((t) => t.trim()).filter(Boolean);
      break;
    }
  }
  let sql = "";
  const upper = text.toUpperCase();
  if (upper.includes("SQL:")) {
    sql = text.slice(upper.indexOf("SQL:") + 4).trim();
  } else if (/```sql/i.test(text)) {
    sql = text.match(/```sql\s*([\s\S]*?)```/i)?.[1]?.trim() ?? "";
  } else if (text.includes("```")) {
    sql = text.match(/```\s*([\s\S]*?)```/)?.[1]?.trim() ?? "";
  } else {
    sql = text.match(/(SELECT\s+[\s\S]+)/i)?.[1]?.trim() ?? "";
  }
  return { sql: sql.replace(/;+\s*$/, "").trim(), requestTables };
}

/** Small edit-distance for "did you mean" suggestions in repair/pre-flight. */
function closeMatches(target: string, candidates: string[], n = 3): string[] {
  const t = target.toLowerCase();
  const dist = (a: string, b: string): number => {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++)
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return dp[a.length][b.length];
  };
  return candidates
    .map((c) => ({ c, d: dist(t, c.toLowerCase()) / Math.max(t.length, c.length) }))
    .filter((x) => x.d <= 0.5)
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .map((x) => x.c);
}

/** V6: error-aware repair — inject the valid columns/values, not just the error. */
function buildRepair(state: GraphState): string {
  const err = state.sqlError ?? "";
  let hint = "";
  const m = err.match(/column\s+(?:(\w+)\.)?(\w+)\s+does not exist/i);
  if (m) {
    const col = m[2];
    const close: string[] = [];
    const colLists: string[] = [];
    for (const t of state.schemaTables ?? []) {
      let cols: string[];
      try {
        cols = getColumns(t).map((c) => c.name);
      } catch {
        continue;
      }
      const cm = closeMatches(col, cols, 2);
      if (cm.length) close.push(`${t}: ${cm.join(", ")}`);
      colLists.push(`${t}: ${cols.join(", ")}`);
    }
    if (close.length) hint += "\nClosest real columns — " + close.join("; ");
    hint += "\nValid columns per table:\n  " + colLists.join("\n  ");
  }
  if (/relation\s+"?\w+"?\s+does not exist/i.test(err)) hint += "\nReal tables: " + listTables().join(", ");
  if (err.includes("not a real value")) hint += "\nUse ONLY values from the VALUES section or get_column_values.";
  return (
    `\n\nPrevious query FAILED: ${err}` +
    `\nFailed SQL:\n${state.sql ?? ""}` +
    hint +
    "\nRewrite the query fixing ONLY this problem, using identifiers and values that exist. " +
    "If you need a missing table, respond with REQUEST_TABLES: ..."
  );
}

async function generateSqlNode(state: GraphState): Promise<Partial<GraphState>> {
  // First point that actually needs the value catalog (VALUES block + preflight).
  // By now its build has overlapped the router/mapper/clarify calls.
  await ensureValueCatalog();
  const tools = buildSqlTools();
  const model = sqlToolModel().bindTools(tools);

  const repair = state.sqlError ? buildRepair(state) : "";
  const prior = priorContextBlock(state.priorTurns ?? []);

  // F4: the client's own definitions for the terms THIS question uses, promoted
  // from prose at the tail of the prompt to a contract at the top — and, below,
  // to must-tokens. Only rules the user has not overridden are included: F1's
  // forbidden columns are passed in so "overdue" cannot re-apply an unpaid-status
  // filter that the user explicitly set to "All statuses".
  const rules = matchedBusinessRules(state.question);
  const forbidden = forbiddenFilters(state.resolutions ?? {});
  const forbiddenColumns = forbidden.flatMap((f) => f.columns);
  const rulesBlock = businessRulesBlock(rules, forbiddenColumns);

  const sys = new SystemMessage(
    "You are a SQL generation agent for a solar company commission analytics database.\n" +
    "Your job: write ONE valid PostgreSQL SELECT using tools when needed.\n\n" +
    (prior ? prior + "\n" : "") +
    (rulesBlock ? rulesBlock + "\n" : "") +
    "=== RESOLVED BY THE USER (highest priority — read FIRST) ===\n" +
    ((state.resolvedText || "(nothing was ambiguous — the question fully specifies its own filters)") + "\n\n") +
    "Apply every RESOLVED item exactly — do not re-ask, re-decide, or contradict it.\n" +
    "SELF-CHECK before finalising: verify EVERY numbered RESOLVED line is reflected in the SQL " +
    "(the aggregate, each WHERE filter, and the date clause). If one is missing, fix the SQL first.\n\n" +
    schemaFor(state.schemaTables) +
    "\n\n=== SQL RULES ===\n" +
    "1. Single read-only SELECT. No semicolons. Always include LIMIT.\n" +
    // 2 used to restate the identifier-quoting rule here. It now lives in ONE
    // place — the GUIDANCE block above, derived from the live schema — because
    // two hardcoded copies drifted apart and ended up contradicting each other.
    "2. Follow the IDENTIFIER QUOTING rule in the GUIDANCE block above exactly; it is " +
    "generated from this database's real column names.\n" +
    "3. BOOLEAN COLUMNS are real booleans, not 0/1. Flags such as \"Commission_Finalized\", " +
    "\"Commission_Overridden\", \"Roof_Minimum_Commission_Ind\", \"Is_Deleted\" and \"Active_Ind\" " +
    "must be compared with TRUE/FALSE (… = TRUE), never = 1 or = 0 — that raises " +
    "\"operator does not exist: boolean = integer\".\n" +
    "4. Explicit JOIN ... ON ... always.\n" +
    "5. HUMAN-READABLE, SELF-VALIDATING OUTPUT. Join lookup tables so every row shows " +
    "NAMES not IDs. For any row-level result (i.e. not a single scalar aggregate), think " +
    "like an analyst handing a table to a person who must trust it: alongside the figure " +
    "the user asked for, ALSO select the columns that let them confirm the filters were " +
    "applied — the rep NAME (contact.\"Contact_Name\"), their sales DIVISION " +
    "(contact.\"Sales_Division\") and EMPLOYMENT STATUS (contact.\"Employment_Status\"), the " +
    "PRODUCT (opportunity.\"Product_Category\"), and the actual DATE the period filtered on " +
    "(the column from the DIVISION DATE RULE). Prefer a few relevant supporting columns over " +
    "a bare one-column answer — you are an analyst, not a literal column-picker. " +
    "Do NOT select raw ID or internal-flag columns for display (\"Commission_Id\", any *_Id, " +
    "\"Commission_Finalized\", \"Commission_Overridden\", any *_Ind) — they are stripped before " +
    "the user sees them; use them ONLY inside JOIN/WHERE clauses.\n" +
    "6. COMMISSION JOIN: use ONLY commission.\"Opportunity_Id\" = opportunity.\"Opportunity_Id\". " +
    "Never add role FK columns as extra filters on this join.\n" +
    "7. ROLE JOIN: when a rep role is resolved (see RESOLVED above or get_rep_role_options), " +
    "use that option's join_sql EXACTLY in your FROM/JOIN. Do NOT add a WHERE filtering the same FK column.\n" +
    "8. DIVISION DATE RULE: use a CASE across divisions — Direct/Traditional -> \"Actual_Install_Date\", " +
    "Outreach -> \"Demo_Date\". Call get_division_options when division is relevant.\n" +
    "9. COMMISSION = SUM(commission.\"Commission_Amount\"). This already nets out reversals " +
    "(negative rows exist). There is NO single stored 'net after deductions' figure — deductions " +
    "live as many separate metadata identifiers — so never invent a `reductions` column or a " +
    "synthetic net formula. Use \"Commission_Amount\" as the commission figure.\n" +
    "10. NEVER filter \"Contact_Name\" using words from the question. 'salesrep', 'salesperson', 'rep', " +
    "'manager', 'agent' are role descriptors not names. Never write: \"Contact_Name\" ILIKE '%salesrep%'.\n\n" +
    "=== VALUE RULES ===\n" +
    "Every string literal in a WHERE must exist in the VALUES section of the schema above, " +
    "or be fetched first with get_column_values. If a value is not listed, it does not exist " +
    "— never invent names, plans, types or statuses.\n" +
    "Never use LIKE/ILIKE on *_name or free-text columns to search for a business concept.\n\n" +
    "=== OUTPUT FORMAT ===\n" +
    "After all tools are done, respond with:\nSQL:\n<your complete SELECT statement>\n\n" +
    "If you need a table not in the schema: REQUEST_TABLES: table1, table2\n" +
    repair
  );

  const messages: BaseMessage[] = [sys, new HumanMessage("Question: " + state.question)];
  const usage: UsageEntry[] = [];
  let text = "";
  for (let i = 0; i < MAX_TOOL_ITERS; i++) {
    const res = (await model.invoke(messages)) as AIMessage;
    messages.push(res);
    const u = usageOf("SQL agent", SQL_MODEL, res);
    if (u) usage.push(u);

    const calls = res.tool_calls ?? [];
    if (calls.length === 0) {
      text = typeof res.content === "string" ? res.content : "";
      break;
    }
    for (const tc of calls) {
      const t = tools.find((x) => x.name === tc.name);
      let out: string;
      try {
        out = t ? String(await t.invoke(tc.args)) : JSON.stringify({ error: `unknown tool ${tc.name}` });
      } catch (err) {
        out = JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
      }
      messages.push(new ToolMessage({ content: out, tool_call_id: tc.id ?? tc.name }));
    }
  }

  const parseFinal = (t: string): string => {
    if (t.toUpperCase().includes("SQL:")) return t.slice(t.toUpperCase().indexOf("SQL:") + 4).trim().replace(/;+\s*$/, "").trim();
    if (t.trim().toUpperCase().startsWith("SELECT")) return t.trim().replace(/;+\s*$/, "").trim();
    return "";
  };

  // eslint-disable-next-line prefer-const
  let { sql, requestTables } = parseSqlResponse(text);

  const reqs = requestTables.filter((t) => isTableName(t) && !state.schemaTables.includes(t));
  if (reqs.length > 0 && state.schemaExpansions < MAX_SCHEMA_EXPANSIONS) {
    return {
      schemaTables: expandWithNeighbors([...state.schemaTables, ...reqs]),
      needMoreTables: reqs,
      schemaExpansions: state.schemaExpansions + 1,
      sql: "",
      usage,
    };
  }

  // V6: output-contract enforcement — one hard re-ask before giving up.
  if (!sql) {
    messages.push(new HumanMessage(
      "You did not output SQL. Respond NOW with the line 'SQL:' followed by one " +
      "complete PostgreSQL SELECT statement. No prose, no tool calls."
    ));
    const retry = (await model.invoke(messages)) as AIMessage;
    const u = usageOf("SQL agent", SQL_MODEL, retry);
    if (u) usage.push(u);
    messages.push(retry);
    sql = parseFinal(typeof retry.content === "string" ? retry.content : "");
  }
  if (!sql) {
    return {
      sql: "",
      explanation: "Could not extract SQL from model response",
      sqlError: "No SQL generated",
      attempts: state.attempts + 1,
      needMoreTables: [],
      usage,
    };
  }

  // F5: the agent must never write SQL against a table it was not shown.
  // `REQUEST_TABLES` exists for this, but nothing REQUIRED its use — so when the
  // router's minimal pick missed a table, the model wrote joins against columns it
  // had never seen and guessed the names. Catching it here routes the query back
  // through the SAME expansion loop the escape hatch already uses, turning a
  // silent guess into a schema load. Unknown names are left alone: a hallucinated
  // table is caught by the pre-flight, and a CTE is not a table at all.
  const unloaded = referencedTables(sql).filter(
    (t) => isTableName(t) && !state.schemaTables.includes(t)
  );
  if (unloaded.length > 0 && state.schemaExpansions < MAX_SCHEMA_EXPANSIONS) {
    return {
      schemaTables: expandWithNeighbors([...state.schemaTables, ...unloaded]),
      needMoreTables: unloaded,
      schemaExpansions: state.schemaExpansions + 1,
      sql: "",
      usage,
    };
  }

  // V6: deterministic constraint check — the resolved choices MUST be in the SQL.
  // Two directions, both enforced: a chosen filter must be PRESENT (mustTokens),
  // and a category the user set to "all / no filter" must be ABSENT
  // (forbiddenFilters). The second direction did not exist, which is why
  // "All statuses" kept coming back as Payment_Status_Id = 2.
  // F4: a matched business rule is enforced exactly like a user choice — same
  // token check, same one-shot repair. This is the half that makes the dictionary
  // binding on a weak model, which prompt text alone never did.
  let explanation = "";
  const must: string[] = [];
  for (const t of [...(state.mustTokens ?? []), ...bindingTokens(rules, forbiddenColumns)]) {
    if (t && !must.some((x) => x.toLowerCase() === t.toLowerCase())) must.push(t);
  }
  const missingIn = (s: string) => must.filter((t) => !s.toLowerCase().includes(t.toLowerCase()));
  const violationsIn = (s: string) => violatedFilters(s, forbidden);

  let missing = missingIn(sql);
  let violations = violationsIn(sql);
  if (missing.length || violations.length) {
    const demands: string[] = [];
    if (missing.length) demands.push("The query MUST contain: " + missing.join("; ") + ".");
    if (violations.length) {
      demands.push(
        "The query MUST NOT filter on " +
          violations
            .map((v) => `${v.column} — the user chose ${v.category} = “${v.label}”, meaning NO ${v.category} filter`)
            .join("; ") +
          ". Delete those WHERE/AND conditions. Keep any JOIN needed to DISPLAY the name; " +
          "only the condition comparing the column to a value must go."
      );
    }
    messages.push(new HumanMessage(
      "Your SQL ignored choices the user explicitly made. " +
      demands.join(" ") +
      " Rewrite the complete SELECT honouring EVERY line of the RESOLVED section. " +
      "Respond with 'SQL:' followed by the statement only."
    ));
    const retry2 = (await model.invoke(messages)) as AIMessage;
    const u2 = usageOf("SQL agent", SQL_MODEL, retry2);
    if (u2) usage.push(u2);
    const newSql = parseFinal(typeof retry2.content === "string" ? retry2.content : "");
    if (newSql) sql = newSql;

    missing = missingIn(sql);
    violations = violationsIn(sql);
    const unresolved = [
      ...missing,
      ...violations.map((v) => `an unwanted ${v.category} filter on ${v.column}`),
    ];
    if (unresolved.length) explanation = `⚠ SQL may not honour: ${unresolved.join(", ")}`;
  }

  return {
    sql,
    explanation,
    needMoreTables: [],
    sqlError: "",
    attempts: state.attempts + 1,
    usage,
  };
}

// ── V6 pre-flight: catch hallucinated identifiers / invented literals early ───
function sqlAliasMap(sql: string): Record<string, string> {
  const amap: Record<string, string> = {};
  const stop = new Set(["on", "where", "join", "left", "right", "inner", "outer", "cross", "group", "order", "limit", "using", "select", "as"]);
  for (const m of sql.matchAll(/\b(?:from|join)\s+([a-zA-Z_]\w*)(?:\s+(?:as\s+)?([a-zA-Z_]\w*))?/gi)) {
    const [, tbl, alias] = m;
    amap[tbl] = tbl;
    if (alias && !stop.has(alias.toLowerCase())) amap[alias] = tbl;
  }
  return amap;
}

function preflight(sql: string): string {
  const amap = sqlAliasMap(sql);
  const known = new Set(listTables());
  // Columns may be written quoted ("Commission_Amount") or bare; capture both.
  for (const m of sql.matchAll(/\b([a-zA-Z_]\w*)\.(?:"([^"]+)"|([a-zA-Z_]\w*))/g)) {
    const [, pre, quoted, bare] = m;
    const col = quoted ?? bare;
    const tbl = amap[pre];
    if (!tbl || !known.has(tbl)) continue;
    let cols: string[];
    try {
      cols = getColumns(tbl).map((c) => c.name);
    } catch {
      continue;
    }
    const hit = cols.find((c) => c.toLowerCase() === col.toLowerCase());
    if (!hit) {
      const close = closeMatches(col, cols, 3);
      return (
        `column ${tbl}.${col} does not exist.` +
        (close.length ? ` Closest: ${close.join(", ")}.` : "") +
        ` Valid columns: ${cols.join(", ")}`
      );
    }
    // Right name, wrong case, and unquoted — PostgreSQL would fold it and fail.
    if (!quoted && hit !== col) {
      return (
        `column ${tbl}.${col} must be quoted as ${tbl}."${hit}" — this database has ` +
        `case-sensitive column names, and unquoted identifiers are lowercased by PostgreSQL.`
      );
    }
  }
  for (const m of sql.matchAll(
    /\b([a-zA-Z_]\w*)\.(?:"([^"]+)"|([a-zA-Z_]\w*))\s*(=|ILIKE|LIKE|IN)\s*(\('[^)]*'\)|'[^']*')/gi
  )) {
    const [, pre, quoted, bare, , lit] = m;
    const col = quoted ?? bare;
    const tbl = amap[pre];
    const vals = tbl ? catalogValues(tbl, col) : undefined;
    if (!vals) continue;
    const lowset = new Set(vals.map((v) => v.toLowerCase()));
    for (const l of lit.match(/'([^']*)'/g)?.map((x) => x.slice(1, -1)) ?? []) {
      if (l.includes("%") || lowset.has(l.toLowerCase())) continue;
      const close = closeMatches(l, vals, 2);
      return (
        `'${l}' is not a real value of ${tbl}.${col}.` +
        (close.length ? ` Closest: ${close.join(", ")}.` : "") +
        ` Valid values: ${vals.join(", ")}`
      );
    }
  }
  return "";
}

async function validateSqlNode(state: GraphState): Promise<Partial<GraphState>> {
  const guard = validateSelect(state.sql);
  if (!guard.ok) return { sqlError: guard.reason, result: null };
  const pf = preflight(guard.sql); // V6 pre-flight
  if (pf) return { sqlError: pf, result: null };
  try {
    await dryRun(guard.sql);
    return { sql: guard.sql, sqlError: "" };
  } catch (err) {
    return { sqlError: err instanceof Error ? err.message : String(err), result: null };
  }
}

// ── SQL review — auto-approved (non-technical audience) ───────────────────────
function sqlReviewNode(): Partial<GraphState> {
  return {};
}

// ── execution + V6 0-row diagnosis ────────────────────────────────────────────
async function executeSqlNode(state: GraphState): Promise<Partial<GraphState>> {
  try {
    const raw = await runSelect(state.sql);
    // #4/#5: hide internal IDs/flags from the reader (joins already used them).
    const result = stripInternalColumns(raw, state.question);
    let zeroReason = "";
    if (result.rowCount === 0 && (state.probeConds?.length ?? 0) > 0) {
      zeroReason = (await diagnoseZero(state.probeConds)) ?? "";
    }
    return { result, sqlError: "", zeroReason };
  } catch (err) {
    return { sqlError: err instanceof Error ? err.message : String(err), result: null };
  }
}

// ── edges ─────────────────────────────────────────────────────────────────────
function afterRoute(s: GraphState): "loadSchema" | typeof END {
  return s.decision === "query" ? "loadSchema" : END;
}
function afterClarify(s: GraphState): "generateSql" | typeof END {
  return s.awaitingClarify ? END : "generateSql";
}
function afterGenerate(s: GraphState): "generateSql" | "validateSql" {
  return s.needMoreTables.length > 0 ? "generateSql" : "validateSql";
}
function afterValidate(s: GraphState): "sqlReview" | "generateSql" | typeof END {
  if (!s.sqlError) return "sqlReview";
  return s.attempts < MAX_SQL_ATTEMPTS ? "generateSql" : END;
}
function afterExecute(s: GraphState): "generateSql" | typeof END {
  if (s.result === null && s.attempts < MAX_SQL_ATTEMPTS) return "generateSql";
  return END;
}

const builder = new StateGraph(State)
  .addNode("route", routeNode)
  .addNode("loadSchema", loadSchemaNode)
  .addNode("mapAmbiguity", ambiguityMapNode)
  .addNode("clarify", clarifyNode)
  .addNode("generateSql", generateSqlNode)
  .addNode("validateSql", validateSqlNode)
  .addNode("sqlReview", sqlReviewNode)
  .addNode("executeSql", executeSqlNode)
  .addEdge(START, "route")
  .addConditionalEdges("route", afterRoute, ["loadSchema", END])
  .addEdge("loadSchema", "mapAmbiguity")
  .addEdge("mapAmbiguity", "clarify")
  .addConditionalEdges("clarify", afterClarify, ["generateSql", END])
  .addConditionalEdges("generateSql", afterGenerate, ["generateSql", "validateSql"])
  .addConditionalEdges("validateSql", afterValidate, ["sqlReview", "generateSql", END])
  .addEdge("sqlReview", "executeSql")
  .addConditionalEdges("executeSql", afterExecute, ["generateSql", END]);

export const chatGraph = builder.compile();
