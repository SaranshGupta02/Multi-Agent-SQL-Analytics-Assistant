// carryClear turns the mapper's "clear" verdicts into resolutions. The mapper is
// free to answer with an option KEY, a label, or a raw SQL fragment — all three
// must resolve to the catalog entry, otherwise a bare key like "3" leaks into the
// contract (and into the SQL) as if it were a filter.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { carryClear, type AmbMap, type Verdict } from "../src/lib/agent/ambiguity";

function v(status: Verdict["status"], value = ""): Verdict {
  return { status, value, reason: "", start: "", end: "", relevant_keys: [] };
}

// "All products" (key 5) needs no live schema, so it is always available.
const KEY = "5";
const LABEL = "All products";
const SQL = "-- no product filter";

describe("carryClear", () => {
  test("resolves an option KEY to the catalog entry", () => {
    const res = carryClear({ product: v("clear", KEY) } as AmbMap);
    assert.equal(res.product?.label, LABEL);
    assert.equal(res.product?.sql, SQL, "must carry real SQL, not the bare key");
  });

  test("resolves a label (case-insensitively)", () => {
    const res = carryClear({ product: v("clear", "all PRODUCTS") } as AmbMap);
    assert.equal(res.product?.label, LABEL);
    assert.equal(res.product?.sql, SQL);
  });

  test("resolves a raw SQL fragment", () => {
    const res = carryClear({ product: v("clear", SQL) } as AmbMap);
    assert.equal(res.product?.label, LABEL);
    assert.equal(res.product?.sql, SQL);
  });

  test("falls back to the raw value when nothing matches", () => {
    const res = carryClear({ product: v("clear", "something bespoke") } as AmbMap);
    assert.equal(res.product?.label, "something bespoke");
  });

  test("ignores non-clear verdicts and date_window", () => {
    const res = carryClear({
      product: v("ambiguous", KEY),
      division: v("not_applicable", "1"),
      date_window: v("clear", "in 2025"),
    } as AmbMap);
    assert.deepEqual(res, {});
  });
});
