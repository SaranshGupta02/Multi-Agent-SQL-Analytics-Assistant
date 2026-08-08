// Dashboard pins. A pin keeps its own snapshot of the rows so it stays valid
// even after the database is reloaded underneath it.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";

const store = new Map<string, string>();

(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
};

type Mod = typeof import("../src/components/chat/pin-store");
let cached: Mod | null = null;
async function mod(): Promise<Mod> {
  if (!cached) cached = await import("../src/components/chat/pin-store");
  return cached;
}

const card = (n: number, rowCount = 3) => ({
  question: `q${n}`,
  result: {
    columns: ["a"],
    rows: Array.from({ length: rowCount }, (_, i) => ({ a: i })),
    rowCount,
    truncated: false,
  },
});

describe("pin-store", () => {
  beforeEach(() => store.clear());

  test("starts empty", async () => {
    const { loadPins } = await mod();
    assert.deepEqual(loadPins(), []);
  });

  test("adds newest-first and round-trips", async () => {
    const { addPin, loadPins } = await mod();
    addPin(card(1));
    addPin(card(2));
    const pins = loadPins();
    assert.equal(pins.length, 2);
    assert.equal(pins[0].question, "q2", "newest pin first");
  });

  test("trims rows so a pinned grid can't bloat storage", async () => {
    const { addPin, loadPins } = await mod();
    addPin(card(1, 500));
    assert.equal(loadPins()[0].result.rows.length, 100);
  });

  test("a trimmed pin reports the rows it actually kept, not the original count", async () => {
    const { addPin, loadPins } = await mod();
    addPin(card(1, 500));
    const r = loadPins()[0].result;
    // The card renders totals over these rows, so a stale rowCount would lie.
    assert.equal(r.rowCount, r.rows.length);
    assert.equal(r.truncated, true, "and it must say it was cut");
  });

  test("an untrimmed pin is not marked truncated", async () => {
    const { addPin, loadPins } = await mod();
    addPin(card(2, 5));
    const r = loadPins()[0].result;
    assert.equal(r.rowCount, 5);
    assert.equal(r.truncated, false);
  });

  test("caps the number of pins", async () => {
    const { addPin, loadPins } = await mod();
    for (let i = 0; i < 20; i++) addPin(card(i));
    const pins = loadPins();
    assert.ok(pins.length <= 12, `expected <=12 pins, got ${pins.length}`);
    assert.equal(pins[0].question, "q19", "the most recent survives");
  });

  test("re-pinning the same answer does NOT duplicate it", async () => {
    const { addPin, loadPins } = await mod();
    addPin(card(1));
    addPin(card(1));
    addPin(card(1));
    assert.equal(loadPins().length, 1, "the same answer is one card, however often it is pinned");
  });

  test("re-pinning keeps the original id so an open dashboard holds its place", async () => {
    const { addPin, loadPins } = await mod();
    addPin(card(1));
    const firstId = loadPins()[0].id;
    addPin(card(1));
    assert.equal(loadPins()[0].id, firstId);
  });

  test("isPinned reflects the store", async () => {
    const { addPin, isPinned } = await mod();
    assert.equal(isPinned(card(1)), false);
    addPin(card(1));
    assert.equal(isPinned(card(1)), true);
    assert.equal(isPinned(card(2)), false, "a different question is a different card");
  });

  test("removePinByCard unpins without needing the id", async () => {
    const { addPin, removePinByCard, isPinned } = await mod();
    addPin(card(1));
    addPin(card(2));
    removePinByCard(card(1));
    assert.equal(isPinned(card(1)), false);
    assert.equal(isPinned(card(2)), true, "only the matching card is removed");
  });

  test("removes by id", async () => {
    const { addPin, removePin, loadPins } = await mod();
    addPin(card(1));
    const id = loadPins()[0].id;
    removePin(id);
    assert.deepEqual(loadPins(), []);
  });

  test("survives a corrupt payload", async () => {
    const { loadPins } = await mod();
    store.set("oneReport.pins", "{not json");
    assert.deepEqual(loadPins(), []);
  });

  test("drops entries that aren't real pins", async () => {
    const { loadPins } = await mod();
    store.set("oneReport.pins", JSON.stringify([{ nope: 1 }, null]));
    assert.deepEqual(loadPins(), []);
  });
});
