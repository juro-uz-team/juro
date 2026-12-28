"use client";

import { WorkspaceTitle } from "./WorkspaceTitle";

/* eslint-disable react-hooks/set-state-in-effect -- the order is intentionally read from the authenticated API */

import { ArrowLeft, Check, CircleAlert, FileCheck2, LoaderCircle, LockKeyhole } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { platformBasePath, type AccountType, type PlatformLocale } from "../../lib/platform/routing";

import {CheckoutPayment, type LinkedCardChoice} from "./PaymentControls";
import {paymentWords} from "./PaymentDetails";
import type {Settings} from "../../lib/billing/click-cards";
type CheckoutView = {
  workspaceId?:string;
  availability?:{clickAvailable?:boolean};
  settings?:Settings;
  order: { plan:string;prepaidDifference:number;id: string; status: string; totalAmountMinor: number; currency: string; expiresAt: string | null; provider: string | null };
  items: Array<{ itemType:string;id: string; titleRu: string; titleUz: string; titleEn?: string | null; baseAmountMinor: number; taxAmountMinor: number; totalAmountMinor: number }>;
  pricingSnapshot: { id: string; juroBaseAmountMinor: number; juroVatAmountMinor: number; clientTotalMinor: number } | null;
  invoice: { invoiceNumber: string; status: string; dueAt: string | null } | null;
  paymentAttempt: { internalStatus: string; checkoutUrl: string | null } | null;
  delivery?: { workspaceName: string; through: string | null };
};

const checkoutCopy = {
  ru: { currency: "сум", missing: "Заказ не найден.", confirmFailed: "Подтверждение не выполнено.", loading: "Загружаем расчёт…", back: "К тарифам", opening: "Открываем оплату…", title: "Проверьте расчёт", description: "Цена зафиксирована в неизменяемом снимке. Оплата не активирует подписку до подтверждённого события провайдера.", order: "Заказ", subscription: "Подписка JURO", cost: "Стоимость", tax: "Налог", total: "Итого к оплате", invoice: "Счёт", renewal: "Порядок продления", renewalLegend: "Выберите порядок продления", oneTime: "Один платёж", oneTimeDescription: "Без автоматического продления", autoRenew: "Автопродление", autoRenewDescription: "Требует отдельного согласия и может быть отключено", consent: "Я проверил сумму и подтверждаю выбранный порядок продления.", action: "Подтвердить и перейти к оплате", note: "Staging использует тестовый провайдер: реальные деньги не списываются." },
  uz: { currency: "so‘m", missing: "Buyurtma topilmadi.", confirmFailed: "Tasdiqlash bajarilmadi.", loading: "Hisob-kitob yuklanmoqda…", back: "Tariflarga", opening: "To‘lov ochilmoqda…", title: "Hisob-kitobni tekshiring", description: "Narx o‘zgarmas suratda qayd etilgan. Provayder tasdiqlagan hodisagacha obuna faollashmaydi.", order: "Buyurtma", subscription: "JURO obunasi", cost: "Narx", tax: "Soliq", total: "Jami to‘lov", invoice: "Hisob", renewal: "Uzaytirish tartibi", renewalLegend: "Uzaytirish tartibini tanlang", oneTime: "Bir martalik to‘lov", oneTimeDescription: "Avtomatik uzaytirishsiz", autoRenew: "Avtomatik uzaytirish", autoRenewDescription: "Alohida rozilik talab qiladi va o‘chirilishi mumkin", consent: "Summani tekshirdim va tanlangan uzaytirish tartibini tasdiqlayman.", action: "Tasdiqlash va to‘lovga o‘tish", note: "Staging sinov provayderidan foydalanadi: haqiqiy pul yechilmaydi." },
  en: { currency: "UZS", missing: "Order not found.", confirmFailed: "We could not confirm this order.", loading: "Loading your order…", back: "Back to plans", opening: "Opening payment…", title: "Review your order", description: "The price is stored in an immutable snapshot. Your subscription activates only after a verified provider event.", order: "Order", subscription: "JURO subscription", cost: "Price", tax: "Tax", total: "Total due", invoice: "Invoice", renewal: "Renewal preference", renewalLegend: "Choose a renewal preference", oneTime: "One-time payment", oneTimeDescription: "No automatic renewal", autoRenew: "Automatic renewal", autoRenewDescription: "Requires separate consent and can be disabled", consent: "I have reviewed the amount and confirm my selected renewal preference.", action: "Confirm and continue to payment", note: "Staging uses a test provider. No real money is charged." },
} as const;

function money(value: number, locale: PlatformLocale) {
  const numberLocale = { ru: "ru-RU", uz: "uz-UZ", en: "en-GB" }[locale];
  return `${new Intl.NumberFormat(numberLocale, { maximumFractionDigits: 2 }).format(value / 100)} ${checkoutCopy[locale].currency}`;
}

type CheckoutProps={locale:PlatformLocale;accountType:AccountType;orderId:string;workspaceId?:string};

export function CheckoutClient(props:CheckoutProps) {
  return <CheckoutOrder key={[props.workspaceId,props.orderId,props.locale].join("/")} {...props}/>;
}

function CheckoutOrder({ locale, accountType, orderId, workspaceId }: CheckoutProps) {
  const copy = checkoutCopy[locale];
  const t=paymentWords(locale);
  const router = useRouter();
  const basePath = platformBasePath(locale, accountType, workspaceId);
  const resultPath=basePath+"/orders/"+encodeURIComponent(orderId)+"/payment";
  const [view, setView] = useState<CheckoutView | null>(null);
  const [linked,setLinked]=useState<LinkedCardChoice>();
  const [expired,setExpired]=useState(false);
  const request=useRef<AbortController|null>(null);
  const [accepted, setAccepted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (notice="") => {
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller;
    setLoading(true);
    setError(notice);
    try {
      const workspaceQuery = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
      const response = await fetch(`/api/checkout/${encodeURIComponent(orderId)}${workspaceQuery}`, { cache: "no-store",signal:controller.signal });
      const body = await response.json() as CheckoutView;
      if (!response.ok || body.order?.id!==orderId) throw new Error();
      if(!controller.signal.aborted) {
        setExpired(Boolean(body.order.expiresAt&&Date.parse(body.order.expiresAt)<=Date.now()));
        setView(body);
      }
    } catch {
      if(!controller.signal.aborted) {setView(null);setError(copy.missing);}
    } finally {
      if(!controller.signal.aborted) setLoading(false);
    }
  }, [copy.missing, orderId, workspaceId]);
  useEffect(() => { void load();return ()=>request.current?.abort(); }, [load]);
  const showResult=view && ((view.order.status==="AWAITING_PAYMENT"&&view.paymentAttempt?.internalStatus!=="failed")
    ||view.order.status==="ACTIVE"||view.order.status==="EXPIRED"||view.order.provider==="click"&&expired);
  useEffect(()=>{
    if(showResult) router.replace(resultPath);
  },[showResult,router,resultPath]);
  const expiresAt=view?.order.expiresAt;
  useEffect(()=>{
    if(!expiresAt||showResult||submitting) return;
    const remaining=Date.parse(expiresAt)-Date.now();
    if(!Number.isFinite(remaining)||remaining>2147483600) return;
    const timer=setTimeout(()=>setExpired(true),Math.max(0,remaining+10));
    return ()=>clearTimeout(timer);
  },[expiresAt,showResult,submitting]);

  async function confirm(cardId?:string,consent?:object) {
    if (!view || submitting || expired || (!view.settings && !accepted)) return;
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch(`/api/checkout/${encodeURIComponent(orderId)}/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-juro-csrf": "1" },
        body: JSON.stringify({ requestId: crypto.randomUUID(), locale, accountType, cardId,consent,renewalMode: consent ? "AUTO_RENEW":"ONE_TIME", paymentMethod: view.order.provider === "click" ? "CLICK" : "SANDBOX_CARD", ...(workspaceId ? { workspaceId } : {}) }),
      });
      const body = await response.json() as { error?: string; code?: string; redirectUrl?: string };
      if (!response.ok) {
        if(response.status>=500) throw new Error();
        setError(body.error || copy.confirmFailed);
        setSubmitting(false);
        return;
      }
      if (body.redirectUrl) {
        const url = new URL(body.redirectUrl);
        if(url.origin===window.location.origin && url.pathname.endsWith("/orders/"+orderId+"/payment")) {router.push(url.pathname+url.search);return;}
        if (url.origin !== "https://my.click.uz" || url.pathname !== "/services/pay") throw new Error(copy.confirmFailed);
        window.location.assign(url.href);
        return;
      }
      router.push(resultPath);
    } catch {
      // A charge may already be in flight. Re-read the order before offering another action.
      await load(copy.confirmFailed);
      setSubmitting(false);
    }
  }

  const back=<Link className="payment-back" href={basePath+"/billing"}><ArrowLeft size={18}/>{copy.back}</Link>;
  if (loading || showResult) return <div className="pay-loading" role="status" id="pay-title"><LoaderCircle className="spin"/>{showResult?copy.opening:copy.loading}</div>;
  const item = view?.items[0];
  const checkoutWorkspace = view?.workspaceId ?? workspaceId;
  if(!view || (view.order.provider==="click"&&(!view.availability?.clickAvailable||!view.settings||!item||!checkoutWorkspace))){
    return <section className="pay-checkout">
      <div className="pay-stack pay-unavailable">
        <CircleAlert size={28}/><h2 id="pay-title" role="alert">
          {error||t("Оплата сейчас недоступна","Hozir to‘lov mavjud emas","Checkout is currently unavailable")}
        </h2>
        {!view&&<button type="button" className="pay-main" onClick={()=>void load()}>{t("Попробовать снова","Qayta urinish","Try again")}</button>}
        {back}
      </div>
    </section>;
  }
  if(view.settings && item && view.order.provider==="click" && checkoutWorkspace){
    return <section className="pay-checkout">
      {back}
      <CheckoutPayment locale={locale} workspaceId={checkoutWorkspace} settings={view.settings}
      linked={linked} refresh={choice=>{setLinked(choice);void load();}}
      total={view.order.totalAmountMinor} through={view.delivery?.through??null} kind={item.itemType} plan={view.order.plan}
      prepaid={view.order.prepaidDifference} workspace={view.delivery?.workspaceName??""}
      title={(locale==="ru"?item.titleRu:locale==="uz"?item.titleUz:item.titleEn)||copy.subscription}
      busy={submitting} error={error} pay={confirm}/>
    </section>;
  }
  const snapshot = view.pricingSnapshot;
  const date = new Intl.DateTimeFormat(locale, {timeZone:"Asia/Tashkent",dateStyle:"long"});
  const paidThrough = {ru:"Расчётный срок до",uz:"Taxminiy muddat",en:"Estimated paid-through date"}[locale];
  return <section className="checkout-workspace workspace-page">
    <Link className="checkout-back" href={`${basePath}/billing`}><ArrowLeft aria-hidden="true"/>{copy.back}</Link>
    <WorkspaceTitle icon={<LockKeyhole />} title={copy.title} description={copy.description} />
    {view.delivery && <p>{view.delivery.workspaceName}{view.delivery.through && <> · {paidThrough} <time dateTime={view.delivery.through}>{date.format(new Date(view.delivery.through))}</time></>}</p>}
    {error && <p className="billing-error" role="alert"><CircleAlert/>{error}</p>}
    <div className="checkout-grid">
      <article className="checkout-summary"><div className="checkout-title"><FileCheck2/><div><small>{copy.order}</small><h2>{item ? (locale === "ru" ? item.titleRu : locale === "uz" ? item.titleUz : item.titleEn || copy.subscription) : copy.subscription}</h2></div></div><dl><div><dt>{copy.cost}</dt><dd>{money(snapshot?.juroBaseAmountMinor ?? 0, locale)}</dd></div><div><dt>{copy.tax}</dt><dd>{money(snapshot?.juroVatAmountMinor ?? 0, locale)}</dd></div><div className="checkout-total"><dt>{copy.total}</dt><dd>{money(snapshot?.clientTotalMinor ?? view.order.totalAmountMinor, locale)}</dd></div></dl><p className="checkout-invoice">{copy.invoice}: <strong>{view.invoice?.invoiceNumber ?? "—"}</strong></p></article>
      <article className="checkout-confirm"><h2>{copy.oneTime}</h2><p>{copy.oneTimeDescription}</p><label className="checkout-consent"><input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)}/><span>{money(view.order.totalAmountMinor, locale)}</span></label><button type="button" disabled={!accepted || submitting} onClick={() => void confirm()}>{submitting ? <LoaderCircle className="spin"/> : <Check/>}{copy.action}</button>{view.order.provider !== "click" && <p className="checkout-note">{copy.note}</p>}</article>
    </div>
  </section>;
}
