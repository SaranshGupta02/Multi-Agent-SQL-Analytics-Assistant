// Conversation persistence so a refresh doesn't wipe the chat.
// Per-browser via localStorage, same as config-store.
//
// Two things make this safe to store:
//  - turns are trimmed (oldest first) to stay under a byte budget, because a
//    single result can carry up to 200 rows and localStorage is ~5MB;
//  - a turn that was still streaming when the tab closed is restored as
//    "stopped" rather than stuck showing a spinner forever.
//
// A turn awaiting a clarification form is preserved as-is: it is already
// `done`, and submitting the form re-runs the request from scratch server-side.

import type { Turn, AssistantTurn } from "./types";

const STORAGE_KEY = "oneReport.chat";
const MAX_TURNS = 40;
const MAX_BYTES = 2_000_000; // well under the ~5MB localStorage ceiling

/** Close out a turn that was mid-flight when the page went away. */
function settle(turn: Turn): Turn {
  if (turn.role !== "assistant") return turn;
  const t = turn as AssistantTurn;
  if (t.done) return { ...t, status: undefined };
  return { ...t, done: true, stopped: true, status: undefined };
}

/** Strip a turn's result rows, keeping the question, answer and column list. */
function stripRows(t: Turn): Turn {
  if (t.role !== "assistant" || !t.result) return t;
  return { ...t, result: { ...t.result, rows: [], truncated: true } };
}

/**
 * Fit the conversation into the storage budget, shedding the cheapest thing
 * first. A single result can now carry up to MAX_ROWS rows, so bulk is shed
 * before history: old result GRIDS go first (their question and answer text
 * survive), and only then are whole turns dropped.
 */
function fit(turns: Turn[]): { kept: Turn[]; json: string } {
  let kept = turns.slice(-MAX_TURNS);
  let json = JSON.stringify(kept);
  if (json.length <= MAX_BYTES) return { kept, json };

  // 1. Drop the row grids of every turn except the most recent one.
  const lastIdx = kept.length - 1;
  kept = kept.map((t, i) => (i === lastIdx ? t : stripRows(t)));
  json = JSON.stringify(kept);

  // 2. Still over: drop the oldest user+assistant pairs.
  while (json.length > MAX_BYTES && kept.length > 2) {
    kept = kept.slice(2);
    json = JSON.stringify(kept);
  }

  // 3. Last resort: even the newest result is too big to keep as a grid.
  if (json.length > MAX_BYTES) {
    kept = kept.map(stripRows);
    json = JSON.stringify(kept);
  }
  return { kept, json };
}

export function saveTurns(turns: Turn[]): void {
  if (typeof window === "undefined") return;
  try {
    if (!turns.length) {
      window.localStorage.removeItem(STORAGE_KEY);
      return;
    }
    const { json } = fit(turns.map(settle));
    window.localStorage.setItem(STORAGE_KEY, json);
  } catch {
    /* quota exceeded / storage disabled — persistence is best-effort */
  }
}

export function loadTurns(): Turn[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (t): t is Turn =>
          !!t &&
          typeof t === "object" &&
          ((t as Turn).role === "user" || (t as Turn).role === "assistant")
      )
      .map(settle);
  } catch {
    return [];
  }
}

export function clearTurns(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* non-fatal */
  }
}

// ── identity for feedback ────────────────────────────────────────────────────
// No auth yet, so feedback is attributed two ways: a session id grouping one
// chat (so a follow-up's rating can be tied to the turns it built on), and a
// self-declared tester name so Ben's and Khalid's daily-log entries are
// distinguishable. Both are replaced by real identity once SSO lands.

const SESSION_KEY = "oneReport.sessionId";
const TESTER_KEY = "oneReport.testerName";

/** crypto.randomUUID isn't available on http:// origins in some browsers, so
 *  fall back rather than throw — an id only has to be unique, not strong. */
function uuid(): string {
  try {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function newId(): string {
  return uuid();
}

/** The current chat's id, created on first use. Groups every answer in one
 *  conversation, including the ones a follow-up inherited from. */
export function getSessionId(): string {
  if (typeof window === "undefined") return "";
  try {
    let id = window.localStorage.getItem(SESSION_KEY);
    if (!id) {
      id = uuid();
      window.localStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return uuid(); // storage disabled — a per-load id is still better than none
  }
}

/** Start a new session. Called alongside clearTurns() on New Chat, so feedback
 *  never links answers from two different conversations. */
export function resetSessionId(): string {
  if (typeof window === "undefined") return "";
  const id = uuid();
  try {
    window.localStorage.setItem(SESSION_KEY, id);
  } catch {
    /* non-fatal */
  }
  return id;
}

export function getTesterName(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(TESTER_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setTesterName(name: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TESTER_KEY, name.trim());
  } catch {
    /* non-fatal */
  }
}
