// F3 — the date recommendation has to be about the RIGHT KIND of date.
//
// CLARIFY_DATE always had four contexts (commission / payment / pipeline / rep)
// but nothing selected between them: the recommendation came from
// product+division alone and always landed on an opportunity install date. So
// "payments that are overdue" was recommended the SOLAR INSTALL DATE, and since
// the recommendation becomes a hard contract the query then inner-joined
// opportunity and dropped every payment that didn't have one.
//
// Nothing is hidden by this change — every date column stays selectable. Only
// the RECOMMENDED one changes.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { resetColumnCache } from "../src/lib/agent/clarify-lookup";
import { resetIdentifierCache } from "../src/lib/agent/identifiers";
import {
  dateContextFor,
  deriveDateColumn,
  dateColumnQuestion,
  defaultTimeframe,
  type Resolutions,
} from "../src/lib/agent/ambiguity";

const col = (name: string) => ({ name, type: "text", pk: false });
const g = globalThis as unknown as { __dbSchema?: { schema: unknown; promise: unknown } };
g.__dbSchema = g.__dbSchema ?? { schema: null, promise: null };
g.__dbSchema.schema = {
  tables: ["opportunity", "contact", "commission", "payment", "payment_status"],
  columns: new Map<string, { name: string; type: string; pk: boolean }[]>([
    [
      "opportunity",
      ["Product_Category", "Stage", "Actual_Install_Date", "Demo_Date", "Date_Contract_Signed",
       "Battery_Install_Date", "Roofing_Install_Date", "Date_Of_First_Appointment"].map(col),
    ],
    ["contact", ["Employment_Status", "Sales_Division", "Start_Date", "Last_Day_Of_Employment"].map(col)],
    ["commission", ["Commission_Amount", "Contact_Id"].map(col)],
    ["payment", ["Amount", "Payment_Due_Date"].map(col)],
    ["payment_status", ["Payment_Status_Name"].map(col)],
  ]),
  fks: new Map(),
};
resetColumnCache();
resetIdentifierCache();

const PAYMENT_METRIC: Resolutions = {
  metric: { label: "Payments disbursed (amount)", sql: "SUM(payment.amount)" },
};
const COMMISSION_METRIC: Resolutions = {
  metric: { label: "Commission earned", sql: "SUM(commission.commission_amount)" },
};

describe("dateContextFor — which kind of date the question is about", () => {
  test("the confirmed metric wins over wording", () => {
    // "Commissions paid" says 'commission', but the user confirmed they want
    // PAYMENTS — a decision they already made beats guessing from words.
    assert.equal(
      dateContextFor("Show me all the Commissions paid to the salesreps", PAYMENT_METRIC),
      "payment"
    );
  });

  test("an overdue-payments question is a payment question", () => {
    assert.equal(dateContextFor("Show me all the payments that are overdue", {}), "payment");
  });

  test("a commission question stays on the commission context", () => {
    assert.equal(dateContextFor("commissions earned by each rep", COMMISSION_METRIC), "commission");
  });

  test("an employment question uses the rep context", () => {
    assert.equal(dateContextFor("which reps were hired recently", {}), "rep");
  });

  test("falls back to commission when nothing matches", () => {
    assert.equal(dateContextFor("show me the top five", {}), "commission");
  });
});

describe("deriveDateColumn — the recommendation itself", () => {
  test("a payment question recommends the payment due date, NOT an install date", () => {
    const r = deriveDateColumn(PAYMENT_METRIC, "Show me all the payments that are overdue");
    assert.match(r.sql, /Payment_Due_Date/i);
    assert.doesNotMatch(r.sql, /Install_Date/i, "this was the bug — install date on a payment question");
  });

  test("a commission question still recommends the install date", () => {
    const r = deriveDateColumn(COMMISSION_METRIC, "commissions earned last year");
    assert.match(r.sql, /Actual_Install_Date/i);
  });

  test("division and product rules still apply within the commission context", () => {
    const outreach: Resolutions = {
      ...COMMISSION_METRIC,
      division: { label: "Sales- Outreach only", sql: "contact.sales_division = 'Sales- Outreach'" },
    };
    assert.match(deriveDateColumn(outreach, "commissions").sql, /Demo_Date/i);
  });

  test("an employment question recommends the employment start date", () => {
    assert.match(deriveDateColumn({}, "reps hired this year").sql, /Start_Date/i);
  });

  test("with no question at all, behaviour is unchanged (install date)", () => {
    assert.match(deriveDateColumn({}).sql, /Actual_Install_Date/i);
  });
});

describe("dateColumnQuestion — nothing is hidden, only re-ordered", () => {
  const q = dateColumnQuestion(PAYMENT_METRIC, "Show me all the payments that are overdue");

  test("recommends the payment due date", () => {
    const rec = q.options.find((o) => o.key === q.recommendedKey);
    assert.match(rec!.sql, /Payment_Due_Date/i);
  });

  test("explains WHY in plain language", () => {
    assert.match(q.recommendedReason!, /payments/i);
  });

  test("still offers the install dates — the user can always override", () => {
    assert.ok(q.options.some((o) => /Actual_Install_Date/i.test(o.sql)), "install date must stay selectable");
    assert.ok(q.options.some((o) => /Demo_Date/i.test(o.sql)), "demo date must stay selectable");
  });

  test("no duplicate columns across the merged contexts", () => {
    const sqls = q.options.map((o) => o.sql);
    assert.equal(new Set(sqls).size, sqls.length);
  });
});

describe("defaultTimeframe — a list question shouldn't be silently cut to this year", () => {
  test("'show me all the different lead sources' recommends All time", () => {
    const r = defaultTimeframe("Show me all the different Lead sources");
    assert.match(r.sql, /^--/, "a catalog question must not be date-filtered by default");
  });

  test("'show me all the Active reps' recommends All time", () => {
    assert.match(defaultTimeframe("Show me all the Active reps").sql, /^--/);
  });

  test("a measurement question still recommends this year", () => {
    const r = defaultTimeframe("total commission earned by rep");
    assert.match(r.label, /This year/);
  });

  test("a question that states its own period is left alone", () => {
    const r = defaultTimeframe("show me all commissions last year");
    assert.match(r.label, /This year/, "an explicit period is handled upstream, not here");
  });
});
