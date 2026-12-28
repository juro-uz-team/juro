import { randomUUID } from "node:crypto";
import type { QueryResultRow } from "pg";
import { transaction } from "../practice/access";
import { clickReceiptUrl, clickReversalCredentials, reverseClickPayment } from "./click-merchant";
import { BillingDomainError } from "./checkout-service";
import { database } from "../storage/connection";
import { queueClickFiscalDocuments } from "./click-fiscal";

export async function clickRefundReviews(query: (sql:string) => Promise<{rows:QueryResultRow[]}> = sql => database().pool.query(sql)) {
  return (await query(`WITH recent AS (
      SELECT r.*,t.subject,t.created_at AS ticket_created_at FROM click_refund_requests r JOIN support_tickets t ON t.id=r.ticket_id
      ORDER BY CASE r.status WHEN 'requested' THEN 0 WHEN 'review' THEN 1 ELSE 2 END,t.created_at DESC LIMIT 100
    ) SELECT p.id,p.amount_minor,p.currency,p.status AS payment_status,
      (SELECT coalesce(sum(amount_minor),0) FROM click_finance_returns WHERE payment_id=p.id) AS returned_minor,r.status,r.ticket_id,
      o.order_type,o.id AS order_id,c.service_id,c.click_payment_document_id,r.decision_reason,r.decided_at,
      (SELECT title_ru FROM order_items WHERE order_id=o.id ORDER BY created_at LIMIT 1) AS product,
      r.subject,(SELECT body FROM support_messages m WHERE m.ticket_id=r.ticket_id AND m.author_type='requester'
        ORDER BY (m.id=('click-refund:'||p.id)) DESC,m.created_at,m.id LIMIT 1) AS request_reason,
      handoff.grant_id IS NOT NULL AS handoff_delivered,
      jsonb_array_length(handoff.document_ids) AS handoff_documents,
      COALESCE(pack.kind,adjustment.kind) AS adjustment_kind,COALESCE(pack.units,adjustment.units) AS adjustment_units,
      (SELECT status FROM settlement_allocations s WHERE s.order_id=o.id AND s.allocation_type='LEGAL_SERVICE' LIMIT 1) AS settlement_status,
      (SELECT p.status FROM legal_service_proposals p JOIN order_items i ON i.reference_id=p.id
        WHERE i.order_id=o.id AND i.item_type='LEGAL_SERVICE' LIMIT 1) AS proposal_status,
      COALESCE(pack.purchased_at,term.starts_at) AS term_start,COALESCE(pack.expires_at,term.ends_at) AS term_end,
      COALESCE(pack_usage.answers,answer_usage.used) AS answers_used,
      COALESCE(pack_usage.drafts,document_usage.drafts) AS drafts_used,
      COALESCE(pack_usage.pages,document_usage.pages) AS pages_used
    FROM recent r JOIN payments p ON p.id=r.payment_id
    JOIN payment_attempts a ON a.payment_id=p.id AND a.provider='click' JOIN marketplace_orders o ON o.id=a.order_id
    JOIN click_shop_payments c ON c.payment_attempt_id=a.id
    LEFT JOIN click_handoff_orders handoff ON handoff.order_id=o.id
    LEFT JOIN click_subscription_adjustments adjustment ON adjustment.payment_id=p.id
    LEFT JOIN click_top_up_grants pack ON pack.payment_id=p.id AND pack.order_id=o.id
    LEFT JOIN LATERAL (SELECT COALESCE(sum(units) FILTER(WHERE kind='answers'),0) AS answers,
       COALESCE(sum(units) FILTER(WHERE kind='drafts'),0) AS drafts,
       COALESCE(sum(units) FILTER(WHERE kind='pages'),0) AS pages FROM click_top_up_usage
       WHERE workspace_id=o.workspace_id AND payment_id=pack.payment_id AND status='consumed'
    ) pack_usage ON pack.payment_id IS NOT NULL
    LEFT JOIN paid_subscription_months term ON term.payment_id=COALESCE(adjustment.month_payment_id,p.id)
    LEFT JOIN LATERAL (SELECT coalesce(sum(units),0) AS used FROM ai_usage_ledger
       WHERE workspace_id=o.workspace_id AND period_start=to_char(term.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
         AND (o.customer_user_id=user_id OR EXISTS(SELECT 1 FROM workspaces w WHERE w.id=o.workspace_id AND w.type='business'))
         AND feature='legal_chat' AND status='consumed') answer_usage ON term.payment_id IS NOT NULL AND pack.payment_id IS NULL
    LEFT JOIN LATERAL (SELECT coalesce(sum(units) FILTER(WHERE metric='drafts'),0) AS drafts,
       coalesce(sum(units) FILTER(WHERE metric='pages'),0) AS pages FROM subscription_usage
       WHERE workspace_id=o.workspace_id AND period_start=to_char(term.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
         AND (o.customer_user_id=user_id OR EXISTS(SELECT 1 FROM workspaces w WHERE w.id=o.workspace_id AND w.type='business'))
         AND status='consumed') document_usage ON term.payment_id IS NOT NULL AND pack.payment_id IS NULL
    ORDER BY CASE r.status WHEN 'requested' THEN 0 WHEN 'review' THEN 1 ELSE 2 END,r.ticket_created_at DESC,r.payment_id`)).rows;
}

export async function requestClickRefund(input: {
  paymentId: string; workspaceId: string; userId: string; subject: string; message: string; severity: string; ticketId?: string;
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
    if (existing) {
      if (input.ticketId && existing.ticket_id !== input.ticketId) throw new BillingDomainError("REFUND_ALREADY_REQUESTED",409,"A refund request already exists.");
      return String(existing.ticket_id);
    }
    if (payment.status !== "settled") throw new BillingDomainError("INVALID_INPUT",409,"Payment is no longer eligible.");
    const ticketId = input.ticketId ?? randomUUID();
    const at = new Date().toISOString();
    if (input.ticketId) {
      const allowed = await client.query(`SELECT id FROM support_tickets
        WHERE id=$1 AND workspace_id=$2 AND requester_user_id=$3 AND status NOT IN ('resolved','closed')
          AND NOT EXISTS(SELECT 1 FROM click_lawyer_continuity c WHERE c.ticket_id=$1 AND c.payment_id<>$4) FOR UPDATE`,
      [ticketId,input.workspaceId,input.userId,input.paymentId]);
      if (!allowed.rowCount) throw new BillingDomainError("TICKET_UNAVAILABLE",404,"Support ticket not found.");
      const linked = await client.query("SELECT 1 FROM click_refund_requests WHERE ticket_id=$1",[ticketId]);
      if (linked.rowCount) throw new BillingDomainError("TICKET_UNAVAILABLE",409,"This support ticket is already linked to a refund.");
      await client.query("UPDATE support_tickets SET status='open',updated_at=$2,closed_at=NULL WHERE id=$1",[ticketId,at]);
    } else {
      await client.query(`INSERT INTO support_tickets(id,workspace_id,requester_user_id,category,severity,status,subject,created_at,updated_at)
        VALUES($1,$2,$3,'tariff',$4,'open',$5,$6,$6)`, [ticketId,input.workspaceId,input.userId,input.severity,input.subject,at]);
    }
    await client.query(`INSERT INTO support_messages(id,ticket_id,author_user_id,author_type,body,created_at)
      VALUES($1,$2,$3,'requester',$4,$5)`, [`click-refund:${payment.id}`,ticketId,input.userId,input.message,at]);
    await client.query("INSERT INTO click_refund_requests(payment_id,ticket_id) VALUES($1,$2)", [payment.id,ticketId]);
    return ticketId;
  });
}

export async function recordFinanceReturn(input:{paymentId:string;reviewer:string;amountMinor:number;receipt:string;evidence:string;reason:string},run=transaction){
  const receipt=clickReceiptUrl(input.receipt);
  if(!receipt || !Number.isSafeInteger(input.amountMinor) || input.amountMinor<=0)
    throw new BillingDomainError("INVALID_INPUT",400,"Check return amount and fiscal receipt.");
  return run(async client=>{
    const row=(await client.query(`SELECT p.amount_minor,p.workspace_id,r.ticket_id FROM payments p
      JOIN click_refund_requests r ON p.id=r.payment_id JOIN payment_attempts a ON a.payment_id=p.id
      JOIN marketplace_orders o ON o.id=a.order_id WHERE p.id=$1 AND p.status='settled' AND a.provider='click'
      AND o.order_type='SUBSCRIPTION' AND r.status IN ('requested','review') FOR UPDATE OF p,r`,[input.paymentId])).rows[0];
    const returned=(await client.query("SELECT coalesce(sum(amount_minor),0) AS total FROM click_finance_returns WHERE payment_id=$1",[input.paymentId])).rows[0];
    if(!row || Number(returned.total)+input.amountMinor>=row.amount_minor)
      throw new BillingDomainError("INVALID_INPUT",409,"Only a confirmed proportional return is allowed.");
    await client.query(`INSERT INTO click_finance_returns(id,payment_id,reviewer,amount_minor,evidence,receipt)
      VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),input.paymentId,input.reviewer,input.amountMinor,input.evidence,receipt]);
    await client.query(`UPDATE click_refund_requests SET status='review',decision_by=$2,decision_reason=$3,decided_at=now()
      WHERE payment_id=$1`,[input.paymentId,input.reviewer,input.reason]);
    await recordOutcome(client,row.ticket_id,input.reviewer,input.reason);
    return "review";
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
    if (!payment || (await client.query("SELECT 1 FROM click_finance_returns WHERE payment_id=$1",[input.paymentId])).rowCount || payment.request_status !== "requested" || payment.status !== "settled") {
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
    if((await client.query("SELECT 1 FROM click_finance_returns WHERE payment_id=$1",[input.paymentId])).rowCount)
      throw new BillingDomainError("ORDER_NOT_CONFIRMABLE",409,"Reconcile the prior proportional return.");
    if (!request || !(request.status === "processing" || (input.providerEvidence && request.status === "review"))) {
      throw new BillingDomainError("ORDER_NOT_CONFIRMABLE",409,"Refund has not been approved.");
    }
    const at = new Date().toISOString();
    const payment = (await client.query(`UPDATE payments SET status='refunded',updated_at=$2 WHERE id=$1 AND status='settled' RETURNING amount_minor`, [input.paymentId,at])).rows[0];
    if (!payment) throw new BillingDomainError("ORDER_NOT_CONFIRMABLE",409,"Payment already reconciled.");
    await client.query("UPDATE click_refund_requests SET status='refunded',refunded_at=$2 WHERE payment_id=$1", [input.paymentId,at]);
    const {rows:[{split}]} = await client.query(`SELECT EXISTS(SELECT 1 FROM payment_attempts a
      JOIN click_split_orders o ON o.order_id=a.order_id WHERE a.payment_id=$1) AS split`,[input.paymentId]);
    await queueClickFiscalDocuments(client,input.paymentId,"refund",split);
    if ((await client.query("UPDATE paid_subscription_months SET refunded_at=$2 WHERE payment_id=$1", [input.paymentId,at])).rowCount) {
      await client.query(`UPDATE click_renewals SET authorized_at=NULL,card_id=NULL,disabled_at=$2,revision=revision+1,
        retry_at=NULL,grace_until=NULL,pending_plan=NULL WHERE workspace_id=$1`,[workspace.workspace_id,at]);
    }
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
    await client.query(`UPDATE lawyer_access_grants g SET revoked_at=$2,revoke_reason='payment_refunded'
      FROM click_lawyer_continuity c WHERE c.payment_id=$1 AND c.replacement_grant_id=g.id AND g.revoked_at IS NULL`,[input.paymentId,at]);
    await client.query(`UPDATE lawyer_requests r SET status='access_revoked',updated_at=$2
      FROM click_lawyer_continuity c WHERE c.payment_id=$1 AND c.replacement_request_id=r.id AND r.status='access_granted'`,[input.paymentId,at]);
    await client.query("UPDATE click_lawyer_continuity SET status='refunded',updated_at=clock_timestamp() WHERE payment_id=$1",[input.paymentId]);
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
