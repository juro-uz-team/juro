import { paymentSettings } from "../../../../lib/billing/click-cards";
import { readCheckoutOrder } from "../../../../lib/billing/checkout-service";
import { clickCheckoutScope } from "../../../../lib/billing/click-shop";
import { paymentFoundationStatus } from "../../../../lib/billing/foundation";
import { checkoutOrderParamsSchema, checkoutWorkspaceQuerySchema } from "../../../../lib/billing/input";
import { requireApiUser, withApiErrors } from "../../../../lib/document-builder/auth/api";
import { requireDatabase, runtimeEnv } from "../../../../lib/document-builder/storage/runtime";
import { workspaceForUser, workspaceForUserById } from "../../../../lib/platform/workspace";

type Context = { params: Promise<{ orderId: string }> };

export const GET = withApiErrors(async function GET(request: Request, context: Context) {
  const user = await requireApiUser();
  const url = new URL(request.url);
  const query = checkoutWorkspaceQuerySchema.safeParse({ workspaceId: url.searchParams.get("workspaceId") || undefined });
  const route = checkoutOrderParamsSchema.safeParse(await context.params);
  if (!query.success || !route.success) return Response.json({ code: "ORDER_UNAVAILABLE" }, { status: 404 });
  const requestedWorkspaceId = query.data.workspaceId ?? await requireDatabase().prepare(
    "SELECT workspace_id AS workspaceId FROM marketplace_orders WHERE id=? AND customer_user_id=? LIMIT 1",
  ).bind(route.data.orderId,user.id).first<string>("workspaceId");
  const workspace = requestedWorkspaceId
    ? await workspaceForUserById(user.id, requestedWorkspaceId)
    : await workspaceForUser(user);
  if (!workspace) return Response.json({ code: "ORDER_UNAVAILABLE" }, { status: 404 });
  const availability = paymentFoundationStatus(runtimeEnv());
  const { orderId } = route.data;
  const actor = { userId: user.id, workspaceId: workspace.id };
  const clickAvailable = Boolean(clickCheckoutScope(actor));
  const checkout = await readCheckoutOrder(requireDatabase(), actor, orderId);
  if (!checkout) return Response.json({ code: "ORDER_UNAVAILABLE" }, { status: 404 });
  if (!availability.enabled && !clickAvailable && checkout.order.provider !== "click") {
    return Response.json({ code: "CHECKOUT_UNAVAILABLE", reason: availability.reason }, { status: 503 });
  }
  const settings=checkout.order.provider==="click" && workspace.role==="owner" ? await paymentSettings(actor) : null;
  return Response.json({ ...checkout, workspaceId:workspace.id, settings, availability: { ...availability, clickAvailable } }, { headers: { "cache-control": "private, no-store", pragma: "no-cache" } });
});
