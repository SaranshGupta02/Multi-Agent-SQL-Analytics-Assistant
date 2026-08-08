// Identifier qualification. The live DB uses CamelCase columns, so every catalog
// fragment must be translated to real, quoted names before it reaches SQL.
// These run headless: with no introspected schema, unknown columns must pass
// through UNCHANGED rather than being mangled.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { quoteIdent, qualifyFragment } from "../src/lib/agent/identifiers";

describe("quoteIdent", () => {
  test("quotes names containing uppercase", () => {
    assert.equal(quoteIdent("Commission_Amount"), '"Commission_Amount"');
  });
  test("leaves all-lowercase names bare (so a lowercase DB still works)", () => {
    assert.equal(quoteIdent("commission_amount"), "commission_amount");
  });
  test("does not double-quote", () => {
    assert.equal(quoteIdent('"Commission_Amount"'), '"Commission_Amount"');
  });
});

describe("qualifyFragment (no live schema)", () => {
  test("passes unknown table/column references through untouched", () => {
    const f = "contact.sales_division = 'Sales- Direct'";
    assert.equal(qualifyFragment(f), f);
  });

  test("never rewrites inside single-quoted literals", () => {
    // A literal containing a dotted, table-like token must survive verbatim.
    const f = "contact.note = 'opportunity.actual_install_date'";
    assert.ok(qualifyFragment(f).includes("'opportunity.actual_install_date'"));
  });

  test("leaves comment/no-filter fragments alone", () => {
    assert.equal(qualifyFragment("-- no product filter"), "-- no product filter");
  });

  test("handles empty input", () => {
    assert.equal(qualifyFragment(""), "");
  });

  test("preserves doubled single-quote escapes", () => {
    const f = "contact.name = 'O''Brien'";
    assert.ok(qualifyFragment(f).includes("'O''Brien'"));
  });
});
