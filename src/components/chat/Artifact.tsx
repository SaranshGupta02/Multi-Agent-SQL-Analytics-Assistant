"use client";

import { useEffect, useState } from "react";
import { Chart } from "@/components/Chart";
import { DataTable } from "@/components/DataTable";
import { defaultHiddenColumns } from "@/lib/column-filters";
import { AddColumns } from "./AddColumns";
import type { ArtifactKind, ArtifactSpec, ResultPayload } from "./types";

// Dashboard pinning is hidden for now — flip to true to bring the Pin button back.
const SHOW_PIN = false;

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const head = columns.map(csvCell).join(",");
  const body = rows.map((r) => columns.map((c) => csvCell(r[c])).join(",")).join("\n");
  return body ? `${head}\n${body}` : head;
}

function ExportButtons({
  result,
  visibleColumns,
  sql,
}: {
  result: ResultPayload;
  visibleColumns: string[];
  sql?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const csv = () => buildCsv(visibleColumns, result.rows);

  const copy = () => {
    navigator.clipboard?.writeText(csv()).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      },
      () => {}
    );
  };

  const save = (text: string, name: string) => {
    const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  /** Re-runs the same query server-side without the display cap. */
  const downloadAll = async () => {
    if (!sql || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql, columns: visibleColumns, filename: "full-result" }),
      });
      if (!res.ok) throw new Error(await res.text());
      save(await res.text(), "full-result.csv");
    } catch {
      // Fall back to the rows already on screen rather than failing silently.
      save(csv(), "result.csv");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-1">
      <button
        onClick={copy}
        className="rounded-md px-2 py-1 text-xs text-muted hover:text-foreground hover:bg-accent-soft transition-colors"
        title="Copy as CSV"
      >
        {copied ? "Copied ✓" : "Copy"}
      </button>
      <button
        onClick={() => save(csv(), "result.csv")}
        className="rounded-md px-2 py-1 text-xs text-muted hover:text-foreground hover:bg-accent-soft transition-colors"
        title="Download the rows shown"
      >
        CSV
      </button>
      {result.truncated && sql && (
        <button
          onClick={downloadAll}
          disabled={busy}
          className="rounded-md px-2 py-1 text-xs text-accent hover:bg-accent-soft transition-colors disabled:opacity-50"
          title="Re-run the query and download every row"
        >
          {busy ? "Preparing…" : "Download all"}
        </button>
      )}
    </div>
  );
}

function getEffectiveXY(result: ResultPayload, spec?: ArtifactSpec): { xKey: string | null; yKeys: string[] } {
  const multiValCols = result.columns.filter((c) => {
    const vals = new Set(result.rows.map((r) => String(r[c] ?? "").trim()));
    return vals.size > 1;
  });

  if (spec?.xKey && (spec?.yKeys.length ?? 0) > 0 && result.columns.includes(spec.xKey)) {
    let validY = spec!.yKeys.filter((k) => result.columns.includes(k));
    if (validY.length > 1) {
      const primary = validY.filter((k) => !/avg|variance|pct|percent|rank|total|diff/i.test(k));
      if (primary.length > 0) validY = primary;
    }
    let xKey = spec.xKey;
    const isHighCardName = /opportunity|deal_name|customer/i.test(xKey) && new Set(result.rows.map((r) => String(r[xKey] ?? "").trim())).size > 15;
    if ((!multiValCols.includes(xKey) && result.rows.length > 5) || isHighCardName) {
      const betterCat = multiValCols.find((c) => /category|source|territory|division|method|type|product/i.test(c)) || multiValCols.find((c) => !/opportunity|deal_name|customer|id/i.test(c));
      if (betterCat) xKey = betterCat;
    }
    if (validY.length > 0) return { xKey, yKeys: validY };
  }
  if (result.rows.length === 0 || result.rows.length > 500) return { xKey: null, yKeys: [] };
  const numericCols = result.columns.filter((c) => result.rows.some((r) => typeof r[c] === "number"));
  const catCols = result.columns.filter((c) => !numericCols.includes(c) && (multiValCols.includes(c) || result.rows.length <= 1));
  const bestCat = catCols.find((c) => /category|source|territory|division|method|type|product/i.test(c)) || catCols[0] || result.columns.find((c) => !numericCols.includes(c));
  if (bestCat && numericCols.length >= 1) {
    return { xKey: bestCat, yKeys: [numericCols[0]] };
  }
  return { xKey: null, yKeys: [] };
}

/** Chart kinds this result can actually support — decided from the data shape,
 *  not by the model, so switching costs nothing. */
function compatibleKinds(result: ResultPayload, spec?: ArtifactSpec): ArtifactKind[] {
  const kinds: ArtifactKind[] = ["table"];
  const { xKey, yKeys } = getEffectiveXY(result, spec);
  if (xKey && yKeys.length > 0) {
    kinds.push("bar", "line");
    const positive = result.rows.every((r) => Number(r[yKeys[0]]) >= 0);
    if (yKeys.length === 1 && positive && result.rows.length <= 15) kinds.push("pie");
  }
  if (result.rows.length === 1 && yKeys.length > 0) kinds.push("metric");
  return kinds;
}

function fmtMetric(v: unknown): string {
  if (typeof v === "number") {
    const abs = Math.abs(v);
    if (abs >= 1_000_000) return "$" + (v / 1_000_000).toFixed(2) + "M";
    return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  return v === null || v === undefined ? "—" : String(v);
}

export function Artifact({
  spec,
  result,
  working,
  sql,
  onPin,
  pinned = false,
  compact = false,
  onWidenedChange,
}: {
  spec?: ArtifactSpec;
  result: ResultPayload;
  working?: boolean;
  sql?: string;
  onPin?: () => void;
  /** Reflects the dashboard, so the button is a real toggle rather than fire-and-forget. */
  pinned?: boolean;
  /** Denser rendering for the dashboard: shorter chart, tighter padding, and no
   *  outer card (the caller already provides one). */
  compact?: boolean;
  /** Told when columns are added or the add is undone, so the turn can record
   *  what is ACTUALLY on screen. A follow-up inherits the widened query — the
   *  user asking "now break that down" means the table they are looking at,
   *  not the query as first written. */
  onWidenedChange?: (w: { sql: string; columns: string[]; added: string[] } | null) => void;
}) {
  const [override, setOverride] = useState<ArtifactKind | null>(null);
  const [hidden, setHidden] = useState<string[]>(() => defaultHiddenColumns(result.columns));
  const [maximized, setMaximized] = useState(false);
  // Result re-run with extra columns ("+ Add"). Rendering stays local; the turn
  // is told separately (onWidenedChange) so carried context stays accurate.
  const [widened, setWidened] = useState<(ResultPayload & { sql: string; added: string[] }) | null>(null);

  const applyWidened = (w: (ResultPayload & { sql: string; added: string[] }) | null) => {
    setWidened(w);
    onWidenedChange?.(w ? { sql: w.sql, columns: w.columns, added: w.added } : null);
  };

  // Close the enlarged view on Escape.
  useEffect(() => {
    if (!maximized) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMaximized(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [maximized]);

  if (result.rowCount === 0) {
    return <p className="text-sm text-muted">No matching records.</p>;
  }

  if (!spec && working) {
    return (
      <div className="rounded-xl border border-border bg-surface p-3 mt-2 flex items-center justify-center min-h-[150px] text-muted text-sm gap-2">
        <svg className="animate-spin w-4 h-4 text-accent" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.4 0 0 5.4 0 12h4z" />
        </svg>
        Formatting...
      </div>
    );
  }

  // Everything below renders the widened result once columns have been added.
  const data: ResultPayload = widened ?? result;
  const liveSql = widened?.sql ?? sql;
  const kinds = compatibleKinds(data, spec);
  const requestedKind = override || spec?.kind || "table";
  const kind = kinds.includes(requestedKind) ? requestedKind : (kinds.includes("bar") ? "bar" : "table");
  const title = spec?.title;
  const visibleColumns = data.columns.filter((c) => !hidden.includes(c));

  // The result body, parameterised by table height so the inline card and the
  // enlarged (maximized) view can share exactly the same rendering.
  const renderBody = (tableHeight: number): React.ReactNode => {
    const { xKey, yKeys } = getEffectiveXY(data, spec);
    if (kind === "metric" && spec && spec.yKeys.length > 0 && data.rows.length === 1) {
      const row = data.rows[0];
      return (
        <div className="flex flex-wrap gap-3">
          {spec.yKeys.map((k) => (
            <div key={k} className="rounded-xl border border-border bg-surface px-4 py-3 min-w-[140px]">
              <div className="text-2xl font-semibold tracking-tight">{fmtMetric(row[k])}</div>
              <div className="text-xs text-muted mt-0.5">{k}</div>
            </div>
          ))}
        </div>
      );
    }
    if ((kind === "bar" || kind === "line" || kind === "pie") && xKey && yKeys.length) {
      return <Chart kind={kind} xKey={xKey} yKeys={yKeys} rows={data.rows} compact={compact} />;
    }
    return (
      <DataTable
        columns={data.columns}
        rows={data.rows}
        hidden={hidden}
        onHiddenChange={setHidden}
        maxHeight={tableHeight}
        toolbarExtra={
          sql && !compact ? (
            <AddColumns sql={sql} existing={data.columns} onApplied={applyWidened} />
          ) : undefined
        }
      />
    );
  };

  const body = renderBody(compact ? 240 : 360);

  return (
    <div
      className={
        compact ? "" : "rounded-xl border border-border bg-surface p-3 mt-2"
      }
    >
      <div className="flex items-center justify-between mb-2 gap-2">
        {/* In compact mode the caller already shows the title, so the toolbar
            simply right-aligns instead of repeating it. */}
        {compact ? (
          <span />
        ) : (
          <span className="text-sm font-medium truncate">{title || "Result"}</span>
        )}
        <div className="flex items-center gap-1.5 shrink-0">
          {kinds.length > 1 && (
            <div className="flex items-center rounded-md border border-border overflow-hidden">
              {kinds.map((k) => (
                <button
                  key={k}
                  onClick={() => setOverride(k)}
                  className={`px-2 py-0.5 text-[11px] capitalize transition-colors ${
                    k === kind ? "bg-accent text-white" : "text-muted hover:bg-accent-soft"
                  }`}
                  title={`Show as ${k}`}
                >
                  {k}
                </button>
              ))}
            </div>
          )}
          <span className="px-1 text-xs text-muted tabular-nums">
            {data.rowCount} row{data.rowCount === 1 ? "" : "s"}
          </span>
          <span className="h-4 w-px bg-border" aria-hidden />
          {SHOW_PIN && onPin && (
            <button
              onClick={onPin}
              aria-pressed={pinned}
              className={`rounded-md px-2 py-1 text-xs transition-colors ${
                pinned
                  ? "text-accent bg-accent-soft"
                  : "text-muted hover:text-foreground hover:bg-accent-soft"
              }`}
              title={pinned ? "Remove from dashboard" : "Pin this result to the dashboard"}
            >
              {pinned ? "📌 Pinned" : "📌 Pin"}
            </button>
          )}
          <ExportButtons result={data} visibleColumns={visibleColumns} sql={liveSql} />
          <button
            onClick={() => setMaximized(true)}
            className="rounded-md p-1.5 text-muted hover:text-foreground hover:bg-accent-soft transition-colors"
            title="Open in a larger view"
            aria-label="Maximize"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            </svg>
          </button>
        </div>
      </div>

      {data.truncated && (
        <p className="mb-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-snug text-amber-900">
          Showing the first <strong>{data.rowCount.toLocaleString()}</strong> rows — sorting,
          filtering and totals apply to these only.{" "}
          {liveSql ? "Use “Download all” for the complete result." : ""}
        </p>
      )}

      {widened && (
        <p className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-accent/40 bg-accent-soft/40 px-2.5 py-1.5 text-[11px] text-foreground">
          <span>
            Added <strong>{widened.added.join(", ")}</strong> — the query was re-run with{" "}
            {widened.added.length === 1 ? "this column" : "these columns"}.
          </span>
          <button
            onClick={() => applyWidened(null)}
            className="shrink-0 rounded px-1.5 py-0.5 text-muted hover:text-foreground hover:bg-accent-soft transition-colors"
          >
            Undo
          </button>
        </p>
      )}

      {body}

      {/* Enlarged view — same table/chart, more room to read it. */}
      {maximized && (
        <div
          className="fixed inset-0 z-50 flex bg-black/50 p-4 sm:p-8"
          onClick={() => setMaximized(false)}
        >
          <div
            className="mx-auto flex h-full w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <span className="text-sm font-medium truncate">{title || "Result"}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-1 text-xs text-muted tabular-nums">
                  {data.rowCount} row{data.rowCount === 1 ? "" : "s"}
                </span>
                <span className="h-4 w-px bg-border" aria-hidden />
                <ExportButtons result={data} visibleColumns={visibleColumns} sql={liveSql} />
                <button
                  onClick={() => setMaximized(false)}
                  className="rounded-md p-1.5 text-muted hover:text-foreground hover:bg-accent-soft transition-colors"
                  title="Close (Esc)"
                  aria-label="Close"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4">
              {renderBody(typeof window !== "undefined" ? Math.max(400, window.innerHeight - 200) : 600)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
