import { z } from "zod";
import { parseJsonRequest } from "../../../../../lib/auth/input";
import { confirmMarketplaceServiceCheckout } from "../../../../../lib/billing/marketplace-service";
import { BillingDomainError, readCheckoutOrder } from "../../../../../lib/billing/checkout-service";
import { clickMarketplaceAvailable, clickSplitCredentials } from "../../../../../lib/billing/click-shop";
import { startClickSubscription } from "../../../../../lib/billing/click-subscriptions";
import { paymentFoundationStatus } from "../../../../../lib/billing/foundation";
import { billingErrorMessage } from "../../../../../lib/billing/localization";
import { assertSafeWrite, requireApiUser, withApiErrors } from "../../../../../lib/document-builder/auth/api";
import { requireDatabase, runtimeEnv } from "../../../../../lib/document-builder/storage/runtime";
import { platformBasePath } from "../../../../../lib/platform/routing";
import { workspaceForUser, workspaceForUserById } from "../../../../../lib/platform/workspace";

const body = z.object({
  requestId:z.uuid(), locale:z.enum(["ru","uz","en"]),
  accountType:z.enum(["individual","entrepreneur","lawyer","business"]), workspaceId:z.string().max(128).optional(),
}).strict();
type Context = { params:Promise<{orderId:string}> };

export const POST = withApiErrors(async (request: Request, context: Context) => {
  assertSafeWrite(request);
  const user = await requireApiUser();
  const parsed = await parseJsonRequest(request,body,1024);
  const {orderId} = await context.params;
  if (!parsed.ok || !z.uuid().safeParse(orderId).success) return Response.json({code:"INVALID_INPUT"},{status:400});
  const {requestId,locale,accountType,workspaceId} = parsed.data;
  const workspace = workspaceId ? await workspaceForUserById(user.id,workspaceId) : await workspaceForUser(user);
  if (!workspace) return Response.json({code:"ORDER_UNAVAILABLE"},{status:404});
  const actor = {userId:user.id,workspaceId:workspace.id};
  const checkoutPath = `${platformBasePath(locale,accountType,workspaceId)}/orders/${encodeURIComponent(orderId)}/payment`;
  const runtime = runtimeEnv();
  try {
    const order = await readCheckoutOrder(requireDatabase(),actor,orderId);
    if (order?.order.provider === "click") {
      const credentials = clickSplitCredentials();
      if (!credentials || !runtime.APP_URL || !clickMarketplaceAvailable()) return Response.json({code:"PAYMENT_METHOD_UNAVAILABLE"},{status:503});
      const returnUrl = new URL(checkoutPath,runtime.APP_URL);
      return Response.json({redirectUrl:await startClickSubscription({...actor,orderId,returnUrl:returnUrl.href,split:true},credentials)});
    }
    if (!paymentFoundationStatus(runtime).sandboxEnabled) return Response.json({code:"PAYMENT_METHOD_UNAVAILABLE"},{status:503});
    return Response.json(await confirmMarketplaceServiceCheckout(requireDatabase(),actor,orderId,requestId,checkoutPath));
  } catch (error) {
    if (error instanceof BillingDomainError) return Response.json({code:error.code,error:billingErrorMessage(error.code,locale)},{status:error.status});
    throw error;
  }
});
