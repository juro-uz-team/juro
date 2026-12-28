import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from "node:crypto";
import {z} from "zod";
import type {PoolClient} from "pg";
import {transaction} from "../practice/access";
import {subscriptionPlans} from "../../config/pricing";
import {BillingDomainError} from "./checkout-service";
import {cardRequest,clickMerchantCredentials} from "./click-merchant";
import {advanceAcceptance,clickAcceptanceAvailable,clickCheckoutScope} from "./click-shop";

import {consentSchema,renewalConsent,renewalTerms} from "./click-consent";
export {renewalConsent};
export type Payer = {workspaceId:string;userId:string};
const billingMonth=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tashkent",year:"numeric",month:"2-digit"});
const cardExpiry=z.string().regex(/^(0[1-9]|1[0-2])\d{2}$/).refine(expiry=>
  "20"+expiry.slice(2)+"-"+expiry.slice(0,2)>=billingMonth.format(new Date()));
export const cardCommand=z.discriminatedUnion("action",[
  z.object({action:z.literal("request"),number:z.string().regex(/^\d{16}$/),expiry:cardExpiry}).strict(),
  z.object({action:z.literal("verify"),id:z.uuid(),code:z.string().regex(/^\d{4,8}$/)}).strict(),
  z.object({action:z.enum(["remove","default"]),id:z.uuid()}).strict(),
  z.object({action:z.literal("enable"),id:z.uuid(),consent:consentSchema}).strict(),
  z.object({action:z.enum(["disable","downgrade","cancel_change"])}).strict()
]);

function key() {
  const bytes=Buffer.from(process.env.CLICK_CARD_KEY??"","base64");
  if(bytes.length!==32) throw new Error("Card vault unavailable");
  return bytes;
}
export function sealCard(token:string,scope:string[]) {
  const iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",key(),iv);
  cipher.setAAD(Buffer.from(JSON.stringify(scope)));
  const encrypted=Buffer.concat([cipher.update(token,"utf8"),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString("base64");
}
export function readCard(encoded:string,scope:string[]) {
  const bytes=Buffer.from(encoded,"base64");
  const cipher=createDecipheriv("aes-256-gcm",key(),bytes.subarray(0,12));
  cipher.setAAD(Buffer.from(JSON.stringify(scope)));
  cipher.setAuthTag(bytes.subarray(12,28));
  return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString("utf8");
}

export function cardPaymentsEnabled(actor:Payer){
  const scope=clickCheckoutScope(actor);
  return (scope==="public" || (scope==="acceptance" && process.env.CLICK_RENEWAL_ACCEPTANCE==="true"))
    && !!clickMerchantCredentials() && process.env.CLICK_CARD_TOKEN_APPROVED==="true"
    && Buffer.from(process.env.CLICK_CARD_KEY??"","base64").length===32;
}
export function enrollmentEnabled(actor:Payer){
  return cardPaymentsEnabled(actor) && process.env.CLICK_RENEWAL_ENROLLMENT==="true";
}
export function unavailable():never {throw new BillingDomainError("ORDER_NOT_CONFIRMABLE",409,"Review your payment settings.");}

export async function lockPayer(client:PoolClient,actor:Payer){
  const {rowCount}=await client.query(`SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
    WHERE w.id=$1 AND m.user_id=$2 AND m.role='owner' AND m.status='active' FOR UPDATE OF w FOR SHARE OF m`,[actor.workspaceId,actor.userId]);
  if(!rowCount) unavailable();
}

export async function recordChoice(client:PoolClient,actor:Payer,details:object,id:string=randomUUID()){
  await client.query(`INSERT INTO consents(id,user_id,workspace_id,type,version,scope_json,granted_at)
    VALUES($1,$2,$3,'subscription_checkout',$4,$5,$6)`,[id,actor.userId,actor.workspaceId,
    renewalTerms(clickCheckoutScope(actor)==="acceptance",advanceAcceptance(actor)),JSON.stringify(details),new Date().toISOString()]);
}

export async function paymentSettings(actor:Payer,run=transaction){
  return run(async client=>{
    const ids=[actor.workspaceId,actor.userId];
    const {rows:cards}=await client.query<{id:string;label:string;preferred:boolean}>(`SELECT id,label,preferred FROM click_cards
      WHERE workspace_id=$1 AND payer_id=$2 AND removed_at IS NULL AND label IS NOT NULL AND service_id=$3 ORDER BY preferred DESC, created_at`,
      [...ids,clickMerchantCredentials()?.serviceId??""]);
    const {rows:[r]}=await client.query(`SELECT * FROM click_renewals WHERE workspace_id=$1 AND payer_id=$2`,ids);
    const {rows:[term]}=await client.query(`SELECT m.ends_at,m.starts_at,coalesce(CASE WHEN EXISTS(
      SELECT 1 FROM click_effective_adjustments a JOIN payments t ON t.id=a.payment_id AND t.status='settled'
      WHERE a.month_payment_id=m.payment_id AND a.kind='upgrade') THEN 'advanced' END,p.code) AS plan
      FROM paid_subscription_months m JOIN subscription_plan_versions v ON v.id=m.plan_version_id
      JOIN subscription_plans p ON p.id=v.plan_id WHERE m.workspace_id=$1 AND m.refunded_at IS NULL
      ORDER BY ends_at DESC LIMIT 1`,[actor.workspaceId]);
    const acceptance=clickCheckoutScope(actor)==="acceptance";
    const advance=advanceAcceptance(actor);
    const allowance=!acceptance || await clickAcceptanceAvailable(client,actor,!!term);
    const available=cardPaymentsEnabled(actor) && allowance;
    const checkoutAllowed=!acceptance || (!term && allowance && (!advance || available));
    const due=term?.ends_at as Date|undefined;
    const scheduled=r?.authorized_at && r?.due_at ? (r.due_at as Date).toISOString() : undefined;
    return {cards,available,advance,scheduled,checkoutAllowed,acceptance:acceptance && (available || !!r?.authorized_at),active:!!due && due>new Date(),agreedAmount:r?.amount_minor as number|undefined,
      enrollment:available && enrollmentEnabled(actor) && !(advance && term),canAdd:available && !(advance && term) && process.env.CLICK_CARD_COLLECTION_APPROVED==="true"
      && (!cards.length || process.env.CLICK_MULTIPLE_CARDS==="true"),
      enabled:!!r?.authorized_at, optOut:!!r?.disabled_at,cardId:r?.card_id as string|null,
      plan:(r?.pending_plan??term?.plan) as string|undefined, pending:r?.pending_plan as string|null,
      due:due?.toISOString(),prepaid:!!term && term.starts_at>new Date(),
      grace:r?.grace_until>new Date()?r.grace_until.toISOString() as string:undefined,retry:r?.retry_at>new Date()?r.retry_at.toISOString() as string:undefined};
  });
}
export type Settings=Awaited<ReturnType<typeof paymentSettings>>;

export async function manageCards(actor:Payer,input:z.infer<typeof cardCommand>,run=transaction){
  const {workspaceId,userId}=actor;
  const credentials=clickMerchantCredentials();
  const ids=[workspaceId,userId];
  if(input.action==="request" || input.action==="verify"){
    if(!credentials || !cardPaymentsEnabled(actor) || process.env.CLICK_CARD_COLLECTION_APPROVED!=="true") unavailable();
    const id=input.action==="request"?randomUUID():input.id;
    const scope=[...ids,credentials.serviceId,id];
    const token=await run(async client=>{
      await lockPayer(client,actor);
      if(clickCheckoutScope(actor)==="acceptance" && !(await paymentSettings(actor,async execute=>execute(client))).available) unavailable();
      if(input.action==="request"){
        const {rows:[limits]}=await client.query(`SELECT count(*) FILTER (WHERE created_at>now()-interval '1 hour') AS recent,
          count(*) FILTER (WHERE label IS NOT NULL AND removed_at IS NULL) AS saved
          FROM click_cards WHERE workspace_id=$1 AND payer_id=$2`,ids);
        if(Number(limits.recent)>=5 || (Number(limits.saved)>0 && process.env.CLICK_MULTIPLE_CARDS!=="true")) unavailable();
        await client.query("INSERT INTO click_cards(workspace_id,payer_id,service_id,id) VALUES($1,$2,$3,$4)",scope);
        return;
      }
      const {rows:[card]}=await client.query(`UPDATE click_cards SET verification_attempts=verification_attempts+1
        WHERE workspace_id=$1 AND payer_id=$2 AND service_id=$3 AND id=$4 AND removed_at IS NULL AND label IS NULL
          AND sealed_token IS NOT NULL AND created_at>now()-interval '10 minutes' AND verification_attempts<5
        RETURNING sealed_token`,scope);
      if(!card) unavailable();
      return readCard(card.sealed_token,scope);
    });
    // Commit attempt limits before contacting CLICK. No database lock spans the provider request.
    if(input.action==="request"){
      const result=await cardRequest(credentials,"request",undefined,{card_number:input.number,expire_date:input.expiry,temporary:0});
      if(result?.error_code!==0 || typeof result.card_token!=="string" || !result.card_token ||
        (result.temporary!==false && result.temporary!==0)) unavailable();
      const sealed=sealCard(result.card_token,scope);
      const active=await run(async client=>(await client.query("UPDATE click_cards SET sealed_token=$2 WHERE id=$1 RETURNING removed_at",[id,sealed])).rows[0]);
      if(!active || active.removed_at) unavailable();
      return {id};
    }
    const result=await cardRequest(credentials,"verify",token,{sms_code:input.code});
    const last=typeof result?.card_number==="string" ? result.card_number.trim().match(/\d{4}$/)?.[0] : null;
    if(result?.error_code!==0 || !last) unavailable();
    return run(async client=>{
      await lockPayer(client,actor);
      const exists=(await client.query("SELECT 1 FROM click_cards WHERE workspace_id=$1 AND payer_id=$2 AND preferred",ids)).rowCount;
      if(exists && process.env.CLICK_MULTIPLE_CARDS!=="true") unavailable();
      const saved=await client.query(`UPDATE click_cards SET label=$2,preferred=$3
        WHERE id=$1 AND label IS NULL AND removed_at IS NULL AND created_at>now()-interval '10 minutes'`,[id,"•••• "+last,!exists]);
      if(!saved.rowCount) unavailable();
      return {};
    });
  }
  return run(async client=>{
    await lockPayer(client,actor);
    if("id" in input){
      const {rows:[card]}=await client.query(`SELECT * FROM click_cards WHERE workspace_id=$1 AND payer_id=$2 AND id=$3
        AND removed_at IS NULL AND service_id=$4 FOR UPDATE`,[...ids,input.id,credentials?.serviceId]);
      if(!card || !credentials) unavailable();
      if(!card.label) unavailable();
      if(input.action==="default"){
        await client.query("UPDATE click_cards SET preferred=false WHERE workspace_id=$1 AND payer_id=$2 AND preferred",ids);
        await client.query("UPDATE click_cards SET preferred=true WHERE id=$1",[card.id]);
        return {};
      }
      if(input.action==="remove"){
        await client.query("UPDATE click_cards SET removed_at=now(),preferred=false WHERE id=$1",[card.id]);
        if(card.preferred) await client.query(`UPDATE click_cards SET preferred=true WHERE id=(SELECT id FROM click_cards
          WHERE workspace_id=$1 AND payer_id=$2 AND removed_at IS NULL AND label IS NOT NULL ORDER BY created_at LIMIT 1)`,ids);
        await client.query(`UPDATE click_renewals SET authorized_at=NULL,disabled_at=now(),card_id=NULL,retry_at=NULL,
          revision=revision+1 WHERE workspace_id=$1 AND card_id=$2`,[workspaceId,card.id]);
        await recordChoice(client,actor,input);
        return {};
      }
    }
    const settings=await paymentSettings(actor,async execute=>execute(client));
    if(input.action==="disable"){
      await client.query(`UPDATE click_renewals SET authorized_at=NULL,disabled_at=now(),retry_at=NULL,
        revision=revision+1 WHERE workspace_id=$1 AND payer_id=$2`,ids);
    }else{
      const scope=clickCheckoutScope(actor);
      if(!settings.due || Date.parse(settings.due)<=Date.now() || !scope ||
        (scope==="acceptance" && (input.action!=="enable" || settings.plan!=="starter"))) unavailable();
      if(input.action!=="enable"){
        const pending=await client.query(`SELECT 1 FROM marketplace_orders o JOIN payment_attempts a ON a.order_id=o.id
          WHERE o.workspace_id=$1 AND a.provider='click' AND (a.internal_status='prepared' OR
            (a.internal_status='client_action_required' AND (a.expires_at>$2 OR a.checkout_url IS NULL))) LIMIT 1`,
          [workspaceId,new Date().toISOString()]);
        if(pending.rowCount) unavailable();
      }
      const plan=input.action==="downgrade"?"starter":input.action==="cancel_change"?"advanced":settings.plan;
      const amount=subscriptionPlans.find(p=>p.code===plan)?.priceMinor;
      if(!amount || (input.action==="downgrade" && settings.plan!=="advanced") ||
         (input.action==="cancel_change" && !settings.pending)) unavailable();
      const enable=input.action==="enable";
      if(enable && (!settings.enrollment || settings.advance || input.consent.terms!==renewalTerms(settings.acceptance)
        || input.consent.plan!==plan || input.consent.amountMinor!==amount)) unavailable();
      await client.query(`INSERT INTO click_renewals(workspace_id,payer_id,plan,amount_minor,due_at,pending_plan,card_id,authorized_at,revision,acceptance)
        VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $8 THEN now() END,1,$9)
        ON CONFLICT(workspace_id) DO UPDATE SET payer_id=$2,plan=$3,amount_minor=$4,due_at=$5,pending_plan=$6,
        acceptance=CASE WHEN $8 THEN $9 ELSE click_renewals.acceptance END,
        card_id=CASE WHEN $8 THEN $7 WHEN click_renewals.payer_id=$2 THEN click_renewals.card_id END,
        authorized_at=CASE WHEN $8 THEN now() WHEN $4<=click_renewals.amount_minor THEN click_renewals.authorized_at END,
        disabled_at=CASE WHEN NOT $8 THEN click_renewals.disabled_at END,revision=click_renewals.revision+1
        WHERE click_renewals.payer_id=$2 OR click_renewals.authorized_at IS NULL RETURNING workspace_id`,[...ids,plan,amount,settings.due,
          enable?settings.pending:input.action==="downgrade"?"starter":null,enable?input.id:null,enable,settings.acceptance]).then(r=>{if(!r.rowCount) unavailable();});
    }
    await recordChoice(client,actor,{...input,due:settings.due,acceptance:settings.acceptance});
    return {};
  });
}
