export type ArtifactKind = "table" | "bar" | "line" | "pie" | "metric";

export type ArtifactSpec = {
  kind: ArtifactKind;
  title: string;
  xKey: string | null;
  yKeys: string[];
};

export type ResultPayload = {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
};

// One line in the live "what the agents are doing" trail.
export type Step = {
  stage: string;
  label: string;
  detail?: string;
  ok?: boolean;
  sql?: string;
};

export type PlanProposal = { text: string; assumptions: string[] };

// ── V6 batched clarification ────────────────────────────────────────────────
export type ClarifyOptionT = { key: string; label: string; sql: string };
export type ClarifyQuestionT = {
  category: string;
  label: string;
  options: ClarifyOptionT[];
  preselect?: boolean; // Round-2 auto-derived date: first option pre-selected
  // Set when a saved Config default was skipped because the question means
  // something else — explains why we're asking despite having a default.
  defaultHint?: string;
  // The option the assistant recommends: pre-selected and badged, never applied
  // without the user confirming it.
  recommendedKey?: string;
  recommendedReason?: string;
};

// A value already settled by the question or a saved preference, shown as
// read-only context alongside the recommendations.
export type DecidedItem = { category: string; label: string; source: string };
// One answered category, carried back to the server across rounds.
export type ClarifySelection = { label: string; sql: string };

// A resolved clarification exchange, kept for display after the user answered.
export type AskAnswer = { question: string; answer: string };

// Where a resolved value came from, in order of authority.
// "carried" = answered earlier in THIS chat and inherited by a follow-up.
export type ResolutionSource = "question" | "carried" | "config" | "assumed" | "asked";

/**
 * What a follow-up question inherits from an earlier turn in the same chat.
 *
 * Deliberately NAMES ONLY — no row data. Rows are unbounded, are useless to the
 * agents (they re-query anyway), and carrying them would leak the result set
 * into every later prompt. This whole object is ~500-1000 tokens per turn.
 */
export type TurnContext = {
  /** Which answer this came from — recorded on the follow-up's feedback so the
   *  carried chain can be reconstructed at review time. Server-side plumbing
   *  ignores it. */
  id?: string;
  question: string;
  /** The clarify answers that produced this turn — so a follow-up doesn't
   *  re-ask. LABELS ONLY: the server rebuilds each SQL fragment from the
   *  catalog, so the browser never supplies SQL that ends up in a query. */
  resolutions: Record<string, { label: string }>;
  /** The SQL that ran. Carries the business filters (e.g. the PPA-bonus rule)
   *  that live in the query text rather than in a resolution category. */
  sql: string;
  /** Column names the user actually saw, including any added afterwards. */
  columns: string[];
  rowCount: number;
  /** The prose answer, for pronoun resolution ("that rep", "those deals"). */
  summary: string;
};

// One resolved scope item, shown in the "How was this calculated?" panel.
// `source` keeps an assumption visibly an assumption.
export type ResolvedItem = {
  category: string;
  label: string;
  source?: ResolutionSource;
  reason?: string;
};

// Why a result was (or will be) empty. `warn` fires BEFORE the query runs (the
// filters contradict each other); `zero` fires after a genuinely empty result.
export type Diagnosis = { kind: "zero" | "warn"; text: string };

export type AgentUsage = { agent: string; model: string; input: number; output: number; cost: number };
export type UsageSummary = {
  perAgent: AgentUsage[];
  totalInput: number;
  totalOutput: number;
  totalTokens: number;
  costUsd: number;
};

export type AssistantTurn = {
  role: "assistant";
  status?: string;
  steps?: Step[];
  decision?: string;
  sql?: string;
  explanation?: string;
  result?: ResultPayload;
  artifact?: ArtifactSpec;
  summary: string;
  message?: string;
  error?: string;
  // ── V6 batched clarify gate ─────────────────────────────────────────────────
  awaitingClarifyForm?: boolean;
  clarifyRound?: number;
  clarifyQuestions?: ClarifyQuestionT[];
  clarifyConfirming?: boolean;
  clarifyDecided?: DecidedItem[];
  // Accumulated answers {category: {label, sql}} re-sent on every request.
  clarifySelections?: Record<string, ClarifySelection>;
  // Resolved clarification exchanges this turn, shown as Q/A once answered.
  askAnswers?: AskAnswer[];
  // The scope that produced this answer, and any empty-result diagnosis.
  resolved?: ResolvedItem[];
  diagnosis?: Diagnosis;
  usage?: UsageSummary;
  elapsedMs?: number;
  stopped?: boolean;
  /** Set once the user adds columns: the re-run SQL and the columns now on
   *  screen. Held on the turn (not inside the result card) so a follow-up
   *  inherits what the user is ACTUALLY looking at, not the original query. */
  widened?: { sql: string; columns: string[]; added: string[] };
  /** Stable id for this answer, assigned when the turn is created. Feedback
   *  references it, so a rating survives chat-store trimming older turns
   *  (which shifts array indexes). */
  id?: string;
  /** The question that produced this answer. Duplicated from the preceding
   *  user turn so the answer is self-describing — feedback shouldn't have to
   *  reach backwards through the array to know what was asked. */
  question?: string;
  /** Ordinal of this answer within the session — for readability in the
   *  feedback table; `id` is the real key. */
  seq?: number;
  /** The turns whose context was carried into this one, captured at send time.
   *
   *  A follow-up inherits the previous questions' scope and SQL, so when its
   *  answer is rated down the fault may sit in what it INHERITED. Without this
   *  a reviewer sees "now show that per opportunity" with no idea what "that"
   *  referred to, and cannot judge the rating at all. */
  carriedFrom?: { id?: string; question: string; sql: string; rowCount: number }[];
  done: boolean;
};

export type UserTurn = { role: "user"; content: string; isFollowup?: boolean };
export type Turn = UserTurn | AssistantTurn;

// Events emitted by /api/chat (newline-delimited JSON).
export type StreamEvent =
  | { type: "status"; stage: string; label: string }
  | { type: "step"; stage: string; label: string; detail?: string; ok?: boolean; sql?: string }
  | { type: "decision"; decision: string }
  | { type: "sql"; sql: string; explanation: string }
  | { type: "result"; columns: string[]; rows: Record<string, unknown>[]; rowCount: number; truncated: boolean }
  | { type: "artifact"; spec: ArtifactSpec }
  | { type: "token"; text: string }
  | { type: "message"; text: string }
  | { type: "clarifyForm"; round: number; questions: ClarifyQuestionT[]; confirming?: boolean; decided?: DecidedItem[] }
  | { type: "resolved"; items: ResolvedItem[] }
  | { type: "diagnosis"; kind: "zero" | "warn"; text: string }
  | { type: "usage"; summary: UsageSummary; elapsedMs?: number }
  | { type: "error"; text: string }
  | { type: "done" };
