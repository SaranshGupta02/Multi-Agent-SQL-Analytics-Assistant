// #4/#5 — the reader-facing column filter: raw IDs and internal flags are hidden,
// real columns stay, explicit asks are honoured, and it never empties the table.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { stripInternalColumns } from "../src/lib/agent/output-columns";
import type { QueryResult } from "../src/lib/db";

function res(columns: string[], row: Record<string, unknown>): QueryResult {
  return { columns, rows: [row], rowCount: 1, truncated: false };
}

describe("stripInternalColumns", () => {
  test("drops raw IDs and internal flags, keeps human columns", () => {
    const out = stripInternalColumns(
      res(
        ["Commission_Id", "Contact_Name", "Commission_Amount", "Commission_Finalized", "Commission_Overridden", "Roof_Minimum_Commission_Ind"],
        { Commission_Id: 9, Contact_Name: "Jo", Commission_Amount: 100, Commission_Finalized: true, Commission_Overridden: false, Roof_Minimum_Commission_Ind: false }
      ),
      "top reps by commission"
    );
    assert.deepEqual(out.columns, ["Contact_Name", "Commission_Amount"]);
    assert.deepEqual(out.rows[0], { Contact_Name: "Jo", Commission_Amount: 100 });
  });

  test("keeps IDs when the user explicitly asks for them", () => {
    const out = stripInternalColumns(
      res(["Commission_Id", "Contact_Name"], { Commission_Id: 9, Contact_Name: "Jo" }),
      "list the commission ids and names"
    );
    assert.deepEqual(out.columns, ["Commission_Id", "Contact_Name"]);
  });

  test("keeps a named flag only when the concept itself is named", () => {
    const asked = stripInternalColumns(
      res(["Contact_Name", "Commission_Finalized"], { Contact_Name: "Jo", Commission_Finalized: true }),
      "which commissions are commission finalized"
    );
    assert.ok(asked.columns.includes("Commission_Finalized"));

    const notAsked = stripInternalColumns(
      res(["Contact_Name", "Commission_Finalized"], { Contact_Name: "Jo", Commission_Finalized: true }),
      "total commission by rep"
    );
    assert.deepEqual(notAsked.columns, ["Contact_Name"]);
  });

  test("never strips every column (an all-internal result is left intact)", () => {
    const only = res(["Commission_Id", "Contact_Id"], { Commission_Id: 1, Contact_Id: 2 });
    const out = stripInternalColumns(only, "totals");
    assert.deepEqual(out.columns, ["Commission_Id", "Contact_Id"]);
  });

  test("leaves a clean result untouched (same object, rows not rewritten)", () => {
    const clean = res(["Contact_Name", "Commission_Amount"], { Contact_Name: "Jo", Commission_Amount: 5 });
    const out = stripInternalColumns(clean, "commission by rep");
    assert.equal(out, clean, "no internal columns → return the original reference");
  });

  test("preserves rowCount and truncated", () => {
    const src: QueryResult = {
      columns: ["Commission_Id", "Contact_Name"],
      rows: [{ Commission_Id: 1, Contact_Name: "A" }, { Commission_Id: 2, Contact_Name: "B" }],
      rowCount: 2,
      truncated: true,
    };
    const out = stripInternalColumns(src, "reps");
    assert.equal(out.rowCount, 2);
    assert.equal(out.truncated, true);
    assert.deepEqual(out.rows, [{ Contact_Name: "A" }, { Contact_Name: "B" }]);
  });
});
