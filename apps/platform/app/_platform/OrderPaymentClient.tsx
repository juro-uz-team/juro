"use client";

import { isTopUp } from "../../config/pricing";
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Check, CircleAlert, Clock3, CreditCard,
  Hourglass, LoaderCircle, RefreshCw, RotateCcw, ShieldCheck, TimerOff, Undo2,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { platformBasePath, type AccountType, type PlatformLocale } from "../../lib/platform/routing";
import { InvoiceNumber, paymentDate, paymentMoney, paymentWords, ReceiptLink } from "./PaymentDetails";

type PaymentView = {
  availability?: { sandboxEnabled?: boolean; clickAvailable?: boolean };
  delivery?: {workspaceName:string;paidThrough?:string;receiptAvailable?:boolean;advanceReceipt?:boolean;
    paymentId?:string;refundedAt?:string;partialRefundMinor?:number;refundReceiptAvailable?:boolean};
  settings?: {enabled:boolean;retry?:string;grace?:string;scheduled?:string;agreedAmount?:number};
  order: {expiresAt?:string;id:string;orderType:string;status:string;totalAmountMinor:number;provider:string|null;providerStatus:string|null;settledAt:string|null};
  invoice: {invoiceNumber:string;status:string;paidAt:string|null}|null;
  items?: {titleRu:string;titleUz:string;titleEn?:string|null;itemType:string}[];
  paymentAttempt: {internalStatus:string;providerStatus:string|null;amountMinor:number;checkoutUrl?:string}|null;
};

const paymentCopy = {
  ru: {currency:"сум",back:"Тариф и платежи",loading:"Проверяем платёж…",missing:"Не удалось загрузить платёж",again:"Проверить статус",billing:"Вернуться к тарифу"},
  uz: {currency:"so‘m",back:"Tarif va to‘lovlar",loading:"To‘lov tekshirilmoqda…",missing:"To‘lovni yuklab bo‘lmadi",again:"Holatni tekshirish",billing:"Tarifga qaytish"},
  en: {currency:"UZS",back:"Plan and billing",loading:"Checking payment…",missing:"We couldn’t load this payment",again:"Check status",billing:"Back to my plan"},
} as const;

function paymentState(view:PaymentView,now:number){
  const {order,paymentAttempt:attempt,invoice,availability}=view;
  if (order.providerStatus==="refunded" || attempt?.providerStatus==="refunded") return "refunded";
  if (order.providerStatus==="fulfilment_review" || attempt?.providerStatus==="reversal_review") return "review";
  if (order.status==="ACTIVE" && (order.orderType==="LEGAL_SERVICE" || invoice?.status==="paid")) return "paid";
  if (attempt?.internalStatus==="failed") return "failed";
  if (order.status==="EXPIRED" || ((order.status==="PRICED" || (attempt?.internalStatus==="client_action_required" && attempt.checkoutUrl)) &&
      order.expiresAt && Date.parse(order.expiresAt)<=now)) return "expired";
  if (availability?.clickAvailable && order.provider==="click" && attempt?.internalStatus==="client_action_required" &&
     attempt.checkoutUrl?.startsWith("https://my.click.uz/services/pay?")) return "hosted";
  return "pending";
}

type OrderPaymentProps={locale:PlatformLocale;accountType:AccountType;orderId:string;workspaceId?:string};

export function OrderPaymentClient(props:OrderPaymentProps){
  return <PaymentResult key={[props.orderId,props.workspaceId,props.locale].join("/")} {...props}/>;
}

function PaymentResult({locale,accountType,orderId,workspaceId}:OrderPaymentProps) {
  const t=paymentWords(locale),copy=paymentCopy[locale];
  const base=platformBasePath(locale,accountType,workspaceId);
  const billing=base+"/billing";
  const [result,setResult]=useState<{view:PaymentView;checked:number}>();
  const [processing,setProcessing]=useState<"FUNDED"|"DECLINED">();
  const [problem,setProblem]=useState(false);
  const [refreshing,setRefreshing]=useState(false);
  const current=useRef<AbortController|null>(null);
  const load=useCallback(()=>{
    current.current?.abort();
    const controller=new AbortController();
    current.current=controller;
    const search=workspaceId?"?workspaceId="+encodeURIComponent(workspaceId):"";
    return fetch("/api/checkout/"+encodeURIComponent(orderId)+search,{cache:"no-store",signal:controller.signal}).then(async res=>{
      if(!res.ok) throw Error();
      const view=await res.json() as PaymentView;
      if(view.order?.id!==orderId) throw Error();
      if(!controller.signal.aborted){
        setResult({view,checked:Date.now()});
        setProblem(false);
      }
    }).catch(()=>{
      if(!controller.signal.aborted) setProblem(true);
    }).finally(()=>{
      if(!controller.signal.aborted) setRefreshing(false);
    });
  },[orderId,workspaceId]);
  useEffect(()=>{
    void load();
    const refresh=()=>{if(!document.hidden) void load();};
    document.addEventListener("visibilitychange",refresh);
    window.addEventListener("pageshow",refresh);
    return ()=>{
      current.current?.abort();
      document.removeEventListener("visibilitychange",refresh);
      window.removeEventListener("pageshow",refresh);
    };
  },[load]);
  const view=result?.view;
  const state=result && paymentState(result.view,result.checked);
  const waiting=state==="pending" || state==="hosted";
  const poll=waiting && view?.order.provider==="click" && view.order.status==="AWAITING_PAYMENT";
  useEffect(()=>{
    if(!poll) return;
    let count=0,stop=false;
    const tick=async()=>{
      if(stop) return;
      if(!document.hidden) await load();
      if(!stop && ++count<12) timer=setTimeout(tick,Math.min(15000,1500*2**count));
    };
    let timer=setTimeout(tick,1500);
    return ()=>{stop=true;clearTimeout(timer);};
  },[poll,load]);
  // A hosted link may expire after polling has slowed down.
  const expiresAt=view?.order.expiresAt;
  useEffect(()=>{
    if(state!=="hosted" || !expiresAt) return;
    const expires=Date.parse(expiresAt);
    if(!Number.isFinite(expires)) return;
    const timer=setTimeout(()=>{
      setResult(old=>old&&{...old,checked:Date.now()});
      void load();
    },Math.min(2147483647,Math.max(0,expires-Date.now()+50)));
    return ()=>clearTimeout(timer);
  },[state,expiresAt,load]);

  async function authorize(outcome:"FUNDED"|"DECLINED"){
    if(processing || !view?.availability?.sandboxEnabled || view.order.provider==="click") return;
    setProcessing(outcome);
    try{
      const response=await fetch("/api/checkout/"+encodeURIComponent(orderId)+"/sandbox-authorize",{
        method:"POST",headers:{"content-type":"application/json","x-juro-csrf":"1"},
        body:JSON.stringify({requestId:crypto.randomUUID(),locale,outcome,...(workspaceId?{workspaceId}:{})}),
      });
      if(!response.ok) throw Error();
      await load();
    }catch{setProblem(true);}finally{setProcessing(undefined);}
  }

  const back=<Link className="payment-back" href={billing}><ArrowLeft size={18}/>{copy.back}</Link>;
  const refresh=<button className="payment-link" type="button" onClick={()=>{setRefreshing(true);void load();}} disabled={refreshing}>
    <RefreshCw className={refreshing?"spin":""} size={17}/>{refreshing?copy.loading:copy.again}
  </button>;
  if(!view || !state) return <section className="payment-result">{back}
    <div className="payment-wait" role={problem?"alert":"status"}>
      {problem?<><CircleAlert/><h1>{copy.missing}</h1>{refresh}</>:<><LoaderCircle className="spin"/>{copy.loading}</>}
    </div></section>;

  const {order,delivery,invoice,settings}=view;
  const click=order.provider==="click";
  const isSandbox=!click && view.availability?.sandboxEnabled;
  const active=state==="paid",refunded=state==="refunded";
  const item=view.items?.[0];
  const pack=isTopUp(item?.itemType??"");
  const itemName=locale==="ru"?item?.titleRu:locale==="uz"?item?.titleUz:item?.titleEn;
  const amount=new Intl.NumberFormat(locale==="en"?"en-GB":"ru-UZ",{maximumFractionDigits:2}).format(order.totalAmountMinor/100);
  const titles={
    paid:delivery?.partialRefundMinor?t("Частичный возврат","Qisman qaytarildi","Partially refunded")
      :t("Оплата подтверждена","To‘lov tasdiqlandi","Payment confirmed"),
    refunded:t("Деньги возвращены","Pul qaytarildi","Payment refunded"),
    failed:t("Оплата отклонена","To‘lov rad etildi","Payment declined"),
    expired:t("Срок оплаты истёк","To‘lov muddati tugadi","Payment link expired"),
    review:t("Платёж на проверке","To‘lov tekshirilmoqda","Payment under review"),
    hosted:t("Завершите оплату","To‘lovni yakunlang","Complete your payment"),
    pending:t("Ожидаем подтверждения","Tasdiq kutilmoqda","Awaiting confirmation"),
  };
  const note=refunded?t("Вся сумма возвращена на исходный способ оплаты.","To‘liq summa dastlabki to‘lov vositasiga qaytarildi.","The full amount was returned to your original payment method.")
    :active&&delivery?.partialRefundMinor?t("Возвращено","Qaytarildi","Refunded")+" "+paymentMoney(delivery.partialRefundMinor,locale)
    :state==="expired"&&pack?t("Для оплаты выберите пакет заново.","To‘lash uchun paketni qayta tanlang.","Choose the pack again to get a new link.")
    :state==="expired"?t("Для оплаты выберите тариф заново.","To‘lash uchun tarifni qayta tanlang.","Choose a plan again to get a new link.")
    :state==="failed"?t("Проверьте способ оплаты или выберите другой.","To‘lov usulini tekshiring yoki boshqasini tanlang.","Check your payment method or choose a different one.")
    :state==="review"?t("Проверяем платёж. Повторно платить не нужно.","To‘lov tekshirilmoqda. Qayta to‘lamang.","We’re checking the payment. No need to pay again.")
    :state==="hosted"?t("Если вы уже оплатили, проверьте статус.","Agar to‘lagan bo‘lsangiz, holatini tekshiring.","Already paid? Check the status below.")
    :!active&&click?t("Ждём ответ от CLICK. Не повторяйте платёж.","CLICK javobini kutyapmiz. Qayta to‘lamang.","Waiting for CLICK. Please don’t pay again.") : null;
  const Mark={paid:Check,refunded:Undo2,failed:CircleAlert,expired:TimerOff,review:ShieldCheck,hosted:CreditCard,pending:Hourglass}[state];
  const retry=state==="failed"&&click&&view.availability?.clickAvailable&&order.orderType==="SUBSCRIPTION";
  const paidAt=invoice?.paidAt??order.settledAt;
  const receiptId=delivery?.paymentId;
  const receiptKind=delivery?.advanceReceipt?"advance":delivery?.receiptAvailable?"sale":null;
  const date=(iso:string)=><time dateTime={iso}>{paymentDate(iso,locale)} <small>UTC+5</small></time>;
  return <section className="payment-result" data-state={state} aria-labelledby="payment-heading">
    {back}
    <article className="payment-paper">
      <header className="payment-outcome" role="status">
        <div className="payment-seal" aria-hidden="true"><Mark size={32} strokeWidth={2.4}/></div>
        <h1 id="payment-heading">{titles[state]}</h1>
        <p className="payment-total">{amount} <span>{copy.currency}</span></p>
        {note&&<p className="payment-outcome-note">{note}</p>}
      </header>
      <div className="payment-tear" aria-hidden="true"/>
      <dl className="payment-facts">
        {itemName && <div><dt>{item?.itemType==="SUBSCRIPTION_PERIOD"?t("Тариф","Tarif","Plan"):t("Покупка","Xarid","Purchase")}</dt><dd>{itemName}</dd></div>}
        {click&&<div><dt>{t("Способ оплаты","To‘lov usuli","Payment method")}</dt><dd className="payment-provider"><CreditCard size={17}/>CLICK</dd></div>}
        {invoice?.invoiceNumber&&<div><dt>{t("Счёт","Hisob","Invoice")}</dt><dd><InvoiceNumber value={invoice.invoiceNumber} locale={locale}/></dd></div>}
        {delivery?.workspaceName&&<div><dt>{t("Рабочее пространство","Ish maydoni","Workspace")}</dt><dd>{delivery.workspaceName}</dd></div>}
        {(active||refunded)&&paidAt&&<div><dt>{t("Дата оплаты","To‘lov sanasi","Paid on")}</dt><dd>{date(paidAt)}</dd></div>}
        {refunded&&delivery?.refundedAt&&<div><dt>{t("Дата возврата","Qaytarilgan sana","Refunded on")}</dt><dd>{date(delivery.refundedAt)}</dd></div>}
        {active&&delivery?.paidThrough&&<div><dt>{pack?t("Пакет действует до","Paket muddati","Pack expires"):t("Оплачено до","Amal qiladi","Paid through")}</dt><dd>{date(delivery.paidThrough)}</dd></div>}
        {active&&!pack&&delivery?.paidThrough&&settings&&<div><dt>{t("Автопродление","Avtomatik uzaytirish","Auto-renewal")}</dt>
          <dd>{settings.enabled?t("Включено","Yoqilgan","On"):t("Отключено","O‘chirilgan","Off")}</dd></div>}
        {active&&!pack&&settings?.enabled&&settings.scheduled&&settings.agreedAmount&&<div>
          <dt>{t("Следующее списание","Keyingi to‘lov","Next charge")}</dt>
          <dd>{paymentMoney(settings.agreedAmount,locale)} · {date(settings.scheduled)}</dd></div>}
        {state==="failed"&&settings?.grace&&<div><dt>{t("Доступ до","Amal qiladi","Access until")}</dt><dd>{date(settings.grace)}</dd></div>}
        {state==="failed"&&settings?.retry&&<div><dt>{t("Повторная попытка","Qayta urinish","Next attempt")}</dt><dd>{date(settings.retry)}</dd></div>}
      </dl>
      {problem && <p role="alert" className="payment-notice">{t("Не удалось обновить статус. Попробуйте ещё раз.","Holat yangilanmadi. Qayta urining.","Couldn’t refresh the status. Try again.")}</p>}
      <footer className="payment-next">
        {isSandbox&&!active&&!refunded&&<div className="payment-sandbox">
          <strong>{t("Тест без списания","Sinov to‘lovi","Test without a charge")}</strong>
          <button disabled={!!processing} onClick={()=>void authorize("FUNDED")}>{t("Подтвердить","Tasdiqlash","Approve")}</button>
          <button disabled={!!processing} onClick={()=>void authorize("DECLINED")}>{t("Отклонить","Rad etish","Decline")}</button>
        </div>}
        {state==="hosted"?<a className="payment-cta" href={view.paymentAttempt?.checkoutUrl}>
          {t("Перейти в CLICK","CLICK orqali","Open CLICK")}<ArrowUpRight size={18}/></a>
          :retry?<Link className="payment-cta" href={settings?.grace || (order.expiresAt && Date.parse(order.expiresAt)<=result.checked)
            ?billing:base+"/checkout/"+encodeURIComponent(orderId)}>{t("Повторить оплату","Qayta to‘lash","Try again")}<RotateCcw size={17}/></Link>
          :<Link className="payment-cta" href={billing}>{copy.billing}<ArrowRight size={18}/></Link>}
        {(active||refunded||state==="review")&&receiptId&&receiptKind&&<ReceiptLink kind={receiptKind} paymentId={receiptId} locale={locale} refunded={refunded}/>}
        {refunded&&receiptId&&delivery?.refundReceiptAvailable&&<ReceiptLink kind="refund" paymentId={receiptId} locale={locale}/>}
        {(waiting||state==="review"||problem)&&refresh}
      </footer>
    </article>
    {(waiting || state==="review")&&click&&<p className="payment-check"><Clock3 size={15}/>{t("Последняя проверка","Oxirgi tekshiruv","Last checked")} {new Intl.DateTimeFormat(locale,{timeZone:"Asia/Tashkent",timeStyle:"medium"}).format(result.checked)}</p>}
  </section>;
}
