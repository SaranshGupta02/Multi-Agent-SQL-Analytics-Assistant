# One Report — Commissions Chat

A **chat-with-your-data** app for sales-commission analytics. It queries the client's
**real commission data live in Supabase (PostgreSQL)** and answers natural-language questions
with tables, charts, and summaries — powered by a LangGraph multi-agent flow over OpenAI reasoning models.

## What's inside

- **Live Supabase Postgres** — the app connects directly to the client's database (no local
  DB to build). The commission data is modelled as **13 related tables** (`commission`,
  `payment`, `contact`, `opportunity`, `plan_header`, `contact_plan`, lookups, …) with foreign
  keys. The schema (tables, columns, relationships) is introspected at startup, so the agent
  auto-adapts to whatever is loaded.
- **Chat (`/`)** — a streaming UI that answers *only* from the database. It features:
  - **Sleek Production UI:** A polished chat experience with subtle indicators, a smooth "Thinking..." text loader, and perfectly animated, morphing Follow-up (`+`) buttons.
  - **Dev Mode / Analytics:** When enabled, exposes a live "agent activity" trail, a **Workflow** button showing the agent flow as an animated diagram, and a **token + cost** breakdown per answer.
  - **Rich Responses:** Displays tables, charts, KPIs, summaries, and follow-up chips.
  - **Plan Confirmation:** A confirmation step on complex queries ensures accuracy before execution.
- **Data Explorer (`/data`)** — browse every table with pagination, plus a **Schema**
  tab: a zoomable entity-relationship diagram of all tables and their foreign keys.

## Prerequisites

- **Node 18+**.
- An **OpenAI API key**.
- A **Supabase Postgres** connection string (Transaction pooler, IPv4) with the commission
  data loaded.

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Configure the environment. Copy `.env.example` to `.env` and configure the following variables:

   ```bash
   cp .env.example .env
   ```

   ```ini
   # .env
   OPENAI_API_KEY=sk-...
   
   # Supabase → Project Settings → Database → Connection string → "Transaction pooler"
   SUPABASE_DB_URL=postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres
   
   # UI Mode (set to 'true' to show Workflow button, usage stats, and full agent process trails)
   NEXT_PUBLIC_DEV_MODE=false
   ```

   The app queries this Supabase Postgres database **live** — there is no local DB to build.
   The schema (tables, columns, relationships) is read from the database at startup, so the
   agent auto-adapts to whatever is loaded there.

3. Run the app:

   ```bash
   npm run dev
   # open http://localhost:3000
   ```

## Data

The commission data lives in **Supabase (PostgreSQL)** and is queried live — nothing to build
locally. One-time upload scripts (from the client's export into Supabase) live under
`colab_supabase/`. The app reads the schema from the database at startup.

## How the chat agent works (LangGraph)

`POST /api/chat` runs a compiled LangGraph `StateGraph` and streams newline-delimited
JSON events to the browser (each step shows up live in the UI):

1. **Routing agent** (default: `gpt-5.4`) reads a compact table **catalog** and classifies the
   message (`query` / `clarify` / `answer` / `refuse`), picking the minimal tables. It also
   asks a **time-scope follow-up** when a question is under-scoped (the data spans years and
   includes former employees), and flags whether the query is **complex**.
2. **Schema lookup** auto-expands the chosen tables with related (FK) tables, so only the
   relevant tables' full schema is loaded — not the whole database.
3. **Plan gate** — for complex/low-confidence queries, it restates the intent + assumptions
   in plain English and waits for the user's **Yes / Edit** confirmation before spending
   SQL tokens. Simple queries skip this.
4. **SQL agent** (default: `gpt-5.4`) writes one read-only `SELECT`. It can **request more tables**
   if it needs them (and loop back).
5. **Validation** guards the SQL (SELECT-only, single statement, LIMIT, no `SELECT *` on the
   big table) and dry-runs it (no rows scanned). A failed query is repaired.
6. **Query** runs it on a read-only connection (capped at 200 rows).
7. **Synthesis** (in parallel) picks the best **artifact**, streams a markdown **summary**,
   and suggests **follow-ups**. Finally a **token + cost** summary is emitted (per agent).

### Safety / guardrails

- Off-topic questions are refused at the router — the assistant only answers from the DB.
- Generated SQL is validated (`SELECT`-only, single statement, no DDL/DML), dry-run with
  `EXPLAIN`, and capped with a `LIMIT` (max 200 rows). A failed query is repaired and retried.

Models default to OpenAI reasoning models (e.g., `gpt-5.4`) and are configurable via env (`OPENAI_ROUTER_MODEL`,
`OPENAI_SQL_MODEL`, `OPENAI_SYNTH_MODEL`). Note: Reasoning models pass `reasoning_effort` instead of `temperature`.

## Project layout

```text
colab_supabase/                             one-time upload scripts (export → Supabase)
src/lib/db.ts                               Supabase Postgres pool, introspection, row caps
src/lib/sql-guard.ts                        SELECT-only validation
src/lib/table-meta.ts                       table descriptions (shared)
src/lib/agent/                              schema (dynamic), models, LangGraph graph,
                                            clarify lookup + resolution tools, synthesis, usage
src/app/api/chat/                           streaming chat endpoint
src/app/api/tables/ + api/schema/           data-explorer + ER-diagram endpoints
src/components/                             Nav, Chart (SVG), DataTable, SchemaCanvas
src/components/chat/                        chat UI, activity trail, WorkflowDiagram
src/app/page.tsx                            chat page
src/app/data/page.tsx                       data explorer (Schema)
```
