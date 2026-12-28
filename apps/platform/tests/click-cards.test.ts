import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {nextRenewalAction} from "../lib/billing/click-schedule";
import { sealCard, readCard, renewalConsent, cardCommand } from "../lib/billing/click-cards";
import { clickFiscalReceipt, clickStatusByMerchantReference } from "../lib/billing/click-merchant";
import { clickDecline, clickRecoveryStatuses } from "../lib/billing/click-outcomes";
import { validCardExpiry } from "../lib/billing/card-expiry";
import { subscriptionPeriod } from "../lib/billing/entitlements";

test("only configured definitive Merchant API declines can schedule a retry",()=>{
  const codes={CLICK_DECLINE_CODES:"-120, -121",CLICK_RETRYABLE_CODES:" -120 "};
  assert.equal(clickDecline(-120,codes),"retryable");
  assert.equal(clickDecline(-121,codes),"final");
  for(const code of [undefined,0,-999,NaN,1.5]) assert.equal(clickDecline(code,codes),null);
  for(const code of [0,-12,-16]) {
    assert.equal(clickDecline(code,{CLICK_DECLINE_CODES:String(code),CLICK_RETRYABLE_CODES:String(code)}),null);
  }
  for(const invalid of ["-121x","-120,","-120,-999"]) {
    assert.notEqual(clickDecline(-120,{...codes,CLICK_RETRYABLE_CODES:invalid}),"retryable");
  }
});

test("Merchant recovery requires verified, distinct integer outcomes",()=>{
  const codes={CLICK_STATUS_RECOVERY_APPROVED:"true",CLICK_STATUS_PAID:"31",CLICK_STATUS_CANCELLED:"-21",CLICK_STATUS_REFUNDED:"51"};
  assert.deepEqual(clickRecoveryStatuses("CLICK",codes),{paid:31,cancelled:-21,refunded:51});
  for (const changes of [{CLICK_STATUS_RECOVERY_APPROVED:"false"},{CLICK_STATUS_PAID:"abc"},{CLICK_STATUS_CANCELLED:"31"},
    {CLICK_STATUS_REFUNDED:"-21"},{CLICK_STATUS_PAID:"9007199254740995"}]) {
    assert.equal(clickRecoveryStatuses("CLICK",{...codes,...changes}),null);
  }
});

test("card expiry is checked and extra card fields are rejected",()=>{
  const card={action:"request",number:"0000000000001234",expiry:"1299"};
  assert.ok(cardCommand.safeParse(card).success);
  assert.equal(cardCommand.safeParse({...card,expiry:"0101"}).success,false);
  assert.equal(cardCommand.safeParse({...card,cvv:"123"}).success,false);
});

test("card expiry follows Tashkent time and SMS verification preserves six digits",()=>{
  assert.equal(validCardExpiry("0127",new Date("2027-01-31T18:59:59.999Z")),true);
  assert.equal(validCardExpiry("0127",new Date("2027-01-31T19:00:00.000Z")),false);
  const verify={action:"verify",id:crypto.randomUUID(),code:"000127"};
  assert.deepEqual(cardCommand.parse(verify),verify);
  for(const code of ["","1234","12345","1234567","12345678","12345x",123456])
    assert.equal(cardCommand.safeParse({...verify,code}).success,false);
});

test("a monthly authorization keeps the original Tashkent day through shorter months",()=>{
  for(const [anchor,february,march] of [
    ["2027-01-30T19:25:00.000Z","2027-02-27T19:25:00.000Z","2027-03-30T19:25:00.000Z"],
    ["2028-01-31T12:05:00.000Z","2028-02-29T12:05:00.000Z","2028-03-31T12:05:00.000Z"],
  ] as const){
    const first=subscriptionPeriod(new Date(anchor),anchor);
    assert.equal(first.periodEnd,february);
    const due_at=new Date(february);
    const schedule={due_at,grace_until:null,retry_at:null,last_mode:null,failed:false};
    assert.equal(nextRenewalAction(schedule,new Date(Date.parse(anchor)+600_000)),"wait");
    assert.equal(nextRenewalAction(schedule,new Date(due_at.getTime()-1)),"day");
    assert.equal(nextRenewalAction(schedule,due_at),"renew");
    assert.deepEqual(subscriptionPeriod(due_at,anchor),{periodStart:february,periodEnd:march});
  }
});

test("status lookup requires the original merchant reference and preserves long payment IDs", async t=>{
  const settings={CLICK_SERVICE_ID:"11",CLICK_MERCHANT_ID:"3",CLICK_SHOP_SECRET:"fixture",CLICK_MERCHANT_USER_ID:"5"};
  const before={...process.env};
  Object.assign(process.env,settings);
  t.after(()=>{for(const key of Object.keys(settings)) {
    if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];
  }});
  let reference:string|undefined;
  const documentId="9007199254740993123";
  const requests=t.mock.method(globalThis,"fetch",async(url:string,opts:RequestInit)=>{
    assert.equal(opts.cache,"no-store");
    if(url.includes("status_by_mti/")) return Response.json({error_code:0,payment_id:documentId,
      merchant_trans_id:reference,...(reference==="original"?{}:{payment_status:31})});
    assert.ok(url.endsWith("/status/11/"+documentId));
    return new Response(`{"error_code":0,"payment_id":${documentId},"payment_status":31}`);
  });
  const lookup=()=>clickStatusByMerchantReference("11","original","2026-12-28");
  assert.equal(await lookup(),null);
  reference="other";
  assert.equal(await lookup(),null);
  reference="original";
  assert.deepEqual(await lookup(),{documentId,status:31});
  assert.equal(requests.mock.callCount(),4);
});

test("a website status without a reference echo must match the original signed Prepare document", async t=>{
  const env={CLICK_SERVICE_ID:"117904",CLICK_MERCHANT_ID:"3",CLICK_MERCHANT_USER_ID:"5",CLICK_SHOP_SECRET:"fixture"};
  for(const [key,value] of Object.entries(env)){
    const prior=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(prior===undefined)delete process.env[key];else process.env[key]=prior;});
  }
  const result:Record<string,unknown>={error_code:0,payment_id:"3456789",payment_status:2};
  const lookup=(documentId?:string)=>clickStatusByMerchantReference("117904","original","2026-12-28",documentId);
  t.mock.method(globalThis,"fetch",async (url:string,opts:RequestInit)=>{
    assert.equal(opts.method,"GET");
    assert.equal(url,"https://api.click.uz/v2/merchant/payment/status_by_mti/117904/original/2026-12-28");
    return Response.json(result);
  });
  assert.equal(await lookup(),null);
  assert.equal(await lookup("3456788"),null);
  result.payment_id=3456789;
  assert.deepEqual(await lookup("3456789"),{documentId:"3456789",status:2});
  result.payment_status=-100;
  assert.deepEqual(await lookup("3456789"),{documentId:"3456789",status:-100});
  for(const value of [null,"","changed",42]){
    result.merchant_trans_id=value;
    assert.equal(await lookup("3456789"),null);
  }
  result.merchant_trans_id="original";
  assert.equal(await lookup("1111"),null);
  result.error_code=-12;
  assert.equal(await lookup("3456789"),null);
});

test("fiscal lookup checks the document and allows only Soliq receipt redirects",async t=>{
  const creds={merchantId:"3",serviceId:"117904",userId:"5",secret:"fixture"};
  const valid={paymentId:123,qrCodeURL:"https://ofd.soliq.uz/receipt/example"};
  let reply:Record<string,unknown>=valid;
  t.mock.method(globalThis,"fetch",async (url:string,opts:RequestInit)=>{
    assert.equal(url,"https://api.click.uz/v2/merchant/payment/ofd_data/117904/123");
    assert.equal(opts.method,"GET");
    assert.equal(opts.redirect,"error");
    return Response.json(reply);
  });
  assert.equal(await clickFiscalReceipt(creds,"123"),valid.qrCodeURL);
  for(const patch of [{paymentId:456},{error_code:-12},{qrCodeURL:[valid.qrCodeURL]},{qrCodeURL:"https://ofd.soliq.uz.example.com/"},
    {qrCodeURL:"https://invalid@ofd.soliq.uz/"},{qrCodeURL:"http://ofd.soliq.uz/"}]){
    reply={...valid,...patch};
    assert.equal(await clickFiscalReceipt(creds,"123"),null);
  }
});

test("a failed March renewal has one retry, an uncertain renewal has none",()=>{
  const schedule={due_at:new Date("2027-03-10T07:00:00Z"),grace_until:null,retry_at:null,last_mode:null,failed:false};
  const at=(day:number)=>new Date(Date.UTC(2027,2,day,7));
  assert.equal(nextRenewalAction(schedule,at(7)),"three_days");
  assert.equal(nextRenewalAction(schedule,at(9)),"day");
  assert.equal(nextRenewalAction(schedule,at(10)),"renew");
  const pending={...schedule,last_mode:"renew",grace_until:at(13)};
  assert.equal(nextRenewalAction(pending,at(12)),"pending");
  assert.equal(nextRenewalAction({...pending,retry_at:at(12)},at(12)),"pending");
  const declined={...pending,failed:true,retry_at:at(12)};
  assert.equal(nextRenewalAction(declined,at(11)),"declined");
  assert.equal(nextRenewalAction(declined,at(12)),"retry");
  assert.equal(nextRenewalAction({...declined,last_mode:"retry"},at(12)),"declined");
  assert.equal(nextRenewalAction(declined,at(13)),"expired");
});

test("card references remain bound to their payer, workspace and service", () => {
  process.env.CLICK_CARD_KEY = randomBytes(32).toString("base64");
  try {
    const context = ["workspace","owner","service","card"];
    const sealed = sealCard("test-token",context);
    assert.equal(sealed.includes("test-token"),false);
    assert.equal(readCard(sealed,context),"test-token");
    for (const i of context.keys()) assert.throws(()=>readCard(sealed,context.map((value,j)=>i===j?"other":value)));
  } finally { delete process.env.CLICK_CARD_KEY; }
});

test("saving a card is distinct from agreeing to future charges",()=>{
  const charge = {accepted:true,amountMinor:4990000,plan:"starter",terms:renewalConsent};
  const command = {action:"enable",id:crypto.randomUUID(),consent:charge};
  assert.ok(cardCommand.safeParse(command).success);
  assert.equal(cardCommand.safeParse({...command,consent:{...charge,accepted:false}}).success,false);
  assert.equal(cardCommand.safeParse({...command,consent:{...charge,terms:"old"}}).success,false);
  assert.equal(cardCommand.safeParse({action:"verify",id:command.id,code:"000123",cardNumber:"disallowed"}).success,false);
});
