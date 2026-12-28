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

async function view(t,entry,data,{width=390,theme="light",locale="ru",post,checkoutData=data}={}) {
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
    if(url.pathname==="/api/checkout/example") return route.fulfill({json:checkoutData});
    if(url.pathname==="/api/platform/billing") return route.fulfill({json:data});
    if(url.pathname==="/api/platform/support-tickets") return route.fulfill({json:{tickets:[]}});
    return route.abort();
  });
  await page.goto(origin);
  return page;
}

async function fits(page) {
  const clipped=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
    ".payment-entry,.payment-entry-actions,.payment-history,.payment-facts,.payment-next,.payment-invoice bdi,.pay-stack,.pay-panel,.pay-option,.pay-price,"+
    ".pay-link-top,.pay-fields,.pay-field,.pay-digits,.pay-valid,.pay-link input,"+
    ".subscription-active-packs,.subscription-active-packs li,.subscription-active-packs time,"+
    ".subscription-extras,.subscription-extra-grid,.subscription-extra-grid dt,.subscription-extra-grid button"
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

test("Free owners can buy each clearly priced pack without a subscription or renewal",async t=>{
  for (const [kind,price,locale,width,theme,action,notice] of [
    ["answers",1500000,"ru",320,"dark",/Купить за 15\s?000/,/Тариф останется бесплатным/],
    ["drafts",2000000,"uz",414,"light",/20\s?000.*sotib olish/,/Tarif bepul qoladi/],
    ["pages",1500000,"en",1200,"dark",/Buy for 15,?000/,/stay on Free/],
  ]) {
    const data=billingView();
    data.clickExtrasAvailable=true;
    const pack=checkout();
    pack.items=[{itemType:kind,titleRu:"100 ответов ИИ",titleUz:"5 ta hujjat qoralamasi",titleEn:"50 analysis pages"}];
    Object.assign(pack.order,{plan:"free",totalAmountMinor:price});
    if(kind==="drafts") pack.settings.cards=[{id:"saved",label:"•••• 1234"}];
    const posts=[];
    const page=await view(t,"billing",data,{locale,width,theme,checkoutData:pack,post:async(route,path,body)=>{
      posts.push({path,body});
      if(path==="/api/checkout/create") return route.fulfill({json:pack});
      return route.fulfill({status:409,json:{code:"ORDER_NOT_CONFIRMABLE"}});
    }});
    const packs=page.locator(".subscription-extras");
    const button=packs.locator('[data-tone="'+kind+'"] button');
    await button.waitFor();
    assert.equal(await packs.getByRole("button").count(),3);
    assert.ok((await packs.boundingBox()).y < (await page.locator(".subscription-catalogue").boundingBox()).y);
    assert.match(await button.textContent(),action);
    assert.ok((await button.boundingBox()).height>=44);
    const lifetime=/один месяц с момента оплаты|to‘lovdan boshlab bir oy|one month from payment/i;
    assert.match(await packs.locator("#pack-terms").innerText(),lifetime);
    assert.equal(await packs.locator("#pack-terms time").count(),0);
    await fits(page);
    await button.focus();
    await page.keyboard.press("Enter");
    const modal=page.getByRole("dialog");
    await modal.locator(".pay-price").waitFor();
    assert.equal(posts.length,1);
    assert.equal(posts[0].path,"/api/checkout/create");
    assert.deepEqual(posts[0].body,{freeTopUp:kind,locale,workspaceId:"private-workspace",requestId:posts[0].body.requestId});
    assert.match(await modal.locator(".pay-price").textContent(),notice);
    assert.match(await modal.locator(".pay-price").textContent(),lifetime);
    assert.equal(await modal.locator(".pay-price time").getAttribute("datetime"),due);
    assert.equal(await modal.locator('input[type="checkbox"],[role="switch"]').count(),0);
    await fits(page);
    if (kind==="pages") {
      await page.keyboard.press("Escape");
      await modal.waitFor({state:"hidden"});
      assert.equal(posts.length,1);
      continue;
    }
    await modal.locator(".pay-main").click();
    await modal.getByRole("alert").waitFor();
    assert.equal(posts.length,2);
    assert.equal(posts[1].path,"/api/checkout/example/confirm");
    assert.equal(posts[1].body.renewalMode,"ONE_TIME");
    assert.equal(posts[1].body.paymentMethod,"CLICK");
    assert.equal(posts[1].body.consent,undefined);
    assert.equal(posts[1].body.cardId,kind==="drafts"?"saved":undefined);
  }
});

test("pack balances show each remaining amount and expiry independently of the plan reset",async t=>{
  for (const [locale,theme,width,heading] of [
    ["ru","dark",1440,"Активные пакеты"],["uz","light",320,"Faol paketlar"],["en","dark",390,"Active packs"],
  ]) {
    const data=billingView();
    data.entitlements.topUps=[
      {kind:"answers",units:100,remaining:72,expiresAt:"2027-01-08T05:30:00Z"},
      {kind:"drafts",units:5,remaining:3,expiresAt:"2027-01-12T11:45:00Z"},
      {kind:"answers",units:100,remaining:100,expiresAt:"2027-01-29T12:11:35Z"},
    ];
    const page=await view(t,"billing",data,{locale,theme,width});
    const section=page.getByRole("region",{name:heading});
    await section.waitFor();
    const rows=section.getByRole("listitem");
    assert.equal(await rows.count(),3);
    for(const [index,pack] of data.entitlements.topUps.entries()) {
      const row=rows.nth(index);
      assert.equal(await row.getAttribute("data-tone"),pack.kind);
      assert.ok((await row.innerText()).includes(String(pack.remaining)));
      assert.equal(await row.locator("time").getAttribute("datetime"),pack.expiresAt);
      assert.match(await row.locator("time").innerText(),/UTC\+5/);
    }
    await fits(page);
  }
});

test("pack availability explains restrictions and paid buyers use their plan version",async t=>{
  for (const [role,enabled,readOnly,reason] of [
    ["member",false,false,/workspace owner/],["owner",false,false,/unavailable/],["owner",true,true,/Renew your plan/],
  ]) {
    const data=billingView();
    data.workspace.role=role;
    data.clickExtrasAvailable=enabled;
    data.entitlements.readOnly=readOnly;
    if (readOnly) {
      data.workspace.type="business";
      data.entitlements.topUps=[{kind:"pages",units:50,remaining:17,expiresAt:due}];
    }
    const page=await view(t,"billing",data,{locale:"en",width:320});
    const panel=page.locator(".subscription-extras");
    await panel.waitFor();
    assert.equal(await panel.getByRole("button").count(),0);
    assert.match(await panel.innerText(),reason);
    if (readOnly) {
      const packs=page.getByRole("region",{name:"Your packs"});
      assert.match(await packs.innerText(),/Renew your plan to use the remaining units/);
      assert.match(await packs.innerText(),/17 of 50 left/);
    }
    await fits(page);
  }
  const data=billingView();
  data.clickExtrasAvailable=true;
  data.answerPackAvailable=false;
  const capped=await view(t,"billing",data,{locale:"en",width:320});
  await capped.locator(".subscription-extras").waitFor();
  assert.equal(await capped.locator(".subscription-extras button").count(),2);
  assert.match(await capped.locator(".subscription-extras [data-tone=answers]").innerText(),/exceed the monthly answer limit/);
  Object.assign(data,{clickExtrasAvailable:true,paymentSettings:{active:true,cards:[]},paymentOptions:{starter:"starter-id"}});
  data.entitlements.planCode="starter";
  const writes=[];
  const page=await view(t,"billing",data,{locale:"en",width:960,post:async(route,path,body)=>{
    writes.push({path,body});
    return route.fulfill({status:409,json:{error:"Please review the new allowance period."}});
  }});
  const panel=page.locator(".subscription-extras");
  const pack=panel.locator('[data-tone="pages"]');
  await pack.getByRole("button").click();
  await pack.getByRole("alert").waitFor();
  assert.equal(writes.length,1);
  assert.equal(writes[0].body.planVersionId,"starter-id");
  assert.equal(writes[0].body.adjustment,"pages");
  assert.equal(writes[0].body.freeTopUp,undefined);
  assert.equal(await panel.getByRole("alert").count(),1);
  assert.ok(await pack.getByRole("button").isEnabled());
});

test("the card number fits with all sixteen digits, even at enlarged text sizes",async t=>{
  for(const [width,theme,locale,zoom] of [[320,"light","uz",16],[375,"dark","ru",20],[390,"light","en",16],
    [512,"dark","ru",16],[768,"light","uz",24],[1280,"dark","ru",25]]){
    const page=await view(t,"checkout",checkout(),{width,theme,locale});
    await page.evaluate(size=>{document.documentElement.style.fontSize=size+"px";},zoom);
    await page.locator(".pay-main").click();
    const pan=page.locator('[name="pan"]');
    const expiry=page.locator('[name="expiry"]');
    await pan.waitFor();
    const available=await pan.evaluate(input=>{
      const text=document.createElement("span");
      const style=getComputedStyle(input);
      for(const key of ["font","fontVariantNumeric","letterSpacing","wordSpacing"]) text.style[key]=style[key];
      text.style.cssText+=";position:absolute;white-space:pre;visibility:hidden";
      text.textContent=input.placeholder;
      document.body.append(text);
      const free=input.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-text.getBoundingClientRect().width;
      text.remove();
      return free;
    });
    assert.ok(available>=2,`number needs ${2-available}px more space at ${width}px`);
    await pan.fill("0000000000001234");
    assert.equal(await pan.inputValue(),"0000 0000 0000 1234");
    await expiry.fill("12/2030");
    assert.equal(await expiry.inputValue(),"12/30");
    await fits(page);
    await page.close();
  }
});

test("card validation stays local and the user can edit a digit across a separator",async t=>{
  const page=await view(t,"checkout",checkout(),{locale:"en"});
  const main=page.locator(".pay-main");
  await main.click();
  const pan=page.locator('[name="pan"]');
  const expiry=page.locator('[name="expiry"]');
  await pan.fill("12345");
  await pan.evaluate(input=>input.setSelectionRange(5,5));
  await page.keyboard.press("Backspace");
  assert.equal(await pan.inputValue(),"1235");
  await expiry.fill("1300");
  await main.click();
  assert.equal(await pan.getAttribute("aria-invalid"),"true");
  assert.equal(await expiry.getAttribute("aria-invalid"),"true");
  assert.equal(await pan.evaluate(el=>el===document.activeElement),true);
  await pan.fill("0000000000001234");
  await expiry.fill("0100");
  await main.click();
  assert.equal(await expiry.evaluate(el=>el===document.activeElement),true);
  assert.equal(await pan.inputValue(),"0000 0000 0000 1234");
  await fits(page);
});

test("six separate SMS cells accept typing, correction, paste, autofill and an explicit retry",async t=>{
  const actions=[];
  const page=await view(t,"checkout",checkout(),{width:320,theme:"dark",locale:"en",post:(route,path,body)=>{
    assert.equal(path,"/api/platform/billing/cards");
    actions.push(body);
    if(body.action==="verify") return route.fulfill({status:409,json:{}});
    return route.fulfill({json:{id:"card-id"}});
  }});
  const main=page.locator(".pay-main");
  await main.click();
  await page.locator("[name=pan]").fill("0000000000001234");
  await page.locator("[name=expiry]").fill("1230");
  await main.click();
  const inputs=page.getByRole("group",{name:"SMS code"}).getByRole("textbox");
  const values=()=>inputs.evaluateAll(list=>list.map(input=>input.value));
  const focused=()=>inputs.evaluateAll(list=>list.indexOf(document.activeElement));
  await inputs.first().waitFor();
  assert.equal(await inputs.count(),6);
  assert.equal(await focused(),0);
  assert.equal(await inputs.last().getAttribute("aria-label"),"Digit 6 of 6");
  assert.equal(await inputs.first().getAttribute("autocomplete"),"one-time-code");
  assert.equal(await main.isDisabled(),true);
  await page.keyboard.type("00a12");
  assert.deepEqual(await values(),["0","0","1","2","",""]);
  assert.equal(await focused(),4);
  await page.keyboard.press("Backspace");
  assert.equal(await focused(),3);
  await page.keyboard.type("345");
  assert.deepEqual(await values(),[..."001345"]);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("0");
  assert.deepEqual(await values(),[..."001305"]);
  await page.keyboard.press("Home");
  assert.equal(await focused(),0);
  await page.keyboard.press("End");
  assert.equal(await focused(),5);
  await page.keyboard.press("Backspace");
  assert.equal(await main.isDisabled(),true);
  await inputs.nth(3).evaluate(input=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData("text/plain","000 123");
    input.dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true}));
  });
  assert.deepEqual(await values(),[..."000123"]);
  assert.equal(await main.isEnabled(),true);
  await fits(page);
  assert.deepEqual(actions,[{action:"request",number:"0000000000001234",expiry:"1230"}]);
  await main.click();
  await page.getByRole("alert").waitFor();
  assert.deepEqual(actions[1],{action:"verify",id:"card-id",code:"000123"});
  assert.equal(await main.isDisabled(),true);
  assert.equal(await focused(),0);
  assert.deepEqual(await values(),Array(6).fill(""));
  await inputs.first().fill("001122");
  assert.deepEqual(await values(),[..."001122"]);
  assert.equal(await page.getByRole("alert").count(),0);
  assert.equal(await main.isEnabled(),true);
  await page.getByRole("button",{name:"Edit card details"}).click();
  assert.equal(await page.locator("[name=pan]").inputValue(),"");
  assert.equal(actions.length,2);
});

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
  assert.equal(writes[2].consent.terms,"click-monthly-v1");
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

test("a pack receipt shows its own expiry and an expired quote points back to packs",async t=>{
  const data=order();
  Object.assign(data.order,{plan:"free",totalAmountMinor:1500000});
  data.items=[{itemType:"answers",titleEn:"100 AI answers"}];
  data.settings={enabled:true,scheduled:due,agreedAmount:4990000,cards:[]};
  const page=await view(t,"order",data,{locale:"en",width:320});
  await page.locator('[data-state="paid"]').waitFor();
  assert.match(await page.locator(".payment-facts").innerText(),/Pack expires/);
  assert.doesNotMatch(await page.locator(".payment-facts").innerText(),/renewal|next payment|paid through/i);
  await fits(page);
  const quote=checkout();
  quote.items=data.items;
  Object.assign(quote.order,{plan:"free",totalAmountMinor:1500000,providerStatus:null,expiresAt:"2020-09-23T01:00:00Z"});
  quote.invoice.status="draft";
  const expired=await view(t,"order",quote,{locale:"en",width:320});
  await expired.locator('[data-state="expired"]').waitFor();
  assert.match(await expired.locator("main").innerText(),/Choose the pack again/);
});
