import { createHash, randomUUID } from "node:crypto";
import { reserveCharge,declinedCharge,applyRenewalChoice,type CardChoice } from "./click-charges";
import type { PoolClient } from "pg";
import { isTopUp, subscriptionExtras } from "../../config/pricing";
import { transaction } from "../practice/access";
import { BillingDomainError } from "./checkout-service";
import { clickAcceptanceAvailable, clickCheckoutScope, clickCheckoutUrl, isClickAcceptancePlan, type ClickCallback } from "./click-shop";
import { cardPaymentsEnabled } from "./click-cards";
import { aiAnswerCeilingQuery, canAddAnswerPack, entitlementsOutsidePaidMonth, subscriptionPeriod } from "./entitlements";
import { postClickLedger, type ClickLedgerLine } from "./click-ledger";
import { queueClickFiscalDocuments } from "./click-fiscal";
import { clickAdvanceReceipt } from "./click-website";

type Sale = {
  id: string;
  order_type: string;
  workspace_id: string;
  customer_user_id: string;
  expires_at: string;
  status: string;
  provider: string | null;
  total_amount_minor: number;
  snapshot_id: string;
  plan_version_id: string;
  plan_code: string;
  billing_period: string | null;
  juro_base_amount_minor: number;
  juro_vat_amount_minor: number;
  juro_gross_amount_minor: number;
  lawyer_gross_amount_minor: number;
  lawyer_expected_payout_minor: number;
  reference_id: string;
  item_type: string;
  free_top_up: boolean;
};

const saleQuery = `SELECT o.id,o.order_type,o.workspace_id,o.customer_user_id,o.expires_at,o.status,o.provider,o.total_amount_minor,
    s.id AS snapshot_id,s.juro_base_amount_minor,s.juro_vat_amount_minor,s.juro_gross_amount_minor,s.lawyer_gross_amount_minor,
    s.lawyer_expected_payout_minor,
    v.id AS plan_version_id,CASE WHEN f.order_id IS NOT NULL THEN 'free' ELSE p.code END AS plan_code,
    v.billing_period,i.item_type,i.reference_id,f.order_id IS NOT NULL AS free_top_up
  FROM marketplace_orders o
  JOIN order_items i ON i.order_id=o.id AND i.item_type IN ('SUBSCRIPTION_PERIOD','upgrade','answers','drafts','pages','LAWYER_HANDOFF','LEGAL_SERVICE')
  JOIN pricing_snapshots s ON s.order_id=o.id AND (o.accepted_pricing_snapshot_id IS NULL OR s.id=o.accepted_pricing_snapshot_id)
  LEFT JOIN subscription_plan_versions v ON v.id=i.reference_id LEFT JOIN subscription_plans p ON p.id=v.plan_id
  LEFT JOIN click_free_top_ups f ON f.order_id=o.id AND f.workspace_id=o.workspace_id
    AND i.reference_type='free_top_up' AND i.reference_id=f.kind AND i.item_type=f.kind
  WHERE o.order_type IN ('SUBSCRIPTION','LAWYER_HANDOFF','LEGAL_SERVICE') AND o.id=$1 ORDER BY s.version DESC LIMIT 1`;

async function ownerCanPurchase(client: PoolClient, sale: Sale) {
  if (sale.item_type === "LAWYER_HANDOFF") return Boolean(await handoffTarget(client,sale));
  if (sale.item_type === "LEGAL_SERVICE") return Boolean(await approvedSplitTarget(client,sale));
  const { rowCount } = await client.query(`SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.status='active' AND m.role='owner'
      AND ((w.type='business' AND $3='company') OR (w.type='individual' AND $3 IN ('starter','advanced'))
        OR ($4 AND w.type IN ('individual','business')))
    FOR SHARE OF m`,
  [sale.workspace_id, sale.customer_user_id, sale.plan_code, sale.free_top_up]);
  return Boolean(rowCount);
}

async function approvedSplitTarget(client: PoolClient, sale: Sale) {
  return (await client.query<{id:string;lawyer_user_id:string;lawyer_profile_id:string;lawyer_counterparty_id:number;juro_counterparty_id:number}>(`SELECT p.id,p.lawyer_user_id,p.lawyer_profile_id,
      s.lawyer_counterparty_id,s.juro_counterparty_id
      FROM click_split_orders s JOIN legal_service_proposals p ON p.id=$2
      JOIN lawyer_profiles l ON l.id=p.lawyer_profile_id AND l.user_id=p.lawyer_user_id
      JOIN click_marketplace_payees y ON y.lawyer_profile_id=l.id AND y.enabled AND y.counterparty_id=s.lawyer_counterparty_id
      JOIN lawyer_access_grants g ON g.lawyer_request_id=p.lawyer_request_id AND g.lawyer_user_id=p.lawyer_user_id
        AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at::timestamptz>now())
      WHERE s.order_id=$1 AND p.client_user_id=$3 AND p.workspace_id=$4 AND p.status='ACCEPTED'
        AND l.status='public_approved' AND l.marketplace_status='public_approved'
        AND case_visible_to(p.case_id,$3)
      LIMIT 1 FOR SHARE OF p,l,y,g`, [sale.id,sale.reference_id,sale.customer_user_id,sale.workspace_id])).rows[0];
}

async function handoffTarget(client: PoolClient, sale: Sale) {
  return (await client.query<{request_id:string;case_id:string;lawyer_user_id:string;document_ids:string[]}>(`SELECT
      h.request_id,r.case_id,h.lawyer_user_id,h.document_ids FROM click_handoff_orders h
      JOIN lawyer_requests r ON r.id=h.request_id AND r.workspace_id=$2 AND r.requester_user_id=$3
      JOIN lawyer_profiles p ON p.id=r.lawyer_profile_id AND p.user_id=h.lawyer_user_id
      JOIN conflict_checks c ON c.lawyer_request_id=r.id AND c.lawyer_profile_id=p.id AND c.status='clear'
      JOIN workspace_members m ON m.workspace_id=r.workspace_id AND m.user_id=r.requester_user_id AND m.status='active'
      WHERE h.order_id=$1 AND r.status='awaiting_user_consent' AND p.status='public_approved' AND p.marketplace_status='public_approved'
        AND case_visible_to(r.case_id,$3) AND NOT EXISTS(SELECT 1 FROM lawyer_access_grants g WHERE g.lawyer_request_id=r.id)
        AND NOT EXISTS(SELECT 1 FROM click_lawyer_continuity continuity
          JOIN payments previous_payment ON previous_payment.id=continuity.payment_id AND previous_payment.status='settled'
          JOIN marketplace_orders previous_order ON previous_order.id=continuity.order_id
            AND previous_order.customer_user_id=r.requester_user_id AND previous_order.workspace_id=r.workspace_id
          JOIN lawyer_requests previous_request ON previous_request.id=continuity.source_request_id
            AND previous_request.case_id=r.case_id AND previous_request.lawyer_profile_id<>r.lawyer_profile_id
          WHERE continuity.status='contacted')
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(h.document_ids) selected(id)
          WHERE NOT EXISTS (SELECT 1 FROM documents d WHERE d.id=selected.id AND d.case_id=r.case_id
            AND d.workspace_id=r.workspace_id AND d.owner_user_id=r.requester_user_id AND d.archived_at IS NULL))
      LIMIT 1 FOR SHARE OF r,p,c,m`,
    [sale.id,sale.workspace_id,sale.customer_user_id])).rows[0];
}

type Term = { id: string; provider: string; status: string; plan_code: string; started_at: string | null; current_period_ends_at: string | null };

async function paidMonth(client: PoolClient, sale: Sale, now: Date) {
  const quote = (await client.query(`SELECT q.prior_payment_id,q.starts_at,r.grace_until FROM click_term_quotes q
    LEFT JOIN click_renewals r ON r.workspace_id=$2 AND r.due_at=q.starts_at WHERE q.order_id=$1`,[sale.id,sale.workspace_id])).rows[0];
  const previous = (await client.query<Term>("SELECT id,provider,status,plan_code,started_at,current_period_ends_at FROM subscriptions WHERE workspace_id=$1 FOR UPDATE", [sale.workspace_id])).rows[0];
  const latest = previous?.provider === "click" ? (await client.query<{payment_id:string; starts_at:Date; ends_at: Date; anniversary: Date}>(`
    SELECT payment_id,starts_at,ends_at,anniversary FROM paid_subscription_months WHERE workspace_id=$1 AND refunded_at IS NULL
    ORDER BY ends_at DESC LIMIT 1`, [sale.workspace_id])).rows[0] : null;
  const end = previous?.provider === "click" ? latest?.ends_at ?? null
    : previous?.current_period_ends_at ? new Date(previous.current_period_ends_at) : null;
  if (latest && latest.starts_at > now) return null;
  if (quote && (latest?.payment_id ?? null) !== quote.prior_payment_id) return null;
  if (quote?.starts_at && end && end <= now) {
    if (end.getTime() !== quote.starts_at.getTime() || (!quote.grace_until && now.getTime()-end.getTime()>72*3600000)) return null;
    return {subscriptionId:previous!.id, startsAt:end.toISOString(), anniversary:latest!.anniversary.toISOString(),
      periodEnd:subscriptionPeriod(end,latest!.anniversary.toISOString()).periodEnd};
  }
  if (previous?.provider === "click" && !latest) {
    return { subscriptionId: previous.id, startsAt: now.toISOString(), anniversary: now.toISOString(),
      periodEnd: subscriptionPeriod(now, now.toISOString()).periodEnd };
  }
  const active = previous && ["active", "trialing"].includes(previous.status) && (!end || end > now);
  if (active && (!end || !previous.started_at || previous.provider !== "click")) return null;
  const start = active && end ? end : now;
  const anniversary = active ? latest?.anniversary.toISOString() ?? previous.started_at! : now.toISOString();
  const {periodEnd} = subscriptionPeriod(start, anniversary);
  if (Date.parse(periodEnd) <= start.getTime()) return null;
  return { subscriptionId: previous?.id ?? randomUUID(), startsAt: start.toISOString(), anniversary, periodEnd };
}

// The workspace is locked by both checkout and the callback. Recheck the
// plan and ceiling using the current allowance, even if it reset after quote.
async function eligibleFreeTopUp(client: PoolClient, sale: Sale, now: Date) {
  if (!isTopUp(sale.item_type)) return false;
  const pack = subscriptionExtras[sale.item_type];
  if (sale.total_amount_minor !== pack.priceMinor) return false;
  const {periodStart} = subscriptionPeriod(now);
  const {rows:[row]} = await client.query(`SELECT w.type AS "workspaceType",s.provider,s.plan_code AS "planCode",s.status,
      s.started_at AS "startedAt",s.current_period_ends_at AS "currentPeriodEndsAt",v.entitlements_json AS "termsJson",
      (${aiAnswerCeilingQuery}) AS ceiling,
      (SELECT COALESCE(sum(COALESCE((g.by_period->>$5::text)::integer,0)
        + CASE WHEN g.expires_at>$6 THEN g.remaining ELSE 0 END),0) FROM click_top_up_balances g
        WHERE g.workspace_id=f.workspace_id AND g.kind='answers' AND g.purchased_at<=$6
          AND g.expires_at>$5::text::timestamptz) AS answers
    FROM click_free_top_ups f JOIN workspaces w ON w.id=f.workspace_id
    LEFT JOIN subscriptions s ON s.workspace_id=f.workspace_id
    LEFT JOIN subscription_plan_versions v ON v.id=s.plan_version_id
    WHERE f.order_id=$1 AND f.workspace_id=$2 AND f.payment_id IS NULL AND f.kind=$3 AND f.units=$4
      AND NOT EXISTS (SELECT 1 FROM paid_subscription_months m
        LEFT JOIN click_renewals r ON r.workspace_id=m.workspace_id AND r.due_at=m.ends_at
        WHERE m.workspace_id=f.workspace_id AND m.refunded_at IS NULL AND m.starts_at<=$6
          AND GREATEST(m.ends_at,r.grace_until)>$6)`,
    [sale.id,sale.workspace_id,sale.item_type,pack.units,periodStart,now]);
  if (!row) return false;
  const terms = entitlementsOutsidePaidMonth(row,now);
  if (terms.planCode !== "free" || terms.readOnly) return false;
  return sale.item_type !== "answers" || canAddAnswerPack(terms.limits.answers + Number(row.answers),row.ceiling);
}

async function eligibleAdjustment(client: PoolClient, sale: Sale, now: Date, prepared = false) {
  if (sale.free_top_up) return eligibleFreeTopUp(client,sale,now);
  const {rowCount} = await client.query(`SELECT 1 FROM click_subscription_adjustments a
    JOIN paid_subscription_months m ON m.payment_id=a.month_payment_id
    WHERE a.order_id=$1 AND a.payment_id IS NULL AND m.workspace_id=$2 AND m.refunded_at IS NULL
      AND (m.ends_at>$3 OR ($4 AND a.kind<>'upgrade'))
      AND (a.kind<>'upgrade' OR a.prepaid_payment_id IS NOT DISTINCT FROM
        (SELECT payment_id FROM paid_subscription_months WHERE workspace_id=$2 AND refunded_at IS NULL AND starts_at>$3 ORDER BY starts_at LIMIT 1))
      AND (a.kind<>'upgrade' OR NOT EXISTS (
        SELECT 1 FROM click_effective_adjustments prior JOIN payments p ON p.id=prior.payment_id AND p.status='settled'
        WHERE prior.month_payment_id=a.month_payment_id AND prior.kind='upgrade'
      ))`, [sale.id,sale.workspace_id,now.toISOString(),prepared]);
  return Boolean(rowCount);
}

async function eligiblePlanPurchase(client: PoolClient, sale: Sale, now: Date) {
  if (sale.item_type === "LAWYER_HANDOFF" || sale.item_type === "LEGAL_SERVICE") return true;
  if (sale.item_type !== "SUBSCRIPTION_PERIOD") return eligibleAdjustment(client,sale,now);
  const change = await client.query(`SELECT 1 FROM click_renewals WHERE workspace_id=$1 AND pending_plan<>$2
    AND (due_at>$3 OR grace_until>$3)`,[sale.workspace_id,sale.plan_code,now]);
  return !change.rowCount && Boolean(await paidMonth(client,sale,now));
}

function isAcceptanceSale(sale: Sale) {
  return sale.item_type === "SUBSCRIPTION_PERIOD" && sale.billing_period === "monthly" &&
    isClickAcceptancePlan(sale.plan_code,sale.total_amount_minor);
}

export async function startClickSubscription(
  input: { orderId: string; workspaceId: string; userId: string; returnUrl: string; card?:CardChoice; split?: boolean; acceptance?: boolean },
  config: { merchantId: string; serviceId: string },
  now = new Date(),
  run = transaction,
) {
  return run(async client => {
    await client.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [input.workspaceId]);
    const sale = (await client.query<Sale>(saleQuery, [input.orderId])).rows[0];
    if (!sale || (input.card && (sale.item_type==="LAWYER_HANDOFF" || sale.item_type==="LEGAL_SERVICE")) || sale.provider !== "click" || Boolean(input.split) !== (sale.item_type === "LEGAL_SERVICE")
      || sale.workspace_id !== input.workspaceId || sale.customer_user_id !== input.userId || !await ownerCanPurchase(client, sale)) {
      throw new BillingDomainError("ORDER_UNAVAILABLE", 404, "Order unavailable.");
    }
    if (input.acceptance || clickCheckoutScope(input)==="acceptance") {
      if (!isAcceptanceSale(sale)) {
        throw new BillingDomainError("PLAN_UNAVAILABLE",404,"Only one Starter month is available for CLICK acceptance.");
      }
      if (!await clickAcceptanceAvailable(client,input,input.card?.mode==="renew")) {
        throw new BillingDomainError("ORDER_NOT_CONFIRMABLE",409,"The CLICK acceptance limit has been reached.");
      }
    }
    const last = (await client.query<{ id:string; checkout_url: string; internal_status: string }>(`SELECT id,checkout_url,internal_status FROM payment_attempts
      WHERE order_id=$1 AND provider='click' ORDER BY created_at DESC,id DESC LIMIT 1`, [sale.id])).rows[0];
    if (last?.internal_status === "prepared") return input.card ? "" : input.returnUrl;
    if (last?.internal_status === "client_action_required") {
      if (!last.checkout_url || Date.parse(sale.expires_at)>now.getTime()) return input.card ? "" : last.checkout_url || input.returnUrl;
    }
    if (Date.parse(sale.expires_at) <= now.getTime() || !["PRICED","AWAITING_PAYMENT"].includes(sale.status) ||
        !await eligiblePlanPurchase(client, sale, now)) throw new BillingDomainError("ORDER_NOT_CONFIRMABLE", 409, "Review or create a new order.");
    const other = await client.query(`SELECT 1 FROM payment_attempts a JOIN marketplace_orders o ON o.id=a.order_id
      WHERE o.workspace_id=$1 AND a.provider='click' AND a.order_id<>$2
        AND (a.internal_status='prepared' OR (a.internal_status='client_action_required' AND (a.expires_at>$3 OR a.checkout_url IS NULL))) LIMIT 1`,
    [sale.workspace_id, sale.id, now.toISOString()]);
    if (other.rowCount) throw new BillingDomainError("ORDER_NOT_CONFIRMABLE", 409, "Another checkout is in progress for this workspace.");
    const attemptId = randomUUID();
    const url = clickCheckoutUrl(config, attemptId, sale.total_amount_minor, input.returnUrl).href;
    const at = now.toISOString();
    await client.query(`INSERT INTO payment_attempts(id,external_id,order_id,provider,provider_attempt_id,provider_status,internal_status,amount_minor,currency,idempotency_key,checkout_url,expires_at,created_at,updated_at)
      VALUES($1,$1,$2,'click',$1,'created','client_action_required',$3,'UZS',$1,$4,$5,$6,$6)`,
    [attemptId, sale.id, sale.total_amount_minor, input.card ? null : url, sale.expires_at, at]);
    if(input.card) await reserveCharge(client,input,input.card,attemptId,now,sale);
    await client.query(`UPDATE marketplace_orders SET accepted_pricing_snapshot_id=$2,provider='click',provider_status='created',status='AWAITING_PAYMENT',updated_at=$3,version=version+1 WHERE id=$1`,
    [sale.id, sale.snapshot_id, at]);
    await client.query(`UPDATE subscription_invoices SET status='issued',issued_at=$2,updated_at=$2 WHERE order_id=$1 AND status='draft'`, [sale.id, at]);
    return input.card ? attemptId : url;
  });
}

type Attempt = { id: string; order_id: string; workspace_id: string; internal_status: string; amount_minor: number; payment_id: string | null };
type ProviderAttempt = { prepare_id: number; click_transaction_id: string; click_payment_document_id: string; service_id: string };

const errorNotes: Record<number, string> = {
  0: "Success", [-1]: "Signature check failed", [-2]: "Incorrect amount", [-3]: "Action not found",
  [-4]: "Already paid", [-5]: "Order not found", [-6]: "Transaction not found", [-7]: "Failed to update transaction",
  [-8]: "Error in request", [-9]: "Transaction cancelled",
};

export function clickReply(error: number, event?: ClickCallback, id?: number) {
  const reply = { error, error_note: errorNotes[error] };
  if (!event) return reply;
  return { ...reply, click_trans_id: event.transactionId, merchant_trans_id: event.reference,
    ...(id && (event.prepareId === null ? { merchant_prepare_id: id } : { merchant_confirm_id: id })) };
}

export async function applyClickSubscriptionCallback(service: string, event: ClickCallback, body: string, fixedTime?: Date, run = transaction, split = false,
  options: { source?: "callback" | "merchant_status"; receivedAt?: Date; enforceAvailability?: boolean } = {}) {
  const { source = "callback", receivedAt = fixedTime ?? new Date(), enforceAvailability = false } = options;
  return run(async client => {
    const order = (await client.query<{ workspace_id: string }>(`SELECT o.workspace_id FROM payment_attempts a
      JOIN marketplace_orders o ON o.id=a.order_id WHERE a.provider='click' AND a.id=$1`, [event.reference])).rows[0];
    if (!order) return clickReply(-5, event);
    await client.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [order.workspace_id]);
    const now = fixedTime ?? new Date();
    const attempt = (await client.query<Attempt>("SELECT * FROM payment_attempts WHERE id=$1 FOR UPDATE", [event.reference])).rows[0];
    const sale = (await client.query<Sale>(saleQuery, [attempt.order_id])).rows[0];
    if (!sale || split !== (sale.item_type === "LEGAL_SERVICE")) return clickReply(-5,event);
    if (event.amountMinor !== attempt.amount_minor || event.amountMinor !== sale.total_amount_minor) return clickReply(-2, event);
    const splitOffer = split ? await approvedSplitTarget(client,sale) : null;
    const prepareReply = (id: number) => ({
      ...clickReply(0,event,id),
      ...(splitOffer ? {split:[
        {cntrg_id:splitOffer.lawyer_counterparty_id,amount:sale.lawyer_gross_amount_minor/100},
        {cntrg_id:splitOffer.juro_counterparty_id,amount:sale.juro_gross_amount_minor/100},
      ]} : {}),
    });
    const card = (await client.query("SELECT dispatched_at,document_id,acceptance,due_at FROM click_card_charges WHERE attempt_id=$1",[attempt.id])).rows[0];
    if (card && (!card.dispatched_at || (card.document_id && card.document_id!==event.paymentDocumentId))) return clickReply(-6,event);
    const recorded = (await client.query<ProviderAttempt>("SELECT * FROM click_shop_payments WHERE payment_attempt_id=$1", [attempt.id])).rows[0];
    const match = recorded && recorded.service_id === service &&
      recorded.click_transaction_id === event.transactionId && recorded.click_payment_document_id === event.paymentDocumentId;
    if (recorded && (!match || (event.prepareId !== null && recorded.prepare_id !== event.prepareId))) return clickReply(-6, event);
    if (attempt.payment_id) {
      if (event.providerError < 0 && match && event.prepareId !== null) {
        await client.query("UPDATE payment_attempts SET provider_status='reversal_review',updated_at=$2 WHERE id=$1 AND provider_status<>'refunded'",
          [attempt.id, now.toISOString()]);
        return clickReply(-9, event);
      }
      return clickReply(-4, event);
    }
    if (attempt.internal_status === "failed") return clickReply(-9, event);
    if (event.prepareId === null) {
      if (match) {
        if ((split && !splitOffer) || (sale.item_type === "LAWYER_HANDOFF" && !await handoffTarget(client,sale))) return clickReply(-9,event);
        return prepareReply(recorded.prepare_id);
      }
      if (event.providerError !== 0 || attempt.internal_status !== "client_action_required" || sale.status !== "AWAITING_PAYMENT"
        || Date.parse(sale.expires_at) <= now.getTime() || !await ownerCanPurchase(client, sale) || !await eligiblePlanPurchase(client, sale, now)) return clickReply(-9, event);
      if (enforceAvailability) {
        if (split || sale.item_type === "LAWYER_HANDOFF") return clickReply(-9,event);
        const actor={userId:sale.customer_user_id,workspaceId:sale.workspace_id};
        const scope=clickCheckoutScope(actor);
        if (!scope || (card && (card.acceptance!==(scope==="acceptance") || !cardPaymentsEnabled(actor))) ||
          (scope === "acceptance" && (!isAcceptanceSale(sale) ||
            !await clickAcceptanceAvailable(client,actor,!!card?.due_at,attempt.id)))) {
          return clickReply(-9,event);
        }
      }
      const reserved = await client.query(`SELECT 1 FROM payment_attempts a JOIN marketplace_orders o ON o.id=a.order_id
        WHERE o.workspace_id=$1 AND a.provider='click' AND a.internal_status='prepared' AND a.id<>$2 LIMIT 1`,
      [sale.workspace_id,attempt.id]);
      if (reserved.rowCount) return clickReply(-9,event);
      const prepared = (await client.query<{ prepare_id: number }>(`INSERT INTO click_shop_payments(payment_attempt_id,service_id,click_transaction_id,click_payment_document_id)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING prepare_id`, [attempt.id, service, event.transactionId, event.paymentDocumentId])).rows[0];
      if (!prepared) return clickReply(-6, event);
      await client.query("UPDATE payment_attempts SET internal_status='prepared',provider_status='prepared' WHERE id=$1", [attempt.id]);
      return prepareReply(prepared.prepare_id);
    }
    if (!match || attempt.internal_status !== "prepared") return clickReply(-6, event);
    const at = now.toISOString();
    if (event.providerError < 0) {
      await client.query("UPDATE payment_attempts SET internal_status='failed',provider_status='cancelled',failed_at=$2,updated_at=$2 WHERE id=$1", [attempt.id, at]);
      await client.query("UPDATE marketplace_orders SET provider_status='cancelled',failed_at=$2,updated_at=$2,version=version+1 WHERE id=$1", [sale.id, at]);
      await declinedCharge(client,attempt.id,false,now);
      await notifyClickCustomer(client, sale, "click_payment_declined", at);
      return clickReply(-9, event);
    }
    if (event.providerError !== 0) return clickReply(-8, event);
    const purchaserEligible = await ownerCanPurchase(client,sale);
    const month = purchaserEligible && sale.item_type === "SUBSCRIPTION_PERIOD" ? await paidMonth(client, sale, now) : null;
    const handoff = sale.item_type === "LAWYER_HANDOFF" ? await handoffTarget(client,sale) : null;
    const adjustment = purchaserEligible && !["SUBSCRIPTION_PERIOD","LAWYER_HANDOFF","LEGAL_SERVICE"].includes(sale.item_type) && await eligibleAdjustment(client,sale,now,true);
    const paymentId = randomUUID();
    if (month) {
      await client.query(`INSERT INTO subscriptions(id,workspace_id,provider,plan_code,plan_version_id,order_id,status,billing_period,started_at,current_period_ends_at,created_at,updated_at)
        VALUES($1,$2,'click',$3,$4,$5,'active','monthly',$6,$7,$8,$8)
        ON CONFLICT(workspace_id) DO UPDATE SET provider='click',plan_code=excluded.plan_code,plan_version_id=excluded.plan_version_id,
          order_id=excluded.order_id,status='active',billing_period='monthly',started_at=excluded.started_at,current_period_ends_at=excluded.current_period_ends_at,
          auto_renew_consent_at=NULL,provider_subscription_id=NULL,provider_customer_id=NULL,cancel_at_period_end=0,grace_period_ends_at=NULL,
          updated_at=excluded.updated_at,version=subscriptions.version+1`,
      [month.subscriptionId, sale.workspace_id, sale.plan_code, sale.plan_version_id, sale.id, month.anniversary, month.periodEnd, at]);
    }
    await client.query(`INSERT INTO payments(id,workspace_id,subscription_id,provider_payment_id,amount_minor,currency,status,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,'UZS','settled',$6,$6)`,
    [paymentId, sale.workspace_id, month?.subscriptionId ?? null, service + ":" + event.paymentDocumentId, event.amountMinor, at]);
    if (!clickAdvanceReceipt(service,sale.order_type)) await queueClickFiscalDocuments(client,paymentId,"sale",split);
    if (month) await client.query(`INSERT INTO paid_subscription_months(payment_id,workspace_id,plan_version_id,anniversary,starts_at,ends_at)
      VALUES($1,$2,$3,$4,$5,$6)`, [paymentId, sale.workspace_id, sale.plan_version_id, month.anniversary, month.startsAt, month.periodEnd]);
    if (adjustment && sale.free_top_up) {
      const credited = await client.query("UPDATE click_free_top_ups SET payment_id=$2 WHERE order_id=$1 AND payment_id IS NULL",[sale.id,paymentId]);
      if (credited.rowCount !== 1) throw new Error("Free pack was already credited");
    } else if (adjustment) {
      await client.query("UPDATE click_subscription_adjustments SET payment_id=$2 WHERE order_id=$1 AND payment_id IS NULL",[sale.id,paymentId]);
    }
    if (handoff) {
      const grant = randomUUID();
      await client.query(`INSERT INTO lawyer_access_grants(id,lawyer_request_id,case_id,lawyer_user_id,granted_by_user_id,created_at)
        VALUES($1,$2,$3,$4,$5,$6)`,[grant,handoff.request_id,handoff.case_id,handoff.lawyer_user_id,sale.customer_user_id,at]);
      await client.query("UPDATE click_handoff_orders SET grant_id=$2 WHERE order_id=$1",[sale.id,grant]);
      await client.query("UPDATE lawyer_requests SET status='access_granted',updated_at=$2 WHERE id=$1",[handoff.request_id,at]);
      await client.query(`INSERT INTO consents(id,user_id,workspace_id,type,version,scope_json,granted_at)
        VALUES($1,$2,$3,'lawyer_case_access','2026-12-10',$4,$5)`,
      [`click-handoff:${grant}`,sale.customer_user_id,sale.workspace_id,JSON.stringify({requestId:handoff.request_id,caseId:handoff.case_id,
        lawyerUserId:handoff.lawyer_user_id,documentIds:handoff.document_ids}),at]);
    }
    await client.query(`UPDATE subscription_invoices SET subscription_id=$2,status='paid',paid_at=$3,updated_at=$3 WHERE order_id=$1 AND status='issued'`,
    [sale.id, month?.subscriptionId ?? null, at]);
    if (splitOffer) {
      const allocationId = randomUUID();
      await client.query("UPDATE legal_service_proposals SET status='FUNDED',updated_at=$2 WHERE id=$1 AND status='ACCEPTED'",[splitOffer.id,at]);
      await client.query(`INSERT INTO settlement_allocations(id,external_id,order_id,proposal_id,workspace_id,lawyer_profile_id,lawyer_user_id,allocation_type,status,
        gross_amount_minor,provider_fee_share_minor,net_amount_minor,currency,idempotency_key,created_at,updated_at)
        VALUES($1,$1,$2,$3,$4,$5,$6,'LEGAL_SERVICE','PENDING_SETTLEMENT',$7::bigint,$7::bigint-$8::bigint,$8::bigint,'UZS',$1,$9,$9)`,
      [allocationId,sale.id,splitOffer.id,sale.workspace_id,splitOffer.lawyer_profile_id,splitOffer.lawyer_user_id,
        sale.lawyer_gross_amount_minor,sale.lawyer_expected_payout_minor,at]);
      await client.query(`INSERT INTO lawyer_payables(id,external_id,settlement_allocation_id,order_id,workspace_id,lawyer_profile_id,lawyer_user_id,
        status,amount_minor,currency,idempotency_key,created_at,updated_at)
        VALUES($1,$1,$2,$3,$4,$5,$6,'PENDING_SETTLEMENT',$7,'UZS',$1,$8,$8)`,
      [randomUUID(),allocationId,sale.id,sale.workspace_id,splitOffer.lawyer_profile_id,splitOffer.lawyer_user_id,sale.lawyer_expected_payout_minor,at]);
    }
    const fulfilled = Boolean(month || adjustment || handoff || splitOffer);
    if(!handoff && !split) {
      const through=month?.periodEnd ?? (adjustment && sale.item_type==="upgrade"
        ? (await client.query("SELECT max(ends_at) AS end_at FROM paid_subscription_months WHERE workspace_id=$1 AND refunded_at IS NULL",[sale.workspace_id])).rows[0].end_at.toISOString() : null);
      await applyRenewalChoice(client,attempt.id,{workspaceId:sale.workspace_id,userId:sale.customer_user_id},sale.plan_code,through,now);
    }
    const captured = fulfilled ? "funded" : "fulfilment_review";
    await client.query(`UPDATE payment_attempts SET payment_id=$2,internal_status='settled',provider_status=$3,settled_at=$4,updated_at=$4 WHERE id=$1`, [attempt.id, paymentId, captured, at]);
    await client.query(`UPDATE marketplace_orders SET status=$2,provider_status=$3,settled_at=$4,updated_at=$4,version=version+1 WHERE id=$1`,
    [sale.id, fulfilled ? "ACTIVE" : "AWAITING_PAYMENT", captured, at]);
    await client.query(`INSERT INTO payment_provider_events(id,provider,provider_event_id,event_type,payload_sha256,signature_verified,internal_status,order_id,payment_attempt_id,received_at,processed_at)
      VALUES($1,'click',$2,$3,$4,$5,'processed',$6,$7,$8,$8)`,
    [randomUUID(), service + ":" + event.transactionId, source === "callback" ? "payment.funded" : "payment.recovered",
      createHash("sha256").update(body).digest("hex"), source === "callback" ? 1 : 0, sale.id, attempt.id, receivedAt.toISOString()]);
    await postClickCapture(client, sale, paymentId, fulfilled, at, splitOffer?.lawyer_profile_id);
    if (!fulfilled) await notifyClickCustomer(client, sale, "click_payment_under_review", at);
    return clickReply(0, event, recorded.prepare_id);
  });
}

async function notifyClickCustomer(client: PoolClient, sale: Sale, kind: "click_payment_declined" | "click_payment_under_review", at: string) {
  const copy = kind === "click_payment_declined" ? [
    ["Оплата через CLICK отклонена", "Текущий срок доступа сохранён. Проверьте заказ и попробуйте оплатить вручную."],
    ["CLICK to‘lovi rad etildi", "Joriy muddat saqlandi. Buyurtmani tekshirib, qayta qo‘lda to‘lang."],
    ["CLICK payment declined", "Your current access continues. Review the order to pay again manually."],
  ] : [
    ["Оплата требует проверки", "Платёж получен. Обратитесь в поддержку с номером заказа."],
    ["To‘lovni tekshirish kerak", "To‘lov olindi. Buyurtma raqami bilan yordam xizmatiga murojaat qiling."],
    ["Payment needs review", "We received your payment. Contact support with your order reference."],
  ];
  await client.query(`INSERT INTO notifications(id,workspace_id,user_id,type,title,body,created_at)
    SELECT $1,$2,u.id,$3,CASE u.locale WHEN 'uz' THEN $6 WHEN 'en' THEN $8 ELSE $4 END,
      CASE u.locale WHEN 'uz' THEN $7 WHEN 'en' THEN $9 ELSE $5 END,$10
    FROM user_profiles u WHERE u.id=$11`, [randomUUID(),sale.workspace_id,kind,...copy.flat(),at,sale.customer_user_id]);
}

async function postClickCapture(client: PoolClient, sale: Sale, paymentId: string, fulfilled: boolean, at: string, lawyerProfileId?: string) {
  const lines: ClickLedgerLine[] = [{code:"CLICK_SETTLEMENT_RECEIVABLE",side:"DEBIT",amount:sale.total_amount_minor}];
  if (fulfilled) {
    lines.push(
      {code:["LAWYER_HANDOFF","LEGAL_SERVICE"].includes(sale.item_type) ? "JURO_REVENUE" : "SUBSCRIPTION_REVENUE",
        side:"CREDIT",amount:sale.juro_base_amount_minor},
      {code:"VAT_PAYABLE",side:"CREDIT",amount:sale.juro_vat_amount_minor},
      {code:"LAWYER_PAYABLE",side:"CREDIT",amount:sale.lawyer_gross_amount_minor,lawyerProfileId},
    );
  } else lines.push({code:"REFUND_LIABILITY",side:"CREDIT",amount:sale.total_amount_minor});
  await postClickLedger(client,{
    id:`click:capture:${paymentId}`,workspaceId:sale.workspace_id,orderId:sale.id,paymentId,
    type:"payment_capture",occurredAt:at,memo:"CLICK payment capture",lines,
  });
}
