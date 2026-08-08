"use client";

import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Chart } from "@/components/Chart";
import { DataTable } from "@/components/DataTable";
import { loadTurns } from "@/components/chat/chat-store";
import { EXPORT_DISCLAIMER, EXPORT_ROW_CAP } from "@/components/chat/export-markdown";
import type { AssistantTurn, Turn } from "@/components/chat/types";

/**
 * Printable view of the saved conversation → "Save as PDF" in the browser
 * dialog. Charts are inline SVG, so they print at full fidelity with no PDF
 * library. Reads the same localStorage the chat persists to.
 */
export default function PrintPage() {
  // null = not read yet, [] = read and empty. Avoids a second "ready" flag.
  const [turns, setTurns] = useState<Turn[] | null>(null);
  // Rendered only after mount — the wall clock differs between the SSR pass and
  // hydration, so putting `new Date()` in the markup causes a hydration mismatch.
  const [exportedAt, setExportedAt] = useState("");

  useEffect(() => {
    // localStorage is client-only, so this must happen after hydration. It's a
    // one-shot read on mount — no cascading-render risk the rule guards against.
    /* eslint-disable react-hooks/set-state-in-effect */
    setTurns(loadTurns());
    setExportedAt(new Date().toLocaleString("en-US"));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  // Open the print dialog once content has painted.
  useEffect(() => {
    if (!turns?.length) return;
    const t = setTimeout(() => window.print(), 400);
    return () => clearTimeout(t);
  }, [turns]);

  return (
    <div className="mx-auto max-w-3xl px-6 py-8 print:px-0 print:py-0">
      <header className="mb-4 border-b border-border pb-2 print:mb-3 print:pb-1.5">
        <h1 className="text-xl font-semibold tracking-tight print:text-base">
          OneReport conversation
        </h1>
        <p className="text-xs text-muted mt-0.5" suppressHydrationWarning>
          {exportedAt ? `Exported ${exportedAt}` : " "}
        </p>
        <button
          onClick={() => window.print()}
          className="print:hidden mt-3 rounded-lg bg-accent px-3 py-1.5 text-sm text-white"
        >
          Print / Save as PDF
        </button>
      </header>

      {turns !== null && turns.length === 0 && (
        <p className="text-sm text-muted">
          Nothing to print — start a conversation first, then come back here.
        </p>
      )}

      <div className="print-flow space-y-6">
        {(turns ?? []).map((t, i) =>
          t.role === "user" ? (
            <h2 key={i} className="text-base font-semibold">
              {t.content}
            </h2>
          ) : (
            <PrintAnswer key={i} turn={t} />
          )
        )}
      </div>

      <footer className="mt-10 border-t border-border pt-3 text-[11px] text-muted">
        {EXPORT_DISCLAIMER}
      </footer>
    </div>
  );
}

function PrintAnswer({ turn }: { turn: AssistantTurn }) {
  const spec = turn.artifact;
  const result = turn.result;
  const isChart = spec && (spec.kind === "bar" || spec.kind === "line" || spec.kind === "pie");

  return (
    <section className="space-y-3">
      {turn.message && (
        <div className="prose-chat text-foreground">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.message}</ReactMarkdown>
        </div>
      )}

      {/* Only a CHART is kept whole — it can't be split meaningfully. A table is
          allowed to flow across pages (its header repeats), because an
          unbreakable block that doesn't fit gets pushed to the next page and
          leaves the previous one blank. */}
      {result && result.rowCount > 0 && (
        <div
          className={`rounded-lg border border-border p-3 ${
            isChart ? "print-keep print-chart" : ""
          }`}
        >
          {spec?.title && <p className="text-sm font-medium mb-2">{spec.title}</p>}
          {isChart && spec.xKey && spec.yKeys.length ? (
            // A chart already summarises every row, so it is never truncated.
            <Chart kind={spec.kind as "bar" | "line" | "pie"} xKey={spec.xKey} yKeys={spec.yKeys} rows={result.rows} />
          ) : (
            <>
              <DataTable
                columns={result.columns}
                rows={result.rows.slice(0, EXPORT_ROW_CAP)}
                maxHeight={10_000}
              />
              {result.rows.length > EXPORT_ROW_CAP && (
                <p className="mt-1.5 text-[11px] text-muted">
                  Showing the first {EXPORT_ROW_CAP} of {result.rows.length.toLocaleString()} rows.
                </p>
              )}
            </>
          )}
        </div>
      )}

      {turn.summary && (
        <div className="prose-chat text-foreground">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.summary}</ReactMarkdown>
        </div>
      )}

      {!!turn.resolved?.length && (
        <div className="print-keep rounded-lg bg-black/[0.03] px-3 py-2">
          <p className="text-[10px] font-medium uppercase tracking-wide text-muted mb-1">
            Filters applied
          </p>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[11px] text-foreground/80">
            {turn.resolved.map((r) => (
              <li key={r.category}>
                <span className="text-muted">{r.category.replace(/_/g, " ")}:</span> {r.label}
                {r.source === "assumed" && <span className="text-amber-700"> (assumed)</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
