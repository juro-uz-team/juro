import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { subscriptionExtras, subscriptionPlans } from "../../config/pricing";
import { transaction } from "../practice/access";
import { BillingDomainError } from "./checkout-service";
import { clickCredentials, clickSalesAvailable } from "./click-shop";
import { clickWebsite } from "./click-website";
import { applyBasisPoints } from "./money";

const paidPlans = subscriptionPlans.filter(plan => ["starter","advanced","company"].includes(plan.code));

export async function clickSubscriptionTerms(run = transaction) {
  const current = await run(async client => (await client.query(
    `SELECT v.version,v.provider_commission_rate_basis_points,v.provider_fee_bearer,v.vat_rate_basis_points,
      v.basis,v.approved_at,t.payer_status,t.vat_rate_basis_points AS tax_rate,t.tax_model
     FROM pricing_policy_versions v JOIN pricing_policies p ON p.id=v.policy_id
     CROSS JOIN (SELECT payer_status,vat_rate_basis_points,tax_model FROM tax_profiles
       WHERE subject_type='PLATFORM' AND subject_id='JURO' AND service_type='SUBSCRIPTION'
         AND approval_status='approved' AND effective_from<=$1 AND (effective_to IS NULL OR effective_to>$1)
       ORDER BY version DESC LIMIT 1) t
     WHERE p.code='subscription_standard' AND p.status='approved' AND v.approval_status='approved'
       AND v.effective_from<=$1 AND (v.effective_to IS NULL OR v.effective_to>$1)
     ORDER BY v.version DESC LIMIT 1`,[new Date().toISOString()])).rows[0] ?? null);
  const items = [...paidPlans, ...(["answers","drafts","pages"] as const).map(code => ({code,...subscriptionExtras[code]}))];
  const prices = items.map(item => {
    const {code,priceMinor} = item;
    const fee = applyBasisPoints(priceMinor,clickWebsite.acquiringRateBps);
    return {code,units:"units" in item ? item.units : null,currency:"UZS",gross_minor:priceMinor,fee_minor:fee,net_minor:priceMinor-fee};
  });
  const matches = current?.provider_fee_bearer === "PLATFORM_ABSORBS" && current.provider_commission_rate_basis_points === clickWebsite.acquiringRateBps
    && current.vat_rate_basis_points === clickWebsite.vatRateBps && current.payer_status === clickWebsite.payerStatus
    && current.tax_rate === clickWebsite.vatRateBps && current.tax_model === "VAT_NOT_APPLICABLE";
  return {current,prices,website:clickWebsite,matches,serviceId:clickCredentials()?.serviceId ?? null,publicCheckout:clickSalesAvailable()};
}

export async function publishSubscriptionPlan(client: PoolClient, plan: typeof subscriptionPlans[number], reviewer: string, at: string) {
  const planId = (await client.query(`INSERT INTO subscription_plans(id,code,status,created_at,updated_at)
    VALUES($1,$2,'active',$3,$3) ON CONFLICT(code) DO NOTHING RETURNING id`,[randomUUID(),plan.code,at])).rows[0]?.id
    ?? (await client.query("SELECT id FROM subscription_plans WHERE code=$1",[plan.code])).rows[0].id;
  const version = (await client.query(`INSERT INTO subscription_plan_versions
    (id,plan_id,version,name_ru,name_uz,name_en,billing_period,price_minor,currency,entitlements_json,
     effective_from,approval_status,approved_by_user_id,approved_at,created_by_user_id,created_at)
    VALUES($1,$2,$3,$4,$5,$6,'monthly',$7,'UZS',$8,$9,'approved',$10,$9,$10,$9)
    ON CONFLICT(plan_id,version) DO NOTHING RETURNING id`,[randomUUID(),planId,plan.version,
    plan.name.ru,plan.name.uz,plan.name.en,plan.priceMinor,JSON.stringify({limits:plan.limits,access:plan.code}),at,reviewer])).rows[0];
  return String(version?.id ?? (await client.query("SELECT id FROM subscription_plan_versions WHERE plan_id=$1 AND version=$2",
    [planId,plan.version])).rows[0].id);
}

export const clickSubscriptionTermsSchema = z.object({
  action:z.literal("publish_subscription_terms"),
  acquiringRateBps:z.number().int().min(0).max(10000),
  vatRateBps:z.number().int().min(0).max(10000),
  evidenceReference:z.string().trim().regex(/^(?:[A-Za-z0-9_.:/-]{3,120})?$/).optional(),
}).strict();

export async function publishClickSubscriptionTerms(input: z.infer<typeof clickSubscriptionTermsSchema>, reviewer: string, run = transaction) {
  const basis = input.evidenceReference || "JURO Finance";
  const payerStatus = input.vatRateBps ? "VAT_PAYER" : "NOT_VAT_PAYER";
  const taxModel = input.vatRateBps ? "VAT_ON_PLATFORM_REVENUE_ONLY" : "VAT_NOT_APPLICABLE";
  if (clickCredentials()?.serviceId === clickWebsite.serviceId &&
    (input.acquiringRateBps !== clickWebsite.acquiringRateBps || input.vatRateBps !== clickWebsite.vatRateBps)) {
    throw new BillingDomainError("CLICK_TERMS_MISMATCH",409,"Review the website commission and VAT treatment before publishing.");
  }
  return run(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('subscription_standard',0))");
    const at = new Date().toISOString();
    const policy = (await client.query(`INSERT INTO pricing_policies(id,code,name,status,created_at,updated_at)
      VALUES($1,'subscription_standard','JURO subscriptions','approved',$2,$2)
      ON CONFLICT(code) DO UPDATE SET status='approved',updated_at=$2 RETURNING id`,[randomUUID(),at])).rows[0];
    const latest = (await client.query(`SELECT version,provider_commission_rate_basis_points,vat_rate_basis_points,basis,provider_fee_bearer,
      approval_status='approved' AND effective_from<=$2 AND (effective_to IS NULL OR effective_to>$2) AS active
      FROM pricing_policy_versions WHERE policy_id=$1 ORDER BY version DESC LIMIT 1`,[policy.id,at])).rows[0];
    const tax = (await client.query(`SELECT version,vat_rate_basis_points,tax_model,payer_status,
      approval_status='approved' AND effective_from<=$1 AND (effective_to IS NULL OR effective_to>$1) AS active FROM tax_profiles
      WHERE subject_type='PLATFORM' AND subject_id='JURO' AND service_type='SUBSCRIPTION' ORDER BY version DESC LIMIT 1`,[at])).rows[0];
    for (const plan of paidPlans) {
      const versionId = await publishSubscriptionPlan(client,plan,reviewer,at);
      const current = (await client.query(`SELECT v.price_minor,p.status,v.approval_status FROM subscription_plan_versions v
        JOIN subscription_plans p ON p.id=v.plan_id WHERE v.id=$1 AND v.currency='UZS' AND v.billing_period='monthly'
          AND v.effective_from<=$2 AND (v.effective_to IS NULL OR v.effective_to>$2)`,[versionId,at])).rows[0];
      if (current?.price_minor !== plan.priceMinor || current.status !== "active" || current.approval_status !== "approved") {
        throw new BillingDomainError("PLAN_VERSION_CONFLICT",409,"Resolve the approved catalogue version before publishing.");
      }
    }
    if (latest?.active && tax?.active && (!input.evidenceReference || latest.basis === basis) && latest.provider_fee_bearer === "PLATFORM_ABSORBS"
      && latest.provider_commission_rate_basis_points === input.acquiringRateBps && latest.vat_rate_basis_points === input.vatRateBps
      && tax.vat_rate_basis_points === input.vatRateBps && tax.payer_status === payerStatus && tax.tax_model === taxModel) return;
    await client.query(`INSERT INTO pricing_policy_versions(id,policy_id,version,currency,provider_commission_rate_basis_points,vat_rate_basis_points,
      provider_fee_bearer,basis,effective_from,approval_status,approved_by_user_id,approved_at,created_by_user_id,created_at)
      VALUES($1,$2,$3,'UZS',$4,$5,'PLATFORM_ABSORBS',$6,$7,'approved',$8,$7,$8,$7)`,
    [randomUUID(),policy.id,(latest?.version ?? 0)+1,input.acquiringRateBps,input.vatRateBps,basis,at,reviewer]);
    await client.query(`INSERT INTO tax_profiles(id,subject_type,subject_id,service_type,payer_status,tax_model,vat_rate_basis_points,
      effective_from,approval_status,approved_by_user_id,approved_at,version,created_at,updated_at)
      VALUES($1,'PLATFORM','JURO','SUBSCRIPTION',$2,$7,$3,$4,'approved',$5,$4,$6,$4,$4)`,
    [randomUUID(),payerStatus,input.vatRateBps,at,reviewer,(tax?.version ?? 0)+1,taxModel]);
  });
}
