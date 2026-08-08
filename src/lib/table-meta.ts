// One-line, human descriptions per table (covers both the flat and normalized models).
// Shared by the data-explorer list, the schema visualizer, and the API.
export const TABLE_DESCRIPTIONS: Record<string, string> = {
  // flat model (db:import)
  // normalized model (db:importall)
  contact: "Salespeople (reps): id, name, sales division.",
  opportunity: "Deals — system size, lead source, territory, finance partner, dates.",
  plan_header: "Compensation plans (lookup).",
  contact_plan: "Which plan a rep is on — links a rep to a plan.",
  commission_type: "Commission type lookup (Direct, Outreach, Roof, Bonus, …).",
  commission_rule: "Commission rule lookup (~329 named rules).",
  commission_rule_trigger: "Role that triggered the commission (Trinity Salesperson, …).",
  payment_type: "Payment type lookup (Install Payment, Outreach Demo, Reclaim, …).",
  payment_status: "Payment status lookup (Approved, Rejected, Created, On Hold, …).",
  commission: "Commissions — one row per Commission_Id; the hub linking rep, deal, plan, type, rule.",
  payment: "Payments against commissions — amount, type, status. A commission can have several.",
  // shared
  application_metadata: "Field glossary / metadata configuration (reference).",
};

// Friendly, plain-English explanations for newcomers — shown in the schema sidebar.
export const TABLE_HELP: Record<string, string> = {
  contact:
    "The salespeople. Each row is one rep — their name and which sales team they belong to. Whenever a report mentions a rep's name, it comes from here.",
  opportunity:
    "The actual solar deals sold to homeowners. Each row is one deal: how big the system is, where it is, how the customer financed it, and the important dates (demo, contract signed, installed). This is the only table with dates, so any 'over time' question relies on it. Note: many commissions are bonuses with no deal, so not every commission links here.",
  plan_header:
    "The list of pay plans the company offers (e.g. 'Direct Standard Plan'). A plan is the rulebook that decides how a rep earns commission.",
  contact_plan:
    "Connects a rep to the pay plan they work under. A rep can be on more than one plan over time, so each rep-and-plan pairing gets its own row.",
  commission:
    "The heart of the data. Each row is one commission a rep EARNED. It ties together who earned it, the deal it came from (if any), the plan, and the reason it was paid — plus the dollar amount earned.",
  payment:
    "How a commission actually gets PAID OUT. One commission can be paid in several pieces (some now, some later, or clawed back), so each payout is its own row with its own amount and status.",
  commission_type:
    "A short list of commission categories (Direct, Outreach, Roof, Bonus…). The big tables store a code; this turns that code into a readable word.",
  commission_rule:
    "The specific named rule that calculated a commission (there are about 329 of them).",
  commission_rule_trigger:
    "The role that earned the commission — the main salesperson, a lead generator, a roofer, and so on. One deal can pay several people in different roles.",
  payment_type:
    "The kind of payout (Install Payment, Outreach Demo, Reclaim/clawback, Bonus…).",
  payment_status:
    "Where a payout stands: Approved means actually paid; others are Rejected, Created, or On Hold.",
  application_metadata:
    "Behind-the-scenes settings the app uses — a glossary mapping internal field codes to their real names. It describes the data; it isn't business data you'd report on.",
};
