# oneREPORT Chatbot — Clarification Logic

## What This Document Covers

This is the most detailed specification of the clarification gate (run_batched_clarify), which is the heart of the V7.1 system. It covers how the gate works, the priority stack that determines what gets resolved and how, the confirm/edit UI, date derivation, the contradiction pre-probe, and the 0-row diagnosis that runs post-execution.

---

## Why the Clarification Gate Exists

SQL requires precision that natural language does not provide. "Show me commissions paid to sales reps" leaves open: which metric, which reps, which payment status, which time period. The gate exists to close those gaps in a structured and transparent way, using catalog-backed options rather than model invention.

---

## Clarification Flow

> Replace with Excalidraw diagram. Blocks and connections:

**Blocks:**
- User question
- Ambiguity map (9 verdicts)
- Carry forward clear verdicts (label lookup)
- Apply role scope (hard limits)
- Apply CONFIG_DEFAULTS
- Apply role soft defaults
- Auto-resolve open categories (LLM, confidence gate)
- Ask remaining low-confidence categories
- Confirm/edit gate
- Rebuild derived (date_column + must_tokens + conds)
- Build resolved contract
- SQL generation

**Connections:**
- User question to Ambiguity map
- Ambiguity map to Carry forward clear verdicts
- Carry forward to Apply role scope
- Role scope to Apply CONFIG_DEFAULTS
- CONFIG_DEFAULTS to Apply role soft defaults
- Role soft defaults to Auto-resolve open categories
- Auto-resolve (high/medium) to Confirm/edit gate
- Auto-resolve (low confidence) to Ask remaining
- Ask remaining to Confirm/edit gate
- Confirm/edit gate to Rebuild derived
- Rebuild derived to Build resolved contract
- Build resolved contract to SQL generation

---

## Resolution Priority Stack

Every category goes through this stack in order. The first source that produces a value wins.

### Step 1 — Explicit question statements (clear verdicts from the ambiguity mapper)

If the ambiguity map returned status=clear for a category, that value is carried forward. The label is looked up from the CLARIFY_LOOKUP options catalog using three matching strategies in order: sql fragment match, label text match, option key match. The key match (e.g. matching raw value "3" to option key "3") was added to fix the panel display issue where "metric: 3" was showing instead of "metric: Approved payments received."

### Step 2 — Role scope (hard limits)

The active role's scope dict (from ROLES[USER_ROLE]["scope"]) is converted to labeled SQL fragments via _role_scope(). These overwrite anything from step 1. A question cannot widen a role's scope.

If the question asked for a value that conflicts with the scope, a red warning panel is shown: "Your question asked for X, but your role is limited to Y."

contact_id scope: if a role has scope={"contact_id": N}, this becomes a rep_scope entry with sql fragment `contact."Contact_Id" = N`. If contact_id is None, the system fails closed: scope becomes `1 = 0` (zero rows) with a red warning to update the config.

Locked items are tracked in a set. They appear in the confirm panel but are excluded from the edit list.

### Step 3 — CONFIG_DEFAULTS

User's standing config (six keys: product, division, employment, payment_status, timeframe, metric). Applied if the category is still open and not not_applicable.

_apply_config checks that the default is still compatible with the question's ambiguity verdict before applying. If the question clearly points elsewhere, the default is not forced.

### Step 4 — Role soft defaults

The active role's defaults dict (ROLES[USER_ROLE]["defaults"]). These are softer than scope: they save the user from answering the same question every day but can be overridden in the edit gate. Applied to categories still open after step 3, skipped if the category is not_applicable.

### Step 5 — Auto-resolve

If AUTO_RESOLVE=True and categories remain open, _propose_assumptions makes one LLM call.

The call receives:
- a menu of available options per open category
- the relevant_keys hints from the ambiguity mapper (the mapper's suggestion about which options are plausible)
- _grounding_block: synonym entries from _schema_synonyms that match the question + column descriptions from _schema_columns for each option's required columns

The model returns one assumption per category: option_key, confidence (high/medium/low), reason.

High and medium confidence assumptions are adopted. Low confidence categories are added to the ask list instead.

If AUTO_RESOLVE=False, all open categories go directly to step 6.

AUTO_RESOLVE_DEBUG=True shows the raw proposals in a dim panel before the confidence gate is applied.

### Step 6 — Ask remaining

Any category still open after all of the above goes through the existing ask flow: _print_form displays the options, _read_answer collects the input.

_read_answer handles: valid key press, blank Enter (defaults to option 1 with visible confirmation), invalid numeric input (e.g. "22" when max is 10 — shown as a yellow warning and defaulted to option 1).

---

## Confirm/Edit Gate

After all categories are resolved from steps 1-6, the gate shows one panel. Format:

```
Signed in as: [role label]

  metric          Approved payments received   assumed
                  "paid" maps to approved payments received
  product         Roofing only   you chose
  division        All divisions   assumed
                  no specific division is mentioned
  employment      All reps including former   assumed
  payment status  Approved only   assumed
```

Source tags: locked (red), from your question (green), your default (cyan), role default (cyan), assumed (yellow), you chose (green).

Press Enter to run. Press e to open the editor.

The editor shows only non-locked items as a numbered list. Admin types comma-separated numbers to pick which to change. Each picked category shows its full option list. After answering, the gate re-renders the full panel.

After any edit to product, division, or timeframe, date_column is re-derived live so the panel reflects the correct date before the user confirms.

---

## _rebuild_derived (Post-Edit Recompute)

After the gate returns, _rebuild_derived runs on the final resolutions:

1. Recomputes date_column using _derive_date_column (sql-fragment based, not label string based)
2. Recomputes must_tokens: distinctive substrings (quoted literals, column names, numeric ids) from role-scope fragments that must survive into the final SQL
3. Returns fresh must and the updated resolutions

The contradiction probe conditions (conds) are also recomputed at this point from the final resolutions, so the probe and post-execution diagnosis always reflect what the user actually confirmed, not an earlier pre-edit state.

---

## Date Column Derivation

_derive_date_column checks product and division SQL fragments (not labels) in this order:

1. "outreach" in division_sql: Demo_Date
2. "direct" or "traditional" in division_sql: Actual_Install_Date
3. "battery only" in product_label exactly: Battery_Install_Date
4. "roofing only" or "roof only" in product_label exactly: Roofing_Install_Date
5. "r&r" or "reinstall" in product_label: Reinstall_Date
6. All else (Solar, Solar+Battery, All products): Actual_Install_Date

The label check for battery and roofing uses the exact option label ("Battery only"), not a substring of the SQL fragment. This prevents "Solar + Battery" (whose label contains "Battery") from incorrectly mapping to Battery_Install_Date.

date_column is only set in resolutions when the timeframe is a real date range (not all-time). If the user edits timeframe to all-time in the gate, date_column is removed. If they edit back to a real range, it is re-added.

---

## Timeframe Fallback

When date_window is ambiguous and no default or config is set:

- sales_rep role: `>= '[today minus 61 days]'` (last approximately 2 months)
- All other roles: `BETWEEN 'YYYY-01-01' AND 'YYYY-12-31'` (current year)

All-time is opt-in. To get it: say "all time" in the question (mapper will mark date_window=clear with empty start/end), or set CONFIG_DEFAULTS["timeframe"] = "All time".

---

## Resolved Contract (RESOLVED TEXT)

After the gate, a numbered text block is built and stored as resolvedText in state. This is the first thing the SQL generation agent reads.

Format:
```
RESOLVED FOR THIS QUESTION — REQUIRED SQL ELEMENTS.
The final query MUST honour every numbered line. These OVERRIDE the GUIDANCE section.
Lines marked ACCESS CONTROL are mandatory.
  1. metric = Approved payments received  ->  the SQL MUST use: SUM(payment."Amount") with payment_status join
  2. product = Roofing only  ->  the SQL MUST use: opportunity."Product_Category" ILIKE '%Roof%'
  3. division = All divisions  ->  do NOT add any division filter/condition
  4. employment = All reps including former  ->  do NOT add any employment filter/condition
  5. payment status = Approved only  ->  the SQL MUST use: payment_status."Payment_Status_Name" = 'Approved'
  6. date filter MUST be: opportunity."Actual_Install_Date" BETWEEN '2026-01-01' AND '2026-12-31'
```

ACCESS CONTROL lines (from role scope) carry an additional tag and the requirement to never widen, drop, or OR-around them.

---

## Contradiction Pre-Probe

After resolutions are finalized, _resolution_conditions extracts SQL-safe conditions from the resolved categories. _probe_count runs a COUNT(*) against the real database.

The probe base table depends on what the conditions reference:
- If conditions include ps./pt./p. aliases (payment table conditions): uses _PROBE_BASE_PAYMENT which joins payment, payment_status, payment_type, commission, contact, opportunity
- Otherwise: uses _PROBE_BASE (opportunity, commission, contact)

rep_scope conditions (contact_id pins) are included in the probe. payment_status conditions are now included in the probe (they were skipped in V7, which meant payment-related contradictions went undetected before SQL generation).

If the probe returns 0: a yellow warning panel appears before SQL generation starts. The query still runs. The warning text identifies the combination as likely impossible.

---

## 0-Row Diagnosis

If execution returns 0 rows, _diagnose_zero runs:

1. Calls _diagnose_zero_sql which parses the actual executed SQL.
2. Separates predicates into scope predicates (Contact_Id pins, 1=0) and choice predicates (everything else).
3. Applies scope predicates first and checks whether scope alone yields 0 rows. If yes, reports an access scope issue separately, not a wrong filter.
4. Iteratively adds choice predicates and runs COUNT(*) at each step. Reports the first predicate that causes the count to collapse to 0.
5. Falls back to the probe-condition loop if the SQL parsing step fails.

This logic means the diagnosis works on the actual final SQL, including conditions the SQL agent added independently of the clarification set. It also never blames a role scope restriction as a user-fixable filter.

---

## ROLES and Access Control

The active role is set by USER_ROLE (default "admin"). Six roles are defined:

| Role | Scope (hard) | Soft defaults |
|---|---|---|
| admin | None (sees everything) | None |
| cxo | None | All products, All divisions, Active reps, Approved only, This year |
| vp_traditional | division=Traditional | Active reps, This year |
| vp_outreach | division=Outreach | Active reps, This year |
| regional_manager | division=Direct | Active reps, Last quarter |
| sales_rep | contact_id=N (own records) | Active reps, Approved only, Last 90 days |

Scope is enforced in the clarification gate (locked, overwrites step 1 if needed) and verified post-generation via mustTokens. If the SQL agent drops a scope predicate, the must_token check triggers a regeneration with a targeted correction message.

The sales_rep role's contact_id must be set to the actual rep's Contact_Id before use. The default value (357596) is a demo value from the sample dataset. If set to None, the system fails closed with 1=0 scope.

whoami() shows: role label, hard scope items, soft defaults, and a "Decided per question" list of categories that are not covered by scope or defaults and will be auto-resolved or asked each time.
