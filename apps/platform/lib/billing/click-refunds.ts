import { randomUUID } from "node:crypto";
import { transaction } from "../practice/access";
import { clickReversalCredentials, reverseClickPayment } from "./click-merchant";
import { BillingDomainError } from "./checkout-service";

export async function requestClickRefund(input: {
  paymentId: string; workspaceId: string; userId: string; subject: string; message: string; severity: string;
}, run = transaction) {
  return run(async client => {
    const payment = (await client.query(`SELECT p.id,p.status FROM payments p
      JOIN payment_attempts a ON a.payment_id=p.id AND a.provider='click'
      JOIN marketplace_orders o ON o.id=a.order_id
      JOIN workspace_members m ON m.workspace_id=o.workspace_id AND m.user_id=o.customer_user_id AND m.status='active'
      WHERE p.id=$1 AND o.workspace_id=$2 AND o.customer_user_id=$3 AND (m.role='owner' OR o.order_type IN ('LEGAL_SERVICE','LAWYER_HANDOFF'))
      FOR UPDATE OF p`, [input.paymentId,input.workspaceId,input.userId])).rows[0];
    if (!payment) throw new BillingDomainError("ORDER_UNAVAILABLE",404,"Payment not found.");
    const existing = (await client.query("SELECT ticket_id FROM click_refund_requests WHERE payment_id=$1", [payment.id])).rows[0];
    if (existing) return String(existing.ticket_id);
    if (payment.status !== "settled") throw new BillingDomainError("INVALID_INPUT",409,"Payment is no longer eligible.");
    const ticketId = randomUUID();
    const at = new Date().toISOString();
    await client.query(`INSERT INTO support_tickets(id,workspace_id,requester_user_id,category,severity,status,subject,created_at,updated_at)
      VALUES($1,$2,$3,'tariff',$4,'open',$5,$6,$6)`, [ticketId,input.workspaceId,input.userId,input.severity,input.subject,at]);
    await client.query(`INSERT INTO support_messages(id,ticket_id,author_user_id,author_type,body,created_at)
      VALUES($1,$2,$3,'requester',$4,$5)`, [randomUUID(),ticketId,input.userId,input.message,at]);
    await client.query("INSERT INTO click_refund_requests(payment_id,ticket_id) VALUES($1,$2)", [payment.id,ticketId]);
    return ticketId;
  });
}

export async function decideClickRefund(input: { paymentId: string; reviewer: string; approve: boolean; reason: string },
  run = transaction, reverse = reverseClickPayment, merchantCredentials = clickReversalCredentials,
) {
  const reserved = await run(async client => {
    const payment = (await client.query(`SELECT p.id,p.workspace_id,p.status,r.ticket_id,r.status AS request_status,
      c.service_id,c.click_payment_document_id
      FROM click_refund_requests r JOIN payments p ON p.id=r.payment_id
      JOIN payment_attempts a ON a.payment_id=p.id AND a.provider='click'
      JOIN click_shop_payments c ON c.payment_attempt_id=a.id
      WHERE p.id=$1 FOR UPDATE OF p,r`, [input.paymentId])).rows[0];
    if (!payment || payment.request_status !== "requested" || payment.status !== "settled") {
      throw new BillingDomainError("ORDER_NOT_CONFIRMABLE",409,"Refund has already been reviewed.");
    }
    const credentials = merchantCredentials(payment.service_id);
    const status = input.approve ? credentials?.serviceId === payment.service_id ? "processing" : "review" : "declined";
    await client.query(`UPDATE click_refund_requests SET status=$2,decision_by=$3,decision_reason=$4,decided_at=now() WHERE payment_id=$1`,
    [input.paymentId,status,input.reviewer,input.reason]);
    if (status === "declined") await recordOutcome(client, payment.ticket_id, input.reviewer, input.reason);
    return { status, payment, credentials };
  });
  const {credentials} = reserved;
  if (reserved.status !== "processing" || !credentials) return reserved.status;
  const confirmed = await reverse(credentials, reserved.payment.click_payment_document_id).catch(() => false);
  if (!confirmed) {
    await run(client => client.query("UPDATE click_refund_requests SET status='review' WHERE payment_id=$1 AND status='processing'", [input.paymentId]));
    return "review";
  }
  return recordConfirmedClickRefund(input,run);
}

export async function recordConfirmedClickRefund(input: {paymentId:string;reviewer:string;reason:string;providerEvidence?:string}, run = transaction) {
  return run(async client => {
    const workspace = (await client.query("SELECT workspace_id FROM payments WHERE id=$1", [input.paymentId])).rows[0];
    if (!workspace) throw new BillingDomainError("ORDER_UNAVAILABLE",404,"Payment not found.");
    await client.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [workspace.workspace_id]);
    const request = (await client.query(`SELECT ticket_id,status FROM click_refund_requests
      WHERE payment_id=$1 FOR UPDATE`,[input.paymentId])).rows[0];
    if (request?.status === "refunded") return "refunded";
    if (!request || !(request.status === "processing" || (input.providerEvidence && request.status === "review"))) {
      throw new BillingDomainError("ORDER_NOT_CONFIRMABLE",409,"Refund has not been approved.");
    }
    const at = new Date().toISOString();
    const payment = (await client.query(`UPDATE payments SET status='refunded',updated_at=$2 WHERE id=$1 AND status='settled' RETURNING amount_minor`, [input.paymentId,at])).rows[0];
    if (!payment) throw new BillingDomainError("ORDER_NOT_CONFIRMABLE",409,"Payment already reconciled.");
    await client.query("UPDATE click_refund_requests SET status='refunded',refunded_at=$2 WHERE payment_id=$1", [input.paymentId,at]);
    await client.query("UPDATE paid_subscription_months SET refunded_at=$2 WHERE payment_id=$1", [input.paymentId,at]);
    const original = (await client.query("SELECT id,order_id,workspace_id FROM ledger_transactions WHERE payment_id=$1 AND transaction_type='payment_capture' AND status='posted'", [input.paymentId])).rows[0];
    const ledgerId = `click:refund:${input.paymentId}`;
    await client.query(`INSERT INTO ledger_transactions(id,external_id,workspace_id,order_id,payment_id,transaction_type,status,idempotency_key,occurred_at,created_at,updated_at)
      VALUES($1,$1,$2,$3,$4,'payment_refund','draft',$1,$5,$5,$5)`, [ledgerId,original.workspace_id,original.order_id,input.paymentId,at]);
    await client.query(`INSERT INTO ledger_entries(id,transaction_id,account_id,sequence,side,amount_minor,memo,created_at)
      SELECT $1 || ':' || sequence,$1,account_id,sequence,CASE WHEN side='DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,amount_minor,'Full CLICK refund',$2
      FROM ledger_entries WHERE transaction_id=$3`, [ledgerId,at,original.id]);
    await client.query(`UPDATE ledger_transactions SET status='posted',debit_total_minor=$2,credit_total_minor=$2,
      posted_at=$3,updated_at=$3,version=version+1 WHERE id=$1`, [ledgerId,payment.amount_minor,at]);
    await client.query("UPDATE marketplace_orders SET provider_status='refunded',updated_at=$2,version=version+1 WHERE id=$1", [original.order_id,at]);
    await client.query("UPDATE payment_attempts SET provider_status='refunded',updated_at=$2,version=version+1 WHERE payment_id=$1", [input.paymentId,at]);
    await client.query("UPDATE settlement_allocations SET status='REVERSED',updated_at=$2 WHERE order_id=$1",[original.order_id,at]);
    await client.query("UPDATE lawyer_payables SET status='REVERSED',updated_at=$2 WHERE order_id=$1",[original.order_id,at]);
    await client.query(`UPDATE lawyer_access_grants g SET revoked_at=$2,revoke_reason='payment_refunded'
      FROM click_handoff_orders h WHERE h.order_id=$1 AND h.grant_id=g.id AND g.revoked_at IS NULL`,[original.order_id,at]);
    await client.query(`UPDATE lawyer_requests r SET status='access_revoked',updated_at=$2
      FROM click_handoff_orders h WHERE h.order_id=$1 AND h.request_id=r.id AND r.status='access_granted'`,[original.order_id,at]);
    if (input.providerEvidence) await client.query(`INSERT INTO workspace_audit_events
      (id,workspace_id,actor_user_id,entity_type,entity_id,action,metadata_json,created_at)
      VALUES($1,$2,$3,'payment',$4,'click_refund_provider_confirmed',$5,$6)`,
      [randomUUID(),workspace.workspace_id,input.reviewer,input.paymentId,JSON.stringify({providerEvidence:input.providerEvidence}),at]);
    await recordOutcome(client,request.ticket_id,input.reviewer,input.reason);
    return "refunded";
  });
}

async function recordOutcome(client: import("pg").PoolClient, ticketId: string, reviewer: string, message: string) {
  const at = new Date().toISOString();
  await client.query(`INSERT INTO support_messages(id,ticket_id,author_user_id,author_type,body,created_at)
    VALUES($1,$2,$3,'staff',$4,$5)`, [randomUUID(),ticketId,reviewer,message,at]);
  await client.query("UPDATE support_tickets SET updated_at=$2 WHERE id=$1", [ticketId,at]);
}
