// V7.1 hybrid gate — "assume, then confirm". Verifies the AUTHORITY ORDER
// (question > preference > answer > assumption) and the date derivation, which
// are deterministic. The LLM assumption call itself is not exercised here: with
// no API key `proposeAssumptions` returns {} and every open category is asked,
// which is exactly the required fallback.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  resolveHybrid,
  deriveDateColumn,
  defaultTimeframe,
  type AmbMap,
  type Verdict,
  type Resolutions,
} from "../src/lib/agent/ambiguity";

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

const ALL_PRODUCTS = "5";

describe("resolveHybrid — authority order", () => {
  test("nothing ambiguous resolves with no questions", async () => {
    const out = await resolveHybrid("q", amb(), {});
    assert.equal(out.kind, "done");
  });

  test("the question outranks a saved preference", async () => {
    const out = await resolveHybrid(
      "battery commissions",
      amb({ product: v("clear", { value: ALL_PRODUCTS }) }),
      {},
      { product: { key: ALL_PRODUCTS } }
    );
    assert.equal(out.kind, "done");
    assert.equal(out.sources.product, "question", "a stated value is never an assumption");
  });

  test("a saved preference resolves what would otherwise be asked", async () => {
    const out = await resolveHybrid("top reps", amb({ product: v("ambiguous") }), {}, {
      product: { key: ALL_PRODUCTS },
    });
    assert.equal(out.kind, "done");
    assert.equal(out.resolutions.product?.label, "All products");
    assert.equal(out.sources.product, "config");
  });

  test("a form answer outranks everything and is marked as chosen", async () => {
    const selections: Resolutions = {
      product: { label: "Battery only", sql: "opportunity.product_category ILIKE '%Battery%'" },
    };
    const out = await resolveHybrid("top reps", amb({ product: v("ambiguous") }), selections, {
      product: { key: ALL_PRODUCTS },
    });
    assert.equal(out.kind, "done");
    assert.equal(out.resolutions.product?.label, "Battery only");
    assert.equal(out.sources.product, "asked");
  });

  test("an undecidable category is still asked (assumption unavailable)", async () => {
    const out = await resolveHybrid("top reps", amb({ product: v("ambiguous") }), {});
    assert.equal(out.kind, "ask", "with no assumption available it must fall back to asking");
    if (out.kind !== "ask") return;
    assert.ok(out.questions.some((q) => q.category === "product"));
  });
});

describe("resolveHybrid — human in the loop", () => {
  test("an unstated period is RECOMMENDED for confirmation, never applied silently", async () => {
    const out = await resolveHybrid("total commission", amb({ date_window: v("ambiguous") }), {});
    assert.equal(out.kind, "ask", "the user must confirm a period they did not state");
    if (out.kind !== "ask") return;
    const tf = out.questions.find((q) => q.category === "timeframe");
    assert.ok(tf, "the period should be offered as a question");
    assert.ok(tf!.recommendedKey, "with a pre-selected recommendation");
    assert.equal(out.confirming, true);
  });

  test("confirming the period resolves it and derives the date column", async () => {
    const selections: Resolutions = {
      timeframe: { label: "Last year (2025)", sql: "BETWEEN '2025-01-01' AND '2025-12-31'" },
    };
    const out = await resolveHybrid("total commission", amb({ date_window: v("ambiguous") }), selections);
    assert.equal(out.kind, "done");
    assert.equal(out.sources.timeframe, "asked");
    assert.ok(out.resolutions.date_column, "a real filter needs a column, derived not asked");
  });

  test("an all-time choice drops the date column entirely", async () => {
    const selections: Resolutions = {
      timeframe: { label: "All time", sql: "-- no date filter" },
    };
    const out = await resolveHybrid("total commission", amb({ date_window: v("ambiguous") }), selections);
    assert.equal(out.kind, "done");
    assert.equal(out.resolutions.date_column, undefined);
  });

  test("WHICH date is a confirmable question on the card, not a silent assumption", async () => {
    // Another category is open, so a confirm card is shown — the date column must
    // ride along on it with a recommendation the user can change.
    const out = await resolveHybrid(
      "commissions",
      amb({ metric: v("ambiguous"), date_window: v("ambiguous") }),
      {}
    );
    assert.equal(out.kind, "ask");
    if (out.kind !== "ask") return;
    const dc = out.questions.find((q) => q.category === "date_column");
    assert.ok(dc, "the date column must be a question the user sees");
    assert.ok(dc!.recommendedKey, "with a recommended column pre-selected");
    // The recommendation is present; the alternative columns come from the live
    // schema catalog (empty here without a DB — the live API serves all 9).
    assert.ok(dc!.options.some((o) => o.key === dc!.recommendedKey), "recommended option must be in the list");
  });

  test("a confirmed date column is honored, never re-derived", async () => {
    const selections: Resolutions = {
      timeframe: { label: "Last year (2025)", sql: "BETWEEN '2025-01-01' AND '2025-12-31'" },
      date_column: { label: "Demo date", sql: 'opportunity."Demo_Date"' },
    };
    const out = await resolveHybrid("commissions", amb({ date_window: v("ambiguous") }), selections);
    assert.equal(out.kind, "done");
    assert.equal(out.resolutions.date_column?.label, "Demo date", "the user's choice must survive");
    assert.match(out.resolutions.date_column?.sql ?? "", /Demo_Date/);
  });
});

describe("resolveHybrid — dates", () => {
  test("a stated period is carried through with its own dates", async () => {
    const out = await resolveHybrid(
      "commission in 2025",
      amb({ date_window: v("clear", { value: "in 2025", start: "2025-01-01", end: "2025-12-31" }) }),
      {}
    );
    assert.equal(out.kind, "done");
    assert.equal(out.sources.timeframe, "question");
    assert.equal(out.resolutions.timeframe?.sql, "BETWEEN '2025-01-01' AND '2025-12-31'");
    assert.ok(out.resolutions.date_column, "a real filter needs a column, derived not asked");
  });

  test("an open-ended period becomes a >= filter", async () => {
    const out = await resolveHybrid(
      "since March",
      amb({ date_window: v("clear", { value: "since March", start: "2025-03-01" }) }),
      {}
    );
    assert.equal(out.kind, "done");
    assert.equal(out.resolutions.timeframe?.sql, ">= '2025-03-01'");
  });

  test("date_window not_applicable adds no date at all", async () => {
    const out = await resolveHybrid("all time total", amb({ date_window: v("not_applicable") }), {});
    assert.equal(out.kind, "done");
    assert.equal(out.resolutions.timeframe, undefined);
  });
});

describe("deriveDateColumn", () => {
  // Division is matched on its SQL fragment, product on its exact label.
  const withLabels = (product?: string, divisionSql?: string): Resolutions => {
    const r: Resolutions = {};
    if (product) r.product = { label: product, sql: "" };
    if (divisionSql) r.division = { label: divisionSql, sql: divisionSql };
    return r;
  };

  test("Outreach uses the demo date", () => {
    assert.match(
      deriveDateColumn(withLabels(undefined, "contact.sales_division = 'Sales- Outreach'")).sql,
      /demo_date/i
    );
  });
  test("Direct/Traditional use the install date", () => {
    assert.match(
      deriveDateColumn(withLabels(undefined, "contact.sales_division = 'Sales- Direct'")).sql,
      /actual_install_date/i
    );
    assert.match(
      deriveDateColumn(withLabels(undefined, "contact.sales_division = 'Sales- Traditional'")).sql,
      /actual_install_date/i
    );
  });
  test("a single-product scope uses that product's own install date", () => {
    assert.match(deriveDateColumn(withLabels("Battery only")).sql, /battery_install_date/i);
    assert.match(deriveDateColumn(withLabels("Roofing only")).sql, /roofing_install_date/i);
    assert.match(deriveDateColumn(withLabels("R&R only")).sql, /reinstall_date/i);
  });

  // BUG-5: a substring test would wrongly send "Solar;Battery" to the battery
  // install date, so a multi-product scope must stay on the solar install date.
  test("a MULTI-product scope containing battery still uses the solar install date", () => {
    assert.match(deriveDateColumn(withLabels("Solar;Battery")).sql, /actual_install_date/i);
    assert.match(deriveDateColumn(withLabels("All products")).sql, /actual_install_date/i);
    assert.match(deriveDateColumn(withLabels("Solar;Battery;Roof")).sql, /actual_install_date/i);
  });

  test("division outranks product", () => {
    assert.match(
      deriveDateColumn(withLabels("Battery only", "contact.sales_division = 'Sales- Outreach'")).sql,
      /demo_date/i
    );
  });
  test("falls back to the solar install date", () => {
    assert.match(deriveDateColumn({}).sql, /actual_install_date/i);
  });
});
