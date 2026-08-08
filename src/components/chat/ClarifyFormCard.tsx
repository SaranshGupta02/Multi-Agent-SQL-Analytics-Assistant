"use client";

import { useEffect, useMemo, useState } from "react";
import type { ClarifyQuestionT, ClarifySelection } from "./types";
import { buildDateRange } from "@/lib/date-range";

type Range = { from?: string; to?: string };

// One-screen clarification: EVERY question is shown at once, each pre-answered
// with its recommendation and reason. The user confirms all in one click, or
// hits "Change" on a single row to pick a different option — no next/next flow.
export function ClarifyFormCard({
  round,
  questions,
  onSubmit,
  disabled = false,
}: {
  round: number;
  questions: ClarifyQuestionT[];
  onSubmit?: (selections: Record<string, ClarifySelection>, qas: { question: string; answer: string }[]) => void;
  disabled?: boolean;
}) {
  // The starting choice per question: its recommendation if any, else the
  // preselected first option (Round-2 auto-derived date), else nothing.
  const initial = useMemo(() => {
    const m: Record<string, string> = {};
    for (const q of questions) {
      if (q.recommendedKey && q.options.some((o) => o.key === q.recommendedKey)) m[q.category] = q.recommendedKey;
      else if (q.preselect && q.options.length) m[q.category] = q.options[0].key;
    }
    return m;
  }, [questions]);

  const [picked, setPicked] = useState<Record<string, string>>(initial);
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [ranges, setRanges] = useState<Record<string, Range>>({});
  // Rows the user is actively editing. A question with no recommendation starts
  // open so it can't be missed.
  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    const m: Record<string, boolean> = {};
    for (const q of questions) if (!initial[q.category]) m[q.category] = true;
    return m;
  });

  /** The effective key for a question (may be "range"/"custom"). */
  const keyOf = (q: ClarifyQuestionT) => picked[q.category] ?? initial[q.category];

  /** Is this question resolved enough to submit? */
  const answered = (q: ClarifyQuestionT) => {
    const k = keyOf(q);
    if (!k) return false;
    if (k === "range") return !!buildDateRange(ranges[q.category]?.from, ranges[q.category]?.to);
    if (k === "custom") return !!(custom[q.category] ?? "").trim();
    return true;
  };

  const allAnswered = questions.every(answered);

  /** Human-readable current answer, for the collapsed summary. */
  const answerLabel = (q: ClarifyQuestionT): string => {
    const k = keyOf(q);
    if (k === "range") return buildDateRange(ranges[q.category]?.from, ranges[q.category]?.to)?.label ?? "Custom range…";
    if (k === "custom") return (custom[q.category] ?? "").trim() || "Your own answer…";
    const opt = q.options.find((o) => o.key === k);
    return opt ? opt.label.replace(" (auto-selected — recommended)", "") : "Not set";
  };

  const doSubmit = () => {
    if (disabled || !allAnswered) return;
    const selections: Record<string, ClarifySelection> = {};
    const qas: { question: string; answer: string }[] = [];
    for (const q of questions) {
      const k = keyOf(q);
      if (!k) continue;
      if (k === "range") {
        const r = buildDateRange(ranges[q.category]?.from, ranges[q.category]?.to);
        if (!r) continue;
        selections[q.category] = { label: r.label, sql: r.sql };
        qas.push({ question: q.label, answer: r.label });
      } else if (k === "custom") {
        const t = (custom[q.category] ?? "").trim();
        selections[q.category] = { label: t, sql: t };
        qas.push({ question: q.label, answer: t });
      } else {
        const opt = q.options.find((o) => o.key === k);
        if (!opt) continue;
        const label = opt.label.replace(" (auto-selected — recommended)", "");
        selections[q.category] = { label, sql: opt.sql };
        qas.push({ question: q.label, answer: label });
      }
    }
    onSubmit?.(selections, qas);
  };

  useEffect(() => {
    if (disabled || !allAnswered) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        doSubmit();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [disabled, allAnswered, picked, custom, ranges, questions, onSubmit]);

  /** Pick a plain option and collapse the row. */
  const choose = (q: ClarifyQuestionT, key: string) => {
    if (disabled) return;
    setPicked((p) => ({ ...p, [q.category]: key }));
    setOpen((o) => ({ ...o, [q.category]: false }));
  };

  return (
    <div className="rounded-2xl border border-border bg-surface overflow-hidden mb-2.5 shadow-[0_14px_44px_-14px_rgba(20,32,43,0.28)]">
      <div className="px-4 py-3 bg-background border-b border-border">
        <p className="text-[13px] font-semibold leading-snug text-foreground">
          {round === 2 ? "Confirm the dates" : "Confirm these before I run"}
        </p>
        <p className="text-[11px] text-muted mt-0.5">
          {questions.length} to review — I&apos;ve pre-selected the recommended answer for each.
        </p>
      </div>

      <div className="max-h-[56vh] overflow-y-auto divide-y divide-border [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:bg-border [&::-webkit-scrollbar-thumb]:rounded-full">
        {questions.map((q) => {
          const isOpen = !!open[q.category];
          const isRec = keyOf(q) === q.recommendedKey && !!q.recommendedKey;
          const missing = !answered(q);
          return (
            <div key={q.category} className={`px-4 py-3 ${missing ? "bg-amber-50/40" : ""}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[12px] text-muted leading-snug">{q.label}</p>
                  <p className="text-[13px] font-medium text-foreground mt-0.5">
                    {answerLabel(q)}
                    {isRec && (
                      <span className="ml-2 align-middle rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">
                        Recommended
                      </span>
                    )}
                    {missing && <span className="ml-2 text-[11px] text-amber-700">please choose</span>}
                  </p>
                  {!isOpen && isRec && q.recommendedReason && (
                    <p className="text-[11px] text-muted mt-0.5">{q.recommendedReason}</p>
                  )}
                </div>
                {!isOpen && (
                  <button
                    onClick={() => setOpen((o) => ({ ...o, [q.category]: true }))}
                    disabled={disabled}
                    className="shrink-0 text-[12px] font-medium text-accent hover:underline disabled:opacity-50"
                  >
                    Change
                  </button>
                )}
              </div>

              {isOpen && (
                <div className="mt-2.5">
                  {q.defaultHint && (
                    <p className="mb-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-snug text-amber-900">
                      {q.defaultHint}
                    </p>
                  )}
                  <div className="space-y-1">
                    {q.options.map((opt) => {
                      const sel = keyOf(q) === opt.key;
                      return (
                        <button
                          key={opt.key}
                          disabled={disabled}
                          onClick={() => choose(q, opt.key)}
                          className={`w-full flex items-center gap-3 px-3 py-2 text-left rounded-lg border transition-colors disabled:opacity-50 ${
                            sel ? "border-accent bg-accent-soft" : "border-transparent hover:border-border hover:bg-accent-soft/50"
                          }`}
                        >
                          <span className={`shrink-0 grid place-items-center w-4 h-4 rounded-full border ${sel ? "border-accent" : "border-border"}`}>
                            {sel && <span className="w-2 h-2 rounded-full bg-accent" />}
                          </span>
                          <span className="flex-1 min-w-0 text-sm text-foreground">{opt.label}</span>
                          {opt.key === q.recommendedKey && (
                            <span className="shrink-0 text-[10px] font-medium text-accent">Recommended</span>
                          )}
                        </button>
                      );
                    })}

                    {q.category === "timeframe" ? (
                      <div className={`rounded-lg border px-3 py-2.5 transition-colors ${keyOf(q) === "range" ? "border-accent bg-accent-soft" : "border-transparent hover:border-border"}`}>
                        <div className="flex items-center gap-3 mb-2">
                          <span className={`shrink-0 grid place-items-center w-4 h-4 rounded-full border ${keyOf(q) === "range" ? "border-accent" : "border-border"}`}>
                            {keyOf(q) === "range" && <span className="w-2 h-2 rounded-full bg-accent" />}
                          </span>
                          <span className="text-sm text-foreground">Custom range…</span>
                        </div>
                        <div className="ml-7 flex flex-wrap items-center gap-2">
                          <input
                            type="date"
                            aria-label="From date"
                            disabled={disabled}
                            value={ranges[q.category]?.from ?? ""}
                            onChange={(e) => setRanges((r) => ({ ...r, [q.category]: { ...r[q.category], from: e.target.value } }))}
                            className="rounded-md border border-border bg-background px-2 py-1 text-sm disabled:opacity-50"
                          />
                          <span className="text-xs text-muted">to</span>
                          <input
                            type="date"
                            aria-label="To date"
                            disabled={disabled}
                            value={ranges[q.category]?.to ?? ""}
                            onChange={(e) => setRanges((r) => ({ ...r, [q.category]: { ...r[q.category], to: e.target.value } }))}
                            className="rounded-md border border-border bg-background px-2 py-1 text-sm disabled:opacity-50"
                          />
                          <button
                            disabled={disabled || !buildDateRange(ranges[q.category]?.from, ranges[q.category]?.to)}
                            onClick={() => choose(q, "range")}
                            className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40 transition-opacity"
                          >
                            Use this range
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className={`flex items-center gap-3 px-3 py-2 rounded-lg border transition-colors ${keyOf(q) === "custom" ? "border-accent bg-accent-soft" : "border-transparent focus-within:border-border"}`}>
                        <span className={`shrink-0 grid place-items-center w-4 h-4 rounded-full border ${keyOf(q) === "custom" ? "border-accent" : "border-border"}`}>
                          {keyOf(q) === "custom" && <span className="w-2 h-2 rounded-full bg-accent" />}
                        </span>
                        <input
                          value={custom[q.category] ?? ""}
                          disabled={disabled}
                          onFocus={() => setPicked((p) => ({ ...p, [q.category]: "custom" }))}
                          onChange={(e) => {
                            setCustom((c) => ({ ...c, [q.category]: e.target.value }));
                            setPicked((p) => ({ ...p, [q.category]: "custom" }));
                          }}
                          placeholder="Type your own answer"
                          className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted outline-none disabled:opacity-50"
                        />
                        {keyOf(q) === "custom" && (custom[q.category] ?? "").trim() && (
                          <button
                            onClick={() => setOpen((o) => ({ ...o, [q.category]: false }))}
                            className="shrink-0 text-[11px] font-medium text-accent hover:underline"
                          >
                            Done
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="px-4 py-3 border-t border-border bg-background">
        <button
          onClick={doSubmit}
          disabled={disabled || !allAnswered}
          className="w-full rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-40 transition-opacity"
        >
          {allAnswered ? "Accept all & run" : "Choose the highlighted item to continue"}
        </button>
      </div>
    </div>
  );
}
