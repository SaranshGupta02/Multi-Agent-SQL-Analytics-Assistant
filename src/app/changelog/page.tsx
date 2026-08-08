import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Changelog — One Report",
  description: "Version history of the One Report commissions chat.",
};

type Release = {
  version: string;
  date: string;
  current?: boolean;
  features: string[];
  stack: string[];
  issues: string[];
  improve: string[];
};

const RELEASES: Release[] = [
  {
    version: "V8",
    date: "31 Jul 2026",
    current: true,
    features: [
      "Build the table you actually want: add columns from any table already in the query (searchable by name or description across all of them), remove them, drag to reorder, and expand to full screen — no new question needed.",
      "Filter any column with the control that suits it: a tick-list of real values for text, greater/less/between for numbers, and a date picker with Last 30 days / Last 90 days / This year. Filters stack, show as chips, and the totals row follows them.",
      "Saying \"all of them\" now actually means all of them. Choosing All statuses — in the form or in your preferences — could still come back filtered to Approved; that choice is now checked automatically and corrected if the query ignores it.",
      "Follow-up questions build on the last one. Ask for top reps by PPA bonus, then \"now show that per opportunity\", and the division, role and PPA-bonus filter all carry forward instead of resetting to nothing.",
      "Your company's own definitions are now applied as rules, not hints. Overdue, advance commissions, PPA bonus, opportunity not finalized and the rest come from the data dictionary and are enforced on the query — so the same term means the same thing every time.",
      "Payment questions are dated by the payment due date instead of the solar install date, and payments not linked to a commission are no longer silently dropped from the answer.",
      "When a term refers to data that isn't loaded yet — Forge Counter, for example — it says so plainly instead of quietly picking the nearest option and sounding confident.",
      "Dropdown options corrected against the real data: R&R now matches both spellings it's stored under (215 opportunities, not 50), the \"X only\" product filters really do mean only, employment statuses match the values that exist, and the stage list matches the real 11-step ladder.",
      "Charts and drill-down reworked, with Table / Bar / Line / Pie on every result.",
    ],
    stack: [
      "LangGraph + OpenAI gpt-5.4",
      "Live Supabase (PostgreSQL) — full dataset, 77k commissions",
      "Deterministic (non-AI) checks over the generated SQL, so the rules hold even on a weaker model",
      "283 automated tests",
    ],
    issues: [
      "Carried-over answers aren't shown on screen yet — the context follows your follow-up question, but there's no chip telling you which answers were inherited or letting you drop one.",
      "A business term missing from the dictionary altogether still resolves to one of the offered options rather than saying it isn't understood.",
      "About a third of the dictionary's stored definitions aren't runnable SQL, so they're used as guidance only — they need a review pass with the client before they can be enforced.",
      "Two link definitions are missing from the dictionary (payment → commission, commission → opportunity), so the schema can't follow that path on its own.",
      "291 of 402 payments still don't link to a commission, so payment-level reporting remains incomplete.",
      "The same question can still take a slightly different path between runs.",
    ],
    improve: [
      "\"Show me the rows behind this number\" — break any total into the individual records that make it up, without a new query.",
      "Saved and named reports: thumbs-up an answer, name it, and re-run it later without spending tokens.",
      "Make a repeated question take an identical path every time, with a regression harness over the standard question list.",
      "Curate which ID columns appear in the column picker — needs the client's keep/drop list.",
    ],
  },
  {
    version: "V7",
    date: "20 Jul 2026",
    features: [
      "Assume, then confirm: instead of asking you six questions, the agent works out the most sensible answer for each one and shows them together — you press Enter to run, or edit any single choice.",
      "Assumptions are grounded in the client's own data dictionary, business-term synonyms and column descriptions, so they reflect this database rather than a guess. Anything genuinely undecidable is still asked.",
      "Role-aware answers: your role sets both what you're allowed to see (a VP of Traditional can't see Direct) and what you usually want, so most questions need no follow-up at all.",
      "Preferences panel (the gear): pin standing answers for product, division, employment, payment status and time period — including a custom From/To date range.",
      "Export a conversation as Markdown or PDF, with charts preserved.",
      "Result tables you can actually work with: sort, filter, show/hide columns, totals row, and a full CSV download beyond what's shown on screen.",
    ],
    stack: [
      "LangGraph + OpenAI gpt-5.4",
      "Live Supabase (PostgreSQL) — full dataset, 77k commissions",
    ],
    issues: [
      "Role limits are enforced by the app; they should also be enforced in the database (row-level security) before real multi-user rollout.",
      "291 of 402 payments don't link to a commission, so payment-level reporting is still incomplete.",
    ],
    improve: [
      "Add row-level security in Postgres so role limits hold even outside the app.",
      "Get the Forge Counter table from the client — it's the last unmapped business term.",
    ],
  },
  {
    version: "V6",
    date: "16 Jul 2026",
    features: [
      "All the clarification questions are asked together in one form, instead of one at a time with a wait between each — usually a single round, two at most.",
      "The agent checks its own SQL before running it: invented column names, made-up plan or status values, and choices you made that the query ignored are all caught and fixed.",
      "When a result comes back empty, it now tells you which filter emptied it, and warns beforehand if your filters can't match anything together.",
      "Answers only use values that really exist in the database — no more invented plan names or payment types.",
    ],
    stack: [
      "LangGraph batched clarification + OpenAI gpt-5.4",
      "Live Supabase (PostgreSQL)",
    ],
    issues: [],
    improve: [
      "Use the client's full data load so deductions, overrides and club membership can be answered.",
      "Let people save standing answers so the same questions stop coming back.",
    ],
  },
  {
    version: "V5",
    date: "10 Jul 2026",
    features: [
      "The agent maps every ambiguity up front — it asks about each unclear category (metric, rep role, product, division, date…) one at a time before writing SQL, instead of guessing.",
      "Deterministic product → date: the date column is derived from the chosen division/product, so far fewer date questions.",
      "Clarification cards moved above the input box; answered questions collapse into a tidy dropdown.",
    ],
    stack: [
      "LangGraph tool-loop (get_* + ask_user) + OpenAI gpt-5.4",
      "Live Supabase (PostgreSQL)",
    ],
    issues: [],
    improve: [
      "Restore the commission ↔ opportunity key in the live data so the two-table join is exact.",
      "Fold in the team's real reporting questions as the accuracy test set.",
    ],
  },
  {
    version: "V4",
    date: "3 Jul 2026",
    features: [
      "Interactive clarification (human-in-the-loop): when a question is ambiguous, the agent asks with clickable options — one at a time — instead of silently guessing.",
      "Clarifies across all key dimensions now, not just dates — which metric (earned vs paid vs net), which rep role, which division, and which date milestone.",
      "Tool-driven SQL generation grounded in the client's V2.1 data dictionary, with per-answer speed + cost shown.",
    ],
    stack: [
      "LangGraph tool-calling + OpenAI gpt-5.4-mini",
      "Live Supabase (PostgreSQL)",
    ],
    issues: [],
    improve: [
      "Load the remaining source data: active-vs-former reps, payment due dates, and full deduction detail for net commission.",
      "Validate against the questions the team actually asks most.",
    ],
  },
  {
    version: "V3",
    date: "26 Jun 2026",
    features: [
      "Direct Supabase (PostgreSQL) integration via SQLAlchemy + psycopg2 — removed the SQLite migration loop.",
      "Faster routing with a single structured LLM call for low-latency query planning.",
      "Smarter ambiguity handling with confidence-based clarification instead of guessing.",
      "Database-driven data dictionary (tables, columns, synonyms, relationships) stored in Supabase and editable without code changes.",
      "Improved planning for complex and ambiguous business queries with clear, jargon-free explanations.",
    ],
    stack: [
      "LangGraph + OpenAI gpt-5.4-mini",
      "Frontend on the same core tech stack",
    ],
    issues: [],
    improve: [],
  },
  {
    version: "V2",
    date: "23 Jun 2026",
    features: [
      "Time-scope clarification: asks for a period when a question is under-scoped (data spans years + former reps).",
      "Plan confirmation on complex queries: restates intent + assumptions, approve / edit before running.",
      "Token + cost tracking per answer, with a per-agent breakdown.",
    ],
    stack: ["Same core (Next.js + LangGraph + OpenAI gpt-5.4-mini + SQLite)"],
    issues: [
      "Role-level security pending (needs auth first).",
      "Need per-table and per-field descriptions to improve context passing and answer accuracy.",
    ],
    improve: [
      "Role-level security: auth → table allowlist → row-level via views / RLS.",
    ],
  },
  {
    version: "V1",
    date: "19 Jun 2026",
    features: [
      "Chat-with-your-data: ask in plain English, get tables / charts / KPI + summary.",
      "LangGraph multi-agent flow: Router → SQL → Validate → Execute → Synthesize.",
      "Streaming UI with a live agent-activity trail (each step + the generated SQL).",
      "Auto artifact pick (table / bar / line / pie / metric).",
      "Read-only SQL guardrails: SELECT-only, single statement, LIMIT cap, dry-run validation.",
    ],
    stack: [
      "Next.js (App Router) + React + TypeScript + Tailwind",
      "LangGraph + LangChain OpenAI",
      "SQLite via better-sqlite3 (read-only), Zod structured outputs",
    ],
    issues: [
      "Static schema prompt (whole schema dumped) — won't scale to many tables.",
      "No multi-turn result context; follow-ups fragile.",
      "No cost visibility, no plan confirmation, no scope clarification.",
    ],
    improve: [
      "Make schema dynamic + selective (two-stage routing) to scale to many tables.",
      "Add token / cost tracking, plan confirmation, and time-scope clarification.",
    ],
  },
];

const SECTIONS: {
  key: keyof Pick<Release, "features" | "stack" | "issues" | "improve">;
  label: string;
  dot: string;
  chip: string;
}[] = [
  {
    key: "features",
    label: "Main features",
    dot: "bg-[#14416b]",
    chip: "bg-[#eef2f8] text-[#14416b]",
  },
  {
    key: "stack",
    label: "Architecture / tech stack",
    dot: "bg-[#1c7ed6]",
    chip: "bg-[#eaf3fc] text-[#1257a0]",
  },
  {
    key: "issues",
    label: "Issues / limitations",
    dot: "bg-[#e8590c]",
    chip: "bg-[#fdf0e8] text-[#b8460a]",
  },
  {
    key: "improve",
    label: "How to improve",
    dot: "bg-[#0ca678]",
    chip: "bg-[#e7f6f0] text-[#0a7a59]",
  },
];

export default function ChangelogPage() {
  return (
    <div className='flex-1 min-h-0 overflow-y-auto'>
      <div className='mx-auto w-full max-w-3xl px-4 py-10'>
        {/* Header */}
        <div className='mb-10'>
          <span className='inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-xs font-medium text-accent'>
            <span className='w-1.5 h-1.5 rounded-full bg-accent' />
            Product updates
          </span>
          <h1 className='mt-3 text-3xl font-semibold tracking-tight'>
            Changelog
          </h1>
          <p className='mt-2 text-muted max-w-xl'>
            How One Report has evolved — features shipped, the stack behind each
            release, and what we tackled next.
          </p>
        </div>

        {/* Timeline */}
        <ol className='relative space-y-10 border-l border-border pl-8'>
          {RELEASES.map((r) => (
            <li key={r.version} className='relative'>
              {/* node on the timeline */}
              <span
                className={`absolute -left-[39px] top-1 grid place-items-center w-5 h-5 rounded-full ring-4 ring-background ${
                  r.current ? "bg-accent" : "bg-white border-2 border-border"
                }`}
              >
                {r.current && (
                  <span className='w-1.5 h-1.5 rounded-full bg-white' />
                )}
              </span>

              <article className='rounded-2xl border border-border bg-surface shadow-sm overflow-hidden'>
                {/* card header */}
                <div className='flex items-center justify-between gap-3 border-b border-border px-5 py-3.5'>
                  <div className='flex items-center gap-2.5'>
                    <span className='rounded-lg bg-accent px-2.5 py-1 text-sm font-semibold text-white'>
                      {r.version}
                    </span>
                    {r.current && (
                      <span className='rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-medium text-accent'>
                        Latest
                      </span>
                    )}
                  </div>
                  <time className='text-sm text-muted'>{r.date}</time>
                </div>

                {/* card body */}
                <div className='px-5 py-4 space-y-5'>
                  {SECTIONS.map((s) => {
                    const items = r[s.key];
                    if (!items.length) return null;
                    return (
                      <section key={s.key}>
                        <h2 className='flex items-center gap-2 text-sm font-semibold'>
                          <span className={`w-2 h-2 rounded-full ${s.dot}`} />
                          {s.label}
                        </h2>
                        <ul className='mt-2 space-y-1.5 pl-4'>
                          {items.map((item, i) => (
                            <li
                              key={i}
                              className='relative text-[0.92rem] leading-relaxed text-foreground/90 before:absolute before:-left-4 before:top-[0.6em] before:w-1.5 before:h-1.5 before:rounded-full before:bg-border'
                            >
                              {item}
                            </li>
                          ))}
                        </ul>
                      </section>
                    );
                  })}

                  {r.issues.length === 0 && r.improve.length === 0 && (
                    <p className='rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent'>
                      Current release — no open issues logged.
                    </p>
                  )}
                </div>
              </article>
            </li>
          ))}
        </ol>

        <p className='mt-10 text-center text-xs text-muted'>
          One Report · commissions chat — version history.
        </p>
      </div>
    </div>
  );
}
