import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "https://billing.invalid";
const invoice = "JURO-2026-123456ABCDEF";
const paymentId = "3efbdeba-43e6-4c99-997e-1deb65c409f8";
const date = "2026-12-28T12:11:35Z";
const due = "2027-01-28T12:11:35Z";
const titles = { titleRu:"Стартовый", titleUz:"Boshlang‘ich", titleEn:"Starter" };
let browser, styles;
const bundles = new Map();

before(async () => {
  const files = ["node_modules/tailwindcss/preflight.css", "app/globals.css", "app/_platform/platform-shell.css",
    "app/_platform/workspace-title.css", "app/_components/select.css"];
  styles = (await Promise.all(files.map(file=>readFile(root+file,"utf8")))).join("\n").replaceAll(/@import[^;]+;/g,"");
  browser = await chromium.launch();
});
after(async () => {await browser?.close();});

// Build each entry separately. A direct return from CLICK has no billing or checkout styles loaded.
async function bundle(page) {
  if (bundles.has(page)) return bundles.get(page);
  const component = page==="order"?"OrderPaymentClient":page==="billing"?"BillingClient":"CheckoutClient";
  const result = await build({
    stdin:{resolveDir:root,loader:"tsx",contents:
      'import {createRoot} from "react-dom/client"; import {'+component+' as View} from "./app/_platform/'+component+'";'+
      'import {PlatformRouteProvider} from "./app/_platform/PlatformRouteContext";'+
      (page==="billing"?'import "./app/_platform/billing.css";':'')+
      'const locale=document.documentElement.lang;'+
      'createRoot(document.querySelector("main")).render(<PlatformRouteProvider workspaceId="private-workspace" basePath={"/"+locale+"/individual"}>'+
      '<View locale={locale} workspaceId="private-workspace" accountType="individual" orderId="example"/></PlatformRouteProvider>);'},
    bundle:true, write:false, outdir:"out", jsx:"automatic", define:{"process.env.NODE_ENV":'"production"'},
    plugins:[{name:"test-routing",setup(build) {
      build.onResolve({filter:/^next\/(navigation|link)$/},args=>({path:args.path,namespace:"next"}));
      build.onLoad({filter:/.*/,namespace:"next"},args=>({
        resolveDir:root,loader:"tsx",contents:args.path.endsWith("link")
          ? 'export default function Link(props){return <a {...props}/>;}'
          : 'const navigate=target=>{window.destination=target};const router={push:navigate,replace:navigate};export const useRouter=()=>router;',
      }));
    }}],
  });
  const assets = {css:result.outputFiles.find(f=>f.path.endsWith(".css")).text,js:result.outputFiles.find(f=>f.path.endsWith(".js")).text};
  bundles.set(page,assets);
  return assets;
}

function order() {
  return {
    workspaceId:"private-workspace", availability:{clickAvailable:true},
    order:{id:"example",orderType:"SUBSCRIPTION",status:"ACTIVE",plan:"starter",provider:"click",providerStatus:"funded",
      totalAmountMinor:4990000,expiresAt:new Date(Date.now()+15*60000).toISOString()},
    delivery:{workspaceName:"Test workspace",paidThrough:due,through:due,paymentId,advanceReceipt:true},
    invoice:{invoiceNumber:invoice,status:"paid",paidAt:date}, items:[{itemType:"SUBSCRIPTION_PERIOD",...titles}],
    paymentAttempt:{internalStatus:"settled"},settings:{enabled:false,cards:[]},
  };
}

async function view(t,entry,data,{width=390,theme="light",locale="ru",post}={}) {
  const assets=await bundle(entry);
  const page=await browser.newPage({viewport:{width,height:844},reducedMotion:"reduce",colorScheme:theme});
  const errors=[];
  page.setDefaultTimeout(6000);
  page.on("pageerror",error=>errors.push(error.message));
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  await page.route("**/*",async route=>{
    const request=route.request();
    const url=new URL(request.url());
    if(url.origin!==origin) {errors.push("Unexpected external request");return route.abort();}
    if(url.pathname==="/") return route.fulfill({contentType:"text/html",body:
      '<!doctype html><html lang="'+locale+'" data-theme="'+theme+'"><meta name="viewport" content="width=device-width">'+
      '<style>'+styles+assets.css+'</style><div class="platform-shell" style="display:block;padding:12px"><main></main></div><script src="/app.js"></script></html>'});
    if(url.pathname==="/app.js") return route.fulfill({contentType:"text/javascript",body:assets.js});
    if(request.method()==="POST"){
      if(!post || request.headers()["x-juro-csrf"]!=="1") {errors.push("Unexpected write");return route.abort();}
      return post(route,url.pathname,request.postDataJSON());
    }
    if(url.pathname==="/api/checkout/example"||url.pathname==="/api/platform/billing") return route.fulfill({json:data});
    if(url.pathname==="/api/platform/support-tickets") return route.fulfill({json:{tickets:[]}});
    return route.abort();
  });
  await page.goto(origin);
  return page;
}

async function fits(page) {
  const clipped=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
    ".payment-entry,.payment-entry-actions,.payment-history,.payment-facts,.payment-next,.payment-invoice bdi,.pay-stack,.pay-panel,.pay-option,.pay-price"
  )].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName));
  assert.deepEqual(clipped,[]);
}

test("direct CLICK return lays out a receipt, separates values and distinguishes a full refund",async t=>{
  for(const [width,theme,locale] of [[1240,"dark","ru"],[320,"light","uz"],[390,"light","en"]]){
    const data=order();
    const page=await view(t,"order",data,{width,theme,locale});
    await page.locator('[data-state="paid"]').waitFor();
    assert.ok((await page.locator(".payment-paper").boundingBox()).width<=640);
    assert.equal(await page.locator(".payment-invoice bdi").textContent(),invoice);
    assert.equal(await page.locator('.payment-facts time').count(),2);
    assert.match(await page.locator(".payment-receipt").getAttribute("href"),/kind=advance/);
    assert.equal(await page.locator(".payment-facts > div").evaluateAll(rows=>rows.every(row=>{
      const [a,b]=Array.from(row.children,el=>el.getBoundingClientRect());
      return b.left>=a.right+4||b.top>=a.bottom+1;
    })),true);
    if(locale==="uz")assert.match(await page.locator(".payment-facts").innerText(),/dekabr/);
    await fits(page);
    data.order.providerStatus="refunded";
    data.delivery.refundedAt="2026-12-28T12:23:05Z";
    await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")));
    await page.locator('[data-state="refunded"]').waitFor();
    assert.equal(await page.locator('time[datetime="'+due+'"]').count(),0);
    assert.equal(await page.locator('time[datetime="'+data.delivery.refundedAt+'"]').count(),1);
    assert.equal(await page.locator('a[href*="kind=refund"]').count(),0);
    assert.equal(await page.locator('a[href*="checkout"],a[href*="my.click.uz"]').count(),0);
    await fits(page);
  }
});

function billingView(payments=[]) {
  return {workspace:{name:"Example",type:"individual",role:"owner"},members:[],entitlements:{
      planCode:"free",periodEnd:due,version:1,limits:{answers:20,drafts:1,pages:5,activeCases:2,storageBytes:100000000}},
    usage:{answers:1,drafts:0,pages:0,cases:0,bytes:0},paymentOptions:{},payments,templateCounts:{}};
}

test("history links to the right payment and never offers a second refund",async t=>{
  const payment={id:paymentId,status:"refunded",refundStatus:"refunded",amountMinor:4990000,orderId:"example",
    createdAt:date,refundedAt:date,invoiceNumber:invoice,clickPurchase:true,receiptType:"advance",...titles};
  const billing=billingView([payment]);
  for(const width of [320,1240]) {
    const page=await view(t,"billing",billing,{width,theme:"dark"});
    const entry=page.locator(".payment-entry");
    await entry.waitFor();
    assert.equal(await entry.evaluate(row=>getComputedStyle(row).display),"grid");
    assert.equal(await entry.locator(".payment-more").getAttribute("href"),"/ru/individual/orders/example/payment");
    assert.equal(await entry.locator(".payment-help").count(),0);
    assert.match(await entry.locator(".payment-tag").textContent(),/Возвращён/);
    assert.ok((await entry.locator(".payment-receipt").boundingBox()).height>=44);
    await fits(page);
  }
  payment.status="settled";
  payment.refundStatus=null;
  const page=await view(t,"billing",billing);
  await page.locator(".payment-help").click();
  const form=page.getByRole("dialog");
  assert.equal(await form.locator(".pay-main").isEnabled(),false);
  await form.locator("textarea").fill("A test refund request");
  assert.equal(await form.locator(".pay-main").isEnabled(),true);
  await page.keyboard.press("Escape");
  await form.waitFor({state:"hidden"});
});

test("a saved-card change requires fresh renewal consent and disabling renewal keeps paid access", async t=>{
  const data=billingView();
  data.entitlements.planCode="starter";
  data.paymentSettings={active:true,available:true,enrollment:true,plan:"starter",enabled:false,due,acceptance:false,
    cards:[{id:"first",label:"•••• 1111",preferred:true},{id:"second",label:"•••• 2222",preferred:false}]};
  const changes=[];
  const page=await view(t,"billing",data,{width:375,locale:"en",post:(route,path,body)=>{
    assert.equal(path,"/api/platform/billing/cards");
    changes.push(body);
    data.paymentSettings.enabled=body.action==="enable";
    data.paymentSettings.cardId=body.id;
    return route.fulfill({json:{}});
  }});
  const toggle=page.getByRole("switch");
  await toggle.click();
  const dialog=page.getByRole("dialog");
  const save=dialog.locator(".pay-main");
  const agree=dialog.getByRole("checkbox");
  await agree.check();
  await dialog.getByRole("combobox").click();
  await page.getByRole("option",{name:/2222/}).click();
  assert.equal(await agree.isChecked(),false);
  assert.equal(await save.isEnabled(),false);
  await agree.check();
  await save.click();
  await page.locator('[role="switch"][aria-checked="true"]').waitFor();
  assert.equal(changes[0].action,"enable");
  assert.equal(changes[0].id,"second");
  assert.equal(changes[0].consent.amountMinor,4990000);
  await toggle.click();
  assert.match(await dialog.innerText(),/paid access/);
  await save.click();
  await page.locator('[role="switch"][aria-checked="false"]').waitFor();
  assert.deepEqual(changes[1],{action:"disable"});
  await page.locator(".pay-remove").first().click();
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  assert.equal(changes.length,2);
});

function checkout() {
  const data=order();
  data.order.status="PRICED";
  data.paymentAttempt=null;
  data.settings={enabled:false,available:true,enrollment:true,canAdd:true,cards:[],acceptance:false};
  return data;
}

test("linking a card does not enroll or charge it, and changing methods clears consent",async t=>{
  const data=checkout();
  const writes=[];
  const page=await view(t,"checkout",data,{locale:"en",post:async (route,path,body)=>{
    if(path==="/api/platform/billing/cards"){
      writes.push(body.action);
      if(body.action==="verify"){
        data.settings.cards=[{id:"new-card",label:"•••• 1234",preferred:true}];
        data.settings.canAdd=false;
      }
      return route.fulfill({json:{id:"new-card"}});
    }
    assert.equal(path,"/api/checkout/example/confirm");
    writes.push(body);
    return route.fulfill({json:{redirectUrl:origin+"/en/individual/orders/example/payment"}});
  }});
  const main=page.locator(".pay-main");
  assert.equal(await page.getByRole("switch").getAttribute("aria-checked"),"true");
  await main.click();
  await page.locator('input[name="pan"]').fill("0000000000001234");
  await page.locator('input[name="expiry"]').fill("1230");
  assert.equal(await page.locator('input[name="expiry"]').inputValue(),"12/30");
  await main.click();
  await page.locator('input[name="otp"]').fill("000111");
  assert.equal(await page.locator('input[name="pan"]').count(),0);
  await main.click();
  await page.locator(".pay-agree").waitFor();
  assert.deepEqual(writes,["request","verify"]);
  assert.equal(await main.isEnabled(),false);
  const agree=page.getByRole("checkbox");
  await agree.check();
  assert.equal(await main.isEnabled(),true);
  await page.locator('input[value="click"]').check();
  assert.equal(await page.getByRole("switch").getAttribute("aria-checked"),"false");
  assert.equal(await agree.count(),0);
  await page.getByRole("switch").click();
  assert.equal(await agree.isChecked(),false);
  await agree.check();
  await fits(page);
  await main.click();
  await page.waitForFunction(()=>window.destination?.endsWith("/orders/example/payment"));
  assert.equal(writes.length,3);
  assert.equal(writes[2].renewalMode,"AUTO_RENEW");
  assert.equal(writes[2].cardId,"new-card");
  assert.equal(writes[2].consent.amountMinor,4990000);
  assert.equal(writes[2].consent.accepted,true);
});

for(const locale of ["ru","uz","en"]) test("advance renewal clearly states both real charges and requires fresh consent · "+locale,async t=>{
  const data=checkout();
  data.settings={...data.settings,acceptance:true,advance:true,optOut:true,canAdd:false,
    cards:[{id:"trial-card",label:"•••• 1234",preferred:true}]};
  const writes=[];
  const page=await view(t,"checkout",data,{locale,width:320,theme:"dark",post:async(route,path,body)=>{
    assert.equal(path,"/api/checkout/example/confirm");
    writes.push(body);
    return route.fulfill({json:{redirectUrl:origin+"/"+locale+"/individual/orders/example/payment"}});
  }});
  const toggle=page.getByRole("switch");
  const agree=page.getByRole("checkbox");
  const pay=page.locator(".pay-main");
  await agree.waitFor();
  assert.equal(await page.locator('input[value="click"]').count(),0);
  assert.equal(await agree.isChecked(),false);
  assert.equal(await pay.isEnabled(),false);
  assert.match((await page.locator(".pay-price").textContent()).replace(/\D/g,""),/4990099800/);
  assert.match(await page.locator(".pay-agree").textContent(),/10/);
  await fits(page);
  await agree.check();
  await toggle.click();
  assert.equal(await agree.count(),0);
  assert.doesNotMatch((await page.locator(".pay-price").textContent()).replace(/\D/g,""),/99800/);
  await toggle.click();
  assert.equal(await agree.isChecked(),false);
  assert.equal(await pay.isEnabled(),false);
  await agree.check();
  await pay.click();
  await page.waitForFunction(()=>window.destination?.endsWith("/orders/example/payment"));
  assert.equal(writes.length,1);
  assert.equal(writes[0].cardId,"trial-card");
  assert.deepEqual(writes[0].consent,{terms:"click-advance-once-10m-v1",amountMinor:4990000,accepted:true,plan:"starter"});
});

test("one-time checkout sends no card or consent and recovers from an interrupted response without replay",async t=>{
  const data=checkout();
  const writes=[];
  const page=await view(t,"checkout",data,{post:async(route,path,body)=>{
    assert.equal(path,"/api/checkout/example/confirm");
    writes.push(body);
    data.order.status="AWAITING_PAYMENT";
    data.paymentAttempt={internalStatus:"prepared"};
    return route.abort("failed");
  }});
  await page.locator('input[value="click"]').check();
  await page.locator(".pay-main").click();
  await page.waitForFunction(()=>window.destination?.endsWith("/orders/example/payment"));
  assert.equal(writes.length,1);
  assert.equal(writes[0].paymentMethod,"CLICK");
  assert.equal(writes[0].renewalMode,"ONE_TIME");
  assert.equal(writes[0].cardId,undefined);
  assert.equal(writes[0].consent,undefined);
});

test("only the current unexpired hosted link can open CLICK",async t=>{
  const data=checkout();
  data.order.status="AWAITING_PAYMENT";
  data.paymentAttempt={internalStatus:"client_action_required",checkoutUrl:"https://my.click.uz/services/pay?example"};
  const page=await view(t,"order",data,{width:360,locale:"en"});
  await page.locator('[data-state="hosted"]').waitFor();
  assert.equal(await page.locator(".payment-cta").getAttribute("href"),data.paymentAttempt.checkoutUrl);
  for(const [attempt,expected] of [["prepared","pending"],["client_action_required","expired"],["failed","failed"]]){
    data.order.expiresAt="2020-09-23T01:00:00Z";
    data.paymentAttempt.internalStatus=attempt;
    await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")));
    await page.locator('[data-state="'+expected+'"]').waitFor();
    assert.equal(await page.locator('a[href*="my.click.uz"]').count(),0);
    await fits(page);
  }
});
