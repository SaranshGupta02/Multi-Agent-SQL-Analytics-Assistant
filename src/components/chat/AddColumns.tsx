"use client";

import { useEffect, useState } from "react";
import type { ResultPayload } from "./types";

/**
 * "Add a column to this result" (Jul 24 meeting, #1).
 *
 * The joins are already written, so this offers every field of the tables the
 * query ALREADY touches. Browsing is table-first — pick the table on the left,
 * then its columns on the right — because one flat list of 100+ fields tells you
 * nothing about where anything lives. Typing in the search box cuts across every
 * table at once, for when you know the field name but not its home.
 *
 * Picking is by {table, column}: the SQL is rebuilt server-side, never sent from here.
 */
type CatColumn = {
  table: string;
  column: string;
  label: string;
  description: string;
  type: string;
  shown: boolean;
};
type CatTable = { table: string; label: string; note: string; columns: CatColumn[] };

const keyOf = (c: { table: string; column: string }) => `${c.table}.${c.column}`;

export function AddColumns({
  sql,
  existing,
  onApplied,
}: {
  sql: string;
  existing: string[];
  onApplied: (r: ResultPayload & { sql: string; added: string[] }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [tables, setTables] = useState<CatTable[] | null>(null);
  const [grouped, setGrouped] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string | null>(null); // table being browsed
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const openPanel = async () => {
    setOpen(true);
    if (tables) return; // catalog is stable for a given result
    setError("");
    try {
      const res = await fetch("/api/columns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql, existing }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Could not load the available columns.");
      const list: CatTable[] = data.tables ?? [];
      setTables(list);
      setActive(list[0]?.table ?? null);
      setGrouped(!!data.grouped);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the available columns.");
      setTables([]);
    }
  };

  const close = () => {
    setOpen(false);
    setSearch("");
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const toggle = (k: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const apply = async () => {
    if (!picked.size || busy) return;
    setBusy(true);
    setError("");
    try {
      const add = [...picked].map((k) => {
        const [table, ...rest] = k.split(".");
        return { table, column: rest.join(".") };
      });
      const res = await fetch("/api/columns/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql, add, existing }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Could not add those columns.");
      onApplied(data);
      setPicked(new Set());
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add those columns.");
    } finally {
      setBusy(false);
    }
  };

  const q = search.trim().toLowerCase();
  const all = tables ?? [];
  const hit = (c: CatColumn) =>
    c.label.toLowerCase().includes(q) ||
    c.column.toLowerCase().includes(q) ||
    c.description.toLowerCase().includes(q);

  // Searching cuts across tables; otherwise you browse the table you picked.
  const results: CatColumn[] = q
    ? all.flatMap((t) => t.columns.filter(hit))
    : (all.find((t) => t.table === active)?.columns ?? []);

  const pickedIn = (t: CatTable) => t.columns.filter((c) => picked.has(keyOf(c))).length;
  const addableIn = (t: CatTable) => t.columns.filter((c) => !c.shown).length;

  const row = (c: CatColumn, withTable: boolean) => {
    const k = keyOf(c);
    return (
      <label
        key={k}
        className={`flex items-start gap-2 rounded px-2 py-1 text-xs ${
          c.shown ? "opacity-45" : "cursor-pointer hover:bg-accent-soft"
        }`}
        title={c.description || undefined}
      >
        <input
          type="checkbox"
          className="mt-0.5 accent-accent"
          disabled={c.shown}
          checked={c.shown || picked.has(k)}
          onChange={() => toggle(k)}
        />
        <span className="min-w-0">
          <span className="block truncate">
            {c.label}
            {withTable && (
              <span className="ml-1 text-[10px] text-muted">
                · {all.find((t) => t.table === c.table)?.label ?? c.table}
              </span>
            )}
          </span>
          {c.shown ? (
            <span className="text-[10px] text-muted">already shown</span>
          ) : (
            c.description && (
              <span className="block truncate text-[10px] text-muted">{c.description}</span>
            )
          )}
        </span>
      </label>
    );
  };

  return (
    <div className="relative shrink-0">
      <button
        onClick={() => (open ? close() : openPanel())}
        className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted hover:text-foreground hover:border-accent transition-colors"
        title="Add a column to this result"
      >
        <span className="text-[13px] leading-none">+</span> Add
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={close} aria-hidden />
          <div className="absolute right-0 z-50 mt-1 w-[30rem] max-w-[92vw] rounded-lg border border-border bg-surface shadow-lg">
            <div className="border-b border-border p-2">
              <input
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search all columns…"
                aria-label="Search columns"
                className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-accent"
              />
              {grouped && (
                <p className="mt-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] leading-snug text-amber-900">
                  This result is grouped — adding a column can split rows into more detail.
                </p>
              )}
            </div>

            {tables === null ? (
              <p className="px-3 py-4 text-xs text-muted">Loading columns…</p>
            ) : !all.length ? (
              <p className="px-3 py-4 text-xs text-muted">No extra columns are available here.</p>
            ) : q ? (
              // Flat, cross-table results while searching.
              <div className="max-h-64 overflow-y-auto p-1.5">
                {results.length ? (
                  results.map((c) => row(c, true))
                ) : (
                  <p className="px-2 py-3 text-xs text-muted">No columns match that search.</p>
                )}
              </div>
            ) : (
              <div className="flex max-h-64">
                {/* left: which table */}
                <div className="w-40 shrink-0 overflow-y-auto border-r border-border p-1.5">
                  <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                    Table
                  </p>
                  {all.map((t) => {
                    const n = pickedIn(t);
                    return (
                      <button
                        key={t.table}
                        onClick={() => setActive(t.table)}
                        title={t.note || undefined}
                        className={`flex w-full items-center gap-1 rounded px-2 py-1 text-left text-xs transition-colors ${
                          active === t.table
                            ? "bg-accent-soft font-medium text-foreground"
                            : "text-muted hover:bg-accent-soft/60 hover:text-foreground"
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate">{t.label}</span>
                        {n > 0 ? (
                          <span className="shrink-0 rounded-full bg-accent px-1.5 text-[9px] font-medium text-white tabular-nums">
                            {n}
                          </span>
                        ) : (
                          <span className="shrink-0 text-[10px] text-muted tabular-nums">
                            {addableIn(t)}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* right: its columns */}
                <div className="min-w-0 flex-1 overflow-y-auto p-1.5">
                  {results.length ? (
                    results.map((c) => row(c, false))
                  ) : (
                    <p className="px-2 py-3 text-xs text-muted">This table has no columns.</p>
                  )}
                </div>
              </div>
            )}

            {/* what you've picked so far, across tables — unpick without navigating back */}
            {picked.size > 0 && (
              <div className="flex flex-wrap gap-1 border-t border-border px-2 py-1.5">
                {[...picked].map((k) => (
                  <button
                    key={k}
                    onClick={() => toggle(k)}
                    title="Remove"
                    className="flex items-center gap-1 rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-[10px] hover:border-accent"
                  >
                    <span className="max-w-[12rem] truncate">{k.split(".").slice(1).join(".")}</span>
                    <span className="text-muted">×</span>
                  </button>
                ))}
              </div>
            )}

            {error && (
              <p className="border-t border-border px-3 py-2 text-[11px] leading-snug text-red-600">{error}</p>
            )}

            <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2">
              <span className="text-[11px] text-muted">
                {picked.size ? `${picked.size} selected` : "Pick one or more"}
              </span>
              <button
                onClick={apply}
                disabled={!picked.size || busy}
                className="rounded-md bg-accent px-3 py-1 text-[11px] font-medium text-white transition-opacity disabled:opacity-40"
              >
                {busy ? "Adding…" : "Add"}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
