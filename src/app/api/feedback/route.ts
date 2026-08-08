import { normalize, saveFeedback, listFeedback, feedbackStats } from "@/lib/feedback";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The review queue plus the headline numbers, for the /feedback page. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const rating = url.searchParams.get("rating");
  const state = url.searchParams.get("state");
  const tester = url.searchParams.get("tester");
  try {
    const [items, stats] = await Promise.all([
      listFeedback({
        rating: rating === "up" || rating === "down" ? rating : undefined,
        state: state === "untriaged" || state === "reviewed" ? state : undefined,
        tester: tester || undefined,
      }),
      feedbackStats(),
    ]);
    return Response.json({ items, stats });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not load feedback." },
      { status: 500 }
    );
  }
}

/**
 * Record one thumbs up/down on an answer.
 *
 * Deliberately forgiving: a malformed or failing submission returns 200 with
 * `{ ok: false }` rather than an error status. The client fires this without
 * awaiting it, and a rating is never worth surfacing a failure over — but a
 * 4xx/5xx would show up in the browser console as if the app were broken.
 */
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "bad json" });
  }

  const input = normalize(body);
  if (!input) return Response.json({ ok: false, reason: "incomplete" });

  try {
    const id = await saveFeedback(input);
    return Response.json({ ok: true, id });
  } catch (err) {
    // Logged rather than returned: the user already moved on.
    console.error("[feedback] insert failed:", err instanceof Error ? err.message : err);
    return Response.json({ ok: false, reason: "write failed" });
  }
}
