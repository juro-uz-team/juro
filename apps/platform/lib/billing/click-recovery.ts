import { randomUUID } from "node:crypto";
import { z } from "zod";
import { transaction } from "../practice/access";
import { BillingDomainError } from "./checkout-service";
import { clickCredentials } from "./click-shop";
import { clickPaymentStatus, clickReversalCredentials, clickStatusByMerchantReference } from "./click-merchant";
import { applyClickSubscriptionCallback } from "./click-subscriptions";
import { recordConfirmedClickRefund } from "./click-refunds";

export const clickRecoverySchema = z.object({
  action:z.literal("recover_payment"),
  attemptId:z.uuid(),
  documentId:z.string().regex(/^[1-9]\d{0,18}$/),
  amountMinor:z.number().int().positive().max(9_999_999_999),
  resolution:z.enum(["paid","cancelled","refunded"]),
  evidenceReference:z.string().trim().regex(/^[A-Za-z0-9_.:-]{3,180}$/),
  occurredAt:z.iso.datetime({offset:true}).optional(),
}).strict().refine(input => input.resolution !== "paid" || input.occurredAt, {path:["occurredAt"]});

type Attempt = {
  id:string;order_id:string;workspace_id:string;customer_user_id:string;internal_status:string;
  payment_id:string|null;amount_minor:number;service_id:string;click_transaction_id:string;
  click_payment_document_id:string;prepare_id:number;split:boolean;created_at:string;locale:string;
};

export async function recoverClickPayment(input: z.infer<typeof clickRecoverySchema>, reviewer:string, run = transaction,
  byReference = clickStatusByMerchantReference, byDocument = clickPaymentStatus) {
  const attempt = await run(async client => (await client.query<Attempt>(`SELECT a.id,a.order_id,o.workspace_id,o.customer_user_id,
    a.internal_status,a.payment_id,a.amount_minor,c.service_id,c.click_transaction_id,c.click_payment_document_id,
    c.prepare_id,o.order_type='LEGAL_SERVICE' AS split,a.created_at,u.locale
    FROM payment_attempts a JOIN click_shop_payments c ON c.payment_attempt_id=a.id
    JOIN marketplace_orders o ON o.id=a.order_id JOIN user_profiles u ON u.id=o.customer_user_id
    WHERE a.id=$1 AND a.provider='click'`,[input.attemptId])).rows[0]);
  if (!attempt || input.documentId !== attempt.click_payment_document_id || input.amountMinor !== attempt.amount_minor) {
    throw new BillingDomainError("CLICK_RECOVERY_EVIDENCE_MISMATCH",409,"Report evidence must match the original prepared attempt.");
  }
  const receivedAt = new Date();
  const occurredAt = input.resolution === "paid" && input.occurredAt ? new Date(input.occurredAt) : receivedAt;
  if (occurredAt.getTime() < Date.parse(attempt.created_at) || occurredAt.getTime() > receivedAt.getTime() + 60_000) {
    throw new BillingDomainError("CLICK_RECOVERY_EVIDENCE_MISMATCH",409,"The reported debit time falls outside the original checkout.");
  }
  const standard = clickCredentials()?.serviceId === attempt.service_id;
  const prefix = standard ? "CLICK" : "CLICK_SPLIT";
  const verified = process.env[prefix+"_STATUS_RECOVERY_APPROVED"] === "true";
  const providerCode = process.env[prefix+"_STATUS_"+input.resolution.toUpperCase()];
  const codes = ["PAID","CANCELLED","REFUNDED"].map(kind => process.env[prefix+"_STATUS_"+kind]).filter(Boolean).map(Number);
  if (!verified || !providerCode || !/^-?\d{1,9}$/.test(providerCode)
    || new Set(codes).size !== codes.length || !clickReversalCredentials(attempt.service_id)) {
    throw new BillingDomainError("CLICK_RECOVERY_UNAVAILABLE",503,"Confirm the service's Merchant API status codes before using recovery.");
  }
  const expected = Number(providerCode);
  const status = await byDocument(attempt.service_id,input.documentId).catch(()=>null);
  if (status !== expected) throw new BillingDomainError("CLICK_RECOVERY_NOT_CONFIRMED",409,"CLICK did not confirm the requested outcome.");
  const businessDate = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Tashkent",year:"numeric",month:"2-digit",day:"2-digit"});
  const created = Date.parse(attempt.created_at);
  const day = 86_400_000;
  let confirmsReference = false;
  const searchDates = new Set([created,occurredAt.getTime()].flatMap(time =>
    [0,-day,day].map(delta => businessDate.format(new Date(time+delta)))));
  for (const date of searchDates) {
    const match = await byReference(attempt.service_id,attempt.id,date).catch(()=>null);
    if (match?.documentId === input.documentId && match.status === expected) {
      confirmsReference = true;
      break;
    }
  }
  if (!confirmsReference) throw new BillingDomainError("CLICK_RECOVERY_NOT_CONFIRMED",409,"CLICK did not match the original JURO reference.");
  if (input.resolution === "refunded") {
    if (!attempt.payment_id) throw new BillingDomainError("CLICK_RECOVERY_EVIDENCE_MISMATCH",409,"The refund has no captured JURO payment.");
    await prepareProviderRefund(attempt,reviewer,input.evidenceReference,run);
    const reason = attempt.locale === "uz" ? "CLICK dastlabki to‘lov to‘liq qaytarilganini tasdiqladi."
      : attempt.locale === "en" ? "CLICK confirmed that the original payment was returned in full."
      : "CLICK подтвердил полный возврат исходного платежа.";
    return recordConfirmedClickRefund({paymentId:attempt.payment_id,reviewer,reason,providerEvidence:input.evidenceReference},run);
  }
  if (attempt.payment_id && input.resolution === "cancelled") {
    throw new BillingDomainError("CLICK_RECOVERY_EVIDENCE_MISMATCH",409,"A captured debit requires confirmed refund evidence.");
  }
  return run(async client => {
    await client.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE",[attempt.workspace_id]);
    const current = (await client.query("SELECT payment_id FROM payment_attempts WHERE id=$1 FOR UPDATE",[attempt.id])).rows[0];
    if (input.resolution === "cancelled" && current?.payment_id) {
      throw new BillingDomainError("CLICK_RECOVERY_EVIDENCE_MISMATCH",409,"A captured debit requires confirmed refund evidence.");
    }
    const result = await applyClickSubscriptionCallback(attempt.service_id,{
      error:0,transactionId:attempt.click_transaction_id,paymentDocumentId:input.documentId,
      reference:attempt.id,amountMinor:input.amountMinor,prepareId:attempt.prepare_id,
      providerError:input.resolution === "paid" ? 0 : -9,
    },`merchant-status:${input.evidenceReference}`,occurredAt,async apply => apply(client),attempt.split,{source:"merchant_status",receivedAt});
    const success = input.resolution === "paid" ? [0,-4].includes(result.error) : result.error === -9;
    if (!success) throw new BillingDomainError("CLICK_RECOVERY_EVIDENCE_MISMATCH",409,"The prepared order no longer matches the verified outcome.");
    await client.query(`INSERT INTO workspace_audit_events(id,workspace_id,actor_user_id,entity_type,entity_id,action,metadata_json,created_at)
      VALUES($1,$2,$3,'marketplace_order',$4,'click_provider_outcome_recovered',$5,$6)`,
    [randomUUID(),attempt.workspace_id,reviewer,attempt.order_id,
      JSON.stringify({status:input.resolution,reference:input.evidenceReference,providerStatus:status}),new Date().toISOString()]);
    return input.resolution;
  });
}

async function prepareProviderRefund(attempt: Attempt, reviewer:string, reference:string, run:typeof transaction) {
  return run(async client => {
    await client.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE",[attempt.workspace_id]);
    const payment = (await client.query("SELECT status FROM payments WHERE id=$1 FOR UPDATE",[attempt.payment_id])).rows[0];
    if (payment?.status === "refunded") return;
    if (payment?.status !== "settled") throw new BillingDomainError("CLICK_RECOVERY_EVIDENCE_MISMATCH",409,"Payment is no longer refundable.");
    const existing = (await client.query(`SELECT ticket_id FROM click_refund_requests WHERE payment_id=$1 FOR UPDATE`,[attempt.payment_id])).rows[0];
    const ticket = existing?.ticket_id ?? randomUUID();
    const at = new Date().toISOString();
    if (!existing) {
      await client.query(`INSERT INTO support_tickets(id,workspace_id,requester_user_id,category,severity,status,subject,created_at,updated_at)
        SELECT $1,$2,$3,'tariff','normal','open',CASE locale WHEN 'uz' THEN 'CLICK to‘lovi qaytarildi'
          WHEN 'en' THEN 'CLICK payment returned' ELSE 'Возврат платежа CLICK' END,$4,$4 FROM user_profiles WHERE id=$3`,
      [ticket,attempt.workspace_id,attempt.customer_user_id,at]);
      await client.query("INSERT INTO click_refund_requests(payment_id,ticket_id,status) VALUES($1,$2,'review')",[attempt.payment_id,ticket]);
    } else await client.query("UPDATE click_refund_requests SET status='review' WHERE payment_id=$1",[attempt.payment_id]);
    await client.query(`INSERT INTO workspace_audit_events(id,workspace_id,actor_user_id,entity_type,entity_id,action,metadata_json,created_at)
      VALUES($1,$2,$3,'payment',$4,'click_provider_refund_evidence',$5,$6)`,
    [randomUUID(),attempt.workspace_id,reviewer,attempt.payment_id,JSON.stringify({reference}),at]);
  });
}
