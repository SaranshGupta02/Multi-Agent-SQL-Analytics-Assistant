// Conversation persistence: round-trip, settling of interrupted turns, trimming
// to the byte/turn budget, and resilience to corrupt storage.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { Turn, AssistantTurn } from "../src/components/chat/types";

const store = new Map<string, string>();

(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
};

type Mod = typeof import("../src/components/chat/chat-store");
let cached: Mod | null = null;
async function mod(): Promise<Mod> {
  if (!cached) cached = await import("../src/components/chat/chat-store");
  return cached;
}

const user = (content: string): Turn => ({ role: "user", content });
const asst = (over: Partial<AssistantTurn> = {}): Turn =>
  ({ role: "assistant", summary: "an answer", done: true, ...over }) as AssistantTurn;

describe("chat-store", () => {
  beforeEach(() => store.clear());

  test("returns [] when nothing is saved", async () => {
    const { loadTurns } = await mod();
    assert.deepEqual(loadTurns(), []);
  });

  test("round-trips a conversation", async () => {
    const { saveTurns, loadTurns } = await mod();
    const turns = [user("hi"), asst({ summary: "hello" })];
    saveTurns(turns);
    const back = loadTurns();
    assert.equal(back.length, 2);
    assert.equal((back[0] as { content: string }).content, "hi");
    assert.equal((back[1] as AssistantTurn).summary, "hello");
  });

  test("settles a turn that was still streaming into a stopped turn", async () => {
    const { saveTurns, loadTurns } = await mod();
    saveTurns([user("hi"), asst({ done: false, status: "Thinking", summary: "partial" })]);
    const restored = loadTurns()[1] as AssistantTurn;
    assert.equal(restored.done, true, "must not restore a perpetually-spinning turn");
    assert.equal(restored.stopped, true);
    assert.equal(restored.status, undefined);
  });

  test("preserves a pending clarification form (it is resumable)", async () => {
    const { saveTurns, loadTurns } = await mod();
    saveTurns([
      user("top reps"),
      asst({
        done: true,
        awaitingClarifyForm: true,
        clarifyRound: 1,
        clarifyQuestions: [{ category: "metric", label: "Which figure?", options: [] }],
      }),
    ]);
    const restored = loadTurns()[1] as AssistantTurn;
    assert.equal(restored.awaitingClarifyForm, true);
    assert.equal(restored.clarifyRound, 1);
  });

  test("clearing removes the stored conversation", async () => {
    const { saveTurns, clearTurns, loadTurns } = await mod();
    saveTurns([user("hi"), asst()]);
    clearTurns();
    assert.deepEqual(loadTurns(), []);
  });

  test("saving an empty conversation clears storage", async () => {
    const { saveTurns, loadTurns } = await mod();
    saveTurns([user("hi"), asst()]);
    saveTurns([]);
    assert.deepEqual(loadTurns(), []);
    assert.equal(store.size, 0);
  });

  test("trims to the newest turns when the history is long", async () => {
    const { saveTurns, loadTurns } = await mod();
    const many: Turn[] = [];
    for (let i = 0; i < 60; i++) many.push(user(`q${i}`), asst({ summary: `a${i}` }));
    saveTurns(many);
    const back = loadTurns();
    assert.ok(back.length <= 40, `expected <=40 turns, got ${back.length}`);
    // the most recent exchange must survive
    assert.equal((back[back.length - 1] as AssistantTurn).summary, "a59");
  });

  test("drops oldest turns to stay under the byte budget", async () => {
    const { saveTurns, loadTurns } = await mod();
    // Each result carries a chunky row set, so the budget bites before MAX_TURNS.
    const bigRows = Array.from({ length: 200 }, (_, i) => ({
      a: "x".repeat(400), b: i, c: "y".repeat(400),
    }));
    const many: Turn[] = [];
    for (let i = 0; i < 20; i++) {
      many.push(
        user(`q${i}`),
        asst({
          summary: `a${i}`,
          result: { columns: ["a", "b", "c"], rows: bigRows, rowCount: 200, truncated: false },
        })
      );
    }
    saveTurns(many);
    const stored = store.get("oneReport.chat")!;
    assert.ok(stored.length <= 2_000_000, `stored ${stored.length} bytes, over budget`);
    const back = loadTurns();
    assert.ok(back.length > 0, "should still keep the most recent turns");
    assert.equal((back[back.length - 1] as AssistantTurn).summary, "a19");
  });

  test("sheds old result grids before it drops history", async () => {
    const { saveTurns, loadTurns } = await mod();
    const bigRows = Array.from({ length: 1000 }, (_, i) => ({ a: "x".repeat(700), b: i }));
    const many: Turn[] = [];
    for (let i = 0; i < 6; i++) {
      many.push(
        user(`q${i}`),
        asst({
          summary: `a${i}`,
          result: { columns: ["a", "b"], rows: bigRows, rowCount: 1000, truncated: false },
        })
      );
    }
    saveTurns(many);
    const back = loadTurns();
    // Every question/answer survives — only the bulky grids were dropped.
    assert.equal(back.length, 12, "history should be preserved, not truncated");
    assert.equal((back[11] as AssistantTurn).result?.rows.length, 1000, "newest grid kept");
    assert.equal((back[1] as AssistantTurn).result?.rows.length, 0, "oldest grid shed");
    assert.equal((back[1] as AssistantTurn).summary, "a0", "its answer text still there");
  });

  test("survives a corrupt payload", async () => {
    const { loadTurns } = await mod();
    store.set("oneReport.chat", "{not json");
    assert.deepEqual(loadTurns(), []);
  });

  test("ignores entries that are not real turns", async () => {
    const { loadTurns } = await mod();
    store.set("oneReport.chat", JSON.stringify([{ role: "bogus" }, null, 42, user("ok")]));
    const back = loadTurns();
    assert.equal(back.length, 1);
    assert.equal((back[0] as { content: string }).content, "ok");
  });
});
