import { z } from "zod";
import { consentSchema } from "./click-consent";
import { topUpKinds } from "../../config/pricing";

import { DEMO_PAYMENT_ACTIONS, DEMO_PAYMENT_FLOW_TYPES } from "./demo-payments";

export const billingLocaleSchema = z.enum(["ru", "uz", "en"]);

export const checkoutOrderParamsSchema = z.object({ orderId: z.uuid() }).strict();
export const checkoutWorkspaceQuerySchema = z.object({
  workspaceId: z.string().regex(/^[A-Za-z0-9_-]{3,128}$/).optional(),
}).strict();

export const billingPlanSelectionSchema = z.object({
  planCode: z.enum(["individual", "business", "legal_team"]),
  locale: billingLocaleSchema,
}).strict();

const checkoutRequest = z.object({
  requestId: z.uuid(),
  locale: billingLocaleSchema,
  workspaceId: z.string().regex(/^[A-Za-z0-9_-]{3,128}$/),
}).strict();

export const checkoutCreateSchema = z.union([
  checkoutRequest.extend({ freeTopUp: z.enum(topUpKinds) }),
  checkoutRequest.partial({ workspaceId: true }).extend({
    planVersionId: z.uuid(),
    adjustment: z.enum(["upgrade", ...topUpKinds]).optional(),
  }),
]);

export const checkoutConfirmSchema = z.object({
  requestId: z.uuid(),
  locale: billingLocaleSchema,
  accountType: z.enum(["individual", "entrepreneur", "lawyer", "business"]),
  workspaceId: z.string().regex(/^[A-Za-z0-9_-]{3,128}$/).optional(),
  renewalMode: z.enum(["ONE_TIME", "AUTO_RENEW"]),
  paymentMethod: z.enum(["SANDBOX_CARD", "CLICK"]),
  cardId:z.uuid().optional(),
  consent:consentSchema.optional(),
}).strict();

export const sandboxAuthorizeSchema = z.object({
  requestId: z.uuid(),
  locale: billingLocaleSchema,
  outcome: z.enum(["FUNDED", "DECLINED"]),
  workspaceId: z.string().regex(/^[A-Za-z0-9_-]{3,128}$/).optional(),
}).strict();

export const sandboxPaymentEventSchema = z.object({
  eventId: z.uuid(),
  type: z.enum(["payment.funded", "payment.failed"]),
  providerAttemptId: z.string().min(8).max(160),
  amountMinor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  currency: z.literal("UZS"),
  occurredAt: z.iso.datetime({ offset: true }),
}).strict();

export const subscriptionEntitlementsConfigSchema = z.object({
  entitlements: z.array(z.object({
    code: z.string().regex(/^[a-z][a-z0-9_.-]{1,63}$/),
    limitValue: z.number().int().nonnegative().nullable(),
    unit: z.string().regex(/^[a-z][a-z0-9_.-]{1,31}$/),
    rolloverAllowed: z.boolean().default(false),
    metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
  }).strict()).max(64).default([]),
}).strict();

const demoBaseSchema = z.object({
  requestId: z.uuid(),
  locale: billingLocaleSchema,
  workspaceId: z.string().regex(/^[A-Za-z0-9_-]{3,128}$/).optional(),
});

export const demoPaymentInputSchema = z.discriminatedUnion("action", [
  demoBaseSchema.extend({
    action: z.literal("create"),
    flowType: z.enum(DEMO_PAYMENT_FLOW_TYPES),
    amountMinor: z.number().int().positive().max(100_000_000_000),
    installmentCount: z.union([z.literal(3), z.literal(6), z.literal(12)]).optional(),
  }).strict(),
  demoBaseSchema.extend({
    action: z.literal("transition"),
    runId: z.uuid(),
    outcome: z.enum(DEMO_PAYMENT_ACTIONS),
  }).strict(),
]);
