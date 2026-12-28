import { parseJsonRequest } from "../../../../../lib/auth/input";
import { BillingDomainError, confirmSubscriptionCheckout } from "../../../../../lib/billing/checkout-service";
import { paymentFoundationStatus } from "../../../../../lib/billing/foundation";
import { checkoutConfirmSchema, checkoutOrderParamsSchema } from "../../../../../lib/billing/input";
import { billingErrorMessage } from "../../../../../lib/billing/localization";
import { assertSafeWrite, requireApiUser, withApiErrors } from "../../../../../lib/document-builder/auth/api";
import { requireDatabase, runtimeEnv } from "../../../../../lib/document-builder/storage/runtime";
import { workspaceForUser, workspaceForUserById } from "../../../../../lib/platform/workspace";
import { advanceAcceptance, clickCheckoutScope, clickCredentials } from "../../../../../lib/billing/click-shop";
import { startClickSubscription } from "../../../../../lib/billing/click-subscriptions";

import { dispatchCard } from "../../../../../lib/billing/click-dispatch";
import { cardPaymentsEnabled } from "../../../../../lib/billing/click-cards";
import { renewalTerms } from "../../../../../lib/billing/click-consent";

type Context = { params: Promise<{ orderId: string }> };
function response(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "private, no-store", pragma: "no-cache" } });
}

export const POST = withApiErrors(async function POST(request: Request, context: Context) {
  assertSafeWrite(request);
  const user = await requireApiUser();
  const availability = paymentFoundationStatus(runtimeEnv());
  const parsed = await parseJsonRequest(request, checkoutConfirmSchema, 2_048);
  if (!parsed.ok) return response({ code: "INVALID_INPUT" }, parsed.error === "payload_too_large" ? 413 : 400);
  const route = checkoutOrderParamsSchema.safeParse(await context.params);
  if (!route.success) return response({ code: "ORDER_UNAVAILABLE" }, 404);
  const { orderId } = route.data;
  const workspaceId = parsed.data.workspaceId ?? await requireDatabase().prepare(
    "SELECT workspace_id AS workspaceId FROM marketplace_orders WHERE id=? AND customer_user_id=? LIMIT 1",
  ).bind(orderId,user.id).first<string>("workspaceId");
  const workspace = workspaceId ? await workspaceForUserById(user.id,workspaceId) : await workspaceForUser(user);
  if (!workspace) return response({ code: "ORDER_UNAVAILABLE" }, 404);
  const base = parsed.data.accountType === "business" && parsed.data.workspaceId
    ? `/${parsed.data.locale}/business/${encodeURIComponent(parsed.data.workspaceId)}`
    : `/${parsed.data.locale}/${parsed.data.accountType}`;
  const checkoutUrl = `${base}/orders/${orderId}/payment`;
  try {
    if (parsed.data.paymentMethod === "CLICK") {
      const order = await requireDatabase().prepare(`SELECT 1 AS eligible FROM marketplace_orders
        WHERE id=? AND workspace_id=? AND customer_user_id=? AND order_type='SUBSCRIPTION' AND provider='click'`)
        .bind(orderId,workspace.id,user.id).first();
      if (!order) return response({code:"ORDER_UNAVAILABLE"},404);
      const actor = {userId: user.id, workspaceId: workspace.id};
      const scope = clickCheckoutScope(actor);
      const credentials = clickCredentials();
      const appUrl = runtimeEnv().APP_URL;
      if (!credentials || !appUrl || !scope) return response({ code: "PAYMENT_METHOD_UNAVAILABLE" }, 503);
      if(workspace.role!=="owner") return response({code:"ORDER_UNAVAILABLE"},404);
      const {cardId,consent,renewalMode}=parsed.data;
      const advance=advanceAcceptance(actor);
      if((advance && !cardId) || (renewalMode==="AUTO_RENEW")!==Boolean(consent) ||
        (consent && (!cardId || consent.terms!==renewalTerms(scope==="acceptance",advance))) || (cardId && !cardPaymentsEnabled(actor))) {
        return response({code:"INVALID_INPUT"},400);
      }
      const returnUrl = new URL(checkoutUrl, appUrl);
      returnUrl.searchParams.set("workspaceId", workspace.id);
      if(cardId){
        const attempt=await startClickSubscription({orderId,...actor,returnUrl:returnUrl.href,
          card:{id:cardId,mode:consent?"enroll":"single",plan:consent?.plan,amountMinor:consent?.amountMinor,terms:consent?.terms}},credentials);
        if(attempt) await dispatchCard(actor,attempt);
        return response({ redirectUrl:returnUrl.href });
      }
      const redirectUrl = await startClickSubscription({orderId, ...actor, returnUrl: returnUrl.href, acceptance: scope === "acceptance"}, credentials);
      return response({ redirectUrl });
    }
    if (!availability.enabled || !availability.sandboxEnabled) return response({ code: "PAYMENT_METHOD_UNAVAILABLE", reason: availability.reason }, 503);
    const checkout = await confirmSubscriptionCheckout(
      requireDatabase(),
      { userId: user.id, workspaceId: workspace.id },
      orderId,
      { requestId: parsed.data.requestId, renewalMode: parsed.data.renewalMode, checkoutUrl },
    );
    return response(checkout);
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
