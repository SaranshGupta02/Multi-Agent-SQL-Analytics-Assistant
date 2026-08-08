"use client";

import { useEffect, useMemo, useState } from "react";
import type { ClarifyQuestionT, ClarifySelection } from "./types";
import { buildDateRange } from "@/lib/date-range";

// Sentinel option key for "Custom range…" on the time-period dropdown.
const RANGE = "__range__";
type Range = { from?: string; to?: string };

/**
 * Human-in-the-loop confirmation. The assistant works out what it believes each
 * open detail should be, but never answers on those terms until the user agrees.
 *
 * Everything is shown on ONE screen as a single-column form: each field is
 * pre-selected to the recommendation, and the user changes any that are wrong
 * and confirms once. No next/next paging. Why a value is recommended lives
 * behind the small "i" icon next to the label, not a "Recommended" badge —
 * one line per field is the whole point.
 */
const FRIENDLY: Record<string, string> = {
  metric: "Figure to use",
  product: "Product line",
  division: "Sales division",
  employment: "Reps included",
  rep_role: "Rep role",
  stage: "Deal stage",
  location: "Location by",
  payment_status: "Payment status",
  timeframe: "Time period",
  date_column: "Date used",
};

const pretty = (c: string) => FRIENDLY[c] ?? c.replace(/_/g, " ");
const cleanLabel = (l: string) => l.replace(" (auto-selected — recommended)", "");

export function ConfirmCard({
  questions,
  onSubmit,
  disabled = false,
}: {
  questions: ClarifyQuestionT[];
  onSubmit?: (
    selections: Record<string, ClarifySelection>,
    qas: { question: string; answer: string }[]
  ) => void;
  disabled?: boolean;
}) {
  // Start from the recommendation; a question without one starts blank so it
  // reads as a real decision rather than a silent default.
  const initial = useMemo(() => {
    const m: Record<string, string> = {};
    for (const q of questions) {
      if (q.recommendedKey) m[q.category] = q.recommendedKey;
      else if (q.preselect && q.options.length) m[q.category] = q.options[0].key;
    }
    return m;
  }, [questions]);

  const [picked, setPicked] = useState<Record<string, string>>(initial);
  const [ranges, setRanges] = useState<Record<string, Range>>({});
  // Jul 31 call: Ben wanted one numbered column that reads top-to-bottom rather
  // than a 2-column grid, and Khalid's concern was that going single-column
  // would add scrolling. Both are satisfied by putting label, dropdown and
  // reason on ONE row: the always-visible reason line (the main thing making
  // each field tall) moves behind this hover/tap info icon. Only one tooltip
  // open at a time.
  const [openInfo, setOpenInfo] = useState<string | null>(null);

  useEffect(() => {
    if (!openInfo) return;
    const close = () => setOpenInfo(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [openInfo]);

  // A "Custom range…" pick is only ready once it forms a valid date range.
  const ready = questions.every((q) => {
    const v = picked[q.category];
    if (!v) return false;
    if (v === RANGE) return !!buildDateRange(ranges[q.category]?.from, ranges[q.category]?.to);
    return true;
  });

  const submit = () => {
    if (disabled || !ready) return;
    const selections: Record<string, ClarifySelection> = {};
    const qas: { question: string; answer: string }[] = [];
    for (const q of questions) {
      if (picked[q.category] === RANGE) {
        const r = buildDateRange(ranges[q.category]?.from, ranges[q.category]?.to);
        if (!r) continue;
        selections[q.category] = { label: r.label, sql: r.sql };
        qas.push({ question: q.label, answer: r.label });
        continue;
      }
      const opt = q.options.find((o) => o.key === picked[q.category]);
      if (!opt) continue;
      const label = cleanLabel(opt.label);
      selections[q.category] = { label, sql: opt.sql };
      qas.push({ question: q.label, answer: label });
    }
    onSubmit?.(selections, qas);
  };

  useEffect(() => {
    if (disabled || !ready) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        submit();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [disabled, ready, picked, ranges, questions, onSubmit]);

  return (
    <div className="mb-2 w-full rounded-2xl border border-accent/40 bg-surface shadow-lg overflow-hidden">
      <div className="px-4 py-3 border-b border-border">
        <p className="text-[13px] font-semibold text-foreground">
          Before I answer — does this look right?
        </p>
        <p className="text-[11px] text-muted mt-0.5">
          I&apos;ve pre-selected the most likely option for each. Change any that isn&apos;t what you meant, then run.
        </p>
      </div>

      <div className="max-h-[52vh] overflow-y-auto px-4 py-3">
        <div className="grid gap-y-3 grid-cols-1">
          {questions.map((q) => {
            const value = picked[q.category] ?? "";
            const isRec = !!q.recommendedKey && value === q.recommendedKey;
            const missing = !value;
            const isTimeframe = q.category === "timeframe";
            const customOpen = isTimeframe && value === RANGE;
            const range = ranges[q.category] ?? {};
            const rangeInvalid = customOpen && !!range.from && !!range.to && !buildDateRange(range.from, range.to);
            return (
              <div key={q.category} className="min-w-0 relative">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor={`cc-${q.category}`}
                    className="w-32 shrink-0 truncate text-[12px] font-medium text-foreground"
                    title={pretty(q.category)}
                  >
                    {pretty(q.category)}
                  </label>

                  <select
                    id={`cc-${q.category}`}
                    disabled={disabled}
                    value={value}
                    onChange={(e) => setPicked((p) => ({ ...p, [q.category]: e.target.value }))}
                    className={`flex-1 min-w-0 rounded-lg border bg-background px-2.5 py-1.5 text-sm transition-colors ${
                      missing ? "border-amber-400" : "border-border"
                    }`}
                  >
                    {missing && (
                      <option value="" disabled>
                        Select…
                      </option>
                    )}
                    {q.options.map((o) => (
                      <option key={o.key} value={o.key}>
                        {cleanLabel(o.label)}
                      </option>
                    ))}
                    {isTimeframe && <option value={RANGE}>Custom range…</option>}
                  </select>

                  {isRec && q.recommendedReason && (
                    <button
                      type="button"
                      aria-label={`Why ${pretty(q.category)} is recommended`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenInfo((cur) => (cur === q.category ? null : q.category));
                      }}
                      onMouseEnter={() => setOpenInfo(q.category)}
                      className="shrink-0 grid place-items-center w-3.5 h-3.5 rounded-full border border-border text-muted text-[9px] leading-none hover:border-accent hover:text-accent transition-colors"
                    >
                      i
                    </button>
                  )}
                  {missing && <span className="text-[10px] text-amber-700">choose</span>}
                </div>

                {openInfo === q.category && q.recommendedReason && (
                  <div
                    role="tooltip"
                    onClick={(e) => e.stopPropagation()}
                    className="absolute z-10 top-8 left-32 w-56 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-[10.5px] leading-snug text-muted shadow-lg"
                  >
                    {q.recommendedReason}
                  </div>
                )}

                {customOpen && (
                  <div className="mt-1.5 rounded-lg border border-accent/40 bg-accent-soft/40 p-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="date"
                        aria-label="From date"
                        disabled={disabled}
                        value={range.from ?? ""}
                        onChange={(e) =>
                          setRanges((r) => ({ ...r, [q.category]: { ...r[q.category], from: e.target.value } }))
                        }
                        className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-accent"
                      />
                      <span className="shrink-0 text-xs text-muted">to</span>
                      <input
                        type="date"
                        aria-label="To date"
                        disabled={disabled}
                        value={range.to ?? ""}
                        onChange={(e) =>
                          setRanges((r) => ({ ...r, [q.category]: { ...r[q.category], to: e.target.value } }))
                        }
                        className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-accent"
                      />
                    </div>
                    <p className="mt-1 text-[10.5px] leading-snug text-muted">
                      {rangeInvalid
                        ? "The start date must be on or before the end date."
                        : buildDateRange(range.from, range.to)?.label ?? "Pick a start and end date (both inclusive)."}
                    </p>
                  </div>
                )}

                {q.defaultHint && (
                  <p className="mt-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] leading-snug text-amber-900">
                    {q.defaultHint}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-2.5">
        <span className="text-[11px] text-muted">
          {questions.length} detail{questions.length === 1 ? "" : "s"} — change any, then run
        </span>
        <button
          onClick={submit}
          disabled={disabled || !ready}
          className="rounded-lg bg-accent px-4 py-1.5 text-sm font-medium text-white transition-opacity disabled:opacity-40"
        >
          Confirm &amp; run
        </button>
      </div>
    </div>
  );
}
