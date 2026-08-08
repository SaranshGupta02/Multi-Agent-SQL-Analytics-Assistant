// Defense-in-depth SQL validation — the last line before anything reaches the DB.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { validateSelect, MAX_ROWS, EXPORT_ROWS } from "../src/lib/sql-guard";

describe("validateSelect", () => {
  test("accepts a plain SELECT and enforces a LIMIT", () => {
    const r = validateSelect("SELECT contact_name FROM contact");
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.match(r.sql.toLowerCase(), /limit/, "a LIMIT must be enforced");
  });

  test("accepts a CTE", () => {
    const r = validateSelect("WITH x AS (SELECT 1 AS n) SELECT n FROM x LIMIT 10");
    assert.equal(r.ok, true);
  });

  for (const bad of [
    "DELETE FROM contact",
    "UPDATE contact SET contact_name = 'x'",
    "INSERT INTO contact (contact_name) VALUES ('x')",
    "DROP TABLE contact",
    "TRUNCATE contact",
    "ALTER TABLE contact ADD COLUMN x int",
  ]) {
    test(`rejects: ${bad.split(" ")[0]}`, () => {
      assert.equal(validateSelect(bad).ok, false);
    });
  }

  test("rejects stacked statements", () => {
    const r = validateSelect("SELECT 1; DROP TABLE contact");
    assert.equal(r.ok, false);
  });

  test("caps an over-large LIMIT at MAX_ROWS", () => {
    const r = validateSelect(`SELECT contact_name FROM contact LIMIT ${MAX_ROWS * 10}`);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    const limit = Number(r.sql.match(/limit\s+(\d+)/i)?.[1]);
    assert.ok(limit <= MAX_ROWS, `limit ${limit} should be capped at ${MAX_ROWS}`);
  });

  test("rejects empty input", () => {
    assert.equal(validateSelect("").ok, false);
  });

  test("leaves a small LIMIT alone (a 'top 10' stays 10)", () => {
    const r = validateSelect("SELECT contact_name FROM contact LIMIT 10");
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(Number(r.sql.match(/limit\s+(\d+)/i)?.[1]), 10);
  });

  test("the export cap raises the ceiling without weakening the guard", () => {
    const r = validateSelect(`SELECT contact_name FROM contact LIMIT ${EXPORT_ROWS * 2}`, EXPORT_ROWS);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(Number(r.sql.match(/limit\s+(\d+)/i)?.[1]), EXPORT_ROWS);
    // still SELECT-only at the higher cap
    assert.equal(validateSelect("DELETE FROM contact", EXPORT_ROWS).ok, false);
    assert.equal(validateSelect("SELECT 1; DROP TABLE contact", EXPORT_ROWS).ok, false);
  });

  test("the display cap is the default and is smaller than the export cap", () => {
    assert.ok(MAX_ROWS < EXPORT_ROWS);
    const r = validateSelect("SELECT contact_name FROM contact");
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(Number(r.sql.match(/limit\s+(\d+)/i)?.[1]), MAX_ROWS);
  });
});
