// Carried context — what a follow-up question inherits from the turn before it,
// and the deterministic conflict guard that stops a held value from silently
// overriding what the new question actually says.
//
// Both behaviours come straight from the Jul 29 call:
//   - "top 5 reps where commission rule is PPA bonus" → "now show that per
//     opportunity" came back with every solar deal, because nothing carried.
//   - a saved preference quietly outranking the question was the top blocker.
//
// Headless: the catalog hides any option whose column is missing (`avail`), so
// the test seeds the schema cache with just the columns these options need.
// That keeps it hermetic while still running the real code paths.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { resetColumnCache } from "../src/lib/agent/clarify-lookup";
import { resetIdentifierCache } from "../src/lib/agent/identifiers";
import {
  applyInherited,
  inheritedConflicts,
  configConflicts,
  applyConfig,
  questionTriggeredKeys,
  type AmbMap,
  type Verdict,
  type PriorTurn,
} from "../src/lib/agent/ambiguity";

// db.ts holds its cache on globalThis; mutate that object in place (rather than
// replacing it) so we hit the same reference the module already captured.
const col = (name: string) => ({ name, type: "text", pk: false });
const g = globalThis as unknown as {
  __dbSchema?: { schema: unknown; promise: unknown };
};
g.__dbSchema = g.__dbSchema ?? { schema: null, promise: null };
g.__dbSchema.schema = {
  tables: ["opportunity", "contact", "commission", "payment", "payment_status"],
  columns: new Map<string, { name: string; type: string; pk: boolean }[]>([
    ["opportunity", ["Product_Category", "Stage", "Actual_Install_Date"].map(col)],
    ["contact", ["Employment_Status", "Sales_Division"].map(col)],
    ["commission", ["Commission_Amount", "Contact_Id"].map(col)],
    ["payment", ["Amount", "Payment_Due_Date"].map(col)],
    ["payment_status", ["Payment_Status_Name"].map(col)],
  ]),
  fks: new Map(),
};
resetColumnCache();
resetIdentifierCache();

function v(status: Verdict["status"], extra: Partial<Verdict> = {}): Verdict {
  return { status, value: "", reason: "", start: "", end: "", relevant_keys: [], ...extra };
}

function amb(over: Partial<Record<string, Verdict>> = {}): AmbMap {
  const base: AmbMap = {};
  for (const c of [
    "metric", "product", "division", "employment",
    "rep_role", "stage", "location", "payment_status", "date_window",
  ]) {
    base[c] = v("not_applicable");
  }
  return { ...base, ...over } as AmbMap;
}

function prior(resolutions: Record<string, { label: string }>, over: Partial<PriorTurn> = {}): PriorTurn {
  return {
    question: "top 5 reps where commission rule is PPA bonus",
    resolutions,
    sql: "SELECT 1",
    columns: ["Contact_Name", "commission"],
    rowCount: 5,
    summary: "",
    ...over,
  };
}

describe("questionTriggeredKeys — the deterministic half of conflict detection", () => {
  test("finds the option a question names by its catalog trigger", () => {
    // "battery" is a trigger of the Battery product option.
    const hits = questionTriggeredKeys("show me battery commissions", "product");
    assert.ok(hits.length > 0, "a question saying 'battery' must trigger a product option");
  });

  test("returns nothing when the question names no option in that category", () => {
    assert.deepEqual(questionTriggeredKeys("who earned the most", "product"), []);
  });

  test("is case-insensitive", () => {
    const lower = questionTriggeredKeys("battery deals", "product");
    const upper = questionTriggeredKeys("BATTERY deals", "product");
    assert.deepEqual(upper, lower);
  });
});

describe("applyInherited — a follow-up keeps the scope it was given", () => {
  test("carries a value the previous turn settled", () => {
    const out = applyInherited(
      amb({ employment: v("ambiguous") }),
      prior({ employment: { label: "Active reps only" } }),
      "now show that per opportunity"
    );
    assert.equal(out.employment?.label, "Active reps only");
  });

  test("rebuilds the SQL from the catalog rather than trusting the client", () => {
    const out = applyInherited(
      amb({ employment: v("ambiguous") }),
      prior({ employment: { label: "Active reps only" } }),
      "and per opportunity"
    );
    // The carried object had no `sql` at all — it must come from the catalog.
    assert.match(out.employment!.sql, /employment_status/i);
  });

  test("drops a label that matches no catalog option instead of guessing", () => {
    const out = applyInherited(
      amb({ employment: v("ambiguous") }),
      prior({ employment: { label: "Whatever The Browser Sent" } }),
      "follow up"
    );
    assert.equal(out.employment, undefined);
  });

  test("does NOT carry when the new question decided it itself", () => {
    const out = applyInherited(
      amb({ employment: v("clear", { value: "All reps including former" }) }),
      prior({ employment: { label: "Active reps only" } }),
      "including former reps this time"
    );
    assert.equal(out.employment, undefined, "an explicit new question outranks the carried value");
  });

  test("does NOT carry into a question where the category no longer applies", () => {
    const out = applyInherited(
      amb({ payment_status: v("not_applicable") }),
      prior({ payment_status: { label: "All statuses" } }),
      "how many reps do we have"
    );
    assert.equal(out.payment_status, undefined);
  });

  test("does NOT carry when the new question points somewhere else", () => {
    // Held "Solar only", but the follow-up says battery — must re-ask, not assume.
    const out = applyInherited(
      amb({ product: v("ambiguous") }),
      prior({ product: { label: "Solar only" } }),
      "now do the same for battery"
    );
    assert.equal(out.product, undefined, "a contradicted value must not be carried silently");
  });

  test("a dropped value is reported so the form can explain the re-ask", () => {
    const conflicts = inheritedConflicts(
      amb({ product: v("ambiguous") }),
      prior({ product: { label: "Solar only" } }),
      "now do the same for battery"
    );
    assert.equal(conflicts.product, "Solar only");
  });

  test("no prior turn is simply no inheritance", () => {
    assert.deepEqual(applyInherited(amb({ product: v("ambiguous") }), null, "anything"), {});
  });

  test("a date column is dropped when no period survives with it", () => {
    const out = applyInherited(
      // date_window not_applicable → no timeframe carries, so the column is noise
      amb({ date_window: v("not_applicable") }),
      prior({ date_column: { label: "Solar install date" } }),
      "follow up"
    );
    assert.equal(out.date_column, undefined);
  });
});

describe("conflict guard — a held value never silently beats the question", () => {
  test("a saved preference contradicted by the question is not applied", () => {
    // "5" is All products; the question says battery.
    const out = applyConfig(
      amb({ product: v("ambiguous") }),
      { product: { key: "5" } },
      "show me battery deals"
    );
    assert.equal(out.product, undefined, "the question must win over a standing default");
  });

  test("and the skipped preference is reported, so the user is told why", () => {
    const conflicts = configConflicts(
      amb({ product: v("ambiguous") }),
      { product: { key: "5" } },
      "show me battery deals"
    );
    assert.equal(conflicts.product, "All products");
  });

  test("detection no longer depends on the model's relevant_keys", () => {
    // relevant_keys empty — the old code would have applied the default here.
    // The trigger match alone must still catch the contradiction.
    const a = amb({ product: v("ambiguous", { relevant_keys: [] }) });
    assert.equal(applyConfig(a, { product: { key: "5" } }, "battery only please").product, undefined);
  });

  test("an unrelated question leaves the preference alone", () => {
    const out = applyConfig(
      amb({ product: v("ambiguous") }),
      { product: { key: "5" } },
      "who earned the most commission"
    );
    assert.equal(out.product?.label, "All products");
  });
});
