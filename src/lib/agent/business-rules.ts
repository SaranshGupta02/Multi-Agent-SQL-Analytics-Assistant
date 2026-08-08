// F4 — the business dictionary as a binding contract, not decoration.
//
// `_schema_synonyms` already holds client-validated definitions for nearly every
// question that failed on the Jul 28 call: "overdue" means unpaid payments past
// their due date, "advance commissions" means a Payment_Type_Name filter, and so
// on. Until now those 36 rows were appended as flat prose at the very TAIL of an
// already-huge system prompt, with nothing checking that the model applied any of
// them. Whether the advance clause appeared was therefore a function of whether
// the model happened to read that far that day — which is I6 ("yesterday it did
// give me that clause… I don't see it coming here now today") in one sentence,
// and the same mechanism explains the missing overdue-status condition (I4b) and
// the missing opportunity-not-finalized clause (I8).
//
// This module turns the terms present in ONE question into three things:
//   1. a REQUIRED BUSINESS RULES block for the TOP of the prompt — matched terms
//      only, never all 36, so prompt cost tracks the question rather than the
//      dictionary. That matters because the client expects the dictionary to grow
//      to 300–400 lines (Jul 29, J8);
//   2. deterministic must-tokens that ride the SAME retry loop F1 built, so a
//      weak model cannot silently drop them (I12: prompt-only rules are exactly
//      what a weak model ignores; deterministic checks are what it cannot);
//   3. the tables each rule needs, feeding the F5 schema-load union.
//
// ── why every row is classified first ────────────────────────────────────────
//
// `resolves_to` is a hand-maintained column mixing real SQL with shorthand, and
// a third of the live rows are not executable SQL at all:
//
//     paid            -> "SUM(payment.Amount) WHERE Payment_Status_Id = 2"
//     net commission  -> "commission.Commission_Amount - COALESCE(commissions_identifiers @Reductions, 0)"
//     deductions      -> "commissions_identifiers pivoted via application_metadata"
//     commission rule -> "commission_rule (named only)"
//     bonus           -> "AMBIGUOUS"
//     forge counter   -> "NOT IN DATASET"
//
// Promoting those verbatim would be actively harmful, and one of them is a trap:
// "paid" is an extremely common word and its row carries `Payment_Status_Id = 2`.
// Enforcing that would re-introduce J1/I2 — the top blocker reported twice, the
// one F1 exists to fix — as a *feature*. So a row becomes binding only when it is
// a real predicate whose columns are verified against the live schema; everything
// else still informs the model as guidance, which is strictly better than today.
//
// ── and why the user always outranks a rule ──────────────────────────────────
//
// The Jul 29 call sanctioned hard-coding business defaults (G8) with an explicit
// caveat: they must stay overridable. So a rule clause that constrains a column
// the user has chosen NOT to filter is dropped — see `bindingTokens`. A rule is a
// default for what the question and the menu leave unsaid, never an override.

import { matchedSynonymTerms } from "./schema-prompt";
import { listTables, getColumns } from "../db";
import { qualifyFragment } from "./identifiers";
import { scanSql } from "../sql-columns";

export type RuleKind =
  /** Real, schema-verified SQL predicate — binding. */
  | "predicate"
  /** A definition we understand but cannot mechanically enforce (a bare column,
   *  a formula, prose). Shown to the model, never turned into a must-token. */
  | "guidance"
  /** The dictionary itself says the term is ambiguous — must not be assumed. */
  | "ambiguous"
  /** The dictionary says the data is not loaded. Answerable by no query. */
  | "blocked";

/** One AND-separated piece of a predicate, kept separate so a clause the user
 *  has overridden can be dropped without losing the rest of the rule. */
export type RuleClause = {
  text: string;
  /** Lower-case column names this clause constrains (schema-verified). */
  columns: string[];
  /** Substrings the SQL must contain for this clause to count as applied. */
  tokens: string[];
};

export type BusinessRule = {
  term: string;
  resolvesTo: string;
  note: string;
  kind: RuleKind;
  clauses: RuleClause[];
  /** Tables this rule needs loaded, resolved against the live schema. */
  tables: string[];
};

// ── live-schema index: column name -> the table(s) that have it ──────────────

let _index: Map<string, string[]> | null = null;

/** Lower-case column name -> owning table(s), built once from the introspected
 *  schema. Needed because the dictionary's own table qualification is not
 *  reliable — `advance commissions` says `payment.payment_type_name`, but that
 *  column lives on `payment_type`. Resolving by column NAME against the real
 *  schema is correct where trusting the prefix is not. */
function columnIndex(): Map<string, string[]> {
  if (_index) return _index;
  const idx = new Map<string, string[]>();
  try {
    for (const t of listTables()) {
      let cols: Array<{ name: string }>;
      try {
        cols = getColumns(t);
      } catch {
        continue;
      }
      for (const c of cols) {
        const k = c.name.toLowerCase();
        const owners = idx.get(k);
        if (owners) owners.push(t);
        else idx.set(k, [t]);
      }
    }
  } catch {
    /* schema not introspected yet — an empty index degrades to "no rules bind" */
  }
  _index = idx;
  return idx;
}

/** Reset the schema index (call after a schema re-introspection, and in tests). */
export function resetBusinessRuleCache(): void {
  _index = null;
}

/** The single table owning `column`, or "" when unknown or ambiguous. A name on
 *  several tables (Contact_Id) tells us nothing about which to load, so it is
 *  deliberately not resolved rather than guessed. */
function ownerTable(column: string): string {
  const owners = columnIndex().get(column.toLowerCase());
  return owners && owners.length === 1 ? owners[0] : "";
}

function isRealColumn(name: string): boolean {
  return columnIndex().has(name.toLowerCase());
}

function isRealTable(name: string): boolean {
  try {
    return listTables().includes(name);
  } catch {
    return false;
  }
}

// ── parsing a resolves_to fragment ───────────────────────────────────────────

/** Text outside single-quoted literals, so a literal's contents are never
 *  mistaken for an identifier ('On Hold' must not read as a column). */
function codeOnly(fragment: string): string {
  return fragment
    .split(/('(?:[^']|'')*')/g)
    .filter((_, i) => i % 2 === 0)
    .join(" ");
}

/** Shapes that mean "this row is documentation, not SQL". Each one is present in
 *  the live dictionary today, so none of these is hypothetical. */
function looksUnexecutable(fragment: string): boolean {
  return (
    /@/.test(fragment) || //            @Reductions  (net commission)
    /->/.test(fragment) || //           a -> b       (original commission amount)
    /\(named only\)/i.test(fragment) || // commission rule
    /\bpivoted\b|\bquarter-to-date\b/i.test(fragment) || // deductions, projected backend bonus
    // "SUM(x) WHERE y" — an aggregate carrying a filter. Not valid SQL, and the
    // filter belongs to a clarify category the user controls. This is the `paid`
    // row, and the same defect already removed from the metric catalog (B6).
    /\bWHERE\b/i.test(fragment)
  );
}

const COMPARISON = /(?:<=|>=|<>|!=|=|<|>|\bI?LIKE\b|\bIN\b|\bIS\s+NOT\s+NULL\b|\bIS\s+NULL\b)/i;

/** Split on AND at paren depth 0, so `(a OR b) AND c` yields two clauses and not
 *  three. Reuses the same depth-aware scanner the add-columns splice is built on. */
function splitClauses(fragment: string): string[] {
  const s = scanSql(fragment);
  const out: string[] = [];
  let start = 0;
  const re = /\bAND\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(fragment)) !== null) {
    if (!s.code[m.index] || s.depth[m.index] !== 0) continue;
    out.push(fragment.slice(start, m.index));
    start = m.index + m[0].length;
  }
  out.push(fragment.slice(start));
  return out.map((c) => c.trim()).filter(Boolean);
}

/** Build one clause, or null when it constrains nothing we can verify.
 *
 *  Tokens are column NAMES and quoted LITERALS, never whole expressions — the
 *  same choice `mustTokens()` already makes, and for the same reason: they
 *  survive aliasing and quoting, so `p."Payment_Due_Date"` still satisfies a
 *  rule written as `payment.Payment_Due_Date`. */
function buildClause(text: string): RuleClause | null {
  if (!COMPARISON.test(text)) return null;

  const columns: string[] = [];
  const code = codeOnly(text);
  // Every identifier-looking word, qualified or bare, kept only when the live
  // schema confirms it is a real column. Keywords and table names fall away on
  // their own, so no keyword list is needed (and none can go stale).
  for (const m of code.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
    const word = m[1];
    if (!isRealColumn(word)) continue;
    const lc = word.toLowerCase();
    if (!columns.includes(lc)) columns.push(lc);
  }
  if (!columns.length) return null;

  const literals = text.match(/'(?:[^']|'')*'/g) ?? [];
  const tokens: string[] = [];
  for (const t of [...columns, ...literals]) {
    if (!tokens.some((x) => x.toLowerCase() === t.toLowerCase())) tokens.push(t);
  }
  return { text: text.trim(), columns, tokens };
}

/**
 * Attach the owning table to columns the dictionary wrote bare.
 *
 * Rows are inconsistent about qualification — `overdue` writes
 * `payment.Payment_Due_Date` and then plain `payment_status_name` in the same
 * fragment. Since the block tells the model to use the rule "exactly", it should
 * be something it can copy without first working out where the column lives.
 * Runs before `qualifyFragment`, which then applies the live casing and quoting.
 */
function qualifyBareColumns(fragment: string): string {
  return fragment
    .split(/('(?:[^']|'')*')/g)
    .map((part, i) => {
      if (i % 2 === 1) return part; // a quoted literal
      // Skip anything already qualified on either side of a dot.
      return part.replace(/(?<![.\w])([A-Za-z_]\w*)(?!\s*\.)/g, (whole, word: string) => {
        const owner = ownerTable(word);
        return owner ? `${owner}.${word}` : whole;
      });
    })
    .join("");
}

/** Tables a fragment needs: an explicit prefix when it is a real table, plus the
 *  owner of every verified column. Shared by the synonym rules and the resolved
 *  clarify fragments (F5). */
export function tablesInFragment(fragment: string): string[] {
  const out: string[] = [];
  const add = (t: string) => {
    if (t && !out.includes(t)) out.push(t);
  };
  const code = codeOnly(fragment || "");
  for (const m of code.matchAll(/\b([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\b/g)) {
    if (isRealTable(m[1])) add(m[1]);
  }
  for (const m of code.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
    if (isRealColumn(m[1])) add(ownerTable(m[1]));
  }
  return out;
}

function classify(resolvesTo: string): { kind: RuleKind; clauses: RuleClause[] } {
  const raw = (resolvesTo || "").trim();
  if (/^NOT\s+IN\s+DATASET$/i.test(raw)) return { kind: "blocked", clauses: [] };
  if (/^AMBIGUOUS$/i.test(raw)) return { kind: "ambiguous", clauses: [] };
  if (looksUnexecutable(raw)) return { kind: "guidance", clauses: [] };

  const clauses = splitClauses(raw)
    .map(buildClause)
    .filter((c): c is RuleClause => c !== null);
  return clauses.length ? { kind: "predicate", clauses } : { kind: "guidance", clauses: [] };
}

// ── matching a question ──────────────────────────────────────────────────────

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One `_schema_synonyms` row, as `matchedSynonymTerms` returns it. */
export type SynonymRow = { term: string; resolvesTo: string; note: string };

/**
 * Classify dictionary rows against one question. Pure — the caller supplies the
 * rows, so this is exercisable without a database.
 *
 * Matching is by WHOLE WORD. `matchedSynonymTerms` matches on a bare substring,
 * which is fine for prose at the tail of a prompt but not for something binding:
 * "club" fires inside "concluded", and "paid" inside "unpaid" — the exact
 * inversion of its meaning. Longest term first, so the most specific definition
 * leads the block.
 */
export function buildRules(rows: SynonymRow[], question: string): BusinessRule[] {
  const q = question || "";
  const out: BusinessRule[] = [];
  for (const s of rows) {
    const re = new RegExp(`(?<![A-Za-z0-9])${escapeRe(s.term)}(?![A-Za-z0-9])`, "i");
    if (!re.test(q)) continue;
    const { kind, clauses } = classify(s.resolvesTo);
    out.push({
      term: s.term,
      resolvesTo: s.resolvesTo,
      note: s.note,
      kind,
      clauses,
      tables: kind === "predicate" ? tablesInFragment(s.resolvesTo) : [],
    });
  }
  return out.sort((a, b) => b.term.length - a.term.length);
}

/** The dictionary terms this question uses, read from the loaded dictionary. */
export function matchedBusinessRules(question: string): BusinessRule[] {
  return buildRules(matchedSynonymTerms(question), question);
}

/** Terms the dictionary marks as not present in the data at all. */
export function blockedRules(rules: BusinessRule[]): BusinessRule[] {
  return rules.filter((r) => r.kind === "blocked");
}

/** Every table the matched rules need loaded (F5). */
export function businessRuleTables(rules: BusinessRule[]): string[] {
  const out: string[] = [];
  for (const r of rules) for (const t of r.tables) if (!out.includes(t)) out.push(t);
  return out;
}

/**
 * Must-tokens from the matched rules, minus anything the user has overridden.
 *
 * `forbiddenColumns` comes from F1: the columns a category resolved to "all /
 * no filter" forbids. A rule clause touching one of those is dropped — asking
 * for "overdue payments" with payment status set to *All statuses* must not
 * quietly re-apply the status half of the overdue definition. Dropping is
 * per-CLAUSE, not per-rule, so the date half of "overdue" still binds; only the
 * part the user actually overrode goes.
 */
export function bindingTokens(rules: BusinessRule[], forbiddenColumns: string[] = []): string[] {
  const banned = new Set(forbiddenColumns.map((c) => c.toLowerCase()));
  const out: string[] = [];
  for (const r of rules) {
    if (r.kind !== "predicate") continue;
    for (const c of r.clauses) {
      if (c.columns.some((col) => banned.has(col))) continue;
      for (const t of c.tokens) {
        if (!out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
      }
    }
  }
  return out;
}

/** Rule clauses suppressed because the user's own choices override them — shown
 *  in the prompt so the model is told explicitly, not left to infer it. */
function overriddenClauses(rules: BusinessRule[], forbiddenColumns: string[]): string[] {
  const banned = new Set(forbiddenColumns.map((c) => c.toLowerCase()));
  const out: string[] = [];
  for (const r of rules) {
    for (const c of r.clauses) {
      if (c.columns.some((col) => banned.has(col))) out.push(`${r.term}: ${c.text}`);
    }
  }
  return out;
}

/**
 * The REQUIRED BUSINESS RULES block, for the top of the SQL prompt.
 *
 * Predicates are rendered through `qualifyFragment` so the model sees the live
 * database's real casing and quoting and can copy them verbatim — the same
 * treatment the resolved clarify contract gets.
 */
export function businessRulesBlock(rules: BusinessRule[], forbiddenColumns: string[] = []): string {
  const usable = rules.filter((r) => r.kind !== "blocked");
  if (!usable.length) return "";

  const banned = new Set(forbiddenColumns.map((c) => c.toLowerCase()));
  const lines: string[] = [];

  for (const r of usable) {
    if (r.kind === "predicate") {
      const kept = r.clauses.filter((c) => !c.columns.some((col) => banned.has(col)));
      if (!kept.length) continue;
      lines.push(
        `  • "${r.term}" MUST be expressed as: ` +
          kept.map((c) => qualifyFragment(qualifyBareColumns(c.text))).join(" AND ")
      );
      if (r.note) lines.push(`      context: ${r.note}`);
    } else if (r.kind === "ambiguous") {
      lines.push(
        `  • "${r.term}" is AMBIGUOUS in this database — do not guess a filter for it. ` +
          `Use only what the RESOLVED section already decided.`
      );
      if (r.note) lines.push(`      context: ${r.note}`);
    } else {
      lines.push(`  • "${r.term}" means: ${r.resolvesTo}`);
      if (r.note) lines.push(`      context: ${r.note}`);
    }
  }
  if (!lines.length) return "";

  const overridden = overriddenClauses(rules, forbiddenColumns);
  return (
    "=== REQUIRED BUSINESS RULES (this company's definitions — apply them exactly) ===\n" +
    "These are the client's own validated definitions for terms used in this question.\n" +
    lines.join("\n") +
    (overridden.length
      ? "\n  NOTE — the user has explicitly overridden these parts, so DO NOT apply them:\n" +
        overridden.map((o) => `      ${o}`).join("\n")
      : "") +
    "\nThe RESOLVED BY THE USER section outranks every rule above: where they " +
    "disagree, the user's choice wins.\n"
  );
}

/** The reply for a question about data that is not in the dataset. Answering
 *  honestly is the point — a query would return plausible, wrong rows. */
export function blockedMessage(blocked: BusinessRule[]): string {
  const terms = blocked.map((b) => `"${b.term}"`).join(" and ");
  const plural = blocked.length > 1;
  return (
    `I don't have the data for ${terms} yet — ${plural ? "those aren't" : "that isn't"} ` +
    `part of the information loaded into this system, so I can't answer ${plural ? "them" : "it"} ` +
    `without guessing. Once that data is added I'll be able to. ` +
    `If you meant something else by ${plural ? "those terms" : "that term"}, tell me and I'll take another look.`
  );
}
