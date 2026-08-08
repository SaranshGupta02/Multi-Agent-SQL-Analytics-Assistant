// V6-final port: the Ambiguity Mapper + batched clarification machinery.
//
// Detection is STRUCTURAL — one LLM call returns a forced verdict for every
// category (skipping is impossible), then the clarify gate asks all independent
// ambiguous categories in ONE batched form (Round 1) and the dependent items
// (date column trimmed by product/division + timeframe window) in Round 2.
// Options are BUILT from the catalog — never model-authored. Resolved answers
// become a hard contract (REQUIRED SQL ELEMENTS) with must-tokens the generated
// SQL is checked against, plus data-driven probe conditions used for the
// contradiction pre-check and the 0-row diagnosis.

import { z } from "zod";
import { SystemMessage, HumanMessage } from "@langchain/core/messages";
import { routerModel, ROUTER_MODEL } from "./models";
import { timeContext, matchedSynonymTerms, columnDescription } from "./schema-prompt";
import { CLARIFY_FLAT, CLARIFY_DATE, avail } from "./clarify-lookup";
import { buildDateRange } from "../date-range";
import { qualifyFragment } from "./identifiers";
import { getPool } from "../db";
import { usageOf, type UsageEntry } from "./usage";

// ── types ─────────────────────────────────────────────────────────────────────
export type VerdictStatus = "clear" | "ambiguous" | "not_applicable";
export type Verdict = {
  status: VerdictStatus;
  value: string;
  reason: string;
  start: string;
  end: string;
  relevant_keys: string[];
};
export type AmbMap = Record<string, Verdict>;
export type FormOption = { key: string; label: string; sql: string };
export type FormQuestion = {
  category: string;
  label: string;
  options: FormOption[];
  preselect?: boolean;
  /** Set when a saved default was skipped because the question points elsewhere. */
  defaultHint?: string;
  /** The option key the assumption engine proposes. Shown pre-selected and
   *  badged "Recommended" — the user confirms or changes it before we answer. */
  recommendedKey?: string;
  /** One clause explaining why that option was recommended. */
  recommendedReason?: string;
};
export type Resolution = { label: string; sql: string };
export type Resolutions = Record<string, Resolution>;

export const INDEPENDENT_CATS = [
  "metric", "product", "division", "employment",
  "rep_role", "stage", "location", "payment_status",
] as const;

// Categories the user may pin a standing default for via the Config panel.
// Curated: stable, standing preferences whose option lists are a fixed catalog.
// `timeframe` is special — it is a Round-2 dependent category with date-relative
// options, handled separately in applyConfig (store the key, re-derive the SQL).
export const CONFIG_CATS = [
  "product", "division", "employment", "payment_status", "timeframe",
] as const;
export type ConfigCat = (typeof CONFIG_CATS)[number];

/** Option key pre-selected in the Preferences panel — the choice most people
 *  want. These are only SUGGESTIONS: nothing is applied until the user saves.
 *  Deliberately biased toward "don't silently exclude data" (All products /
 *  All divisions / All time); `employment` is the exception because reporting
 *  is nearly always about reps who currently work here. */
export const RECOMMENDED_DEFAULTS: Record<string, string> = {
  product: "5", // All products
  division: "1", // All divisions
  employment: "1", // Active reps only
  payment_status: "1", // Approved only
  timeframe: "7", // All time
};

// ── mapper (structured output — all fields required so nothing can be skipped) ─
const VerdictSchema = z.object({
  status: z.enum(["clear", "ambiguous", "not_applicable"]).describe(
    "clear = the question itself pins this down (quote the evidence); " +
    "ambiguous = matters here but the question does not decide it; " +
    "not_applicable = no bearing on this question."
  ),
  value: z.string().describe("When clear: the resolved value. Else ''."),
  reason: z.string().describe("Evidence phrase (clear) or why n/a. Else ''."),
  start: z.string().describe("date_window only, when clear: period start YYYY-MM-DD. Else ''."),
  end: z.string().describe("date_window only, when clear: period end YYYY-MM-DD ('' if open-ended). Else ''."),
  relevant_keys: z.array(z.string()).describe(
    "When ambiguous: the option KEYS from this category's list that plausibly fit the question. Empty = show all."
  ),
});
const AmbSchema = z.object({
  metric: VerdictSchema,
  product: VerdictSchema,
  division: VerdictSchema,
  employment: VerdictSchema,
  rep_role: VerdictSchema,
  stage: VerdictSchema,
  location: VerdictSchema,
  payment_status: VerdictSchema,
  date_window: VerdictSchema, // is a TIME PERIOD stated? (the column is derived later)
});

function categoryCheatsheet(): string {
  const lines: string[] = [];
  for (const cat of INDEPENDENT_CATS) {
    const c = CLARIFY_FLAT[cat];
    if (!c) continue;
    const opts = Object.entries(avail(c.options)).map(([k, v]) => `${k}=${v.label}`).join(", ");
    lines.push(`  ${cat}: ${c.label} — options: ${opts}`);
  }
  lines.push(
    "  date_window: is a concrete TIME PERIOD stated (a year, a quarter, 'last 30 days', 'all time')?"
  );
  return lines.join("\n");
}

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Dynamic date_window examples (the notebook hardcoded a sample date; here they
 *  are computed from today so the examples never go stale). */
function dateWindowExamples(): string {
  const today = new Date();
  const y = today.getFullYear();
  const firstOfMonth = new Date(y, today.getMonth(), 1);
  const lmEnd = new Date(firstOfMonth.getTime() - 86_400_000);
  const lmStart = new Date(lmEnd.getFullYear(), lmEnd.getMonth(), 1);
  const qStartMonth = 3 * Math.floor(today.getMonth() / 3);
  const lqEnd = new Date(new Date(y, qStartMonth, 1).getTime() - 86_400_000);
  const lqStart = new Date(lqEnd.getFullYear(), 3 * Math.floor(lqEnd.getMonth() / 3), 1);
  const d30 = new Date(today.getTime() - 30 * 86_400_000);
  return (
    `    'last month' from today ${iso(today)} -> start=${iso(lmStart)}, end=${iso(lmEnd)}\n` +
    `    'last year' -> start=${y - 1}-01-01, end=${y - 1}-12-31\n` +
    "    'all time' -> start='', end='' (no filter)\n" +
    `    'last quarter' -> start=${iso(lqStart)}, end=${iso(lqEnd)}\n` +
    `    'last 30 days' -> start=${iso(d30)}, end=${iso(today)}\n`
  );
}

export async function runAmbiguityMapper(
  question: string,
  collect: (u: UsageEntry | null) => void,
  priorBrief = ""
): Promise<AmbMap> {
  const model = routerModel().withStructuredOutput(AmbSchema, { name: "ambiguity_map", includeRaw: true });
  const sys = new SystemMessage(
    // Prior turns are given for MEANING only. Deciding which categories carry
    // over is done deterministically in applyInherited() — leaving that to the
    // model here would make a follow-up's scope vary run to run.
    (priorBrief
      ? "EARLIER IN THIS CONVERSATION:\n" + priorBrief +
        "\nUse the above ONLY to understand what the latest question REFERS TO " +
        "(pronouns like 'that commission', 'those reps', 'the same thing'). Do NOT treat a " +
        "value as stated just because an earlier question stated it — judge THIS question's " +
        "own wording.\n\n"
      : "") +
    "You classify ONE analytics question against each category below. For every category " +
    "return exactly one verdict:\n" +
    "  clear          — the question EXPLICITLY pins it down. Quote the phrase in `reason` " +
    "and put the resolved value in `value`. Never mark clear without quoted evidence.\n" +
    "  ambiguous      — the category matters for this question but the question does not decide it.\n" +
    "  not_applicable — the category has no bearing on this question (say why in `reason`).\n" +
    "Do NOT be lenient: vague words like 'sales', 'commissions paid', 'reps' leave metric, " +
    "employment, product, division and rep_role AMBIGUOUS.\n" +
    "Category-specific rules:\n" +
    "  stage: ambiguous ONLY if the question uses pipeline words (in progress, signed, installed, " +
    "completed, lost, cancelled, pipeline). Otherwise not_applicable — counts, rankings and money " +
    "totals default to all stages.\n" +
    "  payment_status: ambiguous ONLY for questions about payments / paid / received / outstanding " +
    "money; not_applicable for commission-earned questions.\n" +
    "  location: ambiguous ONLY when the question itself is geographic (territory, region, state, office).\n" +
    "  date_window:\n" +
    "    clear = question contains ANY time reference, no matter how informal.\n" +
    "    Examples of clear: 'last year', 'in 2025', 'last month', 'last week', 'last quarter', " +
    "'this year', 'last 30 days', 'January 2025', 'Q1 2026', 'last 6 months', 'yesterday', " +
    "'past 90 days', 'all time'.\n" +
    "    When clear: fill value with the phrase, AND fill start+end with concrete ISO dates " +
    "(YYYY-MM-DD) resolving from today's date above.\n" +
    dateWindowExamples() +
    "    ambiguous = question needs a time period but none is stated.\n" +
    "    not_applicable = ONLY when the question says 'all time', 'ever', 'all-time'.\n" +
    "    In all other cases without a time reference: mark ambiguous.\n" +
    "  relevant_keys: for every AMBIGUOUS category, list the option keys that plausibly fit THIS " +
    "question (e.g. for 'commissions paid' the money options, not system size). Empty = show all.\n" +
    "Categories:\n" + categoryCheatsheet() + "\n" + timeContext()
  );
  const out = await model.invoke([sys, new HumanMessage("Question: " + question)]);
  collect(usageOf("Ambiguity mapper", ROUTER_MODEL, out.raw));
  return out.parsed as AmbMap;
}

// ── option building (always catalog-built, never model-authored) ──────────────
export function fullOptions(cat: string): FormOption[] {
  const c = CLARIFY_FLAT[cat];
  if (!c) return [];
  return Object.entries(avail(c.options)).map(([key, v]) => ({ key, label: v.label, sql: v.sql }));
}

/** Mapper-suggested subset with a floor: ≥3 choices incl. the All/no-filter
 *  option, else the full list. */
export function optionsFor(cat: string, amb: AmbMap): FormOption[] {
  const opts = fullOptions(cat);
  const rel = (amb[cat]?.relevant_keys ?? []).map(String);
  if (!rel.length) return opts;
  const sub = opts.filter((o) => rel.includes(o.key));
  for (const o of opts) {
    if ((o.sql.startsWith("--") || o.label.toLowerCase().includes("all")) && !sub.includes(o)) sub.push(o);
  }
  return sub.length >= 3 ? sub : opts;
}

/** Timeframe options (V6-final: includes Last month; computed from today). */
export function timeframeOptions(): FormOption[] {
  const today = new Date();
  const y = today.getFullYear();
  const firstOfMonth = new Date(y, today.getMonth(), 1);
  const lmEnd = new Date(firstOfMonth.getTime() - 86_400_000);
  const lmStart = new Date(lmEnd.getFullYear(), lmEnd.getMonth(), 1);
  const qStartMonth = 3 * Math.floor(today.getMonth() / 3);
  const lqEnd = new Date(new Date(y, qStartMonth, 1).getTime() - 86_400_000);
  const lqStart = new Date(lqEnd.getFullYear(), 3 * Math.floor(lqEnd.getMonth() / 3), 1);
  const mon = (d: Date) => d.toLocaleString("en-US", { month: "short" });
  const ago = (days: number) => iso(new Date(today.getTime() - days * 86_400_000));
  // "This week" starts Monday. "This month" starts on the 1st. Both run to today.
  const dow = (today.getDay() + 6) % 7; // 0 = Monday
  const weekStart = new Date(today.getTime() - dow * 86_400_000);
  // Keys 1–7 are stable (saved preferences + RECOMMENDED_DEFAULTS reference them);
  // "This week"/"This month" were added as 8/9 but ordered here for display.
  return [
    { key: "8", label: "This week", sql: `BETWEEN '${iso(weekStart)}' AND '${iso(today)}'` },
    { key: "9", label: `This month (${mon(firstOfMonth)})`, sql: `BETWEEN '${iso(firstOfMonth)}' AND '${iso(today)}'` },
    { key: "5", label: "Last 30 days", sql: `>= '${ago(30)}'` },
    { key: "4", label: `Last month (${mon(lmStart)} ${lmStart.getFullYear()})`, sql: `BETWEEN '${iso(lmStart)}' AND '${iso(lmEnd)}'` },
    { key: "6", label: "Last 90 days", sql: `>= '${ago(90)}'` },
    { key: "3", label: `Last quarter (${mon(lqStart)}-${mon(lqEnd)} ${lqEnd.getFullYear()})`, sql: `BETWEEN '${iso(lqStart)}' AND '${iso(lqEnd)}'` },
    { key: "1", label: `This year (${y})`, sql: `BETWEEN '${y}-01-01' AND '${iso(today)}'` },
    { key: "2", label: `Last year (${y - 1})`, sql: `BETWEEN '${y - 1}-01-01' AND '${y - 1}-12-31'` },
    { key: "7", label: "All time", sql: "-- no date filter" },
  ];
}

/** Carry mapper-extracted clear values into resolutions, matching catalog labels
 *  where possible (V6-final behaviour). */
export function carryClear(amb: AmbMap): Resolutions {
  const res: Resolutions = {};
  for (const [cat, v] of Object.entries(amb)) {
    if (v.status !== "clear" || !v.value || cat === "date_window") continue;
    const opts = CLARIFY_FLAT[cat] ? avail(CLARIFY_FLAT[cat].options) : {};
    const raw = String(v.value).trim();
    // The mapper may hand back an option KEY ("3"), a label ("Battery only"), or
    // a raw SQL fragment. Resolve all three to the catalog entry so the contract
    // carries real SQL — never a bare key, which would leak into the query.
    const opt =
      opts[raw] ??
      Object.values(opts).find(
        (o) => o.sql === raw || o.label.toLowerCase() === raw.toLowerCase()
      );
    res[cat] = opt ? { label: opt.label, sql: opt.sql } : { label: raw, sql: raw };
  }
  return res;
}

// ── saved Preferences (standing defaults) with the conflict guard ─────────────
// `from`/`to` are only used by the timeframe category, when key === "custom".
export type ConfigEntry = {
  key: string;
  label?: string;
  sql?: string;
  from?: string;
  to?: string;
};
export type Config = Record<string, ConfigEntry>;

/** The sentinel key a custom From/To date range is stored under. */
export const CUSTOM_RANGE_KEY = "custom";

/** Resolve the subset of the user's saved Config that is eligible to auto-apply
 *  for THIS question. A default is honoured only where the clarify gate would
 *  otherwise ask (mapper = ambiguous) AND the question does not point at a
 *  different value — so an explicit "battery" in the query never gets silently
 *  overridden by a "Solar only" default. Returns catalog-built resolutions. */
export function applyConfig(amb: AmbMap, config: Config, question = ""): Resolutions {
  const out: Resolutions = {};
  if (!config) return out;

  for (const cat of CONFIG_CATS) {
    const entry = config[cat];
    if (!entry?.key) continue;

    if (cat === "timeframe") {
      // Date-relative: apply only when a period is needed but none was stated.
      // A stated period (clear) or an explicit "all time" (not_applicable) wins.
      if (amb.date_window?.status !== "ambiguous") continue;
      if (entry.key === CUSTOM_RANGE_KEY) {
        // Absolute range — rebuilt from the stored dates, so it never goes stale
        // and no client-supplied SQL is trusted.
        const range = buildDateRange(entry.from, entry.to);
        if (range) out.timeframe = range;
        continue;
      }
      const opt = timeframeOptions().find((o) => o.key === entry.key);
      if (opt) out.timeframe = { label: opt.label, sql: opt.sql };
      continue;
    }

    const v = amb[cat];
    if (!v || v.status !== "ambiguous") continue; // clear → query wins; n/a → no filter
    const opt = CLARIFY_FLAT[cat] ? avail(CLARIFY_FLAT[cat].options)[entry.key] : undefined;
    if (!opt) continue; // option no longer available (column dropped / stale default)

    // Conflict: the question points at a different option than the saved
    // default → don't silently apply it, fall through to asking.
    if (contradictsQuestion(question, cat, entry.key, amb)) continue;
    out[cat] = { label: opt.label, sql: opt.sql };
  }
  return out;
}

// ── carried context: what a follow-up inherits from the previous turn ─────────

/** One earlier turn's reusable context. Names only — never row data.
 *
 *  `resolutions` carries LABELS, not SQL. The fragment is rebuilt here from the
 *  catalog (see `rebuild`), exactly as `applyConfig` re-derives SQL from a saved
 *  key. That matters because a resolution fragment ends up inside the probe
 *  query that `probeCount` actually executes — so it must never be a string the
 *  browser chose. */
export type PriorTurn = {
  question: string;
  resolutions: Record<string, { label: string }>;
  sql: string;
  columns: string[];
  rowCount: number;
  summary: string;
};

/** Rebuild a resolution from its label using the catalog as the only source of
 *  SQL. Returns null when the label matches nothing — an unrecognised value is
 *  dropped rather than guessed at. */
function rebuild(cat: string, label: string): Resolution | null {
  const want = label.trim().toLowerCase();
  if (!want) return null;

  if (cat === "timeframe") {
    // Re-derived, so a relative period stays current instead of going stale.
    const opt = timeframeOptions().find((o) => o.label.toLowerCase() === want);
    return opt ? { label: opt.label, sql: opt.sql } : null;
  }
  if (cat === "date_column") {
    const ctx = CLARIFY_DATE.contexts.commission;
    for (const v of Object.values(avail(ctx.options))) {
      if (v.label.toLowerCase() === want) return { label: v.label, sql: qualifyFragment(v.sql) };
    }
    return null;
  }
  const opts = CLARIFY_FLAT[cat] ? avail(CLARIFY_FLAT[cat].options) : {};
  for (const o of Object.values(opts)) {
    if (o.label.toLowerCase() === want) return { label: o.label, sql: o.sql };
  }
  return null;
}

/** Categories a follow-up may inherit. Same set the gate can ask about, plus
 *  the two date ones, so "this year / install date" survives a follow-up too. */
const INHERIT_CATS = [...INDEPENDENT_CATS, "timeframe", "date_column"] as string[];

/**
 * Resolutions inherited from the most recent turn in this chat.
 *
 * Same shape of rule as applyConfig, and deliberately so: inherit only where
 * the gate would otherwise ask (mapper = ambiguous), and never where THIS
 * question points somewhere else. "Show me battery instead" must not keep last
 * turn's "Solar only".
 *
 * Precedence note: this outranks saved Preferences. An answer given in this
 * chat is a more specific statement of intent than a standing default — which
 * is exactly what was asked for on the Jul 29 call ("the menu bar that comes
 * up, not the original preferences").
 */
export function applyInherited(amb: AmbMap, prior: PriorTurn | null, question = ""): Resolutions {
  const out: Resolutions = {};
  if (!prior?.resolutions) return out;

  for (const cat of INHERIT_CATS) {
    const held = prior.resolutions[cat];
    if (!held?.label) continue;
    const val = rebuild(cat, held.label); // catalog is the only source of SQL
    if (!val) continue;

    if (cat === "timeframe") {
      // A period only carries when this question still needs one.
      if (amb.date_window?.status === "ambiguous") out.timeframe = val;
      continue;
    }
    if (cat === "date_column") {
      // Meaningless without a period; re-attached below only if one survives.
      if (amb.date_window?.status !== "not_applicable") out.date_column = val;
      continue;
    }

    const v = amb[cat];
    if (!v || v.status !== "ambiguous") continue; // clear → question wins; n/a → drop it
    if (contradictsQuestion(question, cat, keyForLabel(cat, held.label), amb)) continue;
    out[cat] = val;
  }

  // A date column with no surviving period is noise.
  if (out.date_column && !out.timeframe) delete out.date_column;
  return out;
}

/** The catalog key whose label matches, so an inherited value can be checked
 *  against the question the same way a saved key is. "" when unmatched, which
 *  contradictsQuestion treats as "not among the triggered options". */
function keyForLabel(cat: string, label: string): string {
  const opts = CLARIFY_FLAT[cat] ? avail(CLARIFY_FLAT[cat].options) : {};
  for (const [k, o] of Object.entries(opts)) {
    if (o.label.toLowerCase() === label.toLowerCase()) return k;
  }
  return "";
}

/** Categories inherited from an earlier turn but dropped because this question
 *  points elsewhere — so the form can say why it's asking again. */
export function inheritedConflicts(
  amb: AmbMap,
  prior: PriorTurn | null,
  question = ""
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!prior?.resolutions) return out;
  for (const cat of INDEPENDENT_CATS) {
    const held = prior.resolutions[cat];
    if (!held?.label) continue;
    const v = amb[cat];
    if (!v || v.status !== "ambiguous") continue;
    if (contradictsQuestion(question, cat, keyForLabel(cat, held.label), amb)) out[cat] = held.label;
  }
  return out;
}

/** Option keys in `cat` whose catalog triggers literally appear in the question.
 *
 *  This is the DETERMINISTIC half of conflict detection. Conflict used to be
 *  decided solely by the mapper's `relevant_keys`, which is the least reliable
 *  output in the pipeline — so a saved "Solar only" could silently swallow a
 *  question that said "battery", and the user was never told. Catalog triggers
 *  are fixed data, so this half gives the same answer on every run and on every
 *  model. */
export function questionTriggeredKeys(question: string, cat: string): string[] {
  const c = CLARIFY_FLAT[cat];
  if (!c || !question) return [];
  const ql = question.toLowerCase();
  const hits: string[] = [];
  for (const [key, opt] of Object.entries(avail(c.options))) {
    if ((opt.triggers ?? []).some((t) => t && ql.includes(t.toLowerCase()))) hits.push(key);
  }
  return hits;
}

/** True when a value we're about to auto-apply for `cat` (from saved
 *  preferences, or inherited from an earlier turn) is contradicted by what this
 *  question actually says — in which case we must ASK instead of assuming. */
function contradictsQuestion(question: string, cat: string, key: string, amb: AmbMap): boolean {
  // 1. Deterministic: the question names option(s) in this category by trigger,
  //    and the held value is not one of them.
  const trig = questionTriggeredKeys(question, cat);
  if (trig.length && !trig.includes(key)) return true;
  
  // 2. We deliberately ignore the LLM's `relevant_keys` for this check.
  //    The LLM often hallucinates narrower keys than intended (e.g., guessing
  //    specific products for the word "sales"), which caused valid defaults
  //    like "All products" or inherited context to be dropped, forcing
  //    unnecessary clarification rounds.
  return false;
}

/** Categories where a saved default EXISTS but was deliberately not applied
 *  because the question points at a different option. Returned as
 *  {category: defaultLabel} so the form can explain why it's re-asking. */
export function configConflicts(amb: AmbMap, config: Config, question = ""): Record<string, string> {
  const out: Record<string, string> = {};
  if (!config) return out;
  for (const cat of CONFIG_CATS) {
    if (cat === "timeframe") continue; // stated-or-not; no per-option conflict
    const entry = config[cat];
    if (!entry?.key) continue;
    const v = amb[cat];
    if (!v || v.status !== "ambiguous") continue;
    const opt = CLARIFY_FLAT[cat] ? avail(CLARIFY_FLAT[cat].options)[entry.key] : undefined;
    if (!opt) continue;
    if (contradictsQuestion(question, cat, entry.key, amb)) out[cat] = opt.label;
  }
  return out;
}

// ── V7.1: "assume, then confirm" ─────────────────────────────────────────────
// Instead of asking the user everything that is ambiguous, work out what a
// careful analyst would pick, show it, and only ask about what is genuinely
// undecidable. Where a value came from is tracked so the UI can show it.

/** Where a resolved value came from, in order of authority.
 *  "carried" = settled earlier in this chat and inherited by a follow-up. It
 *  outranks "config": an answer given here beats a standing default. */
export type ResolutionSource = "question" | "carried" | "config" | "assumed" | "asked";
export type Sources = Record<string, ResolutionSource>;
export type Reasons = Record<string, string>;

/** Categories the assumption engine may decide on its own. */
const AUTO_CATS = [...INDEPENDENT_CATS] as string[];

/** Adopt an assumption at these confidence levels; anything lower is asked. */
const ADOPT_CONFIDENCE = new Set(["high", "medium"]);

const AssumptionSchema = z.object({
  assumptions: z.array(
    z.object({
      category: z.string().describe("The category this assumption is for."),
      option_key: z.string().describe("The KEY of the chosen option, exactly as listed."),
      confidence: z.enum(["high", "medium", "low"]).describe(
        "high = the data/terms make this clearly right; " +
        "medium = a sensible default an analyst would pick; " +
        "low = genuinely a coin flip, the user should decide."
      ),
      reason: z.string().describe("One short clause explaining the choice."),
    })
  ),
});

/** Dictionary/synonym/column evidence so an assumption is grounded in THIS
 *  database rather than guessed from the category names. */
function groundingBlock(cats: string[], question: string): string {
  const parts: string[] = [];

  const syns = matchedSynonymTerms(question);
  if (syns.length) {
    parts.push("BUSINESS TERMS FOUND IN THE QUESTION (from _schema_synonyms):");
    for (const s of syns.slice(0, 8)) {
      parts.push(`  '${s.term}' -> ${s.resolvesTo}` + (s.note ? `  (${s.note})` : ""));
    }
  }

  const seen = new Set<string>();
  const cols: string[] = [];
  for (const cat of cats) {
    const c = CLARIFY_FLAT[cat];
    if (!c) continue;
    for (const opt of Object.values(avail(c.options))) {
      for (const [tbl, col] of opt.requires ?? []) {
        const key = `${tbl}.${col}`;
        if (seen.has(key)) continue;
        const desc = columnDescription(tbl, col);
        if (desc) {
          seen.add(key);
          cols.push(`  ${tbl}.${col} — ${desc.slice(0, 150)}`);
        }
      }
    }
  }
  if (cols.length) parts.push("\nCOLUMN MEANINGS (from _schema_columns):", ...cols.slice(0, 14));

  return parts.join("\n");
}

/** One grounded call proposing a value for every still-open category. */
export async function proposeAssumptions(
  question: string,
  cats: string[],
  amb: AmbMap,
  onUsage?: (u: UsageEntry | null) => void
): Promise<Record<string, { key: string; confidence: string; reason: string }>> {
  if (!cats.length) return {};

  const menu: string[] = [];
  for (const cat of cats) {
    const c = CLARIFY_FLAT[cat];
    const opts = cat === "timeframe" ? timeframeOptions() : fullOptions(cat);
    if (!opts.length) continue;
    const hint = (amb[cat]?.relevant_keys ?? []).map(String);
    menu.push(
      `\n${cat} — ${c?.label ?? cat}` +
        (c?.note ? `\n  note: ${c.note}` : "") +
        (hint.length ? `\n  the question leans toward option(s): ${hint.join(", ")}` : "") +
        "\n" + opts.map((o) => `    ${o.key} = ${o.label}`).join("\n")
    );
  }
  if (!menu.length) return {};

  const sys = new SystemMessage(
    "You are a senior commissions analyst. For each category below, choose the option a " +
    "careful analyst would apply for THIS question, so the user does not have to be asked.\n\n" +
    "Rules:\n" +
    "  • Prefer the option that does NOT silently exclude data (an 'All ...' option) unless " +
    "the question, the business terms, or the column meanings point somewhere narrower.\n" +
    "  • If the question leans toward specific option(s), pick from those.\n" +
    "  • Use confidence 'low' ONLY when the choice would materially change the answer and " +
    "nothing in the question or the data supports one side. Those get asked instead.\n" +
    "  • Return exactly one assumption per category listed. option_key must be one of the " +
    "keys shown for that category.\n\n" +
    groundingBlock(cats, question) +
    "\n\nCATEGORIES:\n" + menu.join("\n") + "\n\n" + timeContext()
  );

  try {
    const model = routerModel().withStructuredOutput(AssumptionSchema, {
      name: "assumptions",
      includeRaw: true,
    });
    const out = await model.invoke([sys, new HumanMessage("Question: " + question)]);
    onUsage?.(usageOf("Assumption agent", ROUTER_MODEL, out.raw));
    const valid = new Set(cats);
    const res: Record<string, { key: string; confidence: string; reason: string }> = {};
    for (const a of out.parsed.assumptions ?? []) {
      if (valid.has(a.category)) {
        res[a.category] = {
          key: String(a.option_key ?? ""),
          confidence: a.confidence ?? "low",
          reason: a.reason ?? "",
        };
      }
    }
    return res;
  } catch {
    // Auto-resolution is an optimisation — if it fails we simply ask instead.
    return {};
  }
}

/** Round-2 date COLUMN options, trimmed by the answered product/division.
 *  An auto-derived column is still confirmable (shown first, recommended). */
export function dateColumnOptions(resolutions: Resolutions): FormOption[] {
  const prod = (resolutions.product?.label || "").toLowerCase();
  const div = (resolutions.division?.label || "").toLowerCase();

  let auto: { label: string; sql: string } | null = null;
  let opts: FormOption[] = [];
  if (div.includes("outreach")) auto = { label: "Demo date", sql: "opportunity.demo_date" };
  else if (div.includes("direct") || div.includes("traditional"))
    auto = { label: "Install date", sql: "opportunity.actual_install_date" };
  else if (prod.includes("battery"))
    opts = [
      { key: "1", label: "Battery install date", sql: "opportunity.battery_install_date" },
      { key: "2", label: "Battery contract date", sql: "opportunity.battery_contract_date" },
    ];
  else if (prod.includes("roof"))
    opts = [
      { key: "1", label: "Roofing install date", sql: "opportunity.roofing_install_date" },
      { key: "2", label: "Roofing contract date", sql: "opportunity.roofing_contract_date" },
    ];
  else if (prod.includes("r&r") || prod.includes("reinstall"))
    auto = { label: "Reinstall date", sql: "opportunity.reinstall_date" };
  else if (prod.includes("solar"))
    opts = [
      { key: "1", label: "Install date", sql: "opportunity.actual_install_date" },
      { key: "2", label: "Contract signed date", sql: "opportunity.date_contract_signed" },
    ];
  else {
    const ctx = CLARIFY_DATE.contexts.commission;
    opts = Object.entries(avail(ctx.options)).map(([k, v]) => ({ key: k, label: v.label, sql: v.sql }));
  }

  if (auto) {
    const out: FormOption[] = [
      { key: "1", label: `${auto.label} (auto-selected — recommended)`, sql: auto.sql },
    ];
    let i = 2;
    const ctx = CLARIFY_DATE.contexts.commission;
    for (const [, v] of Object.entries(avail(ctx.options))) {
      if (v.sql !== auto.sql) out.push({ key: String(i++), label: v.label, sql: v.sql });
    }
    return out;
  }
  return opts;
}

// ── the clarify computation (one call per HTTP request) ───────────────────────
export type ClarifyOutcome =
  | { kind: "ask"; round: 1 | 2; questions: FormQuestion[]; resolutions: Resolutions }
  | { kind: "done"; resolutions: Resolutions };

export function computeClarify(
  amb: AmbMap,
  selections: Resolutions,
  config: Config = {}
): ClarifyOutcome {
  // Precedence: query-explicit (carryClear) and saved defaults (applyConfig) seed
  // the resolutions; live form answers (selections) come last and always win.
  const resolutions: Resolutions = { ...carryClear(amb), ...applyConfig(amb, config), ...selections };

  // Round 1 — every independent ambiguous category not yet answered, one form.
  const round1 = INDEPENDENT_CATS.filter(
    (c) => amb[c]?.status === "ambiguous" && fullOptions(c).length > 0 && !resolutions[c]
  );
  if (round1.length) {
    const conflicts = configConflicts(amb, config);
    return {
      kind: "ask",
      round: 1,
      questions: round1.map((c) => ({
        category: c,
        label: CLARIFY_FLAT[c]?.label ?? c,
        options: optionsFor(c, amb),
        defaultHint: conflicts[c]
          ? `Your saved default is “${conflicts[c]}”, but this question looks like it means something else — please confirm.`
          : undefined,
      })),
      resolutions,
    };
  }

  // Round 2 — dependent: date column (trimmed) + timeframe window.
  const dw = amb.date_window;
  if (dw && dw.status !== "not_applicable") {
    // mapper-extracted clear window -> concrete clause (V6-final)
    if (dw.status === "clear" && dw.value && !resolutions.timeframe) {
      const st = (dw.start || "").trim();
      const en = (dw.end || "").trim();
      if (st && en) resolutions.timeframe = { label: dw.value, sql: `BETWEEN '${st}' AND '${en}'` };
      else if (!st && !en) resolutions.timeframe = { label: dw.value, sql: "-- no date filter" };
      else resolutions.timeframe = { label: dw.value, sql: "" };
    }

    const questions: FormQuestion[] = [];
    const colOpts = dateColumnOptions(resolutions);
    // If the period applies no date filter at all (e.g. "All time"), which date
    // column to use is moot — never ask it.
    const noDateFilter = (resolutions.timeframe?.sql ?? "").trim().startsWith("--");
    if (!resolutions.date_column && !noDateFilter) {
      if (colOpts.length > 1) {
        questions.push({
          category: "date_column",
          label: "Which date should the period apply to?",
          options: colOpts,
          preselect: colOpts[0].label.includes("auto-selected"),
        });
      } else if (colOpts.length === 1) {
        resolutions.date_column = { label: colOpts[0].label, sql: colOpts[0].sql };
      }
    }
    if (dw.status === "ambiguous" && !resolutions.timeframe) {
      questions.push({ category: "timeframe", label: "Which time period?", options: timeframeOptions() });
    }
    if (questions.length) return { kind: "ask", round: 2, questions, resolutions };
  }

  return { kind: "done", resolutions };
}

// ── which KIND of date the question is about ─────────────────────────────────
// CLARIFY_DATE has always had four contexts (commission / payment / pipeline /
// rep), but nothing ever selected between them: the recommendation was derived
// from product+division alone and always landed on an opportunity install date.
// So "payments that are overdue" was recommended the SOLAR INSTALL DATE, and
// because the recommendation becomes a hard contract, the query then had to
// inner-join opportunity and dropped every payment without one.
//
// Nothing is hidden by this — the full catalog is still offered. It only makes
// the RECOMMENDED option the right one.

export type DateContextKey = "commission" | "payment" | "pipeline" | "rep";

/** Which date context this question is really about.
 *
 *  The resolved METRIC is the strongest signal and is checked first: it is a
 *  decision the user already confirmed, so it beats guessing from wording. Only
 *  if the metric is neutral do we score the question against the catalog's own
 *  `context_triggers`, longest trigger winning (a longer phrase is a more
 *  specific match than an incidental short word). */
export function dateContextFor(question: string, resolutions: Resolutions = {}): DateContextKey {
  const metric = `${resolutions.metric?.label ?? ""} ${resolutions.metric?.sql ?? ""}`.toLowerCase();
  if (metric.includes("payment")) return "payment";
  if (metric.includes("commission")) return "commission";

  const ql = (question || "").toLowerCase();
  let best: DateContextKey = "commission";
  let bestScore = 0;
  for (const [name, ctx] of Object.entries(CLARIFY_DATE.contexts)) {
    let score = 0;
    for (const t of ctx.context_triggers) if (t && ql.includes(t)) score = Math.max(score, t.length);
    if (score > bestScore) {
      bestScore = score;
      best = name as DateContextKey;
    }
  }
  return best;
}

/** The date column a period should apply to. Driven by the date CONTEXT first,
 *  then — within the commission context — by the resolved product/division. */
export function deriveDateColumn(resolutions: Resolutions, question = ""): Resolution {
  const ctx = dateContextFor(question, resolutions);
  const from = (table: string, col: string, label: string): Resolution => ({
    label,
    sql: qualifyFragment(`${table}.${col}`),
  });

  // A payment is dated by when it was DUE, never by when a system was installed.
  if (ctx === "payment") return from("payment", "payment_due_date", "Payment due date");
  if (ctx === "rep") return from("contact", "start_date", "Employment start date");
  if (ctx === "pipeline") return from("opportunity", "date_of_first_appointment", "First appointment date");

  // Match on the SQL fragment for division and on the EXACT label for product.
  // A substring test on the product label is wrong: "Solar;Battery" contains
  // "battery" but its commission is driven by the solar install date, so only a
  // product scoped to ONE line may pick that line's own install date.
  const divSql = (resolutions.division?.sql || "").toLowerCase();
  const prodLabel = (resolutions.product?.label || "").toLowerCase();
  const pick = (label: string, col: string) => from("opportunity", col, label);

  if (prodLabel === "battery only") return pick("Battery install date", "battery_install_date");
  if (prodLabel === "roofing only" || prodLabel === "roof only")
    return pick("Roofing install date", "roofing_install_date");
  if (prodLabel === "r&r only" || prodLabel.includes("reinstall"))
    return pick("Reinstall date", "reinstall_date");

  if (divSql.includes("outreach")) return pick("Demo date", "demo_date");
  if (divSql.includes("direct") || divSql.includes("traditional"))
    return pick("Install date", "actual_install_date");

  // Solar, Solar+Battery, All products → the solar install date.
  return pick("Install date", "actual_install_date");
}

/** Why the recommended date column was picked, in plain language for the card. */
function dateColumnReason(resolutions: Resolutions, question = ""): string {
  const ctx = dateContextFor(question, resolutions);
  if (ctx === "payment")
    return "you're asking about payments, so the period applies to when each payment was due — not when anything was installed";
  if (ctx === "rep") return "this is about the reps themselves, so the period applies to their employment dates";
  if (ctx === "pipeline") return "this is about deal progress, so the period applies to the pipeline milestone";

  const divSql = (resolutions.division?.sql || "").toLowerCase();
  const prodLabel = (resolutions.product?.label || "").toLowerCase();
  if (divSql.includes("outreach")) return "Outreach commissions are earned on the demo date";
  if (divSql.includes("direct") || divSql.includes("traditional"))
    return "Direct/Traditional commissions are paid on the install date";
  if (prodLabel === "battery only") return "Battery commissions use the battery install date";
  if (prodLabel === "roofing only" || prodLabel === "roof only")
    return "Roofing commissions use the roofing install date";
  if (prodLabel === "r&r only" || prodLabel.includes("reinstall"))
    return "R&R commissions use the reinstall date";
  return "commissions are paid on the install date — change it if you meant a different date";
}

/** A confirmable date-column question: the full catalog of date columns with the
 *  derived column recommended. Surfaced so the user SEES which date the period
 *  filters on (install vs contract vs demo …) instead of it being silent. */
export function dateColumnQuestion(resolutions: Resolutions, question = ""): FormQuestion {
  const rec = deriveDateColumn(resolutions, question); // { label, sql } — already qualified
  const primary = dateContextFor(question, resolutions);

  // Every date column from EVERY context stays selectable — the point of this
  // change is a better recommendation, not a shorter list. The relevant
  // context's options simply come first so the right one is easy to find.
  const order: DateContextKey[] = [primary, "commission", "payment", "pipeline", "rep"];
  const options: FormOption[] = [];
  const seen = new Set<string>();
  let key = 1;
  for (const name of order) {
    const ctx = CLARIFY_DATE.contexts[name];
    if (!ctx) continue;
    for (const v of Object.values(avail(ctx.options))) {
      const sql = qualifyFragment(v.sql);
      if (seen.has(sql)) continue;
      seen.add(sql);
      options.push({ key: String(key++), label: v.label, sql });
    }
  }

  let recommendedKey = options.find((o) => o.sql === rec.sql)?.key;
  if (!recommendedKey) {
    // A derived column outside the catalog (battery/roofing install) — put it
    // first so it can still be the recommendation.
    recommendedKey = "rec";
    options.unshift({ key: "rec", label: rec.label, sql: rec.sql });
  }
  return {
    category: "date_column",
    label: "Which date should the period filter on?",
    options,
    recommendedKey,
    recommendedReason: dateColumnReason(resolutions, question),
  };
}

/** True for "show me the list of X" questions — a request for a CATALOG of
 *  values or records rather than a measurement over a period.
 *
 *  "Show me all the different lead sources" was being recommended "This year",
 *  which then forced a date filter and a join to opportunity, so the answer was
 *  only the lead sources that happened to have a 2026 install — not all of them.
 *  For this shape of question the honest recommendation is All time. */
function isCatalogQuestion(question: string): boolean {
  const q = (question || "").toLowerCase();
  if (/\b(last|this|past|previous|ytd|year to date|q[1-4]|20\d\d)\b/.test(q)) return false; // states a period
  return /\b(all|every|list|what are|which are|distinct|different)\b/.test(q);
}

/** The period recommended when the question states none and no preference is
 *  set. Still only a RECOMMENDATION — shown on the form and changeable. */
export function defaultTimeframe(question = ""): Resolution {
  if (isCatalogQuestion(question)) return { label: "All time", sql: "-- no date filter" };
  const y = new Date().getFullYear();
  return { label: `This year (${y})`, sql: `BETWEEN '${y}-01-01' AND '${y}-12-31'` };
}

/** An already-decided value shown as read-only context on the confirm card. */
export type DecidedItem = { category: string; label: string; source: ResolutionSource };

export type HybridOutcome =
  | {
      kind: "ask";
      round: 1 | 2;
      questions: FormQuestion[];
      resolutions: Resolutions;
      sources: Sources;
      reasons: Reasons;
      /** True when the form is a confirmation of recommendations rather than a
       *  set of genuinely open questions. */
      confirming: boolean;
      /** Values already settled by the question or a saved preference. */
      decided: DecidedItem[];
    }
  | { kind: "done"; resolutions: Resolutions; sources: Sources; reasons: Reasons };

/**
 * V7.1 hybrid gate — "assume, then confirm".
 *
 * Resolves every category it reasonably can and only asks about what is
 * genuinely undecidable, tracking where each value came from:
 *   1. the QUESTION (explicit statements always win)
 *   2. the user's saved Preferences
 *   3. answers they just gave on a form
 *   4. a grounded assumption, adopted only at high/medium confidence
 * Dates are derived, never asked: no period stated means "All time" (nothing
 * excluded) and the date column follows the product/division.
 */
export async function resolveHybrid(
  question: string,
  amb: AmbMap,
  selections: Resolutions,
  config: Config = {},
  onUsage?: (u: UsageEntry | null) => void,
  prior: PriorTurn | null = null
): Promise<HybridOutcome> {
  const resolutions: Resolutions = {};
  const sources: Sources = {};
  const reasons: Reasons = {};

  const put = (cat: string, val: Resolution, src: ResolutionSource, why?: string) => {
    resolutions[cat] = val;
    sources[cat] = src;
    if (why) reasons[cat] = why;
    else delete reasons[cat];
  };

  // 1. The question decides it outright.
  for (const [cat, val] of Object.entries(carryClear(amb))) put(cat, val, "question");

  // 2. Answers given earlier in THIS chat carry into the follow-up. Above saved
  //    Preferences on purpose: what you just told me beats a standing default.
  for (const [cat, val] of Object.entries(applyInherited(amb, prior, question))) {
    if (!resolutions[cat]) put(cat, val, "carried");
  }

  // 3. Saved Preferences fill whatever is still open.
  for (const [cat, val] of Object.entries(applyConfig(amb, config, question))) {
    if (!resolutions[cat]) put(cat, val, "config");
  }

  // 4. Anything the user answered on a form wins over everything above.
  for (const [cat, val] of Object.entries(selections)) put(cat, val, "asked");

  // 4. Propose a value for everything still open. Nothing is adopted outright —
  //    a proposal becomes a RECOMMENDATION the user confirms below.
  const open = AUTO_CATS.filter(
    (c) => amb[c]?.status === "ambiguous" && !resolutions[c] && fullOptions(c).length > 0
  );
  const recommended: Record<string, { key: string; reason: string }> = {};
  const toAsk: string[] = [];
  if (open.length) {
    const proposed = await proposeAssumptions(question, open, amb, onUsage);
    for (const cat of open) {
      const got = proposed[cat];
      const opt = got ? avail(CLARIFY_FLAT[cat]?.options ?? {})[got.key] : undefined;
      if (opt && ADOPT_CONFIDENCE.has(got!.confidence)) {
        recommended[cat] = { key: got!.key, reason: got!.reason };
      }
      // Low confidence (or no proposal) simply has no recommendation.
      toAsk.push(cat);
    }
  }

  // 5. The period, treated the same way — recommended, not imposed.
  const dw = amb.date_window;
  let timeframeQuestion: FormQuestion | null = null;
  if (dw && dw.status !== "not_applicable" && !resolutions.timeframe) {
    if (dw.status === "clear" && dw.value) {
      const st = (dw.start || "").trim();
      const en = (dw.end || "").trim();
      const frag = st && en ? `BETWEEN '${st}' AND '${en}'` : st ? `>= '${st}'` : (!st && !en ? "-- no date filter" : "");
      put("timeframe", { label: dw.value, sql: frag }, "question");
    } else {
      const fallback = defaultTimeframe(question);
      const opts = timeframeOptions();
      const match = opts.find((o) => o.label === fallback.label) ?? opts[0];
      timeframeQuestion = {
        category: "timeframe",
        label: "Which time period?",
        options: opts,
        recommendedKey: match?.key,
        recommendedReason: fallback.sql.startsWith("--")
          ? "you're asking for the full list, so nothing is excluded by date — narrow it if you meant a period"
          : "no period stated — this year is the usual scope; change it to widen",
      };
    }
  }

  // 6. Ask once: confirm the recommendations and decide anything left open.
  if (toAsk.length || timeframeQuestion) {
    // Two ways a held value can be overridden by the question: a standing
    // Preference, or an answer carried from earlier in this chat. Both are
    // re-asked rather than silently dropped, and both say WHICH it was.
    const conflicts = configConflicts(amb, config, question);
    const carriedConflicts = inheritedConflicts(amb, prior, question);
    const hintFor = (c: string): string | undefined => {
      if (carriedConflicts[c])
        return `Earlier in this chat you chose “${carriedConflicts[c]}”, but this question looks like it means something else — please confirm.`;
      if (conflicts[c])
        return `Your saved default is “${conflicts[c]}”, but this question looks like it means something else — please confirm.`;
      return undefined;
    };
    const questions: FormQuestion[] = toAsk.map((c) => ({
      category: c,
      label: CLARIFY_FLAT[c]?.label ?? c,
      // Show the full catalog so a recommendation can always be overridden.
      options: recommended[c] ? fullOptions(c) : optionsFor(c, amb),
      recommendedKey: recommended[c]?.key,
      recommendedReason: recommended[c]?.reason,
      defaultHint: hintFor(c),
    }));
    if (timeframeQuestion) questions.push(timeframeQuestion);

    // A date filter will apply unless the period is "all time". When it does,
    // let the user CONFIRM which date column it uses instead of deriving it
    // silently. Recommendation is derived from the values being confirmed (an
    // asked category isn't in `resolutions` yet, so fold in its recommendation).
    const willFilter = timeframeQuestion
      ? true
      : !!resolutions.timeframe && !String(resolutions.timeframe.sql).startsWith("--");
    if (willFilter && !resolutions.date_column) {
      const effective: Resolutions = { ...resolutions };
      for (const c of ["division", "product"] as const) {
        if (!effective[c] && recommended[c]) {
          const opt = fullOptions(c).find((o) => o.key === recommended[c]!.key);
          if (opt) effective[c] = { label: opt.label, sql: opt.sql };
        }
      }
      questions.push(dateColumnQuestion(effective, question));
    }

    return {
      kind: "ask",
      round: 1,
      questions,
      resolutions,
      sources,
      reasons,
      confirming: questions.some((q) => !!q.recommendedKey),
      decided: Object.entries(resolutions).map(([category, r]) => ({
        category,
        label: r.label,
        source: sources[category] ?? "asked",
      })),
    };
  }

  // 7. Nothing to confirm. Only NOW derive the date column, and only if the user
  //    didn't already choose it — a confirmed choice must never be overwritten.
  if (dw && dw.status !== "not_applicable") {
    const noFilter = String(resolutions.timeframe?.sql ?? "").startsWith("--");
    if (!noFilter && resolutions.timeframe && !resolutions.date_column) {
      put("date_column", deriveDateColumn(resolutions, question), "assumed");
    } else if (noFilter) {
      delete resolutions.date_column;
      delete sources.date_column;
    }
  }

  return { kind: "done", resolutions, sources, reasons };
}

// ── contract + must-tokens (deterministic post-check) ─────────────────────────
export function buildContract(resolutions: Resolutions): { text: string; mustTokens: string[] } {
  const entries = Object.entries(resolutions);
  if (!entries.length) return { text: "", mustTokens: [] };

  const req = [
    "RESOLVED BY THE USER — REQUIRED SQL ELEMENTS.",
    "The final query MUST honour every numbered line. These OVERRIDE the GUIDANCE",
    "section and the question's own wording (e.g. if the question says 'paid' but the",
    "resolved metric is commission earned, use commission earned — the user decided):",
  ];
  let n = 0;
  const dc = resolutions.date_column;
  const tf = resolutions.timeframe;
  for (const [c, { label, sql }] of entries) {
    if (c === "date_column" || c === "timeframe") continue;
    n += 1;
    // Render with the DB's real column casing/quoting so the agent can copy it verbatim.
    const f = qualifyFragment(sql || "");
    if (f && !f.startsWith("--") && f !== label) req.push(`  ${n}. ${c} = ${label}  ->  the SQL MUST use: ${f}`);
    else if (f.startsWith("--") || label.toLowerCase().includes("all")) {
      // Name the columns explicitly. "do NOT add any payment_status filter" was
      // too abstract to stop the model reaching for Payment_Status_Id = 2.
      const cols = categoryColumns(c);
      req.push(
        `  ${n}. ${c} = ${label}  ->  do NOT add any ${c} filter/condition` +
          (cols.length
            ? `. There must be NO WHERE/AND condition comparing ${cols.join(" or ")} to a value ` +
              `(an ID comparison such as ..._id = 2 counts as a filter and is FORBIDDEN here). ` +
              `Joining the lookup table to DISPLAY the name is fine.`
            : "")
      );
    } else req.push(`  ${n}. ${c} = ${label}  (user's own words — honour exactly)`);
  }
  if (tf) {
    n += 1;
    const col = qualifyFragment(dc?.sql || "") || dc?.label || "the relevant date column";
    if ((tf.sql || "").startsWith("--")) req.push(`  ${n}. timeframe = ${tf.label}  ->  no date filter`);
    else if (tf.sql) req.push(`  ${n}. date filter MUST be:  ${col} ${tf.sql}`);
    else
      req.push(
        `  ${n}. date period = ${tf.label}  ->  MUST be applied as a WHERE filter on ${col} (compute the exact bounds)`
      );
  }
  return { text: req.join("\n"), mustTokens: mustTokens(resolutions) };
}

/** Distinctive substrings the final SQL must contain — column names + quoted
 *  literals from catalog fragments (they survive any table aliasing). */
export function mustTokens(resolutions: Resolutions): string[] {
  const fragTokens = (frag: string): string[] => [
    ...(frag.match(/'[^']*'/g) ?? []),
    ...[...frag.matchAll(/\b\w+\.(\w+)/g)].map((m) => m[1]),
  ];
  const toks: string[] = [];
  for (const [cat, { label, sql }] of Object.entries(resolutions)) {
    if (cat === "date_column" || cat === "timeframe") continue;
    const f = sql || "";
    if (f && !f.startsWith("--") && f !== label) toks.push(...fragTokens(f));
  }
  const dc = resolutions.date_column;
  const tf = resolutions.timeframe;
  if (dc && tf && tf.sql && !tf.sql.startsWith("--")) {
    toks.push(...fragTokens(dc.sql || ""));
    const first = (tf.sql.match(/'[^']*'/g) ?? [])[0];
    if (first) toks.push(first);
  }
  const seen: string[] = [];
  for (const t of toks) if (t && !seen.some((x) => x.toLowerCase() === t.toLowerCase())) seen.push(t);
  return seen;
}

// ── forbidden filters: enforcing the choices that mean "do NOT filter" ────────
//
// mustTokens() can only check that something IS present, and it deliberately
// skips `--` fragments — so "All statuses" produced NO check at all and was
// enforced by a line of prose the model was free to ignore. It did ignore it:
// the same query kept coming back with Payment_Status_Id = 2 even with "All
// statuses" set in BOTH the preferences and the clarify form. This is the other
// half of the contract — the deterministic check that a filter is ABSENT.

export type ForbiddenFilter = { category: string; label: string; columns: string[] };

/** The columns that identify a category, read off its own catalog options.
 *  Includes the `_id` sibling of any `*_name` column: a lookup table is just as
 *  often filtered by its ID, and that is exactly how this bug showed up. */
function categoryColumns(cat: string): string[] {
  const c = CLARIFY_FLAT[cat];
  if (!c) return [];
  const out = new Set<string>();
  const add = (col: string) => {
    const lc = col.toLowerCase();
    out.add(lc);
    const m = lc.match(/^(.*)_name$/);
    if (m) out.add(`${m[1]}_id`);
  };
  for (const opt of Object.values(c.options)) {
    for (const [, col] of opt.requires ?? []) add(col);
    for (const m of (opt.sql || "").matchAll(/\b\w+\.(\w+)/g)) add(m[1]);
  }
  return [...out];
}

/** For every category the user resolved to "no filter", the columns the final
 *  SQL must therefore NOT constrain. */
export function forbiddenFilters(resolutions: Resolutions): ForbiddenFilter[] {
  const out: ForbiddenFilter[] = [];
  for (const [cat, r] of Object.entries(resolutions ?? {})) {
    if (cat === "date_column" || cat === "timeframe") continue;
    if (!String(r?.sql ?? "").trim().startsWith("--")) continue; // only no-filter choices
    const columns = categoryColumns(cat);
    if (columns.length) out.push({ category: cat, label: r.label, columns });
  }
  return out;
}

export type FilterViolation = { category: string; label: string; column: string };

/**
 * Which forbidden columns the SQL actually constrains.
 *
 * Only a comparison against a LITERAL counts. `JOIN payment_status ps ON
 * ps.Payment_Status_Id = p.Payment_Status_Id` compares two columns and is
 * required to display the status name — flagging it would push the model into
 * dropping the join and showing raw IDs. `Payment_Status_Id = 2` compares
 * against a literal and is the filter the user said not to apply.
 */
export function violatedFilters(sql: string, forbidden: ForbiddenFilter[]): FilterViolation[] {
  const hits: FilterViolation[] = [];
  if (!sql) return hits;
  for (const f of forbidden) {
    for (const column of f.columns) {
      const re = new RegExp(
        // optional alias, optional "  or [ ] quoting, the column, an operator,
        // then the start of a literal (quote or digit), allowing IN ( ... .
        `\\b(?:\\w+\\s*\\.\\s*)?["\\[]?${column}["\\]]?\\s*` +
          `(?:=|!=|<>|>=|<=|>|<|\\bNOT\\s+IN\\b|\\bIN\\b|\\bNOT\\s+LIKE\\b|\\bLIKE\\b|\\bILIKE\\b)\\s*` +
          `(?:\\(\\s*)?['\\d]`,
        "i"
      );
      if (re.test(sql)) hits.push({ category: f.category, label: f.label, column });
    }
  }
  return hits;
}

// ── probe conditions: contradiction pre-check + 0-row diagnosis ───────────────
/** Probe FROM/JOIN clause with the DB's real column casing, then aliased.
 *  Built at call time because it depends on the introspected schema. */
function probeBase(): string {
  const qualified = qualifyFragment(
    "FROM opportunity o JOIN commission cm ON commission.opportunity_id = opportunity.opportunity_id " +
      "JOIN contact c ON commission.contact_id = contact.contact_id"
  );
  return qualified
    .replace(/\bopportunity\./g, "o.")
    .replace(/\bcommission\./g, "cm.")
    .replace(/\bcontact\./g, "c.");
}

/** Probe base for questions that filter on PAYMENT attributes. Without this a
 *  payment_status choice is silently un-probed, so a contradictory combination
 *  gets no early warning. The commission/opportunity side is LEFT-joined because
 *  most payments do not link back to a commission in this data. */
function probeBasePayment(): string {
  const qualified = qualifyFragment(
    "FROM payment p " +
      "JOIN payment_status ps ON payment.payment_status_id = payment_status.payment_status_id " +
      "LEFT JOIN commission cm ON payment.commission_id = commission.commission_id " +
      "LEFT JOIN contact c ON commission.contact_id = contact.contact_id " +
      "LEFT JOIN opportunity o ON commission.opportunity_id = opportunity.opportunity_id"
  );
  return qualified
    .replace(/\bpayment_status\./g, "ps.")
    .replace(/\bpayment\./g, "p.")
    .replace(/\bopportunity\./g, "o.")
    .replace(/\bcommission\./g, "cm.")
    .replace(/\bcontact\./g, "c.");
}

/** Payment-side conditions need the payment base to be probeable at all. */
function baseFor(conds: Array<[string, string]>): string {
  return conds.some(([, c]) => /\b(ps|p)\./.test(c)) ? probeBasePayment() : probeBase();
}

/** [(label, condition)] — safe, self-contained conditions on opportunity/
 *  commission/contact. Data-driven; no hardcoded incompatible pairs. */
export function resolutionConditions(resolutions: Resolutions): Array<[string, string]> {
  const conds: Array<[string, string]> = [];
  // Qualify to the DB's real casing FIRST, then alias the tables.
  const rw = (f: string) =>
    qualifyFragment(f)
      .replace(/\bopportunity\./g, "o.")
      .replace(/\bcommission\./g, "cm.")
      .replace(/\bcontact\./g, "c.");
  for (const [cat, { label, sql }] of Object.entries(resolutions)) {
    const f = sql || "";
    if (!f || f.startsWith("--") || f === label) continue;
    if (["metric", "location", "date_column", "timeframe"].includes(cat)) continue;
    if (f.includes("->")) {
      const left = f.split("->")[0].trim();
      if (left.startsWith("opportunity.")) conds.push([`rep_role = ${label}`, `${rw(left)} IS NOT NULL`]);
      continue;
    }
    if (/(=|ILIKE| IN |LIKE)/i.test(f)) conds.push([`${cat} = ${label}`, `(${rw(f)})`]);
  }
  const dc = resolutions.date_column;
  const tf = resolutions.timeframe;
  if (dc && tf && tf.sql && !tf.sql.startsWith("--")) {
    // Alias must follow the date column's OWN table. This used to hardcode `o.`
    // (opportunity), which silently broke the probe as soon as the date column
    // could be payment.Payment_Due_Date or contact.Start_Date.
    const qualified = qualifyFragment(dc.sql || "");
    const [table, colname] = qualified.split(".");
    const alias =
      { opportunity: "o", commission: "cm", contact: "c", payment: "p", payment_status: "ps" }[
        (table || "").toLowerCase()
      ] ?? "";
    if (colname && alias) conds.push([`date ${tf.label}`, `${alias}.${colname} ${tf.sql}`]);
  }
  return conds;
}

export async function probeCount(conds: Array<[string, string]>): Promise<number | null> {
  if (!conds.length) return null;
  try {
    const where = conds.map(([, c]) => c).join(" AND ");
    const r = await getPool().query(`SELECT COUNT(*) AS n ${baseFor(conds)} WHERE ${where}`);
    return Number(r.rows[0]?.n ?? 0);
  } catch {
    return null;
  }
}

/** Add each resolved filter cumulatively; return which one empties the result. */
export async function diagnoseZero(conds: Array<[string, string]>): Promise<string | null> {
  try {
    const applied: string[] = [];
    let prev: number | null = null;
    for (const [label, cond] of conds) {
      applied.push(cond);
      const r = await getPool().query(`SELECT COUNT(*) AS n ${baseFor(conds)} WHERE ${applied.join(" AND ")}`);
      const n = Number(r.rows[0]?.n ?? 0);
      if (n === 0) {
        return (
          `The filter that empties the result: ${label}` +
          (prev !== null ? ` — before adding it there were ${prev} matching records.` : "")
        );
      }
      prev = n;
    }
  } catch {
    /* diagnosis is best-effort */
  }
  return null;
}
