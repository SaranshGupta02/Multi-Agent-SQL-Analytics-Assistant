import { saveReview } from "@/lib/feedback";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Record our triage of one rating: was it really wrong, and which stage failed.
 *
 * Unlike the rating itself this DOES report failures — a reviewer is sitting
 * there waiting for it to save, so silence would be worse than an error.
 */
export async function POST(req: Request) {
  let body: { feedbackId?: number; verdict?: string; rootCause?: string; note?: string; reviewedBy?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const feedbackId = Number(body.feedbackId);
  if (!Number.isFinite(feedbackId)) {
    return Response.json({ error: "feedbackId is required." }, { status: 400 });
  }

  try {
    await saveReview({
      feedbackId,
      verdict: body.verdict,
      rootCause: body.rootCause,
      note: body.note,
      reviewedBy: body.reviewedBy,
    });
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not save review." },
      { status: 500 }
    );
  }
}
