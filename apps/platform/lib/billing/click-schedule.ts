import {randomUUID} from "node:crypto";
import {database} from "../storage/connection";
import {getSelfHostedRuntime} from "../runtime/self-hosted";
import {sendEmailRequest} from "../runtime/email";
import {transaction} from "../practice/access";
import {platformBasePath} from "../platform/routing";
import {createSubscriptionCheckout} from "./checkout-service";
import {startClickSubscription} from "./click-subscriptions";
import {clickMerchantCredentials,cardRequest} from "./click-merchant";
import {readCard} from "./click-cards";
import {advanceDispatchWindowMs,scheduledEnabled,monthlyPrice} from "./click-charges";
import {advanceDelayMs} from "./click-consent";
import {advanceAcceptance} from "./click-shop";
import {dispatchCard,reconcileCard} from "./click-dispatch";
import {clickRecoveryStatuses} from "./click-outcomes";

type Schedule={workspace_id:string;payer_id:string;card_id:string;revision:number;due_at:Date;authorized_at:Date;acceptance:boolean;
  grace_until:Date|null;retry_at:Date|null;plan:string;amount_minor:number;version_id:string;price_minor:number;
  name:string;locale:"ru"|"uz"|"en";account_type:Parameters<typeof platformBasePath>[1];email:string;last_mode:string|null;failed:boolean};
const hour=3600000;
export function nextRenewalAction(r:Pick<Schedule,"due_at"|"grace_until"|"retry_at"|"last_mode"|"failed">,now:Date){
  const remaining=r.due_at.getTime()-now.getTime();
  if(remaining<=-72*hour) return "expired";
  if(remaining>72*hour) return "wait";
  if(remaining>0) return remaining<=24*hour ? "day" : "three_days";
  if(r.failed && r.retry_at && r.retry_at<=now && r.last_mode==="renew") return "retry";
  if(r.last_mode) return r.failed?"declined":"pending";
  return "renew";
}

async function notify(r:Schedule,kind:string,now:Date){
  const env=getSelfHostedRuntime();
  const id=[r.workspace_id,r.revision,r.due_at.getTime(),kind,r.last_mode].join("-");
  const at=r.retry_at??(kind==="declined"?r.grace_until:r.due_at);
  const date=new Intl.DateTimeFormat(r.locale,{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Tashkent"}).format(at??r.due_at);
  const url=new URL(platformBasePath(r.locale,r.account_type,r.workspace_id)+"/billing",env.APP_URL).href;
  const title=kind==="price"?["Подтвердите новую цену","Yangi narxni tasdiqlang","Confirm your new price"]:
    kind==="declined"?(r.retry_at?["Платёж отклонён. Повторная попытка","To‘lov rad etildi. Qayta urinish","Payment declined. Next attempt"]:
      ["Платёж отклонён. Доступ до","To‘lov rad etildi. Muddat","Payment declined. Access until"]):
    ["Предстоящее продление","Yaqinlashayotgan to‘lov","Upcoming renewal"];
  const subject=title[r.locale==="uz"?1:r.locale==="en"?2:0];
  const body=[r.name,r.plan,new Intl.NumberFormat(r.locale).format(r.price_minor/100)+" UZS",date+" (Tashkent)",url].join(" · ");
  const pending=await transaction(async client=>{
    const valid=await client.query("SELECT 1 FROM click_renewals WHERE workspace_id=$1 AND revision=$2 AND authorized_at IS NOT NULL FOR UPDATE",[r.workspace_id,r.revision]);
    if(!valid.rowCount) return false;
    const created=await client.query(`INSERT INTO click_renewal_notices(id,workspace_id,payer_id,revision,due_at,kind)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[id,r.workspace_id,r.payer_id,r.revision,r.due_at,kind]);
    if(created.rowCount) await client.query(`INSERT INTO notifications(id,workspace_id,user_id,type,title,body,created_at)
      VALUES($1,$2,$3,'click_renewal',$4,$5,$6)`,[randomUUID(),r.workspace_id,r.payer_id,subject,body,now.toISOString()]);
    return (await client.query("SELECT 1 FROM click_renewal_notices WHERE id=$1 AND sent_at IS NULL",[id])).rowCount;
  });
  if(!pending || !r.email) return;
  const response=await sendEmailRequest({method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+env.RESEND_API_KEY,
    "idempotency-key":"renew-"+id},body:JSON.stringify({from:env.EMAIL_FROM,to:[r.email],subject,text:body}),signal:AbortSignal.timeout(10000)});
  if(response.ok) await database().pool.query("UPDATE click_renewal_notices SET sent_at=now() WHERE id=$1",[id]);
}

async function processSchedule(r:Schedule,now:Date){
  const actor={workspaceId:r.workspace_id,userId:r.payer_id};
  if(!scheduledEnabled(actor,r.acceptance)) return;
  const db=database();
  const advance=r.acceptance && r.due_at.getTime()-r.authorized_at.getTime()===advanceDelayMs;
  // Never turn short-window consent into a regular reminder, late debit, or retry.
  if(advance!==advanceAcceptance(actor)) return;
  const action=advance && now.getTime()>=r.due_at.getTime()+advanceDispatchWindowMs
    ? "expired" : nextRenewalAction(r,now);
  if(action==="expired"){
    await db.pool.query(`UPDATE click_renewals SET authorized_at=NULL,disabled_at=now(),retry_at=NULL,revision=revision+1
      WHERE workspace_id=$1 AND revision=$2`,[r.workspace_id,r.revision]);
    return;
  }
  if(advance && (action!=="renew" || r.amount_minor!==r.price_minor || r.price_minor!==monthlyPrice(r.plan))) return;
  if(r.amount_minor!==r.price_minor || r.price_minor!==monthlyPrice(r.plan)) return notify(r,"price",now);
  if(action==="wait"||action==="pending") return;
  if(action!=="renew" && action!=="retry") return notify(r,action,now);
  const creds=clickMerchantCredentials();
  if(!creds || !r.version_id) return;
  if(!advance) await db.pool.query(`UPDATE click_renewals SET grace_until=due_at+interval '72 hours'
    WHERE workspace_id=$1 AND revision=$2 AND authorized_at IS NOT NULL`,[r.workspace_id,r.revision]);
  const quote=await createSubscriptionCheckout(db,actor,{requestId:"renew-"+r.workspace_id+"-"+r.due_at.getTime()+"-"+r.revision+"-"+action,
    planVersionId:r.version_id,provider:"click",acceptance:r.acceptance},now);
  const attempt=await startClickSubscription({...actor,orderId:String(quote.order.id),returnUrl:"",
    card:{id:r.card_id,mode:action,revision:r.revision}},creds,now);
  if(attempt) await dispatchCard(actor,attempt);
}

export async function runClickJobs(now=new Date()){
  const db=database();
  const creds=clickMerchantCredentials();
  if(!creds) return;
  // A reserved attempt can expire safely only while no external request has been dispatched.
  await db.pool.query(`WITH abandoned AS (
    UPDATE click_card_charges c SET resolved_at=now() FROM payment_attempts a
    WHERE c.attempt_id=a.id AND c.dispatched_at IS NULL AND c.resolved_at IS NULL
      AND a.created_at::timestamptz<now()-interval '2 minutes'
    RETURNING c.attempt_id)
    UPDATE payment_attempts SET internal_status='failed',provider_status='abandoned',failed_at=$1
    WHERE id IN (SELECT attempt_id FROM abandoned) AND internal_status='client_action_required'`,[now.toISOString()]);
  const removed=await db.pool.query(`UPDATE click_cards SET removed_at=coalesce(removed_at,now())
    WHERE service_id=$1 AND sealed_token IS NOT NULL AND (removed_at IS NOT NULL OR
      (label IS NULL AND created_at<now()-interval '10 minutes')) RETURNING id,payer_id,workspace_id,sealed_token`,[creds.serviceId]);
  for(const card of removed.rows){
    try {
      const token=readCard(card.sealed_token,[card.workspace_id,card.payer_id,creds.serviceId,card.id]);
      if((await cardRequest(creds,"delete",token))?.error_code===0) await db.pool.query("UPDATE click_cards SET sealed_token=NULL WHERE id=$1",[card.id]);
    } catch { console.warn("CLICK card removal pending"); }
  }
  const statuses=clickRecoveryStatuses();
  if(statuses?.paid!==undefined && statuses.cancelled!==undefined){
    const pending=await db.pool.query(`UPDATE click_card_charges SET checked_at=now()
      WHERE attempt_id IN (SELECT c.attempt_id FROM click_card_charges c JOIN click_cards b ON b.id=c.card_id
        WHERE c.resolved_at IS NULL AND c.dispatched_at IS NOT NULL AND b.service_id=$1
        ORDER BY c.checked_at NULLS FIRST,c.dispatched_at LIMIT 50 FOR UPDATE OF c SKIP LOCKED) RETURNING attempt_id`,[creds.serviceId]);
    for(const row of pending.rows) await reconcileCard(row.attempt_id).catch(()=>console.warn("CLICK status pending"));
  }
  if(process.env.CLICK_RENEWAL_DISPATCH!=="true") return;
  const {rows}=await db.pool.query<Schedule>(`SELECT r.*,w.name,u.locale,u.account_type,u.email,v.id AS version_id,v.price_minor,
    c.mode AS last_mode,c.internal_status='failed' AS failed
    FROM click_renewals r JOIN workspaces w ON w.id=r.workspace_id JOIN user_profiles u ON u.id=r.payer_id
    JOIN workspace_members m ON m.user_id=u.id AND m.workspace_id=w.id AND m.role='owner' AND m.status='active'
    JOIN LATERAL (SELECT v.id,v.price_minor FROM subscription_plan_versions v JOIN subscription_plans p ON p.id=v.plan_id
      WHERE p.code=r.plan AND p.status='active' AND v.approval_status='approved' AND v.currency='UZS' AND v.billing_period='monthly'
        AND v.effective_from<=$1 AND (v.effective_to IS NULL OR v.effective_to>$1) ORDER BY v.version DESC LIMIT 1) v ON true
    LEFT JOIN LATERAL (SELECT c.mode,a.internal_status FROM click_card_charges c JOIN payment_attempts a ON a.id=c.attempt_id
      JOIN click_cards b ON b.id=c.card_id WHERE b.workspace_id=r.workspace_id AND c.due_at=r.due_at ORDER BY a.created_at DESC LIMIT 1) c ON true
    WHERE r.authorized_at IS NOT NULL AND r.due_at<=$2 ORDER BY r.due_at`,[now.toISOString(),new Date(now.getTime()+72*hour)]);
  for(const row of rows) await processSchedule(row,now).catch(()=>console.warn("CLICK renewal needs reconciliation",row.workspace_id));
}
