import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { clickCheckoutUrl, parseClickCallback } from "../lib/billing/click-shop";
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
