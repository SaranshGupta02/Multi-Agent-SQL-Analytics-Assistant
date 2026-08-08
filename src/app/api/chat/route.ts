import { chatGraph, type ChatTurn, type Decision } from "@/lib/agent/graph";
import { decideArtifact, streamSummary, shapeForDisplay } from "@/lib/agent/synthesize";
import { assertApiKey } from "@/lib/agent/models";
import { ensureDictionary, validateDictionaryCoverage } from "@/lib/agent/schema-prompt";
import { ensureValueCatalog } from "@/lib/agent/value-catalog";
import { summarizeUsage, type UsageEntry } from "@/lib/agent/usage";
import { ensureSchema, type QueryResult } from "@/lib/db";
import { MAX_ROWS } from "@/lib/sql-guard";
import type { FormQuestion, Resolutions, Config, PriorTurn } from "@/lib/agent/ambiguity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = {
  message?: string;
  history?: ChatTurn[];
  // V6 batched clarification: accumulated answers {category: {label, sql}}.
  clarifySelections?: Resolutions;
  // Config: the user's saved standing defaults {category: {key, label?, sql?}}.
  config?: Config;
  // Earlier turns of this chat (oldest first) so a follow-up inherits the scope
  // and the business filters of the query it builds on. Names only, no rows.
  priorTurns?: PriorTurn[];
};

/** Keep the carried context bounded and row-free no matter what the client
 *  sends: at most 3 turns, and only the fields the agents actually read. */
const MAX_PRIOR_TURNS = 3;
function sanitizePriorTurns(raw: unknown): PriorTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is Record<string, unknown> => !!t && typeof t === "object")
    .map((t) => ({
      question: String(t.question ?? ""),
      resolutions: (t.resolutions ?? {}) as PriorTurn["resolutions"],
      sql: String(t.sql ?? ""),
      columns: Array.isArray(t.columns) ? t.columns.map(String) : [],
      rowCount: Number(t.rowCount ?? 0),
      summary: String(t.summary ?? ""),
    }))
    .filter((t) => t.question)
    .slice(-MAX_PRIOR_TURNS);
}

type StepPayload = { stage: string; label: string; detail?: string; ok?: boolean; sql?: string };

/** Turns a completed graph-node patch into a user-facing activity-trail step. */
function describeStep(node: string, patch: Record<string, unknown>): StepPayload | null {
  switch (node) {
    case "route": {
      const decision = patch.decision as Decision | undefined;
      if (!decision) return null;
      const tables = (patch.tables as string[] | undefined) ?? [];
      const detail =
        decision === "query"
          ? tables.length
            ? `Needs data — querying: ${tables.join(", ")}`
            : "Needs data from the database"
          : decision === "answer"
            ? "Can answer directly — no query needed"
            : "Off-topic — politely declining";
      return { stage: "route", label: "Understanding your question", detail, ok: true };
    }
    case "loadSchema": {
      const tables = (patch.schemaTables as string[] | undefined) ?? [];
      return {
        stage: "loadSchema",
        label: "Finding the right data",
        detail: `Loaded schema for ${tables.length} table${tables.length === 1 ? "" : "s"}: ${tables.join(", ")}`,
        ok: true,
      };
    }
    case "mapAmbiguity": {
      const amb = (patch.ambiguityMap as Record<string, { status: string }> | undefined) ?? {};
      const asks = Object.values(amb).filter((v) => v.status === "ambiguous").length;
      const clear = Object.values(amb).filter((v) => v.status === "clear").length;
      return {
        stage: "ambiguityMap",
        label: "Checking what needs deciding",
        detail: `${clear} resolved from the question · ${asks} to clarify`,
        ok: true,
      };
    }
    case "clarify": {
      if (patch.awaitingClarify) {
        const qs = (patch.clarifyQuestions as unknown[] | undefined) ?? [];
        return {
          stage: "clarify",
          label: "Details settled",
          detail: `Round ${patch.clarifyRound} — asking ${qs.length} question${qs.length === 1 ? "" : "s"}`,
          ok: true,
        };
      }
      if (patch.probeZero) {
        return {
          stage: "clarify",
          label: "Heads-up",
          detail:
            "⚠ The selected filters match 0 records together — if the query returns nothing, I'll show which filter emptied it.",
          ok: true,
        };
      }
      return { stage: "clarify", label: "Details settled", detail: "All details resolved", ok: true };
    }
    case "generateSql": {
      const needMore = patch.needMoreTables as string[] | undefined;
      if (needMore && needMore.length > 0) {
        return {
          stage: "generateSql",
          label: "Building the query",
          detail: `Needs more tables — fetching schema for: ${needMore.join(", ")}`,
          ok: true,
        };
      }
      const sql = patch.sql as string | undefined;
      const explanation = patch.explanation as string | undefined;
      return { stage: "generateSql", label: "Building the query", detail: explanation || undefined, ok: true, sql };
    }
    case "validateSql": {
      const err = patch.sqlError as string | undefined;
      return err
        ? { stage: "validateSql", label: "Checking the query is safe", detail: `Rejected — ${err}`, ok: false }
        : { stage: "validateSql", label: "Checking the query is safe", detail: "Query is read-only & valid", ok: true };
    }
    case "executeSql": {
      const result = patch.result as QueryResult | null | undefined;
      if (!result) {
        const err = patch.sqlError as string | undefined;
        return { stage: "executeSql", label: "Fetching results", detail: err ? `Failed — ${err}` : "Query failed", ok: false };
      }
      const n = result.rowCount;
      return {
        stage: "executeSql",
        label: "Fetching results",
        detail: `Returned ${n} row${n === 1 ? "" : "s"}${result.truncated ? ` (capped at ${MAX_ROWS})` : ""}`,
        ok: true,
      };
    }
    default:
      return null;
  }
}

export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const question = (body.message ?? "").trim();
  if (!question) return Response.json({ error: "message is required." }, { status: 400 });
  const history = Array.isArray(body.history) ? body.history.slice(-10) : [];
  const clarifySelections = (body.clarifySelections ?? {}) as Resolutions;
  const config = (body.config ?? {}) as Config;
  const priorTurns = sanitizePriorTurns(body.priorTurns);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (obj: unknown) =>
        controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));

      const usage: UsageEntry[] = [];
      const t0 = Date.now();
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        send({ type: "usage", summary: summarizeUsage(usage), elapsedMs: Date.now() - t0 });
        send({ type: "done" });
        controller.close();
      };

      try {
        assertApiKey();
        // Independent of each other — the router needs both, so pay for them once.
        await Promise.all([ensureSchema(), ensureDictionary()]);
        validateDictionaryCoverage(); // V7: warn if the dictionary and DB drift apart
        // V6 value catalog: needed only at generateSql, which awaits it there. Left
        // un-awaited here so its cold build overlaps the router/mapper LLM calls.
        void ensureValueCatalog().catch(() => {});

        let decision: Decision = "answer";
        let routerMessage = "";
        let sql = "";
        let explanation = "";
        let result: QueryResult | null = null;
        let sqlError = "";
        let zeroReason = "";
        // clarify gate payload
        let awaitingClarify = false;
        let clarifyRound = 0;
        let clarifyQuestions: FormQuestion[] = [];
        let clarifyConfirming = false;
        let clarifyDecided: { category: string; label: string; source: string }[] = [];

        const graphStream = await chatGraph.stream(
          { question, history, clarifySelections, config, priorTurns },
          { streamMode: "updates" }
        );

        for await (const update of graphStream) {
          for (const [node, patch] of Object.entries(update as Record<string, Record<string, unknown>>)) {
            if (patch.decision !== undefined) decision = patch.decision as Decision;
            if (patch.routerMessage !== undefined) routerMessage = patch.routerMessage as string;
            if (patch.sql !== undefined) sql = patch.sql as string;
            if (patch.explanation !== undefined) explanation = patch.explanation as string;
            if (patch.sqlError !== undefined) sqlError = patch.sqlError as string;
            if (patch.result !== undefined) result = patch.result as QueryResult | null;
            if (patch.zeroReason !== undefined) zeroReason = patch.zeroReason as string;
            if (patch.awaitingClarify !== undefined) awaitingClarify = patch.awaitingClarify as boolean;
            if (patch.clarifyRound !== undefined) clarifyRound = patch.clarifyRound as number;
            if (patch.clarifyQuestions !== undefined) clarifyQuestions = patch.clarifyQuestions as FormQuestion[];
            if (patch.clarifyConfirming !== undefined) clarifyConfirming = patch.clarifyConfirming as boolean;
            if (patch.clarifyDecided !== undefined) clarifyDecided = patch.clarifyDecided as typeof clarifyDecided;
            if (patch.usage !== undefined) usage.push(...(patch.usage as UsageEntry[]));

            // The resolved scope — powers the "How was this calculated?" panel.
            // Each item carries WHERE it came from so an assumption is visible
            // as an assumption rather than passing for a stated fact.
            if (patch.resolutions !== undefined && !patch.awaitingClarify) {
              const res = patch.resolutions as Record<string, { label: string }>;
              const src = (patch.sources ?? {}) as Record<string, string>;
              const why = (patch.reasons ?? {}) as Record<string, string>;
              const items = Object.entries(res)
                .filter(([, v]) => v?.label)
                .map(([category, v]) => ({
                  category,
                  label: v.label,
                  source: src[category],
                  reason: why[category],
                }));
              if (items.length) send({ type: "resolved", items });
            }

            // Pre-flight contradiction: the chosen filters match 0 records together.
            if (patch.probeZero === true) {
              send({
                type: "diagnosis",
                kind: "warn",
                text:
                  "The filters you selected match 0 records when combined — this query will likely come back empty.",
              });
            }

            // Config: announce any saved defaults that were auto-applied this turn.
            const applied = patch.appliedDefaults as string[] | undefined;
            if (applied && applied.length) {
              send({
                type: "step",
                stage: "config",
                label: "Applied your preferences",
                detail: applied.join(" · "),
                ok: true,
              });
            }

            const step = describeStep(node, patch);
            if (step) send({ type: "step", ...step });
          }
        }

        // V6 clarify gate — the batched form (Round 1 or Round 2).
        if (awaitingClarify) {
          send({ type: "clarifyForm", round: clarifyRound, questions: clarifyQuestions, confirming: clarifyConfirming, decided: clarifyDecided });
          finish();
          return;
        }

        send({ type: "decision", decision });

        // Non-data answers (greeting / capability / refuse).
        if (decision !== "query") {
          send({ type: "message", text: routerMessage || fallbackMessage(decision) });
          finish();
          return;
        }

        // Query path.
        if (!result) {
          send({
            type: "error",
            text:
              "I couldn't build a working query for that. Could you rephrase or be more specific?" +
              (sqlError ? `\n\n_(${sqlError})_` : ""),
          });
          finish();
          return;
        }

        // V6 0-row diagnosis: tell the user WHICH filter emptied the result —
        // both in the activity trail and as a prominent inline callout.
        if (result.rowCount === 0 && zeroReason) {
          send({ type: "step", stage: "diagnose", label: "Why nothing matched", detail: zeroReason, ok: false });
          send({ type: "diagnosis", kind: "zero", text: zeroReason });
        }

        send({ type: "sql", sql, explanation });
        send({
          type: "result",
          columns: result.columns,
          rows: result.rows,
          rowCount: result.rowCount,
          truncated: result.truncated,
        });
        send({ type: "step", stage: "synthesize", label: "Analyst", detail: "Summarizing the result", ok: true });

        const collect = (u: UsageEntry | null) => {
          if (u) usage.push(u);
        };

        const disp = shapeForDisplay(result);

        const artifactPromise = decideArtifact(question, disp, collect)
          .then((spec) => send({ type: "artifact", spec }))
        for await (const token of streamSummary(question, disp, sql, collect)) {
          send({ type: "token", text: token });
        }
        await artifactPromise;

        finish();
      } catch (err) {
        send({ type: "error", text: err instanceof Error ? err.message : String(err) });
        finish();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

function fallbackMessage(decision: Decision): string {
  if (decision === "refuse")
    return "I can only help with questions about the commissions database — reps' commission payments, amounts, types, statuses, plans, territories, and deductions. Try asking about commission paid by rep, division, or territory.";
  return "I can answer questions about the commissions database — payments to reps, amounts, types, statuses, plans, territories, and deductions. What would you like to know?";
}
