// Pinned answers → the dashboard. Stored client-side (same approach as the
// conversation store) so a pin survives the page, and survives the database
// being reloaded underneath us: a pin keeps its own snapshot of the rows.

import type { ArtifactSpec, ResultPayload } from "./types";

export type PinnedCard = {
  id: string;
  question: string;
  title?: string;
  spec?: ArtifactSpec;
  result: ResultPayload;
  summary?: string;
  pinnedAt: string;
};

const STORAGE_KEY = "oneReport.pins";
const MAX_PINS = 12;
const MAX_ROWS_PER_PIN = 100; // a dashboard card never needs a full grid

export function loadPins(): PinnedCard[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is PinnedCard =>
        !!p && typeof p === "object" && typeof (p as PinnedCard).id === "string" && !!(p as PinnedCard).result
    );
  } catch {
    return [];
  }
}

function persist(pins: PinnedCard[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(pins));
  } catch {
    /* quota — pinning is best-effort */
  }
}

/** Stable identity for a pinned answer: the same question producing the same
 *  shape of result is the SAME card, not a new one. Without this, pressing the
 *  pin button twice silently stacked duplicates. */
export function pinKey(card: Pick<PinnedCard, "question" | "title"> & { result: { columns: string[] } }): string {
  return [card.question, card.title ?? "", card.result.columns.join("|")].join("::");
}

/** True when this answer is already on the dashboard. */
export function isPinned(card: Parameters<typeof pinKey>[0]): boolean {
  const key = pinKey(card);
  return loadPins().some((p) => pinKey(p) === key);
}

/**
 * Add a pin (newest first, capped). Idempotent: re-pinning the same answer
 * refreshes it in place instead of adding a copy. Rows are trimmed to keep
 * storage small.
 */
export function addPin(card: Omit<PinnedCard, "id" | "pinnedAt">): PinnedCard[] {
  const key = pinKey(card);
  const existing = loadPins().find((p) => pinKey(p) === key);
  const pins = loadPins().filter((p) => pinKey(p) !== key);
  // Keep the stored counts honest: the pin renders the same artifact as the
  // chat (with totals), so rowCount must describe the rows actually kept.
  const rows = card.result.rows.slice(0, MAX_ROWS_PER_PIN);
  const trimmed = rows.length < card.result.rows.length;
  const pin: PinnedCard = {
    ...card,
    result: {
      ...card.result,
      rows,
      rowCount: rows.length,
      truncated: card.result.truncated || trimmed,
    },
    // Keep the original id so an open dashboard doesn't lose its place.
    id: existing?.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    pinnedAt: new Date().toISOString(),
  };
  const next = [pin, ...pins].slice(0, MAX_PINS);
  persist(next);
  return next;
}

/** Remove whichever pin matches this answer. */
export function removePinByCard(card: Parameters<typeof pinKey>[0]): PinnedCard[] {
  const key = pinKey(card);
  const next = loadPins().filter((p) => pinKey(p) !== key);
  persist(next);
  return next;
}

export function removePin(id: string): PinnedCard[] {
  const next = loadPins().filter((p) => p.id !== id);
  persist(next);
  return next;
}

export function clearPins(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* non-fatal */
  }
}
