// F4 — making the business dictionary binding, and F5's table resolution.
//
// The dictionary already held the right answers on Jul 28; nothing in the
// pipeline had to obey them. These tests pin the two halves of the fix: the
// rules that MUST become enforceable, and — just as important — the rows that
// must NOT, because `resolves_to` is hand-maintained and a third of it is
// shorthand rather than SQL. The `paid` row is the sharp edge: it carries
// `Payment_Status_Id = 2`, so enforcing it would re-ship J1/I2 as a feature.
//
// Every fragment below is copied verbatim from the live `_schema_synonyms`
// table (read Jul 31), not invented for the test.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { resetIdentifierCache } from "../src/lib/agent/identifiers";
import {
  buildRules, blockedRules, blockedMessage, businessRulesBlock,
  businessRuleTables, bindingTokens, tablesInFragment, resetBusinessRuleCache,
  type SynonymRow,
} from "../src/lib/agent/business-rules";
import { referencedTables } from "../src/lib/sql-columns";

// Seed the schema cache the same way the other agent tests do. Shape and casing
// are reproduced from the Jul 31 introspection of the live database — notably
// that each business column has exactly ONE owning table.
const col = (name: string) => ({ name, type: "text", pk: false });
const TABLES: Record<string, string[]> = {
  payment: ["Payment_Id", "Commission_Id", "Payment_Type_Id", "Amount", "Payment_Status_Id", "Payment_Due_Date"],
  payment_status: ["Payment_Status_Id", "Payment_Status_Name"],
  payment_type: ["Payment_Type_Id", "Payment_Type_Name"],
  commission: ["Commission_Id", "Contact_Id", "Opportunity_Id", "Commission_Amount", "Roof_Minimum_Commission_Ind"],
  commission_rule: ["Commission_Rule_Id", "Commission_Rule_Name"],
  contact: ["Contact_Id", "Contact_Name", "Sales_Division", "Employment_Status", "Prime_Eligibility_End_Date"],
  opportunity: ["Opportunity_Id", "Stage", "Product_Category", "Actual_Install_Date", "Sales_Territory", "Lead_Source"],
};
const g = globalThis as unknown as { __dbSchema?: { schema: unknown; promise: unknown } };
g.__dbSchema = g.__dbSchema ?? { schema: null, promise: null };
g.__dbSchema.schema = {
  tables: Object.keys(TABLES),
  columns: new Map(Object.entries(TABLES).map(([t, cols]) => [t, cols.map(col)])),
  fks: new Map(),
};
resetIdentifierCache();
resetBusinessRuleCache();

// Verbatim rows from the live dictionary (read Jul 31).
const ROW: Record<string, SynonymRow> = {
  overdue: {
    term: "overdue",
    resolvesTo: "payment.Payment_Due_Date < CURRENT_DATE AND payment_status_name IN ('Created', 'On Hold')",
    note: "Overdue = unpaid payments (Created or On Hold status) whose due date is in the past.",
  },
  advance: {
    term: "advance commissions",
    resolvesTo: "payment.payment_type_name = 'Advance'",
    note: "Advance is a PAYMENT type.",
  },
  notFinalized: {
    term: "opportunity not finalized",
    resolvesTo: "stage NOT LIKE '10%'",
    note: "An opportunity is not finalized when stage does NOT start with 10.",
  },
  ppa: {
    term: "PPA bonus",
    resolvesTo: "commission_rule.Commission_Rule_Name LIKE '%PPA Bonus%'",
    note: "PPA Bonus maps to commission_rule.",
  },
  // The traps — every one of these is a real row.
  paid: {
    term: "paid",
    resolvesTo: "SUM(payment.Amount) WHERE Payment_Status_Id = 2",
    note: "Approved payments only.",
  },
  netCommission: {
    term: "net commission",
    resolvesTo: "commission.Commission_Amount - COALESCE(commissions_identifiers @Reductions, 0)",
    note: "Net = gross minus reductions.",
  },
  deductions: {
    term: "deductions",
    resolvesTo: "commissions_identifiers pivoted via application_metadata",
    note: "Deduction detail lives in commissions_identifiers.",
  },
  commissionRule: {
    term: "commission rule",
    resolvesTo: "commission_rule (named only)",
    note: "Use commission_type for general grouping.",
  },
  bonus: { term: "bonus", resolvesTo: "AMBIGUOUS", note: "Appears in several tables. Clarify first." },
  forge: { term: "forge counter", resolvesTo: "NOT IN DATASET", note: "Refers to a table not in the dataset yet." },
  division: { term: "division", resolvesTo: "contact.Sales_Division", note: "Org field — not geography." },
};

const ALL: SynonymRow[] = Object.values(ROW);
/** Classify the whole dictionary against a question, as the graph does. */
const rulesFor = (question: string, rows: SynonymRow[] = ALL) => buildRules(rows, question);
const lower = (toks: string[]) => toks.map((t) => t.toLowerCase());
/** The classification given to `term`, failing loudly if it never matched. */
function kindOf(question: string, term: string, rows: SynonymRow[] = ALL): string {
  const hit = rulesFor(question, rows).find((r) => r.term === term);
  assert.ok(hit, `"${term}" did not match "${question}"`);
  return hit.kind;
}

describe("classification — which rows may become binding", () => {
  test("a real predicate binds", () => {
    assert.equal(kindOf("show me payments that are overdue", "overdue"), "predicate");
  });

  test("'paid' does NOT bind — its row carries the very filter F1 exists to stop", () => {
    assert.equal(kindOf("how much was paid last month", "paid"), "guidance");
    // The decisive assertion: Payment_Status_Id must never become a must-token.
    const toks = lower(bindingTokens(rulesFor("how much was paid last month")));
    assert.ok(!toks.includes("payment_status_id"), `leaked a status filter: ${toks.join(", ")}`);
  });

  test("an unexecutable formula is guidance, never a token", () => {
    for (const q of ["show me net commission", "show me deductions", "list by commission rule"]) {
      const r = rulesFor(q);
      assert.ok(r.length > 0, `nothing matched for: ${q}`);
      assert.ok(r.every((x) => x.kind !== "predicate"), `bound an unexecutable row: ${q}`);
      assert.deepEqual(bindingTokens(r), []);
    }
  });

  test("AMBIGUOUS is surfaced as ambiguous, not resolved", () => {
    assert.equal(kindOf("show me bonus totals", "bonus"), "ambiguous");
    assert.deepEqual(bindingTokens(rulesFor("show me bonus totals")), []);
  });

  test("NOT IN DATASET is blocked", () => {
    const r = rulesFor("what is the forge counter this month");
    assert.equal(blockedRules(r).length, 1);
    assert.match(blockedMessage(blockedRules(r)), /forge counter/);
  });

  test("a bare column reference is guidance — there is no condition to enforce", () => {
    assert.equal(kindOf("break it down by division", "division"), "guidance");
  });
});

describe("must-tokens — what the SQL is actually forced to contain", () => {
  test("overdue forces BOTH halves of its definition", () => {
    const lc = lower(bindingTokens(rulesFor("payments that are overdue")));
    assert.ok(lc.includes("payment_due_date"), "lost the date half");
    assert.ok(lc.includes("payment_status_name"), "lost the status column");
    assert.ok(lc.includes("'created'") && lc.includes("'on hold'"), "lost the status literals");
  });

  test("the advance clause that vanished between two days (I6) is now forced", () => {
    const lc = lower(bindingTokens(rulesFor("show me advance commissions")));
    assert.ok(lc.includes("payment_type_name"));
    assert.ok(lc.includes("'advance'"));
  });

  test("Q17's missing opportunity-not-finalized clause (I8) is forced", () => {
    const lc = lower(bindingTokens(rulesFor("commissions finalized where opportunity not finalized")));
    assert.ok(lc.includes("stage"));
    assert.ok(lc.includes("'10%'"));
  });

  test("tokens are column names and literals, so aliasing and quoting still satisfy them", () => {
    const toks = bindingTokens(rulesFor("payments that are overdue"));
    const realSql =
      'SELECT p."Amount" FROM payment p JOIN payment_status ps ON p."Payment_Status_Id" = ps."Payment_Status_Id" ' +
      `WHERE p."Payment_Due_Date" < CURRENT_DATE AND ps."Payment_Status_Name" IN ('Created','On Hold')`;
    const missing = toks.filter((t) => !realSql.toLowerCase().includes(t.toLowerCase()));
    assert.deepEqual(missing, [], `real SQL failed its own rule: ${missing.join(", ")}`);
  });
});

describe("the user always outranks a rule (G8's caveat)", () => {
  // "All statuses" makes payment_status_name/_id forbidden (F1). The status half
  // of `overdue` must then be dropped — but only that half.
  const FORBIDDEN = ["payment_status_name", "payment_status_id"];

  test("the overridden clause is dropped", () => {
    const lc = lower(bindingTokens(rulesFor("payments that are overdue"), FORBIDDEN));
    assert.ok(!lc.includes("payment_status_name"), "re-applied a status filter the user turned off");
    assert.ok(!lc.includes("'created'"), "re-applied the status literals");
  });

  test("…and ONLY that clause — the rest of the rule still binds", () => {
    const lc = lower(bindingTokens(rulesFor("payments that are overdue"), FORBIDDEN));
    assert.ok(lc.includes("payment_due_date"), "threw away the half the user never overrode");
  });

  test("an unrelated rule is untouched by an override elsewhere", () => {
    const lc = lower(bindingTokens(rulesFor("show me advance commissions"), FORBIDDEN));
    assert.ok(lc.includes("'advance'"));
  });

  test("the prompt block states the override instead of hiding it", () => {
    const block = businessRulesBlock(rulesFor("payments that are overdue"), FORBIDDEN);
    assert.match(block, /DO NOT apply/);
    assert.match(block, /RESOLVED BY THE USER section outranks/);
  });
});

describe("word-boundary matching", () => {
  test("'paid' does not fire inside 'unpaid' — the inversion of its meaning", () => {
    assert.deepEqual(rulesFor("show me unpaid amounts", [ROW.paid]), []);
  });

  test("a term still matches at a sentence edge and with punctuation", () => {
    assert.equal(rulesFor("overdue", [ROW.overdue]).length, 1);
    assert.equal(rulesFor("which are overdue?", [ROW.overdue]).length, 1);
  });

  test("a multi-word term matches as a phrase", () => {
    assert.equal(rulesFor("top reps by PPA bonus", [ROW.ppa]).length, 1);
  });

  test("a longer, more specific term is not shadowed by a shorter one", () => {
    // "PPA bonus" and "bonus" both match; the specific rule must lead.
    const r = rulesFor("top reps by PPA bonus", [ROW.bonus, ROW.ppa]);
    assert.equal(r[0].term, "PPA bonus");
  });
});

describe("F5 — the tables a rule needs", () => {
  test("resolves the OWNER table, not the dictionary's mis-qualified prefix", () => {
    // The row says `payment.payment_type_name`, but that column lives on
    // payment_type. Trusting the prefix would load the wrong table.
    const tabs = businessRuleTables(rulesFor("show me advance commissions"));
    assert.ok(tabs.includes("payment_type"), `expected payment_type, got ${tabs.join(", ")}`);
  });

  test("overdue pulls in both payment and payment_status", () => {
    const tabs = businessRuleTables(rulesFor("payments that are overdue"));
    assert.ok(tabs.includes("payment"));
    assert.ok(tabs.includes("payment_status"));
  });

  test("an unqualified column still resolves to its table", () => {
    assert.deepEqual(tablesInFragment("stage NOT LIKE '10%'"), ["opportunity"]);
  });

  test("a literal's contents are never read as a column", () => {
    // 'Stage' inside the literal must not pull in opportunity.
    assert.deepEqual(tablesInFragment("contact.Employment_Status = 'Stage'"), ["contact"]);
  });

  test("guidance rules contribute no tables — nothing to join for a formula", () => {
    assert.deepEqual(businessRuleTables(rulesFor("show me net commission")), []);
  });
});

describe("referencedTables — the F5 guard's scanner", () => {
  test("finds tables at any depth, including inside a subquery", () => {
    const sql =
      "SELECT * FROM commission c WHERE c.Contact_Id IN (SELECT Contact_Id FROM contact WHERE Employment_Status = 'Active')";
    const t = referencedTables(sql);
    assert.ok(t.includes("commission"));
    assert.ok(t.includes("contact"), "missed a table inside a subquery — the guess this guard exists to catch");
  });

  test("a CTE name is not a table", () => {
    const sql = "WITH payment AS (SELECT 1 AS x) SELECT * FROM payment";
    assert.deepEqual(referencedTables(sql), []);
  });

  test("a real table joined alongside a CTE is still reported", () => {
    const sql = "WITH recent AS (SELECT 1 AS id) SELECT * FROM recent JOIN commission ON TRUE";
    assert.deepEqual(referencedTables(sql), ["commission"]);
  });

  test("a table named inside a string literal is not a table", () => {
    assert.deepEqual(referencedTables("SELECT 'from payment' AS note FROM commission"), ["commission"]);
  });

  test("handles LEFT/INNER joins and quoted names", () => {
    const sql = 'SELECT * FROM payment p LEFT JOIN "commission" cm ON TRUE INNER JOIN contact ct ON TRUE';
    const t = referencedTables(sql);
    assert.deepEqual(t, ["payment", "commission", "contact"]);
  });
});

describe("the prompt block", () => {
  test("names only the terms in THIS question, so cost tracks the question not the dictionary", () => {
    const block = businessRulesBlock(rulesFor("payments that are overdue"));
    assert.match(block, /overdue/);
    assert.ok(!block.includes("PPA bonus"), "leaked an unrelated rule into the prompt");
  });

  test("empty when the question uses no business term", () => {
    assert.equal(businessRulesBlock(rulesFor("show me everything")), "");
  });

  test("renders the rule fully qualified with live casing, so it can be copied verbatim", () => {
    // The row mixes `payment.Payment_Due_Date` with a bare `payment_status_name`.
    // Both must come out qualified and quoted the way this database needs.
    const block = businessRulesBlock(rulesFor("payments that are overdue"));
    assert.match(block, /payment\."Payment_Due_Date"/);
    assert.match(block, /payment_status\."Payment_Status_Name"/, "left a bare column for the model to place");
  });

  test("a literal is never rewritten as a column", () => {
    const block = businessRulesBlock(rulesFor("payments that are overdue"));
    assert.match(block, /'Created'/, "mangled a status literal while qualifying");
  });

  test("a blocked term never reaches the prompt — it is answered before routing", () => {
    const block = businessRulesBlock(rulesFor("what is the forge counter"));
    assert.ok(!block.includes("forge counter"));
  });
});
