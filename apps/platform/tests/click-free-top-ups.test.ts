import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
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

const credentials = {serviceId:"117904",merchantId:"7"};

function configureClick(t:TestContext) {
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
}

async function freeWorkspace(db:Parameters<typeof workspaceEntitlements>[0],client:PoolClient) {
  const actor = {userId:randomUUID(),workspaceId:randomUUID()};
  const {userId,workspaceId} = actor;
  const run = async <T>(fn:(connection:PoolClient) => Promise<T>) => fn(client);
  const at = new Date().toISOString();
  await client.query(`INSERT INTO user_profiles(id,email,locale,account_type,created_at,updated_at)
    VALUES($1,$2,'en','individual',$3,$3)`,[userId,userId+"@example.invalid",at]);
  await client.query(`INSERT INTO workspaces(id,type,name,locale,created_at,updated_at)
    VALUES($1,'individual','Free checkout','en',$2,$2)`,[workspaceId,at]);
  await client.query(`INSERT INTO workspace_members(id,workspace_id,user_id,role,status,joined_at,created_at,updated_at)
    VALUES($1,$2,$3,'owner','active',$4,$4,$4)`,[randomUUID(),workspaceId,userId,at]);
  await publishClickSubscriptionTerms({action:"publish_subscription_terms",acquiringRateBps:250,vatRateBps:0},userId,run);
  let tx = 1700;
  async function capture(checkout:Awaited<ReturnType<typeof createSubscriptionCheckout>>,when:Date,paid=when) {
    const orderId = String(checkout.order.id);
    const url = await startClickSubscription({...actor,orderId,returnUrl:"https://example.invalid/checkout"},credentials,when,run);
    const event = {error:0 as const,reference:new URL(url).searchParams.get("transaction_param")!,providerError:0,
      amountMinor:Number(checkout.order.totalAmountMinor),transactionId:String(++tx),paymentDocumentId:String(tx+100)};
    const prepare = await applyClickSubscriptionCallback(credentials.serviceId,{...event,prepareId:null},"fixture",when,run);
    assert.ok("merchant_prepare_id" in prepare);
    const complete = {...event,prepareId:Number(prepare.merchant_prepare_id)};
    assert.equal((await applyClickSubscriptionCallback(credentials.serviceId,complete,"fixture",paid,run)).error,0);
    const receipt = await readCheckoutOrder(db,actor,orderId);
    assert.equal(receipt?.order.providerStatus,"funded");
    assert.ok(receipt.delivery?.paidThrough);
    assert.ok(receipt.delivery.paymentId);
    return {end:new Date(receipt.delivery.paidThrough),paymentId:receipt.delivery.paymentId};
  }
  return {actor,run,at,capture};
}

test("CLICK credits only paid Free packs, never enrolls a subscription and reverses only the refunded pack", async t => {
  configureClick(t);
  await withPostgresRollback(async (db,client) => {
    const {actor,run,at} = await freeWorkspace(db,client);
    const {userId,workspaceId} = actor;
    const now = new Date();
    const {periodEnd} = subscriptionPeriod(now);
    const packEnd = subscriptionPeriod(now,now.toISOString()).periodEnd;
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
      assert.equal(order.delivery?.through,packEnd);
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
      const {topUps,topUpCredits,...current} = await terms();
      assert.deepEqual(current,{...free,limits:expected,aiAnswerCyclesMonthly:expected.answers});
      assert.equal(topUps?.length,index+1);
      assert.equal(topUpCredits?.[kind],expected[kind]-free.limits[kind]);
      assert.ok(topUps?.every(pack=>pack.expiresAt===packEnd&&pack.remaining===pack.units));
      const receipt = await readCheckoutOrder(db,actor,orderId);
      assert.equal(receipt?.order.status,"ACTIVE");
      assert.equal(receipt.delivery?.paidThrough,packEnd);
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
    assert.equal(review?.term_start.toISOString(),now.toISOString());
    assert.equal(review?.term_end.toISOString(),packEnd);
    assert.equal(Number(review?.drafts_used),0);
    const draftPayment = paid[topUpKinds.indexOf("drafts")]!.paymentId;
    await requestClickRefund({...actor,paymentId:draftPayment,subject:"Review",message:"Check draft pack.",severity:"normal"},run);
    const draftReview = (await clickRefundReviews(sql => client.query(sql))).find(row => row.id === draftPayment);
    assert.equal(Number(draftReview?.drafts_used),subscriptionExtras.drafts.units);
    assert.equal(await decideClickRefund({paymentId,reviewer:userId,approve:true,reason:"Refund a single pack."},run,
      async (_,document) => {assert.equal(document,documentId); return true;},
      serviceId => ({serviceId:serviceId!,merchantId:"7",userId:"9",secret:"fixture"})),"refunded");
    expected.answers -= subscriptionExtras.answers.units;
    const {topUps,topUpCredits,...current} = await terms();
    assert.deepEqual(current,{...free,limits:expected,aiAnswerCyclesMonthly:expected.answers});
    assert.deepEqual(topUpCredits,{answers:100,drafts:5,pages:50});
    assert.equal(topUps?.length,2);
    assert.ok((await readCheckoutOrder(db,actor,orderId))?.delivery?.refundedAt);
    const reset = await workspaceEntitlements(db,workspaceId,new Date(periodEnd));
    assert.deepEqual(reset.limits,{...expected,drafts:free.limits.drafts});
    assert.deepEqual((await workspaceEntitlements(db,workspaceId,new Date(packEnd))).limits,free.limits);
    const justBefore = new Date(Date.parse(periodEnd)-1000);
    const late = await quote("pages",randomUUID(),justBefore);
    const quoteEnd = new Date(+justBefore+30*60_000);
    assert.equal(late.order.expiresAt,quoteEnd.toISOString());
    const lateInput = {...actor,orderId:String(late.order.id),returnUrl};
    await assert.rejects(startClickSubscription(lateInput,credentials,quoteEnd,run),
      {code:"ORDER_NOT_CONFIRMABLE"});
    const hosted = await startClickSubscription(lateInput,credentials,justBefore,run);
    const event = {error:0 as const,reference:new URL(hosted).searchParams.get("transaction_param")!,
      amountMinor:subscriptionExtras.pages.priceMinor,transactionId:"998",paymentDocumentId:"999",providerError:0};
    const prepare = await applyClickSubscriptionCallback(credentials.serviceId,{...event,prepareId:null},"fixture",justBefore,run);
    assert.ok("merchant_prepare_id" in prepare);
    const delayed = {...event,prepareId:Number(prepare.merchant_prepare_id)};
    assert.equal((await applyClickSubscriptionCallback(credentials.serviceId,delayed,"fixture",new Date(periodEnd),run)).error,0);
    const reviewed = await readCheckoutOrder(db,actor,lateInput.orderId);
    assert.equal(reviewed?.order.providerStatus,"funded");
    assert.equal(reviewed.delivery?.paidThrough,subscriptionPeriod(new Date(periodEnd),periodEnd).periodEnd);
    assert.deepEqual((await workspaceEntitlements(db,workspaceId,new Date(periodEnd))).limits,{...reset.limits,pages:reset.limits.pages+50});
    for (const table of ["subscriptions","paid_subscription_months","click_renewals","consents"]) {
      assert.equal((await client.query(`SELECT 1 FROM ${table} WHERE workspace_id=$1`,[workspaceId])).rowCount,0);
    }
    const settings = await paymentSettings(actor,run);
    assert.equal(settings.enabled,false);
    assert.equal(settings.scheduled,undefined);
  });
});

test("overlapping packs keep only unused pages across resets, including leap days and released reservations", async t => {
  configureClick(t);
  await withPostgresRollback(async (db,client) => {
    const {actor,capture} = await freeWorkspace(db,client);
    const {userId,workspaceId} = actor;
    async function buy(confirmed:string,expiresAt:string) {
      const paid = new Date(confirmed);
      const quoted = new Date(+paid-120_000);
      const checkout = await createSubscriptionCheckout(db,actor,{requestId:randomUUID(),freeTopUp:"pages",provider:"click"},quoted);
      const {end,paymentId} = await capture(checkout,quoted,paid);
      assert.equal(end.toISOString(),expiresAt);
      return paymentId;
    }
    const first = await buy("2032-01-31T18:15:00Z","2032-02-29T18:15:00.000Z");
    // February 1 in Tashkent, while still January 31 in UTC.
    const second = await buy("2032-01-31T20:00:00Z","2032-02-29T20:00:00.000Z");
    const beforeReset = new Date("2032-01-31T23:59:00Z");
    const afterReset = new Date("2032-02-01T00:00:00Z");
    const expiry = new Date("2032-02-29T20:00:00Z");
    const terms = (when:Date) => workspaceEntitlements(db,workspaceId,when);
    const balances = async (when:Date) => (await terms(when)).topUps?.map(pack=>pack.remaining) ?? [];
    // Exercise the same allocation as a reservation, with an explicit test clock.
    async function reserve(when:Date,units:number,status="consumed") {
      const {periodStart,periodEnd} = subscriptionPeriod(when);
      const id = randomUUID();
      const result = await client.query(`INSERT INTO subscription_usage
        (workspace_id,user_id,metric,operation_id,request_hash,period_start,period_end,units,status,top_up_spend)
        SELECT $1,$2,'pages',$3,$3,$4,$5,$6,$7,NULLIF(claim.spend,'{}'::jsonb)
        FROM top_up_allocation($1,'pages',$2,false,$4,$5::text::timestamptz,5,NULL,$6,$8) AS claim(spend)
        WHERE claim.spend IS NOT NULL RETURNING top_up_spend`,
      [workspaceId,userId,id,periodStart,periodEnd,units,status,when]);
      return {id,spend:result.rows[0]?.top_up_spend};
    }
    assert.equal((await reserve(beforeReset,5)).spend,null);
    assert.deepEqual((await reserve(beforeReset,5)).spend,{[first]:5});
    assert.deepEqual((await reserve(beforeReset,5)).spend,{[first]:5});
    assert.deepEqual(await balances(afterReset),[40,50]);
    assert.equal((await terms(afterReset)).limits.pages,95);
    for (let i=0;i<7;i++) assert.deepEqual((await reserve(afterReset,5)).spend,{[first]:5});
    assert.deepEqual((await reserve(afterReset,3)).spend,{[first]:3});
    const held = await reserve(afterReset,5,"reserved");
    assert.deepEqual(held.spend,{[first]:2,[second]:3});
    assert.deepEqual(await balances(afterReset),[47]);
    await settleSubscriptionUsage(db,{...actor,metric:"pages",operationId:held.id},false).run();
    assert.deepEqual(await balances(afterReset),[2,50]);
    assert.deepEqual((await reserve(afterReset,5)).spend,{[first]:2,[second]:3});
    assert.deepEqual(await balances(new Date(+expiry-1)),[47]);
    assert.deepEqual(await balances(expiry),[]);
    const expired = await terms(expiry);
    const used = await workspaceUsage(db,workspaceId,userId,expired);
    assert.equal(expired.limits.pages-used.pages,5);
    assert.equal((await reserve(expiry,5)).spend,null);
    assert.equal((await reserve(expiry,1)).spend,undefined);
    assert.equal((await terms(new Date("2032-03-01T00:00:00Z"))).limits.pages,5);
    await buy("2033-01-31T11:00:00Z","2033-02-28T11:00:00.000Z");
    const planVersionId = (await client.query(`SELECT v.id FROM subscription_plan_versions v
      JOIN subscription_plans p ON p.id=v.plan_id WHERE p.code='starter' AND v.version=1`)).rows[0].id;
    const start = new Date("2033-02-02T11:00:00Z");
    await capture(await createSubscriptionCheckout(db,actor,{requestId:randomUUID(),planVersionId,provider:"click"},start),start);
    const upgraded = await terms(start);
    assert.equal(upgraded.planCode,"starter");
    assert.deepEqual(await balances(start),[50]);
    assert.equal((await terms(new Date("2033-02-28T11:00:00Z"))).limits.pages,upgraded.limits.pages-50);
  });
});

for (const plan of ["advanced","company"] as const) {
  test(`${plan} packs follow the workspace across a paid renewal and a delayed Complete`,async t => {
    configureClick(t);
    await withPostgresRollback(async (db,client) => {
      const {actor,capture,at} = await freeWorkspace(db,client);
      const {userId,workspaceId} = actor;
      const member = plan==="company" ? randomUUID() : userId;
      if (plan==="company") {
        await client.query("UPDATE workspaces SET type='business',full_name='Company',short_name='Co' WHERE id=$1",[workspaceId]);
        await client.query(`INSERT INTO user_profiles(id,email,locale,account_type,created_at,updated_at)
          VALUES($1,$2,'en','individual',$3,$3)`,[member,member+"@example.invalid",at]);
        await client.query(`INSERT INTO workspace_members(id,workspace_id,user_id,role,status,joined_at,created_at,updated_at)
          VALUES($1,$2,$3,'member','active',$4,$4,$4)`,[randomUUID(),workspaceId,member,at]);
      }
      const planVersionId = (await client.query(`SELECT v.id FROM subscription_plan_versions v
        JOIN subscription_plans p ON p.id=v.plan_id WHERE p.code=$1 AND v.version=1`,[plan])).rows[0].id;
      async function purchase(when:Date,adjustment?:TopUpKind,paid=when) {
        const checkout = await createSubscriptionCheckout(db,actor,{requestId:randomUUID(),planVersionId,provider:"click",adjustment},when);
        assert.equal(checkout.order.plan,plan);
        return (await capture(checkout,when,paid)).end;
      }
      const reset = await purchase(new Date());
      const base = await workspaceEntitlements(db,workspaceId);
      assert.equal(base.planCode,plan);
      assert.equal(base.pooled,plan==="company");
      const spend = async (id:string,units:number) => {
        const op = {userId:id,workspaceId,metric:"drafts" as const,operationId:randomUUID()};
        await reserveSubscriptionUsage({...op,db,units,requestHash:randomUUID()});
        await settleSubscriptionUsage(db,op,true).run();
      };
      await spend(member,base.limits.drafts);
      const draftExpiry = await purchase(new Date(),"drafts");
      await spend(userId,2);
      await spend(member,1);
      const current = await workspaceEntitlements(db,workspaceId);
      assert.equal(current.topUps?.[0]?.remaining,2);
      assert.equal((await workspaceUsage(db,workspaceId,userId,current)).drafts,base.limits.drafts+3);
      const nextReset = await purchase(new Date(+reset-86_400_000));
      const schedule = async () => (await client.query("SELECT * FROM click_renewals WHERE workspace_id=$1",[workspaceId])).rows;
      const beforePack = await schedule();
      const renewed = await workspaceEntitlements(db,workspaceId,reset);
      assert.equal(renewed.planCode,plan);
      assert.equal(renewed.limits.drafts,base.limits.drafts+2);
      assert.equal((await workspaceEntitlements(db,workspaceId,draftExpiry)).limits.drafts,base.limits.drafts);
      const confirmed = new Date(+reset+60_000);
      const end = await purchase(new Date(+reset-60_000),"pages",confirmed);
      assert.equal(end.toISOString(),subscriptionPeriod(confirmed,confirmed.toISOString()).periodEnd);
      assert.equal((await workspaceEntitlements(db,workspaceId,confirmed)).limits.pages,base.limits.pages+50);
      if (plan==="company" && end>nextReset) {
        const locked = await workspaceEntitlements(db,workspaceId,nextReset);
        assert.equal(locked.readOnly,true);
        assert.equal(locked.topUps?.[0]?.remaining,50);
        assert.equal(locked.topUpCredits,undefined);
      }
      assert.equal((await workspaceEntitlements(db,workspaceId,end)).topUps?.length ?? 0,0);
      assert.deepEqual(await schedule(),beforePack);
    });
  });
}
