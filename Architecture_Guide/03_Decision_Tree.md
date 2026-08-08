# oneREPORT Chatbot — Decision Tree

## What This Document Covers

The system makes a series of discrete decisions rather than one large model response. This document maps out every branching point so the dev team and the client's tech reviewers can trace how a given question reaches its outcome.

---

## Top-Level Decision Tree

> Replace with Excalidraw diagram. Blocks and connections:

**Blocks:**
- User question
- Is it a data question? (diamond)
- Not a data question: return direct answer
- Refuse: projection/forecast, undefined term
- Load schema
- Build ambiguity map
- Any category ambiguous?
- Auto-resolve open categories (confidence gate)
- Ask remaining low-confidence or unresolvable categories
- Confirm/edit gate
- Generate SQL
- Validation pass?
- Human SQL review
- Approved?
- Execute SQL
- Execution succeeded?
- Any rows returned?
- Diagnose 0-row outcome
- Summarize and return answer

**Connections:**
- User question to Is it a data question?
- Is it a data question? No (general) to return direct answer
- Is it a data question? No (refused) to Refuse
- Is it a data question? Yes to Load schema
- Load schema to Build ambiguity map
- Build ambiguity map to Any category ambiguous?
- Any category ambiguous? No to Generate SQL
- Any category ambiguous? Yes to Auto-resolve
- Auto-resolve (high/medium confidence) to Confirm/edit gate
- Auto-resolve (low confidence) to Ask remaining
- Ask remaining to Confirm/edit gate
- Confirm/edit gate to Generate SQL
- Generate SQL to Validation pass?
- Validation pass? No (attempts < 3) back to Generate SQL
- Validation pass? No (attempts >= 3) to End
- Validation pass? Yes to Human SQL review
- Human SQL review Approved? No to End
- Human SQL review Approved? Yes to Execute SQL
- Execute SQL Execution succeeded? No (retry remaining) back to Generate SQL
- Execute SQL Execution succeeded? No (no retry) to End
- Execute SQL Execution succeeded? Yes to Any rows returned?
- Any rows returned? No to Diagnose 0-row outcome
- Any rows returned? Yes to Summarize and return answer
- Diagnose 0-row outcome to End
- Summarize and return answer to End

---

## Decision Point Details

### 1. Is it a data question?

The routing agent classifies the question. Outcomes:

- `query` — enters the full analytical flow
- `answer` — the agent can answer it directly (general question, factual lookup, clarification of how the system works)
- `refuse` — question is out of scope

Refuse triggers: anything that requires projecting future values ("will earn", "projected next quarter", "forecast"), undefined business terms not in the synonym map (Forge Counters is the current known example), or explicit instructions to manipulate data.

The router never clarifies. Table confidence=low is logged for visibility but always results in action=query. Clarification is the downstream clarify_node's job, not the router's.

### 2. Build ambiguity map

For each of the 9 categories, the LLM marks: clear / ambiguous / not_applicable.

Rules that reduce noise:

| Category | When it becomes not_applicable |
|---|---|
| stage | Question has no pipeline words (signed, installed, lost, cancelled) |
| payment_status | Question is about commission earned, not payments received |
| product | Question names a payment type (demo bonus, advance) |
| division | Question names a payment type |
| rep_role | Question names a payment type |
| location | Question has no geographic dimension |

date_window when clear: the mapper also resolves the ISO start and end dates directly, so "last year" becomes `2025-01-01 / 2025-12-31` without the SQL agent having to interpret it.

### 3. Auto-resolve confidence gate

_propose_assumptions makes one LLM call proposing an option key and confidence (high / medium / low) per open category. The confidence thresholds:

| Confidence | Behavior |
|---|---|
| high | Adopted silently, shown in panel as "assumed" with reason |
| medium | Adopted silently, shown in panel as "assumed" with reason |
| low | Not adopted, goes to the ask flow instead |

_grounding_block injects real synonym entries and column descriptions into the auto-resolve prompt, so the LLM reasons from the actual database rather than training memory.

If AUTO_RESOLVE=False, all open categories go directly to the ask flow (V7 behavior).

### 4. Confirm/edit gate

After all resolutions are collected, one panel shows the full picture. Sources shown per item: locked / from your question / your default / role default / assumed / you chose.

Locked items (role scope) are displayed but not editable. If you press e, only non-locked items appear in the editor.

After any edit, _rebuild_derived runs immediately: it recomputes date_column from the updated product/division and recomputes must_tokens. If the user edits timeframe from a real range to all-time, date_column is removed. If they edit to a real range, it is added.

### 5. Validation decision

validate_select (regex), _preflight (column hallucination check), dry_run (EXPLAIN). Any failure sends the flow back to generate_sql_node with an error message. After 3 total SQL generation attempts the flow ends.

_preflight catches invented column names before they hit the database. It uses difflib to suggest the closest real column name in the error message to the model.

### 6. Zero-row decision

The system does not return a blank result. It runs _diagnose_zero_sql which:

1. Parses the executed SQL and finds the top-level WHERE predicates
2. Separates access-control predicates (Contact_Id pins, 1=0) from user-choice predicates
3. Applies access-control predicates first and checks whether scope alone yields 0 rows; if so, reports an access/scope issue separately
4. Iteratively adds user-choice predicates and runs COUNT(*) at each step
5. Reports the first predicate that causes the count to drop to 0

This means the diagnosis operates on the actual final SQL, including filters the SQL agent added that were not part of the original clarification set (e.g. payment type filters, commission rule filters).

---

## Decision Examples

**Clean question, minimal clarification:**
`Show me approved demo bonus payments for inactive reps last year`

- Router: query, tables=[payment, payment_type, payment_status]
- Ambiguity map: metric=OK (approved payments), employment=OK (inactive), date_window=OK (last year, resolved to ISO), product/division/rep_role=not_applicable (named payment type)
- Clarification: nothing asked, all assumed or clear
- SQL: direct, no retry

**Ambiguous question, full clarification:**
`Show me commissions paid to sales reps`

- Router: query
- Ambiguity map: metric=?, employment=?, payment_status=?, product=?, division=?
- Auto-resolve: proposes "Approved payments received" for metric (high), "All reps" for employment (medium), others similar
- Confirm gate: admin edits metric and product
- SQL: generated from the refined choices

**Empty result:**
`Show me all PPA bonuses paid to former reps`

- SQL executes successfully
- 0 rows returned
- Diagnosis narrows: removes filters one by one, finds which one (e.g. Commission_Rule_Name LIKE '%PPA Bonus%') collapsed the count
- Returns: "The filter that empties the result: [predicate]"

**Role-scoped question:**
`Show me my commissions this month` (as sales_rep role)

- Router: query
- Role scope: contact."Contact_Id" = 357596 injected as rep_scope
- Clarification: locked item shown in panel, not editable
- must_tokens includes the Contact_Id value
- Post-generation check: if SQL agent dropped the Contact_Id predicate, regeneration is forced
