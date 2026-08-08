"use client";

import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { AssistantMessage } from "./AssistantMessage";
import { ClarifyFormCard } from "./ClarifyFormCard";
import { ConfirmCard } from "./ConfirmCard";
import { ConfigPanel } from "./ConfigPanel";
import {
  loadConfig, saveConfig, countDefaults, activeDefaults, ASK_KEY,
  type ClarifyConfig,
} from "./config-store";
import { loadTurns, saveTurns, clearTurns, getSessionId, resetSessionId, newId } from "./chat-store";
import { downloadMarkdown } from "./export-markdown";
import { addPin, isPinned, removePinByCard, pinKey, loadPins } from "./pin-store";
import { WorkflowButton } from "./WorkflowDiagram";
import { TesterPrompt } from "./FeedbackButtons";
import type { AssistantTurn, ClarifySelection, StreamEvent, Turn, TurnContext } from "./types";

const SUGGESTIONS = [
  "Show me the top 10 reps by gross commission earned over the last 12 months, alongside their total deductions and net take-home.",
  "Which lead sources generated the highest average commission per deal in 2025?",
  "What is the average chargeback rate as a percentage of gross commission per rep last year?",
  "give me top 5 reps as per sales",
];

function applyEvent(turn: AssistantTurn, ev: StreamEvent): AssistantTurn {
  switch (ev.type) {
    case "status":
      return { ...turn, status: ev.label };
    case "step": {
      const existing = turn.steps ?? [];
      const idx = existing.findIndex((s) => s.stage === ev.stage);
      const newStep = { stage: ev.stage, label: ev.label, detail: ev.detail, ok: ev.ok, sql: ev.sql };
      if (idx >= 0) {
        return {
          ...turn,
          steps: [...existing.slice(0, idx), newStep, ...existing.slice(idx + 1)],
        };
      }
      return {
        ...turn,
        steps: [...existing, newStep],
      };
    }
    case "decision":
      return { ...turn, decision: ev.decision };
    case "resolved":
      return { ...turn, resolved: ev.items };
    case "diagnosis":
      // A post-run "zero" verdict supersedes a pre-run "warn".
      if (turn.diagnosis?.kind === "zero" && ev.kind === "warn") return turn;
      return { ...turn, diagnosis: { kind: ev.kind, text: ev.text } };
    case "sql":
      return { ...turn, sql: ev.sql, explanation: ev.explanation };
    case "result":
      return {
        ...turn,
        result: {
          columns: ev.columns,
          rows: ev.rows,
          rowCount: ev.rowCount,
          truncated: ev.truncated,
        },
      };
    case "artifact":
      return { ...turn, artifact: ev.spec };
    case "token":
      return { ...turn, summary: turn.summary + ev.text };
    case "message":
      return { ...turn, message: ev.text };
    case "clarifyForm":
      return {
        ...turn,
        awaitingClarifyForm: true,
        clarifyRound: ev.round,
        clarifyQuestions: ev.questions,
        clarifyConfirming: ev.confirming,
        clarifyDecided: ev.decided,
      };
    case "usage":
      return { ...turn, usage: ev.summary, elapsedMs: ev.elapsedMs };
    case "error":
      return { ...turn, error: ev.text };
    case "done":
      return { ...turn, done: true, status: undefined };
  }
}

/** How many earlier turns a follow-up inherits. Three keeps the carried block
 *  around 1.5-3k tokens — a few percent of a turn — while covering the way
 *  people actually work (ask, look, refine, refine). */
const MAX_PRIOR_TURNS = 3;

/**
 * The last few COMPLETED question/answer pairs, reduced to what a follow-up
 * needs: the question, the answers that were settled, the SQL, the column names
 * on screen, the row count and the prose answer.
 *
 * Never any row data. `widened` is preferred over the original SQL/columns so
 * the follow-up inherits what the user is actually looking at after they added
 * columns, not the query as first written.
 */
function buildPriorTurns(turns: Turn[]): TurnContext[] {
  const out: TurnContext[] = [];
  for (let i = 0; i < turns.length - 1; i++) {
    const u = turns[i];
    const a = turns[i + 1];
    if (u.role !== "user" || a.role !== "assistant") continue;
    // Only finished answers that actually produced a query are worth carrying.
    if (!a.done || a.error || a.awaitingClarifyForm || !a.sql) continue;
    out.push({
      id: a.id,
      question: u.content,
      // Labels only — the server rebuilds each fragment from the catalog, so a
      // resolution's SQL is never something the browser chose.
      resolutions: Object.fromEntries(
        (a.resolved ?? []).filter((r) => r.label).map((r) => [r.category, { label: r.label }])
      ),
      sql: a.widened?.sql ?? a.sql,
      columns: a.widened?.columns ?? a.result?.columns ?? [],
      rowCount: a.result?.rowCount ?? 0,
      summary: a.summary || a.message || "",
    });
  }
  return out.slice(-MAX_PRIOR_TURNS);
}

// Last few (≈3) exchanges as plain question/answer text — no SQL, steps, or rows.
function buildHistory(turns: Turn[]): { role: "user" | "assistant"; content: string }[] {
  return turns
    .map((t) =>
      t.role === "user"
        ? { role: "user" as const, content: t.content }
        : {
            role: "assistant" as const,
            content: t.summary || t.message || "",
          }
    )
    .filter((m) => m.content)
    .slice(-6);
}

export function ChatClient() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  // H4: "Explore more" / "Start a new query", shown after each answer so
  // whether the next question builds on this one is an explicit choice, not a
  // silent default. "carry" is the default when the user just types without
  // clicking either — that preserves the tested auto-carry behaviour (the
  // PPA-bonus follow-up). "fresh" applies to ONE upcoming question only; it
  // resets to "carry" once that question is sent.
  const [carryMode, setCarryMode] = useState<"carry" | "fresh">("fresh");
  // Tracks whether the user made an explicit choice between carrying or starting fresh for the
  // UPCOMING question.
  const [carryChosen, setCarryChosen] = useState(false);
  // Groups every answer in this chat, so a follow-up's feedback can be tied to
  // the turns it inherited. Read on mount (localStorage is client-only).
  const [sessionId, setSessionId] = useState("");
  const [busy, setBusy] = useState(false);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const [config, setConfig] = useState<ClarifyConfig>({});
  const [showConfig, setShowConfig] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [pinnedKeys, setPinnedKeys] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Restore saved defaults + conversation once on mount. This has to run after
  // hydration (localStorage is client-only), so it can't be lazy useState.
  const hydrated = useRef(false);
  useEffect(() => {
    setConfig(loadConfig());
    const saved = loadTurns();
    if (saved.length) setTurns(saved);
    setPinnedKeys(loadPins().map(pinKey));
    setSessionId(getSessionId());
    hydrated.current = true;
  }, []);

  // Persist the conversation once a turn settles. Skipped while streaming so we
  // don't rewrite storage on every token.
  useEffect(() => {
    if (!hydrated.current || busy) return;
    saveTurns(turns);
  }, [turns, busy]);

  const handleScroll = () => {
    if (!scrollRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    setShowScrollButton(scrollHeight - scrollTop - clientHeight > 100);
  };

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [turns]);

  // Updates whichever assistant turn is currently last (the one being streamed).
  const updateLast = useCallback((fn: (t: AssistantTurn) => AssistantTurn) => {
    setTurns((prev) => {
      const next = [...prev];
      const last = next[next.length - 1];
      if (last && last.role === "assistant") next[next.length - 1] = fn(last);
      return next;
    });
  }, []);

  // Runs the request for the current last (assistant placeholder) turn.
  // `clarifySelections` carries all accumulated batched-form answers.
  const runRequest = useCallback(
    async (
      message: string,
      history: { role: "user" | "assistant"; content: string }[],
      clarifySelections?: Record<string, ClarifySelection>,
      priorTurns?: TurnContext[]
    ) => {
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message,
            history,
            clarifySelections: clarifySelections ?? {},
            config: activeDefaults(config), // never send "always ask" markers
            priorTurns: priorTurns ?? [],
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const msg = await res.text().catch(() => "Request failed");
          updateLast((t) => ({ ...t, error: msg || "Request failed", done: true }));
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line) continue;
            let ev: StreamEvent;
            try {
              ev = JSON.parse(line) as StreamEvent;
            } catch {
              continue;
            }
            updateLast((t) => applyEvent(t, ev));
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          updateLast((t) => ({ ...t, stopped: true, status: undefined, done: true }));
        } else {
          updateLast((t) => ({
            ...t,
            error: err instanceof Error ? err.message : "Something went wrong.",
            done: true,
          }));
        }
      } finally {
        abortRef.current = null;
        setBusy(false);
        requestAnimationFrame(() => taRef.current?.focus());
      }
    },
    [updateLast, config]
  );

  const send = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || busy) return;
      setInput("");
      if (taRef.current) {
        taRef.current.style.height = "auto";
      }
      const history = buildHistory(turns);
      // A follow-up inherits the scope AND the query it builds on. Without this
      // every new question started from zero, which is why "now show that per
      // opportunity" lost the filters the previous question had established.
      // "Start a new query" (H4) opts out of this for one turn.
      const isFollowup = carryMode === "carry";
      const priorTurns = isFollowup ? buildPriorTurns(turns) : [];
      setCarryMode("fresh"); // Reset to fresh for the next query unless they click '+'
      setCarryChosen(false);
      // Stamp the answer with an id and the chain it inherits, so feedback on a
      // follow-up can be judged against what it actually built on.
      const seq = turns.filter((t) => t.role === "assistant").length;
      setTurns((prev) => [
        ...prev,
        { role: "user", content: message, isFollowup },
        {
          role: "assistant",
          summary: "",
          done: false,
          status: "Thinking",
          id: newId(),
          seq,
          question: message,
          carriedFrom: priorTurns.map((p) => ({
            id: p.id,
            question: p.question,
            sql: p.sql,
            rowCount: p.rowCount,
          })),
        },
      ]);
      await runRequest(message, history, undefined, priorTurns);
    },
    [busy, turns, runRequest, carryMode]
  );

  useEffect(() => {
    const handler = (e: Event) => {
      const val = (e as CustomEvent).detail;
      const text = typeof val === "string" ? val : (val && typeof val === "object" ? val.text : "");
      const autoSend = typeof val === "object" ? !!val?.autoSend : false;
      if (typeof text === "string" && text.trim()) {
        if (autoSend && !busy) {
          send(text);
        } else {
          setInput(text);
          requestAnimationFrame(() => {
            if (taRef.current) {
              taRef.current.style.height = "auto";
              taRef.current.style.height = `${Math.min(taRef.current.scrollHeight, 160)}px`;
              taRef.current.focus();
            }
          });
        }
      }
    };
    window.addEventListener("set-chat-input", handler);
    return () => window.removeEventListener("set-chat-input", handler);
  }, [send, busy]);

  /** Remember (or clear) the columns a user added to one answer, so a later
   *  follow-up inherits the table they are actually looking at. */
  const recordWidened = useCallback(
    (index: number, w: { sql: string; columns: string[]; added: string[] } | null) => {
      setTurns((prev) => {
        const t = prev[index];
        if (!t || t.role !== "assistant") return prev;
        const next = [...prev];
        next[index] = { ...t, widened: w ?? undefined };
        return next;
      });
    },
    []
  );

  // Re-run the last exchange: reset its assistant turn and request again.
  const retry = useCallback(async () => {
    if (busy) return;
    const lastUser = [...turns].reverse().find((t): t is { role: "user"; content: string } => t.role === "user");
    if (!lastUser) return;
    const history = buildHistory(turns.slice(0, -2)); // drop the failed user+assistant pair
    setTurns((prev) => {
      const next = [...prev];
      if (next[next.length - 1]?.role === "assistant") {
        next[next.length - 1] = { role: "assistant", summary: "", done: false, status: "Thinking" };
      }
      return next;
    });
    await runRequest(lastUser.content, history, undefined, buildPriorTurns(turns.slice(0, -2)));
  }, [busy, turns, runRequest]);

  // User submitted a batched clarify form (Round 1 or Round 2). Merge the new
  // answers into the accumulated selections and re-run — the server re-computes
  // the rounds and either asks Round 2 or proceeds to SQL.
  const confirmClarifyForm = useCallback(async (
    selections: Record<string, ClarifySelection>,
    qas: { question: string; answer: string }[]
  ) => {
    if (busy) return;
    const lastUser = [...turns].reverse().find((t): t is { role: "user"; content: string } => t.role === "user");
    const lastAsst = [...turns].reverse().find((t): t is AssistantTurn => t.role === "assistant");
    if (!lastUser || !lastAsst) return;
    const merged = { ...(lastAsst.clarifySelections || {}), ...selections };
    const priorQas = lastAsst.askAnswers || [];
    const history = buildHistory(turns.slice(0, -2));
    setTurns((prev) => {
      const next = [...prev];
      if (next[next.length - 1]?.role === "assistant") {
        next[next.length - 1] = {
          ...(next[next.length - 1] as AssistantTurn),
          awaitingClarifyForm: false,
          clarifySelections: merged,
          askAnswers: [...priorQas, ...qas],
          done: false,
          status: "Thinking",
        };
      }
      return next;
    });
    await runRequest(lastUser.content, history, merged, buildPriorTurns(turns.slice(0, -2)));
  }, [busy, turns, runRequest]);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  const newChat = useCallback(() => {
    stop();
    setTurns([]);
    setInput("");
    clearTurns();
    // A fresh session id, so feedback never links answers across two
    // different conversations.
    setSessionId(resetSessionId());
  }, [stop]);

  // Export needs the conversation persisted first — /print reads the same store.
  const exportPdf = useCallback(() => {
    saveTurns(turns);
    window.open("/print", "_blank");
  }, [turns]);

  const exportMarkdown = useCallback(() => downloadMarkdown(turns), [turns]);

  /** The dashboard card an answer corresponds to, tagged with its question. */
  const cardFor = useCallback(
    (turn: AssistantTurn) => {
      const idx = turns.indexOf(turn);
      const question =
        [...turns.slice(0, idx)].reverse().find((t): t is { role: "user"; content: string } => t.role === "user")
          ?.content ?? "Pinned result";
      return {
        question,
        title: turn.artifact?.title,
        spec: turn.artifact,
        result: turn.result!,
        summary: turn.summary,
      };
    },
    [turns]
  );

  /** Pin/unpin an answer. Idempotent — pressing it twice removes it rather
   *  than stacking duplicates on the dashboard. */
  const togglePin = useCallback(
    (turn: AssistantTurn) => {
      if (!turn.result) return;
      const card = cardFor(turn);
      const next = isPinned(card) ? removePinByCard(card) : addPin(card);
      setPinnedKeys(next.map(pinKey));
    },
    [cardFor]
  );

  const isTurnPinned = useCallback(
    (turn: AssistantTurn) => !!turn.result && pinnedKeys.includes(pinKey(cardFor(turn))),
    [pinnedKeys, cardFor]
  );

  const onSaveConfig = useCallback((c: ClarifyConfig) => {
    setConfig(c);
    saveConfig(c);
  }, []);
  const defaultsCount = countDefaults(config);

  /** Turn off a single default straight from the chip row. Recorded as an
   *  explicit "always ask" so the panel doesn't re-suggest it next time. */
  const removeDefault = useCallback((cat: string) => {
    setConfig((prev) => {
      const next = { ...prev, [cat]: { key: ASK_KEY, label: "Always ask" } };
      saveConfig(next);
      return next;
    });
  }, []);

  // Active defaults shown as removable chips above the input, so the scope
  // applied to every question is always visible.
  const defaultChips = defaultsCount > 0 && (
    <div className="flex flex-wrap items-center gap-1.5 mb-2">
      <span className="text-[11px] text-muted">Preferences:</span>
      {Object.entries(activeDefaults(config)).map(([cat, entry]) => (
        <span
          key={cat}
          className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-[11px] text-foreground"
          title={`${cat.replace(/_/g, " ")} — applied unless your question says otherwise`}
        >
          {entry.label}
          <button
            onClick={() => removeDefault(cat)}
            className="text-muted hover:text-foreground transition-colors"
            aria-label={`Remove ${entry.label} default`}
          >
            <svg viewBox="0 0 24 24" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </span>
      ))}
    </div>
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send(input);
    }
  };

  const empty = turns.length === 0;
  // The active clarification form (if any) floats just above the input box.
  const lastTurn = turns[turns.length - 1];
  const pendingClarify =
    lastTurn && lastTurn.role === "assistant" && lastTurn.awaitingClarifyForm ? lastTurn : null;

  // H4/H5: after a completed answer, offer an explicit choice for the NEXT
  // question — carry this one's context forward ("Explore more") or start
  // independent of it ("Start a new query") — instead of always silently
  // carrying. Only shown after a real query answer, not a greeting/refusal.
  const lastAnswered =
    lastTurn && lastTurn.role === "assistant" && lastTurn.done && !lastTurn.error &&
    !lastTurn.awaitingClarifyForm && lastTurn.result
      ? lastTurn
      : null;
  const nextPriorTurns = lastAnswered ? buildPriorTurns(turns) : [];
  const atTurnCap = nextPriorTurns.length >= MAX_PRIOR_TURNS;

  // Shown under the input on BOTH the new-chat screen and the conversation view.
  const disclaimer = (
    <p className="text-[11px] text-muted mt-1.5 text-center">
      OneReport can make mistakes. Check important info.
    </p>
  );

  // Shared input box — rendered centered on the empty screen, and floating at the
  // bottom once a conversation is underway.
  const inputBox = (
    <div className="flex items-end gap-2 rounded-2xl border border-border bg-surface px-3 py-2 shadow-lg shadow-black/[0.04] focus-within:border-accent focus-within:shadow-xl transition-all">
      <textarea
        ref={taRef}
        value={input}
        onChange={(e) => {
          setInput(e.target.value);
          e.target.style.height = "auto";
          e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
        }}
        onKeyDown={onKeyDown}
        rows={1}
        placeholder="Ask about commission payments, reps, divisions, territories…"
        className="flex-1 resize-none bg-transparent outline-none text-[0.95rem] max-h-40 py-1.5"
      />
      {busy ? (
        <button
          onClick={stop}
          className="shrink-0 grid place-items-center w-9 h-9 rounded-xl bg-foreground text-white transition-opacity hover:opacity-90"
          aria-label="Stop"
          title="Stop generating"
        >
          <span className="block w-3 h-3 rounded-[3px] bg-white" />
        </button>
      ) : (
        <button
          onClick={() => send(input)}
          disabled={!input.trim()}
          className="shrink-0 grid place-items-center w-9 h-9 rounded-xl bg-accent text-white disabled:opacity-40 transition-opacity"
          aria-label="Send"
        >
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="currentColor">
            <path d="M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a1 1 0 00-1.39 1.2L4 11l9 1-9 1-1.98 6.2a1 1 0 001.38 1.2z" />
          </svg>
        </button>
      )}
    </div>
  );

  const groupedTurns = useMemo(() => {
    const groups: Turn[][] = [];
    for (const t of turns) {
      if (t.role === "user" && !t.isFollowup) {
        groups.push([t]);
      } else {
        if (groups.length === 0) groups.push([]);
        groups[groups.length - 1].push(t);
      }
    }
    return groups;
  }, [turns]);

  const isDev = process.env.NEXT_PUBLIC_DEV_MODE === "true";

  const actionBtnClass = isDev
    ? "inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium shadow-sm hover:border-accent hover:bg-accent-soft transition-colors text-foreground"
    : "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition-all text-foreground hover:bg-black/5";

  const actions = (
    <>
      {!empty && (
        <div className="relative">
          <button
            onClick={() => setShowExport((o) => !o)}
            className={actionBtnClass}
            title="Export this conversation"
          >
              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                <path d="M7 10l5 5 5-5M12 15V3" />
              </svg>
              Export
            </button>
            {showExport && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setShowExport(false)} aria-hidden />
                <div className="absolute right-0 z-20 mt-1 w-56 rounded-lg border border-border bg-surface p-1 shadow-lg">
                  <button
                    onClick={() => { setShowExport(false); exportMarkdown(); }}
                    className="w-full text-left rounded px-2.5 py-1.5 text-xs hover:bg-accent-soft transition-colors"
                  >
                    Markdown (.md)
                    <span className="block text-[10px] text-muted">Text, tables and scope</span>
                  </button>
                  <button
                    onClick={() => { setShowExport(false); exportPdf(); }}
                    className="w-full text-left rounded px-2.5 py-1.5 text-xs hover:bg-accent-soft transition-colors"
                  >
                    PDF (print)
                    <span className="block text-[10px] text-muted">Keeps charts — choose “Save as PDF”</span>
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        {!empty && (
          <button
            onClick={newChat}
            className={actionBtnClass}
          >
            <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12a9 9 0 00-9-9 9.75 9.75 0 00-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
              <path d="M3 12a9 9 0 009 9 9.75 9.75 0 006.74-2.74L21 16" />
              <path d="M16 21v-5h5" />
            </svg>
            New Chat
          </button>
        )}
        <button
          onClick={() => setShowConfig(true)}
          className={actionBtnClass + " relative"}
          title="Preferences — your default answers"
          aria-label="Preferences"
        >
          <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" />
          </svg>
          Preferences
          {defaultsCount > 0 && (
            <span className="grid place-items-center min-w-[16px] h-4 px-1 rounded-full bg-accent text-white text-[10px] font-semibold leading-none">
              {defaultsCount}
            </span>
          )}
        </button>
    </>
  );

  return (
    <div className="flex flex-col flex-1 min-h-0 relative">
      {isDev ? (
        <div className="absolute top-4 right-4 z-10 flex items-center gap-2">
          {actions}
        </div>
      ) : (
        <header className="flex items-center justify-between border-b border-border bg-surface px-5 h-14 shrink-0">
          <div className="flex items-center gap-2">
            <span className="font-semibold tracking-tight text-foreground">One Report</span>
          </div>
          <div className="flex items-center gap-1">
            {actions}
          </div>
        </header>
      )}

      {empty ? (
        /* ── New chat: greeting (above) · input (middle) · 4 sample queries (below), all centered ── */
        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="min-h-full flex flex-col items-center justify-center px-4 py-10">
            <div className="w-full max-w-2xl">
              <div className="text-center mb-7">
                {isDev ? (
                  <div className="grid place-items-center w-14 h-14 rounded-2xl bg-accent text-white text-2xl mx-auto mb-4">
                    ⚡
                  </div>
                ) : (
                  <img src="/trinity_solar_logo.jfif" alt="Trinity Solar" className="w-20 h-20 rounded-2xl object-cover mx-auto mb-6 shadow-sm" />
                )}
                <h1 className="text-2xl font-semibold tracking-tight">Chat with your commissions data</h1>
                <p className="text-muted mt-2 max-w-md mx-auto">
                  Ask about commission payments, reps, plans, divisions, territories, and deductions.
                </p>
              </div>

              {defaultChips}
              {inputBox}
              {disclaimer}

              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                {SUGGESTIONS.slice(0, 4).map((s) => (
                  <button
                    key={s}
                    onClick={() => send(s)}
                    className="text-left rounded-xl border border-border bg-surface px-4 py-2.5 text-sm text-foreground/80 hover:border-accent hover:bg-accent-soft hover:text-foreground transition-colors"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div ref={scrollRef} onScroll={handleScroll} className="flex-1 min-h-0 overflow-y-auto">
            <div className="mx-auto w-full max-w-3xl px-4 py-6 pb-36">
              <div className="space-y-6">
                {groupedTurns.map((group, groupIndex) => (
                  <div key={groupIndex} className="relative group/thread">
                    {/* The thread line: extends through the group, and drops into the input box if actively following up */}
                    {group.length > 1 && (
                      <div 
                        className={`absolute left-[13px] top-[50px] w-[2px] rounded-full transition-all duration-300 pointer-events-none z-0 ${
                          groupIndex === groupedTurns.length - 1 && carryMode === "carry" 
                            ? "bottom-[-160px] bg-accent/40" // extends down into the text box area
                            : "bottom-12 bg-border/40" // stops at last message in the thread
                        }`} 
                      />
                    )}
                    <div className="space-y-6 relative z-10">
                      {group.map((t, i) => {
                        const globalIndex = turns.indexOf(t);
                        return t.role === "user" ? (
                          <div key={globalIndex} className="flex justify-end relative">
                            <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-accent text-white px-4 py-2.5 text-[0.95rem] whitespace-pre-wrap shadow-md">
                              {t.content}
                            </div>
                          </div>
                        ) : (
                          <AssistantMessage
                            key={globalIndex}
                            turn={t}
                            isLast={globalIndex === turns.length - 1}
                            onFollowUpToggle={!atTurnCap ? () => {
                              setCarryMode((prev) => {
                                if (prev === "carry") return "fresh";
                                setTimeout(() => taRef.current?.focus(), 0);
                                return "carry";
                              });
                            } : undefined}
                            onRetry={retry}
                            onPin={togglePin}
                            pinned={isTurnPinned(t)}
                            onWidenedChange={(w) => recordWidened(globalIndex, w)}
                            followUpActive={carryMode === "carry"}
                          />
                        );
                      })}
                    </div>
                  </div>
                ))}
                {atTurnCap && !pendingClarify && (
                  <div className="flex flex-col items-center justify-center py-10 px-4 mt-8 text-center bg-transparent">
                    <div className="w-10 h-10 rounded-full bg-accent-soft text-accent flex items-center justify-center mb-3">
                      <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
                      </svg>
                    </div>
                    <h3 className="text-sm font-semibold text-foreground mb-1">Conversation Limit Reached</h3>
                    <p className="text-xs text-muted max-w-sm mb-5">
                      You've reached the message limit for this chat. Start a new chat to continue analyzing your data.
                    </p>
                    <button
                      onClick={newChat}
                      className="rounded-full bg-accent px-5 py-2 text-[13px] font-medium text-white shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all"
                    >
                      Start New Chat
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {showScrollButton && (
            <button
              onClick={() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" })}
              className="absolute bottom-28 right-1/2 translate-x-1/2 p-2 rounded-full bg-surface border border-border shadow-md hover:bg-accent-soft transition-colors z-10 text-accent"
              aria-label="Scroll to bottom"
            >
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M19 14l-7 7m0 0l-7-7m7 7V3" />
              </svg>
            </button>
          )}

          {/* Floating input — no background band; it hovers over the fading conversation. */}
          <div className="absolute bottom-0 left-0 right-0 px-4 pb-4 pt-10 bg-gradient-to-t from-background via-background to-transparent pointer-events-none z-30">
            <div className="mx-auto w-full max-w-3xl pointer-events-auto relative z-30">
              {pendingClarify &&
                (pendingClarify.clarifyConfirming ? (
                  // Recommendations exist → confirm them all at once.
                  <ConfirmCard
                    key={`c-${(pendingClarify.clarifyQuestions ?? []).map((q) => q.category).join(",")}`}
                    questions={pendingClarify.clarifyQuestions || []}
                    onSubmit={confirmClarifyForm}
                    disabled={busy}
                  />
                ) : (
                  // Nothing could be recommended → ask the old way, one at a time.
                  <ClarifyFormCard
                    key={`${pendingClarify.clarifyRound}-${(pendingClarify.clarifyQuestions ?? []).map((q) => q.category).join(",")}`}
                    round={pendingClarify.clarifyRound || 1}
                    questions={pendingClarify.clarifyQuestions || []}
                    onSubmit={confirmClarifyForm}
                    disabled={busy}
                  />
                ))}
              {!atTurnCap && (
                <>
                  <TesterPrompt />
                  {defaultChips}
                  {inputBox}
                  {disclaimer}
                </>
              )}
            </div>
          </div>
        </>
      )}

      {isDev && <WorkflowButton />}

      <ConfigPanel
        open={showConfig}
        onClose={() => setShowConfig(false)}
        config={config}
        onSave={onSaveConfig}
      />
    </div>
  );
}


