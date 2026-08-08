"use client";

import { useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Artifact } from "./Artifact";
import { FeedbackButtons } from "./FeedbackButtons";
import type { AssistantTurn, Step } from "./types";

export function AssistantMessage({
  turn,
  isLast = false,
  onFollowUpToggle,
  onRetry,
  onPin,
  pinned,
  onWidenedChange,
  followUpActive,
}: {
  turn: AssistantTurn;
  isLast?: boolean;
  onFollowUpToggle?: () => void;
  onRetry?: () => void;
  onPin?: (turn: AssistantTurn) => void;
  /** Whether this answer is currently on the dashboard. */
  pinned?: boolean;
  /** Records added columns on the turn so a follow-up inherits the widened query. */
  onWidenedChange?: (w: { sql: string; columns: string[]; added: string[] } | null) => void;
  followUpActive?: boolean;
}) {
  const working = !turn.done;
  const hasSteps = (turn.steps?.length ?? 0) > 0;
  // Show the bare "Thinking…" line only before the first step arrives.
  const showStatus = working && !hasSteps && !turn.summary && !turn.message && !turn.error;
  const canRetry = isLast && turn.done && (!!turn.error || !!turn.stopped) && !!onRetry;

  const isDev = process.env.NEXT_PUBLIC_DEV_MODE === "true";

  return (
    <div className="flex gap-3 relative pb-6">
      <div className="grid place-items-center w-7 h-7 rounded-lg bg-accent text-white text-sm shrink-0 mt-0.5">
        {isDev ? "⚡" : <img src="/trinity_solar_logo.jfif" alt="Trinity Solar" className="w-full h-full object-cover rounded-lg" />}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        {showStatus && (
          isDev ? (
            <div className="flex items-center h-7 gap-1.5 mt-0.5" aria-label="Thinking" role="status">
              <span className="thinking-dot w-1.5 h-1.5 rounded-full bg-muted" />
              <span className="thinking-dot w-1.5 h-1.5 rounded-full bg-muted" style={{ animationDelay: "0.15s" }} />
              <span className="thinking-dot w-1.5 h-1.5 rounded-full bg-muted" style={{ animationDelay: "0.3s" }} />
            </div>
          ) : (
            <div className="text-sm ml-1 mt-1.5 mb-3" aria-label="Thinking" role="status">
              <div className="flex items-center gap-2 text-[13px] text-foreground font-medium animate-pulse">
                Thinking
              </div>
            </div>
          )
        )}

        {hasSteps && <ProcessTrail steps={turn.steps!} working={working} isDev={isDev} />}

        {turn.error && (
          <div className="rounded-lg border border-red-200 bg-red-50 text-red-700 text-sm px-3 py-2 prose-chat">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.error}</ReactMarkdown>
          </div>
        )}

        {turn.message && (
          <div className="prose-chat text-foreground">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.message}</ReactMarkdown>
          </div>
        )}

        {/* Resolved ask_user exchanges this turn — collapsed under a dropdown. */}
        {!!turn.askAnswers?.length && <ClarificationsTrail answers={turn.askAnswers} />}

        {turn.result && (
          <Artifact
            spec={turn.artifact}
            result={turn.result}
            working={working}
            sql={turn.sql}
            onPin={turn.done ? () => onPin?.(turn) : undefined}
            pinned={pinned}
            onWidenedChange={onWidenedChange}
          />
        )}

        {turn.diagnosis && <DiagnosisCallout diagnosis={turn.diagnosis} />}

        {turn.summary && (
          <div className="prose-chat text-foreground">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.summary}</ReactMarkdown>
            {working && <span className="cursor-blink">▍</span>}
          </div>
        )}

        {turn.done && !!turn.resolved?.length && isDev && <ResolvedPanel items={turn.resolved} />}

        {/* Rate the answer. Only on real, finished answers — a greeting or a
            refusal has nothing to be right or wrong about. */}
        {turn.done && !turn.stopped && !turn.awaitingClarifyForm && (turn.result || turn.error) && turn.id && (
          <FeedbackButtons turn={turn} />
        )}

        {turn.stopped && <div className="text-xs text-muted italic">Stopped.</div>}

        {canRetry && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium hover:border-accent hover:bg-accent-soft transition-colors"
            >
              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 12a9 9 0 109-9 9 9 0 00-6.4 2.6L3 8" />
                <path d="M3 3v5h5" />
              </svg>
              Retry
            </button>
          </div>
        )}

        {/* Follow-up (+) Button */}
        {isLast && turn.done && !turn.awaitingClarifyForm && onFollowUpToggle && (
          <div className="absolute -bottom-1 left-0 z-10">
            <button
              onClick={onFollowUpToggle}
              className={`group flex items-center rounded-full transition-all duration-300 ease-in-out overflow-hidden shadow-sm h-7 ${
                followUpActive 
                  ? "w-7 border border-accent bg-accent-soft text-accent" 
                  : "w-[92px] border border-transparent text-muted bg-black/5 hover:text-foreground hover:bg-black/10"
              }`}
              title="Follow up on this response"
            >
              <div className="flex items-center justify-center w-[26px] h-[26px] shrink-0">
                <svg viewBox="0 0 24 24" className={`w-4 h-4 transition-transform duration-300 ${followUpActive ? "rotate-45" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 5v14m-7-7h14" />
                </svg>
              </div>
              <span className={`whitespace-nowrap text-[13px] font-medium transition-opacity duration-300 ${followUpActive ? "opacity-0" : "opacity-100"}`}>
                Follow up
              </span>
            </button>
          </div>
        )}

        {turn.usage && turn.usage.totalTokens > 0 && isDev && <UsageBar usage={turn.usage} elapsedMs={turn.elapsedMs} />}
      </div>
    </div>
  );
}

/** The answered clarification questions, collapsed under a dropdown (default
 *  closed) — mirrors the Process trail's minimal, muted style. */
function ClarificationsTrail({ answers }: { answers: NonNullable<AssistantTurn["askAnswers"]> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="text-sm">
      <button
        onClick={() => setOpen((o) => !o)}
        className="group inline-flex items-center gap-2 text-muted hover:text-foreground transition-colors"
      >
        <span className="grid place-items-center w-4 h-4 shrink-0">
          <Check className="w-3.5 h-3.5 text-emerald-600" />
        </span>
        <span className="font-medium">
          Clarifications · {answers.length} answer{answers.length === 1 ? "" : "s"}
        </span>
        <svg
          viewBox="0 0 24 24"
          className={`w-3.5 h-3.5 transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      <div
        className={`grid transition-all duration-300 ease-out ${open ? "grid-rows-[1fr] opacity-100 mt-2" : "grid-rows-[0fr] opacity-0"}`}
      >
        <div className="overflow-hidden">
          <ol className="ml-2 border-l border-border pl-4 space-y-2">
            {answers.map((qa, i) => (
              <li key={i} className="leading-snug">
                <div className="text-foreground/70">
                  <span className="font-semibold text-accent/70">Q:</span> {qa.question}
                </div>
                <div className="text-foreground">
                  <span className="font-semibold text-emerald-600/80">A:</span> {qa.answer}
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

/** Why the result is (or will be) empty — promoted out of the activity trail so
 *  an empty answer is never a dead end. `warn` fires before the query runs. */
function DiagnosisCallout({ diagnosis }: { diagnosis: NonNullable<AssistantTurn["diagnosis"]> }) {
  const isWarn = diagnosis.kind === "warn";
  const tone = isWarn
    ? "border-amber-300 bg-amber-50 text-amber-900"
    : "border-orange-300 bg-orange-50 text-orange-900";
  return (
    <div className={`rounded-xl border px-3.5 py-3 text-sm ${tone}`} role="status">
      <div className="flex items-start gap-2.5">
        <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0 mt-0.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
          <path d="M12 9v4M12 17h.01" />
        </svg>
        <div className="min-w-0">
          <div className="font-semibold">
            {isWarn ? "These filters may not match anything" : "No rows matched — here's why"}
          </div>
          <p className="mt-1 leading-snug">{diagnosis.text}</p>
          <p className="mt-1.5 text-xs opacity-80">
            Try widening that filter, or ask the same question with a different value.
          </p>
        </div>
      </div>
    </div>
  );
}

/** Badge showing where a resolved value came from, so an assumption never
 *  passes for something the user actually said. */
const SOURCE_BADGE: Record<string, { text: string; cls: string }> = {
  question: { text: "from your question", cls: "text-emerald-700 bg-emerald-50 border-emerald-200" },
  config: { text: "your preference", cls: "text-sky-700 bg-sky-50 border-sky-200" },
  asked: { text: "you chose", cls: "text-emerald-700 bg-emerald-50 border-emerald-200" },
  assumed: { text: "assumed", cls: "text-amber-800 bg-amber-50 border-amber-300" },
};

/** "How was this calculated?" — the exact scope behind the answer, in plain
 *  English. Collapsed by default; mirrors the Clarifications trail styling. */
function ResolvedPanel({ items }: { items: NonNullable<AssistantTurn["resolved"]> }) {
  const [open, setOpen] = useState(false);
  const assumedCount = items.filter((i) => i.source === "assumed").length;
  // Plain English rather than the internal category names.
  const FRIENDLY: Record<string, string> = {
    metric: "Figure used",
    product: "Product line",
    division: "Sales division",
    employment: "Reps included",
    rep_role: "Rep role",
    stage: "Deal stage",
    location: "Location by",
    payment_status: "Payment status",
    timeframe: "Time period",
    date_column: "Date used",
    rep_scope: "Records visible",
  };
  const pretty = (c: string) =>
    FRIENDLY[c] ?? c.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
  return (
    <div className="text-sm">
      <button
        onClick={() => setOpen((o) => !o)}
        className="group inline-flex items-center gap-2 text-muted hover:text-foreground transition-colors"
      >
        <span className="grid place-items-center w-4 h-4 shrink-0">
          <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 text-accent" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 16v-4M12 8h.01" />
          </svg>
        </span>
        <span className="font-medium">
          How was this calculated?
          {assumedCount > 0 && (
            <span className="ml-1.5 font-normal text-amber-700">
              · {assumedCount} assumed
            </span>
          )}
        </span>
        <svg
          viewBox="0 0 24 24"
          className={`w-3.5 h-3.5 transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      <div
        className={`grid transition-all duration-300 ease-out ${open ? "grid-rows-[1fr] opacity-100 mt-2" : "grid-rows-[0fr] opacity-0"}`}
      >
        <div className="overflow-hidden">
          <dl className="ml-2 border-l border-border pl-4 space-y-2">
            {items.map((it) => {
              const badge = it.source ? SOURCE_BADGE[it.source] : undefined;
              return (
                <div key={it.category} className="leading-snug">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <dt className="text-muted">{pretty(it.category)}:</dt>
                    <dd className="text-foreground font-medium">{it.label}</dd>
                    {badge && (
                      <span className={`rounded-full border px-1.5 py-px text-[10px] ${badge.cls}`}>
                        {badge.text}
                      </span>
                    )}
                  </div>
                  {it.reason && <p className="text-[11px] text-muted mt-0.5">{it.reason}</p>}
                </div>
              );
            })}
          </dl>
          <p className="ml-2 pl-4 mt-2 text-xs text-muted">
            These are the filters actually applied to the query.
            {assumedCount > 0 && " Anything marked “assumed” was chosen for you — ask again with it stated to change it."}
          </p>
        </div>
      </div>
    </div>
  );
}

function UsageBar({ usage, elapsedMs }: { usage: NonNullable<AssistantTurn["usage"]>; elapsedMs?: number }) {
  const [open, setOpen] = useState(false);
  const cost = usage.costUsd < 0.01 ? `$${usage.costUsd.toFixed(4)}` : `$${usage.costUsd.toFixed(3)}`;
  const secs = elapsedMs != null ? `${(elapsedMs / 1000).toFixed(1)}s` : null;
  return (
    <div className="text-[11px] text-muted">
      <button onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1 hover:text-foreground transition-colors">
        <span className={`transition-transform ${open ? "rotate-90" : ""}`}>▸</span>
        {usage.totalTokens.toLocaleString()} tokens · {cost}{secs ? ` · ⏱ ${secs}` : ""}
      </button>
      {open && (
        <table className="mt-1.5 border-separate border-spacing-x-3">
          <thead>
            <tr className="text-left text-muted/80">
              <th className="font-medium">Agent</th>
              <th className="font-medium text-right">In</th>
              <th className="font-medium text-right">Out</th>
              <th className="font-medium text-right">Cost</th>
            </tr>
          </thead>
          <tbody>
            {usage.perAgent.map((a) => (
              <tr key={a.agent}>
                <td>{a.agent}</td>
                <td className="text-right tabular-nums">{a.input.toLocaleString()}</td>
                <td className="text-right tabular-nums">{a.output.toLocaleString()}</td>
                <td className="text-right tabular-nums">${a.cost.toFixed(4)}</td>
              </tr>
            ))}
            <tr className="font-medium text-foreground/80">
              <td>Total</td>
              <td className="text-right tabular-nums">{usage.totalInput.toLocaleString()}</td>
              <td className="text-right tabular-nums">{usage.totalOutput.toLocaleString()}</td>
              <td className="text-right tabular-nums">{cost}</td>
            </tr>
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Live, collapsible trail of what the agents did — kept deliberately minimal
 *  (muted text lines, no card chrome), like a compact thinking log. */
function ProcessTrail({ steps, working, isDev = true }: { steps: Step[]; working: boolean; isDev?: boolean }) {
  // Default: expanded while working, collapsed once done. `null` means "follow
  // the default"; a click pins it to an explicit value. Avoids setState-in-effect.
  const [pinned, setPinned] = useState<boolean | null>(null);
  const open = pinned ?? working;

  if (!isDev) {
    if (!working || steps.length === 0) return null; // hide completely when done
    const currentStep = steps[steps.length - 1];
    return (
      <div className="text-sm ml-1 mt-1.5 mb-2">
        <div className="flex items-center gap-2 text-[13px] text-foreground font-medium animate-pulse ">
          {currentStep.label}
        </div>
      </div>
    );
  }

  return (
    <div className="text-sm">
      <button
        onClick={() => setPinned(!open)}
        className="group inline-flex items-center gap-2 text-muted hover:text-foreground transition-colors"
      >
        <span className="grid place-items-center w-4 h-4 shrink-0">
          {working ? <Spinner className="w-3.5 h-3.5 text-accent" /> : <Check className="w-3.5 h-3.5 text-emerald-600" />}
        </span>
        <span className="font-medium">
          {working ? "Working…" : `Process · ${steps.length} step${steps.length === 1 ? "" : "s"}`}
        </span>
        <svg
          viewBox="0 0 24 24"
          className={`w-3.5 h-3.5 transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {/* grid-rows 1fr→0fr gives a smooth height transition without measuring. */}
      <div
        className={`grid transition-all duration-300 ease-out ${open ? "grid-rows-[1fr] opacity-100 mt-2" : "grid-rows-[0fr] opacity-0"}`}
      >
        <div className="overflow-hidden">
          <ol className="ml-2 border-l border-border pl-4 space-y-2">
            {steps.map((s, i) => (
              <StepRow key={i} step={s} last={i === steps.length - 1} working={working} />
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

function StepRow({ step, last, working }: { step: Step; last: boolean; working: boolean }) {
  const pending = last && working;
  return (
    <li className="step-in relative">
      {/* small marker sitting on the trail's left rule */}
      <span className="absolute -left-[23px] top-[1px] grid place-items-center w-4 h-4 bg-background">
        {pending ? (
          <Spinner className="w-3 h-3 text-accent" />
        ) : step.ok === false ? (
          <Cross className="w-2.5 h-2.5 text-red-500" />
        ) : (
          <Check className="w-3 h-3 text-emerald-600" />
        )}
      </span>

      <div className="min-w-0 leading-snug">
        <span className="font-medium text-foreground/90">{step.label}</span>
        {step.detail && <span className="text-muted"> — {step.detail}</span>}
      </div>
      {step.sql && <SqlDisclosure sql={step.sql} />}
    </li>
  );
}

/** SQL is never shown inline — it lives behind a small, minimal toggle. */
function SqlDisclosure({ sql }: { sql: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1.5">
      <button
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 text-xs text-muted hover:text-foreground transition-colors"
      >
        <svg
          viewBox="0 0 24 24"
          className={`w-3 h-3 transition-transform ${open ? "rotate-90" : ""}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
        {open ? "Hide query" : "View query"}
      </button>
      {open && <CodeBlock sql={sql} />}
    </div>
  );
}

// --- minimal SQL syntax highlighting (no dependency) ------------------------
const SQL_KW = new Set([
  "select","from","where","group","by","order","having","join","left","right","inner","outer","full",
  "cross","on","using","as","and","or","not","in","is","null","like","between","limit","offset","desc",
  "asc","union","all","with","distinct","case","when","then","else","end","over","partition","exists",
  "into","values","set","true","false","interval",
]);
const SQL_FN = new Set([
  "count","sum","avg","min","max","round","coalesce","date","datetime","strftime","substr","cast",
  "abs","lower","upper","length","replace","ifnull","nullif","julianday","printf","group_concat",
]);
const SQL_COLORS = {
  kw: "#ff9d5c",     // keywords (brand-ish orange)
  fn: "#d2a8ff",     // function names
  str: "#7ee787",    // string literals
  num: "#79c0ff",    // numbers
  punct: "#8b949e",  // operators / punctuation
  ident: "#e6edf3",  // everything else
};

function highlightSql(sql: string): ReactNode[] {
  const re = /('(?:[^']|'')*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)|(\s+)|([^\sA-Za-z0-9_']+)/g;
  const out: ReactNode[] = [];
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(sql)) !== null) {
    const [, str, num, word, ws, punct] = m;
    if (str !== undefined) out.push(<span key={i} style={{ color: SQL_COLORS.str }}>{str}</span>);
    else if (num !== undefined) out.push(<span key={i} style={{ color: SQL_COLORS.num }}>{num}</span>);
    else if (word !== undefined) {
      const lw = word.toLowerCase();
      const followedByParen = sql[re.lastIndex] === "(";
      const color = SQL_KW.has(lw) ? SQL_COLORS.kw : SQL_FN.has(lw) && followedByParen ? SQL_COLORS.fn : SQL_COLORS.ident;
      out.push(
        <span key={i} style={{ color, fontWeight: SQL_KW.has(lw) ? 600 : 400 }}>
          {word}
        </span>
      );
    } else if (ws !== undefined) out.push(<span key={i}>{ws}</span>);
    else out.push(<span key={i} style={{ color: SQL_COLORS.punct }}>{punct}</span>);
    i++;
  }
  return out;
}

function CodeBlock({ sql }: { sql: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(sql).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      },
      () => {}
    );
  };
  return (
    <div className="mt-2 rounded-xl overflow-hidden border border-white/10 bg-[#0d1117] shadow-sm">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-white/10 bg-white/[0.03]">
        <div className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#ff5f56]/80" />
          <span className="w-2.5 h-2.5 rounded-full bg-[#ffbd2e]/80" />
          <span className="w-2.5 h-2.5 rounded-full bg-[#27c93f]/80" />
          <span className="ml-2 text-[10px] uppercase tracking-widest text-white/40 font-mono">SQL</span>
        </div>
        <button
          onClick={copy}
          className="flex items-center gap-1 text-[11px] text-white/45 hover:text-white/90 transition-colors"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-400" /> Copied
            </>
          ) : (
            "Copy"
          )}
        </button>
      </div>
      <pre className="max-h-72 overflow-auto px-4 py-3 text-[12.5px] leading-relaxed font-mono whitespace-pre-wrap break-words">
        <code>{highlightSql(sql)}</code>
      </pre>
    </div>
  );
}

function Check({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 13l4 4L19 7" />
    </svg>
  );
}

function Cross({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

function Spinner({ className = "w-4 h-4 text-accent" }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.4 0 0 5.4 0 12h4z" />
    </svg>
  );
}
