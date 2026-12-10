import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { clickCheckoutScope, clickCheckoutUrl, clickSalesAvailable, isClickAcceptancePlan, parseClickCallback } from "../lib/billing/click-shop";
import { parseClickSplit } from "../lib/billing/click-split";

const config = { merchantId: "7", serviceId: "11", secret: "test-secret" };
const fields = {
  click_trans_id: "9007199254740993123",
  service_id: "11",
  click_paydoc_id: "9007199254740993124",
  merchant_trans_id: "checkout-id",
  amount: "49900.0",
  action: "0",
  error: "0",
  sign_time: "2026-12-10 11:23:34",
  sign_string: createHash("md5").update("900719925474099312311test-secretcheckout-id49900.002026-12-10 11:23:34").digest("hex"),
};

test("CLICK receives exactly 49,900 UZS with the opaque reference", () => {
  const url = clickCheckoutUrl(config, "checkout-id", 4_990_000, "https://app.juro.uz/order");
  assert.equal(url.origin + url.pathname, "https://my.click.uz/services/pay");
  assert.equal(url.searchParams.get("amount"), "49900.00");
  assert.equal(url.searchParams.get("transaction_param"), "checkout-id");
});

test("CLICK acceptance is available only to its designated account and workspace with public sales off", () => {
  const settings = {
    CLICK_CHECKOUT_ENABLED:"false", CLICK_PRODUCTION_APPROVED:"false", CLICK_SERVICE_ID:"11",
    CLICK_MERCHANT_ID:"7", CLICK_SHOP_SECRET:config.secret, CLICK_ACCEPTANCE_USER_ID:"selected-user",
    CLICK_ACCEPTANCE_WORKSPACE_ID:"selected-workspace",
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env,settings);
  try {
    const actor = {userId:"selected-user",workspaceId:"selected-workspace"};
    assert.equal(clickSalesAvailable(),false);
    assert.equal(clickCheckoutScope(actor),"acceptance");
    assert.equal(clickCheckoutScope({...actor,userId:"other-user"}),null);
    assert.equal(clickCheckoutScope({...actor,workspaceId:"other-workspace"}),null);
    delete process.env.CLICK_SHOP_SECRET;
    assert.equal(clickCheckoutScope(actor),null);
    assert.equal(isClickAcceptancePlan("starter",4_990_000),true);
    assert.equal(isClickAcceptancePlan("advanced",4_990_000),false);
    assert.equal(isClickAcceptancePlan("starter",1),false);
  } finally {
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("a valid Prepare callback preserves large provider IDs and prices in tiyin", () => {
  const result = parseClickCallback(new URLSearchParams(fields).toString(), "0", config);
  assert.equal(result.error, 0);
  if ("transactionId" in result) {
    assert.equal(result.transactionId, "9007199254740993123");
    assert.equal(result.paymentDocumentId, "9007199254740993124");
    assert.equal(result.amountMinor, 4_990_000);
  }
});

test("changing a signed representation or submitting duplicate fields is rejected", () => {
  assert.equal(parseClickCallback(new URLSearchParams({ ...fields, amount: "49900.00" }).toString(), "0", config).error, -1);
  assert.equal(parseClickCallback(new URLSearchParams(fields).toString() + "&amount=49900.0", "0", config).error, -8);
});

test("Split Shop validates the signed ordered values and preserves the exact transaction number", () => {
  const paydoc = "9007199254740993124";
  const timestamp = "2026-12-10 11:23:34";
  const sign = createHash("md5").update(paydoc + "34511test-secretcheckout-id49900.001" + timestamp).digest("hex");
  const payload = `{"service_id":11,"action":1,"click_paydoc_id":${paydoc},"attempt_trans_id":345,
    "sign_time":"${timestamp}","sign_string":"${sign}","params":{"contract":"checkout-id","amount":49900.00}}`;
  const result = parseClickSplit(payload,config);
  assert.equal(result?.action,"1");
  if (result && "event" in result) assert.equal(result.event?.paymentDocumentId,paydoc);
  assert.equal(parseClickSplit(payload.replace("49900.00","49900.01"),config),null);
});
