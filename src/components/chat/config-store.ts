// Client-side persistence for the user's saved clarification defaults ("Config").
// Per-browser via localStorage. Shape is a drop-in for a future server-side
// per-user store. Only the `key` is needed by the server (it re-derives the SQL
// from the catalog / timeframe options); `label` is kept for display.

// `from`/`to` are set only for a custom timeframe range (key === "custom").
// The server rebuilds the SQL from these dates; they are absolute, so unlike the
// relative presets they never need re-deriving.
export type ConfigEntry = { key: string; label: string; from?: string; to?: string };
export type ClarifyConfig = Record<string, ConfigEntry>;

/** Sentinel meaning "keep asking me this one". Persisted explicitly so an
 *  intentional opt-out isn't re-filled by the panel's recommendation next time.
 *  The server ignores it (no catalog option has this key). */
export const ASK_KEY = "__ask__";

/** Only the entries that actually filter — drops "always ask" markers. Used for
 *  the badge count, the chip row, and the payload sent with each question. */
export function activeDefaults(config: ClarifyConfig): ClarifyConfig {
  const out: ClarifyConfig = {};
  for (const [cat, entry] of Object.entries(config)) {
    if (entry?.key && entry.key !== ASK_KEY) out[cat] = entry;
  }
  return out;
}

const STORAGE_KEY = "oneReport.clarifyDefaults";

export function loadConfig(): ClarifyConfig {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: ClarifyConfig = {};
    for (const [cat, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v && typeof v === "object" && typeof (v as ConfigEntry).key === "string") {
        const e = v as ConfigEntry;
        out[cat] = { key: e.key, label: String(e.label ?? "") };
        if (typeof e.from === "string") out[cat].from = e.from;
        if (typeof e.to === "string") out[cat].to = e.to;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveConfig(config: ClarifyConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* storage full / disabled — non-fatal */
  }
}

export function countDefaults(config: ClarifyConfig): number {
  return Object.keys(activeDefaults(config)).length;
}
