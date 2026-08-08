// config-store round-trip. Stubs `window.localStorage` before the module is
// first imported (it guards on `typeof window`), so this runs headless.
// The import is done lazily inside the tests because the project transpiles to
// CJS, where a static import would be hoisted above the stub.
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

type Mod = typeof import("../src/components/chat/config-store");
let cached: Mod | null = null;
async function mod(): Promise<Mod> {
  if (!cached) cached = await import("../src/components/chat/config-store");
  return cached;
}

describe("config-store", () => {
  beforeEach(() => store.clear());

  test("returns {} when nothing is saved", async () => {
    const { loadConfig } = await mod();
    assert.deepEqual(loadConfig(), {});
  });

  test("saves and loads a round-trip (the Config panel's Save path)", async () => {
    const { loadConfig, saveConfig } = await mod();
    const cfg = {
      product: { key: "1", label: "Solar only" },
      timeframe: { key: "7", label: "All time" },
    };
    saveConfig(cfg);
    assert.equal(store.size, 1, "should have written exactly one localStorage key");
    assert.deepEqual(loadConfig(), cfg);
  });

  test("survives a corrupt payload without throwing", async () => {
    const { loadConfig } = await mod();
    store.set("oneReport.clarifyDefaults", "{not json");
    assert.deepEqual(loadConfig(), {});
  });

  test("drops entries that have no key", async () => {
    const { loadConfig } = await mod();
    store.set(
      "oneReport.clarifyDefaults",
      JSON.stringify({ product: { label: "no key here" }, division: { key: "3", label: "Direct" } })
    );
    assert.deepEqual(loadConfig(), { division: { key: "3", label: "Direct" } });
  });

  test("countDefaults counts the set categories", async () => {
    const { countDefaults } = await mod();
    assert.equal(countDefaults({}), 0);
    assert.equal(countDefaults({ product: { key: "1", label: "Solar only" } }), 1);
  });

  test("an explicit 'always ask' is persisted but never counts as a default", async () => {
    const { saveConfig, loadConfig, countDefaults, activeDefaults, ASK_KEY } = await mod();
    const cfg = {
      product: { key: "1", label: "Solar only" },
      employment: { key: ASK_KEY, label: "Always ask" },
    };
    saveConfig(cfg);
    // It survives a round-trip, so the panel won't re-suggest employment...
    assert.deepEqual(loadConfig().employment, { key: ASK_KEY, label: "Always ask" });
    // ...but it is not treated as an active filter.
    assert.equal(countDefaults(cfg), 1);
    assert.deepEqual(activeDefaults(cfg), { product: { key: "1", label: "Solar only" } });
  });

  test("activeDefaults drops entries with no key", async () => {
    const { activeDefaults } = await mod();
    assert.deepEqual(activeDefaults({ product: { key: "", label: "x" } }), {});
  });
});
