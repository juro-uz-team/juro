"use client";

import { WorkspaceTitle } from "./WorkspaceTitle";

/* eslint-disable react-hooks/set-state-in-effect -- provider-confirmed order state is read after every action */

import { ArrowLeft, CheckCircle2, CircleAlert, CreditCard, LoaderCircle, RotateCcw, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { platformBasePath, type AccountType, type PlatformLocale } from "../../lib/platform/routing";

type PaymentView = {
  availability?: { sandboxEnabled?: boolean };
  delivery?: { workspaceName: string; paidThrough?: string; receiptAvailable?: boolean; advanceReceipt?: boolean };
  settings?: { enabled: boolean; retry?: string; grace?: string };
  order: { expiresAt?:string; id: string; orderType: string; status: string; totalAmountMinor: number; provider: string | null; providerStatus: string | null; settledAt: string | null };
  invoice: { invoiceNumber: string; status: string; paidAt: string | null } | null;
  paymentAttempt: { internalStatus: string; providerStatus: string | null; amountMinor: number; checkoutUrl?: string } | null;
};

const paymentCopy = {
  ru: { currency: "сум", missing: "Заказ не найден.", providerRejected: "Провайдер отклонил запрос.", loading: "Проверяем статус оплаты…", back: "Тариф и платежи", confirmed: "Оплата подтверждена", declined: "Оплата отклонена", confirmation: "Подтверждение оплаты", serviceActive: "Услуга активирована после проверенного серверного события. Создано обязательство перед юристом; выплата остаётся на безопасном hold до settlement.", subscriptionActive: "Подписка активирована только после проверенного серверного события. Платёж и проводки сохранены.", stagingDescription: "В staging можно проверить успешный и отклонённый сценарии без списания реальных денег.", amount: "Сумма", invoice: "Счёт", status: "Статус", paid: "Оплачен", rejected: "Отклонён", pending: "Ожидает подтверждения", returnToBilling: "Вернуться к тарифу", repeatTest: "Повторить тест", chooseProvider: "Выберите ответ провайдера", sandboxDescription: "Кнопка отправляет подписанное серверное событие через тот же обработчик, который активирует подписку.", testPay: "Тест: оплатить", testDecline: "Тест: отклонить", awaitingProvider: "Ожидаем платёжного провайдера", awaitingDescription: "Статус обновится только после проверенного webhook. Перезагрузите страницу позже.", checkAgain: "Проверить снова" },
  uz: { currency: "so‘m", missing: "Buyurtma topilmadi.", providerRejected: "Provayder so‘rovni rad etdi.", loading: "To‘lov holati tekshirilmoqda…", back: "Tarif va to‘lovlar", confirmed: "To‘lov tasdiqlandi", declined: "To‘lov rad etildi", confirmation: "To‘lovni tasdiqlash", serviceActive: "Xizmat tekshirilgan server hodisasidan keyin faollashdi. Yurist oldidagi majburiyat yaratildi; to‘lov settlementgacha xavfsiz hold’da.", subscriptionActive: "Obuna faqat tekshirilgan server hodisasidan keyin faollashtirildi. To‘lov va yozuvlar saqlandi.", stagingDescription: "Stagingda haqiqiy pul yechmasdan muvaffaqiyatli va rad etilgan ssenariylarni tekshirish mumkin.", amount: "Summa", invoice: "Hisob", status: "Holat", paid: "To‘langan", rejected: "Rad etilgan", pending: "Tasdiqlash kutilmoqda", returnToBilling: "Tarifga qaytish", repeatTest: "Sinovni takrorlash", chooseProvider: "Provayder javobini tanlang", sandboxDescription: "Tugma obunani faollashtiradigan ayni ishlovchi orqali imzolangan server hodisasini yuboradi.", testPay: "Sinov: to‘lash", testDecline: "Sinov: rad etish", awaitingProvider: "To‘lov provayderi kutilmoqda", awaitingDescription: "Holat faqat tekshirilgan webhookdan keyin yangilanadi. Sahifani keyinroq yangilang.", checkAgain: "Qayta tekshirish" },
  en: { currency: "UZS", missing: "Order not found.", providerRejected: "The payment provider declined the request.", loading: "Checking payment status…", back: "Billing and payments", confirmed: "Payment confirmed", declined: "Payment declined", confirmation: "Payment confirmation", serviceActive: "The service was activated only after a verified server event. The lawyer obligation has been recorded and the payout remains safely on hold until settlement.", subscriptionActive: "The subscription was activated only after a verified server event. The payment and ledger entries have been recorded.", stagingDescription: "In staging, you can test approved and declined outcomes without charging real money.", amount: "Amount", invoice: "Invoice", status: "Status", paid: "Paid", rejected: "Declined", pending: "Awaiting confirmation", returnToBilling: "Back to billing", repeatTest: "Run another test", chooseProvider: "Choose the provider response", sandboxDescription: "This sends a signed server event through the same handler used to activate a subscription.", testPay: "Test: approve", testDecline: "Test: decline", awaitingProvider: "Waiting for the payment provider", awaitingDescription: "The status changes only after a verified webhook. Check again later.", checkAgain: "Check again" },
} as const;

function money(value: number, locale: PlatformLocale) {
  const numberLocale = { ru: "ru-RU", uz: "uz-UZ", en: "en-GB" }[locale];
  return `${new Intl.NumberFormat(numberLocale, { maximumFractionDigits: 2 }).format(value / 100)} ${paymentCopy[locale].currency}`;
}

export function OrderPaymentClient({ locale, accountType, orderId, workspaceId }: { locale: PlatformLocale; accountType: AccountType; orderId: string; workspaceId?: string }) {
  const copy = paymentCopy[locale];
  const text = (ru:string,uz:string,en:string) => ({ru,uz,en})[locale];
  const date = (value:string) => new Intl.DateTimeFormat(locale, {
    timeZone:"Asia/Tashkent",dateStyle:"medium",timeStyle:"short",
  }).format(new Date(value)) + " (UTC+5)";
  const [checkedAt,setCheckedAt]=useState(0);
  const [view, setView] = useState<PaymentView | null>(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState<"FUNDED" | "DECLINED" | "">("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const workspaceQuery = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
      const response = await fetch(`/api/checkout/${encodeURIComponent(orderId)}${workspaceQuery}`, { cache: "no-store" });
      const body = await response.json() as PaymentView & { code?: string; error?: string };
      if (!response.ok || !body.order) throw new Error(body.error || copy.missing);
      setCheckedAt(Date.now());
      setView(body);
    } catch (value) { setError(value instanceof Error ? value.message : String(value)); }
    finally { setLoading(false); }
  }, [copy.missing, orderId, workspaceId]);
  useEffect(() => { void load(); }, [load]);

  const pending=view?.order.provider==="click" && view.order.status==="AWAITING_PAYMENT"
    && !["failed","settled"].includes(view.paymentAttempt?.internalStatus??"")
    && view.paymentAttempt?.providerStatus!=="reversal_review";
  useEffect(()=>{
    if(!pending) return;
    let count=0,stop=false;
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      if(stop||document.hidden) return;
      clearTimeout(timer);
      await load();
      if(!stop && ++count<12) timer=setTimeout(poll,Math.min(15000,1500*2**count));
    };
    timer=setTimeout(poll,1500);
    document.addEventListener("visibilitychange",poll);
    window.addEventListener("pageshow",poll);
    return ()=>{stop=true;clearTimeout(timer);document.removeEventListener("visibilitychange",poll);window.removeEventListener("pageshow",poll);};
  },[pending,load]);

  async function authorize(outcome: "FUNDED" | "DECLINED") {
    setProcessing(outcome);
    setError("");
    try {
      const response = await fetch(`/api/checkout/${encodeURIComponent(orderId)}/sandbox-authorize`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-juro-csrf": "1" },
        body: JSON.stringify({ requestId: crypto.randomUUID(), locale, outcome, ...(workspaceId ? { workspaceId } : {}) }),
      });
      const body = await response.json() as { code?: string; error?: string };
      if (!response.ok) throw new Error(body.error || copy.providerRejected);
      await load();
    } catch (value) { setError(value instanceof Error ? value.message : String(value)); }
    finally { setProcessing(""); }
  }

  if (loading) return <div className="billing-loading" role="status"><LoaderCircle className="spin"/><span>{copy.loading}</span></div>;
  if (!view) return <section className="checkout-workspace"><p className="billing-error" role="alert"><CircleAlert/>{error}</p></section>;
  const refunded = view.order.providerStatus === "refunded";
  const review = view.order.providerStatus === "fulfilment_review" || view.paymentAttempt?.providerStatus === "reversal_review";
  if (refunded || review) {
    const label = refunded ? {ru:"Оплата возвращена",uz:"To‘lov qaytarildi",en:"Payment refunded"}[locale]
      : {ru:"Оплата на сверке",uz:"To‘lov tekshirilmoqda",en:"Payment under review"}[locale];
    return <section className="checkout-workspace workspace-page">
      <WorkspaceTitle icon={<ShieldCheck />} title={label} />
      <p>{money(view.order.totalAmountMinor,locale)} · {view.invoice?.invoiceNumber ?? view.order.id}</p>
      <Link href={`${platformBasePath(locale,accountType,workspaceId)}/billing`}>{copy.returnToBilling}</Link>
    </section>;
  }
  const active = view.order.status === "ACTIVE" && (view.order.orderType === "LEGAL_SERVICE" || view.invoice?.status === "paid");
  const failed = view.paymentAttempt?.internalStatus === "failed";
  const basePath = platformBasePath(locale, accountType, workspaceId);
  const service = view.order.orderType === "LEGAL_SERVICE";
  const expired=!!view.paymentAttempt?.checkoutUrl && view.paymentAttempt.internalStatus==="client_action_required" &&
    !!view.order.expiresAt && Date.parse(view.order.expiresAt)<=checkedAt;
  const hosted = !expired && view.order.provider === "click" && view.paymentAttempt?.internalStatus === "client_action_required"
    && view.paymentAttempt.checkoutUrl?.startsWith("https://my.click.uz/services/pay?");
  return <section className="checkout-workspace payment-status-workspace workspace-page">
    <Link className="checkout-back" href={`${basePath}/billing`}><ArrowLeft/>{copy.back}</Link>
  {expired?<p role="status">{{ru:"Срок оплаты истёк. Выберите тариф заново.",uz:"Muddat tugadi. Tarifni qayta tanlang.",en:"This quote expired. Return to Billing for a new price."}[locale]}</p>:<WorkspaceTitle icon={active ? <CheckCircle2 /> : <ShieldCheck />} title={active ? copy.confirmed : failed ? copy.declined : copy.confirmation} description={view.order.provider === "click" ? (active ? undefined : failed ? copy.providerRejected : copy.awaitingDescription) : active ? (service ? copy.serviceActive : copy.subscriptionActive) : copy.stagingDescription} />}
    {hosted && <a className="payment-primary" href={view.paymentAttempt?.checkoutUrl}>CLICK</a>}
    {failed && view.order.provider === "click" && !service && (view.settings?.grace
      ? <section className="payment-card" aria-live="polite">
        <div><span>{text("Доступ до","Amal qiladi","Access until")}</span><strong>{date(view.settings.grace)}</strong></div>
        {view.settings.retry && <div><span>{text("Повторная попытка","Qayta urinish","Next attempt")}</span><strong>{date(view.settings.retry)}</strong></div>}
        <Link href={`${basePath}/billing`}>{text("Оплатить сейчас","Hozir to‘lash","Pay now")}</Link>
      </section>
      : <Link href={view.order.expiresAt && Date.parse(view.order.expiresAt)<=checkedAt ? `${basePath}/billing` : `${basePath}/checkout/${encodeURIComponent(orderId)}`}>{text("Повторить оплату","Qayta to‘lash","Try payment again")}</Link>)}
    {error && <p className="billing-error" role="alert"><CircleAlert/>{error}</p>}
    <article className="payment-card" role="status"><div><span>{copy.amount}</span><strong>{money(view.order.totalAmountMinor, locale)}</strong></div><div><span>{copy.invoice}</span><strong>{view.invoice?.invoiceNumber ?? "—"}</strong></div><div><span>{copy.status}</span><strong>{active ? copy.paid : failed ? copy.rejected : copy.pending}</strong></div></article>
    {active && view.delivery?.paidThrough && <section className="payment-card payment-delivery">
      <div><span>{text("Рабочее пространство","Ish maydoni","Workspace")}</span><strong>{view.delivery.workspaceName}</strong></div>
      <div><span>{text("Оплачено до","Amal qiladi","Paid through")}</span><strong>{date(view.delivery.paidThrough)}</strong></div>
      {view.settings && <div><span>{text("Автопродление","Avtomatik uzaytirish","Auto-renewal")}</span>
        <strong>{view.settings.enabled ? text("Включено","Yoqilgan","On") : text("Отключено","O‘chirilgan","Off")}</strong></div>}
      <div><span>{text("Фискальный чек","Fiskal chek","Fiscal receipt")}</span>
        {view.delivery.receiptAvailable ? <Link href={`${basePath}/billing`}>{text("Открыть в истории","Tarixda ochish","View in billing history")}</Link>
          : view.delivery.advanceReceipt ? <strong>{text("Авансовый чек оформляет CLICK","Avans chekini CLICK beradi","CLICK issues the advance receipt")}</strong>
          : <strong>{text("Ожидается","Kutilmoqda","Pending")}</strong>}</div>
    </section>}
    {active ? <div className="payment-actions"><Link className="payment-primary" href={`${basePath}/billing`}><CheckCircle2/>{copy.returnToBilling}</Link></div> : view.order.provider !== "click" && view.availability?.sandboxEnabled ? <div className="sandbox-panel"><div><small>STAGING SANDBOX</small><h2>{failed ? copy.repeatTest : copy.chooseProvider}</h2><p>{copy.sandboxDescription}</p></div><div className="sandbox-actions"><button type="button" disabled={Boolean(processing)} onClick={() => void authorize("FUNDED")}>{processing === "FUNDED" ? <LoaderCircle className="spin"/> : <CreditCard/>}{copy.testPay}</button><button type="button" className="secondary" disabled={Boolean(processing)} onClick={() => void authorize("DECLINED")}>{processing === "DECLINED" ? <LoaderCircle className="spin"/> : <CircleAlert/>}{copy.testDecline}</button></div></div> : failed||expired ? null : <div className="billing-empty"><ShieldCheck/><div><h2>{copy.awaitingProvider}</h2><p>{copy.awaitingDescription}</p><button type="button" onClick={() => { setLoading(true); void load(); }}><RotateCcw/>{copy.checkAgain}</button></div></div>}
  </section>;
}
