"use client";

import { useEffect, useState } from "react";
import { ASK_KEY, type ClarifyConfig } from "./config-store";
import { buildDateRange } from "@/lib/date-range";

type CategoryDef = {
  category: string;
  label: string;
  note: string;
  options: { key: string; label: string }[];
  /** Option key the panel pre-selects for a category the user hasn't set yet. */
  recommended?: string;
};

const ASK = ASK_KEY; // "Always ask (no default)"
const CUSTOM = "custom"; // sentinel for a From/To date range

/** A custom-range entry is only usable once both dates form a valid range. */
function rangeValid(entry?: { key: string; from?: string; to?: string }): boolean {
  return !!entry && entry.key === CUSTOM && !!buildDateRange(entry.from, entry.to);
}

export function ConfigPanel({
  open,
  onClose,
  config,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  config: ClarifyConfig;
  onSave: (c: ClarifyConfig) => void;
}) {
  const [cats, setCats] = useState<CategoryDef[]>([]);
  const [draft, setDraft] = useState<ClarifyConfig>(config);
  const [error, setError] = useState("");
  const [fetched, setFetched] = useState(false);

  /** Saved config, with any category the user has never touched pre-filled with
   *  its recommended option. Recommendations are suggestions only — nothing is
   *  applied to queries until the user presses Save. */
  const withRecommendations = (saved: ClarifyConfig, defs: CategoryDef[]): ClarifyConfig => {
    const seeded: ClarifyConfig = { ...saved };
    for (const d of defs) {
      if (seeded[d.category] || !d.recommended) continue;
      const opt = d.options.find((o) => o.key === d.recommended);
      if (opt) seeded[d.category] = { key: opt.key, label: opt.label };
    }
    return seeded;
  };

  // Reset the working draft to the saved config each time the panel opens
  // (render-time adjustment on the open→true transition — no effect needed).
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setDraft(withRecommendations(config, cats));
  }
  const loading = open && !fetched && !error;

  // Fetch the configurable categories + available options once, when first opened.
  useEffect(() => {
    if (!open || fetched) return;
    let alive = true;
    fetch("/api/clarify-config")
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        if (d.categories) {
          const defs = d.categories as CategoryDef[];
          setCats(defs);
          // Options arrive after the panel opens, so seed the recommendations now.
          setDraft((prev) => withRecommendations(prev, defs));
        } else setError(d.error || "Could not load options.");
        setFetched(true);
      })
      .catch(() => {
        if (alive) setError("Could not load options.");
      });
    return () => {
      alive = false;
    };
  }, [open, fetched]);

  const pick = (cat: CategoryDef, value: string) => {
    setDraft((prev) => {
      const next = { ...prev };
      if (value === ASK) {
        // Recorded explicitly (not deleted) so the recommendation doesn't
        // silently re-fill this category the next time the panel opens.
        next[cat.category] = { key: ASK, label: "Always ask" };
      } else if (value === CUSTOM) {
        // Select the row now; the dates are filled in by the pickers below.
        const cur = prev[cat.category];
        next[cat.category] = {
          key: CUSTOM,
          label: cur?.key === CUSTOM ? cur.label : "Custom range",
          from: cur?.from,
          to: cur?.to,
        };
      } else {
        const opt = cat.options.find((o) => o.key === value);
        if (opt) next[cat.category] = { key: opt.key, label: opt.label };
      }
      return next;
    });
  };

  /** Update one end of the custom range and re-derive its label. */
  const setRange = (cat: string, edge: "from" | "to", value: string) => {
    setDraft((prev) => {
      const cur = prev[cat] ?? { key: CUSTOM, label: "Custom range" };
      const from = edge === "from" ? value : cur.from;
      const to = edge === "to" ? value : cur.to;
      const range = buildDateRange(from, to);
      return {
        ...prev,
        [cat]: { key: CUSTOM, label: range?.label ?? "Custom range", from, to },
      };
    });
  };

  const save = () => {
    // Drop a half-filled custom range rather than saving a default that can't
    // be applied (the server would ignore it anyway).
    const clean: ClarifyConfig = {};
    for (const [cat, entry] of Object.entries(draft)) {
      if (entry.key === CUSTOM && !rangeValid(entry)) continue;
      clean[cat] = entry;
    }
    onSave(clean);
    onClose();
  };

  const clearAll = () => setDraft({});

  return (
    <>
      {/* Scrim */}
      <div
        className={`fixed inset-0 z-40 bg-black/30 transition-opacity ${
          open ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        onClick={onClose}
        aria-hidden
      />
      {/* Slide-over */}
      <aside
        role="dialog"
        aria-label="Preferences"
        aria-modal="true"
        className={`fixed top-0 right-0 z-50 h-full w-full max-w-md bg-surface border-l border-border shadow-2xl flex flex-col transition-transform duration-200 ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <header className="flex items-start justify-between gap-3 px-5 py-4 border-b border-border">
          <div>
            <h2 className="text-base font-semibold">Preferences</h2>
            <p className="text-xs text-muted mt-0.5 max-w-xs">
              Your default answers. Set them once and the bot stops asking — a default only
              applies when your question doesn&apos;t say otherwise.
            </p>
          </div>
          <button
            onClick={onClose}
            className="shrink-0 grid place-items-center w-8 h-8 rounded-lg hover:bg-accent-soft text-muted hover:text-foreground transition-colors"
            aria-label="Close"
          >
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading && <p className="text-sm text-muted">Loading options…</p>}
          {error && <p className="text-sm text-red-500">{error}</p>}

          {cats.map((cat) => {
            const selected = draft[cat.category]?.key ?? ASK;
            const isSet = selected !== ASK;
            return (
              <div key={cat.category}>
                <div className="flex items-baseline justify-between gap-2">
                  <label htmlFor={`pref-${cat.category}`} className="text-sm font-medium">
                    {cat.label}
                  </label>
                  {isSet && (
                    <button
                      onClick={() => pick(cat, ASK)}
                      className="text-[11px] text-muted hover:text-foreground transition-colors"
                    >
                      Reset
                    </button>
                  )}
                </div>

                <select
                  id={`pref-${cat.category}`}
                  value={selected}
                  onChange={(e) => pick(cat, e.target.value)}
                  className={`mt-1.5 w-full rounded-lg border bg-background px-2.5 py-2 text-sm transition-colors ${
                    isSet ? "border-accent" : "border-border text-muted"
                  }`}
                >
                  <option value={ASK}>Always ask (no default)</option>
                  {cat.options.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                  {cat.category === "timeframe" && <option value={CUSTOM}>Custom range…</option>}
                </select>

                {cat.note && <p className="text-[11px] text-muted mt-1">{cat.note}</p>}

                {cat.category === "timeframe" && selected === CUSTOM && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-border p-2.5">
                    <input
                      id="pref-from"
                      type="date"
                      aria-label="From date"
                      value={draft[cat.category]?.from ?? ""}
                      onChange={(e) => setRange(cat.category, "from", e.target.value)}
                      className="flex-1 min-w-[8rem] rounded-md border border-border bg-background px-2 py-1 text-sm"
                    />
                    <span className="text-xs text-muted">to</span>
                    <input
                      id="pref-to"
                      type="date"
                      aria-label="To date"
                      value={draft[cat.category]?.to ?? ""}
                      onChange={(e) => setRange(cat.category, "to", e.target.value)}
                      className="flex-1 min-w-[8rem] rounded-md border border-border bg-background px-2 py-1 text-sm"
                    />
                    <p
                      className={`w-full text-[11px] ${
                        rangeValid(draft[cat.category]) ? "text-emerald-600" : "text-muted"
                      }`}
                    >
                      {rangeValid(draft[cat.category])
                        ? draft[cat.category]!.label
                        : "Pick both dates (the end date can't be before the start)."}
                    </p>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <footer className="flex items-center justify-between gap-3 px-5 py-3 border-t border-border">
          <button
            onClick={clearAll}
            className="text-xs text-muted hover:text-foreground transition-colors"
          >
            Clear all
          </button>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-sm border border-border hover:bg-accent-soft transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={save}
              className="rounded-lg px-3 py-1.5 text-sm bg-accent text-white hover:opacity-90 transition-opacity"
            >
              Save defaults
            </button>
          </div>
        </footer>
      </aside>
    </>
  );
}
