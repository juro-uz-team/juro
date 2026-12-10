import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { PoolClient } from "pg";
import { confirmSubscriptionCheckout, createSubscriptionCheckout, readCheckoutOrder } from "../lib/billing/checkout-service";
import { applyClickSubscriptionCallback, startClickSubscription } from "../lib/billing/click-subscriptions";
import { withPostgresRollback } from "./helpers/postgres-rollback";
import { clickRefundReviews, decideClickRefund, requestClickRefund } from "../lib/billing/click-refunds";
import { workspaceEntitlements } from "../lib/billing/entitlements";

test("CLICK captures each paid month once, retains the anniversary and permits a single staff-approved refund", async () => {
  await withPostgresRollback(async (db, client) => {
    if (!(await client.query("SELECT to_regclass('app.click_shop_payments') AS table_name")).rows[0].table_name) {
      await client.query(await readFile(new URL("../postgres/0077-click-shop-payments.sql", import.meta.url), "utf8"));
    }
    const userId = randomUUID();
    const workspaceId = randomUUID();
    const planVersionId = randomUUID();
    const policyVersion = randomUUID();
    const at = "2027-01-01T00:00:00.000Z";
    const plan = (await client.query(`INSERT INTO subscription_plans(id,code,status,created_at,updated_at)
      VALUES ($1,'starter','active',$2,$2) ON CONFLICT(code) DO UPDATE SET status='active' RETURNING id`, [randomUUID(), at])).rows[0].id;
    const policy = (await client.query(`INSERT INTO pricing_policies(id,code,name,status,created_at,updated_at)
      VALUES ($1,'subscription_standard','Subscription','approved',$2,$2) ON CONFLICT(code) DO UPDATE SET status='approved' RETURNING id`, [randomUUID(), at])).rows[0].id;
    await client.query(`INSERT INTO user_profiles(id,email,locale,account_type,created_at,updated_at)
      VALUES($1,$2,'en','individual',$3,$3)`, [userId, userId + "@example.invalid", at]);
    await client.query(`INSERT INTO workspaces(id,type,name,locale,created_at,updated_at)
      VALUES($1,'individual','Checkout','en',$2,$2)`, [workspaceId, at]);
    await client.query(`INSERT INTO workspace_members(id,workspace_id,user_id,role,status,joined_at,created_at,updated_at)
      VALUES($1,$2,$3,'owner','active',$4,$4,$4)`, [randomUUID(),workspaceId,userId,at]);
    await client.query(`INSERT INTO subscription_plan_versions(id,plan_id,version,name_ru,name_uz,name_en,billing_period,price_minor,currency,
      entitlements_json,effective_from,approval_status,approved_by_user_id,approved_at,created_by_user_id,created_at)
      VALUES ($1,$2,100000,'Стартовый','Boshlang‘ich','Starter','monthly',4990000,'UZS','{}',$3,'approved',$4,$3,$4,$3)`, [planVersionId,plan,at,userId]);
    await client.query(`INSERT INTO pricing_policy_versions(id,policy_id,version,currency,provider_commission_rate_basis_points,vat_rate_basis_points,
      provider_fee_bearer,basis,effective_from,approval_status,approved_by_user_id,approved_at,created_by_user_id,created_at)
      VALUES($1,$2,100000,'UZS',150,1200,'PLATFORM_ABSORBS','test',$3,'approved',$4,$3,$4,$3)`, [policyVersion,policy,at,userId]);
    await client.query(`INSERT INTO tax_profiles(id,subject_type,subject_id,service_type,payer_status,tax_model,vat_rate_basis_points,
      effective_from,approval_status,approved_by_user_id,approved_at,version,created_at,updated_at)
      VALUES($1,'PLATFORM','JURO','SUBSCRIPTION','VAT_PAYER','VAT_ON_PLATFORM_REVENUE_ONLY',1200,$2,'approved',$3,$2,100000,$2,$2)`, [randomUUID(),at,userId]);

    const actor = {userId, workspaceId};
    const run = async <T>(execute: (connection: PoolClient) => Promise<T>) => execute(client);
    const settledPayments: string[] = [];
    for (const [i, time, expiry] of [
      [1, "2027-01-31T07:00:00.000Z", "2027-02-28T07:00:00.000Z"],
      [2, "2027-02-20T07:00:00.000Z", "2027-03-31T07:00:00.000Z"],
    ] as const) {
      const now = new Date(time);
      const quote = await createSubscriptionCheckout(db, actor, { requestId: randomUUID(), planVersionId, provider: "click" }, now);
      const orderId = String(quote.order.id);
      assert.equal(quote.order.totalAmountMinor, 4_990_000);
      await assert.rejects(confirmSubscriptionCheckout(db, actor, orderId, {
        requestId:randomUUID(),renewalMode:"ONE_TIME",checkoutUrl:"/sandbox",
      }, now), {code:"ORDER_NOT_CONFIRMABLE"});
      const url = await startClickSubscription({ ...actor, orderId, returnUrl: "https://app.example.invalid/order" }, { merchantId: "7", serviceId: "11" }, now, run);
      const event = { error: 0 as const, reference: new URL(url).searchParams.get("transaction_param")!, amountMinor: 4_990_000,
        transactionId: `600400${i}`, paymentDocumentId: `800100${i}`, providerError: 0, prepareId: null };
      const prepared = await applyClickSubscriptionCallback("11", event, "prepare", now, run);
      assert.equal(prepared.error, 0);
      assert.ok("merchant_prepare_id" in prepared);
      assert.equal(typeof prepared.merchant_prepare_id, "number");
      const completed = { ...event, prepareId: Number(prepared.merchant_prepare_id) };
      assert.equal((await applyClickSubscriptionCallback("11", completed, "complete", now, run)).error, 0);
      assert.equal((await applyClickSubscriptionCallback("11", completed, "complete", now, run)).error, -4);
      assert.equal((await readCheckoutOrder(db, actor, orderId))?.order.status, "ACTIVE");
      const payment = await db.prepare("SELECT payment_id FROM payment_attempts WHERE order_id=?").bind(orderId).first<string>("payment_id");
      assert.ok(payment);
      settledPayments.push(payment);
      const subscription = await db.prepare("SELECT current_period_ends_at FROM subscriptions WHERE workspace_id=?").bind(workspaceId).first("current_period_ends_at");
      assert.equal(subscription, expiry);
    }
    const paymentId = settledPayments[1]!;
    const message = { ...actor,paymentId,subject:"Refund request",message:"I requested the next month by mistake.",severity:"normal" };
    const ticket = await requestClickRefund(message,run);
    assert.equal(await requestClickRefund(message,run),ticket);
    const review = {paymentId,reviewer:userId,approve:true,reason:"Full refund approved."};
    let verifiedReversals = 0;
    async function reverse(_credentials: unknown, documentId: string) {
      verifiedReversals++;
      assert.equal(documentId,"8001002");
      return true;
    }
    const merchant = (serviceId?: string) => ({serviceId:serviceId!,merchantId:"7",userId:"9",secret:"test-only"});
    assert.equal(await decideClickRefund(review,run,reverse,merchant),"refunded");
    await assert.rejects(decideClickRefund(review,run,reverse,merchant),/already been reviewed/);
    assert.equal(verifiedReversals,1);
    assert.equal((await workspaceEntitlements(db,workspaceId,new Date("2027-02-25T07:00:00.000Z"))).planCode,"starter");
    assert.equal((await workspaceEntitlements(db,workspaceId,new Date("2027-03-01T07:00:00.000Z"))).planCode,"free");
    const renewalDay = new Date("2027-02-25T07:00:00.000Z");
    const next = await createSubscriptionCheckout(db,actor,{requestId:randomUUID(),planVersionId,provider:"click"},renewalDay);
    assert.equal(next.delivery?.through,"2027-03-31T07:00:00.000Z");
    const topup = await createSubscriptionCheckout(db,actor,{requestId:randomUUID(),planVersionId,provider:"click",adjustment:"answers"},renewalDay);
    assert.equal(topup.order.totalAmountMinor,1_500_000);
    assert.equal(topup.delivery?.through,"2027-02-28T07:00:00.000Z");
    const url = await startClickSubscription({...actor,orderId:String(topup.order.id),returnUrl:"https://app.example.invalid/order"},
      {merchantId:"7",serviceId:"11"},renewalDay,run);
    const extra = {error:0 as const,reference:new URL(url).searchParams.get("transaction_param")!,amountMinor:1_500_000,
      transactionId:"6004003",paymentDocumentId:"8001003",providerError:0,prepareId:null};
    const prepared = await applyClickSubscriptionCallback("11",extra,"prepare",renewalDay,run);
    assert.equal(prepared.error,0);
    assert.ok("merchant_prepare_id" in prepared);
    assert.equal((await applyClickSubscriptionCallback("11",{...extra,prepareId:Number(prepared.merchant_prepare_id)},"complete",renewalDay,run)).error,0);
    assert.equal((await workspaceEntitlements(db,workspaceId,renewalDay)).limits.answers,200);
    const topupPaymentId = await db.prepare("SELECT payment_id FROM payment_attempts WHERE order_id=?")
      .bind(topup.order.id).first<string>("payment_id");
    assert.ok(topupPaymentId);
    const existingTicket = randomUUID();
    await client.query(`INSERT INTO support_tickets
      (id,workspace_id,requester_user_id,subject,category,severity,status,created_at,updated_at)
      VALUES($1,$2,$3,'Earlier question','other','normal','open',$4,$4)`, [existingTicket,workspaceId,userId,at]);
    const topupRefund = {...message,paymentId:topupPaymentId,ticketId:existingTicket,message:"Please review my answers top-up."};
    await assert.rejects(requestClickRefund({...topupRefund,ticketId:randomUUID()},run),{code:"TICKET_UNAVAILABLE"});
    assert.equal(await requestClickRefund(topupRefund,run),existingTicket);
    assert.equal(await requestClickRefund(topupRefund,run),existingTicket);
    assert.equal((await client.query("SELECT count(*)::int AS count FROM support_messages WHERE ticket_id=$1", [existingTicket])).rows[0].count,1);
    await client.query(`INSERT INTO subscription_usage
      (workspace_id,user_id,metric,operation_id,request_hash,period_start,period_end,units,status)
      VALUES($1,$2,'pages','review-fixture','input-hash','2027-01-31T07:00:00.000Z','2027-02-28T07:00:00.000Z',20,'consumed')`,[workspaceId,userId]);
    const evidence = (await clickRefundReviews(sql => client.query(sql))).find(row => row.id === topupPaymentId);
    assert.equal(evidence?.request_reason,topupRefund.message);
    assert.equal(Number(evidence?.adjustment_units),100);
    assert.equal(Number(evidence?.pages_used),20);
  });
});
