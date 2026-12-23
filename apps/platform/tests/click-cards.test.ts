import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {nextRenewalAction} from "../lib/billing/click-schedule";
import { sealCard, readCard, renewalConsent, cardCommand } from "../lib/billing/click-cards";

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
