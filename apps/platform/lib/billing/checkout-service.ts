import type { SqlDatabase } from "../storage/database";
import { sha256 } from "../auth/crypto";
import { calculatePricing } from "./pricing";
import { BASIS_POINTS_SCALE } from "./money";
import { isTopUp, subscriptionExtras, subscriptionPlans, type TopUpKind } from "../../config/pricing";
import { aiAnswerCeilingQuery, canAddAnswerPack, subscriptionPeriod, workspaceEntitlements } from "./entitlements";
import { clickCheckoutScope, clickCredentials, isClickAcceptancePlan } from "./click-shop";
import { clickAdvanceReceipt, clickWebsite } from "./click-website";

export class BillingDomainError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "BillingDomainError";
  }
}

type WorkspaceActor = Readonly<{ userId: string; workspaceId: string }>;

type PlanVersionRow = {
  id: string;
  planId: string;
  planCode: string;
  nameRu: string;
  nameUz: string;
  nameEn: string | null;
  billingPeriod: string;
  priceMinor: number;
  currency: string;
};

type PricingPolicyRow = {
  id: string;
  providerCommissionRateBasisPoints: number;
  providerFeeBearer: string;
  vatRateBasisPoints: number;
};

type TaxProfileRow = {
  id: string;
  vatRateBasisPoints: number;
  taxModel: string;
  payerStatus: string;
};

export type CheckoutOrderView = Readonly<{
  order: Record<string, unknown>;
  items: readonly Record<string, unknown>[];
  pricingSnapshot: Record<string, unknown> | null;
  invoice: Record<string, unknown> | null;
  paymentAttempt: Record<string, unknown> | null;
  delivery?: {workspaceName:string; through:string|null; paidThrough?:string; receiptAvailable?:boolean; advanceReceipt?:boolean;
    paymentId?:string; refundedAt?:string; partialRefundMinor?:number; refundReceiptAvailable?:boolean};
}>;

type Adjustment = "upgrade" | TopUpKind;
const adjustmentTitles = {
  answers: [`${subscriptionExtras.answers.units} ответов ИИ`, `${subscriptionExtras.answers.units} ta AI javobi`, `${subscriptionExtras.answers.units} AI answers`],
  drafts: [`${subscriptionExtras.drafts.units} черновиков документов`, `${subscriptionExtras.drafts.units} ta hujjat qoralamasi`, `${subscriptionExtras.drafts.units} document drafts`],
  pages: [`${subscriptionExtras.pages.units} страниц анализа`, `${subscriptionExtras.pages.units} ta tahlil sahifasi`, `${subscriptionExtras.pages.units} analysis pages`],
} as const;

function externalId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
}

function isUniqueError(error: unknown): boolean {
  return (typeof error === "object" && error !== null && "code" in error && error.code === "23505")
    || /UNIQUE constraint failed/i.test(error instanceof Error ? error.message : String(error));
}

export async function readCheckoutOrder(
  db: SqlDatabase,
  actor: WorkspaceActor,
  orderId: string,
): Promise<CheckoutOrderView | null> {
  const [orderResult, itemsResult, snapshotResult, invoiceResult, attemptResult] = await db.batch([
    db.prepare(`SELECT id,external_id AS externalId,order_type AS orderType,status,currency,
      total_amount_minor AS totalAmountMinor,accepted_pricing_snapshot_id AS acceptedPricingSnapshotId,
      provider,provider_status AS providerStatus,expires_at AS expiresAt,settled_at AS settledAt,
      failed_at AS failedAt,created_at AS createdAt,updated_at AS updatedAt
      FROM marketplace_orders WHERE id=? AND workspace_id=? AND customer_user_id=? LIMIT 1`)
      .bind(orderId, actor.workspaceId, actor.userId),
    db.prepare(`SELECT id,item_type AS itemType,reference_type AS referenceType,reference_id AS referenceId,
      title_ru AS titleRu,title_uz AS titleUz,title_en AS titleEn,quantity,unit_amount_minor AS unitAmountMinor,
      base_amount_minor AS baseAmountMinor,tax_amount_minor AS taxAmountMinor,
      total_amount_minor AS totalAmountMinor,currency
      FROM order_items WHERE order_id=? ORDER BY created_at,id`).bind(orderId),
    db.prepare(`SELECT id,version,lawyer_base_amount_minor AS lawyerBaseAmountMinor,
      lawyer_vat_amount_minor AS lawyerVatAmountMinor,lawyer_gross_amount_minor AS lawyerGrossAmountMinor,
      juro_base_amount_minor AS juroBaseAmountMinor,juro_vat_amount_minor AS juroVatAmountMinor,
      juro_gross_amount_minor AS juroGrossAmountMinor,subscription_credit_minor AS subscriptionCreditMinor,
      discount_amount_minor AS discountAmountMinor,provider_commission_rate_basis_points AS providerCommissionRateBasisPoints,
      provider_commission_amount_minor AS providerCommissionAmountMinor,client_total_minor AS clientTotalMinor,
      expected_provider_settlement_minor AS expectedProviderSettlementMinor,
      lawyer_expected_payout_minor AS lawyerExpectedPayoutMinor,juro_expected_revenue_minor AS juroExpectedRevenueMinor,
      currency,tax_policy_version_id AS taxPolicyVersionId,pricing_policy_version_id AS pricingPolicyVersionId,created_at AS createdAt
      FROM pricing_snapshots WHERE order_id=? ORDER BY version DESC LIMIT 1`).bind(orderId),
    db.prepare(`SELECT id,external_id AS externalId,invoice_number AS invoiceNumber,status,
      subtotal_minor AS subtotalMinor,tax_amount_minor AS taxAmountMinor,total_amount_minor AS totalAmountMinor,
      currency,due_at AS dueAt,issued_at AS issuedAt,paid_at AS paidAt,voided_at AS voidedAt,
      created_at AS createdAt,updated_at AS updatedAt
      FROM subscription_invoices WHERE order_id=? LIMIT 1`).bind(orderId),
    db.prepare(`SELECT id,external_id AS externalId,provider,provider_attempt_id AS providerAttemptId,
      provider_status AS providerStatus,internal_status AS internalStatus,amount_minor AS amountMinor,
      currency,checkout_url AS checkoutUrl,expires_at AS expiresAt,settled_at AS settledAt,
      failed_at AS failedAt,created_at AS createdAt,updated_at AS updatedAt
      FROM payment_attempts WHERE order_id=? ORDER BY created_at DESC LIMIT 1`).bind(orderId),
  ]);
  const order = orderResult.results[0] as Record<string, unknown> | undefined;
  if (!order) return null;
  let delivery: CheckoutOrderView["delivery"];
  if (order.provider === "click") {
    const row = await db.prepare(`SELECT w.name AS workspaceName,COALESCE(q.prepaid_difference,0) AS difference,q.starts_at AS boundary,
      CASE WHEN f.order_id IS NOT NULL THEN 'free' ELSE (SELECT p.code FROM order_items i JOIN subscription_plan_versions v ON v.id=i.reference_id
        JOIN subscription_plans p ON p.id=v.plan_id WHERE i.order_id=q.order_id LIMIT 1) END AS plan,
      h.ends_at AS adjustmentEnd,m.ends_at AS latestEnd,m.anniversary
      FROM workspaces w LEFT JOIN click_subscription_adjustments a ON a.order_id=? LEFT JOIN click_term_quotes q ON q.order_id=?
      LEFT JOIN click_free_top_ups f ON f.order_id=? AND f.workspace_id=w.id
      LEFT JOIN paid_subscription_months h ON h.payment_id=a.month_payment_id
      LEFT JOIN LATERAL (SELECT ends_at,anniversary FROM paid_subscription_months
        WHERE workspace_id=w.id AND refunded_at IS NULL ORDER BY ends_at DESC LIMIT 1) m ON true
      WHERE w.id=?`).bind(order.id,order.id,order.id,actor.workspaceId)
      .first<{workspaceName:string;plan:string;difference:number;boundary:Date|null;adjustmentEnd:Date|null;latestEnd:Date|null;anniversary:Date|null}>();
    if (row) {
      const quotedAt = new Date(String(order.createdAt));
      order.prepaidDifference = row.difference;
      order.plan = row.plan;
      const startsAt = row.boundary ? new Date(row.boundary) : quotedAt;
      const itemType = (itemsResult.results[0] as {itemType:string} | undefined)?.itemType;
      const pack = isTopUp(itemType ?? "");
      delivery = {workspaceName:row.workspaceName,through:pack ? subscriptionPeriod(quotedAt,quotedAt.toISOString()).periodEnd
        : row.adjustmentEnd ? new Date(row.adjustmentEnd).toISOString()
        : itemType === "SUBSCRIPTION_PERIOD"
          ? subscriptionPeriod(startsAt,startsAt === quotedAt ? quotedAt.toISOString() : new Date(row.anniversary!).toISOString()).periodEnd
          : null};
      if (order.orderType === "SUBSCRIPTION" &&
        (order.status === "ACTIVE" || order.providerStatus === "refunded" || order.providerStatus === "fulfilment_review")) {
        const settled = await db.prepare(`SELECT t.payment_id AS paymentId,COALESCE(pack.expires_at,prepaid.ends_at,term.ends_at) AS paidThrough,
          c.service_id AS serviceId,r.refunded_at AS refundedAt,
          (SELECT COALESCE(sum(amount_minor),0)::int FROM click_finance_returns
            WHERE payment_id=t.payment_id) AS partialRefundMinor,
          EXISTS (SELECT 1 FROM click_fiscal_documents f WHERE f.payment_id=t.payment_id
            AND f.kind='refund' AND f.seller='juro' AND f.status='available') AS refundReceiptAvailable,
          EXISTS (SELECT 1 FROM click_fiscal_documents f WHERE f.payment_id=t.payment_id
            AND f.kind='sale' AND f.seller='juro' AND f.status='available') AS receiptAvailable
          FROM payment_attempts t
          LEFT JOIN click_refund_requests r ON r.payment_id=t.payment_id AND r.status='refunded'
          LEFT JOIN click_shop_payments c ON c.payment_attempt_id=t.id
          LEFT JOIN click_subscription_adjustments a ON a.payment_id=t.payment_id
          LEFT JOIN click_top_up_grants pack ON pack.payment_id=t.payment_id AND pack.order_id=t.order_id
          LEFT JOIN paid_subscription_months term ON term.payment_id=COALESCE(a.month_payment_id,t.payment_id)
          LEFT JOIN paid_subscription_months prepaid ON prepaid.payment_id=a.prepaid_payment_id AND prepaid.refunded_at IS NULL
          WHERE t.order_id=? AND t.provider='click' AND t.payment_id IS NOT NULL
            AND (pack.payment_id IS NOT NULL OR term.refunded_at IS NULL OR r.refunded_at IS NOT NULL)
          LIMIT 1`).bind(order.id).first<{paymentId:string;paidThrough:Date|null;receiptAvailable:boolean;serviceId:string;
            refundedAt:Date|null;partialRefundMinor:number;refundReceiptAvailable:boolean}>();
        if (settled) {
          delivery.paymentId = settled.paymentId;
          if (settled.partialRefundMinor>0) delivery.partialRefundMinor = settled.partialRefundMinor;
          if (settled.refundedAt) delivery.refundedAt = new Date(settled.refundedAt).toISOString();
          else if (settled.paidThrough) delivery.paidThrough = new Date(settled.paidThrough).toISOString();
          if (pack) delivery.through = delivery.paidThrough ?? null;
          delivery.receiptAvailable = Boolean(settled.receiptAvailable);
          delivery.refundReceiptAvailable = Boolean(settled.refundReceiptAvailable);
          delivery.advanceReceipt = clickAdvanceReceipt(settled.serviceId,order.orderType);
        }
      }
    }
  }
  return Object.freeze({
    order,
    items: Object.freeze(itemsResult.results as Record<string, unknown>[]),
    pricingSnapshot: (snapshotResult.results[0] as Record<string, unknown> | undefined) ?? null,
    invoice: (invoiceResult.results[0] as Record<string, unknown> | undefined) ?? null,
    paymentAttempt: (attemptResult.results[0] as Record<string, unknown> | undefined) ?? null,
    ...(delivery ? {delivery} : {}),
  });
}

export async function createSubscriptionCheckout(
  db: SqlDatabase,
  actor: WorkspaceActor,
  input: Readonly<{ requestId: string; provider?: "click"; acceptance?: boolean } & (
    | { freeTopUp: TopUpKind; planVersionId?: never; adjustment?: never; handoff?: never }
    | { freeTopUp?: never; planVersionId: string; adjustment?: Adjustment; handoff?: {lawyerUserId:string;documentIds:string[]} }
  )>,
  now = new Date(),
): Promise<CheckoutOrderView> {
  const idempotencyKey = `checkout:subscription:${actor.userId}:${input.requestId}`;
  const freeTopUp = input.freeTopUp;
  if (freeTopUp !== undefined && (!isTopUp(freeTopUp) || input.provider !== "click" || input.handoff || input.adjustment ||
    input.planVersionId || clickCheckoutScope(actor) !== "public")) {
    throw new BillingDomainError("PLAN_UNAVAILABLE",404,"Checkout unavailable.");
  }
  const orderItemType = input.handoff ? "LAWYER_HANDOFF" : freeTopUp ?? input.adjustment ?? "SUBSCRIPTION_PERIOD";
  if (input.handoff && (input.provider !== "click" || input.adjustment)) throw new BillingDomainError("PLAN_UNAVAILABLE",404,"Checkout unavailable.");
  if (input.acceptance && (input.provider !== "click" || orderItemType !== "SUBSCRIPTION_PERIOD")) {
    throw new BillingDomainError("PLAN_UNAVAILABLE",404,"Only one Starter month is available for CLICK acceptance.");
  }
  const replayCheckout = async () => {
    const existing = await db.prepare(
      "SELECT id FROM marketplace_orders WHERE idempotency_key=? LIMIT 1",
    ).bind(idempotencyKey).first<{ id: string }>();
    if (!existing) return null;
    const replay = (await readCheckoutOrder(db, actor, existing.id))!;
    const handoffMatches = !input.handoff || await db.prepare(`SELECT 1 AS matches FROM click_handoff_orders
      WHERE order_id=? AND lawyer_user_id=? AND document_ids @> ?::jsonb AND document_ids <@ ?::jsonb`).bind(
      existing.id, input.handoff.lawyerUserId, JSON.stringify(input.handoff.documentIds), JSON.stringify(input.handoff.documentIds),
    ).first<number>("matches");
    if (!replay || (replay.order.provider === "click") !== (input.provider === "click") || replay.items[0]?.referenceId !== (freeTopUp ?? input.planVersionId)
      || (replay.items[0]?.referenceType === "free_top_up") !== Boolean(freeTopUp)
      || replay.items[0]?.itemType !== orderItemType || !handoffMatches) {
      throw new BillingDomainError("IDEMPOTENCY_CONFLICT", 409, "Checkout request already used.");
    }
    return replay;
  };
  const previousCheckout = await replayCheckout();
  if (previousCheckout) return previousCheckout;

  const minuteCutoff = new Date(now.getTime() - 60_000).toISOString();
  const recent = await db.prepare(
    "SELECT COUNT(*) AS count FROM marketplace_orders WHERE customer_user_id=? AND created_at>=?",
  ).bind(actor.userId, minuteCutoff).first<{ count: number }>();
  if (Number(recent?.count ?? 0) >= 10) {
    throw new BillingDomainError("RATE_LIMITED", 429, "Слишком много попыток оформления / Rasmiylashtirish urinishlari juda ko‘p.");
  }

  const at = now.toISOString();
  const [plan, policy, taxProfile] = await Promise.all([
    freeTopUp ? Promise.resolve({id:freeTopUp,planCode:"free",billingPeriod:"one_time",currency:"UZS",
      nameRu:adjustmentTitles[freeTopUp][0],nameUz:adjustmentTitles[freeTopUp][1],nameEn:adjustmentTitles[freeTopUp][2],
      priceMinor:subscriptionExtras[freeTopUp].priceMinor})
    : input.handoff ? Promise.resolve({id:input.planVersionId,planCode:"handoff",planId:"",billingPeriod:"one_time",currency:"UZS",
      nameRu:"Передача дела юристу",nameUz:"Ishni yuristga topshirish",nameEn:"Case handoff",priceMinor:subscriptionExtras.handoff.priceMinor})
      : db.prepare(`SELECT v.id,v.plan_id AS planId,p.code AS planCode,v.name_ru AS nameRu,v.name_uz AS nameUz,v.name_en AS nameEn,
      v.billing_period AS billingPeriod,v.price_minor AS priceMinor,v.currency
      FROM subscription_plan_versions v JOIN subscription_plans p ON p.id=v.plan_id
      WHERE v.id=? AND p.status='active' AND v.approval_status='approved'
        AND v.effective_from<=? AND (v.effective_to IS NULL OR v.effective_to>?) LIMIT 1`)
      .bind(input.planVersionId, at, at).first<PlanVersionRow>(),
    db.prepare(`SELECT v.id,v.provider_commission_rate_basis_points AS providerCommissionRateBasisPoints,
      v.provider_fee_bearer AS providerFeeBearer,v.vat_rate_basis_points AS vatRateBasisPoints
      FROM pricing_policy_versions v JOIN pricing_policies p ON p.id=v.policy_id
      WHERE p.code='subscription_standard' AND p.status='approved' AND v.approval_status='approved'
        AND v.effective_from<=? AND (v.effective_to IS NULL OR v.effective_to>?)
      ORDER BY v.version DESC LIMIT 1`).bind(at, at).first<PricingPolicyRow>(),
    db.prepare(`SELECT id,vat_rate_basis_points AS vatRateBasisPoints,tax_model AS taxModel,payer_status AS payerStatus
      FROM tax_profiles WHERE subject_type='PLATFORM' AND subject_id='JURO' AND service_type='SUBSCRIPTION'
        AND approval_status='approved' AND effective_from<=? AND (effective_to IS NULL OR effective_to>?)
      ORDER BY version DESC LIMIT 1`).bind(at, at).first<TaxProfileRow>(),
  ]);
  if (!plan || plan.currency !== "UZS") throw new BillingDomainError("PLAN_UNAVAILABLE", 404, "Тариф не утверждён / Tarif tasdiqlanmagan.");
  if (input.acceptance && (plan.billingPeriod !== "monthly" || !isClickAcceptancePlan(plan.planCode,plan.priceMinor))) {
    throw new BillingDomainError("PLAN_UNAVAILABLE",404,"Only one Starter month is available for CLICK acceptance.");
  }
  if (plan.planCode === "lawyer") throw new BillingDomainError("PLAN_UNAVAILABLE", 404, "This plan has been retired.");
  if (!policy) throw new BillingDomainError("PRICING_POLICY_UNAVAILABLE", 503, "Расчёт оплаты не утверждён / To‘lov hisobi tasdiqlanmagan.");
  if (!taxProfile || taxProfile.taxModel === "MANUAL_TAX_POLICY") {
    throw new BillingDomainError("TAX_POLICY_UNAVAILABLE", 503, "Налоговая политика не утверждена / Soliq siyosati tasdiqlanmagan.");
  }
  if (input.provider !== "click" && policy.providerCommissionRateBasisPoints !== 0) {
    throw new BillingDomainError("STANDARD_PAYMENT_POLICY_INVALID", 503, "Стандартная оплата ожидает отдельную нулевую provider-комиссию.");
  }
  if (input.provider === "click" && !input.handoff) {
    const website = clickCredentials()?.serviceId === clickWebsite.serviceId;
    if (policy.providerFeeBearer !== "PLATFORM_ABSORBS" ||
      (website && policy.providerCommissionRateBasisPoints !== clickWebsite.acquiringRateBps)) {
      throw new BillingDomainError("PRICING_POLICY_UNAVAILABLE",503,"Review the approved CLICK fee.");
    }
    if (policy.vatRateBasisPoints !== taxProfile.vatRateBasisPoints ||
      (taxProfile.payerStatus === "NOT_VAT_PAYER" && taxProfile.vatRateBasisPoints !== 0) ||
      (website && (taxProfile.payerStatus !== clickWebsite.payerStatus || taxProfile.vatRateBasisPoints !== clickWebsite.vatRateBps))) {
      throw new BillingDomainError("TAX_POLICY_UNAVAILABLE",503,"Review the approved VAT treatment.");
    }
  }

  const vatRate = taxProfile.vatRateBasisPoints;
  if (input.provider === "click" && !input.handoff && !freeTopUp && !subscriptionPlans.some(candidate =>
    candidate.code === plan.planCode && candidate.priceMinor > 0 && candidate.priceMinor === plan.priceMinor,
  )) throw new BillingDomainError("PLAN_UNAVAILABLE", 404, "This plan is unavailable for online purchases.");
  const prior = input.provider === "click" && !input.handoff && !freeTopUp ? await db.prepare(`SELECT m.payment_id AS paymentId,m.starts_at AS startsAt,
    m.ends_at AS endsAt,p.code,v.price_minor AS price,r.grace_until AS graceUntil,r.pending_plan AS pendingPlan
    FROM paid_subscription_months m JOIN subscription_plan_versions v ON v.id=m.plan_version_id
    JOIN subscription_plans p ON p.id=v.plan_id
    LEFT JOIN click_renewals r ON r.workspace_id=m.workspace_id AND r.due_at=m.ends_at
    WHERE m.workspace_id=? AND m.refunded_at IS NULL ORDER BY m.ends_at DESC LIMIT 1`).bind(actor.workspaceId)
    .first<{paymentId:string;startsAt:Date;endsAt:Date;code:string;price:number;graceUntil:Date|null;pendingPlan:string|null}>() : null;
  const prepaid = prior && new Date(prior.startsAt) > now ? prior : null;
  if (!input.adjustment && prior?.pendingPlan && prior.pendingPlan!==plan.planCode && new Date(prior.endsAt)>now)
    throw new BillingDomainError("ORDER_NOT_CONFIRMABLE",409,"Cancel the scheduled plan change before renewing this plan.");
  if (!input.adjustment && prepaid) throw new BillingDomainError("ORDER_NOT_CONFIRMABLE",409,"Next month is already paid.");
  const boundary = prior && (new Date(prior.endsAt)>now || (prior.graceUntil && new Date(prior.graceUntil)>now))
    ? new Date(prior.endsAt).toISOString() : null;
  let prepaidDifference = 0;
  let gross = plan.priceMinor;
  let expiresAt = new Date(now.getTime() + 30 * 60_000).toISOString();
  let adjustment: {month: string; units: number; limits: string | null} | undefined;
  const kind = input.adjustment;
  const freeTerms = freeTopUp ? await workspaceEntitlements(db,actor.workspaceId,now) : null;
  if (freeTopUp && freeTerms) {
    const owner = await db.prepare(`SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
      WHERE m.workspace_id=? AND m.user_id=? AND m.status='active' AND m.role='owner' AND w.type IN ('individual','business')`)
      .bind(actor.workspaceId,actor.userId).first();
    if (!owner || freeTerms.planCode !== "free" || freeTerms.readOnly) {
      throw new BillingDomainError("PLAN_UNAVAILABLE",409,"No eligible Free allowance.");
    }
  }
  if (orderItemType === "answers") {
    const terms = freeTerms ?? await workspaceEntitlements(db,actor.workspaceId,now);
    const ceiling = await db.prepare(aiAnswerCeilingQuery).first<{value:string}>();
    if (!canAddAnswerPack(terms.limits.answers,ceiling?.value))
      throw new BillingDomainError("PLAN_UNAVAILABLE",409,"This pack exceeds the answer limit.");
  }
  if (kind) {
    if (input.provider !== "click") throw new BillingDomainError("PLAN_UNAVAILABLE",404,"Checkout unavailable.");
    const month = await db.prepare(`SELECT m.payment_id AS paymentId,p.code,v.price_minor AS price,
      to_char(m.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS startsAt,
      to_char(m.ends_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS endsAt
      FROM paid_subscription_months m JOIN subscription_plan_versions v ON v.id=m.plan_version_id
      JOIN subscription_plans p ON p.id=v.plan_id
      WHERE m.workspace_id=? AND m.refunded_at IS NULL AND m.starts_at<=?::timestamptz AND m.ends_at>?::timestamptz LIMIT 1`)
      .bind(actor.workspaceId,at,at).first<{paymentId:string;code:string;price:number;startsAt:string;endsAt:string}>();
    if (!month || (kind === "upgrade" ? month.code !== "starter" || plan.planCode !== "advanced"
      : (plan.planCode === "company") !== (month.code === "company"))) {
      throw new BillingDomainError("PLAN_UNAVAILABLE",409,"No eligible paid month.");
    }
    expiresAt = [expiresAt,month.endsAt].sort()[0]!;
    if (kind === "upgrade") {
      const remaining = BigInt(Date.parse(month.endsAt) - now.getTime());
      const length = BigInt(Date.parse(month.endsAt) - Date.parse(month.startsAt));
      const prorate = (difference: number) => Number(BigInt(difference) * remaining / length);
      if (prepaid && prepaid.code !== "starter") throw new BillingDomainError("PLAN_UNAVAILABLE",409,"Prepaid plan changed.");
      prepaidDifference = prepaid ? plan.priceMinor - prepaid.price : 0;
      gross = prorate(plan.priceMinor - month.price) + prepaidDifference;
      const starter = subscriptionPlans.find(candidate => candidate.code === "starter")!.limits;
      const advanced = subscriptionPlans.find(candidate => candidate.code === "advanced")!.limits;
      adjustment = {month: month.paymentId,units: 0,limits: JSON.stringify({...advanced,
        answers: starter.answers + prorate(advanced.answers - starter.answers),
        drafts: starter.drafts + prorate(advanced.drafts - starter.drafts),
        pages: starter.pages + prorate(advanced.pages - starter.pages),
      })};
    } else {
      gross = subscriptionExtras[kind].priceMinor;
      adjustment = {month:month.paymentId,units:subscriptionExtras[kind].units,limits:null};
    }
    if (gross <= 0) throw new BillingDomainError("PLAN_UNAVAILABLE",409,"Quote a new paid month.");
    if (gross < 1_000 * 100) throw new BillingDomainError("CLICK_BELOW_MINIMUM",409,"The quote is below CLICK's minimum payment.");
  }
  const net = input.provider === "click" ? Math.round(gross * BASIS_POINTS_SCALE / (BASIS_POINTS_SCALE + vatRate)) : gross;
  const pricing = calculatePricing({
    currency: "UZS",
    lawyerBaseAmountMinor: 0,
    lawyerVatRateBasisPoints: 0,
    juroBaseAmountMinor: net,
    ...(input.provider === "click" ? { juroGrossAmountMinor: gross } : {}),
    juroVatRateBasisPoints: vatRate,
    subscriptionCreditMinor: 0,
    discountAmountMinor: 0,
    providerCommissionRateBasisPoints: input.provider === "click" ? policy.providerCommissionRateBasisPoints : 0,
    providerFeeBearer: "PLATFORM_ABSORBS",
    taxPolicyVersionId: taxProfile.id,
    pricingPolicyVersionId: policy.id,
    calculatedAt: at,
  });
  if (input.provider === "click" && pricing.clientTotalMinor !== gross) {
    throw new BillingDomainError("TAX_POLICY_UNAVAILABLE", 503, "The approved tax calculation does not match the published price.");
  }
  const orderId = crypto.randomUUID();
  const calculationHash = await sha256(JSON.stringify({orderId,pricing}));
  const snapshotId = crypto.randomUUID();
  const itemId = crypto.randomUUID();
  const invoiceId = crypto.randomUUID();
  const orderExternalId = externalId("juro_ord");
  const invoiceExternalId = externalId("juro_inv");
  const invoiceNumber = `JURO-${now.getUTCFullYear()}-${invoiceExternalId.slice(-12).toUpperCase()}`;

  try {
    await db.batch([
      db.prepare(`INSERT INTO marketplace_orders(
        id,external_id,workspace_id,customer_user_id,order_type,status,currency,total_amount_minor,
        idempotency_key,version,expires_at,created_at,updated_at,provider
      ) VALUES (?,?,?,?,?,'PRICED','UZS',?,?,?,?,?,?,?)`).bind(
        orderId, orderExternalId, actor.workspaceId, actor.userId, input.handoff ? "LAWYER_HANDOFF" : "SUBSCRIPTION",
        pricing.clientTotalMinor, idempotencyKey, 1, expiresAt, at, at, input.provider ?? null,
      ),
      db.prepare(`INSERT INTO order_items(
        id,order_id,item_type,reference_type,reference_id,title_ru,title_uz,title_en,quantity,
        unit_amount_minor,base_amount_minor,tax_amount_minor,total_amount_minor,currency,created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
        itemId, orderId, orderItemType, freeTopUp ? "free_top_up" : input.handoff ? "lawyer_request" : "subscription_plan_version", plan.id,
        kind && kind !== "upgrade" ? adjustmentTitles[kind][0] : plan.nameRu,
        kind && kind !== "upgrade" ? adjustmentTitles[kind][1] : plan.nameUz,
        kind && kind !== "upgrade" ? adjustmentTitles[kind][2] : plan.nameEn, 1, net, net,
        pricing.juroVatAmountMinor, pricing.juroGrossAmountMinor, "UZS", at,
      ),
      ...(freeTopUp && freeTerms ? [db.prepare(`INSERT INTO click_free_top_ups(order_id,workspace_id,kind,units,period_start,period_end)
        VALUES (?,?,?,?,?,?)`).bind(orderId,actor.workspaceId,freeTopUp,subscriptionExtras[freeTopUp].units,freeTerms.periodStart,freeTerms.periodEnd)] : []),
      ...(input.provider === "click" && !input.handoff && !freeTopUp ? [db.prepare(`INSERT INTO click_term_quotes(order_id,prior_payment_id,starts_at,prepaid_difference)
        VALUES (?,?,?,?)`).bind(orderId,prior?.paymentId ?? null,boundary,prepaidDifference)] : []),
      ...(adjustment ? [db.prepare(`INSERT INTO click_subscription_adjustments(order_id,month_payment_id,kind,units,limits_json,prepaid_payment_id,prepaid_limits)
        VALUES (?,?,?,?,?,?,?)`).bind(orderId,adjustment.month,kind,adjustment.units,adjustment.limits,
          prepaidDifference ? prepaid!.paymentId : null,prepaidDifference ? JSON.stringify(subscriptionPlans.find(p=>p.code==="advanced")!.limits) : null)] : []),
      ...(input.handoff ? [db.prepare(`INSERT INTO click_handoff_orders(order_id,request_id,lawyer_user_id,document_ids)
        VALUES (?,?,?,?::jsonb)`).bind(orderId,plan.id,input.handoff.lawyerUserId,JSON.stringify(input.handoff.documentIds))] : []),
      db.prepare(`INSERT INTO pricing_snapshots(
        id,order_id,version,lawyer_base_amount_minor,lawyer_vat_amount_minor,lawyer_gross_amount_minor,
        juro_base_amount_minor,juro_vat_amount_minor,juro_gross_amount_minor,subscription_credit_minor,
        discount_amount_minor,provider_commission_rate_basis_points,provider_commission_base_minor,
        provider_commission_amount_minor,provider_commission_allocation_json,client_total_minor,
        expected_provider_settlement_minor,lawyer_expected_payout_minor,juro_expected_revenue_minor,
        currency,tax_policy_version_id,pricing_policy_version_id,calculation_hash,created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
        snapshotId, orderId, 1, pricing.lawyerBaseAmountMinor, pricing.lawyerVatAmountMinor,
        pricing.lawyerGrossAmountMinor, pricing.juroBaseAmountMinor, pricing.juroVatAmountMinor,
        pricing.juroGrossAmountMinor, pricing.subscriptionCreditMinor, pricing.discountAmountMinor,
        pricing.providerCommissionRateBasisPoints, pricing.providerCommissionBaseMinor,
        pricing.providerCommissionAmountMinor, JSON.stringify({ lawyerMinor: pricing.lawyerCommissionShareMinor, platformMinor: pricing.juroCommissionShareMinor }),
        pricing.clientTotalMinor, pricing.expectedProviderSettlementMinor, pricing.lawyerExpectedPayoutMinor,
        pricing.juroExpectedRevenueMinor, "UZS", taxProfile.id, policy.id, calculationHash, at,
      ),
      db.prepare(`INSERT INTO subscription_invoices(
        id,external_id,order_id,workspace_id,invoice_number,status,subtotal_minor,tax_amount_minor,
        total_amount_minor,currency,due_at,version,created_at,updated_at
      ) VALUES (?,?,?,?,?,'draft',?,?,?,'UZS',?,1,?,?)`).bind(
        invoiceId, invoiceExternalId, orderId, actor.workspaceId, invoiceNumber,
        net, pricing.juroVatAmountMinor, pricing.clientTotalMinor, expiresAt, at, at,
      ),
      db.prepare(`INSERT INTO workspace_audit_events(
        id,workspace_id,actor_user_id,entity_type,entity_id,action,metadata_json,created_at
      ) VALUES (?,?,?,'marketplace_order',?,'checkout_priced',?,?)`).bind(
        crypto.randomUUID(), actor.workspaceId, actor.userId, orderId,
        JSON.stringify({ orderType: "SUBSCRIPTION", ...(freeTopUp ? {freeTopUp} : {planVersionId: plan.id}), pricingPolicyVersionId: policy.id, taxProfileId: taxProfile.id }), at,
      ),
    ]);
  } catch (error) {
    if (!isUniqueError(error)) throw error;
    const replay = await replayCheckout();
    if (!replay) throw error;
    return replay;
  }
  return (await readCheckoutOrder(db, actor, orderId))!;
}

export async function confirmSubscriptionCheckout(
  db: SqlDatabase,
  actor: WorkspaceActor,
  orderId: string,
  input: Readonly<{ requestId: string; renewalMode: "ONE_TIME" | "AUTO_RENEW"; checkoutUrl: string }>,
  now = new Date(),
): Promise<CheckoutOrderView> {
  const view = await readCheckoutOrder(db, actor, orderId);
  if (!view) throw new BillingDomainError("ORDER_UNAVAILABLE", 404, "Заказ недоступен / Buyurtma mavjud emas.");
  const order = view.order;
  if (order.provider === "click" || order.orderType !== "SUBSCRIPTION" || !view.pricingSnapshot || !view.invoice) {
    throw new BillingDomainError("ORDER_NOT_CONFIRMABLE", 409, "Заказ нельзя подтвердить / Buyurtmani tasdiqlab bo‘lmaydi.");
  }
  const retryAfterFailure = Boolean(
    order.acceptedPricingSnapshotId
    && order.status === "AWAITING_PAYMENT"
    && view.paymentAttempt?.internalStatus === "failed",
  );
  if (order.acceptedPricingSnapshotId && !retryAfterFailure) return view;
  const retired = await db.prepare(`SELECT 1 AS retired FROM order_items i
    JOIN subscription_plan_versions v ON v.id=i.reference_id JOIN subscription_plans p ON p.id=v.plan_id
    WHERE i.order_id=? AND p.code='lawyer' LIMIT 1`).bind(orderId).first("retired");
  if (retired) throw new BillingDomainError("PLAN_UNAVAILABLE", 404, "This plan has been retired.");
  if (!retryAfterFailure && order.status !== "PRICED") throw new BillingDomainError("ORDER_NOT_CONFIRMABLE", 409, "Заказ уже изменился / Buyurtma holati o‘zgargan.");
  if (typeof order.expiresAt === "string" && Date.parse(order.expiresAt) <= now.getTime()) {
    throw new BillingDomainError("ORDER_EXPIRED", 409, "Расчёт истёк / Hisob muddati tugagan.");
  }

  const at = now.toISOString();
  const attemptIdempotency = `checkout:confirm:${actor.userId}:${input.requestId}`;
  const existingAttempt = await db.prepare(
    "SELECT id FROM payment_attempts WHERE order_id=? AND idempotency_key=? LIMIT 1",
  ).bind(orderId, attemptIdempotency).first();
  if (existingAttempt) return (await readCheckoutOrder(db, actor, orderId))!;
  const attemptCutoff = new Date(now.getTime() - 60 * 60_000).toISOString();
  const attemptCount = await db.prepare(`SELECT COUNT(*) AS count FROM payment_attempts a
    JOIN marketplace_orders o ON o.id=a.order_id
    WHERE a.order_id=? AND o.customer_user_id=? AND a.created_at>=?`)
    .bind(orderId, actor.userId, attemptCutoff).first<{ count: number }>();
  if (Number(attemptCount?.count ?? 0) >= 20) {
    throw new BillingDomainError("RATE_LIMITED", 429, "Слишком много попыток оплаты / To‘lov urinishlari juda ko‘p.");
  }
  const attemptId = crypto.randomUUID();
  const providerAttemptId = externalId("sandbox_pay");
  const invoiceId = String(view.invoice.id);
  const snapshotId = String(view.pricingSnapshot.id);
  const totalAmountMinor = Number(view.pricingSnapshot.clientTotalMinor);
  const autoRenew = input.renewalMode === "AUTO_RENEW";
  const consentId = `subscription-renewal:${orderId}`;
  const auditId = `checkout-confirmed:${orderId}`;
  const orderUpdate = retryAfterFailure
    ? db.prepare(`UPDATE marketplace_orders SET provider_status='created',failed_at=NULL,version=version+1,updated_at=?
        WHERE id=? AND workspace_id=? AND customer_user_id=? AND status='AWAITING_PAYMENT' AND provider='sandbox' AND accepted_pricing_snapshot_id=?`)
      .bind(at, orderId, actor.workspaceId, actor.userId, snapshotId)
    : db.prepare(`UPDATE marketplace_orders SET accepted_pricing_snapshot_id=?,total_amount_minor=?,
        status='AWAITING_PAYMENT',provider='sandbox',provider_status='created',version=version+1,updated_at=?
        WHERE id=? AND workspace_id=? AND customer_user_id=? AND status='PRICED' AND provider IS NULL AND accepted_pricing_snapshot_id IS NULL`)
      .bind(snapshotId, totalAmountMinor, at, orderId, actor.workspaceId, actor.userId);
  await db.batch([
    orderUpdate,
    db.prepare(`UPDATE subscription_invoices SET status='issued',issued_at=?,updated_at=?
      WHERE id=? AND status='draft'`).bind(at, at, invoiceId),
    db.prepare(`INSERT INTO payment_attempts(
      id,external_id,order_id,provider,provider_attempt_id,provider_status,internal_status,amount_minor,currency,
      idempotency_key,checkout_url,expires_at,version,created_at,updated_at
    ) VALUES (?,?,?,'sandbox',?,'created','client_action_required',?,'UZS',?,?,?,1,?,?)`).bind(
      attemptId, externalId("juro_pay"), orderId, providerAttemptId, totalAmountMinor, attemptIdempotency,
      input.checkoutUrl, order.expiresAt ?? null, at, at,
    ),
    db.prepare(`INSERT OR IGNORE INTO consents(
      id,user_id,workspace_id,type,version,scope_json,granted_at
    ) VALUES (?,?,?,'subscription_checkout','2026-08-03',?,?)`).bind(
      consentId, actor.userId, actor.workspaceId,
      JSON.stringify({ orderId, pricingSnapshotId: snapshotId, renewalMode: input.renewalMode, autoRenew }), at,
    ),
    db.prepare(`INSERT OR IGNORE INTO workspace_audit_events(
      id,workspace_id,actor_user_id,entity_type,entity_id,action,metadata_json,created_at
    ) VALUES (?,?,?,'marketplace_order',?,'checkout_confirmed',?,?)`).bind(
      auditId, actor.workspaceId, actor.userId, orderId,
      JSON.stringify({ pricingSnapshotId: snapshotId, paymentAttemptId: attemptId, renewalMode: input.renewalMode }), at,
    ),
  ]);
  const confirmed = await readCheckoutOrder(db, actor, orderId);
  if (!confirmed?.order.acceptedPricingSnapshotId) {
    throw new BillingDomainError("ORDER_CONFIRMATION_CONFLICT", 409, "Заказ уже обрабатывается / Buyurtma qayta ishlanmoqda.");
  }
  return confirmed;
}
