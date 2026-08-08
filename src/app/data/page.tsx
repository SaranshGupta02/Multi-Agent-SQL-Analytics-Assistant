"use client";

import { useEffect, useState } from "react";
import { SchemaCanvas, type SchemaTableDetail } from "@/components/SchemaCanvas";

type Overview = { tables: number; columns: number; rows: number };

/**
 * Data Explorer — the live database only.
 *
 * The old V2.1 "source vs loaded vs diff" comparison was dropped: it existed to
 * show what the client's dictionary had that we hadn't loaded yet. The full
 * dataset is now in Supabase, so there is nothing to diff against and a stale
 * copy of the old dictionary would only mislead.
 */
export default function DataExplorer() {
  const [schemaSel, setSchemaSel] = useState<SchemaTableDetail | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);

  useEffect(() => {
    fetch("/api/schema")
      .then((r) => r.json())
      .then((d) => {
        if (!d.tables) return;
        type T = { columns: unknown[]; rowCount?: number };
        const tables = d.tables as T[];
        setOverview({
          tables: tables.length,
          columns: tables.reduce((n, t) => n + t.columns.length, 0),
          rows: tables.reduce((n, t) => n + (t.rowCount ?? 0), 0),
        });
      })
      .catch(() => {});
  }, []);

  return (
    <div className="flex flex-1 min-h-0">
      {/* sidebar */}
      <aside className="w-64 shrink-0 border-r border-border bg-surface overflow-y-auto">
        <div className="px-3 py-2.5 border-b border-border">
          <div className="text-sm font-semibold px-1">Schema</div>
          {overview && (
            <div className="text-[11px] text-muted px-1 mt-0.5">
              {overview.tables} tables · {overview.columns} columns ·{" "}
              {overview.rows.toLocaleString()} rows
            </div>
          )}
        </div>

        {schemaSel ? (
          <SchemaDetail detail={schemaSel} onClear={() => setSchemaSel(null)} />
        ) : (
          <div className="px-4 py-3 text-xs text-muted leading-relaxed">
            <div className="rounded-lg border border-accent/30 bg-accent-soft/50 p-3 mb-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-accent mb-1.5">
                How the model fits together
              </div>
              <p className="text-[12px] text-foreground/80 leading-relaxed">
                A rep (Contact), working under a plan (Plan_Header via Contact_Plan), earns a commission
                (Commission) of a certain type (Commission_Type) under a rule (Commission_Rule) triggered
                by their role (Commission_Rule_Trigger) on a deal (Opportunity), which is then paid out as
                one or more payments (Payment) of a certain type/status, minus deductions
                (Commissions_Identifiers / the @-formulas in Application_Metadata).
              </p>
            </div>
            Entity-relationship diagram of the live database.
            <br />
            <br />
            Drag to pan, scroll to zoom, drag a table header to rearrange, and click a table for details.
          </div>
        )}
      </aside>

      {/* content */}
      <section className="flex-1 min-w-0 relative">
        <SchemaCanvas onSelect={setSchemaSel} />
      </section>
    </div>
  );
}

function SchemaDetail({ detail, onClear }: { detail: SchemaTableDetail; onClear: () => void }) {
  const fkCols = new Set(detail.references.map((f) => f.from));
  return (
    <div className="px-4 py-3">
      <button onClick={onClear} className="text-xs text-muted hover:text-foreground mb-2">
        ← All tables
      </button>
      <h2 className="font-mono text-base font-semibold">{detail.name}</h2>
      {(detail.help || detail.description) && (
        <p className="text-[13px] text-foreground/80 mt-2 leading-relaxed">{detail.help || detail.description}</p>
      )}
      <p className="text-[11px] text-muted mt-2">
        {detail.rowCount != null ? `${detail.rowCount.toLocaleString()} rows · ` : ""}
        {detail.columns.length} columns
      </p>

      <SectionLabel>Columns</SectionLabel>
      <ul className="space-y-1.5">
        {detail.columns.map((c) => (
          <li key={c.name} className="text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className={`truncate ${c.pk ? "font-semibold" : fkCols.has(c.name) ? "text-accent" : "text-foreground/80"}`}>
                {c.pk ? "🔑 " : fkCols.has(c.name) ? "↗ " : ""}
                {c.name}
              </span>
              <span className="text-muted shrink-0">{c.type || "TEXT"}</span>
            </div>
            {c.alias && c.alias.toLowerCase() !== c.name.replace(/_/g, " ").toLowerCase() && (
              <div className="text-muted/90 pl-1">“{c.alias}”</div>
            )}
            {c.description && <div className="text-muted/70 pl-1">{c.description}</div>}
          </li>
        ))}
      </ul>

      {detail.references.length > 0 && (
        <>
          <SectionLabel>References (foreign keys)</SectionLabel>
          <ul className="space-y-0.5">
            {detail.references.map((f) => (
              <li key={f.from} className="text-xs">
                <span className="text-accent">{f.from}</span> → {f.table}
                {f.to ? `.${f.to}` : ""}
              </li>
            ))}
          </ul>
        </>
      )}

      {detail.referencedBy.length > 0 && (
        <>
          <SectionLabel>Referenced by</SectionLabel>
          <ul className="space-y-0.5">
            {detail.referencedBy.map((n) => (
              <li key={n} className="font-mono text-xs text-foreground/80">
                {n}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted mt-4 mb-1.5">{children}</div>
  );
}
