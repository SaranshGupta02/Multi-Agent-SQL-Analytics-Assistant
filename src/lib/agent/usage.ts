// Token + cost accounting across every agent call in a request (inspired by the
// Colab's TokenCostCallback). Prices are USD per 1M tokens — approximate, update as needed.

export type UsageEntry = { agent: string; model: string; input: number; output: number };

const PRICES: Record<string, { in: number; out: number }> = {
  "gpt-5.4-mini": { in: 0.75, out: 4.5 },
  "gpt-5.4": { in: 2.5, out: 12.0 },
  "gpt-4.1": { in: 2.0, out: 8.0 },
  "gpt-4.1-mini": { in: 0.4, out: 1.6 },
  "gpt-4o": { in: 5.0, out: 15.0 },
  "gpt-4o-mini": { in: 0.15, out: 0.6 },
};

function priceFor(model: string): { in: number; out: number } {
  if (model.includes("gpt-5.4-mini")) return PRICES["gpt-5.4-mini"];
  if (model.includes("gpt-5.4")) return PRICES["gpt-5.4"];
  if (model.includes("gpt-4.1-mini")) return PRICES["gpt-4.1-mini"];
  if (model.includes("gpt-4.1")) return PRICES["gpt-4.1"];
  if (model.includes("gpt-4o-mini")) return PRICES["gpt-4o-mini"];
  if (model.includes("gpt-4o")) return PRICES["gpt-4o"];
  return { in: 0, out: 0 };
}

export function costOf(e: { model: string; input: number; output: number }): number {
  const p = priceFor(e.model);
  return (e.input / 1e6) * p.in + (e.output / 1e6) * p.out;
}

export type AgentUsage = { agent: string; model: string; input: number; output: number; cost: number };
export type UsageSummary = {
  perAgent: AgentUsage[];
  totalInput: number;
  totalOutput: number;
  totalTokens: number;
  costUsd: number;
};

/** Merge entries by agent (summing retries) and compute per-agent + total cost. */
export function summarizeUsage(entries: UsageEntry[]): UsageSummary {
  const byAgent = new Map<string, AgentUsage>();
  for (const e of entries) {
    const cur = byAgent.get(e.agent) ?? { agent: e.agent, model: e.model, input: 0, output: 0, cost: 0 };
    cur.input += e.input;
    cur.output += e.output;
    cur.model = e.model;
    byAgent.set(e.agent, cur);
  }
  const perAgent = [...byAgent.values()].map((e) => ({ ...e, cost: costOf(e) }));
  const totalInput = perAgent.reduce((s, e) => s + e.input, 0);
  const totalOutput = perAgent.reduce((s, e) => s + e.output, 0);
  const costUsd = perAgent.reduce((s, e) => s + e.cost, 0);
  return { perAgent, totalInput, totalOutput, totalTokens: totalInput + totalOutput, costUsd };
}

type WithUsage = {
  usage_metadata?: { input_tokens?: number; output_tokens?: number };
  response_metadata?: { tokenUsage?: { promptTokens?: number; completionTokens?: number } };
};

/** Pull token counts off a LangChain message (raw AIMessage or final stream chunk). */
export function usageOf(agent: string, model: string, raw: unknown): UsageEntry | null {
  const m = raw as WithUsage | null | undefined;
  const um = m?.usage_metadata;
  if (um && (um.input_tokens || um.output_tokens)) {
    return { agent, model, input: um.input_tokens ?? 0, output: um.output_tokens ?? 0 };
  }
  const tu = m?.response_metadata?.tokenUsage;
  if (tu) return { agent, model, input: tu.promptTokens ?? 0, output: tu.completionTokens ?? 0 };
  return null;
}
