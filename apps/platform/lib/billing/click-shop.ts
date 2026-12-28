import { createHash, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { subscriptionPlans } from "../../config/pricing";
import { advanceDelayMs } from "./click-consent";

type ClickCredentials = { merchantId: string; serviceId: string; secret: string };
type CallbackAction = "0" | "1";

export function clickCredentials() {
  const explicit = process.env.CLICK_MERCHANT_ID || process.env.CLICK_SERVICE_ID || process.env.CLICK_SHOP_SECRET;
  const merchantId = explicit ? process.env.CLICK_MERCHANT_ID : process.env.MERCHANT_ID;
  const serviceId = explicit ? process.env.CLICK_SERVICE_ID : process.env.SERVICE_ID;
  const secret = explicit ? process.env.CLICK_SHOP_SECRET : process.env.SECRET_KEY;
  if (!merchantId || !/^\d+$/.test(merchantId) || !serviceId || !/^\d+$/.test(serviceId) || !secret) return null;
  return { merchantId, serviceId, secret };
}

export function clickSalesAvailable() {
  return Boolean(clickCredentials() && !process.env.CLICK_ADVANCE_ACCEPTANCE_UNTIL &&
    process.env.CLICK_RENEWAL_ACCEPTANCE !== "true" && process.env.CLICK_CHECKOUT_ENABLED === "true"
    && process.env.CLICK_PRODUCTION_APPROVED === "true");
}

const starterPriceMinor = subscriptionPlans.find(plan => plan.code === "starter")!.priceMinor;

export function isClickAcceptancePlan(planCode: string, amountMinor: number) {
  return planCode === "starter" && amountMinor === starterPriceMinor;
}

// A private advance test has its own deadline and consent. Expiry closes the
// whole test, including the hosted payment link, until the settings are cleared.
export function advanceWindowOpen(now=Date.now(), firstPayment=false) {
  const until=process.env.CLICK_ADVANCE_ACCEPTANCE_UNTIL;
  if (!until || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(until)) return false;
  const remaining=Date.parse(until)-now;
  return process.env.CLICK_RENEWAL_ACCEPTANCE==="true" && process.env.CLICK_CHECKOUT_ENABLED!=="true"
    && process.env.CLICK_PRODUCTION_APPROVED!=="true" && starterPriceMinor===4_990_000
    && remaining>(firstPayment ? advanceDelayMs+120_000 : 0) && remaining<=24*3600_000;
}

export function clickCheckoutScope(actor: { userId: string; workspaceId: string }) {
  if (clickSalesAvailable()) return "public" as const;
  if (process.env.CLICK_ADVANCE_ACCEPTANCE_UNTIL && !advanceWindowOpen()) return null;
  const { CLICK_ACCEPTANCE_USER_ID: userId, CLICK_ACCEPTANCE_WORKSPACE_ID: workspaceId } = process.env;
  return userId && workspaceId && actor.userId === userId && actor.workspaceId === workspaceId && clickCredentials()
    ? "acceptance" as const
    : null;
}

export function advanceAcceptance(actor: { userId: string; workspaceId: string }) {
  return advanceWindowOpen() && clickCheckoutScope(actor)==="acceptance";
}

// A dispatched card request consumes its allowance even if the provider response was lost.
export async function clickAcceptanceAvailable(client: PoolClient, actor: { userId: string; workspaceId: string },
  renewal: boolean, currentAttempt: string | null = null) {
  const advance=advanceAcceptance(actor);
  if (process.env.CLICK_ADVANCE_ACCEPTANCE_UNTIL && (!advance || !advanceWindowOpen(Date.now(),!renewal && !currentAttempt))) return false;
  const { rows: [limits] } = await client.query(`SELECT count(a.payment_id)::int AS captures,
    count(a.payment_id) FILTER (WHERE c.attempt_id IS NULL AND a.checkout_url IS NOT NULL AND o.customer_user_id=$2
      AND p.code='starter' AND a.amount_minor=$5 AND a.currency='UZS'
      AND m.refunded_at IS NOT NULL AND payment.status='refunded')::int AS returned_links,
    count(m.payment_id) FILTER (WHERE o.customer_user_id=$2 AND m.refunded_at IS NULL
      AND p.code='starter' AND a.amount_minor=$5 AND (NOT $6 OR (c.mode='enroll' AND c.acceptance)))::int AS starter,
    count(c.dispatched_at) FILTER (WHERE (c.due_at IS NOT NULL)=$3 AND a.id IS DISTINCT FROM $4)::int AS dispatched
    FROM payment_attempts a JOIN marketplace_orders o ON o.id=a.order_id
    LEFT JOIN click_card_charges c ON c.attempt_id=a.id
    LEFT JOIN payments payment ON payment.id=a.payment_id
    LEFT JOIN paid_subscription_months m ON m.payment_id=a.payment_id
    LEFT JOIN subscription_plan_versions v ON v.id=m.plan_version_id LEFT JOIN subscription_plans p ON p.id=v.plan_id
    WHERE o.workspace_id=$1 AND a.provider='click'`,
  [actor.workspaceId, actor.userId, renewal, currentAttempt, starterPriceMinor,advance]);
  // Only a fully refunded hosted test may precede the separate card trial.
  // A card dispatch is never replenished, even after a full refund.
  const captures=limits.captures-(advance && limits.returned_links===1 ? 1 : 0);
  return limits.dispatched === 0 && (renewal ? captures === 1 && limits.starter === 1 : captures === 0);
}

export function clickSplitCredentials() {
  const {CLICK_SPLIT_MERCHANT_ID:merchantId,CLICK_SPLIT_SERVICE_ID:serviceId,CLICK_SPLIT_SHOP_SECRET:secret} = process.env;
  if (!merchantId || !/^\d+$/.test(merchantId) || !serviceId || !/^\d+$/.test(serviceId) || !secret
    || serviceId === clickCredentials()?.serviceId) return null;
  return {merchantId,serviceId,secret};
}

export function clickMarketplaceAvailable() {
  return false;
}

export function clickCheckoutUrl(config: Pick<ClickCredentials, "merchantId" | "serviceId">, reference: string, amountMinor: number, returnUrl: string) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new RangeError("INVALID_PAYMENT_AMOUNT");
  const url = new URL("https://my.click.uz/services/pay");
  url.search = new URLSearchParams({
    merchant_id: config.merchantId,
    service_id: config.serviceId,
    amount: `${Math.floor(amountMinor / 100)}.${String(amountMinor % 100).padStart(2, "0")}`,
    transaction_param: reference,
    return_url: returnUrl,
  }).toString();
  return url;
}

const required = ["click_trans_id", "service_id", "click_paydoc_id", "merchant_trans_id", "amount", "action", "error", "sign_time", "sign_string"] as const;
type ClickCallbackFields = Record<typeof required[number], string> & { merchant_prepare_id?: string };

export type ClickCallback = {
  error: 0;
  transactionId: string;
  paymentDocumentId: string;
  reference: string;
  amountMinor: number;
  prepareId: number | null;
  providerError: number;
};

export function parseClickCallback(body: string, action: CallbackAction, config: Pick<ClickCredentials, "serviceId" | "secret">): ClickCallback | { error: -1 | -2 | -3 | -8 } {
  const params = new URLSearchParams(body);
  if (params.size !== new Set(params.keys()).size || required.some(key => !params.get(key))) return { error: -8 };
  const fields = Object.fromEntries(params) as ClickCallbackFields;
  if (fields.action !== action) return { error: -3 };
  if (fields.service_id !== config.serviceId || !/^[0-9a-f]{32}$/i.test(fields.sign_string)) return { error: -1 };
  const prepare = action === "1" ? fields.merchant_prepare_id : "";
  const prepareId = action === "1" ? Number(prepare) : null;
  if (action === "1" && (!prepare || !/^[1-9]\d{0,9}$/.test(prepare) || prepareId! > 2147483647)) return { error: -8 };
  const digest = createHash("md5").update(
    fields.click_trans_id + fields.service_id + config.secret + fields.merchant_trans_id
      + prepare + fields.amount + fields.action + fields.sign_time,
  ).digest();
  if (!timingSafeEqual(digest, Buffer.from(fields.sign_string, "hex"))) return { error: -1 };
  if (!/^[1-9]\d{0,18}$/.test(fields.click_trans_id) || !/^[1-9]\d{0,18}$/.test(fields.click_paydoc_id)
    || !/^[a-z0-9_-]{1,80}$/i.test(fields.merchant_trans_id) || !/^-?\d{1,9}$/.test(fields.error)) return { error: -8 };
  const amount = /^(\d{1,14})(?:\.(\d{1,2}))?$/.exec(fields.amount);
  if (!amount) return { error: -2 };
  const amountMinor = Number(amount[1]) * 100 + Number((amount[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return { error: -2 };
  return {
    error: 0,
    transactionId: fields.click_trans_id,
    paymentDocumentId: fields.click_paydoc_id,
    reference: fields.merchant_trans_id,
    amountMinor,
    prepareId,
    providerError: Number(fields.error),
  };
}
