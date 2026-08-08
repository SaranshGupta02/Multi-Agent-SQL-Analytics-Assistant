// Feedback capture — the write side of the accuracy audit.
//
// Two rules shape this file:
//
//  1. NEVER let feedback break a chat. Every failure here is swallowed and
//     logged. Losing a rating is a nuisance; losing an answer the user was
//     reading is not, and there is no version of "your feedback failed to save"
//     that is worth interrupting someone for.
//
//  2. Provenance is derived HERE, never accepted from the browser. `app_version`
//     and `dictionary_version` decide whether a downvote from last week still
//     counts against today's build — if the client could set them, the accuracy
//     numbers would be worthless. Same principle as rebuilding resolution SQL
//     from the catalog rather than trusting what the client sent.

import { getPool } from "./db";

/** Caps on every free-text field. A runaway payload can't be allowed to bloat
 *  the table, and nothing diagnostic lives past these lengths. */
const LIMITS = {
  comment: 4_000,
  question: 4_000,
  sql: 20_000,
  answer: 20_000,
  errorText: 4_000,
  tag: 60,
  tags: 12,
  name: 120,
  columns: 200,
  carried: 5,
  /** Enough to see whether the numbers are wrong; not a copy of the result. */
  sampleRows: 5,
  sampleBytes: 20_000,
};

const clip = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
};

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

export type CarriedTurn = { id?: string; question: string; sql: string; rowCount: number };

export type FeedbackInput = {
  sessionId: string;
  turnId: string;
  turnIndex?: number;
  testerName?: string;
  rating: "up" | "down";
  comment?: string;
  reasonTags?: string[];
  question: string;
  sql?: string;
  /** The prose answer as shown. */
  answer?: string;
  artifact?: unknown;
  sampleRows?: unknown[];
  resolved?: unknown;
  clarifyAnswers?: unknown;
  columns?: string[];
  rowCount?: number;
  hadError?: boolean;
  errorText?: string;
  diagnosis?: unknown;
  /** The turns this answer inherited context from. */
  carriedFrom?: CarriedTurn[];
  tokensTotal?: number;
  costUsd?: number;
  elapsedMs?: number;
};

/** The dictionary's last-changed timestamp. A term added on Tuesday means every
 *  downvote from Monday was rated against a different rulebook. Cached for the
 *  process because it changes rarely and this runs on every rating. */
let _dictVersion: { at: number; value: string | null } | null = null;

async function dictionaryVersion(): Promise<string | null> {
  const FRESH_MS = 5 * 60_000;
  if (_dictVersion && Date.now() - _dictVersion.at < FRESH_MS) return _dictVersion.value;
  try {
    const r = await getPool().query<{ v: string | null }>(
      `select max(updated_at)::text as v from _schema_synonyms`
    );
    _dictVersion = { at: Date.now(), value: r.rows[0]?.v ?? null };
  } catch {
    _dictVersion = { at: Date.now(), value: null };
  }
  return _dictVersion.value;
}

/** Build version, from whatever the deploy exposes. Vercel sets the first two. */
function appVersion(): string | null {
  return (
    process.env.APP_VERSION ||
    process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ||
    process.env.NEXT_PUBLIC_APP_VERSION ||
    null
  );
}

/** Validate and normalise one submission. Returns null when it can't be a real
 *  rating — a row we can't attribute to an answer is worse than no row. */
export function normalize(raw: unknown): FeedbackInput | null {
  if (!raw || typeof raw !== "object") return null;
  const b = raw as Record<string, unknown>;

  const rating = b.rating === "up" || b.rating === "down" ? b.rating : null;
  const sessionId = clip(b.sessionId, 100);
  const turnId = clip(b.turnId, 100);
  const question = clip(b.question, LIMITS.question);
  if (!rating || !sessionId || !turnId || !question) return null;

  const tags = Array.isArray(b.reasonTags)
    ? b.reasonTags
        .map((t) => clip(t, LIMITS.tag))
        .filter((t): t is string => !!t)
        .slice(0, LIMITS.tags)
    : [];

  const columns = Array.isArray(b.columns)
    ? b.columns.map((c) => String(c).slice(0, 120)).slice(0, LIMITS.columns)
    : [];

  const carriedFrom: CarriedTurn[] = Array.isArray(b.carriedFrom)
    ? b.carriedFrom
        .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
        .slice(0, LIMITS.carried)
        .map((c) => ({
          id: clip(c.id, 100) ?? undefined,
          question: clip(c.question, LIMITS.question) ?? "",
          sql: clip(c.sql, LIMITS.sql) ?? "",
          rowCount: num(c.rowCount) ?? 0,
        }))
    : [];

  // Capped twice: by row count, then by serialised size, because a handful of
  // very wide rows can be larger than many narrow ones.
  let sampleRows: unknown[] = Array.isArray(b.sampleRows)
    ? b.sampleRows.slice(0, LIMITS.sampleRows)
    : [];
  while (sampleRows.length && JSON.stringify(sampleRows).length > LIMITS.sampleBytes) {
    sampleRows = sampleRows.slice(0, -1);
  }

  return {
    sessionId,
    turnId,
    turnIndex: num(b.turnIndex) ?? undefined,
    testerName: clip(b.testerName, LIMITS.name) ?? undefined,
    rating,
    comment: clip(b.comment, LIMITS.comment) ?? undefined,
    reasonTags: tags,
    question,
    sql: clip(b.sql, LIMITS.sql) ?? undefined,
    answer: clip(b.answer, LIMITS.answer) ?? undefined,
    artifact: b.artifact ?? null,
    sampleRows,
    resolved: b.resolved ?? null,
    clarifyAnswers: b.clarifyAnswers ?? null,
    columns,
    rowCount: num(b.rowCount) ?? undefined,
    hadError: b.hadError === true,
    errorText: clip(b.errorText, LIMITS.errorText) ?? undefined,
    diagnosis: b.diagnosis ?? null,
    carriedFrom,
    tokensTotal: num(b.tokensTotal) ?? undefined,
    costUsd: num(b.costUsd) ?? undefined,
    elapsedMs: num(b.elapsedMs) ?? undefined,
  };
}

/**
 * Append one rating. Never updates: a 👍→👎 change is a new row, and the newest
 * row per turn is the live verdict (see the _feedback_current view). That keeps
 * the full history without triggers.
 */
export async function saveFeedback(input: FeedbackInput): Promise<number | null> {
  const carried = input.carriedFrom ?? [];
  const r = await getPool().query<{ feedback_id: string }>(
    `insert into _feedback (
       session_id, turn_id, turn_index, tester_name,
       rating, comment, reason_tags,
       question, sql, answer, artifact, sample_rows,
       resolved, clarify_answers, columns, row_count,
       had_error, error_text, diagnosis,
       carried_count, carried_turn_ids, prior_context,
       tokens_total, cost_usd, elapsed_ms,
       app_version, dictionary_version
     ) values (
       $1,$2,$3,$4,
       $5,$6,$7,
       $8,$9,$10,$11,$12,
       $13,$14,$15,$16,
       $17,$18,$19,
       $20,$21,$22,
       $23,$24,$25,
       $26,$27
     ) returning feedback_id`,
    [
      input.sessionId,
      input.turnId,
      input.turnIndex ?? null,
      input.testerName ?? null,
      input.rating,
      input.comment ?? null,
      input.reasonTags ?? [],
      input.question,
      input.sql ?? null,
      input.answer ?? null,
      input.artifact ? JSON.stringify(input.artifact) : null,
      input.sampleRows?.length ? JSON.stringify(input.sampleRows) : null,
      input.resolved ? JSON.stringify(input.resolved) : null,
      input.clarifyAnswers ? JSON.stringify(input.clarifyAnswers) : null,
      input.columns ?? [],
      input.rowCount ?? null,
      input.hadError ?? false,
      input.errorText ?? null,
      input.diagnosis ? JSON.stringify(input.diagnosis) : null,
      carried.length,
      carried.map((c) => c.id).filter(Boolean),
      carried.length ? JSON.stringify(carried) : null,
      input.tokensTotal ?? null,
      input.costUsd ?? null,
      input.elapsedMs ?? null,
      appVersion(),
      await dictionaryVersion(),
    ]
  );
  const id = Number(r.rows[0]?.feedback_id);
  return Number.isFinite(id) ? id : null;
}

// ── read side: the review queue and the numbers ──────────────────────────────

export const VERDICTS = [
  "confirmed_wrong",
  "actually_correct",
  "partially_correct",
  "cannot_reproduce",
] as const;

/** Satvik's Jul 31 triage vocabulary, plus `carried` — a failure mode that only
 *  exists because follow-ups inherit context, and one we specifically want to
 *  be able to count. */
export const ROOT_CAUSES = [
  "dictionary",
  "mapper",
  "sql_agent",
  "data",
  "carried",
  "question",
  "ux",
  "model",
  "other",
] as const;

export type FeedbackRow = {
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
  artifact: unknown;
  sample_rows: unknown;
  resolved: unknown;
  clarify_answers: unknown;
  columns: string[];
  row_count: number | null;
  had_error: boolean;
  error_text: string | null;
  diagnosis: unknown;
  carried_count: number;
  carried_turn_ids: string[];
  prior_context: unknown;
  tokens_total: number | null;
  cost_usd: string | null;
  elapsed_ms: number | null;
  app_version: string | null;
  dictionary_version: string | null;
  verdict: string | null;
  root_cause: string | null;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
};

export type ListFilters = {
  rating?: "up" | "down";
  /** "untriaged" = rated but not yet reviewed — the actual work queue. */
  state?: "untriaged" | "reviewed";
  tester?: string;
  limit?: number;
};

/** The review queue: current verdict per answer, joined to our triage. */
export async function listFeedback(f: ListFilters = {}): Promise<FeedbackRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.rating) {
    params.push(f.rating);
    where.push(`c.rating = $${params.length}`);
  }
  if (f.tester) {
    params.push(f.tester);
    where.push(`c.tester_name = $${params.length}`);
  }
  if (f.state === "untriaged") where.push(`r.feedback_id is null`);
  if (f.state === "reviewed") where.push(`r.feedback_id is not null`);

  params.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const r = await getPool().query<FeedbackRow>(
    `select c.*, r.verdict, r.root_cause, r.note as review_note,
            r.reviewed_by, r.reviewed_at::text as reviewed_at
       from _feedback_current c
       left join _feedback_review r using (feedback_id)
      ${where.length ? "where " + where.join(" and ") : ""}
      order by c.created_at desc
      limit $${params.length}`,
    params
  );
  return r.rows;
}

/** Upsert our triage. Separate from capture on purpose: the user's rating is a
 *  fact that never changes, this is a conclusion that can be revised. */
export async function saveReview(input: {
  feedbackId: number;
  verdict?: string;
  rootCause?: string;
  note?: string;
  reviewedBy?: string;
}): Promise<void> {
  const verdict = (VERDICTS as readonly string[]).includes(input.verdict ?? "")
    ? input.verdict
    : null;
  const rootCause = (ROOT_CAUSES as readonly string[]).includes(input.rootCause ?? "")
    ? input.rootCause
    : null;
  await getPool().query(
    `insert into _feedback_review (feedback_id, verdict, root_cause, note, reviewed_by, reviewed_at)
     values ($1,$2,$3,$4,$5, now())
     on conflict (feedback_id) do update
       set verdict = excluded.verdict, root_cause = excluded.root_cause,
           note = excluded.note, reviewed_by = excluded.reviewed_by,
           reviewed_at = now()`,
    [input.feedbackId, verdict, rootCause, clip(input.note, LIMITS.comment), clip(input.reviewedBy, LIMITS.name)]
  );
}

export type FeedbackStats = {
  totals: { rated: number; up: number; down: number; untriaged: number; pctUp: number | null };
  byWeek: { week: string; rated: number; up: number; pct_up: number | null }[];
  byRootCause: { root_cause: string; downvotes: number; on_followups: number }[];
  byVersion: { app_version: string | null; rated: number; up: number; pct_up: number | null }[];
};

export async function feedbackStats(): Promise<FeedbackStats> {
  const pool = getPool();
  const [totals, byWeek, byRootCause, byVersion] = await Promise.all([
    pool.query(
      `select count(*)::int as rated,
              count(*) filter (where rating='up')::int as up,
              count(*) filter (where rating='down')::int as down,
              count(*) filter (where feedback_id not in (select feedback_id from _feedback_review))::int as untriaged
         from _feedback_current`
    ),
    pool.query(
      `select to_char(date_trunc('week', created_at),'YYYY-MM-DD') as week,
              count(*)::int as rated,
              count(*) filter (where rating='up')::int as up,
              round(100.0*count(*) filter (where rating='up')/nullif(count(*),0),1)::float as pct_up
         from _feedback_current group by 1 order by 1 desc limit 12`
    ),
    pool.query(`select * from _feedback_root_causes`),
    pool.query(
      `select app_version, count(*)::int as rated,
              count(*) filter (where rating='up')::int as up,
              round(100.0*count(*) filter (where rating='up')/nullif(count(*),0),1)::float as pct_up
         from _feedback_current group by 1 order by rated desc limit 10`
    ),
  ]);
  const t = totals.rows[0] ?? { rated: 0, up: 0, down: 0, untriaged: 0 };
  return {
    totals: {
      ...t,
      pctUp: t.rated ? Math.round((1000 * t.up) / t.rated) / 10 : null,
    },
    byWeek: byWeek.rows,
    byRootCause: byRootCause.rows,
    byVersion: byVersion.rows,
  };
}
