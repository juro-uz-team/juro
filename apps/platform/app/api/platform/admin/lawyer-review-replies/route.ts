import { requirePlatformStaffRequest, withPlatformStaffErrors } from "../../../../../lib/auth/staff-http";
import { requireDatabase } from "../../../../../lib/document-builder/storage/runtime";
import { lawyerReviewReplyListSchema, listLawyerReviewReplies } from "../../../../../lib/platform/lawyer-review-reply";

async function getLawyerReviewReplies(request: Request) {
  await requirePlatformStaffRequest(request, "lawyer.reviews.moderate", { freshMfaWithinMs: 15 * 60 * 1000 });
  const url = new URL(request.url);
  const parsed = lawyerReviewReplyListSchema.safeParse({ status: url.searchParams.get("status") ?? undefined, limit: url.searchParams.get("limit") ?? undefined });
  if (!parsed.success) return Response.json({ code: "INVALID_INPUT" }, { status: 400 });
  const replies = await listLawyerReviewReplies({ db: requireDatabase(), ...parsed.data });
  return Response.json({ replies }, { headers: { "cache-control": "private, no-store", pragma: "no-cache" } });
}

export const GET = withPlatformStaffErrors(getLawyerReviewReplies);
