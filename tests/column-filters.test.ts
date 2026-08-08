import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  detectType,
  detectTypes,
  isActive,
  matches,
  describe as describeFilter,
  emptyFilter,
  dayKey,
  asNumber,
  prettyHeader,
  valueKey,
  type ColFilter,
  type NumOp,
} from "../src/lib/column-filters";

const rows = (col: string, vals: unknown[]) => vals.map((v) => ({ [col]: v }));

describe("detectType", () => {
  test("numeric strings from Postgres count as numbers", () => {
    assert.equal(detectType("amt", rows("amt", ["225.0", "1000", 42])), "number");
  });

  test("ISO dates and timestamps are dates", () => {
    assert.equal(detectType("d", rows("d", ["2026-01-17", "2026-07-21"])), "date");
    assert.equal(
      detectType("d", rows("d", ["2026-01-17T18:30:00.000Z", "2026-07-21T00:00:00Z"])),
      "date"
    );
  });

  test("real Date objects count too (the pg driver returns those server-side)", () => {
    assert.equal(detectType("d", rows("d", [new Date("2026-01-17T00:00:00")])), "date");
    assert.equal(dayKey(new Date("2026-01-17T00:00:00")), "2026-01-17");
    assert.equal(matches({ kind: "date", op: "on", a: "2026-01-17", b: "" }, new Date("2026-01-17T09:00:00")), true);
  });

  test("a date column is never mistaken for a number", () => {
    // The point of checking dates first — "2026-01-17" must not fall through.
    assert.notEqual(detectType("d", rows("d", ["2026-01-17"])), "number");
  });

  test("names are text", () => {
    assert.equal(detectType("n", rows("n", ["Mike Cortese", "Brian Musser"])), "text");
  });

  test("mixed values fall back to text", () => {
    assert.equal(detectType("m", rows("m", ["100", "N/A"])), "text");
  });

  test("blanks are skipped, not typed", () => {
    assert.equal(detectType("a", rows("a", [null, "", "5", undefined])), "number");
  });

  test("an all-blank column is text, not number", () => {
    assert.equal(detectType("a", rows("a", [null, "", undefined])), "text");
  });

  test("detectTypes maps every column", () => {
    const t = detectTypes(
      ["name", "amt", "d"],
      [{ name: "A", amt: "1", d: "2026-01-01" }]
    );
    assert.deepEqual(t, { name: "text", amt: "number", d: "date" });
  });
});

describe("isActive", () => {
  test("an untouched filter does not filter", () => {
    assert.equal(isActive(undefined), false);
    assert.equal(isActive(emptyFilter("number")), false);
    assert.equal(isActive(emptyFilter("date")), false);
    assert.equal(isActive(emptyFilter("text")), false);
  });

  test("one bound is enough to arm a between", () => {
    assert.equal(isActive({ kind: "number", op: "between", a: "", b: "50" }), true);
    assert.equal(isActive({ kind: "number", op: "between", a: "10", b: "" }), true);
  });

  test("ticking a value arms the list", () => {
    assert.equal(isActive({ kind: "values", values: ["Solar"] }), true);
  });
});

describe("matches — numbers", () => {
  const n = (op: NumOp, a: string, b = ""): ColFilter => ({ kind: "number", op, a, b });

  test("comparison operators", () => {
    assert.equal(matches(n(">", "100"), 150), true);
    assert.equal(matches(n(">", "100"), 100), false);
    assert.equal(matches(n(">=", "100"), 100), true);
    assert.equal(matches(n("<", "100"), 99), true);
    assert.equal(matches(n("<=", "100"), 100), true);
    assert.equal(matches(n("=", "100"), 100), true);
    assert.equal(matches(n("!=", "100"), 101), true);
    assert.equal(matches(n("!=", "100"), 100), false);
  });

  test("works on Postgres numeric strings", () => {
    assert.equal(matches(n(">", "1000"), "4573272.94"), true);
    assert.equal(matches(n("<", "1000"), "225.0"), true);
  });

  test("between is inclusive at both ends", () => {
    assert.equal(matches(n("between", "10", "20"), 10), true);
    assert.equal(matches(n("between", "10", "20"), 20), true);
    assert.equal(matches(n("between", "10", "20"), 21), false);
  });

  test("a one-sided between behaves like >= / <=", () => {
    assert.equal(matches(n("between", "10", ""), 5000), true);
    assert.equal(matches(n("between", "", "10"), 5), true);
    assert.equal(matches(n("between", "", "10"), 50), false);
  });

  test("blank cells never satisfy a numeric comparison", () => {
    assert.equal(matches(n(">", "0"), null), false);
    assert.equal(matches(n(">", "0"), ""), false);
    assert.equal(matches(n("!=", "5"), null), false);
  });
});

describe("matches — dates", () => {
  const d = (op: "on" | "before" | "after" | "between", a: string, b = ""): ColFilter => ({
    kind: "date",
    op,
    a,
    b,
  });

  test("on / before / after are day-granular and inclusive", () => {
    assert.equal(matches(d("on", "2026-01-17"), "2026-01-17"), true);
    assert.equal(matches(d("on", "2026-01-17"), "2026-01-18"), false);
    assert.equal(matches(d("after", "2026-01-17"), "2026-01-17"), true);
    assert.equal(matches(d("after", "2026-01-17"), "2026-01-16"), false);
    assert.equal(matches(d("before", "2026-01-17"), "2026-01-17"), true);
  });

  test("a timestamp matches on its calendar day, ignoring the clock", () => {
    assert.equal(matches(d("on", "2026-01-17"), "2026-01-17T23:45:00"), true);
  });

  test("between spans inclusive", () => {
    assert.equal(matches(d("between", "2026-01-01", "2026-12-31"), "2026-07-21"), true);
    assert.equal(matches(d("between", "2026-01-01", "2026-06-30"), "2026-07-21"), false);
  });

  test("non-dates and blanks drop out", () => {
    assert.equal(matches(d("after", "2026-01-01"), null), false);
    assert.equal(matches(d("after", "2026-01-01"), "not a date"), false);
  });
});

describe("matches — value list", () => {
  test("ticked values pass, others do not", () => {
    const f: ColFilter = { kind: "values", values: ["Solar", "Roofing"] };
    assert.equal(matches(f, "Solar"), true);
    assert.equal(matches(f, "HVAC"), false);
  });

  test("blank is selectable as its own entry", () => {
    assert.equal(matches({ kind: "values", values: [""] }, null), true);
    assert.equal(matches({ kind: "values", values: [""] }, undefined), true);
  });

  test("numbers compare by their rendered key", () => {
    assert.equal(matches({ kind: "values", values: ["5"] }, 5), true);
  });
});

describe("describe", () => {
  test("summarises each kind for the chip", () => {
    assert.equal(describeFilter({ kind: "values", values: ["Solar"] }), "is Solar");
    assert.equal(describeFilter({ kind: "values", values: ["a", "b"] }), "2 selected");
    assert.equal(describeFilter({ kind: "values", values: [""] }), "is blank");
    assert.equal(describeFilter({ kind: "number", op: ">", a: "100", b: "" }), "greater than 100");
    assert.equal(describeFilter({ kind: "number", op: "between", a: "1", b: "9" }), "1 – 9");
    assert.equal(describeFilter({ kind: "number", op: "between", a: "1", b: "" }), "≥ 1");
  });

  test("dates read as dates, not ISO strings", () => {
    assert.match(describeFilter({ kind: "date", op: "after", a: "2026-01-17", b: "" }), /17 Jan 2026/);
  });
});

describe("helpers", () => {
  test("dayKey pins a plain date to its own day (no timezone drift)", () => {
    assert.equal(dayKey("2026-01-17"), "2026-01-17");
  });

  test("dayKey rejects non-dates", () => {
    assert.equal(dayKey("hello"), null);
    assert.equal(dayKey(42), null);
  });

  test("asNumber accepts numeric strings only", () => {
    assert.equal(asNumber("225.0"), 225);
    assert.equal(asNumber("abc"), null);
    assert.equal(asNumber(""), null);
    assert.equal(asNumber(NaN), null);
  });

  test("valueKey collapses null and undefined to one blank", () => {
    assert.equal(valueKey(null), "");
    assert.equal(valueKey(undefined), "");
  });

  test("prettyHeader title-cases snake_case", () => {
    assert.equal(prettyHeader("first_actual_install_date"), "First Actual Install Date");
    assert.equal(prettyHeader("rep_name"), "Rep Name");
  });

  test("prettyHeader leaves CamelCase alone", () => {
    assert.equal(prettyHeader("Product_Category"), "Product Category");
    assert.equal(prettyHeader("ContactName"), "ContactName");
  });
});
