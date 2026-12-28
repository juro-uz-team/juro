"use client";

import { Check, ChevronDown, ChevronRight, CircleAlert, Clock3, History, LifeBuoy, LoaderCircle, ReceiptText, Undo2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import type { PlatformLocale } from "../../lib/platform/routing";
import { Select } from "../_components/Select";
import { PaymentDialog } from "./PaymentControls";
import { paymentDate, paymentWords, ReceiptLink } from "./PaymentDetails";

export type PaymentRow = {
  id:string; amountMinor:number; createdAt:string; status:string; clickPurchase:boolean;
  orderId?:string; invoiceNumber?:string; titleRu?:string; titleUz?:string; titleEn?:string;
  refundStatus:string|null; refundTicketId:string|null; refundedAt?:string; partialRefundMinor?:number; providerStatus?:string;
  receiptType?:"advance"|"sale"|null; saleReceiptLookup?:boolean;
  fiscalReceipts?:{kind:"sale"|"refund";seller:"juro"|"lawyer"|"combined"}[]|null;
};
type HistoryProps={
  locale:PlatformLocale;workspaceId:string;payments:PaymentRow[];base:string;
  money:(minor:number)=>string;refresh:()=>void;
};

function RefundDialog({locale,payment,workspaceId,money,close,sent}:Pick<HistoryProps,"locale"|"workspaceId"|"money"> & {
  payment:PaymentRow; close:()=>void; sent:()=>void;
}){
  const t=paymentWords(locale);
  const [tickets,setTickets]=useState<{id:string;subject:string}[]>([]);
  const [ticket,setTicket]=useState("");
  const [reason,setReason]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  useEffect(()=>{
    const request=new AbortController();
    void fetch("/api/platform/support-tickets?refund=1",{
      cache:"no-store", headers:{"x-juro-workspace-id":workspaceId}, signal:request.signal,
    }).then(async response=>{
      if(!response.ok) return;
      const body=await response.json();
      if(!request.signal.aborted && Array.isArray(body.tickets)) setTickets(body.tickets);
    }).catch(()=>{});
    return ()=>request.abort();
  },[workspaceId]);
  const title=t("Запрос на возврат","Qaytarim so‘rovi","Request a refund");
  async function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy||reason.trim().length<10) return;
    setBusy(true);
    setError(false);
    try{
      const response=await fetch("/api/platform/support-tickets",{
        method:"POST",headers:{"content-type":"application/json","x-juro-csrf":"1","x-juro-workspace-id":workspaceId},
        body:JSON.stringify({category:"tariff",severity:"normal",locale,paymentId:payment.id,
          message:reason.trim(),...(ticket?{ticketId:ticket}:{}),subject:title}),
      });
      if(!response.ok) throw Error();
      sent();
    }catch{setError(true);setBusy(false);}
  }
  return <PaymentDialog locale={locale} close={close}>
    <form className="pay-stack" onSubmit={send} aria-busy={busy}>
      <div className="pay-brand"><LifeBuoy size={19}/>JURO</div>
      <h2 id="pay-title">{title}</h2>
      <div className="pay-price">
        <span>{payment.invoiceNumber||paymentDate(payment.createdAt,locale)}</span>
        <strong>{money(payment.amountMinor)}</strong>
      </div>
      {tickets.length>0&&<label className="pay-field">{t("Обращение","Murojaat","Support ticket")}
        <Select value={ticket} onChange={e=>setTicket(e.target.value)} disabled={busy} aria-label={t("Обращение","Murojaat","Support ticket")}>
          <option value="">{t("Создать обращение","Yangi murojaat","New ticket")}</option>
          {tickets.map(row=><option key={row.id} value={row.id}>{row.subject}</option>)}
        </Select>
      </label>}
      <label className="pay-field">{t("Причина возврата","Qaytarish sababi","Reason for the refund")}
        <textarea value={reason} onChange={event=>setReason(event.target.value)} disabled={busy} required minLength={10} maxLength={8000}
          rows={4} aria-describedby="refund-hint"/>
      </label>
      <p id="refund-hint">{t("Минимум 10 символов. Не указывайте данные карты и коды из SMS.",
        "Kamida 10 ta belgi. Karta ma’lumotlari yoki SMS kodlarini yozmang.",
        "Use at least 10 characters. Leave out card details and SMS codes.")}</p>
      {error&&<p role="alert">{t("Не удалось отправить запрос. Попробуйте ещё раз.","So‘rovni yuborib bo‘lmadi. Qayta urining.","Couldn’t send your request. Try again.")}</p>}
      <div className="pay-actions">
        <button className="pay-main" type="submit" disabled={busy||reason.trim().length<10}>{busy&&<LoaderCircle className="spin"/>}
          {t("Отправить запрос","So‘rov yuborish","Submit request")}</button>
        <button type="button" onClick={close} disabled={busy}>{t("Отмена","Bekor qilish","Cancel")}</button>
      </div>
    </form>
  </PaymentDialog>;
}

export function PaymentHistory({locale,workspaceId,payments,base,money,refresh}:HistoryProps){
  const t=paymentWords(locale);
  const [expanded,setExpanded]=useState(false);
  const [request,setRequest]=useState<PaymentRow>();
  const [sent,setSent]=useState("");
  const refundLabels: Record<string, string> = {
    requested:t("Запрос на возврат","Qaytarim so‘rovi","Refund requested"),
    declined:t("В возврате отказано","Qaytarim rad etildi","Refund declined"),
    processing:t("Возврат в работе","Pul qaytarilmoqda","Processing refund"),
    review:t("Возврат на проверке","Qaytarim tekshirilmoqda","Refund under review"),
  };
  const visible=expanded?payments:payments.slice(0,3);
  return <section className="payment-history" id="payment-history" aria-labelledby="history-title">
    <header><History size={20} aria-hidden="true"/>
      <h2 id="history-title">{t("История платежей","To‘lovlar tarixi","Payment history")}</h2>
    </header>
    <ul id="payment-rows">
      {visible.map(p=>{
        const returned=p.status==="refunded" || p.refundStatus==="refunded";
        const paid=p.status==="settled" || p.status==="paid";
        const failed=["failed","cancelled","declined"].includes(p.status);
        const review=p.providerStatus==="fulfilment_review";
        const state=returned||p.partialRefundMinor?"refunded":review?"review":paid?"paid":failed?"failed":"pending";
        const Icon=state==="refunded"?Undo2:review?Clock3:paid?ReceiptText:failed?CircleAlert:Clock3;
        const status=returned?t("Возвращён","Qaytarildi","Refunded")
          :p.partialRefundMinor?t("Возвращено","Qaytarildi","Refunded")+" "+money(p.partialRefundMinor)
          :review?t("На проверке","Tekshirilmoqda","Under review"):paid?t("Оплачен","To‘langan","Paid")
          :failed?t("Не оплачен","To‘lanmagan","Unpaid"):t("В обработке","Jarayonda","Processing");
        const title=(locale==="ru"?p.titleRu:locale==="uz"?p.titleUz:p.titleEn)||t("Платёж JURO","JURO to‘lovi","JURO payment");
        const at=returned&&p.refundedAt?p.refundedAt:p.createdAt;
        return <li className="payment-entry" data-state={state} key={p.id}>
          <span className="payment-entry-icon"><Icon aria-hidden="true" size={21}/></span>
          <div className="payment-entry-info">
            <h3>{title}</h3>
            <div>{p.clickPurchase&&<><span>CLICK</span><span aria-hidden="true">·</span></>}
              <time dateTime={at}>{paymentDate(at,locale)}</time>
            </div>
          </div>
          <div className="payment-entry-value">
            <strong>{money(p.amountMinor)}</strong>
            <span className="payment-tag">{state==="paid"?<Check size={14}/>:<Icon size={14}/>}{status}</span>
          </div>
          <div className="payment-entry-actions">
            {p.receiptType==="advance"&&(paid||returned)&&<ReceiptLink paymentId={p.id} kind="advance" refunded={returned} locale={locale}/>}
            {p.saleReceiptLookup && p.status==="settled" && !p.fiscalReceipts?.length && <ReceiptLink paymentId={p.id} kind="sale" locale={locale}/>}
            {p.fiscalReceipts?.map(({kind,seller})=><ReceiptLink key={kind+seller} paymentId={p.id} kind={kind} seller={seller} locale={locale}/>)}
            {p.orderId&&<Link className="payment-link payment-more" href={base+"/orders/"+encodeURIComponent(p.orderId)+"/payment"}
              aria-label={t("Детали платежа","To‘lov tafsilotlari","Payment details")+" "+(p.invoiceNumber??title)}>
              {t("Детали","Batafsil","Details")}<ChevronRight size={16}/>
            </Link>}
            {!returned && (p.refundStatus && p.refundTicketId ?
              <Link className="payment-help" href={base+"/help?ticket="+encodeURIComponent(p.refundTicketId)+"#help-support"}>
                <LifeBuoy size={16}/>{refundLabels[p.refundStatus]??refundLabels.review}
              </Link> : p.id===sent?<span role="status">{t("Запрос отправлен","So‘rov yuborildi","Request sent")}</span>
              : p.status==="settled"&&p.clickPurchase&&<button type="button" className="payment-help" onClick={()=>setRequest(p)}>
                <LifeBuoy size={16}/>{t("Запросить возврат","Qaytarim so‘rash","Request refund")}
              </button>)}
          </div>
        </li>;
      })}
    </ul>
    {payments.length>3&&<button type="button" className="payment-expand" onClick={()=>setExpanded(!expanded)} aria-expanded={expanded} aria-controls="payment-rows">
      {expanded?t("Свернуть","Yig‘ish","Show less"):t("Показать ещё","Yana ko‘rsatish","Show more")+" ("+(payments.length-3)+")"}<ChevronDown size={17}/>
    </button>}
    {request&&<RefundDialog payment={request} workspaceId={workspaceId} money={money} locale={locale} close={()=>setRequest(undefined)}
      sent={()=>{setSent(request.id);setRequest(undefined);refresh();}}/>}
  </section>;
}
