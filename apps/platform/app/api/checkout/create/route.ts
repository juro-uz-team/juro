import { parseJsonRequest } from "../../../../lib/auth/input";
import { createSubscriptionCheckout, BillingDomainError } from "../../../../lib/billing/checkout-service";
import { paymentFoundationStatus } from "../../../../lib/billing/foundation";
import { checkoutCreateSchema } from "../../../../lib/billing/input";
import { billingErrorMessage } from "../../../../lib/billing/localization";
import { assertSafeWrite, requireApiUser, withApiErrors } from "../../../../lib/document-builder/auth/api";
import { requireDatabase, runtimeEnv } from "../../../../lib/document-builder/storage/runtime";
import { workspaceForUser, workspaceForUserById } from "../../../../lib/platform/workspace";
import { clickCheckoutScope } from "../../../../lib/billing/click-shop";

function response(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "private, no-store", pragma: "no-cache" } });
}

export const POST = withApiErrors(async function POST(request: Request) {
  assertSafeWrite(request);
  const user = await requireApiUser();
  const availability = paymentFoundationStatus(runtimeEnv());
  const parsed = await parseJsonRequest(request, checkoutCreateSchema, 2_048);
  if (!parsed.ok) return response({ code: "INVALID_INPUT" }, parsed.error === "payload_too_large" ? 413 : 400);
  const workspace = parsed.data.workspaceId
    ? await workspaceForUserById(user.id, parsed.data.workspaceId)
    : await workspaceForUser(user);
  if (!workspace) return response({ code: "ORDER_UNAVAILABLE" }, 404);
  const actor = { userId: user.id, workspaceId: workspace.id };
  const scope = clickCheckoutScope(actor);
  if ("freeTopUp" in parsed.data && scope !== "public") return response({ code: "CHECKOUT_UNAVAILABLE" }, 503);
  if (!availability.enabled && !scope) return response({ code: "CHECKOUT_UNAVAILABLE", reason: availability.reason }, 503);
  if (scope && (workspace.role !== "owner" || !parsed.data.workspaceId)) return response({ code: "ORDER_UNAVAILABLE" }, 404);
  try {
    const checkout = await createSubscriptionCheckout(requireDatabase(), actor, {
      ...parsed.data, provider: scope ? "click" : undefined, acceptance: scope === "acceptance",
    });
    return response(checkout, 201);
  } catch (error) {
    if (error instanceof BillingDomainError) {
      return response({
        code: error.code,
        error: billingErrorMessage(error.code, parsed.data.locale),
      }, error.status);
    }
    throw error;
  }
});
