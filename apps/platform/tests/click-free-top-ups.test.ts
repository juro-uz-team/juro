import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PoolClient } from "pg";
import { subscriptionExtras, topUpKinds, type TopUpKind } from "../config/pricing";
import { createSubscriptionCheckout, readCheckoutOrder } from "../lib/billing/checkout-service";
import { paymentSettings, sealCard } from "../lib/billing/click-cards";
import { claimCharge } from "../lib/billing/click-charges";
import { clickRefundReviews, decideClickRefund, requestClickRefund } from "../lib/billing/click-refunds";
import { applyClickSubscriptionCallback, startClickSubscription } from "../lib/billing/click-subscriptions";
import { subscriptionPeriod, workspaceEntitlements } from "../lib/billing/entitlements";
import { checkoutCreateSchema } from "../lib/billing/input";
import { publishClickSubscriptionTerms } from "../lib/billing/subscription-catalog";
import { reserveSubscriptionUsage, settleSubscriptionUsage, workspaceUsage } from "../lib/billing/usage";
import { withPostgresRollback } from "./helpers/postgres-rollback";

test("a Free quote names one public pack and its workspace, with server-owned pricing and units", () => {
  const request = { requestId:randomUUID(), workspaceId:randomUUID(), locale:"ru" };
  for (const freeTopUp of topUpKinds) assert.ok(checkoutCreateSchema.safeParse({...request,freeTopUp}).success);
  for (const invalid of [
    {freeTopUp:"upgrade"}, {freeTopUp:"handoff"}, {freeTopUp:"pages",workspaceId:undefined},
    {freeTopUp:"answers",planVersionId:randomUUID()}, {freeTopUp:"pages",adjustment:"drafts"},
    {freeTopUp:"drafts",priceMinor:1}, {freeTopUp:"drafts",units:100}, {freeTopUp:"answers",autoRenew:true},
  ]) assert.equal(checkoutCreateSchema.safeParse({...request,...invalid}).success,false);
});

test("CLICK credits only paid Free packs, never enrolls a subscription and reverses only the refunded pack", async t => {
  const actor = {userId:randomUUID(),workspaceId:randomUUID()};
  const {userId,workspaceId} = actor;
  const credentials = {serviceId:"117904",merchantId:"7"};
  const env = {
    CLICK_SERVICE_ID:credentials.serviceId, CLICK_MERCHANT_ID:credentials.merchantId, CLICK_MERCHANT_USER_ID:"9",
    CLICK_SHOP_SECRET:"fixture", CLICK_CARD_KEY:Buffer.alloc(32,1).toString("base64"),
    CLICK_CARD_TOKEN_APPROVED:"true", CLICK_CARD_COLLECTION_APPROVED:"true",
    CLICK_CHECKOUT_ENABLED:"true", CLICK_PRODUCTION_APPROVED:"true", CLICK_RENEWAL_ENROLLMENT:"true",
    CLICK_RENEWAL_DISPATCH:"true", CLICK_RENEWAL_ACCEPTANCE:"", CLICK_ADVANCE_ACCEPTANCE_UNTIL:"",
    CLICK_ACCEPTANCE_USER_ID:"", CLICK_ACCEPTANCE_WORKSPACE_ID:"",
  };
  const before = {...process.env};
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  });
  Object.assign(process.env,env);
  await withPostgresRollback(async (db,client) => {
    const run = async <T>(fn:(connection:PoolClient) => Promise<T>) => fn(client);
    const at = new Date().toISOString();
    await client.query(`INSERT INTO user_profiles(id,email,locale,account_type,created_at,updated_at)
      VALUES($1,$2,'en','individual',$3,$3)`,[userId,userId+"@example.invalid",at]);
    await client.query(`INSERT INTO workspaces(id,type,name,locale,created_at,updated_at)
      VALUES($1,'individual','Free checkout','en',$2,$2)`,[workspaceId,at]);
    await client.query(`INSERT INTO workspace_members(id,workspace_id,user_id,role,status,joined_at,created_at,updated_at)
      VALUES($1,$2,$3,'owner','active',$4,$4,$4)`,[randomUUID(),workspaceId,userId,at]);
    await publishClickSubscriptionTerms({action:"publish_subscription_terms",acquiringRateBps:250,vatRateBps:0},userId,run);
    const now = new Date();
    const {periodStart,periodEnd} = subscriptionPeriod(now);
    const terms = () => workspaceEntitlements(db,workspaceId,now);
    const free = await terms();
    assert.equal(free.planCode,"free");
    const quote = (freeTopUp:TopUpKind,requestId=randomUUID(),time=now) =>
      createSubscriptionCheckout(db,actor,{requestId,freeTopUp,provider:"click"},time);
    const returnUrl = "https://example.invalid/checkout";
    const id = randomUUID();
    const token = sealCard("fixture",[workspaceId,userId,credentials.serviceId,id]);
    await client.query(`INSERT INTO click_cards(workspace_id,payer_id,service_id,id,sealed_token,label,preferred)
      VALUES($1,$2,$3,$4,$5,'•••• 1234',true)`,[workspaceId,userId,credentials.serviceId,id,token]);
    await assert.rejects(createSubscriptionCheckout(db,{...actor,userId:randomUUID()},
      {requestId:randomUUID(),freeTopUp:"drafts",provider:"click"},now),{code:"PLAN_UNAVAILABLE"});
    process.env.CLICK_CHECKOUT_ENABLED = "false";
    await assert.rejects(quote("pages"),{code:"PLAN_UNAVAILABLE"});
    process.env.CLICK_CHECKOUT_ENABLED = "true";
    await client.query("SAVEPOINT access_changes");
    const quoteBeforeChange = await quote("answers");
    const pending = {...actor,orderId:String(quoteBeforeChange.order.id),returnUrl};
    await client.query(`INSERT INTO control_settings(key,value) VALUES('ai.max_monthly_cycles','119')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
    await assert.rejects(quote("answers"),{code:"PLAN_UNAVAILABLE"});
    await assert.rejects(startClickSubscription(pending,credentials,now,run),{code:"ORDER_NOT_CONFIRMABLE"});
    await client.query("DELETE FROM control_settings WHERE key='ai.max_monthly_cycles'");
    await client.query(`INSERT INTO subscriptions(id,workspace_id,provider,plan_code,status,created_at,updated_at)
      VALUES($1,$2,'manual','starter','active',$3,$3)`,[randomUUID(),workspaceId,at]);
    await assert.rejects(quote("pages"),{code:"PLAN_UNAVAILABLE"});
    await assert.rejects(startClickSubscription(pending,credentials,now,run),{code:"ORDER_NOT_CONFIRMABLE"});
    await client.query("UPDATE subscriptions SET provider='click',status='expired' WHERE workspace_id=$1",[workspaceId]);
    assert.equal((await quote("drafts")).order.plan,"free");
    await client.query("UPDATE workspaces SET type='business',full_name='Free company',short_name='Free' WHERE id=$1",[workspaceId]);
    assert.equal((await quote("pages")).order.plan,"free");
    await client.query("UPDATE subscriptions SET plan_code='company' WHERE workspace_id=$1",[workspaceId]);
    await assert.rejects(quote("pages"),{code:"PLAN_UNAVAILABLE"});
    await assert.rejects(startClickSubscription(pending,credentials,now,run),{code:"ORDER_NOT_CONFIRMABLE"});
    await client.query("ROLLBACK TO SAVEPOINT access_changes");
    const expected = {...free.limits};
    const paid: {orderId:string;paymentId:string;documentId:string}[] = [];
    for (const [index,kind] of [...topUpKinds, "answers" as const].entries()) {
      const {priceMinor,units} = subscriptionExtras[kind];
      const requestId = randomUUID();
      const order = await quote(kind,requestId);
      const orderId = String(order.order.id);
      assert.equal(order.order.plan,"free");
      assert.equal(order.items[0]?.itemType,kind);
      assert.equal(order.items[0]?.referenceType,"free_top_up");
      assert.equal(order.order.totalAmountMinor,priceMinor);
      assert.equal(order.pricingSnapshot?.providerCommissionAmountMinor,priceMinor*0.025);
      assert.equal(order.pricingSnapshot?.juroVatAmountMinor,0);
      assert.equal(order.delivery?.through,periodEnd);
      assert.equal((await quote(kind,requestId)).order.id,orderId);
      await assert.rejects(quote(kind === "pages" ? "answers" : "pages",requestId),{code:"IDEMPOTENCY_CONFLICT"});
      const input = {...actor,orderId,returnUrl};
      if (index === 0) {
        await client.query("SAVEPOINT invalid_enrollment");
        await assert.rejects(startClickSubscription({...input,card:{id,mode:"enroll",plan:"free",amountMinor:priceMinor}},
          credentials,now,run),{code:"ORDER_NOT_CONFIRMABLE"});
        await client.query("ROLLBACK TO SAVEPOINT invalid_enrollment");
      }
      const card = index % 2 ? {id,mode:"single" as const} : undefined;
      const result = await startClickSubscription({...input,card},credentials,now,run);
      const reference = card ? result : new URL(result).searchParams.get("transaction_param")!;
      if (card) {
        assert.equal((await claimCharge(client,actor,reference,now))?.amount,priceMinor/100);
        assert.equal(await claimCharge(client,actor,reference,now),null);
      }
      const event = {error:0 as const,reference,amountMinor:priceMinor,providerError:0,
        transactionId:String(800+index),paymentDocumentId:String(900+index)};
      const callback = (prepareId:number|null,amountMinor:number=priceMinor) => applyClickSubscriptionCallback(
        credentials.serviceId,{...event,prepareId,amountMinor},"fixture",now,run,false,{enforceAvailability:true});
      assert.equal((await callback(null,1)).error,-2);
      const prepare = await callback(null);
      assert.ok("merchant_prepare_id" in prepare);
      assert.deepEqual(await callback(null),prepare);
      assert.deepEqual((await terms()).limits,expected);
      assert.equal((await callback(Number(prepare.merchant_prepare_id))).error,0);
      assert.equal((await callback(Number(prepare.merchant_prepare_id))).error,-4);
      expected[kind] += units;
      assert.deepEqual(await terms(),{...free,limits:expected,aiAnswerCyclesMonthly:expected.answers});
      const receipt = await readCheckoutOrder(db,actor,orderId);
      assert.equal(receipt?.order.status,"ACTIVE");
      assert.equal(receipt.delivery?.paidThrough,periodEnd);
      assert.equal(receipt.delivery.advanceReceipt,true);
      assert.ok(receipt.delivery.paymentId);
      paid.push({orderId,paymentId:receipt.delivery.paymentId,documentId:event.paymentDocumentId});
    }
    const usage = {...actor,metric:"drafts" as const,operationId:randomUUID()};
    await reserveSubscriptionUsage({...usage,db,requestHash:"drafts",units:expected.drafts});
    await settleSubscriptionUsage(db,usage,true).run();
    assert.equal((await workspaceUsage(db,workspaceId,userId,await terms())).drafts,expected.drafts);
    await assert.rejects(reserveSubscriptionUsage({...usage,operationId:randomUUID(),db,requestHash:"next",units:1}),/PLAN_LIMIT/);
    await assert.rejects(reserveSubscriptionUsage({...usage,metric:"pages",db,requestHash:"large",units:free.limits.pagesPerRun+1}),/PAGES_PER_RUN_LIMIT/);
    const {paymentId,orderId,documentId} = paid[0]!;
    await requestClickRefund({...actor,paymentId,subject:"Refund request",message:"Please return this pack.",severity:"normal"},run);
    const review = (await clickRefundReviews(sql => client.query(sql))).find(row => row.id === paymentId);
    assert.equal(review?.adjustment_kind,"answers");
    assert.equal(review?.adjustment_units,100);
    assert.equal(review?.term_start.toISOString(),periodStart);
    assert.equal(review?.term_end.toISOString(),periodEnd);
    assert.equal(Number(review?.drafts_used),expected.drafts);
    assert.equal(await decideClickRefund({paymentId,reviewer:userId,approve:true,reason:"Refund a single pack."},run,
      async (_,document) => {assert.equal(document,documentId); return true;},
      serviceId => ({serviceId:serviceId!,merchantId:"7",userId:"9",secret:"fixture"})),"refunded");
    expected.answers -= subscriptionExtras.answers.units;
    assert.deepEqual(await terms(),{...free,limits:expected,aiAnswerCyclesMonthly:expected.answers});
    assert.ok((await readCheckoutOrder(db,actor,orderId))?.delivery?.refundedAt);
    assert.deepEqual((await workspaceEntitlements(db,workspaceId,new Date(periodEnd))).limits,free.limits);
    const justBefore = new Date(Date.parse(periodEnd)-1000);
    const late = await quote("pages",randomUUID(),justBefore);
    assert.equal(late.order.expiresAt,periodEnd);
    const lateInput = {...actor,orderId:String(late.order.id),returnUrl};
    await assert.rejects(startClickSubscription(lateInput,credentials,new Date(periodEnd),run),
      {code:"ORDER_NOT_CONFIRMABLE"});
    const hosted = await startClickSubscription(lateInput,credentials,justBefore,run);
    const event = {error:0 as const,reference:new URL(hosted).searchParams.get("transaction_param")!,
      amountMinor:subscriptionExtras.pages.priceMinor,transactionId:"998",paymentDocumentId:"999",providerError:0};
    const prepare = await applyClickSubscriptionCallback(credentials.serviceId,{...event,prepareId:null},"fixture",justBefore,run);
    assert.ok("merchant_prepare_id" in prepare);
    const delayed = {...event,prepareId:Number(prepare.merchant_prepare_id)};
    assert.equal((await applyClickSubscriptionCallback(credentials.serviceId,delayed,"fixture",new Date(periodEnd),run)).error,0);
    const reviewed = await readCheckoutOrder(db,actor,lateInput.orderId);
    assert.equal(reviewed?.order.providerStatus,"fulfilment_review");
    assert.ok(!reviewed?.delivery?.paidThrough);
    assert.deepEqual((await workspaceEntitlements(db,workspaceId,new Date(periodEnd))).limits,free.limits);
    for (const table of ["subscriptions","paid_subscription_months","click_renewals","consents"]) {
      assert.equal((await client.query(`SELECT 1 FROM ${table} WHERE workspace_id=$1`,[workspaceId])).rowCount,0);
    }
    const settings = await paymentSettings(actor,run);
    assert.equal(settings.enabled,false);
    assert.equal(settings.scheduled,undefined);
  });
});
