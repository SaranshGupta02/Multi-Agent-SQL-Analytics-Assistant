import { ensureSchema } from "@/lib/db";
import { CLARIFY_FLAT } from "@/lib/agent/clarify-lookup";
import { CONFIG_CATS, RECOMMENDED_DEFAULTS, fullOptions, timeframeOptions } from "@/lib/agent/ambiguity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Configurable clarification categories + their CURRENTLY-AVAILABLE options,
 *  built from the same catalog the clarify form uses (so the Config panel offers
 *  exactly the options the bot would otherwise ask, and hides options whose
 *  columns aren't loaded). Timeframe options are date-relative (recomputed here). */
export async function GET() {
  try {
    await ensureSchema();

    const categories = CONFIG_CATS.map((cat) => {
      if (cat === "timeframe") {
        return {
          category: "timeframe",
          label: "Which time period?",
          note: "Applied when your question doesn't state a period. A period in the question always wins.",
          options: timeframeOptions().map((o) => ({ key: o.key, label: o.label })),
          recommended: RECOMMENDED_DEFAULTS.timeframe,
        };
      }
      const def = CLARIFY_FLAT[cat];
      return {
        category: cat,
        label: def?.label ?? cat,
        note: def?.note ?? "",
        options: fullOptions(cat).map((o) => ({ key: o.key, label: o.label })),
        recommended: RECOMMENDED_DEFAULTS[cat],
      };
    })
      .filter((c) => c.options.length > 0)
      // Drop a recommendation whose option isn't available in this schema.
      .map((c) => ({
        ...c,
        recommended: c.options.some((o) => o.key === c.recommended) ? c.recommended : undefined,
      }));

    return Response.json({ categories });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
