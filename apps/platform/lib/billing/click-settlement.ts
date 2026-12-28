import { z } from "zod";
import { transaction } from "../practice/access";
import { BillingDomainError } from "./checkout-service";
import { postClickLedger, type ClickLedgerLine } from "./click-ledger";
import { clickWebsite } from "./click-website";

/** Advances and returns follow their own dates. Bank figures require matched statement evidence. */
export async function clickMonthlySummary(run = transaction) {
  return run(async client => (await client.query(`WITH website AS (
    SELECT p.id,p.created_at::timestamptz AS paid_at,p.amount_minor,s.provider_commission_amount_minor
    FROM click_shop_payments c JOIN payment_attempts a ON a.id=c.payment_attempt_id AND a.provider='click'
    JOIN payments p ON p.id=a.payment_id JOIN marketplace_orders o ON o.id=a.order_id
    JOIN pricing_snapshots s ON s.id=o.accepted_pricing_snapshot_id
    WHERE c.service_id=$1 AND o.order_type='SUBSCRIPTION' AND p.status IN ('settled','refunded')
  ), movements(occurred,advance,returned,expected_fee,fee,bank) AS (
    SELECT paid_at,amount_minor,0,provider_commission_amount_minor,NULL::bigint,NULL::bigint FROM website
    UNION ALL SELECT r.refunded_at,0,w.amount_minor,0,NULL,NULL FROM website w
      JOIN click_refund_requests r ON r.payment_id=w.id WHERE r.refunded_at IS NOT NULL
    UNION ALL SELECT r.created_at,0,r.amount_minor,0,NULL,NULL FROM website w JOIN click_finance_returns r ON r.payment_id=w.id
    UNION ALL SELECT e.occurred_at,0,0,0,CASE WHEN e.movement='payout' THEN e.fee_minor ELSE -e.fee_minor END,
      CASE WHEN e.movement='payout' THEN e.net_minor ELSE -e.net_minor END
      FROM website w JOIN click_settlement_evidence e ON e.payment_id=w.id
      WHERE e.status='matched' AND e.beneficiary='juro' AND e.service_id=$1
  ) SELECT to_char(occurred AT TIME ZONE 'Asia/Tashkent','YYYY-MM') AS month,'UZS' AS currency,
      sum(advance) AS advance_minor,sum(returned) AS returned_minor,sum(expected_fee) AS expected_fee_minor,
      sum(fee) AS fee_minor,sum(bank) AS bank_minor
    FROM movements GROUP BY 1 ORDER BY 1 DESC LIMIT 12`,[clickWebsite.serviceId])).rows);
}

const reference = z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,180}$/);
const money = z.number().int().min(0).max(9_999_999_999);
export const clickSettlementSchema = z.object({
  serviceId: z.string().regex(/^[1-9]\d{0,18}$/),
  reference,
  batchReference: reference,
  documentId: z.string().regex(/^[1-9]\d{0,18}$/),
  movement: z.enum(["payout","refund"]),
  beneficiary: z.enum(["juro","lawyer"]),
  counterpartyId: z.number().int().positive().max(2_147_483_647).nullable(),
  currency: z.literal("UZS"),
  gross: money.positive(),
  fee: z.number().int().min(-9_999_999_999).max(9_999_999_999),
  net: money,
  occurredAt: z.iso.datetime({offset:true}),
}).strict().refine(row => row.gross === row.net + row.fee && (row.movement === "refund" || row.fee >= 0));

type Settlement = z.infer<typeof clickSettlementSchema>;
type Captured = {
  payment_id: string; workspace_id: string; order_id: string; currency: string; attempt_created_at: string;
  refund_at: Date | null; juro_gross_amount_minor: number; lawyer_gross_amount_minor: number;
  lawyer_expected_payout_minor: number;
  juro_counterparty_id: number | null; lawyer_counterparty_id: number | null; lawyer_profile_id: string | null;
  payment_status: string; order_type: string;
  provider_commission_amount_minor: number; expected_provider_settlement_minor: number;
};

/** Imports one verified statement movement. Unknown funds never grant access. */
export async function recordClickSettlement(input: Settlement, reviewer: string, run = transaction, now = new Date()) {
  const row = clickSettlementSchema.parse(input);
  const at = new Date(row.occurredAt).toISOString();
  if (Date.parse(at) > now.getTime() + 60_000) throw new BillingDomainError("INVALID_INPUT",400,"Settlement date lies in the future.");
  const key = [row.serviceId,row.reference];
  return run(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`click-statement:${key.join(":")}`]);
    const evidence = (await client.query(`SELECT *,occurred_at=$3::timestamptz AS same_time
      FROM click_settlement_evidence WHERE service_id=$1 AND reference=$2`,[...key,at])).rows[0];
    if (evidence) {
      const same = evidence.same_time && evidence.batch_reference === row.batchReference && evidence.payment_document_id === row.documentId
        && evidence.movement === row.movement && evidence.beneficiary === row.beneficiary && evidence.counterparty_id === row.counterpartyId
        && evidence.currency === row.currency && Number(evidence.gross_minor) === row.gross && Number(evidence.fee_minor) === row.fee
        && Number(evidence.net_minor) === row.net;
      if (!same) throw new BillingDomainError("SETTLEMENT_REFERENCE_CONFLICT",409,"This provider reference already has different evidence.");
      if (evidence.status === "matched") return {status:"matched",paymentId:String(evidence.payment_id)} as const;
    } else {
      await client.query(`INSERT INTO click_settlement_evidence(service_id,reference,batch_reference,payment_document_id,movement,
        beneficiary,counterparty_id,currency,gross_minor,fee_minor,net_minor,occurred_at,recorded_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [...key,row.batchReference,row.documentId,row.movement,row.beneficiary,row.counterpartyId,row.currency,row.gross,row.fee,row.net,at,reviewer]);
    }
    const candidate = (await client.query(`SELECT p.workspace_id FROM click_shop_payments c
      JOIN payment_attempts a ON a.id=c.payment_attempt_id JOIN payments p ON p.id=a.payment_id
      WHERE c.service_id=$1 AND c.click_payment_document_id=$2`,[row.serviceId,row.documentId])).rows[0];
    if (candidate) await client.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE",[candidate.workspace_id]);
    const payment = candidate ? (await client.query<Captured>(`SELECT p.id AS payment_id,p.workspace_id,p.currency,
      a.created_at AS attempt_created_at,p.status AS payment_status,o.id AS order_id,r.refunded_at AS refund_at,
      o.order_type,s.provider_commission_amount_minor,s.expected_provider_settlement_minor,
      s.juro_gross_amount_minor,s.lawyer_gross_amount_minor,s.lawyer_expected_payout_minor,
      split.juro_counterparty_id,split.lawyer_counterparty_id,
      allocation.lawyer_profile_id
      FROM click_shop_payments c JOIN payment_attempts a ON a.id=c.payment_attempt_id AND a.provider='click'
      JOIN payments p ON p.id=a.payment_id JOIN marketplace_orders o ON o.id=a.order_id
      JOIN pricing_snapshots s ON s.id=o.accepted_pricing_snapshot_id
      LEFT JOIN click_refund_requests r ON r.payment_id=p.id
      LEFT JOIN click_split_orders split ON split.order_id=o.id
      LEFT JOIN settlement_allocations allocation ON allocation.order_id=o.id AND allocation.allocation_type='LEGAL_SERVICE'
      WHERE c.service_id=$1 AND c.click_payment_document_id=$2 LIMIT 1 FOR UPDATE OF p`,[row.serviceId,row.documentId])).rows[0] : null;

    const issue = await settlementIssue(client,row,payment ?? null,at);
    if (issue || !payment) {
      await client.query(`UPDATE click_settlement_evidence SET review_reason=$3,payment_id=$4 WHERE service_id=$1 AND reference=$2`,
      [...key,issue,payment?.payment_id ?? null]);
      return {status:"review",reason:issue ?? "unmatched_payment"} as const;
    }
    const payout = row.movement === "payout";
    const lines: ClickLedgerLine[] = [{
      code:"CLICK_SETTLEMENT_RECEIVABLE",side:payout ? "CREDIT" : "DEBIT",amount:row.gross,
    }];
    if (row.beneficiary === "lawyer") {
      lines.push({code:"LAWYER_PAYABLE",side:payout ? "DEBIT" : "CREDIT",amount:row.gross,lawyerProfileId:payment.lawyer_profile_id!});
    } else {
      lines.push({code:"CLICK_BANK",side:payout ? "DEBIT" : "CREDIT",amount:row.net});
      lines.push({code:"CLICK_COMMISSION_EXPENSE",side:(payout || row.fee < 0) ? "DEBIT" : "CREDIT",amount:Math.abs(row.fee)});
    }
    await postClickLedger(client,{
      id:`click:${row.movement}:${row.beneficiary}:${payment.payment_id}`,
      workspaceId:payment.workspace_id,orderId:payment.order_id,paymentId:payment.payment_id,
      type:payout ? "provider_settlement" : "provider_refund_settlement",
      occurredAt:at,memo:payout ? "CLICK statement payout" : "CLICK statement refund",lines,
    });
    if (payout && row.beneficiary === "lawyer" && payment.payment_status === "settled") {
      await client.query(`UPDATE settlement_allocations SET status='SETTLED',provider_fee_share_minor=$2,net_amount_minor=$3,
        settled_at=$4,updated_at=$4 WHERE order_id=$1 AND allocation_type='LEGAL_SERVICE' AND status='PENDING_SETTLEMENT'`,
      [payment.order_id,row.fee,row.net,at]);
      await client.query(`UPDATE lawyer_payables SET status='PAID',paid_at=$2,updated_at=$2,amount_minor=$3
        WHERE order_id=$1 AND status='PENDING_SETTLEMENT'`,[payment.order_id,at,row.net]);
    }
    await client.query(`UPDATE click_settlement_evidence SET status='matched',review_reason=NULL,payment_id=$3
      WHERE service_id=$1 AND reference=$2`, [...key,payment.payment_id]);
    return {status:"matched",paymentId:payment.payment_id} as const;
  });
}

async function settlementIssue(client: import("pg").PoolClient, row: Settlement, payment: Captured | null, at: string) {
  if (!payment) return "unmatched_payment";
  const lawyer = row.beneficiary === "lawyer";
  const expected = lawyer ? payment.lawyer_gross_amount_minor : payment.juro_gross_amount_minor;
  const recipient = lawyer ? payment.lawyer_counterparty_id : payment.juro_counterparty_id;
  if (payment.currency !== row.currency || expected !== row.gross || recipient !== row.counterpartyId
    || (lawyer && !payment.lawyer_profile_id)) return "incorrect_amount_or_beneficiary";
  if (lawyer && row.movement === "payout" && row.net !== payment.lawyer_expected_payout_minor) return "lawyer_net_differs_from_agreement";
  if (payment.order_type === "SUBSCRIPTION" && row.movement === "payout"
    && (row.fee !== payment.provider_commission_amount_minor || row.net !== payment.expected_provider_settlement_minor)) {
    return "commission_mismatch";
  }
  if (Date.parse(at) < Date.parse(payment.attempt_created_at)) return "settlement_before_checkout";
  if (row.movement === "refund" && (payment.payment_status !== "refunded" || !payment.refund_at)) return "refund_not_confirmed";
  const prior = await client.query(`SELECT 1 FROM click_settlement_evidence
    WHERE status='matched' AND payment_id=$1 AND movement=$2 AND beneficiary=$3`,
  [payment.payment_id,row.movement,row.beneficiary]);
  return prior.rowCount ? "share_already_matched" : null;
}
