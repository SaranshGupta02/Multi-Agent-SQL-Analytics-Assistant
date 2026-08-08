// The Config conflict guard — the rule that a saved default is honoured ONLY
// where the clarify gate would otherwise ask, and never when the question points
// somewhere else ("default = Solar, but you asked about battery" → still ask).
//
// Runs headless: these options need no live schema (`requires: []`), and the
// timeframe options are computed purely from today's date.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  applyConfig,
  computeClarify,
  configConflicts,
  timeframeOptions,
  type AmbMap,
  type Verdict,
} from "../src/lib/agent/ambiguity";

/** Build a verdict; every field is required by the mapper schema. */
function v(status: Verdict["status"], extra: Partial<Verdict> = {}): Verdict {
  return { status, value: "", reason: "", start: "", end: "", relevant_keys: [], ...extra };
}

/** An ambiguity map where everything is not_applicable unless overridden. */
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

// "All products" (key 5) has requires: [] so it is available without a live DB.
const ALL_PRODUCTS = "5";

describe("applyConfig — flat categories", () => {
  test("applies the default when the category is ambiguous and the question gives no hint", () => {
    const out = applyConfig(amb({ product: v("ambiguous") }), {
      product: { key: ALL_PRODUCTS },
    });
    assert.equal(out.product?.label, "All products");
  });

  test("does NOT apply when the question already decided it (clear)", () => {
    const out = applyConfig(amb({ product: v("clear", { value: "Battery only" }) }), {
      product: { key: ALL_PRODUCTS },
    });
    assert.equal(out.product, undefined, "an explicit question value must win over the default");
  });

  test("does NOT apply when the category has no bearing (not_applicable)", () => {
    const out = applyConfig(amb({ product: v("not_applicable") }), {
      product: { key: ALL_PRODUCTS },
    });
    assert.equal(out.product, undefined);
  });

  test("CONFLICT: does NOT apply when the question hints a different option — it must still ask", () => {
    // Mapper says product is ambiguous but the question points at option "3" (Battery).
    // The saved default is a different option, so the guard must decline to apply it.
    const out = applyConfig(amb({ product: v("ambiguous", { relevant_keys: ["3"] }) }), {
      product: { key: ALL_PRODUCTS },
    });
    assert.equal(out.product, undefined, "a conflicting hint must fall through to a clarification");
  });

  test("applies when the question's hints include the saved default", () => {
    const out = applyConfig(amb({ product: v("ambiguous", { relevant_keys: ["3", ALL_PRODUCTS] }) }), {
      product: { key: ALL_PRODUCTS },
    });
    assert.equal(out.product?.label, "All products");
  });

  test("ignores a stale/unknown option key", () => {
    const out = applyConfig(amb({ product: v("ambiguous") }), { product: { key: "999" } });
    assert.equal(out.product, undefined);
  });

  test("ignores categories that are not configurable", () => {
    const out = applyConfig(amb({ stage: v("ambiguous") }), { stage: { key: "1" } });
    assert.equal(out.stage, undefined, "stage is deliberately excluded from Config");
  });

  test("tolerates an empty config", () => {
    assert.deepEqual(applyConfig(amb({ product: v("ambiguous") }), {}), {});
  });

  test("ignores an explicit 'always ask' marker if one reaches the server", () => {
    const out = applyConfig(amb({ product: v("ambiguous"), date_window: v("ambiguous") }), {
      product: { key: "__ask__" },
      timeframe: { key: "__ask__" },
    });
    assert.deepEqual(out, {}, "the ask sentinel must never resolve to a filter");
  });
});

describe("applyConfig — timeframe (date-relative, stored by key)", () => {
  test("applies the default period when none was stated", () => {
    const out = applyConfig(amb({ date_window: v("ambiguous") }), { timeframe: { key: "7" } });
    assert.equal(out.timeframe?.label, "All time");
    assert.equal(out.timeframe?.sql, "-- no date filter");
  });

  test("does NOT apply when the question states a period (clear)", () => {
    const out = applyConfig(
      amb({ date_window: v("clear", { value: "in 2025", start: "2025-01-01", end: "2025-12-31" }) }),
      { timeframe: { key: "7" } }
    );
    assert.equal(out.timeframe, undefined);
  });

  test("does NOT apply when the question says all-time (not_applicable)", () => {
    const out = applyConfig(amb({ date_window: v("not_applicable") }), { timeframe: { key: "7" } });
    assert.equal(out.timeframe, undefined);
  });

  test("applies a saved CUSTOM range, rebuilding the SQL from the stored dates", () => {
    const out = applyConfig(amb({ date_window: v("ambiguous") }), {
      timeframe: { key: "custom", from: "2025-01-01", to: "2025-03-31" },
    });
    assert.equal(out.timeframe?.sql, "BETWEEN '2025-01-01' AND '2025-03-31'");
    assert.equal(out.timeframe?.label, "1 Jan 2025 – 31 Mar 2025");
  });

  test("ignores a custom range that is incomplete or reversed", () => {
    assert.equal(
      applyConfig(amb({ date_window: v("ambiguous") }), { timeframe: { key: "custom", from: "2025-01-01" } })
        .timeframe,
      undefined
    );
    assert.equal(
      applyConfig(amb({ date_window: v("ambiguous") }), {
        timeframe: { key: "custom", from: "2025-06-01", to: "2025-01-01" },
      }).timeframe,
      undefined
    );
  });

  test("never trusts client-supplied SQL on a custom range", () => {
    const out = applyConfig(amb({ date_window: v("ambiguous") }), {
      timeframe: {
        key: "custom",
        from: "2025-01-01",
        to: "2025-03-31",
        sql: "; DROP TABLE contact --",
      },
    });
    assert.equal(out.timeframe?.sql, "BETWEEN '2025-01-01' AND '2025-03-31'");
  });

  test("a custom range is still withheld when the question states its own period", () => {
    const out = applyConfig(amb({ date_window: v("clear", { value: "in 2024" }) }), {
      timeframe: { key: "custom", from: "2025-01-01", to: "2025-03-31" },
    });
    assert.equal(out.timeframe, undefined);
  });

  test("re-derives concrete dates at call time so a stored key never goes stale", () => {
    const out = applyConfig(amb({ date_window: v("ambiguous") }), { timeframe: { key: "2" } });
    const fresh = timeframeOptions().find((o) => o.key === "2")!;
    assert.equal(out.timeframe?.label, fresh.label);
    assert.equal(out.timeframe?.sql, fresh.sql, "must match today's recomputed bounds");
  });

  test("offers This week and This month, and keeps All time on its stable key 7", () => {
    const opts = timeframeOptions();
    assert.ok(opts.some((o) => o.label === "This week"), "This week must be offered");
    assert.ok(opts.some((o) => /^This month/.test(o.label)), "This month must be offered");
    // key 7 stays 'All time' so saved preferences + RECOMMENDED_DEFAULTS don't break
    assert.equal(opts.find((o) => o.key === "7")?.label, "All time");
    // keys are unique
    const keys = opts.map((o) => o.key);
    assert.equal(new Set(keys).size, keys.length, "no duplicate timeframe keys");
    // This week is a bounded BETWEEN, not an open >=
    assert.match(opts.find((o) => o.label === "This week")!.sql, /BETWEEN '.+' AND '.+'/);
  });
});

describe("configConflicts — explaining the re-ask", () => {
  test("reports the default that was skipped due to a conflicting hint", () => {
    const out = configConflicts(amb({ product: v("ambiguous", { relevant_keys: ["3"] }) }), {
      product: { key: ALL_PRODUCTS },
    });
    assert.equal(out.product, "All products");
  });

  test("reports nothing when the default was actually applied", () => {
    const out = configConflicts(amb({ product: v("ambiguous") }), { product: { key: ALL_PRODUCTS } });
    assert.deepEqual(out, {});
  });

  test("reports nothing when there is no saved default", () => {
    assert.deepEqual(configConflicts(amb({ product: v("ambiguous", { relevant_keys: ["3"] }) }), {}), {});
  });
});

describe("computeClarify — Round 2 date questions", () => {
  // A resolved Solar product gives dateColumnOptions a hardcoded 2-option list
  // (install / contract signed), so these assertions hold without a live schema.
  const solar = { product: { label: "Solar only", sql: "product_category ILIKE '%Solar%'" } };

  test("a real period default still asks which date column it applies to", () => {
    const outcome = computeClarify(amb({ date_window: v("ambiguous") }), solar, {
      timeframe: { key: "2" }, // Last year → a genuine date filter
    });
    assert.equal(outcome.kind, "ask");
    if (outcome.kind !== "ask") return;
    assert.ok(outcome.questions.some((q) => q.category === "date_column"));
    assert.ok(
      !outcome.questions.some((q) => q.category === "timeframe"),
      "the period itself is already covered by the default"
    );
  });

  test("an 'All time' default skips BOTH the period and the date-column question", () => {
    const outcome = computeClarify(amb({ date_window: v("ambiguous") }), solar, {
      timeframe: { key: "7" }, // All time → no date filter, so the column is moot
    });
    assert.equal(outcome.kind, "done", "no date question is meaningful without a date filter");
    assert.equal(outcome.resolutions.timeframe?.label, "All time");
    assert.equal(outcome.resolutions.date_column, undefined);
  });
});

describe("computeClarify — config suppresses the question", () => {
  test("a configured ambiguous category is not asked", () => {
    const outcome = computeClarify(amb({ product: v("ambiguous") }), {}, {
      product: { key: ALL_PRODUCTS },
    });
    assert.equal(outcome.kind, "done", "nothing left to ask once the default covers it");
    assert.equal(outcome.resolutions.product?.label, "All products");
  });

  test("a CONFLICTING category is still asked", () => {
    const outcome = computeClarify(amb({ product: v("ambiguous", { relevant_keys: ["3"] }) }), {}, {
      product: { key: ALL_PRODUCTS },
    });
    assert.equal(outcome.kind, "ask");
    if (outcome.kind !== "ask") return;
    assert.ok(
      outcome.questions.some((q) => q.category === "product"),
      "the conflicting category must appear in the form"
    );
    const q = outcome.questions.find((x) => x.category === "product")!;
    assert.match(q.defaultHint ?? "", /saved default/i, "the form should explain why it's re-asking");
  });

  test("a live form answer overrides the saved default", () => {
    const outcome = computeClarify(
      amb({ product: v("ambiguous") }),
      { product: { label: "Battery only", sql: "product_category ILIKE '%Battery%'" } },
      { product: { key: ALL_PRODUCTS } }
    );
    assert.equal(outcome.kind, "done");
    assert.equal(outcome.resolutions.product?.label, "Battery only");
  });
});
