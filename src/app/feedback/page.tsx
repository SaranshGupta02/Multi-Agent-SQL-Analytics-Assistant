"use client";

import { useCallback, useEffect, useState } from "react";

// Feedback review — the triage screen.
//
// The list is only half the job. The point of this page is the RIGHT panel: for
// a given rating you see everything that produced the answer (the SQL, the
// resolved scope with the source of each decision, and — for a follow-up — the
// questions it inherited), so "was this really wrong, and which stage failed"
// is answerable without re-running anything.
//
// Root causes are Satvik's Jul 31 triage vocabulary, so the totals map onto how
// we already talk about failures.

type Row = {
  feedback_id: number;
  created_at: string;
  session_id: string;
  turn_id: string;
  tester_name: string | null;
  rating: "up" | "down";
  comment: string | null;
  reason_tags: string[];
  question: string;
  sql: string | null;
  answer: string | null;
  artifact: { kind?: string; title?: string } | null;
  sample_rows: Record<string, unknown>[] | null;
  resolved: { category: string; label: string; source?: string; reason?: string }[] | null;
  clarify_answers: { question: string; answer: string }[] | null;
  columns: string[];
  row_count: number | null;
  had_error: boolean;
  error_text: string | null;
  diagnosis: { kind: string; text: string } | null;
  carried_count: number;
  carried_turn_ids: string[];
  prior_context: { question: string; sql: string; rowCount: number }[] | null;
  tokens_total: number | null;
  cost_usd: string | null;
  elapsed_ms: number | null;
  app_version: string | null;
  dictionary_version: string | null;
  verdict: string | null;
  root_cause: string | null;
  review_note: string | null;
  reviewed_by: string | null;
};

type Stats = {
  totals: { rated: number; up: number; down: number; untriaged: number; pctUp: number | null };
  byWeek: { week: string; rated: number; up: number; pct_up: number | null }[];
  byRootCause: { root_cause: string; downvotes: number; on_followups: number }[];
  byVersion: { app_version: string | null; rated: number; up: number; pct_up: number | null }[];
};

const VERDICTS = [
  { v: "confirmed_wrong", label: "Confirmed wrong" },
  { v: "actually_correct", label: "Actually correct" },
  { v: "partially_correct", label: "Partially correct" },
  { v: "cannot_reproduce", label: "Can't reproduce" },
];

const ROOT_CAUSES = [
  { v: "dictionary", label: "Dictionary", hint: "a business term was missing, wrong, or not applied" },
  { v: "mapper", label: "Mapper", hint: "wrong clarification asked, or a category mis-scoped" },
  { v: "sql_agent", label: "SQL agent", hint: "inputs were right, generated SQL was wrong" },
  { v: "data", label: "Data", hint: "the underlying data is missing or wrong" },
  { v: "carried", label: "Carried context", hint: "the fault came from what the follow-up inherited" },
  { v: "question", label: "Question", hint: "the question itself was ambiguous" },
  { v: "ux", label: "Presentation", hint: "answer was right but shown confusingly" },
  { v: "model", label: "Model", hint: "model capability, not our logic" },
  { v: "other", label: "Other", hint: "" },
];

const fmtDate = (s: string) => new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default function FeedbackReview() {
  const [items, setItems] = useState<Row[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [sel, setSel] = useState<Row | null>(null);
  const [filter, setFilter] = useState<{ rating?: string; state?: string }>({ rating: "down", state: "untriaged" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  // Draft triage for the selected row.
  const [verdict, setVerdict] = useState("");
  const [rootCause, setRootCause] = useState("");
  const [note, setNote] = useState("");
  const [reviewer, setReviewer] = useState("");

  // The spinner is turned on by whatever CAUSED the reload (a filter click, or
  // the initial `useState(true)`) rather than by the effect itself — an effect
  // that sets state synchronously just to show a loader causes a cascading
  // re-render, and React's guidance is to derive that from the event instead.
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let alive = true;
    const qs = new URLSearchParams();
    if (filter.rating) qs.set("rating", filter.rating);
    if (filter.state) qs.set("state", filter.state);
    fetch(`/api/feedback?${qs}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        if (d.error) { setError(d.error); return; }
        setItems(d.items ?? []);
        setStats(d.stats ?? null);
        setError("");
      })
      .catch(() => { if (alive) setError("Could not load feedback."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [filter, reloadKey]);

  const applyFilter = (next: typeof filter) => {
    setLoading(true);
    setFilter(next);
  };

  const select = (r: Row) => {
    setSel(r);
    setVerdict(r.verdict ?? "");
    setRootCause(r.root_cause ?? "");
    setNote(r.review_note ?? "");
    // Prefill the reviewer's name from the tester field they already set, but
    // never clobber something they've typed. Read here rather than in a mount
    // effect so there's no server/client hydration mismatch on the input.
    if (!reviewer) {
      try { setReviewer(localStorage.getItem("oneReport.testerName") ?? ""); } catch { /* ignore */ }
    }
  };

  const saveReview = async () => {
    if (!sel) return;
    setSaving(true);
    try {
      const res = await fetch("/api/feedback/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feedbackId: sel.feedback_id, verdict, rootCause, note, reviewedBy: reviewer }),
      });
      const d = await res.json();
      if (d.error) setError(d.error);
      else { setSel(null); load(); }
    } catch {
      setError("Could not save review.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-1 min-h-0">
      {/* ── list ─────────────────────────────────────────────────────────── */}
      <div className="flex-1 min-w-0 flex flex-col">
        {stats && <StatsBar stats={stats} />}

        <div className="flex items-center gap-2 px-5 py-2 border-b border-border text-xs">
          <Seg label="Down" active={filter.rating === "down"} onClick={() => applyFilter({ ...filter, rating: filter.rating === "down" ? undefined : "down" })} />
          <Seg label="Up" active={filter.rating === "up"} onClick={() => applyFilter({ ...filter, rating: filter.rating === "up" ? undefined : "up" })} />
          <span className="w-px h-4 bg-border mx-1" />
          <Seg label="Untriaged" active={filter.state === "untriaged"} onClick={() => applyFilter({ ...filter, state: filter.state === "untriaged" ? undefined : "untriaged" })} />
          <Seg label="Reviewed" active={filter.state === "reviewed"} onClick={() => applyFilter({ ...filter, state: filter.state === "reviewed" ? undefined : "reviewed" })} />
          <button onClick={load} className="ml-auto text-muted hover:text-foreground transition-colors">Refresh</button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {loading && <p className="p-5 text-sm text-muted">Loading…</p>}
          {error && <p className="p-5 text-sm text-red-600">{error}</p>}
          {!loading && !error && !items.length && (
            <p className="p-5 text-sm text-muted">
              Nothing here yet. Ratings appear as soon as someone uses 👍/👎 in the chat.
            </p>
          )}
          <ul className="divide-y divide-border">
            {items.map((r) => (
              <li key={r.feedback_id}>
                <button
                  onClick={() => select(r)}
                  className={`w-full text-left px-5 py-3 hover:bg-accent-soft/40 transition-colors ${
                    sel?.feedback_id === r.feedback_id ? "bg-accent-soft/60" : ""
                  }`}
                >
                  <div className="flex items-center gap-2 text-[11px] text-muted">
                    <span className={r.rating === "up" ? "text-emerald-600" : "text-red-600"}>
                      {r.rating === "up" ? "▲ up" : "▼ down"}
                    </span>
                    <span>{fmtDate(r.created_at)}</span>
                    {r.tester_name && <span>· {r.tester_name}</span>}
                    {r.carried_count > 0 && (
                      <span className="rounded bg-accent-soft px-1.5 py-px text-accent">
                        follow-up · inherits {r.carried_count}
                      </span>
                    )}
                    {r.root_cause && (
                      <span className="ml-auto rounded bg-background border border-border px-1.5 py-px">{r.root_cause}</span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-foreground line-clamp-2">{r.question}</p>
                  {r.comment && <p className="mt-0.5 text-xs text-muted line-clamp-1">“{r.comment}”</p>}
                  {!!r.reason_tags?.length && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {r.reason_tags.map((t) => (
                        <span key={t} className="rounded-full border border-border px-1.5 py-px text-[10px] text-muted">{t}</span>
                      ))}
                    </div>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* ── detail + triage ──────────────────────────────────────────────── */}
      {sel && (
        <aside className="w-[30rem] shrink-0 border-l border-border bg-surface overflow-y-auto">
          <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-border">
            <div className="min-w-0">
              <p className="text-sm font-semibold">Review</p>
              <p className="text-[11px] text-muted">#{sel.feedback_id} · {fmtDate(sel.created_at)}</p>
            </div>
            <button onClick={() => setSel(null)} className="text-muted hover:text-foreground text-lg leading-none">×</button>
          </div>

          <div className="px-4 py-3 space-y-3 text-xs">
            <Field label="Question"><p className="text-sm text-foreground">{sel.question}</p></Field>

            {/* What the rater actually read. Shown high up, right under the
                question — judging the SQL without this is judging something
                they never saw. */}
            {sel.answer && (
              <Field label={`Answer they saw${sel.artifact?.kind ? ` · shown as ${sel.artifact.kind}` : ""}`}>
                <p className="whitespace-pre-wrap rounded-md border border-border bg-background px-2 py-1.5 leading-relaxed">
                  {sel.answer}
                </p>
              </Field>
            )}

            {!!sel.sample_rows?.length && (
              <Field label={`First ${sel.sample_rows.length} row${sel.sample_rows.length === 1 ? "" : "s"} of ${sel.row_count ?? "?"}`}>
                <div className="overflow-x-auto rounded-md border border-border">
                  <table className="w-full text-[10.5px]">
                    <thead className="bg-background">
                      <tr>
                        {Object.keys(sel.sample_rows[0]).map((k) => (
                          <th key={k} className="px-1.5 py-1 text-left font-medium text-muted whitespace-nowrap">{k}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sel.sample_rows.map((row, i) => (
                        <tr key={i} className="border-t border-border">
                          {Object.keys(sel.sample_rows![0]).map((k) => (
                            <td key={k} className="px-1.5 py-1 whitespace-nowrap">{String(row[k] ?? "—")}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Field>
            )}

            {sel.comment && <Field label="What they said"><p className="italic">“{sel.comment}”</p></Field>}

            {/* The bit that makes a follow-up judgeable at all. */}
            {!!sel.prior_context?.length && (
              <Field label={`Inherited from ${sel.carried_count} earlier answer${sel.carried_count === 1 ? "" : "s"}`}>
                <div className="space-y-1.5">
                  {sel.prior_context.map((p, i) => (
                    <div key={i} className="rounded-md border border-accent/30 bg-accent-soft/30 px-2 py-1.5">
                      <p className="text-foreground">{p.question}</p>
                      <p className="text-[10px] text-muted mt-0.5">{p.rowCount} rows</p>
                    </div>
                  ))}
                </div>
              </Field>
            )}

            {!!sel.resolved?.length && (
              <Field label="Scope it used">
                <ul className="space-y-0.5">
                  {sel.resolved.map((x) => (
                    <li key={x.category} className="flex gap-1.5">
                      <span className="text-muted">{x.category.replace(/_/g, " ")}:</span>
                      <span className="text-foreground">{x.label}</span>
                      {x.source && <span className="text-[10px] text-muted">({x.source})</span>}
                    </li>
                  ))}
                </ul>
              </Field>
            )}

            {!!sel.clarify_answers?.length && (
              <Field label="Clarifications answered">
                <ul className="space-y-0.5">
                  {sel.clarify_answers.map((qa, i) => (
                    <li key={i}><span className="text-muted">{qa.question}</span> → {qa.answer}</li>
                  ))}
                </ul>
              </Field>
            )}

            {sel.sql && (
              <Field label="SQL">
                <pre className="overflow-x-auto rounded-md bg-background border border-border p-2 text-[10.5px] leading-relaxed">{sel.sql}</pre>
              </Field>
            )}

            {sel.diagnosis && <Field label="Diagnosis"><p className="text-amber-700">{sel.diagnosis.text}</p></Field>}
            {sel.had_error && <Field label="Error"><p className="text-red-600">{sel.error_text}</p></Field>}

            <Field label="Run">
              <p className="text-muted">
                {sel.row_count ?? 0} rows
                {sel.tokens_total ? ` · ${sel.tokens_total.toLocaleString()} tokens` : ""}
                {sel.cost_usd ? ` · $${Number(sel.cost_usd).toFixed(3)}` : ""}
                {sel.elapsed_ms ? ` · ${(sel.elapsed_ms / 1000).toFixed(1)}s` : ""}
              </p>
              <p className="text-[10px] text-muted mt-0.5">
                build {sel.app_version ?? "unknown"} · dictionary {sel.dictionary_version?.slice(0, 10) ?? "unknown"}
              </p>
            </Field>
          </div>

          {/* triage */}
          <div className="px-4 py-3 border-t border-border space-y-2.5">
            <p className="text-xs font-semibold">Triage</p>

            <div>
              <p className="text-[11px] text-muted mb-1">Verdict</p>
              <div className="flex flex-wrap gap-1">
                {VERDICTS.map((v) => (
                  <Chip key={v.v} active={verdict === v.v} onClick={() => setVerdict(verdict === v.v ? "" : v.v)}>{v.label}</Chip>
                ))}
              </div>
            </div>

            <div>
              <p className="text-[11px] text-muted mb-1">Root cause — which stage failed</p>
              <div className="flex flex-wrap gap-1">
                {ROOT_CAUSES.map((c) => (
                  <Chip key={c.v} active={rootCause === c.v} onClick={() => setRootCause(rootCause === c.v ? "" : c.v)} title={c.hint}>
                    {c.label}
                  </Chip>
                ))}
              </div>
            </div>

            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              placeholder="What actually went wrong, and what would fix it"
              className="w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-accent"
            />

            <div className="flex items-center gap-2">
              <input
                value={reviewer}
                onChange={(e) => setReviewer(e.target.value)}
                placeholder="your name"
                className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-accent"
              />
              <button
                onClick={saveReview}
                disabled={saving}
                className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40 transition-opacity"
              >
                {saving ? "Saving…" : "Save review"}
              </button>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}

function StatsBar({ stats }: { stats: Stats }) {
  const { totals } = stats;
  return (
    <div className="border-b border-border px-5 py-3">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <Stat label="Rated" value={String(totals.rated)} />
        <Stat label="Thumbs up" value={totals.pctUp === null ? "—" : `${totals.pctUp}%`} tone={totals.pctUp !== null && totals.pctUp >= 80 ? "good" : totals.pctUp !== null && totals.pctUp < 50 ? "bad" : undefined} />
        <Stat label="Down" value={String(totals.down)} />
        <Stat label="Untriaged" value={String(totals.untriaged)} tone={totals.untriaged > 0 ? "warn" : undefined} />

        {!!stats.byRootCause.length && (
          <div className="ml-auto flex items-center gap-1.5 text-[11px]">
            <span className="text-muted">Top causes:</span>
            {stats.byRootCause.slice(0, 4).map((c) => (
              <span key={c.root_cause} className="rounded-full border border-border px-2 py-0.5" title={`${c.on_followups} on follow-ups`}>
                {c.root_cause} {c.downvotes}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" | "warn" }) {
  const color = tone === "good" ? "text-emerald-600" : tone === "bad" ? "text-red-600" : tone === "warn" ? "text-amber-600" : "text-foreground";
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wide text-muted">{label}</p>
      <p className={`text-lg font-semibold leading-tight ${color}`}>{value}</p>
    </div>
  );
}

function Seg({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full border px-2.5 py-1 transition-colors ${
        active ? "border-accent bg-accent-soft text-accent" : "border-border text-muted hover:text-foreground"
      }`}
    >
      {label}
    </button>
  );
}

function Chip({ active, onClick, children, title }: { active: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
        active ? "border-accent bg-accent-soft text-accent" : "border-border text-muted hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wide text-muted mb-0.5">{label}</p>
      {children}
    </div>
  );
}
