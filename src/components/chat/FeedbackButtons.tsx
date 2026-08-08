"use client";

import { useState } from "react";
import type { AssistantTurn } from "./types";
import { getSessionId, getTesterName, setTesterName } from "./chat-store";

/** Quick-pick reasons for a 👎. Optional — one click to rate is the point, and
 *  requiring a reason suppresses ratings. A bare thumbs-down still arrives with
 *  the SQL, the resolved scope and the carried chain, which is enough to
 *  diagnose most of what goes wrong. */
const DOWN_REASONS = [
  "Wrong numbers",
  "Wrong filter",
  "Missing rows",
  "Wrong columns",
  "Confusing",
];

const UP_REASONS = [
  "Spot on",
  "Helpful chart",
  "Good summary",
  "Great formatting",
  "Fast",
];

export function FeedbackButtons({ turn }: { turn: AssistantTurn }) {
  const [rating, setRating] = useState<"up" | "down" | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [comment, setComment] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [sent, setSent] = useState(false);

  /** Fire-and-forget. The chat must never wait on, or fail because of, a
   *  rating — so this is not awaited and never surfaces an error. */
  const post = (r: "up" | "down", extra?: { comment?: string; tags?: string[] }) => {
    const usage = turn.usage;
    void fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: getSessionId(),
        turnId: turn.id,
        turnIndex: turn.seq,
        testerName: getTesterName() || undefined,
        rating: r,
        comment: extra?.comment,
        reasonTags: extra?.tags,
        question: turn.question ?? "",
        sql: turn.widened?.sql ?? turn.sql,
        // What the user actually read and judged. Without it a reviewer is
        // assessing SQL the rater never saw — and "wrong numbers" or
        // "confusing" is usually about the prose, not the query.
        answer: turn.summary || turn.message,
        artifact: turn.artifact ?? null,
        // A few rows so "the numbers are wrong" can be checked against the
        // numbers. Trimmed again server-side.
        sampleRows: turn.result?.rows?.slice(0, 5) ?? [],
        resolved: turn.resolved ?? null,
        clarifyAnswers: turn.askAnswers ?? null,
        columns: turn.widened?.columns ?? turn.result?.columns ?? [],
        rowCount: turn.result?.rowCount,
        hadError: !!turn.error,
        errorText: turn.error,
        diagnosis: turn.diagnosis ?? null,
        // The chain this answer inherited — without it a follow-up's rating
        // can't be judged, because "show that per opportunity" means nothing
        // on its own.
        carriedFrom: turn.carriedFrom ?? [],
        tokensTotal: usage?.totalTokens,
        costUsd: usage?.costUsd,
        elapsedMs: turn.elapsedMs,
      }),
    }).catch(() => {
      /* a lost rating is not worth interrupting anyone for */
    });
  };

  const rate = (r: "up" | "down") => {
    if (rating === r) return;
    setRating(r);
    // Send immediately so the rating survives even if they never elaborate;
    post(r);
    setExpanded(true);
    setSent(false);
    setTags([]);
    setComment("");
  };

  const submitDetail = () => {
    if (!comment.trim() && !tags.length) {
      setExpanded(false);
      setSent(true);
      return;
    }
    // Update the same turn with additional reasoning
    post(rating as "up" | "down", { comment: comment.trim() || undefined, tags });
    setSent(true);
    setExpanded(false);
  };

  const toggleTag = (t: string) =>
    setTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));

  return (
    <div className="relative inline-block mt-1.5">
      <div className="flex items-center gap-1 relative z-10">
        <button
          onClick={() => rate("up")}
          aria-label="Good answer"
          aria-pressed={rating === "up"}
          className={`grid place-items-center w-6 h-6 rounded-md transition-colors ${
            rating === "up" ? "text-accent bg-accent-soft" : "text-muted hover:text-foreground hover:bg-accent-soft/50"
          }`}
        >
          <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M7 10v12" />
            <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
          </svg>
        </button>
        <button
          onClick={() => rate("down")}
          aria-label="Bad answer"
          aria-pressed={rating === "down"}
          className={`grid place-items-center w-6 h-6 rounded-md transition-colors ${
            rating === "down" ? "text-red-600 bg-red-50" : "text-muted hover:text-foreground hover:bg-accent-soft/50"
          }`}
        >
          <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M17 14V2" />
            <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" />
          </svg>
        </button>
        {sent && <span className="ml-1 text-[11px] text-muted">Thanks — noted.</span>}
      </div>

      <div
        className={`absolute z-40 bottom-full mb-2 left-0 w-72 rounded-xl border border-border bg-surface p-3 shadow-xl transition-all duration-200 ease-out origin-bottom-left ${
          expanded
            ? "opacity-100 scale-100 pointer-events-auto"
            : "opacity-0 scale-95 pointer-events-none"
        }`}
        aria-hidden={!expanded}
      >
        <p className="text-[11px] font-medium text-foreground mb-1.5">
          {rating === "up" ? "What did you like?" : "What went wrong?"}
        </p>
        <div className="flex flex-wrap gap-1">
          {(rating === "up" ? UP_REASONS : DOWN_REASONS).map((r) => (
            <button
              key={r}
              tabIndex={expanded ? 0 : -1}
              onClick={() => toggleTag(r)}
              className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                tags.includes(r)
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-border text-muted hover:border-accent hover:text-foreground"
              }`}
            >
              {r}
            </button>
          ))}
        </div>
        <textarea
          value={comment}
          tabIndex={expanded ? 0 : -1}
          onChange={(e) => setComment(e.target.value)}
          placeholder="Add detail (optional)"
          rows={2}
          className="mt-2 w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-accent"
        />
        <div className="mt-1.5 flex items-center justify-end gap-2">
          <button
            tabIndex={expanded ? 0 : -1}
            onClick={() => { setExpanded(false); setSent(true); }}
            className="text-[11px] text-muted hover:text-foreground transition-colors"
          >
            Skip
          </button>
          <button
            tabIndex={expanded ? 0 : -1}
            onClick={submitDetail}
            className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 transition-opacity"
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}

/** One-time "who's testing?" field, so the daily-log entries are attributable
 *  before SSO exists. Shown only until a name is set. */
export function TesterPrompt() {
  const [name, setName] = useState("");
  const [done, setDone] = useState(() => !!getTesterName());
  
  if (done) return null;
  
  return (
    <div className="mb-6 flex flex-col items-center justify-center p-6 rounded-3xl border border-border/60 bg-surface/80 backdrop-blur-xl shadow-2xl w-full max-w-sm mx-auto transition-all animate-in fade-in zoom-in-95">
      <div className="w-12 h-12 rounded-full bg-accent-soft text-accent flex items-center justify-center mb-3">
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
          <circle cx="12" cy="7" r="4" />
        </svg>
      </div>
      <h3 className="text-[15px] font-semibold text-foreground mb-1">Who's testing today?</h3>
      <p className="text-xs text-muted text-center mb-5 max-w-[240px]">
        To help us track feedback and improve the system, please enter your name.
      </p>
      <div className="relative w-full">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && name.trim()) {
              setTesterName(name.trim());
              setDone(true);
            }
          }}
          placeholder="Enter your name"
          className="w-full rounded-2xl border border-border bg-background px-4 py-3 pr-12 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent-soft transition-all placeholder:text-muted/60 shadow-inner"
          autoFocus
        />
        <button
          onClick={() => { if (name.trim()) { setTesterName(name.trim()); setDone(true); } }}
          disabled={!name.trim()}
          className="absolute right-1.5 top-1.5 bottom-1.5 aspect-square flex items-center justify-center rounded-xl bg-accent text-white hover:bg-accent/90 transition-all disabled:opacity-40 disabled:hover:bg-accent"
          aria-label="Save name"
        >
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12h14m-7-7 7 7-7 7" />
          </svg>
        </button>
      </div>
    </div>
  );
}
