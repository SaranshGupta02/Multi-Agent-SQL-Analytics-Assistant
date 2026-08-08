// The custom From/To range. The SQL fragment is always built here from two
// validated ISO dates, so nothing a client sends can reach the query contract.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildDateRange, isValidIsoDate } from "../src/lib/date-range";

describe("isValidIsoDate", () => {
  for (const ok of ["2025-01-01", "2024-02-29", "2025-12-31"]) {
    test(`accepts ${ok}`, () => assert.equal(isValidIsoDate(ok), true));
  }
  for (const bad of [
    "2025-02-31", // day out of range for the month
    "2025-13-01", // month out of range
    "2025-00-10",
    "25-01-01", // not ISO
    "2025-1-1", // unpadded
    "",
    "2025-01-01; DROP TABLE contact",
    null,
    undefined,
    42,
  ]) {
    test(`rejects ${JSON.stringify(bad)}`, () => assert.equal(isValidIsoDate(bad), false));
  }
});

describe("buildDateRange", () => {
  test("builds an inclusive BETWEEN fragment", () => {
    const r = buildDateRange("2025-01-01", "2025-03-31");
    assert.equal(r?.sql, "BETWEEN '2025-01-01' AND '2025-03-31'");
    assert.equal(r?.label, "1 Jan 2025 – 31 Mar 2025");
  });

  test("supports a single day", () => {
    const r = buildDateRange("2025-06-15", "2025-06-15");
    assert.equal(r?.sql, "BETWEEN '2025-06-15' AND '2025-06-15'");
    assert.equal(r?.label, "15 Jun 2025", "a one-day range reads as one date");
  });

  test("rejects an end date before the start", () => {
    assert.equal(buildDateRange("2025-06-15", "2025-01-01"), null);
  });

  test("rejects a partial range", () => {
    assert.equal(buildDateRange("2025-01-01", undefined), null);
    assert.equal(buildDateRange(undefined, "2025-01-01"), null);
    assert.equal(buildDateRange(), null);
  });

  test("never emits an injected fragment", () => {
    assert.equal(buildDateRange("2025-01-01'; DROP TABLE contact--", "2025-03-31"), null);
  });
});
