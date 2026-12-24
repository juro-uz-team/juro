import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PoolClient } from "pg";
import { createSubscriptionCheckout } from "../lib/billing/checkout-service";
import { cardPaymentsEnabled, manageCards, paymentSettings } from "../lib/billing/click-cards";
import { claimCharge, declinedCharge, scheduledEnabled } from "../lib/billing/click-charges";
import { renewalTerms } from "../lib/billing/click-consent";
import { processClickFiscalDocument } from "../lib/billing/click-fiscal";
import { clickReversalCredentials } from "../lib/billing/click-merchant";
import { clickAcceptanceAvailable, clickSalesAvailable } from "../lib/billing/click-shop";
import { applyClickSubscriptionCallback, startClickSubscription } from "../lib/billing/click-subscriptions";
import { publishClickSubscriptionTerms } from "../lib/billing/subscription-catalog";
import { withPostgresRollback } from "./helpers/postgres-rollback";

test("private Starter enrollment permits just one renewal and cannot authorize public billing", async t => {
  const userId = randomUUID(), workspaceId = randomUUID();
  const actor = { userId, workspaceId };
  const credentials = { serviceId: "11", merchantId: "7" };
  const settings = {
    CLICK_SERVICE_ID: "11", CLICK_MERCHANT_ID: "7", CLICK_MERCHANT_USER_ID: "9", CLICK_SHOP_SECRET: "fixture",
    CLICK_ACCEPTANCE_USER_ID: userId, CLICK_ACCEPTANCE_WORKSPACE_ID: workspaceId,
    CLICK_CARD_KEY: Buffer.alloc(32, 1).toString("base64"), CLICK_CARD_TOKEN_APPROVED: "true",
    CLICK_CARD_COLLECTION_APPROVED: "true", CLICK_RENEWAL_ENROLLMENT: "true", CLICK_RENEWAL_DISPATCH: "true",
    CLICK_CHECKOUT_ENABLED: "false", CLICK_PRODUCTION_APPROVED: "false", CLICK_RENEWAL_ACCEPTANCE: "false",
    CLICK_RETRYABLE_CODES: "-120",
  };
  const before = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(settings)) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  });
  Object.assign(process.env, settings);
  assert.equal(cardPaymentsEnabled(actor), false);
  process.env.CLICK_RENEWAL_ACCEPTANCE = "true";
  process.env.CLICK_CHECKOUT_ENABLED = process.env.CLICK_PRODUCTION_APPROVED = "true";
  assert.equal(clickSalesAvailable(), false);
  process.env.CLICK_CHECKOUT_ENABLED = process.env.CLICK_PRODUCTION_APPROVED = "false";
  assert.equal(cardPaymentsEnabled({ ...actor, userId: randomUUID() }), false);
  assert.equal(cardPaymentsEnabled({ ...actor, workspaceId: randomUUID() }), false);
  assert.equal(scheduledEnabled(actor, false), false);
  assert.equal(scheduledEnabled(actor, true), true);
  const provider = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body));
    assert.equal(init.method, "POST");
    if (url.endsWith("/card_token/request")) {
      assert.equal(data.temporary, 0);
      if (data.card_number.endsWith("0000")) return Response.json({ error_code: 0, card_token: "unverified" });
      return Response.json({ error_code: 0, card_token: "fixture-token", temporary: false });
    }
    assert.equal(url, "https://api.click.uz/v2/merchant/card_token/verify");
    assert.equal(data.card_token, "fixture-token");
    return Response.json({ error_code: 0, card_number: "****1234" });
  });
  await withPostgresRollback(async (db, client) => {
    const run = async <T>(fn: (connection: PoolClient) => Promise<T>) => fn(client);
    const at = new Date().toISOString();
    await client.query(`INSERT INTO user_profiles(id,email,locale,account_type,created_at,updated_at)
      VALUES($1,$2,'en','individual',$3,$3)`, [userId, userId + "@example.invalid", at]);
    await client.query(`INSERT INTO workspaces(id,type,name,locale,created_at,updated_at)
      VALUES($1,'individual','Checkout','en',$2,$2)`, [workspaceId, at]);
    await client.query(`INSERT INTO workspace_members(id,workspace_id,user_id,role,status,joined_at,created_at,updated_at)
      VALUES($1,$2,$3,'owner','active',$4,$4,$4)`, [randomUUID(), workspaceId, userId, at]);
    await publishClickSubscriptionTerms({ action: "publish_subscription_terms", acquiringRateBps: 250,
      vatRateBps: 0, evidenceReference: "test-pricing" }, userId, run);
    const planVersionId = (await client.query(`SELECT v.id FROM subscription_plan_versions v
      JOIN subscription_plans p ON p.id=v.plan_id WHERE p.code='starter' AND v.version=1`)).rows[0].id;
    await assert.rejects(manageCards(actor, { action: "request", number: "0000000000000000", expiry: "1230" }, run),
      { code: "ORDER_NOT_CONFIRMABLE" });
    const token = await manageCards(actor, { action: "request", number: "0000000000001234", expiry: "1230" }, run);
    assert.ok("id" in token && typeof token.id === "string");
    const { id } = token;
    await manageCards(actor, { action: "verify", id, code: "000123" }, run);
    const consent = { plan: "starter", accepted: true, amountMinor: 4990000, terms: renewalTerms(true) } as const;
    let now = new Date();
    for (const mode of ["enroll", "renew"] as const) {
      const row = (await client.query("SELECT * FROM click_renewals WHERE workspace_id=$1", [workspaceId])).rows[0];
      if (mode === "renew") {
        now = row.due_at;
        await client.query("UPDATE click_renewals SET grace_until=due_at+interval '72 hours' WHERE workspace_id=$1", [workspaceId]);
      }
      const quote = await createSubscriptionCheckout(db, actor, { requestId: randomUUID(), planVersionId,
        provider: "click", acceptance: true }, now);
      const orderId = String(quote.order.id);
      const price = (await client.query(`SELECT provider_commission_amount_minor,expected_provider_settlement_minor,
        juro_vat_amount_minor FROM pricing_snapshots WHERE order_id=$1`, [orderId])).rows[0];
      assert.deepEqual(price, { provider_commission_amount_minor: 124750, expected_provider_settlement_minor: 4865250, juro_vat_amount_minor: 0 });
      const input = { ...actor, orderId, returnUrl: "", card: { id, mode, revision: row?.revision, ...consent } };
      const reference = await startClickSubscription(input, credentials, now, run);
      assert.ok(reference);
      process.env.CLICK_RENEWAL_ACCEPTANCE = "false";
      await assert.rejects(claimCharge(client, actor, reference), { code: "ORDER_NOT_CONFIRMABLE" });
      process.env.CLICK_RENEWAL_ACCEPTANCE = "true";
      assert.equal((await claimCharge(client, actor, reference))?.amount, 49900);
      assert.equal(await claimCharge(client, actor, reference), null);
      assert.equal(await clickAcceptanceAvailable(client, actor, mode === "renew"), false);
      if (mode === "renew") {
        await client.query("SAVEPOINT decline");
        await declinedCharge(client, reference, -120, now);
        const stopped = await paymentSettings(actor, run);
        assert.equal(stopped.enabled, false);
        assert.equal(stopped.retry, undefined);
        await client.query("ROLLBACK TO SAVEPOINT decline");
      }
      const event = { error: 0 as const, reference, amountMinor: 4990000, providerError: 0, prepareId: null,
        transactionId: mode === "enroll" ? "111" : "222", paymentDocumentId: mode === "enroll" ? "333" : "444" };
      const callback = (prepareId: number | null) => applyClickSubscriptionCallback("11", { ...event, prepareId },
        "fixture", now, run, false, { enforceAvailability: true });
      const prepared = await callback(null);
      assert.equal(prepared.error, 0);
      assert.ok("merchant_prepare_id" in prepared);
      const prepareId = Number(prepared.merchant_prepare_id);
      assert.equal((await callback(prepareId)).error, 0);
      assert.equal((await callback(prepareId)).error, -4);
      assert.equal((await paymentSettings(actor, run)).enabled, mode === "enroll");
      if (mode === "enroll") {
        const { payment_id: paymentId, ends_at: end } = (await client.query(
          "SELECT payment_id,ends_at FROM paid_subscription_months WHERE workspace_id=$1", [workspaceId])).rows[0];
        assert.equal(clickReversalCredentials("11"), null);
        const receipt = await processClickFiscalDocument({ paymentId, documentId: event.paymentDocumentId, kind: "sale",
          action: "fiscal_lookup", seller: "juro", evidenceReference: "test-sale" }, userId, run,
          async () => "https://ofd.soliq.uz/receipt/example");
        assert.equal(receipt, "available");
        const advanced = (await client.query(`SELECT v.id FROM subscription_plan_versions v
          JOIN subscription_plans p ON p.id=v.plan_id WHERE p.code='advanced' AND v.version=1`)).rows[0].id;
        await assert.rejects(createSubscriptionCheckout(db, actor, { requestId: randomUUID(), planVersionId: advanced,
          adjustment: "upgrade", provider: "click" }, new Date(end.getTime() - 3600000)), { code: "CLICK_BELOW_MINIMUM" });
        await manageCards(actor, { action: "disable" }, run);
        await assert.rejects(manageCards(actor, { action: "enable", id, consent: { ...consent, terms: renewalTerms(false) } }, run));
        await manageCards(actor, { action: "enable", id, consent }, run);
        assert.equal((await paymentSettings(actor, run)).acceptance, true);
      }
    }
    assert.equal((await paymentSettings(actor, run)).enrollment, false);
    assert.equal(await clickAcceptanceAvailable(client, actor, true), false);
    assert.equal(await clickAcceptanceAvailable(client, actor, false), false);
    assert.equal(provider.mock.callCount(), 3);
  });
});
