import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PoolClient } from "pg";
import { createSubscriptionCheckout } from "../lib/billing/checkout-service";
import { manageCards, paymentSettings, sealCard } from "../lib/billing/click-cards";
import { claimCharge, scheduledEnabled } from "../lib/billing/click-charges";
import { renewalConsent } from "../lib/billing/click-consent";
import { clickCheckoutScope } from "../lib/billing/click-shop";
import { applyClickSubscriptionCallback, startClickSubscription } from "../lib/billing/click-subscriptions";
import { publishClickSubscriptionTerms } from "../lib/billing/subscription-catalog";
import { withPostgresRollback } from "./helpers/postgres-rollback";

test("public card consent renews once per paid month, with no accelerated or stale authorizations", async t => {
  const actor = { userId: randomUUID(), workspaceId: randomUUID() };
  const { userId, workspaceId } = actor;
  const credentials = { serviceId: "117904", merchantId: "7" };
  const env = {
    CLICK_SERVICE_ID: credentials.serviceId, CLICK_MERCHANT_ID: credentials.merchantId, CLICK_MERCHANT_USER_ID: "9",
    CLICK_SHOP_SECRET: "fixture", CLICK_CARD_KEY: Buffer.alloc(32, 1).toString("base64"),
    CLICK_CARD_TOKEN_APPROVED: "true", CLICK_CARD_COLLECTION_APPROVED: "true",
    CLICK_CHECKOUT_ENABLED: "true", CLICK_PRODUCTION_APPROVED: "true",
    CLICK_RENEWAL_ENROLLMENT: "true", CLICK_RENEWAL_DISPATCH: "true",
    CLICK_RENEWAL_ACCEPTANCE: "", CLICK_ACCEPTANCE_USER_ID: "", CLICK_ACCEPTANCE_WORKSPACE_ID: "",
    CLICK_ADVANCE_ACCEPTANCE_UNTIL: "2099-01-01T00:00:00Z",
  };
  const before = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  });
  Object.assign(process.env, env);
  assert.equal(clickCheckoutScope(actor), null);
  delete process.env.CLICK_ADVANCE_ACCEPTANCE_UNTIL;
  assert.equal(clickCheckoutScope(actor), "public");
  assert.equal(scheduledEnabled(actor, true), false);
  assert.equal(scheduledEnabled(actor, false), true);

  await withPostgresRollback(async (db, client) => {
    const run = async <T>(fn: (connection: PoolClient) => Promise<T>) => fn(client);
    const at = new Date().toISOString();
    await client.query(`INSERT INTO user_profiles(id,email,locale,account_type,created_at,updated_at)
      VALUES($1,$2,'en','individual',$3,$3)`, [userId, userId + "@example.invalid", at]);
    await client.query(`INSERT INTO workspaces(id,type,name,locale,created_at,updated_at)
      VALUES($1,'individual','Checkout','en',$2,$2)`, [workspaceId, at]);
    await client.query(`INSERT INTO workspace_members(id,workspace_id,user_id,role,status,joined_at,created_at,updated_at)
      VALUES($1,$2,$3,'owner','active',$4,$4,$4)`, [randomUUID(), workspaceId, userId, at]);
    await publishClickSubscriptionTerms({ action:"publish_subscription_terms", acquiringRateBps:250, vatRateBps:0 }, userId, run);
    const planVersionId = (await client.query(`SELECT v.id FROM subscription_plan_versions v
      JOIN subscription_plans p ON p.id=v.plan_id WHERE p.code='starter' AND v.version=1`)).rows[0].id;
    const id = randomUUID();
    const token = sealCard("fixture", [workspaceId, userId, credentials.serviceId, id]);
    await client.query(`INSERT INTO click_cards(workspace_id,payer_id,service_id,id,sealed_token,label,preferred)
      VALUES($1,$2,$3,$4,$5,'•••• 1234',true)`, [workspaceId, userId, credentials.serviceId, id, token]);
    const year = new Date().getUTCFullYear() + 1;
    const dates = [0,1,2,3].map(month => new Date(Date.UTC(year, month+1, 0, 7)));
    for (const [i, now] of dates.slice(0,3).entries()) {
      const schedule = (await client.query("SELECT * FROM click_renewals WHERE workspace_id=$1", [workspaceId])).rows[0];
      if (i) {
        assert.equal(schedule.due_at.toISOString(), now.toISOString());
        await client.query("UPDATE click_renewals SET grace_until=due_at+interval '72 hours' WHERE workspace_id=$1", [workspaceId]);
      }
      const quote = await createSubscriptionCheckout(db, actor, { requestId:randomUUID(), planVersionId, provider:"click" }, now);
      const card = i ? { id, mode:"renew" as const, revision:schedule.revision }
        : { id, mode:"enroll" as const, plan:"starter", amountMinor:4990000, terms:renewalConsent };
      const reference = await startClickSubscription({ ...actor, orderId:String(quote.order.id), returnUrl:"", card }, credentials, now, run);
      assert.ok(reference);
      if (i) {
        await assert.rejects(claimCharge(client, actor, reference, new Date(dates[i-1]!.getTime()+600_000)),
          { code:"ORDER_NOT_CONFIRMABLE" });
        for (const change of ["disable","remove","refund"] as const) {
          await client.query("SAVEPOINT revoked");
          if (change==="refund") await client.query("UPDATE paid_subscription_months SET refunded_at=now() WHERE workspace_id=$1", [workspaceId]);
          else await manageCards(actor, change==="disable" ? {action:change} : {action:change,id}, run);
          const claim = await claimCharge(client, actor, reference, now).catch(error => {
            assert.equal(error.code,"ORDER_NOT_CONFIRMABLE");
            return null;
          });
          assert.equal(claim, null);
          await client.query("ROLLBACK TO SAVEPOINT revoked");
        }
      }
      assert.equal((await claimCharge(client, actor, reference, now))?.amount,49900);
      assert.equal(await claimCharge(client, actor, reference, now),null);
      const event = { error:0 as const, reference, amountMinor:4990000, providerError:0,
        transactionId:String(400+i), paymentDocumentId:String(500+i) };
      const callback = (prepareId:number|null) => applyClickSubscriptionCallback(credentials.serviceId,
        { ...event,prepareId }, "fixture", now, run, false, { enforceAvailability:true });
      const prepared = await callback(null);
      assert.ok("merchant_prepare_id" in prepared);
      assert.equal((await callback(Number(prepared.merchant_prepare_id))).error,0);
      assert.equal((await callback(Number(prepared.merchant_prepare_id))).error,-4);
      const settings = await paymentSettings(actor,run);
      assert.equal(settings.acceptance,false);
      assert.equal(settings.enabled,true);
      assert.equal(settings.scheduled,dates[i+1]!.toISOString());
      assert.equal(settings.scheduled,settings.due);
    }
    await manageCards(actor,{action:"disable"},run);
    assert.equal((await paymentSettings(actor,run)).scheduled,undefined);
  });
});
