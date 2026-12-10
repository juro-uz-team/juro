import { createHash, timingSafeEqual } from "node:crypto";
import { readBoundedRequestBody } from "../auth/input";
import { clickSplitCredentials } from "./click-shop";
import { applyClickSubscriptionCallback } from "./click-subscriptions";
import { transaction } from "../practice/access";

type SourceReviver = (key: string, value: unknown, context?: {source?: string}) => unknown;
const parse = JSON.parse as (body: string, revive: SourceReviver) => Record<string, unknown>;
const unsignedId = /^[1-9]\d{0,18}$/;

export function parseClickSplit(body: string, credentials: {serviceId:string;secret:string}) {
  try {
    const input = parse(body, (_key,value,context) => typeof value === "number" ? context?.source : value);
    if (input.service_id !== credentials.serviceId || !input.params || typeof input.params !== "object" || Array.isArray(input.params)) return null;
    const params = input.params as Record<string, unknown>;
    if (typeof params.contract !== "string" || !/^[a-z0-9_-]{1,80}$/i.test(params.contract)) return null;
    if (input.action === "0") return {action:"0" as const,reference:params.contract};
    if (input.action !== "1" && input.action !== "2") return null;
    if (typeof input.click_paydoc_id !== "string" || !unsignedId.test(input.click_paydoc_id)
      || typeof input.attempt_trans_id !== "string" || !unsignedId.test(input.attempt_trans_id)
      || typeof input.sign_time !== "string" || typeof input.sign_string !== "string" || !/^[0-9a-f]{32}$/i.test(input.sign_string)
      || Object.entries(params).some(([key,value]) => /^\d/.test(key) || typeof value !== "string")) return null;
    const expected = createHash("md5").update(input.click_paydoc_id + input.attempt_trans_id
      + credentials.serviceId + credentials.secret + Object.values(params).join("") + input.action + input.sign_time).digest();
    if (!timingSafeEqual(expected,Buffer.from(input.sign_string,"hex"))) return null;
    const amount = typeof params.amount === "string" ? /^(\d{1,14})(?:\.(\d{1,2}))?$/.exec(params.amount) : null;
    if (!amount) return null;
    const amountMinor = Number(amount[1])*100 + Number((amount[2] ?? "").padEnd(2,"0"));
    const prepareId = input.action === "1" ? null : Number(input.merchant_prepare_id);
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 ||
      (input.action === "2" && (!Number.isInteger(prepareId) || prepareId! <= 0 || prepareId! > 2147483647))) return null;
    return {action:input.action,reference:params.contract,event:{
      error:0 as const,reference:params.contract,amountMinor,prepareId,transactionId:input.attempt_trans_id,paymentDocumentId:input.click_paydoc_id,
      providerError:0,
    }};
  } catch { return null; }
}

export async function clickSplitResponse(request: Request) {
  const credentials = clickSplitCredentials();
  const reply = (error:number,error_note:string) => Response.json({error,error_note});
  if (!credentials) return reply(-250,"Service unavailable");
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return reply(-250,"Invalid request");
  const body = await readBoundedRequestBody(request,4096);
  const parsed = body.ok ? parseClickSplit(body.text,credentials) : null;
  if (!parsed || !body.ok) return reply(-250,"Invalid request");
  if (!("event" in parsed) || !parsed.event) {
    const open = await transaction(async client => (await client.query(`SELECT 1 FROM payment_attempts a
      JOIN click_split_orders s ON s.order_id=a.order_id WHERE a.id=$1 AND a.provider='click'
      AND a.internal_status IN ('client_action_required','prepared') LIMIT 1`,[parsed.reference])).rowCount);
    return open ? Response.json({error:0,error_note:"Success",params:{}}) : reply(-250,"Order unavailable");
  }
  const result = await applyClickSubscriptionCallback(credentials.serviceId,parsed.event,body.text,undefined,transaction,true,{enforceAvailability:true}).catch(() => null);
  const fields = result as {error?:number;merchant_prepare_id?:number;merchant_confirm_id?:number;split?:unknown} | null;
  if (!fields || fields.error !== 0) return reply(fields?.error === -4 ? -4 : -250,fields?.error === -4 ? "Already paid" : "Order unavailable");
  const raw = (JSON as unknown as {rawJSON:(value:string)=>unknown}).rawJSON;
  return Response.json({
    error:0,error_note:"Success",click_paydoc_id:raw(parsed.event.paymentDocumentId),attempt_trans_id:raw(parsed.event.transactionId),params:{},
    ...(parsed.action === "1" ? {merchant_prepare_id:fields.merchant_prepare_id,split:fields.split} : {merchant_confirm_id:fields.merchant_confirm_id}),
  });
}
