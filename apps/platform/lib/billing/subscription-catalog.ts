import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { subscriptionPlans } from "../../config/pricing";
import { transaction } from "../practice/access";
import { BillingDomainError } from "./checkout-service";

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
  evidenceReference:z.string().trim().regex(/^[A-Za-z0-9_.:/-]{3,120}$/),
}).strict();

export async function publishClickSubscriptionTerms(input: z.infer<typeof clickSubscriptionTermsSchema>, reviewer: string, run = transaction) {
  return run(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('subscription_standard',0))");
    const at = new Date().toISOString();
    const policy = (await client.query(`INSERT INTO pricing_policies(id,code,name,status,created_at,updated_at)
      VALUES($1,'subscription_standard','JURO subscriptions','approved',$2,$2)
      ON CONFLICT(code) DO UPDATE SET status='approved',updated_at=$2 RETURNING id`,[randomUUID(),at])).rows[0];
    const latest = (await client.query(`SELECT version,provider_commission_rate_basis_points,vat_rate_basis_points,basis
      FROM pricing_policy_versions WHERE policy_id=$1 ORDER BY version DESC LIMIT 1`,[policy.id])).rows[0];
    const tax = (await client.query(`SELECT version,vat_rate_basis_points,tax_model FROM tax_profiles
      WHERE subject_type='PLATFORM' AND subject_id='JURO' AND service_type='SUBSCRIPTION' ORDER BY version DESC LIMIT 1`)).rows[0];
    for (const plan of subscriptionPlans) {
      if (plan.code !== "starter" && plan.code !== "advanced" && plan.code !== "company") continue;
      const versionId = await publishSubscriptionPlan(client,plan,reviewer,at);
      const current = (await client.query(`SELECT v.price_minor,p.status,v.approval_status FROM subscription_plan_versions v
        JOIN subscription_plans p ON p.id=v.plan_id WHERE v.id=$1`,[versionId])).rows[0];
      if (current?.price_minor !== plan.priceMinor || current.status !== "active" || current.approval_status !== "approved") {
        throw new BillingDomainError("PLAN_VERSION_CONFLICT",409,"Resolve the approved catalogue version before publishing.");
      }
    }
    if (latest?.basis === input.evidenceReference && latest.provider_commission_rate_basis_points === input.acquiringRateBps
      && latest.vat_rate_basis_points === input.vatRateBps && tax?.vat_rate_basis_points === input.vatRateBps) return;
    await client.query(`INSERT INTO pricing_policy_versions(id,policy_id,version,currency,provider_commission_rate_basis_points,vat_rate_basis_points,
      provider_fee_bearer,basis,effective_from,approval_status,approved_by_user_id,approved_at,created_by_user_id,created_at)
      VALUES($1,$2,$3,'UZS',$4,$5,'PLATFORM_ABSORBS',$6,$7,'approved',$8,$7,$8,$7)`,
    [randomUUID(),policy.id,(latest?.version ?? 0)+1,input.acquiringRateBps,input.vatRateBps,input.evidenceReference,at,reviewer]);
    await client.query(`INSERT INTO tax_profiles(id,subject_type,subject_id,service_type,payer_status,tax_model,vat_rate_basis_points,
      effective_from,approval_status,approved_by_user_id,approved_at,version,created_at,updated_at)
      VALUES($1,'PLATFORM','JURO','SUBSCRIPTION',$2,'VAT_ON_PLATFORM_REVENUE_ONLY',$3,$4,'approved',$5,$4,$6,$4,$4)`,
    [randomUUID(),input.vatRateBps ? "VAT_PAYER" : "NOT_VAT_PAYER",input.vatRateBps,at,reviewer,(tax?.version ?? 0)+1]);
  });
}
