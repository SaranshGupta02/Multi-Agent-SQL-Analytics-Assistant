# oneREPORT Chatbot — Agent Flow

## What This Document Covers

This is a step-by-step walkthrough of what actually happens inside the system from the moment a user submits a question to the moment they see an answer. The goal is to make the runtime behavior fully traceable for both the dev team and the client's technical reviewers.

---

## Flow Diagram

> Replace with Excalidraw diagram. Blocks and connections:

**Blocks (sequential, with loops):**
- Start
- route_node
- load_schema_node
- ambiguity_map_node
- clarify_node (includes auto-resolve + confirm/edit gate)
- generate_sql_node
- validate_sql_node
- sql_review_node
- execute_sql_node
- result analysis (decide_artifact + write_summary + suggest_followups)
- End

**Connections:**
- Start to route_node
- route_node to load_schema_node (action=query)
- route_node to End (action=answer or refuse)
- load_schema_node to ambiguity_map_node
- ambiguity_map_node to clarify_node
- clarify_node to generate_sql_node
- generate_sql_node to validate_sql_node
- validate_sql_node back to generate_sql_node (on failure, attempts < 3)
- validate_sql_node to sql_review_node (on pass)
- sql_review_node to execute_sql_node (on approve)
- execute_sql_node back to generate_sql_node (on error, retry remaining)
- execute_sql_node to result analysis (on rows returned)
- execute_sql_node to 0-row diagnosis (on 0 rows)
- 0-row diagnosis to End
- result analysis to End

---

## Stage-by-Stage

### 1. route_node

One LLM call using RouterSchema structured output. The model receives the full table catalog, synonym map, and time context. It returns:

- action: query / answer / refuse
- tables: initial table list
- complex: boolean
- table_confidence: high / low (logged, never triggers clarify)

Important: the router never clarifies. It routes everything that could be a data question to `query` and lets the downstream stages handle ambiguity. This was a deliberate change in V7 to eliminate the double-pass waste that happened when the router sent questions to clarify before SQL was ready.

Refuse cases: projections and forecasts ("will earn", "projected"), undefined business terms not in the synonym map.

### 2. load_schema_node

No LLM call. Walks the FK graph (real FKs from SQLAlchemy inspector + synthetic FKs from _schema_synthetic_fks) up to 2 hops from the router's initial table list. Produces schemaTables, the expanded set used throughout SQL generation.

### 3. ambiguity_map_node

One LLM call using AmbiguityMap structured output. Evaluates all 9 categories simultaneously: metric, product, division, employment, rep_role, stage, location, payment_status, date_window. Each gets a verdict of clear / ambiguous / not_applicable plus relevant_keys (suggested option subset) and a reason string.

Notable rules baked into the prompt:
- stage is ambiguous only if the question uses pipeline words
- payment_status is ambiguous only for payment/received/outstanding language
- product, division, rep_role are not_applicable when the question names a specific payment type (demo bonus, advance, contract bonus)
- date_window: clear means the mapper also fills start and end as ISO dates, which get used directly

### 4. clarify_node (run_batched_clarify)

No additional LLM calls unless auto-resolve is on. This is the largest single function in the codebase. It runs in priority order:

**Priority 1 — Question explicit statements.** Mapper's clear verdicts are carried forward with label lookup (not raw keys).

**Priority 2 — Role scope.** Hard limits from the active ROLES entry overwrite everything above. A question cannot widen a role's access. If the question asked for All reps but the role only permits the rep's own records, the scope wins and the user sees a red warning panel.

**Priority 3 — CONFIG_DEFAULTS.** User-configured standing answers applied silently.

**Priority 4 — Role soft defaults.** The role's defaults dict fills remaining open categories.

**Priority 5 — Auto-resolve.** If AUTO_RESOLVE=True and categories are still open, one LLM call (_propose_assumptions) proposes an option key + confidence + reason per category. High and medium confidence proposals are adopted. Low confidence still gets asked.

**Priority 6 — Ask.** Anything still open after all of the above is shown in a batched panel using the old ask flow.

After all resolutions are collected, the confirm/edit gate shows everything in one panel. Admin presses Enter to run or e to open the editor (numbered list, comma-separated selection). Locked items (role scope) are visible but not editable.

After the gate, _rebuild_derived recomputes date_column from the final product/division using SQL fragments (not labels), and recomputes must_tokens. conds (the contradiction probe conditions) are also recomputed here, so they always reflect the post-edit state.

The function returns a 4-tuple: (resolved_text, resolutions, must_tokens, conds).

Date column derivation uses SQL fragments not label strings. "Solar + Battery" maps to Actual_Install_Date, not Battery_Install_Date, because its sql fragment does not contain "battery_install_date".

Timeframe fallback when nothing is stated: sales_rep role gets last 2 months, everyone else gets this year. All-time is opt-in only (state it explicitly or set it in CONFIG_DEFAULTS).

### 5. generate_sql_node

Tool-calling LLM loop. The model receives:
- RESOLVED BY THE USER block at the top of the system prompt (highest priority)
- schema_for(schemaTables) which includes the full GUIDANCE block, synonym map, column descriptions, SQL rules, division date rules, sentinel guard, metric/table exclusivity rule
- 9 get_* data fetcher tools
- get_column_values tool (queries DISTINCT values from any live column)

SQL RULES now include Rule 0 (boolean columns must use = TRUE / = FALSE, never = 1 / = 0) which prevents the retry that was happening on Commission_Finalized and Is_Deleted.

After SQL is extracted, the must_tokens post-check verifies every resolved constraint survived into the final SQL. Missing tokens force a regeneration with a targeted correction message.

Max 3 generation cycles total.

### 6. validate_sql_node

Three-stage check: regex (SELECT-only, no DML, LIMIT enforced), _preflight (column name hallucination detection against the live schema), EXPLAIN (dry run on Supabase). Any failure returns to SQL generation.

### 7. sql_review_node

Displays the SQL in a yellow panel. Auto-approved in the current driver (the human review gate exists in the graph but the driver calls execute_sql_node directly after the panel is shown). The review panel is still valuable as a transparency step.

### 8. execute_sql_node

Runs run_select() against Supabase. On 0 rows, calls _diagnose_zero which:
1. Tries _diagnose_zero_sql: peels top-level WHERE predicates from the actual SQL one by one, runs COUNT(*) at each step, identifies which filter collapsed the result to zero.
2. Access-control predicates (Contact_Id pins, 1=0) are applied first and never blamed as the culprit. If scope alone yields 0 rows, a separate message explains it.
3. Falls back to probe-condition loop (_diagnose_zero) if SQL peeling doesn't work.

### 9. Result analysis

Three LLM calls in sequence: decide_artifact (picks table/bar/line/pie/metric), write_summary (2-4 sentence business-language summary), suggest_followups (3 follow-up questions). Each gets DISPLAY_ROW_CAP=15 rows max to keep prompt size controlled.

---

## Retry Budgets

| Loop | Max cycles | Trigger |
|---|---|---|
| SQL generation | 3 total | validation failure, execution error, must_token mismatch |
| Execution retry | built into after_execute edge | execution error with attempts < 3 |

---

## Token and Cost Profile (observed on real dataset)

| Query type | Tokens | Cost | Time |
|---|---|---|---|
| Simple payment query (no edit) | ~15k | ~$0.04 | ~20s |
| Commission query with edit + retry | ~21k | ~$0.07 | ~38s |
| Large join query (200 rows) | ~51k | ~$0.08-0.12 | ~39s |

The boolean = integer retry (now fixed by Rule 0) was adding ~25k tokens and ~15s to any query touching Commission_Finalized or Is_Deleted.

---

## State Keys Reference

Key state fields passed through GraphState:

| Key | Set by | Used by |
|---|---|---|
| question | driver | all nodes |
| decision | route_node | after_route, render |
| tables | route_node | load_schema_node |
| schemaTables | load_schema_node | generate_sql_node |
| ambiguityMap | ambiguity_map_node | clarify_node |
| resolvedText | clarify_node | generate_sql_node |
| resolutions | clarify_node | generate_sql_node, render |
| mustTokens | clarify_node | generate_sql_node post-check |
| probeConds | clarify_node | execute_sql_node 0-row diagnosis |
| sql | generate_sql_node | validate, review, execute |
| sqlError | validate/execute | after_validate/execute edges |
| result | execute_sql_node | render |
| attempts | generate_sql_node | after_validate, after_execute |
