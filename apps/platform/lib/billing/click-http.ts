import { readBoundedRequestBody } from "../auth/input";
import { clickCredentials, parseClickCallback } from "./click-shop";
import { applyClickSubscriptionCallback, clickReply } from "./click-subscriptions";

export async function clickCallbackResponse(request: Request, action: "0" | "1") {
  const credentials = clickCredentials();
  if (!credentials) return Response.json(clickReply(-7), { status: 503 });
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") {
    return Response.json(clickReply(-8));
  }
  const body = await readBoundedRequestBody(request, 4096);
  if (!body.ok) return Response.json(clickReply(-8));
  const event = parseClickCallback(body.text, action, credentials);
  if (!("reference" in event)) return Response.json(clickReply(event.error));
  const rawId = (JSON as unknown as { rawJSON(value: string): unknown }).rawJSON(event.transactionId);
  try {
    return Response.json({
      ...await applyClickSubscriptionCallback(credentials.serviceId,event,body.text,undefined,undefined,false,{enforceAvailability:true}), click_trans_id: rawId,
    }, {
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ ...clickReply(-7, event), click_trans_id: rawId });
  }
}
