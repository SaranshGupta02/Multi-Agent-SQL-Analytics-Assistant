type DateOption = {
  label: string;
  column: string;
  who: string;
  note: string;
  triggers?: string[];
};

export type DateContext = {
  label: string;
  note: string;
  options: Record<string, DateOption>;
  default: string;
};

export const DATE_CONTEXT_LOOKUP: {
  context_triggers: Record<string, string[]>;
  commission: DateContext;
  payment: DateContext;
  pipeline: DateContext;
  rep: DateContext;
} = {
  context_triggers: {
    commission: [
      "commission", "earned", "earn", "owed", "reclaim",
      "trigger", "due to rep", "owe"
    ],
    payment: ["paid", "payment", "received", "payout", "disbursed", "sent"],
    pipeline: [
      "stage", "pipeline", "submitted", "pto", "design",
      "scheduled", "created", "complete", "confirmation", "appointment"
    ],
    rep: [
      "hired", "started", "left", "tenure", "employed",
      "headcount", "joined", "terminated"
    ],
  },
  commission: {
    label: "Which date should trigger the commission calculation?",
    note: "Each product and role has its own date column. Picking the wrong one gives a different set of deals and a different total.",
    options: {
      "1": {
        label: "Solar install date",
        column: 'opportunity."Actual_Install_Date"',
        who: "Trinity Salesperson",
        note: "Primary commission trigger for solar. Removing this date causes a reclaim clawback.",
        triggers: ["solar install", "trinity salesperson", "main install"],
      },
      "2": {
        label: "Contract signed date (solar)",
        column: 'opportunity."Date_Contract_Signed"',
        who: "Trinity Salesperson",
        note: "Reps earning contract incentives (before install) use this date.",
        triggers: ["contract signed", "pre-install", "solar contract"],
      },
      "3": {
        label: "Demo date",
        column: 'opportunity."Demo_Date"',
        who: "Lead Generator",
        note: "A populated demo date = money owed to the lead generator.",
        triggers: ["demo date", "lead generator", "demo commission", "outreach"],
      },
      "4": {
        label: "Roofing install date",
        column: 'opportunity."Roofing_Install_Date"',
        who: "Roofing Salesperson",
        note: "Install date for roofing add-on.",
        triggers: ["roofing install", "roof install"],
      },
      "5": {
        label: "Roofing contract date",
        column: 'opportunity."Roofing_Contract_Date"',
        who: "Roofing Salesperson",
        note: "Contract signed date for roofing add-on.",
        triggers: ["roofing contract", "roof contract"],
      },
      "6": {
        label: "Battery install date",
        column: 'opportunity."Battery_Install_Date"',
        who: "Battery Salesperson",
        note: "Install date for battery add-on.",
        triggers: ["battery install"],
      },
      "7": {
        label: "Battery contract date",
        column: 'opportunity."Battery_Contract_Date"',
        who: "Battery Salesperson",
        note: "Contract signed date for battery add-on.",
        triggers: ["battery contract"],
      },
      "8": {
        label: "R&R install date",
        column: 'opportunity."Reinstall_Date"',
        who: "R&R Salesperson",
        note: "Re-roof / reinstall product install date.",
        triggers: ["r&r", "reinstall", "re-roof", "rr install"],
      },
      "9": {
        label: "LOI signed date",
        column: 'opportunity."Date_LOI_Signed"',
        who: "Prime Closer",
        note: "Prime Reps only — Letter of Intent.",
        triggers: ["loi signed", "loi date", "letter of intent", "prime closer"],
      },
      "10": {
        label: "Win back date",
        column: 'opportunity."Win_Back_Date"',
        who: "Account Executive",
        note: "Triggers Winback Bonus to Account Executive.",
        triggers: ["winback", "win back", "account executive"],
      },
      "11": {
        label: "All solar dates (install + contract combined)",
        column: '(opportunity."Actual_Install_Date" OR opportunity."Date_Contract_Signed")',
        who: "Any solar rep",
        note: "All solar commission activity regardless of install vs contract trigger.",
        triggers: ["all solar", "solar total"],
      },
      "12": {
        label: "All install dates (solar + roofing + battery + R&R)",
        column: '(opportunity."Actual_Install_Date" OR opportunity."Roofing_Install_Date" OR opportunity."Battery_Install_Date" OR opportunity."Reinstall_Date")',
        who: "All product reps",
        note: "All installs across all product lines.",
        triggers: ["all install", "all product", "every install"],
      },
    },
    default: "1",
  },
  payment: {
    label: "Which payment date?",
    note: "One payment date exists — when money was due to be sent to the rep.",
    options: {
      "1": {
        label: "Payment due date",
        column: 'payment."Payment_Due_Date"',
        who: "All reps",
        note: "Filter payment WHERE Payment_Due_Date is in the requested range.",
        triggers: ["payment", "paid", "due", "received"],
      },
    },
    default: "1",
  },
  pipeline: {
    label: "Which pipeline milestone?",
    note: "These track deal progress but do not directly trigger commissions.",
    options: {
      "1": {
        label: "First appointment date",
        column: 'opportunity."Date_of_First_Appointment"',
        who: "—",
        note: "When the first sales appointment occurred.",
        triggers: ["first appointment", "first appt"],
      },
      "2": {
        label: "Scheduled install date",
        column: 'opportunity."Scheduled_Install_Date"',
        who: "—",
        note: "Planned install date — deal not yet installed.",
        triggers: ["scheduled install", "upcoming install", "planned install"],
      },
      "3": {
        label: "Install complete date",
        column: 'opportunity."Actual_Install_Complete_Date"',
        who: "—",
        note: "Full solar installation completion.",
        triggers: ["install complete", "finished", "done"],
      },
      "4": {
        label: "PTO date",
        column: 'opportunity."PTO_Date"',
        who: "—",
        note: "Permission to Operate — system live on grid.",
        triggers: ["pto", "permission to operate", "grid"],
      },
      "5": {
        label: "Opportunity created date",
        column: 'opportunity."Opportunity_Created_Date"',
        who: "—",
        note: "When the deal record was first created.",
        triggers: ["opportunity created", "deal created", "entered"],
      },
      "6": {
        label: "Project paid in full",
        column: 'opportunity."Date_Project_Paid_in_Full"',
        who: "—",
        note: "When the customer paid in full.",
        triggers: ["paid in full", "customer paid"],
      },
    },
    default: "1",
  },
  rep: {
    label: "Which rep date?",
    note: "Employment dates for tenure and headcount questions.",
    options: {
      "1": {
        label: "Employment start date",
        column: 'contact."Start_Date"',
        who: "—",
        note: "When the rep joined the company.",
        triggers: ["started", "hired", "joined"],
      },
      "2": {
        label: "Last day of employment",
        column: 'contact."Last_Day_Of_Employment"',
        who: "—",
        note: "When the rep left. NULL = still employed.",
        triggers: ["left", "terminated", "last day", "departed"],
      },
      "3": {
        label: "Prime eligibility end date",
        column: 'contact."Prime_Eligibility_End_Date"',
        who: "—",
        note: "When Prime plan eligibility expires.",
        triggers: ["prime eligibility", "prime end"],
      },
    },
    default: "1",
  },
};

export type ValidDateContext = Exclude<keyof typeof DATE_CONTEXT_LOOKUP, "context_triggers">;

export function detectDateContext(question: string): ValidDateContext | null {
  const ql = question.toLowerCase();

  if (ql.includes("all time") || ql.includes("all-time")) {
    return null;
  }

  const dateWords = [
    "date", "when", "year", "month", "quarter", "last", "this",
    "ytd", "days", "since", "between", "2023", "2024", "2025", "2026"
  ];
  if (!dateWords.some((w) => ql.includes(w))) {
    return null;
  }

  for (const [ctx, triggers] of Object.entries(DATE_CONTEXT_LOOKUP.context_triggers)) {
    if (triggers.some((t) => ql.includes(t))) {
      return ctx as ValidDateContext;
    }
  }
  return "commission";
}

export function detectDateProductHint(question: string, context: ValidDateContext): string | null {
  const ctx = DATE_CONTEXT_LOOKUP[context] as DateContext;
  if (!ctx) return null;

  const ql = question.toLowerCase();
  const matches: string[] = [];

  for (const [key, opt] of Object.entries(ctx.options)) {
    const sortedTriggers = [...(opt.triggers || [])].sort((a, b) => b.length - a.length);
    for (const t of sortedTriggers) {
      if (ql.includes(t)) {
        matches.push(key);
        break;
      }
    }
  }

  return matches.length === 1 ? matches[0] : null;
}

export function resolveDateChoice(context: ValidDateContext, choice: string) {
  const ctx = DATE_CONTEXT_LOOKUP[context] as DateContext;
  const key = ctx.options[choice] ? choice : ctx.default;
  const opt = ctx.options[key];
  return {
    context,
    choice: key,
    label: opt.label,
    column: opt.column,
    who: opt.who,
    note: opt.note,
  };
}

export function formatDateResolutionForPrompt(resolved: ReturnType<typeof resolveDateChoice>): string {
  const lines = [
    "USER SPECIFIED DATE:",
    `  Column : ${resolved.column}`,
  ];
  if (resolved.who !== "—") {
    lines.push(`  Pays   : ${resolved.who}`);
  }
  lines.push(`  Note   : ${resolved.note}`);
  return lines.join("\n");
}
