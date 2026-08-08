# oneREPORT Chatbot — Architecture Overview

## What This Is

The oneREPORT chatbot converts plain-language reporting questions into validated PostgreSQL queries, runs them against the Supabase reporting database, and returns answers in business language. It is not a generic conversational bot. Every step is governed: the system knows what it can and cannot ask, what SQL it will and will not run, and how to explain an empty result rather than silently returning nothing.

The codebase runs as a Colab notebook (V7.1) and is structured as a LangGraph state machine with typed state passing between nodes. Each node has a single responsibility. Nothing is monolithic.

---

## Layer Summary

| Layer | What it does |
|---|---|
| User interaction | Question input, assumption confirmation, edit gate, SQL review |
| LangGraph orchestration | State machine wiring nodes and edges with controlled retry loops |
| Schema and business logic | Category catalog, role definitions, auto-resolve engine, defaults |
| SQL generation and validation | Tool-calling agent, preflight checks, EXPLAIN-based dry run |
| Database execution and diagnosis | Supabase query, 0-row narrowing, result interpretation |

---

## Architecture Diagram

> Replace with Excalidraw diagram. Blocks and connections:

**Blocks (left to right, top to bottom):**
- User / Admin
- Question Input
- Routing Agent (LLM, RouterSchema structured output)
- Schema Lookup (FK graph expansion)
- Ambiguity Map (LLM, AmbiguityMap structured output)
- Clarification Gate (Python + optional LLM auto-resolve)
- SQL Generation Agent (tool-calling LLM loop)
- SQL Validation (regex + EXPLAIN)
- Human SQL Review (console gate)
- SQL Execution (Supabase)
- 0-Row Diagnosis
- Result Analysis + Summary (LLM)
- Final Answer

**Connections:**
- User to Question Input
- Question Input to Routing Agent
- Routing Agent to Schema Lookup (action=query path)
- Routing Agent to Final Answer (action=answer or refuse)
- Schema Lookup to Ambiguity Map
- Ambiguity Map to Clarification Gate
- Clarification Gate to SQL Generation Agent
- SQL Generation Agent to SQL Validation
- SQL Validation back to SQL Generation Agent (on failure, max 3 cycles)
- SQL Validation to Human SQL Review (on pass)
- Human SQL Review to SQL Execution (on approve)
- SQL Execution to 0-Row Diagnosis (on 0 rows)
- SQL Execution back to SQL Generation Agent (on error, retry remaining)
- SQL Execution to Result Analysis (on rows returned)
- 0-Row Diagnosis to Final Answer
- Result Analysis to Final Answer

**Side labels:**
- Schema Lookup: reads _schema_dictionary, _schema_columns, _schema_synonyms, _schema_synthetic_fks from Supabase meta tables
- Clarification Gate: reads CLARIFY_LOOKUP catalog, ROLES config, CONFIG_DEFAULTS
- SQL Generation Agent: uses 9 get_* tools + get_column_values tool

---

## Key Design Decisions

**Typed state, not dicts.** GraphState is a TypedDict. Every node receives and returns typed slices. This makes the flow auditable and prevents silent key drift between nodes.

**LLM calls are counted and scoped.** The system makes at most 4-5 LLM calls per question: route, ambiguity map, auto-resolve (optional), SQL generation, and the result analysis trio. Each call has a specific schema or instruction set. No open-ended generation.

**Business meaning is catalog-driven, not invented.** The clarification gate only presents options that exist in CLARIFY_LOOKUP and pass the schema availability check (_col_exists). If a column was dropped from Supabase, the option that depends on it disappears automatically.

**Role scope is enforced twice.** Role-based access control (e.g. a sales rep seeing only their own records) is injected into the RESOLVED contract sent to the SQL agent, and then verified post-generation via mustTokens. If the SQL agent drops a scope predicate, the system forces a regeneration.

**SQL never reaches the database unvalidated.** Every query passes regex checks (SELECT-only, no DML keywords, LIMIT enforced), preflight hallucination detection (_preflight checks column names against the live schema), and PostgreSQL EXPLAIN before human review.

---

## Current Stack

| Component | Technology |
|---|---|
| Notebook runtime | Google Colab |
| State machine | LangGraph |
| LLM | gpt-5.4-mini (all nodes) |
| Database | Supabase (PostgreSQL) |
| ORM / connection | SQLAlchemy + psycopg2 |
| Output rendering | Rich (console), matplotlib (charts) |
| Schema metadata | 4 Supabase meta tables (_schema_dictionary, _schema_columns, _schema_synonyms, _schema_synthetic_fks) |

---

## What Changed in V7.1 vs V7

V7 introduced the clarification gate, the ambiguity mapper, batched questions, and the contradiction pre-probe. V7.1 adds on top of that:

- Role-aware access control (ROLES dict, USER_ROLE, scope enforcement)
- Auto-resolve engine (one LLM call proposes assumptions per category, confidence-gated)
- Confirm/edit gate (single panel, Enter to run, e to edit)
- Role-wise timeframe fallback (reps get last 2 months, others get this year)
- 0-row diagnosis extended to cover payment table filters and access-scope predicates
- date_column lifecycle management (derived from SQL fragments, not label strings)
- Legacy cell compatibility (legacy run_batched_clarify also returns 4-tuple)
