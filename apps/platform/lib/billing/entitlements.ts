import type { SqlDatabase } from "../storage/database";
import { historicalLawyerPlan, subscriptionExtras, subscriptionPlans, type PlanLimits, type PricingPlanCode, type TopUpKind } from "../../config/pricing";

const legacyAnswers = { individual: 120, business: 300, legal_team: 600 } as const;
type LegacyPlan = keyof typeof legacyAnswers;

export type WorkspaceEntitlements = {
  planCode: PricingPlanCode | LegacyPlan;
  subscriptionStatus: string | null;
  version: number | null;
  aiAnswerCyclesMonthly: number;
  limits: PlanLimits;
  periodStart: string;
  periodEnd: string;
  termEndsAt: string | null;
  pooled: boolean;
  readOnly: boolean;
  lawyerHandoff: boolean;
  fullDocumentAnalysis: boolean;
  expertDocumentAnalysis: boolean;
  documentComparison: boolean;
};

export type AiAnswerCycleLimit = number | null;
export const aiAnswerCeilingQuery = "SELECT value FROM control_settings WHERE key='ai.max_monthly_cycles'";

export function effectiveAiAnswerLimit(plan: AiAnswerCycleLimit, ceiling: string | null | undefined): AiAnswerCycleLimit {
  const maximum = ceiling ? Number(ceiling) : NaN;
  return Number.isSafeInteger(maximum) && maximum > 0 ? Math.min(plan ?? maximum, maximum) : plan;
}

export function canAddAnswerPack(answers: number, ceiling: string | null | undefined) {
  const total = answers + subscriptionExtras.answers.units;
  return effectiveAiAnswerLimit(total, ceiling) === total;
}

export type AnswerPeriod = Pick<WorkspaceEntitlements, "periodStart" | "periodEnd" | "pooled" | "readOnly">;

type SubscriptionEvidence = {
  planCode: string;
  status: string;
  startedAt?: string | null;
  currentPeriodEndsAt: string | null;
  planVersion?: number | null;
  termsJson?: string | null;
};

const activeStatuses = new Set(["active", "trialing"]);

function savedLimits(subscription: SubscriptionEvidence, fallback: PlanLimits): PlanLimits {
  try {
    const data = JSON.parse(subscription.termsJson ?? "null") as { access?: string; limits?: PlanLimits } | null;
    const stored = data?.limits;
    if (data?.access === subscription.planCode && stored &&
      (Object.keys(fallback) as Array<keyof PlanLimits>).every(key => Number.isSafeInteger(stored[key]) && stored[key] > 0)) {
      return stored;
    }
  } catch { /* Legacy billing versions did not carry these terms. */ }
  return fallback;
}

function nextAnniversary(anchor: Date, offset: number) {
  const local = new Date(anchor.getTime() + 5 * 60 * 60_000);
  const originalDay = local.getUTCDate();
  local.setUTCDate(1);
  local.setUTCMonth(local.getUTCMonth() + offset);
  const days = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate();
  local.setUTCDate(Math.min(originalDay, days));
  return new Date(local.getTime() - 5 * 60 * 60_000);
}

export function subscriptionPeriod(now: Date, startedAt?: string | null, endsAt?: string | null) {
  const anchor = new Date(startedAt ?? "");
  if (!Number.isFinite(anchor.getTime()) || anchor > now) {
    return {
      periodStart: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
      periodEnd: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
    };
  }
  const localMonth = (date: Date) => {
    const local = new Date(date.getTime() + 5 * 60 * 60_000);
    return local.getUTCFullYear() * 12 + local.getUTCMonth();
  };
  let month = localMonth(now) - localMonth(anchor);
  if (nextAnniversary(anchor, month) > now) month--;
  const end = nextAnniversary(anchor, month + 1);
  const termEnd = new Date(endsAt ?? "");
  return {
    periodStart: nextAnniversary(anchor, month).toISOString(),
    periodEnd: (termEnd > now && termEnd < end ? termEnd : end).toISOString(),
  };
}

export function entitlementsForSubscription(
  subscription: SubscriptionEvidence | null,
  now = new Date(),
  companyWorkspace = false,
): WorkspaceEntitlements {
  const end = subscription?.currentPeriodEndsAt ?? null;
  const endTime = end === null ? Infinity : Date.parse(end);
  const active = !!subscription && activeStatuses.has(subscription.status) && endTime > now.getTime()
    && (!subscription.startedAt || Date.parse(subscription.startedAt) <= now.getTime());
  const plan = active && subscription
    ? subscription.planCode === "lawyer" ? historicalLawyerPlan : subscriptionPlans.find(candidate => candidate.code === subscription.planCode)
    : undefined;
  const legacy = active && subscription && Object.hasOwn(legacyAnswers, subscription.planCode)
    ? subscription.planCode as LegacyPlan : null;
  const effective = plan ?? subscriptionPlans[0];
  const limits = plan && subscription ? savedLimits(subscription, plan.limits) : effective.limits;
  const advanced = !!legacy || effective.code === "advanced" || effective.code === "company" || effective.code === "lawyer";
  return {
    planCode: legacy ?? effective.code,
    subscriptionStatus: subscription?.status ?? null,
    version: legacy ? null : plan ? subscription?.planVersion ?? plan.version : effective.version,
    limits: legacy ? { ...subscriptionPlans[2].limits, answers: legacyAnswers[legacy] } : limits,
    aiAnswerCyclesMonthly: legacy ? legacyAnswers[legacy] : limits.answers,
    ...subscriptionPeriod(now, effective.code === "free" ? null : subscription?.startedAt, end),
    termEndsAt: end,
    pooled: effective.code === "company" || (!legacy && effective.code === "free" && companyWorkspace),
    readOnly: companyWorkspace && subscription?.planCode === "company" && endTime <= now.getTime(),
    lawyerHandoff: true,
    fullDocumentAnalysis: effective.code !== "free" || !!legacy,
    expertDocumentAnalysis: advanced,
    documentComparison: advanced,
  };
}

type WorkspaceSubscription = SubscriptionEvidence & { workspaceType: string; provider: string };

// A CLICK subscription row can outlive its last paid month (including refunds).
// Use this fallback only after ruling out paid months and their grace windows.
export function entitlementsOutsidePaidMonth(row: WorkspaceSubscription | null, now: Date) {
  const evidence = row?.provider === "click"
    ? {...row,status:"expired",currentPeriodEndsAt:now.toISOString()}
    : row?.planCode ? row : null;
  return entitlementsForSubscription(evidence,now,row?.workspaceType === "business");
}

export async function workspaceEntitlements(
  db: SqlDatabase,
  workspaceId: string,
  now = new Date(),
): Promise<WorkspaceEntitlements> {
  const row = await db.prepare(
    `SELECT w.type AS workspaceType,s.provider,s.plan_code AS planCode,s.status,
      s.started_at AS startedAt,s.current_period_ends_at AS currentPeriodEndsAt,
      v.version AS planVersion,v.entitlements_json AS termsJson
     FROM workspaces w LEFT JOIN subscriptions s ON s.workspace_id=w.id
     LEFT JOIN subscription_plan_versions v ON v.id=s.plan_version_id WHERE w.id=?`,
  ).bind(workspaceId).first<WorkspaceSubscription>();
  if (row?.provider === "click") {
    const month = await db.prepare(`SELECT m.payment_id AS paymentId,m.starts_at AS monthStart,m.ends_at AS monthEnd,r.grace_until AS graceEnd,p.code AS planCode,v.version AS planVersion,v.entitlements_json AS termsJson,
      to_char(m.anniversary AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS startedAt,
      to_char((SELECT max(ends_at) FROM paid_subscription_months WHERE workspace_id=m.workspace_id AND refunded_at IS NULL)
        AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS currentPeriodEndsAt
      FROM paid_subscription_months m JOIN subscription_plan_versions v ON v.id=m.plan_version_id
      JOIN subscription_plans p ON p.id=v.plan_id
      LEFT JOIN click_renewals r ON r.workspace_id=m.workspace_id AND r.due_at=m.ends_at
      WHERE m.workspace_id=? AND m.refunded_at IS NULL AND m.starts_at<=?::timestamptz AND GREATEST(m.ends_at,r.grace_until)>?::timestamptz
      ORDER BY m.starts_at DESC LIMIT 1`).bind(workspaceId,now.toISOString(),now.toISOString())
      .first<Pick<SubscriptionEvidence,"planCode"|"planVersion"|"termsJson"|"startedAt"|"currentPeriodEndsAt"> & {paymentId:string;monthStart:Date;monthEnd:Date;graceEnd:Date|null}>();
    if (month) {
      const { results } = await db.prepare(`SELECT a.kind,a.units,a.limits_json AS limitsJson FROM click_effective_adjustments a
        JOIN payments p ON p.id=a.payment_id AND p.status='settled' WHERE a.month_payment_id=?`).bind(month.paymentId)
        .all<{kind:"answers"|"drafts"|"pages"|"upgrade";units:number;limitsJson:string|null}>();
      const upgrade = results.find(value => value.kind === "upgrade");
      const evidence = upgrade?.limitsJson ? {...month,planCode:"advanced",termsJson:JSON.stringify({access:"advanced",limits:JSON.parse(upgrade.limitsJson)})} : month;
      const grace = new Date(month.monthEnd) <= now;
      const terms = entitlementsForSubscription({...row,...evidence},grace ? new Date(new Date(month.monthEnd).getTime()-1) : now,row.workspaceType === "business");
      if (grace) {
        terms.periodStart = new Date(month.monthStart).toISOString();
        terms.periodEnd = new Date(month.graceEnd!).toISOString();
      }
      const limits = {...terms.limits};
      for (const credit of results) {
        if (!grace && credit.kind !== "upgrade") limits[credit.kind] += credit.units;
      }
      return {...terms,limits,aiAnswerCyclesMonthly:limits.answers};
    }
  }
  const terms = entitlementsOutsidePaidMonth(row,now);
  if (terms.planCode !== "free" || terms.readOnly) return terms;

  const {results} = await db.prepare(`SELECT f.kind,sum(f.units) AS units
    FROM click_free_top_ups f JOIN payments p ON p.id=f.payment_id AND p.workspace_id=f.workspace_id
    WHERE f.workspace_id=? AND f.period_start=? AND f.period_end=?
      AND p.status='settled' AND p.created_at<=?
    GROUP BY f.kind`).bind(workspaceId,terms.periodStart,terms.periodEnd,now.toISOString())
    .all<{kind:TopUpKind;units:number}>();
  if (!results.length) return terms;
  const limits = {...terms.limits};
  for (const pack of results) limits[pack.kind] += Number(pack.units);
  return {...terms,limits,aiAnswerCyclesMonthly:limits.answers};
}

export function resolveAiAnswerCycleLimit(
  environment: "development" | "staging" | "production" | undefined,
  entitlementLimit: number,
): AiAnswerCycleLimit {
  return environment === "development" ? null : entitlementLimit;
}
