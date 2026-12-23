import {transaction} from "../practice/access";
import {database} from "../storage/connection";
import {cardRequest,clickMerchantCredentials,clickPaymentStatus,clickStatusByMerchantReference} from "./click-merchant";
import {applyClickSubscriptionCallback} from "./click-subscriptions";
import {claimCharge,declinedCharge} from "./click-charges";
import type {Payer} from "./click-cards";

const businessDate=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Tashkent",year:"numeric",month:"2-digit",day:"2-digit"});

export async function dispatchCard(actor:Payer,attempt:string){
  if(!attempt) return;
  const claim=await transaction(client=>claimCharge(client,actor,attempt));
  if(!claim) return;
  // A lost response must be reconciled with the original reference before any further debit.
  const result=await cardRequest(claim.creds,"payment",claim.token,{amount:claim.amount,transaction_parameter:attempt}).catch(()=>null);
  if(!result) return;
  if(result.error_code && (process.env.CLICK_DECLINE_CODES??"").split(",").includes(String(result.error_code))){
    await failCharge(attempt,result.error_code);
    return;
  }
  if(result.error_code===0 && result.payment_id && /^[1-9]\d{0,18}$/.test(result.payment_id)){
    await database().pool.query("UPDATE click_card_charges SET document_id=$2 WHERE attempt_id=$1 AND resolved_at IS NULL",[attempt,result.payment_id]);
    await reconcileCard(attempt);
  }
}

async function failCharge(attempt:string,code:number){
  await transaction(async client=>{
    const failed=await client.query(`UPDATE payment_attempts SET internal_status='failed',provider_status='declined',failed_at=$2,updated_at=$2
      WHERE id=$1 AND internal_status='client_action_required' AND payment_id IS NULL RETURNING order_id`,[attempt,new Date().toISOString()]);
    if(!failed.rowCount) return;
    await client.query("UPDATE marketplace_orders SET provider_status='declined' WHERE id=$1",[failed.rows[0].order_id]);
    await declinedCharge(client,attempt,code,new Date());
  });
}

export async function reconcileCard(attempt:string){
  const credentials=clickMerchantCredentials();
  const paid=process.env.CLICK_STATUS_PAID, cancelled=process.env.CLICK_STATUS_CANCELLED;
  if(!credentials || process.env.CLICK_STATUS_RECOVERY_APPROVED!=="true" || !paid || !cancelled ||
    !/^-?\d+$/.test(paid) || !/^-?\d+$/.test(cancelled) || Number(paid)===Number(cancelled)) return;
  const {serviceId}=credentials;
  const c=(await database().pool.query(`SELECT a.amount_minor,c.document_id,c.dispatched_at,p.prepare_id,p.click_transaction_id,p.click_payment_document_id
    FROM click_card_charges c JOIN payment_attempts a ON a.id=c.attempt_id JOIN click_cards b ON b.id=c.card_id
    LEFT JOIN click_shop_payments p ON p.payment_attempt_id=a.id
    WHERE c.attempt_id=$1 AND c.dispatched_at IS NOT NULL AND c.resolved_at IS NULL AND b.service_id=$2`,[attempt,serviceId])).rows[0];
  if(!c) return;
  const match=await clickStatusByMerchantReference(serviceId,attempt,businessDate.format(c.dispatched_at));
  if(!match || (c.document_id && c.document_id!==match.documentId) ||
    (c.click_payment_document_id && c.click_payment_document_id!==match.documentId)) return;
  if(match.status!==Number(paid) && match.status!==Number(cancelled)) return;
  if(await clickPaymentStatus(serviceId,match.documentId)!==match.status) return;
  if(!c.prepare_id && match.status===Number(cancelled)) return failCharge(attempt,match.status);
  if(!c.prepare_id && process.env.CLICK_TOKEN_STATUS_SETTLEMENT!=="true") return;
  await applyClickSubscriptionCallback(serviceId,{error:0,reference:attempt,transactionId:c.click_transaction_id??"token-"+match.documentId,
    paymentDocumentId:match.documentId,prepareId:c.prepare_id,amountMinor:c.amount_minor,providerError:match.status===Number(paid)?0:-9},
    JSON.stringify(match),undefined,transaction,false,{source:c.prepare_id?"merchant_status":"token_status"});
}
