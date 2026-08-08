// V4 port: the unified clarify/resolution catalog (9 ambiguity categories) that
// backs the SQL-generation resolution tools. Ported verbatim (data + logic) from
// the V4 "Tools" notebook's CLARIFY_LOOKUP + helpers.
//
// Web adaptation: the notebook asks an admin via console input() when a category
// is ambiguous. A web server can't block on console input, so resolution is
// DETERMINISTIC here — longest-trigger auto-match against the question, else the
// category's declared default. Column-availability gating is case-INSENSITIVE so
// the lowercase catalog matches the live (CamelCase) DB and options whose columns
// don't exist yet auto-hide.

import { getColumns } from "../db";

export type ClarifyOption = {
  label: string;
  sql: string;
  requires: Array<[string, string]>; // [table, column]
  triggers: string[];
  who?: string;
};
export type FlatCategory = {
  triggers: string[];
  label: string;
  note: string;
  options: Record<string, ClarifyOption>;
  default: string;
};
export type DateContext = {
  context_triggers: string[];
  label: string;
  note: string;
  options: Record<string, ClarifyOption>;
  default: string;
};
export type DateCategory = {
  triggers: string[];
  contexts: Record<string, DateContext>;
  default_context: string;
};

// ── column-existence cache (case-insensitive) ────────────────────────────────
const _colCache = new Map<string, Set<string>>();
function colSet(table: string): Set<string> {
  let s = _colCache.get(table);
  if (!s) {
    try {
      s = new Set(getColumns(table).map((c) => c.name.toLowerCase()));
    } catch {
      s = new Set();
    }
    _colCache.set(table, s);
  }
  return s;
}
/** Reset the column cache (call after a schema re-introspection). */
export function resetColumnCache(): void {
  _colCache.clear();
}
export function colExists(table: string, column: string): boolean {
  return colSet(table).has(column.toLowerCase());
}
function optAvailable(opt: ClarifyOption): boolean {
  return (opt.requires ?? []).every(([t, c]) => colExists(t, c));
}
/** Keep only options whose required columns all exist in the live schema. */
export function avail(options: Record<string, ClarifyOption>): Record<string, ClarifyOption> {
  const out: Record<string, ClarifyOption> = {};
  for (const [k, v] of Object.entries(options)) if (optAvailable(v)) out[k] = v;
  return out;
}
export function fired(question: string, triggers: string[]): boolean {
  const ql = question.toLowerCase();
  return triggers.some((t) => ql.includes(t));
}
/** Longest-trigger auto-match: returns the option key iff exactly one matches. */
export function autoResolve(question: string, options: Record<string, ClarifyOption>): string | null {
  const ql = question.toLowerCase();
  const matches: string[] = [];
  for (const [key, opt] of Object.entries(options)) {
    if (!optAvailable(opt)) continue;
    const trigs = [...(opt.triggers ?? [])].sort((a, b) => b.length - a.length);
    for (const t of trigs) {
      if (ql.includes(t)) {
        matches.push(key);
        break;
      }
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

// ── the catalog (verbatim from V4 cell 10) ───────────────────────────────────
export const CLARIFY_ORDER = [
  "product", "rep_role", "date", "metric",
  "division", "payment_status", "employment", "stage", "location",
] as const;

export const CLARIFY_FLAT: Record<string, FlatCategory> = {
  product: {
    triggers: ["solar", "roofing", "roof", "battery", "r&r", "add-on", "addon", "product line", "which product"],
    label: "Which product line?",
    // Product_Category is a MULTI-VALUE string ('Solar;Battery;Roof'), so there
    // are two genuinely different scopes and the list only ever offered one:
    //   • "includes X"  — any deal carrying X, combos included (keys 1-4)
    //   • "X only"      — X and nothing else (keys 6-9)
    // Keys 1-4 used to be LABELLED "X only" while their SQL was the ILIKE
    // "includes" form, so "Battery only" quietly returned 1,441 Solar;Battery
    // deals as well as the 98 real battery-only ones. Labels and SQL now agree,
    // which also makes deriveDateColumn's single-line assumption true rather
    // than merely assumed.
    note:
      "A deal can carry several products ('Solar;Battery;Roof'). 'Includes X' covers combo deals; " +
      "'X only' means that product and nothing else. Each product has its own date and amount columns.",
    options: {
      "1": { label: "Solar (incl. combo deals)", sql: "opportunity.product_category ILIKE '%Solar%'", requires: [["opportunity", "product_category"]], triggers: ["solar"] },
      "2": { label: "Roofing (incl. combo deals)", sql: "opportunity.product_category ILIKE '%Roof%'", requires: [["opportunity", "product_category"]], triggers: ["roofing", "roof"] },
      "3": { label: "Battery (incl. combo deals)", sql: "opportunity.product_category ILIKE '%Battery%'", requires: [["opportunity", "product_category"]], triggers: ["battery"] },
      // The data spells this BOTH ways — 'R&R' (50 deals) and 'RRR' (166 deals).
      // Matching only '%R&R%' silently dropped three-quarters of them.
      "4": { label: "R&R / reinstall (incl. combo deals)", sql: "(opportunity.product_category ILIKE '%R&R%' OR opportunity.product_category ILIKE '%RRR%')", requires: [["opportunity", "product_category"]], triggers: ["r&r", "rrr", "reinstall"] },
      "5": { label: "All products", sql: "-- no product filter", requires: [], triggers: ["all products", "every product"] },
      "6": { label: "Solar only", sql: "opportunity.product_category = 'Solar'", requires: [["opportunity", "product_category"]], triggers: ["solar only", "just solar"] },
      "7": { label: "Roofing only", sql: "opportunity.product_category = 'Roof'", requires: [["opportunity", "product_category"]], triggers: ["roofing only", "roof only"] },
      "8": { label: "Battery only", sql: "opportunity.product_category = 'Battery'", requires: [["opportunity", "product_category"]], triggers: ["battery only"] },
      "9": { label: "R&R only", sql: "opportunity.product_category IN ('R&R','RRR')", requires: [["opportunity", "product_category"]], triggers: ["r&r only", "reinstall only"] },
    },
    default: "5",
  },
  rep_role: {
    triggers: ["rep", "reps", "salesperson", "salespeople", "closer", "lead generator", "lead gen", "who earned", "who closed", "agent", "employee", "by role"],
    label: "Which rep role?",
    note: "Deals credit multiple roles — each has its own column on the deal.",
    options: {
      "1": { label: "All reps (anyone with a commission record)", sql: "commission.contact_id -> contact", requires: [["commission", "contact_id"]], triggers: ["all reps", "anyone", "everyone"] },
      "2": { label: "Trinity Salesperson (primary solar closer)", sql: "opportunity.trinity_salesperson_id -> contact", requires: [["opportunity", "trinity_salesperson_id"]], triggers: ["trinity", "primary closer"] },
      "3": { label: "Lead Generator", sql: "opportunity.lead_generator_id -> contact", requires: [["opportunity", "lead_generator_id"]], triggers: ["lead generator", "lead gen"] },
      "4": { label: "Roofing Salesperson", sql: "opportunity.roofing_salesperson_id -> contact", requires: [["opportunity", "roofing_salesperson_id"]], triggers: ["roofing salesperson", "roof rep"] },
      "5": { label: "Battery Salesperson", sql: "opportunity.battery_salesperson_id -> contact", requires: [["opportunity", "battery_salesperson_id"]], triggers: ["battery salesperson", "battery rep"] },
      "6": { label: "R&R Salesperson", sql: "opportunity.r_r_salesperson_id -> contact", requires: [["opportunity", "r_r_salesperson_id"]], triggers: ["r&r salesperson", "reinstall rep"] },
      "7": { label: "SDR / Inside Sales", sql: "opportunity.sdr_inside_sales_id -> contact", requires: [["opportunity", "sdr_inside_sales_id"]], triggers: ["sdr", "inside sales rep"] },
      "8": { label: "Account Executive", sql: "opportunity.account_executive_id -> contact", requires: [["opportunity", "account_executive_id"]], triggers: ["account executive", "account exec"] },
      "9": { label: "Prime Closer", sql: "opportunity.prime_closer_id -> contact", requires: [["opportunity", "prime_closer_id"]], triggers: ["prime closer", "prime rep"] },
      "10": { label: "By commission trigger role", sql: "GROUP BY commission_rule_trigger.commission_rule_trigger_name", requires: [["commission", "commission_rule_trigger_id"]], triggers: ["trigger role", "by role", "per role"] },
    },
    default: "1",
  },
  metric: {
    triggers: ["commission", "earned", "earnings", "take home", "revenue", "amount", "total", "top", "most", "highest", "how much", "how many deals", "deal count"],
    label: "Which figure should I use?",
    // Real DB (validated Jul 2026): a commission is a single figure —
    // Commission_Amount already nets out reversals (1,005 negative rows). There is
    // no separate "gross" vs "net" source, so we don't offer one. Payments are a
    // distinct, much smaller ledger (402 rows) of what was actually disbursed.
    note:
      "Commission = what was earned; payments = what was actually disbursed. " +
      "WHICH payment statuses count is a separate question — don't fold it in here.",
    options: {
      "1": { label: "Commission earned", sql: "SUM(commission.commission_amount)", requires: [["commission", "commission_amount"]], triggers: ["commission earned", "commission amount", "commissions"] },
      // "Approved payments received" used to live here carrying
      //   SUM(payment.amount) WHERE payment_status = Approved
      // — which is not valid SQL, and buried a status filter inside the METRIC.
      // It then contradicted whatever the user picked under payment_status
      // (choose "All statuses" and the contract still demanded Approved).
      // The metric is now just the figure; payment_status owns the status.
      "4": { label: "Payments disbursed (amount)", sql: "SUM(payment.amount)", requires: [["payment", "amount"]], triggers: ["all payments", "any status", "approved payments", "actually paid", "payments received"] },
      "5": { label: "Deal count", sql: "COUNT(DISTINCT opportunity.opportunity_id)", requires: [["opportunity", "opportunity_id"]], triggers: ["deal count", "number of deals", "how many deals"] },
      // "Give me a count for all Eligible reps" came back as COUNT(Opportunity_Id)
      // — a DEAL count — because counting PEOPLE was not on this list at all, so
      // the nearest wrong option won.
      "9": { label: "Rep count (number of people)", sql: "COUNT(DISTINCT contact.contact_id)", requires: [["contact", "contact_id"]], triggers: ["how many reps", "count of reps", "number of reps", "rep count", "headcount", "how many people"] },
      "6": { label: "Contract value (deal size, not commission)", sql: "SUM(opportunity.opportunity_amount)", requires: [["opportunity", "opportunity_amount"]], triggers: ["contract value", "deal value", "opportunity amount"] },
      "7": { label: "System size (kW)", sql: "AVG(opportunity.system_size_kwdc)", requires: [["opportunity", "system_size_kwdc"]], triggers: ["system size", "kwdc", "kilowatt", "capacity"] },
      "8": { label: "Chargebacks", sql: "SUM(opportunity.sales_charge_back_amount)", requires: [["opportunity", "sales_charge_back_amount"]], triggers: ["chargeback", "charge back", "clawback"] },
    },
    default: "1",
  },
  division: {
    triggers: ["division", "team", "direct", "outreach", "traditional", "call center", "inside sales", "by division"],
    label: "Which sales division(s)?",
    note: "Direct/Traditional use install date. Outreach uses demo date.",
    options: {
      "1": { label: "All divisions", sql: "-- no division filter", requires: [], triggers: ["all divisions", "company wide", "every division"] },
      "2": { label: "Direct + Traditional (install-date based)", sql: "contact.sales_division IN ('Sales- Direct','Sales- Traditional')", requires: [["contact", "sales_division"]], triggers: ["direct and traditional", "direct traditional"] },
      "3": { label: "Sales- Direct only", sql: "contact.sales_division = 'Sales- Direct'", requires: [["contact", "sales_division"]], triggers: ["direct only", "sales- direct", "sales direct"] },
      "4": { label: "Sales- Outreach only (demo-date based)", sql: "contact.sales_division = 'Sales- Outreach'", requires: [["contact", "sales_division"]], triggers: ["outreach only", "sales outreach", "sales- outreach"] },
      "5": { label: "Sales- Traditional only", sql: "contact.sales_division = 'Sales- Traditional'", requires: [["contact", "sales_division"]], triggers: ["traditional only", "sales traditional"] },
      "6": { label: "Call Center / Inside Sales", sql: "contact.sales_division IN ('Call Center','Sales- Inside')", requires: [["contact", "sales_division"]], triggers: ["call center", "inside sales division"] },
    },
    default: "1",
  },
  payment_status: {
    triggers: ["approved", "rejected", "on hold", "pending", "payment status", "unpaid", "outstanding"],
    label: "Which payment statuses count?",
    note:
      "Values in the data: Approved, Approved-On Hold, Created, On Hold, Rejected. " +
      "An OVERDUE or COMING-DUE payment must still be unpaid (Created / On Hold) — " +
      "an Approved payment has already been committed and can never be overdue.",
    options: {
      "1": { label: "Approved only (money committed/sent)", sql: "payment_status.payment_status_name = 'Approved'", requires: [["payment_status", "payment_status_name"]], triggers: ["approved only", "only approved"] },
      "2": { label: "Approved + Approved-On Hold", sql: "payment_status.payment_status_name IN ('Approved','Approved-On Hold')", requires: [["payment_status", "payment_status_name"]], triggers: ["approved and on hold"] },
      "3": { label: "All except Rejected", sql: "payment_status.payment_status_name != 'Rejected'", requires: [["payment_status", "payment_status_name"]], triggers: ["not rejected", "except rejected"] },
      "4": { label: "All statuses", sql: "-- no status filter", requires: [], triggers: ["all statuses", "any status"] },
      // The bucket overdue / past-due / coming-due questions actually need, and
      // the one the list had no way to express (49 payments today).
      "5": { label: "Unpaid only (Created + On Hold)", sql: "payment_status.payment_status_name IN ('Created','On Hold')", requires: [["payment_status", "payment_status_name"]], triggers: ["unpaid", "not yet paid", "outstanding", "overdue", "past due", "coming due"] },
    },
    default: "1",
  },
  employment: {
    triggers: ["active", "current reps", "inactive", "former", "still working", "employed", "terminated", "who left"],
    label: "Which employment status?",
    // Verified against the data: Not Active (1819), Active (945), Not Hired (25),
    // New Hire (1). 'Inactive', 'Rehire' and 'Transfer' — which this note used to
    // advertise and option 3 used to filter on — do not exist and match 0 rows.
    note: "Values in the data: Active, Not Active, Not Hired, New Hire.",
    options: {
      "1": { label: "Active reps only", sql: "contact.employment_status = 'Active'", requires: [["contact", "employment_status"]], triggers: ["active only", "currently active", "current reps"] },
      "2": { label: "All reps including former", sql: "-- no employment filter", requires: [], triggers: ["all reps", "including former", "everyone ever"] },
      "3": { label: "Former / not active only", sql: "contact.employment_status = 'Not Active'", requires: [["contact", "employment_status"]], triggers: ["former only", "inactive only", "who left"] },
    },
    default: "2",
  },
  stage: {
    triggers: ["pipeline", "stage", "in progress", "pending install", "lost deal", "cancelled", "active deal", "open deal"],
    label: "Which deal stage?",
    // The real ladder, confirmed against the data — there is no separate
    // "Contract Signed" or "Cancelled" stage, and 7/8/9 do exist:
    //   1 Appointment Set · 2 Quote Preparation · 3 Contract Preparation ·
    //   4 Contracted · 5 Engineering · 6 Preliminary Application ·
    //   7 Installation · 8 Final AHJ Inspection · 9 Final Application ·
    //   10 Project Complete · 11 Lost
    // OR-fragments are parenthesised so they can't lose to AND precedence when
    // the agent splices them into a WHERE clause.
    note:
      "Stage is a numbered ladder: 4 Contracted, 7 Installation, 10 Project Complete, 11 Lost. " +
      "'Finalized' for an opportunity means stage 10.",
    options: {
      "1": { label: "All stages", sql: "-- no stage filter", requires: [], triggers: ["all stages", "every stage"] },
      "2": { label: "Contracted, not yet installed (4–6)", sql: "(opportunity.stage LIKE '4%' OR opportunity.stage LIKE '5%' OR opportunity.stage LIKE '6%')", requires: [["opportunity", "stage"]], triggers: ["signed not installed", "awaiting install"] },
      "3": { label: "Installation in progress (7–9)", sql: "(opportunity.stage LIKE '7%' OR opportunity.stage LIKE '8%' OR opportunity.stage LIKE '9%')", requires: [["opportunity", "stage"]], triggers: ["installing", "installation in progress"] },
      "4": { label: "Finalized / complete (stage 10)", sql: "opportunity.stage LIKE '10%'", requires: [["opportunity", "stage"]], triggers: ["completed", "finished projects", "finalized"] },
      // '%Cancelled%' matched nothing; '%Lost%' catches both '11: Lost' and the
      // unspaced '11:Lost' the data also contains.
      "5": { label: "Lost (stage 11)", sql: "opportunity.stage ILIKE '%Lost%'", requires: [["opportunity", "stage"]], triggers: ["lost deals", "cancelled deals"] },
      // Q17 ("commission finalized but opportunity NOT finalized") had no way to
      // say this; it matches the `opportunity not finalized` dictionary entry.
      "6": { label: "Not finalized (anything before stage 10)", sql: "opportunity.stage NOT LIKE '10%'", requires: [["opportunity", "stage"]], triggers: ["not finalized", "unfinalized", "not complete", "open deal"] },
    },
    default: "1",
  },
  location: {
    triggers: ["region", "territory", "state", "office", "area", "location", "where", "geographic"],
    label: "Which location field?",
    note: "Territory = where the DEAL happened. Office = rep home office.",
    options: {
      "1": { label: "Deal territory (where the sale happened)", sql: "opportunity.sales_territory", requires: [["opportunity", "sales_territory"]], triggers: ["deal territory", "sales territory", "where sold"] },
      "2": { label: "Rep sales office", sql: "contact.sales_office", requires: [["contact", "sales_office"]], triggers: ["sales office", "home office", "rep office"] },
      "3": { label: "Appointment territory", sql: "contact.appointment_territory", requires: [["contact", "appointment_territory"]], triggers: ["appointment territory"] },
    },
    default: "1",
  },
};

export const CLARIFY_DATE: DateCategory = {
  triggers: ["date", "when", "year", "month", "quarter", "last", "this", "ytd", "days", "since", "between", "2023", "2024", "2025", "2026"],
  contexts: {
    commission: {
      context_triggers: ["commission", "earned", "earn", "owed", "reclaim", "trigger", "owe"],
      label: "Which date triggers the commission calculation?",
      note: "Each role/product has its own date — wrong one = wrong deals.",
      options: {
        "1": { label: "Solar install date", sql: "opportunity.actual_install_date", who: "Trinity Salesperson", requires: [["opportunity", "actual_install_date"]], triggers: ["solar install", "trinity salesperson"] },
        "2": { label: "Contract signed date (solar)", sql: "opportunity.date_contract_signed", who: "Trinity Salesperson", requires: [["opportunity", "date_contract_signed"]], triggers: ["contract signed", "solar contract"] },
        "3": { label: "Demo date", sql: "opportunity.demo_date", who: "Lead Generator", requires: [["opportunity", "demo_date"]], triggers: ["demo date", "demo commission", "outreach date"] },
        "4": { label: "Roofing install date", sql: "opportunity.roofing_install_date", who: "Roofing Salesperson", requires: [["opportunity", "roofing_install_date"]], triggers: ["roofing install", "roof install"] },
        "5": { label: "Roofing contract date", sql: "opportunity.roofing_contract_date", who: "Roofing Salesperson", requires: [["opportunity", "roofing_contract_date"]], triggers: ["roofing contract", "roof contract"] },
        "6": { label: "Battery install date", sql: "opportunity.battery_install_date", who: "Battery Salesperson", requires: [["opportunity", "battery_install_date"]], triggers: ["battery install"] },
        "7": { label: "Battery contract date", sql: "opportunity.battery_contract_date", who: "Battery Salesperson", requires: [["opportunity", "battery_contract_date"]], triggers: ["battery contract"] },
        "8": { label: "R&R install date", sql: "opportunity.reinstall_date", who: "R&R Salesperson", requires: [["opportunity", "reinstall_date"]], triggers: ["r&r install", "reinstall date", "re-roof"] },
        "9": { label: "All install dates combined", sql: "(actual_install_date OR roofing_install_date OR battery_install_date OR reinstall_date)", who: "All product reps", requires: [["opportunity", "actual_install_date"]], triggers: ["all install", "every install", "all products"] },
        // Payment questions (overdue, past due, coming due, "paid out in…") are
        // driven by when the money was DUE, not by when the system was installed.
        // The payment context below has always had this column, but the
        // date-column dropdown is built from THIS context, so it was never
        // offered — the option simply did not exist in the UI.
        "10": { label: "Payment due date (for payment questions — joins payment)", sql: "payment.payment_due_date", who: "All reps", requires: [["payment", "payment_due_date"]], triggers: ["payment due", "due date", "overdue", "past due", "coming due"] },
      },
      default: "1",
    },
    payment: {
      context_triggers: ["paid", "payment", "received", "payout", "disbursed", "sent"],
      label: "Which payment date?",
      note: "When the payment was due to be sent to the rep.",
      options: {
        "1": { label: "Payment due date", sql: "payment.payment_due_date", who: "All reps", requires: [["payment", "payment_due_date"]], triggers: ["payment due", "due date"] },
      },
      default: "1",
    },
    pipeline: {
      context_triggers: ["stage", "pipeline", "submitted", "pto", "scheduled", "created", "complete", "appointment"],
      label: "Which pipeline milestone?",
      note: "Deal progress dates — no direct commission trigger.",
      options: {
        "1": { label: "First appointment date", sql: "opportunity.date_of_first_appointment", who: "--", requires: [["opportunity", "date_of_first_appointment"]], triggers: ["first appointment"] },
        "2": { label: "Scheduled install date", sql: "opportunity.scheduled_install_date", who: "--", requires: [["opportunity", "scheduled_install_date"]], triggers: ["scheduled install", "upcoming install"] },
        "3": { label: "PTO date", sql: "opportunity.pto_date", who: "--", requires: [["opportunity", "pto_date"]], triggers: ["pto", "permission to operate"] },
        "4": { label: "Opportunity created date", sql: "opportunity.opportunity_created_date", who: "--", requires: [["opportunity", "opportunity_created_date"]], triggers: ["opportunity created", "deal created"] },
      },
      default: "1",
    },
    rep: {
      context_triggers: ["hired", "started", "left", "tenure", "employed", "headcount", "joined", "terminated"],
      label: "Which rep date?",
      note: "Employment dates for tenure/headcount questions.",
      options: {
        "1": { label: "Employment start date", sql: "contact.start_date", who: "--", requires: [["contact", "start_date"]], triggers: ["started", "hired", "joined"] },
        "2": { label: "Last day of employment", sql: "contact.last_day_of_employment", who: "--", requires: [["contact", "last_day_of_employment"]], triggers: ["left", "terminated", "last day"] },
      },
      default: "1",
    },
  },
  default_context: "commission",
};

/** Pick the chosen option key for a flat category: auto-match else default (else first available). */
export function chooseFlat(question: string, cat: FlatCategory): { key: string; opt: ClarifyOption } | null {
  const a = avail(cat.options);
  if (Object.keys(a).length === 0) return null;
  const hint = autoResolve(question, cat.options);
  const key = hint && a[hint] ? hint : a[cat.default] ? cat.default : Object.keys(a)[0];
  return { key, opt: a[key] };
}

// ── interactive one-at-a-time clarification gate (human-in-the-loop) ──────────
// Unlike the auto-resolving tools, this asks the user with option buttons when a
// category is GENUINELY ambiguous (fired, >1 option available, no single
// auto-match). Categories that auto-resolve cleanly are injected silently.
// Date has its own dedicated gate (date-lookup.ts); this covers the rest.
const GATE_ORDER = ["metric", "rep_role", "division", "product", "payment_status"];

export type ClarifyGateResult =
  | {
      kind: "gate";
      category: string;
      label: string;
      note: string;
      options: Array<{ key: string; label: string }>;
    }
  | { kind: "resolved"; injections: string[] };

function humanCat(c: string): string {
  return c.replace(/_/g, " ");
}
function injectLine(cat: string, opt: ClarifyOption): string {
  const base = `- ${humanCat(cat)}: ${opt.label}`;
  return opt.sql && !opt.sql.trim().startsWith("--") ? `${base}  [use: ${opt.sql}]` : base;
}

/**
 * Walk the gate categories in order. Resolve the clear ones silently; return the
 * FIRST genuinely-ambiguous unresolved category as a gate (one at a time). When
 * nothing is left to ask, return the injection lines for every resolved category.
 * `chosen` carries the user's prior picks across re-requests.
 */
export function nextClarifyGate(question: string, chosen: Record<string, string>): ClarifyGateResult {
  const injections: string[] = [];
  for (const cat of GATE_ORDER) {
    const def = CLARIFY_FLAT[cat];
    if (!def) continue;
    const a = avail(def.options);
    const keys = Object.keys(a);

    // Already answered by the user in an earlier gate step (option key OR free text).
    if (chosen[cat]) {
      if (a[chosen[cat]]) injections.push(injectLine(cat, a[chosen[cat]]));
      else injections.push(`- ${humanCat(cat)}: ${chosen[cat]} (user-specified — honor exactly)`);
      continue;
    }
    if (!fired(question, def.triggers)) continue;
    if (keys.length === 0) continue;
    if (keys.length === 1) {
      injections.push(injectLine(cat, a[keys[0]]));
      continue;
    }
    const hint = autoResolve(question, def.options);
    if (hint && a[hint]) {
      injections.push(injectLine(cat, a[hint])); // clear enough → auto, no gate
      continue;
    }
    // Genuinely ambiguous → ask the user.
    return {
      kind: "gate",
      category: cat,
      label: def.label,
      note: def.note,
      options: keys.map((k) => ({ key: k, label: a[k].label })),
    };
  }
  return { kind: "resolved", injections };
}

/** Resolve the date category: detect context (hint+question), then choose within it. */
export function chooseDate(question: string, contextHint: string): { opt: ClarifyOption } | null {
  const ql = (contextHint + " " + question).toLowerCase();
  let ctxKey = CLARIFY_DATE.default_context;
  for (const [name, ctx] of Object.entries(CLARIFY_DATE.contexts)) {
    if (ctx.context_triggers.some((t) => ql.includes(t))) {
      ctxKey = name;
      break;
    }
  }
  const ctx = CLARIFY_DATE.contexts[ctxKey];
  const a = avail(ctx.options);
  if (Object.keys(a).length === 0) return null;
  const hint = autoResolve(question, ctx.options);
  const key = hint && a[hint] ? hint : a[ctx.default] ? ctx.default : Object.keys(a)[0];
  return { opt: a[key] };
}
