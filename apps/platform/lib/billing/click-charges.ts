import type {PoolClient} from "pg";
import {cardPaymentsEnabled,enrollmentEnabled,lockPayer,readCard,recordChoice,unavailable,type Payer} from "./click-cards";
import {clickMerchantCredentials} from "./click-merchant";
import {renewalTerms} from "./click-consent";
import {subscriptionPeriod} from "./entitlements";
import {clickAcceptanceAvailable,clickCheckoutScope,isClickAcceptancePlan} from "./click-shop";
import {subscriptionPlans} from "../../config/pricing";

export type CardChoice = {
  id:string;
  mode:"single"|"enroll"|"renew"|"retry";
  revision?:number;
  amountMinor?:number;
  plan?:string;
  terms?:string;
};
export const scheduledEnabled=(actor:Payer,acceptance:boolean)=>cardPaymentsEnabled(actor)
  && acceptance===(clickCheckoutScope(actor)==="acceptance") && process.env.CLICK_RENEWAL_DISPATCH==="true";
export const monthlyPrice=(plan:string)=>subscriptionPlans.find(p=>p.code===plan)?.priceMinor;

// Recheck the paid term under the payer lock both at reservation and at dispatch.
// A stale schedule alone must never grant permission to debit a card.
async function payableMonth(client:PoolClient,actor:Payer,orderId:string,due:Date,now:Date){
  if(due>now || now.getTime()>=due.getTime()+72*3600000) return false;
  const {rows:[month]}=await client.query<{starts_at:Date;anniversary:Date}>(`
    SELECT m.starts_at,m.anniversary FROM click_term_quotes q
    JOIN paid_subscription_months m ON m.payment_id=q.prior_payment_id AND m.ends_at=q.starts_at
    JOIN payments p ON p.id=m.payment_id AND p.status='settled'
    WHERE q.order_id=$1 AND m.workspace_id=$2 AND q.starts_at=$3 AND m.refunded_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM paid_subscription_months later
        WHERE later.workspace_id=m.workspace_id AND later.refunded_at IS NULL AND later.ends_at>m.ends_at)`,
    [orderId,actor.workspaceId,due]);
  if(!month || month.anniversary>month.starts_at) return false;
  const period=subscriptionPeriod(month.starts_at,month.anniversary.toISOString());
  return period.periodStart===month.starts_at.toISOString() && period.periodEnd===due.toISOString();
}

export async function reserveCharge(client:PoolClient,actor:Payer,choice:CardChoice,attempt:string,now:Date,
  sale:{item_type:string;plan_code:string;total_amount_minor:number;id:string}){
  const credentials=clickMerchantCredentials();
  if(!credentials || !cardPaymentsEnabled(actor)) unavailable();
  const acceptance=clickCheckoutScope(actor)==="acceptance";
  if(acceptance && (choice.mode==="retry" || sale.item_type!=="SUBSCRIPTION_PERIOD" ||
    !isClickAcceptancePlan(sale.plan_code,sale.total_amount_minor))) unavailable();
  const ids=[actor.workspaceId,actor.userId];
  const card=await client.query(`SELECT 1 FROM click_cards WHERE id=$3 AND workspace_id=$1 AND payer_id=$2 AND service_id=$4
    AND removed_at IS NULL AND label IS NOT NULL FOR UPDATE`,[...ids,choice.id,credentials.serviceId]);
  if(!card.rowCount) unavailable();
  const r=(await client.query("SELECT * FROM click_renewals WHERE workspace_id=$1 FOR UPDATE",[ids[0]])).rows[0];
  const scheduled=choice.mode==="renew"||choice.mode==="retry";
  if(scheduled){
    if(!r?.authorized_at || !scheduledEnabled(actor,r.acceptance) || r.revision!==choice.revision || r.card_id!==choice.id ||
      r.payer_id!==actor.userId || r.plan!==sale.plan_code || r.amount_minor!==sale.total_amount_minor ||
      sale.item_type!=="SUBSCRIPTION_PERIOD" || r.amount_minor!==monthlyPrice(r.plan) ||
      (choice.mode==="retry" ? !r.retry_at || r.retry_at>now : r.retry_at)) unavailable();
    if(!await payableMonth(client,actor,sale.id,r.due_at,now)) unavailable();
  }
  if(choice.mode==="enroll"){
    const terms=renewalTerms(acceptance);
    if(choice.terms!==terms) unavailable();
    if(!enrollmentEnabled(actor) || !["SUBSCRIPTION_PERIOD","upgrade"].includes(sale.item_type)
      || choice.amountMinor!==monthlyPrice(sale.plan_code) || choice.plan!==sale.plan_code) unavailable();
    await recordChoice(client,actor,{...choice,terms,accepted:true,acceptance,orderId:sale.id,attempt,at:now.toISOString()},attempt);
  }
  await client.query(`INSERT INTO click_card_charges(attempt_id,card_id,revision,mode,due_at,acceptance)
    VALUES($1,$2,$3,$4,$5,$6)`,[attempt,choice.id,r?.revision??0,choice.mode,scheduled?r.due_at:null,acceptance]);
}

export async function claimCharge(client:PoolClient,actor:Payer,attempt:string,now=new Date()){
  await lockPayer(client,actor);
  const c=(await client.query(`SELECT a.order_id,a.amount_minor,a.expires_at,c.*,b.sealed_token,b.service_id,r.revision AS current_revision,r.authorized_at,
    r.due_at AS scheduled_at,r.card_id AS authorized_card,r.amount_minor AS agreed_amount,r.plan AS agreed_plan,
    r.payer_id AS authorized_payer,r.acceptance AS authorized_scope
    FROM click_card_charges c JOIN click_cards b ON b.id=c.card_id JOIN payment_attempts a ON a.id=c.attempt_id
    LEFT JOIN click_renewals r ON r.workspace_id=b.workspace_id
    WHERE c.attempt_id=$1 AND b.workspace_id=$2 AND b.payer_id=$3 AND b.removed_at IS NULL
      AND c.dispatched_at IS NULL AND c.resolved_at IS NULL AND a.internal_status='client_action_required'
    FOR UPDATE OF c,a,b`,[attempt,actor.workspaceId,actor.userId])).rows[0];
  if(!c) return null;
  const creds=clickMerchantCredentials();
  if(!creds || c.service_id!==creds.serviceId || !cardPaymentsEnabled(actor) || Date.parse(c.expires_at)<=now.getTime() ||
    c.acceptance!==(clickCheckoutScope(actor)==="acceptance") ||
    (c.acceptance && !await clickAcceptanceAvailable(client,actor,!!c.due_at)) ||
    c.revision!==(c.current_revision??0) || (c.mode==="enroll" && !enrollmentEnabled(actor)) ||
    (c.due_at && (!scheduledEnabled(actor,c.acceptance) || !c.authorized_at || c.authorized_card!==c.card_id ||
      c.authorized_payer!==actor.userId || c.authorized_scope!==c.acceptance || c.agreed_amount!==monthlyPrice(c.agreed_plan) ||
      c.scheduled_at?.getTime()!==c.due_at.getTime() || c.agreed_amount!==c.amount_minor))) unavailable();
  if(c.due_at && !await payableMonth(client,actor,c.order_id,c.due_at,now)) unavailable();
  const token=readCard(c.sealed_token,[actor.workspaceId,actor.userId,c.service_id,c.card_id]);
  await client.query("UPDATE click_card_charges SET dispatched_at=now() WHERE attempt_id=$1",[attempt]);
  await client.query("UPDATE payment_attempts SET provider_status='confirming' WHERE id=$1",[attempt]);
  return {creds,token,amount:c.amount_minor/100};
}

export async function declinedCharge(client:PoolClient,attempt:string,retryable:boolean,now:Date){
  const c=(await client.query(`UPDATE click_card_charges SET resolved_at=$2 WHERE attempt_id=$1 AND resolved_at IS NULL RETURNING *`,[attempt,now])).rows[0];
  if(!c?.due_at) return;
  const retry=new Date(now.getTime()+48*3600000);
  await client.query(`UPDATE click_renewals SET grace_until=due_at+interval '72 hours',retry_at=$3,
      authorized_at=CASE WHEN acceptance THEN NULL ELSE authorized_at END,
      disabled_at=CASE WHEN acceptance THEN now() ELSE disabled_at END
    WHERE card_id=$1 AND revision=$2 AND authorized_at IS NOT NULL AND due_at=$4`,
    [c.card_id,c.revision,!c.acceptance && c.mode==="renew" && retryable && retry.getTime()<c.due_at.getTime()+72*3600000 ? retry:null,c.due_at]);
}

export async function applyRenewalChoice(client:PoolClient,attempt:string,actor:Payer,plan:string,through:string|null,now:Date){
  const charge=(await client.query("UPDATE click_card_charges SET resolved_at=$2 WHERE attempt_id=$1 RETURNING *",[attempt,now])).rows[0];
  if(!through) return;
  const r=(await client.query("SELECT * FROM click_renewals WHERE workspace_id=$1 FOR UPDATE",[actor.workspaceId])).rows[0];
  const amount=monthlyPrice(plan);
  const enabled=charge?.mode==="enroll" && charge.revision===(r?.revision??0) &&
    (await client.query(`SELECT 1 FROM consents WHERE id=$1 AND user_id=$2 AND workspace_id=$3
      AND scope_json::jsonb->>'plan'=$4 AND scope_json::jsonb->>'amountMinor'=$5 AND version=$6`,
      [attempt,actor.userId,actor.workspaceId,plan,String(amount),renewalTerms(charge.acceptance)])).rowCount &&
    (await client.query("SELECT 1 FROM click_cards WHERE id=$1 AND removed_at IS NULL",[charge.card_id])).rowCount;
  const keep=r?.payer_id===actor.userId && r.plan===plan && r.authorized_at && r.amount_minor===amount && !r.acceptance;
  await client.query(`INSERT INTO click_renewals(workspace_id,payer_id,card_id,plan,amount_minor,due_at,authorized_at,disabled_at,revision,acceptance)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,1,$9)
    ON CONFLICT(workspace_id) DO UPDATE SET payer_id=$2,card_id=$3,plan=$4,amount_minor=$5,due_at=$6,authorized_at=$7,
      disabled_at=$8,revision=click_renewals.revision+1,retry_at=NULL,grace_until=NULL,pending_plan=NULL,acceptance=$9`,
    [actor.workspaceId,actor.userId,enabled?charge.card_id:keep?r.card_id:null,plan,amount,through,
     enabled?now:keep?r.authorized_at:null,enabled||keep?null:now,Boolean(enabled && charge.acceptance)]);
}
