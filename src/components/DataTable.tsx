"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  asNumber,
  detectTypes,
  describe as describeFilter,
  emptyFilter,
  formatDateValue,
  isActive,
  isIdColumn,
  defaultHiddenColumns,
  matches,
  prettyHeader,
  valueKey,
  DATE_OPS,
  NUM_OPS,
  type ColFilter,
  type ColType,
  type DateOp,
  type NumOp,
} from "@/lib/column-filters";

type Props = {
  columns: string[];
  rows: Record<string, unknown>[];
  maxHeight?: number;
  /** Hidden columns are lifted so the CSV/export can honour the same choice. */
  hidden?: string[];
  onHiddenChange?: (hidden: string[]) => void;
  /** Rendered beside the Columns control — used for the "+ Add" column picker. */
  toolbarExtra?: React.ReactNode;
};

function cell(v: unknown, type?: ColType): string {
  if (v === null || v === undefined || v === "") return "—";
  if (type === "number" || typeof v === "number") {
    const n = asNumber(v);
    if (n !== null) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  const d = formatDateValue(v);
  if (d) return d;
  const n = asNumber(v);
  if (n !== null && typeof v === "string" && /^-?\d+\.\d{3,}$/.test(v.trim())) {
    return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  return String(v);
}

type Sort = { col: string; dir: "asc" | "desc" } | null;
type FilterMenu = { col: string; left: number; top: number } | null;

const PAGE_SIZES = [25, 50, 100] as const;
/** A tick-list past this many entries is unusable anyway — search narrows it. */
const MAX_VALUES = 300;
/** Roughly how tall each menu renders, so it can flip above a low header. */
const MENU_H: Record<ColType, number> = { text: 330, number: 172, date: 250 };

export function DataTable({
  columns,
  rows,
  maxHeight = 360,
  hidden,
  onHiddenChange,
  toolbarExtra,
}: Props) {
  const [sort, setSort] = useState<Sort>(null);
  const [filter, setFilter] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [localHidden, setLocalHidden] = useState<string[]>(() => defaultHiddenColumns(columns));
  const [pageSize, setPageSize] = useState<number>(50);
  const [page, setPage] = useState(0); // 0-indexed; clamped at render, reset on filter/sort/size
  // User's column arrangement. Null until they drag something, so a result that
  // gains columns (via "+ Add") keeps working without any syncing effect.
  const [order, setOrder] = useState<string[] | null>(null);
  const [colFilters, setColFilters] = useState<Record<string, ColFilter>>({});
  const [filterMenu, setFilterMenu] = useState<FilterMenu>(null);
  const [valueSearch, setValueSearch] = useState("");

  const dragCol = useRef<string | null>(null);
  const didDrag = useRef(false);
  const [dragOver, setDragOver] = useState<string | null>(null);

  const hiddenCols = hidden ?? localHidden;
  const setHidden = onHiddenChange ?? setLocalHidden;

  // What kind of control each header offers: amounts get comparisons, dates get
  // a calendar, everything else gets the tick-list.
  const types = useMemo(() => detectTypes(columns, rows), [columns, rows]);

  // Apply the drag order, then append anything the order doesn't know about yet.
  const ordered = useMemo(() => {
    if (!order) return columns;
    const known = order.filter((c) => columns.includes(c));
    return [...known, ...columns.filter((c) => !known.includes(c))];
  }, [order, columns]);

  const shown = useMemo(() => ordered.filter((c) => !hiddenCols.includes(c)), [ordered, hiddenCols]);

  const activeFilters = useMemo(
    () => Object.entries(colFilters).filter(([, f]) => isActive(f)),
    [colFilters]
  );

  /** Rows narrowed by every active filter except one column's — Excel's model. */
  const applyFilters = useMemo(() => {
    return (input: Record<string, unknown>[], skip?: string) => {
      let out = input;
      for (const [col, f] of activeFilters) {
        if (col === skip) continue;
        out = out.filter((r) => matches(f, r[col]));
      }
      return out;
    };
  }, [activeFilters]);

  const view = useMemo(() => {
    let out = applyFilters(rows);
    const q = filter.trim().toLowerCase();
    if (q) {
      out = out.filter((r) => shown.some((c) => String(r[c] ?? "").toLowerCase().includes(q)));
    }
    if (sort) {
      const { col, dir } = sort;
      const sign = dir === "asc" ? 1 : -1;
      out = [...out].sort((a, b) => {
        const av = a[col];
        const bv = b[col];
        const ae = av === null || av === undefined || av === "";
        const be = bv === null || bv === undefined || bv === "";
        if (ae && be) return 0;
        if (ae) return 1; // empties always sink
        if (be) return -1;
        const an = asNumber(av);
        const bn = asNumber(bv);
        if (an !== null && bn !== null) return (an - bn) * sign;
        return String(av).localeCompare(String(bv), "en", { numeric: true }) * sign;
      });
    }
    return out;
  }, [rows, shown, filter, sort, applyFilters]);

  const { totals, colMax, distinctCounts } = useMemo(() => {
    const t: Record<string, number> = {};
    const maxs: Record<string, number> = {};
    const counts: Record<string, number> = {};
    for (const c of shown) {
      if (types[c] === "number" && !isIdColumn(c)) {
        let sum = 0;
        let maxVal = -Infinity;
        let any = false;
        for (const r of view) {
          const n = asNumber(r[c]);
          if (n !== null) {
            sum += n;
            if (n > maxVal) maxVal = n;
            any = true;
          }
        }
        if (any) {
          t[c] = sum;
          if (maxVal > 0) maxs[c] = maxVal;
        }
      } else if (types[c] === "text" && !isIdColumn(c)) {
        const set = new Set<string>();
        for (const r of rows) {
          const val = valueKey(r[c]);
          if (val && val !== "") set.add(val);
          if (set.size > 8) break;
        }
        counts[c] = set.size;
      }
    }
    return { totals: t, colMax: maxs, distinctCounts: counts };
  }, [view, rows, shown, types]);

  // Distinct values for an open tick-list, counted over the rows the OTHER
  // filters leave behind — so you can't tick something that yields nothing.
  const distinct = useMemo(() => {
    if (!filterMenu || types[filterMenu.col] !== "text") return [] as Array<[string, number]>;
    const counts = new Map<string, number>();
    for (const r of applyFilters(rows, filterMenu.col)) {
      const k = valueKey(r[filterMenu.col]);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true }));
  }, [filterMenu, rows, types, applyFilters]);

  /** Min/max of a numeric column, shown as input placeholders so the scale is obvious. */
  const range = useMemo(() => {
    if (!filterMenu || types[filterMenu.col] !== "number") return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (const r of rows) {
      const n = asNumber(r[filterMenu.col]);
      if (n === null) continue;
      if (n < lo) lo = n;
      if (n > hi) hi = n;
    }
    return Number.isFinite(lo) ? { lo, hi } : null;
  }, [filterMenu, rows, types]);

  // Client-side pagination over the filtered/sorted view. Totals above stay a
  // GRAND total across the whole filtered set — only the visible rows page.
  const pageCount = Math.max(1, Math.ceil(view.length / pageSize));
  const safePage = Math.min(page, pageCount - 1); // clamp so filtering never strands us on a gone page
  const start = safePage * pageSize;
  const pageRows = view.slice(start, start + pageSize);
  const goto = (p: number) => setPage(Math.max(0, Math.min(p, pageCount - 1)));

  // Escape closes whichever menu is open — expected of anything popover-shaped.
  useEffect(() => {
    if (!filterMenu && !menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setFilterMenu(null);
      setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filterMenu, menuOpen]);

  const toggleSort = (c: string) => {
    if (didDrag.current) return; // the click that ends a drag must not also sort
    setPage(0);
    setSort((s) =>
      !s || s.col !== c ? { col: c, dir: "asc" } : s.dir === "asc" ? { col: c, dir: "desc" } : null
    );
  };

  const setColFilter = (col: string, f: ColFilter | null) => {
    setPage(0);
    setColFilters((prev) => {
      const out = { ...prev };
      if (f) out[col] = f;
      else delete out[col];
      return out;
    });
  };

  const patch = (col: string, part: Partial<Extract<ColFilter, { kind: "number" | "date" }>>) =>
    setColFilter(col, { ...(colFilters[col] ?? emptyFilter(types[col])), ...part } as ColFilter);

  const toggleValue = (col: string, v: string) => {
    const cur = colFilters[col];
    const values = cur?.kind === "values" ? cur.values : [];
    const next = values.includes(v) ? values.filter((x) => x !== v) : [...values, v];
    setColFilter(col, next.length ? { kind: "values", values: next } : null);
  };

  const openFilter = (col: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const h = MENU_H[types[col]] ?? 300;
    // Fixed position so the menu escapes the table's scroll container; clamped
    // right, and flipped above the header when there's no room below.
    const below = r.bottom + 4;
    const top = below + h > window.innerHeight ? Math.max(8, r.top - h - 4) : below;
    setFilterMenu({ col, left: Math.min(r.left, window.innerWidth - 260), top });
    setValueSearch("");
  };

  const drop = (target: string) => {
    const src = dragCol.current;
    setDragOver(null);
    if (!src || src === target) return;
    const next = [...ordered];
    next.splice(next.indexOf(src), 1);
    next.splice(next.indexOf(target), 0, src);
    setOrder(next);
  };

  if (!columns.length) return <p className="text-sm text-muted">No columns.</p>;

  const menuType = filterMenu ? types[filterMenu.col] : "text";
  const menuFilter = filterMenu ? colFilters[filterMenu.col] : undefined;
  const visibleValues = distinct.filter(([v]) =>
    valueSearch.trim() ? v.toLowerCase().includes(valueSearch.trim().toLowerCase()) : true
  );
  const topByFreq = useMemo(() => {
    if (distinct.length <= 10) return [];
    return [...distinct].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [distinct]);

  const numField = (col: string, key: "a" | "b", placeholder: string) => (
    <input
      type="number"
      value={(colFilters[col] as { a: string; b: string } | undefined)?.[key] ?? ""}
      onChange={(e) => patch(col, { [key]: e.target.value })}
      placeholder={placeholder}
      className="w-full rounded-md border border-border bg-background px-2 py-1 text-[11px] tabular-nums outline-none focus:border-accent"
    />
  );

  const dateField = (col: string, key: "a" | "b") => (
    <input
      type="date"
      value={(colFilters[col] as { a: string; b: string } | undefined)?.[key] ?? ""}
      onChange={(e) => patch(col, { [key]: e.target.value })}
      className="w-full rounded-md border border-border bg-background px-2 py-1 text-[11px] outline-none focus:border-accent"
    />
  );

  return (
    <div className="space-y-1.5">
      {/* toolbar */}
      <div className="flex items-center gap-2">
        <input
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setPage(0);
          }}
          placeholder="Filter rows…"
          aria-label="Filter rows"
          className="flex-1 min-w-0 rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-accent"
        />
        {(filter || sort || activeFilters.length > 0) && (
          <button
            onClick={() => {
              setFilter("");
              setSort(null);
              setColFilters({});
              setPage(0);
            }}
            className="shrink-0 text-[11px] text-muted hover:text-foreground transition-colors"
          >
            Reset
          </button>
        )}
        <div className="relative shrink-0">
          <button
            onClick={() => setMenuOpen((o) => !o)}
            className="rounded-md border border-border px-2 py-1 text-[11px] text-muted hover:text-foreground hover:border-accent transition-colors"
          >
            Columns{hiddenCols.length ? ` (${shown.length}/${columns.length})` : ""}
          </button>
          {menuOpen && (
            <>
              {/* Above the table's sticky header/first column (z-20/z-30), which
                  would otherwise paint over the open menu. */}
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} aria-hidden />
              <div className="absolute right-0 z-50 mt-1 max-h-64 w-56 overflow-y-auto rounded-lg border border-border bg-surface p-1.5 shadow-lg">
                {ordered.map((c) => (
                  <label
                    key={c}
                    className="flex items-center gap-2 rounded px-2 py-1 text-xs cursor-pointer hover:bg-accent-soft"
                    title={c}
                  >
                    <input
                      type="checkbox"
                      className="accent-accent"
                      checked={!hiddenCols.includes(c)}
                      onChange={() =>
                        setHidden(
                          hiddenCols.includes(c)
                            ? hiddenCols.filter((x) => x !== c)
                            : [...hiddenCols, c]
                        )
                      }
                    />
                    <span className="truncate">{prettyHeader(c)}</span>
                  </label>
                ))}
              </div>
            </>
          )}
        </div>
        {toolbarExtra}
      </div>

      {/* what's currently filtered — visible and removable without hunting for the header */}
      {activeFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {activeFilters.map(([col, f]) => (
            <span
              key={col}
              className="flex items-center gap-1 rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-[10px]"
            >
              <button
                onClick={(e) => openFilter(col, e.currentTarget)}
                className="max-w-[16rem] truncate hover:underline"
                title="Edit this filter"
              >
                <span className="font-medium">{prettyHeader(col)}</span>{" "}
                <span className="text-muted">{describeFilter(f)}</span>
              </button>
              <button
                onClick={() => setColFilter(col, null)}
                aria-label={`Remove filter on ${col}`}
                className="text-muted hover:text-foreground"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="overflow-auto rounded-lg border border-border" style={{ maxHeight }}>
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead className="sticky top-0 z-30 bg-surface shadow-sm">
            <tr>
              {shown.map((c, i) => {
                const active = sort?.col === c;
                const filtered = isActive(colFilters[c]);
                return (
                  <th
                    key={c}
                    draggable
                    onDragStart={() => {
                      dragCol.current = c;
                      didDrag.current = true;
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOver(c);
                    }}
                    onDragLeave={() => setDragOver((d) => (d === c ? null : d))}
                    onDrop={() => drop(c)}
                    onDragEnd={() => {
                      dragCol.current = null;
                      setDragOver(null);
                      setTimeout(() => (didDrag.current = false), 0);
                    }}
                    // The raw column name still matters to anyone reading the SQL.
                    title={`${c} · click to sort, drag to reorder`}
                    className={`sticky top-0 z-30 text-left font-medium px-3 py-2 border-b border-border whitespace-nowrap select-none bg-surface ${
                      active ? "text-accent" : "text-muted"
                    } ${dragOver === c ? "bg-accent-soft" : ""}`}
                  >
                    <span className="flex items-center gap-1">
                      <span className="cursor-pointer hover:text-foreground" onClick={() => toggleSort(c)}>
                        {prettyHeader(c)}
                        <span className="ml-1 text-[10px]">
                          {active ? (sort!.dir === "asc" ? "▲" : "▼") : "↕"}
                        </span>
                      </span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          openFilter(c, e.currentTarget);
                        }}
                        aria-label={`Filter ${c}`}
                        title={filtered ? "Filtered — click to change" : "Filter this column"}
                        className={`rounded p-0.5 transition-colors hover:bg-accent-soft ${
                          filtered ? "text-accent" : "text-muted/60 hover:text-foreground"
                        }`}
                      >
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3 4h18l-7 8v6l-4 2v-8z" />
                        </svg>
                      </button>
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {pageRows.map((row, i) => (
              <tr key={start + i} className="group even:bg-background/60 hover:bg-accent-soft/40 transition-colors">
                {shown.map((c, ci) => {
                  const numVal = types[c] === "number" ? asNumber(row[c]) : null;
                  const showBar = types[c] === "number" && colMax[c] > 0 && numVal !== null && numVal > 0;
                  const showBadge = types[c] === "text" && distinctCounts[c] <= 8 && distinctCounts[c] > 1 && typeof row[c] === "string" && row[c].length < 20;
                  return (
                    <td
                      key={c}
                      className={`relative px-3 py-1.5 border-b border-border/60 whitespace-nowrap ${
                        types[c] === "number" ? "text-right tabular-nums font-mono text-[12px]" : "text-left"
                      }`}
                    >
                      {showBar && (
                        <div
                          className="absolute right-0 top-1 bottom-1 bg-accent/15 rounded-l pointer-events-none transition-all duration-300"
                          style={{ width: `${Math.min(100, Math.max(2, (numVal / colMax[c]) * 100))}%` }}
                        />
                      )}
                      <span className="relative z-[1]">
                        {showBadge ? (
                          <span className="inline-block rounded-full bg-accent/10 border border-accent/20 px-2 py-0.5 text-[11px] font-medium text-foreground">
                            {cell(row[c], types[c])}
                          </span>
                        ) : (
                          cell(row[c], types[c])
                        )}
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
            {view.length === 0 && (
              <tr>
                <td colSpan={shown.length} className="px-3 py-6 text-center text-muted">
                  {rows.length ? "No rows match that filter." : "No rows."}
                </td>
              </tr>
            )}
          </tbody>
          {Object.keys(totals).length > 0 && view.length > 0 && (
            <tfoot className="sticky bottom-0 z-30 bg-surface font-semibold shadow-[0_-1px_0_0_var(--border)]">
              <tr>
                {shown.map((c, ci) => (
                  <td
                    key={c}
                    className={`sticky bottom-0 z-30 px-3 py-2 border-t border-border font-semibold whitespace-nowrap bg-surface ${
                      totals[c] !== undefined ? "text-right tabular-nums font-mono text-[12px]" : "text-left text-muted"
                    }`}
                  >
                    {ci === 0 && totals[c] === undefined
                      ? `Total (${view.length})`
                      : totals[c] !== undefined
                        ? totals[c].toLocaleString("en-US", { maximumFractionDigits: 2 })
                        : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* per-column filter — the control matches the column's type */}
      {filterMenu && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setFilterMenu(null)} aria-hidden />
          <div
            className="fixed z-50 w-64 rounded-lg border border-border bg-surface shadow-lg"
            style={{ left: filterMenu.left, top: filterMenu.top }}
          >
            <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-1.5">
              <span className="truncate text-[11px] font-medium" title={filterMenu.col}>
                {prettyHeader(filterMenu.col)}
              </span>
              <button
                onClick={() => setColFilter(filterMenu.col, null)}
                className="shrink-0 text-[10px] text-muted hover:text-foreground transition-colors"
              >
                Clear
              </button>
            </div>

            {menuType === "number" && (
              <div className="space-y-1.5 p-2">
                <select
                  value={(menuFilter?.kind === "number" ? menuFilter.op : ">") as NumOp}
                  onChange={(e) => patch(filterMenu.col, { op: e.target.value as NumOp })}
                  aria-label="Condition"
                  className="w-full rounded-md border border-border bg-background px-2 py-1 text-[11px] outline-none focus:border-accent"
                >
                  {NUM_OPS.map((o) => (
                    <option key={o.op} value={o.op}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {menuFilter?.kind === "number" && menuFilter.op === "between" ? (
                  <div className="flex items-center gap-1.5">
                    {numField(filterMenu.col, "a", range ? String(Math.floor(range.lo)) : "min")}
                    <span className="text-[10px] text-muted">and</span>
                    {numField(filterMenu.col, "b", range ? String(Math.ceil(range.hi)) : "max")}
                  </div>
                ) : (
                  numField(filterMenu.col, "a", "value")
                )}
                {range && (
                  <p className="text-[10px] text-muted tabular-nums">
                    Range {range.lo.toLocaleString("en-US", { maximumFractionDigits: 2 })} –{" "}
                    {range.hi.toLocaleString("en-US", { maximumFractionDigits: 2 })}
                  </p>
                )}
              </div>
            )}

            {menuType === "date" && (
              <div className="space-y-1.5 p-2">
                <select
                  value={(menuFilter?.kind === "date" ? menuFilter.op : "after") as DateOp}
                  onChange={(e) => patch(filterMenu.col, { op: e.target.value as DateOp })}
                  aria-label="Condition"
                  className="w-full rounded-md border border-border bg-background px-2 py-1 text-[11px] outline-none focus:border-accent"
                >
                  {DATE_OPS.map((o) => (
                    <option key={o.op} value={o.op}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {menuFilter?.kind === "date" && menuFilter.op === "between" ? (
                  <div className="flex items-center gap-1.5">
                    {dateField(filterMenu.col, "a")}
                    <span className="text-[10px] text-muted">to</span>
                    {dateField(filterMenu.col, "b")}
                  </div>
                ) : (
                  dateField(filterMenu.col, "a")
                )}
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {DATE_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      onClick={() => {
                        const [a, b] = p.range();
                        setColFilter(filterMenu.col, { kind: "date", op: "between", a, b });
                      }}
                      className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted hover:border-accent hover:text-foreground transition-colors"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {menuType === "text" && (
              <>
                <div className="p-1.5">
                  <input
                    autoFocus
                    value={valueSearch}
                    onChange={(e) => setValueSearch(e.target.value)}
                    placeholder="Search values…"
                    aria-label="Search values"
                    className="w-full rounded-md border border-border bg-background px-2 py-1 text-[11px] outline-none focus:border-accent"
                  />
                </div>
                {topByFreq.length > 0 && !valueSearch.trim() && (
                  <div className="px-2 pb-1.5">
                    <div className="text-[9px] font-semibold text-muted uppercase tracking-wider mb-1">Top by frequency</div>
                    <div className="flex flex-wrap gap-1">
                      {topByFreq.map(([v, n]) => {
                        const on =
                          colFilters[filterMenu.col]?.kind === "values" &&
                          (colFilters[filterMenu.col] as { values: string[] }).values.includes(v);
                        return (
                          <button
                            key={v}
                            onClick={() => toggleValue(filterMenu.col, v)}
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] border transition-colors ${
                              on
                                ? "bg-accent text-white border-accent"
                                : "bg-surface border-border hover:border-accent hover:bg-accent-soft"
                            }`}
                          >
                            <span className="truncate max-w-[100px]">{v === "" ? "—" : cell(v, menuType)}</span>
                            <span className={`text-[9px] ${on ? "text-white/80" : "text-muted"}`}>{n}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                {visibleValues.length > 1 && (
                  <div className="flex items-center justify-between px-2.5 pb-1 text-[10px] border-b border-border/50 mb-1">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => {
                          const cur =
                            colFilters[filterMenu.col]?.kind === "values"
                              ? (colFilters[filterMenu.col] as { values: string[] }).values
                              : [];
                          const merged = new Set([...cur, ...visibleValues.map(([v]) => v)]);
                          setColFilter(filterMenu.col, { kind: "values", values: [...merged] });
                        }}
                        className="text-accent hover:underline font-medium"
                      >
                        Select all{valueSearch.trim() ? ` (${visibleValues.length})` : ""}
                      </button>
                      <span className="text-muted">·</span>
                      <button
                        onClick={() => setColFilter(filterMenu.col, null)}
                        className="text-muted hover:text-foreground"
                      >
                        None
                      </button>
                    </div>
                    <button
                      onClick={() => {
                        const cur =
                          colFilters[filterMenu.col]?.kind === "values"
                            ? new Set((colFilters[filterMenu.col] as { values: string[] }).values)
                            : new Set<string>();
                        const all = visibleValues.map(([v]) => v);
                        const inverted = all.filter((v) => !cur.has(v));
                        if (inverted.length === 0) setColFilter(filterMenu.col, null);
                        else setColFilter(filterMenu.col, { kind: "values", values: inverted });
                      }}
                      className="text-muted hover:text-foreground hover:underline"
                      title="Invert current selection"
                    >
                      Invert ⇄
                    </button>
                  </div>
                )}
                <div className="max-h-52 overflow-y-auto px-1.5 pb-1.5">
                  {visibleValues.slice(0, MAX_VALUES).map(([v, n]) => {
                    const on =
                      colFilters[filterMenu.col]?.kind === "values" &&
                      (colFilters[filterMenu.col] as { values: string[] }).values.includes(v);
                    return (
                      <label
                        key={v}
                        className="flex items-center gap-2 rounded px-1.5 py-1 text-[11px] cursor-pointer hover:bg-accent-soft"
                      >
                        <input
                          type="checkbox"
                          className="accent-accent"
                          checked={on}
                          onChange={() => toggleValue(filterMenu.col, v)}
                        />
                        <span className="min-w-0 flex-1 truncate">{v === "" ? "—" : cell(v, menuType)}</span>
                        <span className="shrink-0 text-[10px] text-muted tabular-nums">{n}</span>
                      </label>
                    );
                  })}
                  {visibleValues.length > MAX_VALUES && (
                    <p className="px-1.5 py-1 text-[10px] text-muted">
                      +{(visibleValues.length - MAX_VALUES).toLocaleString()} more — search to narrow.
                    </p>
                  )}
                  {!visibleValues.length && (
                    <p className="px-1.5 py-2 text-[11px] text-muted">No values.</p>
                  )}
                </div>
              </>
            )}
          </div>
        </>
      )}

      {/* pagination — only when there's more than one page of filtered rows */}
      {view.length > 0 && (
        <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-muted">
          <span className="tabular-nums">
            {start + 1}–{start + pageRows.length} of {view.length.toLocaleString()}
            {view.length !== rows.length ? ` (of ${rows.length.toLocaleString()})` : ""}
          </span>
          <div className="flex items-center gap-1.5">
            <label className="flex items-center gap-1">
              <span className="hidden sm:inline">Rows</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(0);
                }}
                className="rounded-md border border-border bg-background px-1.5 py-0.5 text-[11px] outline-none focus:border-accent"
                aria-label="Rows per page"
              >
                {PAGE_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            {pageCount > 1 && (
              <div className="flex items-center gap-0.5">
                <button
                  onClick={() => goto(0)}
                  disabled={safePage === 0}
                  className="rounded px-1.5 py-0.5 hover:bg-accent-soft disabled:opacity-30 disabled:hover:bg-transparent"
                  title="First page"
                >
                  «
                </button>
                <button
                  onClick={() => goto(safePage - 1)}
                  disabled={safePage === 0}
                  className="rounded px-1.5 py-0.5 hover:bg-accent-soft disabled:opacity-30 disabled:hover:bg-transparent"
                  title="Previous page"
                >
                  ‹
                </button>
                <span className="px-1 tabular-nums">
                  {safePage + 1} / {pageCount}
                </span>
                <button
                  onClick={() => goto(safePage + 1)}
                  disabled={safePage >= pageCount - 1}
                  className="rounded px-1.5 py-0.5 hover:bg-accent-soft disabled:opacity-30 disabled:hover:bg-transparent"
                  title="Next page"
                >
                  ›
                </button>
                <button
                  onClick={() => goto(pageCount - 1)}
                  disabled={safePage >= pageCount - 1}
                  className="rounded px-1.5 py-0.5 hover:bg-accent-soft disabled:opacity-30 disabled:hover:bg-transparent"
                  title="Last page"
                >
                  »
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Relative windows people actually ask for, resolved against today. */
const iso = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return iso(d);
};
const DATE_PRESETS: { label: string; range: () => [string, string] }[] = [
  { label: "Last 30 days", range: () => [daysAgo(30), iso(new Date())] },
  { label: "Last 90 days", range: () => [daysAgo(90), iso(new Date())] },
  { label: "This year", range: () => [`${new Date().getFullYear()}-01-01`, iso(new Date())] },
];
