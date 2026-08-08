import { ChatOpenAI } from "@langchain/openai";

// One model for every stage — gpt-5.4 with low reasoning effort.
// gpt-5.x are reasoning models: pass reasoningEffort, NOT temperature.
export const ROUTER_MODEL = process.env.OPENAI_ROUTER_MODEL ?? "gpt-5.4";
export const SQL_MODEL = process.env.OPENAI_SQL_MODEL ?? "gpt-5.4";
export const SYNTH_MODEL = process.env.OPENAI_SYNTH_MODEL ?? "gpt-5.4";
export const REASONING_EFFORT = (process.env.OPENAI_REASONING_EFFORT ?? "low") as
  | "minimal" | "low" | "medium" | "high";

// gpt-5.x latency is very spiky: the same call can take 5s or 50s. Without a
// timeout a stalled request holds the whole turn open for minutes, which is what
// "it gets stuck, then works on retry" actually is. Bound it and retry instead.
const TIMEOUT_MS = Number(process.env.OPENAI_TIMEOUT_MS ?? 30_000);
const MAX_RETRIES = Number(process.env.OPENAI_MAX_RETRIES ?? 2);

export function assertApiKey() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is not set. Add it to .env (see .env.example).");
  }
}

/** Mirror of the notebook's make_llm(): reasoning models get reasoningEffort and
 *  no temperature; older models get temperature 0. */
function makeLlm(model: string, opts: { streamUsage?: boolean } = {}): ChatOpenAI {
  const limits = { timeout: TIMEOUT_MS, maxRetries: MAX_RETRIES };
  if (model.startsWith("gpt-5")) {
    // gpt-5.x: pass reasoning_effort via modelKwargs (merged into the request body);
    // do NOT pass temperature (reasoning models reject a custom temperature).
    return new ChatOpenAI({ model, modelKwargs: { reasoning_effort: REASONING_EFFORT }, ...limits, ...opts });
  }
  return new ChatOpenAI({ model, temperature: 0, ...limits, ...opts });
}

/** Router / classification / artifact / follow-ups. */
export const routerModel = () => makeLlm(ROUTER_MODEL);

/** SQL generation + plan gate. */
export const sqlModel = () => makeLlm(SQL_MODEL);

/** Tool-calling SQL model. gpt-5.x reject function tools when reasoning_effort is
 *  set ("use /v1/responses instead"), so bind tools to a plain chat-completions
 *  model with no reasoning_effort. temperature=0 (mirrors the V5-final notebook)
 *  is what makes the ambiguity-mapping loop deterministically ask EVERY ambiguous
 *  category instead of shortcutting to SQL after one question. */
export const sqlToolModel = () =>
  new ChatOpenAI({ model: SQL_MODEL, temperature: 0, timeout: TIMEOUT_MS, maxRetries: MAX_RETRIES });

/** Final natural-language summary (streamed); streamUsage emits token counts on the final chunk. */
export const synthModel = () => makeLlm(SYNTH_MODEL, { streamUsage: true });
