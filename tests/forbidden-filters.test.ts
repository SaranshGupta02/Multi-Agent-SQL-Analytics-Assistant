// F1 — enforcing the choices that mean "do NOT filter".
//
// The top blocker from both the Jul 28 and Jul 29 calls: "All statuses" was set
// in the preferences AND answered in the clarify form, and the SQL still came
// back with Payment_Status_Id = 2. mustTokens() could only ever check that
// something IS present, and it skips `--` fragments, so a no-filter choice had
// no check at all — just a line of prose the model ignored.
//
// The SQL strings below are taken from the screenshots in that meeting.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { resetColumnCache } from "../src/lib/agent/clarify-lookup";
import { resetIdentifierCache } from "../src/lib/agent/identifiers";
import {
  forbiddenFilters,
  violatedFilters,
  buildContract,
  type Resolutions,
} from "../src/lib/agent/ambiguity";

// Seed the schema cache so `avail()` keeps the catalog options (see
// carried-context.test.ts for the same setup).
const col = (name: string) => ({ name, type: "text", pk: false });
const g = globalThis as unknown as { __dbSchema?: { schema: unknown; promise: unknown } };
g.__dbSchema = g.__dbSchema ?? { schema: null, promise: null };
g.__dbSchema.schema = {
  tables: ["opportunity", "contact", "commission", "payment", "payment_status"],
  columns: new Map<string, { name: string; type: string; pk: boolean }[]>([
    ["opportunity", ["Product_Category", "Stage", "Actual_Install_Date"].map(col)],
    ["contact", ["Employment_Status", "Sales_Division"].map(col)],
    ["commission", ["Commission_Amount", "Contact_Id"].map(col)],
    ["payment", ["Amount", "Payment_Due_Date", "Payment_Status_Id"].map(col)],
    ["payment_status", ["Payment_Status_Name"].map(col)],
  ]),
  fks: new Map(),
};
resetColumnCache();
resetIdentifierCache();

const ALL_STATUSES: Resolutions = {
  payment_status: { label: "All statuses", sql: "-- no status filter" },
};

describe("forbiddenFilters — which columns a no-filter choice rules out", () => {
  test("a no-filter choice yields the category's columns", () => {
    const f = forbiddenFilters(ALL_STATUSES);
    assert.equal(f.length, 1);
    assert.ok(f[0].columns.includes("payment_status_name"));
  });

  test("includes the *_id sibling — the form the bug actually took", () => {
    const f = forbiddenFilters(ALL_STATUSES);
    assert.ok(
      f[0].columns.includes("payment_status_id"),
      "filtering by the status ID is still filtering by status"
    );
  });

  test("a positive choice creates no prohibition", () => {
    const f = forbiddenFilters({
      payment_status: {
        label: "Approved only",
        sql: "payment_status.payment_status_name = 'Approved'",
      },
    });
    assert.deepEqual(f, []);
  });

  test("timeframe and date_column are never treated as filters to forbid", () => {
    const f = forbiddenFilters({
      timeframe: { label: "All time", sql: "-- no date filter" },
      date_column: { label: "Install date", sql: "-- none" },
    });
    assert.deepEqual(f, []);
  });
});

describe("violatedFilters — catching the filter that shouldn't be there", () => {
  const forbidden = forbiddenFilters(ALL_STATUSES);

  test("catches the exact SQL from the meeting screenshot", () => {
    const sql = `SELECT SUM(payment.amount) AS total_commissions_paid
       FROM payment
       JOIN commission ON payment.commission_id = commission.commission_id
       WHERE payment.payment_status_id = 2`;
    const v = violatedFilters(sql, forbidden);
    assert.equal(v.length, 1);
    assert.equal(v[0].column, "payment_status_id");
    assert.equal(v[0].label, "All statuses");
  });

  test("catches it through a table alias and quoted identifier", () => {
    const sql = `SELECT * FROM payment p WHERE p."Payment_Status_Id" = 2 LIMIT 100`;
    assert.equal(violatedFilters(sql, forbidden).length, 1);
  });

  test("catches a filter on the NAME column too", () => {
    const sql = `SELECT * FROM payment p JOIN payment_status ps ON ps.payment_status_id = p.payment_status_id
       WHERE ps.payment_status_name = 'Approved'`;
    const v = violatedFilters(sql, forbidden);
    assert.ok(v.some((x) => x.column === "payment_status_name"));
  });

  test("catches an IN list", () => {
    const sql = `SELECT * FROM payment_status ps WHERE ps.payment_status_name IN ('Created','On Hold')`;
    assert.equal(violatedFilters(sql, forbidden).length, 1);
  });

  // The important negative case: a JOIN is how the status NAME gets displayed.
  // Flagging it would push the model into dropping the join and showing raw IDs.
  test("does NOT flag a JOIN condition comparing two columns", () => {
    const sql = `SELECT ps."Payment_Status_Name", SUM(p."Amount")
       FROM payment p
       JOIN payment_status ps ON ps."Payment_Status_Id" = p."Payment_Status_Id"
       GROUP BY ps."Payment_Status_Name"`;
    assert.deepEqual(violatedFilters(sql, forbidden), [], "the display join must survive");
  });

  test("does NOT flag a NULL check", () => {
    const sql = `SELECT * FROM payment p WHERE p.payment_status_id IS NOT NULL`;
    assert.deepEqual(violatedFilters(sql, forbidden), []);
  });

  test("clean SQL with no status condition passes", () => {
    const sql = `SELECT SUM(p."Amount") FROM payment p JOIN commission cm ON p."Commission_Id" = cm."Commission_Id"`;
    assert.deepEqual(violatedFilters(sql, forbidden), []);
  });

  test("works for the other no-filter categories too", () => {
    const f = forbiddenFilters({ product: { label: "All products", sql: "-- no product filter" } });
    const sql = `SELECT * FROM opportunity o WHERE o."Product_Category" ILIKE '%Solar%'`;
    assert.equal(violatedFilters(sql, f).length, 1);
  });

  test("no prohibitions means nothing can be violated", () => {
    assert.deepEqual(violatedFilters(`SELECT * FROM payment WHERE payment_status_id = 2`, []), []);
  });
});

describe("buildContract — the prohibition is stated up front, by column", () => {
  test("names the columns instead of only saying 'no filter'", () => {
    const { text } = buildContract(ALL_STATUSES);
    assert.match(text, /payment_status_name/i);
    assert.match(text, /payment_status_id/i, "the ID form must be called out explicitly");
    assert.match(text, /FORBIDDEN/i);
  });

  test("still allows the join that displays the name", () => {
    const { text } = buildContract(ALL_STATUSES);
    assert.match(text, /Joining the lookup table to DISPLAY the name is fine/i);
  });
});
