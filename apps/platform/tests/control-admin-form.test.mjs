import assert from "node:assert/strict";
import test from "node:test";
import admin from "../../admin/src/worker.ts";

const origin = "https://admin.juro.uz";

test("CLICK terms show commission and payout, preserve the review gate and accept no agreement number",async()=>{
  let reviewAuthority="reauth",submitted;
  const terms={current:null,matches:false,serviceId:"117904",
    website:{itemName:"juro.uz",serviceId:"117904",classification:"10305008002000000",packageCode:"1514296",acquiringRateBps:250,vatRateBps:0},
    prices:[{code:"starter",currency:"UZS",gross_minor:4990000,fee_minor:124750,net_minor:4865250}]};
  const env={APP_ENV:"production",PLATFORM_ORIGIN:"https://app.example.invalid",
    ADMIN_INTERNAL_TOKEN:"synthetic-internal-token-at-least-32-characters",ADMIN_CONSOLE_TOKEN:"synthetic-console-token-at-least-32-characters",
    PLATFORM_ADMIN_API:{fetch:async request=>{
      if(request.url.endsWith("/control/session")) return Response.json({});
      if(request.url.includes("/finance/refunds?check=")) return Response.json({providerStatus:31,documentId:"123456"});
      if(request.method==="POST"){submitted=await request.json();return Response.json({status:"published"});}
      return Response.json({reviewAuthority,terms,settlements:[],fiscal:[],recovery:[],continuity:[]});
    }}};
  const csrf="c".repeat(43);
  const render=(lang,body,search="")=>admin.fetch(new Request(origin+"/finance/click"+search,{
    method:body?"POST":"GET",body,headers:{origin,cookie:`juro_admin_session=${"t".repeat(43)}; juro_admin_csrf=${csrf}; juro_admin_locale=${lang}`},
  }),env);
  assert.doesNotMatch(await (await render("ru")).text(),/value="publish_subscription_terms"/);
  reviewAuthority="allowed";
  const checked=await render("ru",undefined,"?check="+crypto.randomUUID());
  assert.match(await checked.text(),/123456 · payment_status = 31/);
  assert.equal(submitted,undefined);
  for(const [lang,label] of [["ru","Без НДС"],["uz","QQS qo‘llanilmaydi"],["en","VAT does not apply"]]){
    const response=await render(lang);
    assert.equal(response.status,200);
    const html=await response.text();
    assert.ok(html.includes(label) && html.includes("10305008002000000") && html.includes("1514296"));
    assert.match(html,/name="acquiringRateBps" value="250"/);
    assert.match(html,/name="vatRateBps" value="0"/);
    assert.doesNotMatch(html,/name="evidenceReference"[^>]*required/);
    assert.match(html,/1[\s,]247[.,]50/);
    assert.match(html,/48[\s,]652[.,]50/);
  }
  const publication={action:"publish_subscription_terms",acquiringRateBps:"250",vatRateBps:"0",_csrf:csrf};
  const response=await render("ru",new URLSearchParams(publication));
  assert.equal(response.headers.get("location"),"/finance/click?result=published");
  assert.deepEqual(submitted,{action:publication.action,acquiringRateBps:250,vatRateBps:0,evidenceReference:""});
});

test("admin form retains browser Origin and validates its CSRF cookie", async () => {
  let requests = 0;
  const env = {
    APP_ENV: "production", PLATFORM_ORIGIN: "https://app.juro.uz",
    ADMIN_INTERNAL_TOKEN: "synthetic-internal-token-at-least-32-characters",
    ADMIN_CONSOLE_TOKEN: "synthetic-console-token-at-least-32-characters",
    PLATFORM_ADMIN_API: { fetch: async () => {
      requests++;
      return Response.json({ challengeId: crypto.randomUUID() });
    } },
  };
  const login = await admin.fetch(new Request(origin + "/login"), env);
  assert.equal(login.headers.get("referrer-policy"), "same-origin");
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  const token = (await login.text()).match(/name="_csrf" value="([A-Za-z0-9_-]{43})"/)[1];
  const submit = (source, withCookie = true) => admin.fetch(new Request(origin + "/login", {
    method: "POST",
    headers: { origin: source, "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded", ...(withCookie ? { cookie } : {}) },
    body: new URLSearchParams({ _csrf: token, action: "request", email: "unallowed@example.org" }),
  }), env);
  assert.equal((await submit(origin)).status, 200);
  assert.equal(requests, 1);
  assert.equal((await submit("null")).status, 403);
  assert.equal((await submit("https://other.example")).status, 403);
  assert.equal((await submit(origin, false)).status, 403);
  assert.equal(requests, 1, "Rejected forms cannot request an email");
});
