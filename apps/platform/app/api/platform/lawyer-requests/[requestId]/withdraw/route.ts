import { z } from "zod";
import { BillingDomainError } from "../../../../../../lib/billing/checkout-service";
import { withdrawClickHandoff } from "../../../../../../lib/billing/click-continuity";
import { assertSafeWrite, requireApiUser, withApiErrors } from "../../../../../../lib/document-builder/auth/api";

export const POST = withApiErrors(async function POST(request: Request, context: { params: Promise<{ requestId: string }> }) {
  assertSafeWrite(request);
  const user = await requireApiUser();
  const requestId = z.uuid().safeParse((await context.params).requestId);
  if (!requestId.success) return Response.json({code:"REQUEST_UNAVAILABLE"},{status:404});
  try {
    await withdrawClickHandoff(requestId.data,user.id);
    return Response.json({ok:true,status:"access_revoked"});
  } catch (error) {
    if (!(error instanceof BillingDomainError)) throw error;
    return Response.json({code:error.code},{status:error.status});
  }
});
