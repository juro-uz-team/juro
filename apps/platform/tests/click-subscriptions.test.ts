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
import { recordClickSettlement } from "../lib/billing/click-settlement";
import { processClickFiscalDocument } from "../lib/billing/click-fiscal";
import { acceptClickReassignment, contactClickContinuityClient, withdrawClickHandoff } from "../lib/billing/click-continuity";
import { hasActiveLawyerDocumentGrant } from "../lib/platform/lawyer-workspace-access";
import { createMarketplaceServiceCheckout } from "../lib/billing/marketplace-service";
import {paymentSettings,manageCards,renewalConsent} from "../lib/billing/click-cards";
import { publishClickSubscriptionTerms } from "../lib/billing/subscription-catalog";

test("CLICK captures each paid month once, retains the anniversary and permits a single staff-approved refund", async () => {
  await withPostgresRollback(async (db, client) => {
    if (!(await client.query("SELECT to_regclass('app.click_shop_payments') AS table_name")).rows[0].table_name) {
      await client.query(await readFile(new URL("../postgres/0077-click-shop-payments.sql", import.meta.url), "utf8"));
    }
    if (!(await client.query("SELECT to_regclass('app.click_settlement_evidence') AS table_name")).rows[0].table_name) {
      await client.query(await readFile(new URL("../postgres/0078-click-reconciliation-and-receipts.sql", import.meta.url), "utf8"));
    }
    if (!(await client.query("SELECT to_regclass('app.click_lawyer_continuity') AS table_name")).rows[0].table_name) {
      await client.query(await readFile(new URL("../postgres/0079-click-lawyer-continuity.sql", import.meta.url), "utf8"));
    }
    const userId = randomUUID();
    const workspaceId = randomUUID();
    const planVersionId = randomUUID();
    const policyVersion = randomUUID();
    const at = "2027-01-01T00:00:00.000Z";
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('subscription_standard',0))");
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
      const quote = await createSubscriptionCheckout(db, actor, { requestId: randomUUID(), planVersionId, provider: "click", acceptance:i === 1 }, now);
      const orderId = String(quote.order.id);
      assert.equal(quote.order.totalAmountMinor, 4_990_000);
      await assert.rejects(confirmSubscriptionCheckout(db, actor, orderId, {
        requestId:randomUUID(),renewalMode:"ONE_TIME",checkoutUrl:"/sandbox",
      }, now), {code:"ORDER_NOT_CONFIRMABLE"});
      const start = { ...actor, orderId, returnUrl: "https://app.example.invalid/order" };
      const credentials = { merchantId:"7",serviceId:"11" };
      if (i === 2) await assert.rejects(startClickSubscription({...start,acceptance:true},credentials,now,run),{code:"ORDER_NOT_CONFIRMABLE"});
      const url = await startClickSubscription({ ...start, acceptance:i === 1 },credentials,now,run);
      const event = { error: 0 as const, reference: new URL(url).searchParams.get("transaction_param")!, amountMinor: 4_990_000,
        transactionId: `600400${i}`, paymentDocumentId: `800100${i}`, providerError: 0, prepareId: null };
      const prepared = await applyClickSubscriptionCallback("11", event, "prepare", now, run);
      assert.equal(prepared.error, 0);
      assert.ok("merchant_prepare_id" in prepared);
      assert.equal(typeof prepared.merchant_prepare_id, "number");
      const completed = { ...event, prepareId: Number(prepared.merchant_prepare_id) };
      assert.equal((await applyClickSubscriptionCallback("11", completed, "complete", now, run)).error, 0);
      assert.equal((await applyClickSubscriptionCallback("11", completed, "complete", now, run)).error, -4);
      const fulfilled = await readCheckoutOrder(db, actor, orderId);
      assert.equal(fulfilled?.order.status, "ACTIVE");
      assert.equal(fulfilled?.delivery?.paidThrough, expiry);
      assert.equal(fulfilled?.delivery?.receiptAvailable, false);
      const payment = await db.prepare("SELECT payment_id FROM payment_attempts WHERE order_id=?").bind(orderId).first<string>("payment_id");
      assert.ok(payment);
      settledPayments.push(payment);
      const subscription = await db.prepare("SELECT current_period_ends_at FROM subscriptions WHERE workspace_id=?").bind(workspaceId).first("current_period_ends_at");
      assert.equal(subscription, expiry);
    }
    await assert.rejects(createSubscriptionCheckout(db,actor,{requestId: randomUUID(),planVersionId,provider:"click"},
      new Date("2027-02-21T10:00:00Z")), {code:"ORDER_NOT_CONFIRMABLE"});
    const paymentId = settledPayments[1]!;
    await client.query("SAVEPOINT renewal_cycle");
    const cardId=randomUUID();
    const env={CLICK_CARD_KEY:Buffer.alloc(32,3).toString("base64"),CLICK_MERCHANT_ID:"7",CLICK_SERVICE_ID:"11",
      CLICK_SHOP_SECRET:"fixture",CLICK_MERCHANT_USER_ID:"2",CLICK_CHECKOUT_ENABLED:"true",CLICK_PRODUCTION_APPROVED:"true",
      CLICK_CARD_TOKEN_APPROVED:"true",CLICK_RENEWAL_ENROLLMENT:"true"};
    const before={...process.env};
    try{
      Object.assign(process.env,env);
      await client.query(`INSERT INTO click_cards(id,workspace_id,payer_id,service_id,label,preferred)
        VALUES($1,$2,$3,'11','•••• 1234',true)`,[cardId,workspaceId,userId]);
      await manageCards(actor,{action:"enable",id:cardId,consent:{terms:renewalConsent,accepted:true,plan:"starter",amountMinor:4990000}},run);
      assert.equal((await paymentSettings(actor,run)).enabled,true);
      await client.query("SAVEPOINT ownership_transfer");
      await client.query("UPDATE workspace_members SET role='member' WHERE workspace_id=$1 AND user_id=$2",[workspaceId,userId]);
      await client.query("UPDATE workspace_members SET role='owner' WHERE workspace_id=$1 AND user_id=$2",[workspaceId,userId]);
      const restored=await paymentSettings(actor,run);
      assert.equal(restored.enabled,false);
      assert.equal(restored.cards.length,0);
      await client.query("ROLLBACK TO SAVEPOINT ownership_transfer");
      await manageCards(actor,{action:"disable"},run);
      const disabled=await paymentSettings(actor,run);
      assert.equal(disabled.enabled,false);
      assert.equal(disabled.cards.length,1);
      await manageCards(actor,{action:"remove",id:cardId},run);
      assert.equal((await paymentSettings(actor,run)).cards.length,0);
    }finally{
      for(const key of Object.keys(env)) if(before[key]===undefined) delete process.env[key];else process.env[key]=before[key];
    }
    await client.query("UPDATE click_renewals SET grace_until=due_at+interval '72 hours' WHERE workspace_id=$1",[workspaceId]);
    const recovery=new Date("2027-04-02T07:00:00Z");
    const grace=await workspaceEntitlements(db,workspaceId,recovery);
    assert.equal(grace.planCode,"starter");
    assert.equal(grace.periodStart,"2027-02-28T07:00:00.000Z");
    const recoveryOrder=await createSubscriptionCheckout(db,actor,{provider:"click",planVersionId,requestId:randomUUID()},recovery);
    assert.equal(recoveryOrder.delivery?.through,"2027-04-30T07:00:00.000Z");
    assert.equal((await workspaceEntitlements(db,workspaceId,new Date("2027-04-03T07:00:00Z"))).planCode,"free");
    await client.query("ROLLBACK TO SAVEPOINT renewal_cycle");
    const statement = {serviceId:"11",reference:"row-101",batchReference:"batch-7",documentId:"8001002",
      movement:"payout" as const,beneficiary:"juro" as const,counterpartyId:null,currency:"UZS" as const,
      gross:4_990_000,fee:74_850,net:4_915_150,occurredAt:"2027-02-21T10:00:00.000Z"};
    const reconcileAt = new Date("2027-02-25T00:00:00.000Z");
    assert.deepEqual(await recordClickSettlement({...statement,reference:"unmatched",documentId:"999"},userId,run,reconcileAt),
      {status:"review",reason:"unmatched_payment"});
    assert.deepEqual(await recordClickSettlement({...statement,reference:"wrong-fee",fee:74_851,net:4_915_149},userId,run,reconcileAt),
      {status:"review",reason:"commission_mismatch"});
    assert.equal((await client.query("SELECT 1 FROM ledger_transactions WHERE payment_id=$1 AND transaction_type='provider_settlement'",[paymentId])).rowCount,0);
    assert.deepEqual(await recordClickSettlement(statement,userId,run,reconcileAt),{status:"matched",paymentId});
    assert.deepEqual(await recordClickSettlement(statement,userId,run,reconcileAt),{status:"matched",paymentId});
    assert.deepEqual(await recordClickSettlement({...statement,reference:"duplicate"},userId,run,reconcileAt),
      {status:"review",reason:"share_already_matched"});
    assert.equal((await client.query("SELECT count(*)::int AS count FROM ledger_transactions WHERE payment_id=$1 AND transaction_type='provider_settlement'",[paymentId])).rows[0].count,1);
    const fiscalEnv = {CLICK_SERVICE_ID:"11",CLICK_MERCHANT_ID:"7",CLICK_MERCHANT_USER_ID:"9",CLICK_SHOP_SECRET:"test-only",
      CLICK_PRODUCTION_APPROVED:"true",CLICK_FISCAL_SUBMISSION_APPROVED:"true",CLICK_FISCAL_REFUND_LOOKUP_APPROVED:"true"};
    const priorSettings = Object.fromEntries(Object.keys(fiscalEnv).map(key => [key,process.env[key]]));
    Object.assign(process.env,fiscalEnv);
    try {
      const saleReceipt = {action:"fiscal_submit" as const,kind:"sale" as const,seller:"juro" as const,paymentId,
        documentId:"8001002",evidenceReference:"sale-101",
        items:[{seller:"juro" as const,name:"JURO Starter",classification:"00000000000000001",packageCode:"1",quantity:1,vatPercent:12}],
        tender:{received_card:4_990_000,received_cash:0,received_ecash:0}};
      let fiscalSubmissions=0;
      const submit = async (_credential:unknown,documentId:string,items:object[]) => {
        assert.equal(documentId,"8001002");
        assert.equal((items[0] as {Price:number}).Price,4_990_000);
        fiscalSubmissions++;
        return true;
      };
      assert.equal(await processClickFiscalDocument(saleReceipt,userId,run,async () => null,submit,async () => false),"pending");
      assert.equal(fiscalSubmissions,0);
      assert.equal(await processClickFiscalDocument(saleReceipt,userId,run,async () => null,submit,async () => true),"submitted");
      await assert.rejects(processClickFiscalDocument(saleReceipt,userId,run,async () => null,submit,async () => true),
        {code:"FISCAL_ALREADY_SUBMITTED"});
      assert.equal(fiscalSubmissions,1);
      assert.equal(await processClickFiscalDocument({action:"fiscal_lookup",kind:"sale",seller:"juro",paymentId,
        documentId:"8001002",evidenceReference:"sale-101"},userId,run,async () => "https://ofd.soliq.uz/receipt/test"),"available");
    } finally {
      for (const [key,val] of Object.entries(priorSettings)) {
        if (val === undefined) delete process.env[key];
        else process.env[key]=val;
      }
    }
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
    assert.deepEqual(await recordClickSettlement({...statement,reference:"refund-101",movement:"refund",fee:0,net:4_990_000},
      userId,run,reconcileAt),{status:"matched",paymentId});
    assert.equal((await workspaceEntitlements(db,workspaceId,new Date("2027-02-25T07:00:00.000Z"))).planCode,"starter");
    assert.equal((await workspaceEntitlements(db,workspaceId,new Date("2027-03-01T07:00:00.000Z"))).planCode,"free");
    const renewalDay = new Date("2027-02-25T07:00:00.000Z");
    const next = await createSubscriptionCheckout(db,actor,{requestId:randomUUID(),planVersionId,provider:"click"},renewalDay);
    assert.equal(next.delivery?.through,"2027-03-31T07:00:00.000Z");
    const topup = await createSubscriptionCheckout(db,actor,{requestId:randomUUID(),planVersionId,provider:"click",adjustment:"answers"},renewalDay);
    assert.equal(topup.order.totalAmountMinor,1_500_000);
    assert.equal(topup.delivery?.through,"2027-03-25T07:00:00.000Z");
    const url = await startClickSubscription({...actor,orderId:String(topup.order.id),returnUrl:"https://app.example.invalid/order"},
      {merchantId:"7",serviceId:"11"},renewalDay,run);
    const extra = {error:0 as const,reference:new URL(url).searchParams.get("transaction_param")!,amountMinor:1_500_000,
      transactionId:"6004003",paymentDocumentId:"8001003",providerError:0,prepareId:null};
    const prepared = await applyClickSubscriptionCallback("11",extra,"prepare",renewalDay,run);
    assert.equal(prepared.error,0);
    assert.ok("merchant_prepare_id" in prepared);
    assert.equal((await applyClickSubscriptionCallback("11",{...extra,prepareId:Number(prepared.merchant_prepare_id)},"complete",renewalDay,run)).error,0);
    assert.equal((await workspaceEntitlements(db,workspaceId,renewalDay)).limits.answers,200);
    const afterDowngrade = await workspaceEntitlements(db,workspaceId,new Date("2027-03-01T07:00:00.000Z"));
    assert.equal(afterDowngrade.planCode,"free");
    assert.equal(afterDowngrade.limits.answers,120);
    assert.equal((await workspaceEntitlements(db,workspaceId,new Date("2027-03-25T07:00:00.000Z"))).limits.answers,20);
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
    assert.equal(Number(evidence?.pages_used),0);

    const caseId = randomUUID();
    await client.query(`INSERT INTO cases(id,workspace_id,owner_user_id,account_type,locale,title,legal_area,status,current_revision,created_at,updated_at)
      VALUES($1,$2,$3,'individual','en','Client matter','contracts','open',1,$4,$4)`,[caseId,workspaceId,userId,at]);
    const lawyers = await Promise.all(["Original lawyer","Replacement lawyer"].map(async name => {
      const lawyerId = randomUUID();
      const profileId = randomUUID();
      await client.query(`INSERT INTO user_profiles(id,email,locale,account_type,created_at,updated_at)
        VALUES($1,$2,'en','lawyer',$3,$3)`,[lawyerId,lawyerId+"@example.invalid",at]);
      await client.query(`INSERT INTO lawyer_profiles(id,user_id,display_name,status,marketplace_status,created_at,updated_at)
        VALUES($1,$2,$3,'public_approved','public_approved',$4,$4)`,[profileId,lawyerId,name,at]);
      return {lawyerId,profileId};
    }));
    async function requestHandoff(profileId: string) {
      const id = randomUUID();
      await client.query(`INSERT INTO lawyer_requests(id,workspace_id,case_id,requester_user_id,lawyer_profile_id,status,anonymized_summary,requested_scope_json,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,'awaiting_user_consent','Summary','{"paidTransfer":"required"}',$6,$6)`,[id,workspaceId,caseId,userId,profileId,at]);
      await client.query(`INSERT INTO conflict_checks(id,lawyer_request_id,lawyer_profile_id,status,created_at)
        VALUES($1,$2,$3,'clear',$4)`,[randomUUID(),id,profileId,at]);
      return id;
    }
    const original = lawyers[0]!;
    const replacement = lawyers[1]!;
    const originalRequest = await requestHandoff(original.profileId);
    const replacementRequest = await requestHandoff(replacement.profileId);
    const handoff = await createSubscriptionCheckout(db,actor,{requestId:randomUUID(),planVersionId:originalRequest,provider:"click",
      handoff:{lawyerUserId:original.lawyerId,documentIds:[]}},renewalDay);
    const handoffUrl = await startClickSubscription({...actor,orderId:String(handoff.order.id),returnUrl:"https://app.example.invalid/order"},
      {merchantId:"7",serviceId:"11"},renewalDay,run);
    const handoffEvent = {...extra,reference:new URL(handoffUrl).searchParams.get("transaction_param")!,amountMinor:1_000_000,
      transactionId:"6004004",paymentDocumentId:"8001004"};
    const handoffPrepared = await applyClickSubscriptionCallback("11",handoffEvent,"prepare",renewalDay,run);
    assert.equal(handoffPrepared.error,0);
    assert.ok("merchant_prepare_id" in handoffPrepared);
    assert.equal((await applyClickSubscriptionCallback("11",{...handoffEvent,prepareId:Number(handoffPrepared.merchant_prepare_id)},"complete",renewalDay,run)).error,0);
    const handoffPaymentId = await db.prepare("SELECT payment_id FROM payment_attempts WHERE order_id=?")
      .bind(handoff.order.id).first<string>("payment_id");
    assert.ok(handoffPaymentId);
    await assert.rejects(withdrawClickHandoff(originalRequest,replacement.lawyerId,run),{code:"REQUEST_UNAVAILABLE"});
    await withdrawClickHandoff(originalRequest,original.lawyerId,run);
    const continuity = (await client.query("SELECT reason,status FROM click_lawyer_continuity WHERE payment_id=$1",[handoffPaymentId])).rows[0];
    assert.deepEqual(continuity,{reason:"lawyer_withdrew",status:"open"});
    await client.query("UPDATE lawyer_profiles SET marketplace_status='pending_review' WHERE id=$1",[original.profileId]);
    assert.equal((await client.query("SELECT count(*)::int AS count FROM click_lawyer_continuity WHERE payment_id=$1",[handoffPaymentId])).rows[0].count,1);
    const choice = {...actor,requestId:replacementRequest,paymentId:handoffPaymentId,documentIds:[]};
    await assert.rejects(acceptClickReassignment(choice,run),{code:"CONTINUITY_UNAVAILABLE"});

    await client.query("UPDATE lawyer_profiles SET marketplace_status='public_approved' WHERE id=$1",[original.profileId]);
    const serviceRequest = await requestHandoff(original.profileId);
    await client.query("UPDATE lawyer_requests SET status='service_proposal_proposed' WHERE id=$1",[serviceRequest]);
    await client.query(`INSERT INTO lawyer_access_grants(id,lawyer_request_id,case_id,lawyer_user_id,granted_by_user_id,created_at)
      VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),serviceRequest,caseId,original.lawyerId,userId,at]);
    const proposalId = randomUUID();
    await client.query(`INSERT INTO legal_service_proposals(id,external_id,lawyer_request_id,case_id,workspace_id,client_user_id,lawyer_profile_id,lawyer_user_id,
      version,status,title_ru,title_uz,title_en,scope_ru,scope_uz,scope_en,duration_description,lawyer_base_amount_minor,currency,created_at,updated_at)
      VALUES($1,$1,$2,$3,$4,$5,$6,$7,1,'ACCEPTED','Проверка','Tekshiruv','Review','Объём работ','Ish hajmi','Scope','1 day',1000000,'UZS',$8,$8)`,
    [proposalId,serviceRequest,caseId,workspaceId,userId,original.profileId,original.lawyerId,at]);
    await client.query(`INSERT INTO proposal_acceptances(id,proposal_id,client_user_id,workspace_id,agreement_version,agreement_sha256,consent_scope_json,accepted_at,created_at)
      VALUES($1,$2,$3,$4,'1',$5,'{}',$6,$6)`,[randomUUID(),proposalId,userId,workspaceId,"d".repeat(64),at]);
    const marketPolicy = (await client.query(`INSERT INTO pricing_policies(id,code,name,status,created_at,updated_at)
      VALUES($1,'marketplace_service_standard','Marketplace','approved',$2,$2) ON CONFLICT(code) DO UPDATE SET status='approved' RETURNING id`,
    [randomUUID(),at])).rows[0].id;
    await client.query(`INSERT INTO pricing_policy_versions(id,policy_id,version,currency,provider_commission_rate_basis_points,vat_rate_basis_points,
      provider_fee_bearer,basis,effective_from,approval_status,approved_by_user_id,approved_at,created_by_user_id,created_at,marketplace_commission_rate_basis_points)
      VALUES($1,$2,100000,'UZS',150,1200,'PLATFORM_ABSORBS','test',$3,'approved',$4,$3,$4,$3,1000)`,[randomUUID(),marketPolicy,at,userId]);
    await client.query(`INSERT INTO tax_profiles(id,subject_type,subject_id,service_type,payer_status,tax_model,vat_rate_basis_points,
      effective_from,approval_status,approved_by_user_id,approved_at,version,created_at,updated_at)
      VALUES($1,'PLATFORM','JURO','MARKETPLACE_SERVICE','VAT_PAYER','VAT_ON_PLATFORM_REVENUE_ONLY',1200,$3,'approved',$4,$3,100000,$3,$3),
      ($2,'LAWYER',$5,'LEGAL_SERVICE','VAT_PAYER','VAT_ON_GROSS',1200,$3,'approved',$4,$3,100000,$3,$3)`,
    [randomUUID(),randomUUID(),at,userId,original.profileId]);
    await client.query("INSERT INTO click_marketplace_payees(lawyer_profile_id,counterparty_id,enabled) VALUES($1,19,true)",[original.profileId]);
    const splitQuote = await createMarketplaceServiceCheckout(db,actor,{proposalId,requestId:randomUUID(),juroCounterpartyId:20},renewalDay);
    const splitUrl = await startClickSubscription({...actor,orderId:String(splitQuote.order.id),returnUrl:"https://app.example.invalid/order",split:true},
      {merchantId:"7",serviceId:"12"},renewalDay,run);
    const splitEvent = {...extra,reference:new URL(splitUrl).searchParams.get("transaction_param")!,amountMinor:1_232_000,
      transactionId:"6004005",paymentDocumentId:"8001005"};
    await client.query("UPDATE click_marketplace_payees SET enabled=false WHERE lawyer_profile_id=$1",[original.profileId]);
    assert.equal((await applyClickSubscriptionCallback("12",splitEvent,"prepare",renewalDay,run,true)).error,-9);
    await client.query("UPDATE click_marketplace_payees SET enabled=true WHERE lawyer_profile_id=$1",[original.profileId]);
    const splitPrepared = await applyClickSubscriptionCallback("12",splitEvent,"prepare",renewalDay,run,true);
    assert.ok("merchant_prepare_id" in splitPrepared);
    assert.deepEqual("split" in splitPrepared && splitPrepared.split,[{cntrg_id:19,amount:11200},{cntrg_id:20,amount:1120}]);
    assert.equal((await applyClickSubscriptionCallback("12",{...splitEvent,prepareId:Number(splitPrepared.merchant_prepare_id)},
      "complete",renewalDay,run,true)).error,0);
    const splitPaymentId = await db.prepare("SELECT payment_id FROM payment_attempts WHERE order_id=?")
      .bind(splitQuote.order.id).first<string>("payment_id");
    assert.ok(splitPaymentId);
    const lawyerPayout = {...statement,documentId:"8001005",serviceId:"12",reference:"split-lawyer",beneficiary:"lawyer" as const,
      counterpartyId:19,gross:1_120_000,fee:0,net:1_120_000,occurredAt:"2027-02-25T09:00:00.000Z"};
    const afterPayout = new Date("2027-02-25T10:00:00.000Z");
    assert.deepEqual(await recordClickSettlement({...lawyerPayout,reference:"split-mismatch",fee:100,net:1_119_900},userId,run,afterPayout),
      {status:"review",reason:"lawyer_net_differs_from_agreement"});
    assert.deepEqual(await recordClickSettlement(lawyerPayout,userId,run,afterPayout),{status:"matched",paymentId:splitPaymentId});
    assert.deepEqual((await client.query("SELECT status,amount_minor FROM lawyer_payables WHERE order_id=$1",[splitQuote.order.id])).rows[0],
      {status:"PAID",amount_minor:1_120_000});
    await client.query("UPDATE lawyer_profiles SET marketplace_status='pending_review' WHERE id=$1",[original.profileId]);
    assert.deepEqual((await client.query("SELECT reason,status FROM click_lawyer_continuity WHERE payment_id=$1",[splitPaymentId])).rows[0],
      {reason:"verification_changed",status:"open"});
    const continuityTicket = await contactClickContinuityClient(handoffPaymentId,userId,"You may choose another lawyer or ask for a refund.",run);
    assert.equal(await contactClickContinuityClient(handoffPaymentId,userId,"Duplicate contact",run),continuityTicket);
    await assert.rejects(acceptClickReassignment({...choice,documentIds:[randomUUID()]},run),{code:"CONTINUITY_UNAVAILABLE"});
    const newGrant = await acceptClickReassignment(choice,run);
    assert.equal(await acceptClickReassignment(choice,run),newGrant);
    assert.equal((await client.query("SELECT lawyer_user_id FROM lawyer_access_grants WHERE id=$1 AND revoked_at IS NULL",[newGrant])).rows[0].lawyer_user_id,replacement.lawyerId);
    const documentId = randomUUID();
    const templateId = randomUUID();
    await client.query("INSERT INTO document_templates(id,key,category,active,created_at,updated_at) VALUES($1,$1,'contracts',1,$2,$2)",[templateId,at]);
    await client.query(`INSERT INTO documents(id,owner_user_id,template_id,language,participant_mode,title,category,status,created_at,updated_at,case_id,workspace_id)
      VALUES($1,$2,$3,'en','individual','Extra material','contracts','draft',$4,$4,$5,$6)`,[documentId,userId,templateId,at,caseId,workspaceId]);
    const access = {caseId,workspaceId,ownerUserId:userId,lawyerUserId:replacement.lawyerId,documentId};
    assert.equal(await hasActiveLawyerDocumentGrant(db,access),false);
    await client.query(`INSERT INTO lawyer_document_requests(id,lawyer_request_id,workspace_id,case_id,lawyer_user_id,client_user_id,title,description,status,provided_document_id,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,'Extra document','For this matter','provided',$7,$8,$8)`,
    [randomUUID(),replacementRequest,workspaceId,caseId,replacement.lawyerId,userId,documentId,at]);
    assert.equal(await hasActiveLawyerDocumentGrant(db,access),true);
    await requestClickRefund({...message,paymentId:handoffPaymentId,ticketId:continuityTicket},run);
    assert.equal(await decideClickRefund({...review,paymentId:handoffPaymentId},run,async () => true,merchant),"refunded");
    assert.ok((await client.query("SELECT revoked_at FROM lawyer_access_grants WHERE id=$1",[newGrant])).rows[0].revoked_at);
    assert.equal(await hasActiveLawyerDocumentGrant(db,access),false);
    await assert.rejects(acceptClickReassignment(choice,run),{code:"CONTINUITY_UNAVAILABLE"});

    const terms = {action:"publish_subscription_terms" as const,acquiringRateBps:150,vatRateBps:1200,evidenceReference:"approved-test"};
    await publishClickSubscriptionTerms(terms,userId,run);
    await publishClickSubscriptionTerms(terms,userId,run);
    assert.equal((await client.query("SELECT count(*)::int AS count FROM pricing_policy_versions WHERE basis='approved-test'")).rows[0].count,1);
    const prices = (await client.query(`SELECT p.code,v.price_minor FROM subscription_plans p JOIN subscription_plan_versions v ON v.plan_id=p.id
      WHERE p.code IN ('starter','advanced','company') AND v.version=1 ORDER BY p.code`)).rows;
    assert.deepEqual(prices.map(price => price.code),["advanced","company","starter"]);
    assert.equal(prices[2].price_minor,4_990_000);
  });
});
