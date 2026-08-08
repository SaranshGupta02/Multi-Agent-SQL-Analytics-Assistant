// buildContract / mustTokens — the hard contract the SQL agent must honour and
// the deterministic post-check that catches it when it doesn't.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildContract, mustTokens, type Resolutions } from "../src/lib/agent/ambiguity";

describe("buildContract", () => {
  test("is empty when nothing was resolved", () => {
    const { text, mustTokens: toks } = buildContract({});
    assert.equal(text, "");
    assert.deepEqual(toks, []);
  });

  test("emits a numbered REQUIRED line carrying the SQL fragment", () => {
    const res: Resolutions = {
      division: { label: "Sales- Direct only", sql: "contact.sales_division = 'Sales- Direct'" },
    };
    const { text } = buildContract(res);
    assert.match(text, /REQUIRED SQL ELEMENTS/);
    assert.match(text, /1\./);
    assert.match(text, /sales_division/);
  });

  test("an 'All'/no-filter choice instructs NOT to add a filter", () => {
    const res: Resolutions = { product: { label: "All products", sql: "-- no product filter" } };
    const { text } = buildContract(res);
    assert.match(text, /do NOT add any product filter/i);
  });

  test("renders the date filter against the chosen column", () => {
    const res: Resolutions = {
      date_column: { label: "Install date", sql: "opportunity.actual_install_date" },
      timeframe: { label: "Last year", sql: "BETWEEN '2025-01-01' AND '2025-12-31'" },
    };
    const { text } = buildContract(res);
    assert.match(text, /actual_install_date/);
    assert.match(text, /BETWEEN '2025-01-01' AND '2025-12-31'/);
  });
});

describe("mustTokens", () => {
  test("extracts column names and quoted literals from fragments", () => {
    const toks = mustTokens({
      division: { label: "Sales- Direct only", sql: "contact.sales_division = 'Sales- Direct'" },
    });
    assert.ok(toks.includes("sales_division"), `expected a column token, got ${toks.join(", ")}`);
    assert.ok(toks.some((t) => t.includes("Sales- Direct")), "expected the quoted literal");
  });

  test("ignores no-filter choices (nothing to enforce)", () => {
    assert.deepEqual(mustTokens({ product: { label: "All products", sql: "-- no product filter" } }), []);
  });

  test("de-duplicates case-insensitively", () => {
    const toks = mustTokens({
      a: { label: "x", sql: "contact.sales_division = 'A'" },
      b: { label: "y", sql: "CONTACT.SALES_DIVISION = 'A'" },
    });
    const lowered = toks.map((t) => t.toLowerCase());
    assert.equal(new Set(lowered).size, lowered.length, "tokens must be unique");
  });
});
