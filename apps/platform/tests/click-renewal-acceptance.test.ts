import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PoolClient } from "pg";
import { createSubscriptionCheckout, readCheckoutOrder } from "../lib/billing/checkout-service";
import { cardPaymentsEnabled, manageCards, paymentSettings } from "../lib/billing/click-cards";
import { claimCharge, declinedCharge, scheduledEnabled } from "../lib/billing/click-charges";
import { advanceDelayMs, advanceRenewalConsent, renewalTerms } from "../lib/billing/click-consent";
import { payerClickReceipt, processClickFiscalDocument } from "../lib/billing/click-fiscal";
import { clickReversalCredentials } from "../lib/billing/click-merchant";
import { clickMonthlySummary, recordClickSettlement } from "../lib/billing/click-settlement";
import { recordConfirmedClickRefund, recordFinanceReturn, requestClickRefund } from "../lib/billing/click-refunds";
import { paymentHistoryStatement } from "../lib/billing/payment-history";
import { clickAcceptanceAvailable, clickCheckoutScope, clickSalesAvailable } from "../lib/billing/click-shop";
import { applyClickSubscriptionCallback, startClickSubscription } from "../lib/billing/click-subscriptions";
import { clickSubscriptionTermsSchema, clickSubscriptionTerms, publishClickSubscriptionTerms } from "../lib/billing/subscription-catalog";
import { withPostgresRollback } from "./helpers/postgres-rollback";

for (const [serviceId,advance] of [["11",false],["117904",false],["117904",true]] as const)
test(`private Starter enrollment allows one ${advance?"advance":"monthly"} renewal on service ${serviceId}`, async t => {
  const userId = randomUUID(), workspaceId = randomUUID();
  const actor = { userId, workspaceId };
  const credentials = { serviceId, merchantId: "7" };
  const settings = {
    CLICK_SERVICE_ID: serviceId, CLICK_MERCHANT_ID: "7", CLICK_MERCHANT_USER_ID: "9", CLICK_SHOP_SECRET: "fixture",
    CLICK_ACCEPTANCE_USER_ID: userId, CLICK_ACCEPTANCE_WORKSPACE_ID: workspaceId,
    CLICK_CARD_KEY: Buffer.alloc(32, 1).toString("base64"), CLICK_CARD_TOKEN_APPROVED: "true",
    CLICK_CARD_COLLECTION_APPROVED: "true", CLICK_RENEWAL_ENROLLMENT: "true", CLICK_RENEWAL_DISPATCH: "true",
    CLICK_CHECKOUT_ENABLED: "false", CLICK_PRODUCTION_APPROVED: "false", CLICK_RENEWAL_ACCEPTANCE: "false",
    CLICK_RETRYABLE_CODES: "-120",
    CLICK_ADVANCE_ACCEPTANCE_UNTIL: "",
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
    const publication = { action: "publish_subscription_terms", acquiringRateBps: 250, vatRateBps: 0 };
    assert.equal(clickSubscriptionTermsSchema.safeParse({ ...publication, vatRateBps: null }).success,false);
    assert.equal(clickSubscriptionTermsSchema.safeParse({ ...publication, evidenceReference: "<unsafe>" }).success,false);
    const preview = await clickSubscriptionTerms(run);
    assert.equal(preview.current, null);
    if (serviceId === "117904") {
      for (const change of [{acquiringRateBps:25},{vatRateBps:1200}]) {
        await assert.rejects(publishClickSubscriptionTerms(clickSubscriptionTermsSchema.parse({...publication,...change}),userId,run),
          {code:"CLICK_TERMS_MISMATCH"});
      }
    }
    assert.deepEqual(preview.prices.map(item => [item.code,item.gross_minor,item.fee_minor,item.net_minor]), [
      ["starter",4990000,124750,4865250],["advanced",7990000,199750,7790250],["company",15000000,375000,14625000],
      ["answers",1500000,37500,1462500],["drafts",2000000,50000,1950000],["pages",1500000,37500,1462500],
    ]);
    await publishClickSubscriptionTerms(clickSubscriptionTermsSchema.parse(publication),userId,run);
    await publishClickSubscriptionTerms(clickSubscriptionTermsSchema.parse({...publication,evidenceReference:"   "}),userId,run);
    const { current, matches } = await clickSubscriptionTerms(run);
    assert.equal(matches,true);
    assert.equal(current?.version,1);
    assert.equal(current?.payer_status,"NOT_VAT_PAYER");
    assert.equal(current?.vat_rate_basis_points,0);
    assert.equal(current?.provider_fee_bearer,"PLATFORM_ABSORBS");
    assert.equal(current?.provider_commission_rate_basis_points,250);
    assert.equal(current?.basis,"JURO Finance");
    assert.equal((await client.query("SELECT approved_by_user_id FROM tax_profiles WHERE subject_id='JURO' AND service_type='SUBSCRIPTION'")).rows[0].approved_by_user_id,userId);
    const planVersionId = (await client.query(`SELECT v.id FROM subscription_plan_versions v
      JOIN subscription_plans p ON p.id=v.plan_id WHERE p.code='starter' AND v.version=1`)).rows[0].id;
    const stamp=(offset:number)=>new Date(Date.now()+offset).toISOString().replace(/\.\d{3}Z$/,"Z");
    async function refund(paymentId:string) {
      await requestClickRefund({...actor,paymentId,subject:"Return test payment",message:"Full refund",severity:"normal"},run);
      await client.query("UPDATE click_refund_requests SET status='processing' WHERE payment_id=$1",[paymentId]);
      assert.equal(await recordConfirmedClickRefund({paymentId,reviewer:userId,reason:"Confirmed in rollback fixture"},run),"refunded");
    }
    if(advance){
      const now=new Date();
      const hosted=await createSubscriptionCheckout(db,actor,{requestId:randomUUID(),planVersionId,provider:"click",acceptance:true},now);
      const link=await startClickSubscription({...actor,orderId:String(hosted.order.id),returnUrl:""},credentials,now,run);
      const reference=new URL(link).searchParams.get("transaction_param")!;
      const event={error:0 as const,reference,amountMinor:4990000,providerError:0,prepareId:null,transactionId:"331",paymentDocumentId:"881"};
      const prepared=await applyClickSubscriptionCallback(serviceId,event,"fixture",now,run);
      assert.ok("merchant_prepare_id" in prepared);
      assert.equal((await applyClickSubscriptionCallback(serviceId,{...event,prepareId:Number(prepared.merchant_prepare_id)},"fixture",now,run)).error,0);
      process.env.CLICK_ADVANCE_ACCEPTANCE_UNTIL=stamp(3600000);
      assert.equal(await clickAcceptanceAvailable(client,actor,false),false);
      assert.equal(await clickAcceptanceAvailable(client,actor,true),false);
      const hostedPayment=(await client.query("SELECT payment_id FROM payment_attempts WHERE id=$1",[reference])).rows[0].payment_id;
      await refund(hostedPayment);
      assert.equal((await paymentSettings(actor,run)).checkoutAllowed,true);
      for(const until of ["","invalid",stamp(-1000),stamp(3600000*25),stamp(600000)]){
        process.env.CLICK_ADVANCE_ACCEPTANCE_UNTIL=until;
        if(until==="invalid") assert.equal(clickCheckoutScope(actor),null);
        assert.equal(await clickAcceptanceAvailable(client,actor,false),false);
      }
      process.env.CLICK_ADVANCE_ACCEPTANCE_UNTIL=stamp(3600000);
      assert.equal((await paymentSettings(actor,run)).advance,true);
      assert.equal(await clickAcceptanceAvailable(client,actor,false),true);
    }
    await assert.rejects(manageCards(actor, { action: "request", number: "0000000000000000", expiry: "1230" }, run),
      { code: "ORDER_NOT_CONFIRMABLE" });
    const token = await manageCards(actor, { action: "request", number: "0000000000001234", expiry: "1230" }, run);
    assert.ok("id" in token && typeof token.id === "string");
    const { id } = token;
    await manageCards(actor, { action: "verify", id, code: "000123" }, run);
    const consent = { plan: "starter", accepted: true, amountMinor: 4990000, terms: renewalTerms(true,advance) } as const;
    let now = new Date();
    for (const mode of ["enroll", "renew"] as const) {
      const row = (await client.query("SELECT * FROM click_renewals WHERE workspace_id=$1", [workspaceId])).rows[0];
      if (mode === "renew") {
        now = row.due_at;
        if(!advance) await client.query("UPDATE click_renewals SET grace_until=due_at+interval '72 hours' WHERE workspace_id=$1", [workspaceId]);
      }
      const quote = await createSubscriptionCheckout(db, actor, { requestId: randomUUID(), planVersionId,
        provider: "click", acceptance: true }, now);
      const orderId = String(quote.order.id);
      const price = (await client.query(`SELECT provider_commission_amount_minor,expected_provider_settlement_minor,
        juro_vat_amount_minor FROM pricing_snapshots WHERE order_id=$1`, [orderId])).rows[0];
      assert.deepEqual(price, { provider_commission_amount_minor: 124750, expected_provider_settlement_minor: 4865250, juro_vat_amount_minor: 0 });
      const input = { ...actor, orderId, returnUrl: "", card: { id, mode, revision: row?.revision, ...consent } };
      if(advance){
        await assert.rejects(startClickSubscription({...actor,orderId,returnUrl:""},credentials,now,run));
        await client.query("SAVEPOINT rejected");
        if(mode==="enroll"){
          await assert.rejects(startClickSubscription({...input,card:{...input.card,terms:renewalTerms(true)}},credentials,now,run));
        }else{
          assert.equal(row.due_at.getTime()-row.authorized_at.getTime(),advanceDelayMs);
          await assert.rejects(startClickSubscription(input,credentials,new Date(now.getTime()-1),run));
        }
        await client.query("ROLLBACK TO SAVEPOINT rejected");
      }
      const reference = await startClickSubscription(input, credentials, now, run);
      assert.ok(reference);
      process.env.CLICK_RENEWAL_ACCEPTANCE = "false";
      await assert.rejects(claimCharge(client, actor, reference), { code: "ORDER_NOT_CONFIRMABLE" });
      process.env.CLICK_RENEWAL_ACCEPTANCE = "true";
      if(advance && mode==="renew"){
        await assert.rejects(claimCharge(client,actor,reference,new Date(now.getTime()-1)));
        await assert.rejects(claimCharge(client,actor,reference,new Date(now.getTime()+120000)));
        await client.query("SAVEPOINT withdrawn");
        await manageCards(actor,{action:"disable"},run);
        await assert.rejects(claimCharge(client,actor,reference,now));
        await client.query("ROLLBACK TO SAVEPOINT withdrawn");
        await manageCards(actor,{action:"remove",id},run);
        assert.equal(await claimCharge(client,actor,reference,now),null);
        await client.query("ROLLBACK TO SAVEPOINT withdrawn");
      }
      assert.equal((await claimCharge(client, actor, reference,now))?.amount, 49900);
      assert.equal(await claimCharge(client, actor, reference), null);
      assert.equal(await clickAcceptanceAvailable(client, actor, mode === "renew"), false);
      if (mode === "renew") {
        await client.query("SAVEPOINT decline");
        await declinedCharge(client, reference, true, now);
        const stopped = await paymentSettings(actor, run);
        assert.equal(stopped.enabled, false);
        assert.equal(stopped.retry, undefined);
        await client.query("ROLLBACK TO SAVEPOINT decline");
      }
      const event = { error: 0 as const, reference, amountMinor: 4990000, providerError: 0, prepareId: null,
        transactionId: mode === "enroll" ? "111" : "222", paymentDocumentId: mode === "enroll" ? "333" : "444" };
      const callback = (prepareId: number | null) => applyClickSubscriptionCallback(serviceId, { ...event, prepareId },
        "fixture", now, run, false, { enforceAvailability: true });
      const prepared = await callback(null);
      assert.equal(prepared.error, 0);
      assert.ok("merchant_prepare_id" in prepared);
      const prepareId = Number(prepared.merchant_prepare_id);
      assert.equal((await callback(prepareId)).error, 0);
      assert.equal((await callback(prepareId)).error, -4);
      assert.equal((await paymentSettings(actor, run)).enabled, mode === "enroll");
      if(advance){
        const settings=await paymentSettings(actor,run);
        assert.equal(settings.enrollment,false);
        assert.equal(settings.checkoutAllowed,false);
        if(mode==="enroll"){
          assert.equal(settings.scheduled,new Date(now.getTime()+advanceDelayMs).toISOString());
          assert.ok(Date.parse(settings.due!)>Date.parse(settings.scheduled!));
          const saved=await client.query("SELECT version FROM consents WHERE id=$1",[reference]);
          assert.equal(saved.rows[0].version,advanceRenewalConsent);
        }else{
          const months=(await client.query("SELECT * FROM paid_subscription_months WHERE workspace_id=$1 AND refunded_at IS NULL ORDER BY starts_at",[workspaceId])).rows;
          assert.equal(months.length,2);
          assert.equal(months[1].starts_at.getTime(),months[0].ends_at.getTime());
          assert.ok(months[1].starts_at>now);
          await refund(months[1].payment_id);
          await refund(months[0].payment_id);
        }
        continue;
      }
      if (mode === "enroll") {
        const { payment_id: paymentId, ends_at: end } = (await client.query(
          "SELECT payment_id,ends_at FROM paid_subscription_months WHERE workspace_id=$1", [workspaceId])).rows[0];
        assert.equal(clickReversalCredentials(serviceId), null);
        const receipt = { paymentId, documentId: event.paymentDocumentId, kind: "sale", seller: "juro", evidenceReference: "test-sale" } as const;
        const qr="https://ofd.soliq.uz/receipt/example";
        const lookup=t.mock.fn(async (_:unknown,id:string)=>id===event.paymentDocumentId?qr:null);
        assert.equal(await payerClickReceipt(db,randomUUID(),paymentId,"advance","juro",lookup),null);
        assert.equal(await payerClickReceipt(db,userId,paymentId,"advance","combined",lookup),null);
        assert.equal(await payerClickReceipt(db,userId,paymentId,"refund","juro",lookup),null);
        assert.equal(lookup.mock.callCount(),0);
        if (serviceId === "117904") {
          const history=(payer=userId,workspace=workspaceId)=>paymentHistoryStatement(db,{id:workspace,role:"owner"},payer).first();
          const purchase=await history();
          assert.equal(purchase?.id,paymentId);
          assert.equal(purchase?.orderId,orderId);
          assert.equal(purchase?.invoiceNumber,quote.invoice?.invoiceNumber);
          assert.equal(purchase?.titleRu,quote.items[0]?.titleRu);
          assert.equal(purchase?.titleUz,quote.items[0]?.titleUz);
          assert.equal(purchase?.titleEn,quote.items[0]?.titleEn);
          assert.equal(purchase?.receiptType,"advance");
          assert.equal(purchase?.status,"settled");
          assert.equal(purchase?.partialRefundMinor,0);
          const ownerView=await history(randomUUID());
          assert.equal(ownerView?.orderId,null);
          assert.equal(ownerView?.invoiceNumber,null);
          assert.equal(ownerView?.receiptType,null);
          assert.equal(ownerView?.clickPurchase,false);
          assert.equal(await history(userId,randomUUID()),null);
          assert.equal(await paymentHistoryStatement(db,{id:workspaceId,role:"member"},userId).first(),null);
          assert.equal(await payerClickReceipt(db,userId,paymentId,"sale","juro",lookup),null);
          assert.deepEqual(await payerClickReceipt(db,userId,paymentId,"advance","juro",lookup),{url:qr});
          assert.equal(lookup.mock.callCount(),1);
          assert.deepEqual(await payerClickReceipt(db,userId,paymentId,"advance","juro",async()=>null),{url:null});
          assert.deepEqual(await payerClickReceipt(db,userId,paymentId,"advance","juro",async()=>{throw Error();}),{url:null});
          await client.query("SAVEPOINT finance");
          const statement={serviceId,reference:"monthly-payout",batchReference:"batch",documentId:event.paymentDocumentId,
            movement:"payout" as const,beneficiary:"juro" as const,counterpartyId:null,currency:"UZS" as const,
            gross:4990000,fee:124750,net:4865250,occurredAt:now.toISOString()};
          const before=(await clickMonthlySummary(run))[0];
          assert.equal(Number(before.expected_fee_minor),124750);
          assert.equal(before.fee_minor,null);
          assert.deepEqual(await recordClickSettlement(statement,userId,run,now),{status:"matched",paymentId});
          assert.deepEqual(await recordClickSettlement(statement,userId,run,now),{status:"matched",paymentId});
          await requestClickRefund({...actor,paymentId,subject:"Test return",message:"Test only",severity:"normal"},run);
          await recordFinanceReturn({paymentId,reviewer:userId,receipt:"https://ofd.soliq.uz/receipt/example",
            amountMinor:100000,evidence:"partial",reason:"Test only"},run);
          assert.equal((await history())?.partialRefundMinor,100000);
          assert.equal((await history(randomUUID()))?.partialRefundMinor,0);
          assert.equal((await readCheckoutOrder(db,actor,orderId))?.delivery?.partialRefundMinor,100000);
          const monthly=(await clickMonthlySummary(run))[0];
          assert.equal(Number(monthly.advance_minor),4990000);
          assert.equal(Number(monthly.returned_minor),100000);
          assert.equal(Number(monthly.fee_minor),124750);
          assert.equal(Number(monthly.bank_minor),4865250);
          const ledger=(await client.query(`SELECT a.code,sum(e.amount_minor)::int AS amount FROM ledger_entries e
            JOIN ledger_accounts a ON a.id=e.account_id JOIN ledger_transactions t ON t.id=e.transaction_id
            WHERE t.payment_id=$1 AND t.status='posted' AND a.code IN ('VAT_PAYABLE','CLICK_COMMISSION_EXPENSE','CLICK_BANK')
            GROUP BY a.code ORDER BY a.code`,[paymentId])).rows;
          assert.deepEqual(ledger,[{code:"CLICK_BANK",amount:4865250},{code:"CLICK_COMMISSION_EXPENSE",amount:124750}]);
          await client.query("ROLLBACK TO SAVEPOINT finance");
          await requestClickRefund({...actor,paymentId,subject:"Full return",message:"Return the full amount",severity:"normal"},run);
          await client.query("UPDATE click_refund_requests SET status='processing' WHERE payment_id=$1",[paymentId]);
          const fullReturn={paymentId,reviewer:userId,reason:"Confirmed in rollback fixture"};
          assert.equal(await recordConfirmedClickRefund(fullReturn,run),"refunded");
          assert.equal(await recordConfirmedClickRefund(fullReturn,run),"refunded");
          const refunded=await history();
          assert.equal(refunded?.status,"refunded");
          assert.equal(refunded?.providerStatus,"refunded");
          assert.equal(refunded?.refundStatus,"refunded");
          assert.ok(refunded?.refundedAt);
          assert.equal(refunded?.receiptType,"advance");
          assert.equal(refunded?.fiscalReceipts,null);
          const delivery=(await readCheckoutOrder(db,actor,orderId))?.delivery;
          assert.equal(delivery?.paymentId,paymentId);
          assert.equal(delivery?.paidThrough,undefined);
          assert.ok(delivery?.refundedAt);
          assert.equal(delivery?.advanceReceipt,true);
          assert.equal(delivery?.refundReceiptAvailable,false);
          assert.equal((await paymentSettings(actor,run)).enabled,false);
          assert.deepEqual(await payerClickReceipt(db,userId,paymentId,"advance","juro",lookup),{url:qr});
          assert.equal(await payerClickReceipt(db,userId,paymentId,"refund","juro",lookup),null);
          assert.equal(await payerClickReceipt(db,randomUUID(),paymentId,"advance","juro",lookup),null);
          await client.query("ROLLBACK TO SAVEPOINT finance");
          assert.equal((await readCheckoutOrder(db,actor,orderId))?.delivery?.advanceReceipt,true);
          await assert.rejects(processClickFiscalDocument({...receipt,action:"fiscal_submit",items:[],
            tender:{received_card:4990000,received_cash:0,received_ecash:0}},userId,run), {code:"CLICK_ADVANCE_RECEIPT"});
          assert.equal((await client.query("SELECT 1 FROM click_fiscal_documents WHERE payment_id=$1",[paymentId])).rowCount,0);
        } else {
          assert.equal(await processClickFiscalDocument({...receipt,action:"fiscal_lookup"},userId,run,
            async () => "https://ofd.soliq.uz/receipt/example"), "available");
        }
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
