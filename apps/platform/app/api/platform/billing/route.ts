import { pricingConfig } from "../../../../config/pricing";
import { paymentHistoryStatement } from "../../../../lib/billing/payment-history";
import { parseJsonRequest } from "../../../../lib/auth/input";
import { aiAnswerCeilingQuery, effectiveAiAnswerLimit, workspaceEntitlements } from "../../../../lib/billing/entitlements";
import { billingPlanSelectionSchema } from "../../../../lib/billing/input";
import { billingErrorMessage } from "../../../../lib/billing/localization";
import { paymentProviderStatus } from "../../../../lib/billing/provider";
import { paymentDemoStatus, paymentFoundationStatus } from "../../../../lib/billing/foundation";
import {
  assertSafeWrite,
  requireApiUser,
  withApiErrors,
} from "../../../../lib/document-builder/auth/api";
import { requireDatabase, runtimeEnv } from "../../../../lib/document-builder/storage/runtime";
import { requireSelectedWorkspace } from "../../../../lib/platform/workspace";
import { canManageTeam } from "../../../../lib/platform/permissions";
import { companyMemberUsage, workspaceUsage } from "../../../../lib/billing/usage";
import { publishedDefinitions } from "../../../../lib/document-builder/registry/published";
import { templatesOnPlan } from "../../../../lib/document-builder/template-access";
import { paymentSettings } from "../../../../lib/billing/click-cards";
import { clickCheckoutScope, isClickAcceptancePlan } from "../../../../lib/billing/click-shop";

function response(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store", pragma: "no-cache" },
  });
}

export const GET = withApiErrors(async function GET(request: Request) {
  const user = await requireApiUser();
  const workspace = await requireSelectedWorkspace(user, request.headers.get("x-juro-workspace-id"));
  const db = requireDatabase();
  const clickScope = workspace.role === "owner" ? clickCheckoutScope({userId: user.id, workspaceId: workspace.id}) : null;
  const [records, entitlements] = await Promise.all([
    db.batch([
      db.prepare(
        `SELECT s.id,s.provider,s.plan_code AS planCode,s.status,s.current_period_ends_at AS currentPeriodEndsAt,
          s.cancel_at_period_end AS cancelAtPeriodEnd,s.created_at AS createdAt,s.updated_at AS updatedAt,
          v.name_ru AS planNameRu,v.name_uz AS planNameUz,v.name_en AS planNameEn
         FROM subscriptions s LEFT JOIN subscription_plan_versions v ON v.id=s.plan_version_id WHERE s.workspace_id=? LIMIT 1`,
      ).bind(workspace.id),
      paymentHistoryStatement(db,workspace,user.id),
    ]),
    workspaceEntitlements(db, workspace.id),
  ]);
  const [subscription, payments] = records;
  const [usage, members, professional, openOrders, definitions, ceiling, paymentOptions] = await Promise.all([
    workspaceUsage(db, workspace.id, user.id, entitlements),
    workspace.type === "business" && canManageTeam(workspace.role)
      ? companyMemberUsage(db, workspace.id, entitlements.periodStart) : [],
    workspace.type === "individual"
      ? db.prepare("SELECT marketplace_status AS status FROM lawyer_profiles WHERE user_id=? LIMIT 1").bind(user.id).first()
      : null,
    db.prepare(`SELECT o.id,o.total_amount_minor AS amountMinor FROM marketplace_orders o
      WHERE o.workspace_id=? AND o.customer_user_id=? AND o.provider='click' AND o.status='AWAITING_PAYMENT'
        AND ((o.expires_at>?) OR EXISTS(SELECT 1 FROM payment_attempts a WHERE a.order_id=o.id AND (a.internal_status='prepared' OR (a.internal_status='client_action_required' AND a.checkout_url IS NULL))))
      ORDER BY o.created_at DESC LIMIT 10`).bind(workspace.id,user.id,new Date().toISOString()).all(),
    publishedDefinitions(),
    db.prepare(aiAnswerCeilingQuery).first<{ value: string }>(),
    clickScope
      ? db.prepare(`SELECT DISTINCT ON (p.code) p.code,v.id,v.price_minor AS priceMinor
          FROM subscription_plan_versions v JOIN subscription_plans p ON p.id=v.plan_id
          WHERE p.status='active' AND v.approval_status='approved' AND v.currency='UZS' AND v.billing_period='monthly'
            AND v.effective_from<=? AND (v.effective_to IS NULL OR v.effective_to>?)
            AND ((?='business' AND p.code='company') OR (?='individual' AND p.code IN ('starter','advanced')))
            AND (?::boolean OR (p.code='starter' AND NOT EXISTS(
              SELECT 1 FROM payment_attempts a JOIN marketplace_orders o ON o.id=a.order_id
              LEFT JOIN click_card_charges c ON c.attempt_id=a.id
              WHERE o.workspace_id=? AND a.provider='click' AND (a.payment_id IS NOT NULL OR c.dispatched_at IS NOT NULL))))
          ORDER BY p.code,v.version DESC`).bind(new Date().toISOString(), new Date().toISOString(), workspace.type, workspace.type,
            clickScope === "public", workspace.id).all<{code:string; id:string; priceMinor:number}>()
      : null,
  ]);
  const templateCounts = Object.fromEntries(pricingConfig.plans.map(plan => {
    const available = templatesOnPlan(definitions, plan.code);
    return [plan.code, {
      total: available.length,
      ru: available.filter(template => template.languages.includes("ru")).length,
      uz: available.filter(template => template.languages.includes("uz")).length,
    }];
  }));
  return response({
    provider: paymentFoundationStatus(runtimeEnv()),
    demo: paymentDemoStatus(runtimeEnv()),
    config: pricingConfig,
    subscription: subscription.results[0] ?? null,
    payments: payments.results.map(row => {
      const payment = row as Record<string,unknown>;
      return {...payment,saleReceiptLookup:payment.receiptType === "sale",
        fiscalReceipts:typeof payment.fiscalReceipts === "string" ? JSON.parse(payment.fiscalReceipts) : payment.fiscalReceipts};
    }),
    paymentOptions: Object.fromEntries(paymentOptions?.results
      .filter(plan => clickScope === "public" || isClickAcceptancePlan(plan.code,plan.priceMinor))
      .map(({code,id}) => [code,id]) ?? []),
    paymentSettings: workspace.role==="owner" ? await paymentSettings({workspaceId:workspace.id,userId:user.id}) : null,
    clickExtrasAvailable: clickScope === "public",
    openOrders: openOrders.results,
    entitlements,
    workspace,
    usage,
    answerLimit: effectiveAiAnswerLimit(entitlements.limits.answers, ceiling?.value),
    members,
    professional,
    templateCounts,
  });
});

export const POST = withApiErrors(async function POST(request: Request) {
  assertSafeWrite(request);
  await requireApiUser();
  const parsed = await parseJsonRequest(request, billingPlanSelectionSchema, 1_024);
  if (!parsed.ok) {
    return response({
      code: parsed.error.toUpperCase(),
    }, parsed.error === "payload_too_large" ? 413 : 400);
  }
  const provider = paymentProviderStatus();
  if (!provider.credentialsConfigured) {
    return response({
      code: "PAYMENT_PROVIDER_UNAVAILABLE",
      error: billingErrorMessage("PAYMENT_PROVIDER_UNAVAILABLE", parsed.data.locale),
    }, 503);
  }
  return response({
    code: "PAYMENT_ADAPTER_REQUIRED",
    error: billingErrorMessage("PAYMENT_ADAPTER_REQUIRED", parsed.data.locale),
  }, 501);
});
