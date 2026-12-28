"use client";

import {
  ArrowUpRight, BriefcaseBusiness, Building2, CalendarDays, Check, CircleAlert, FileChartColumn,
  FileCheck2, Files, HardDrive, Layers3, LockKeyhole, MessagesSquare, PanelsTopLeft, Sparkles, WalletCards,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { historicalLawyerPlan, subscriptionExtras, subscriptionPlans } from "../../config/pricing";
import type { WorkspaceEntitlements } from "../../lib/billing/entitlements";
import type { companyMemberUsage, workspaceUsage } from "../../lib/billing/usage";
import { formatPlatformLongDate } from "../../lib/platform/date-time";
import type { AccountType, PlatformLocale } from "../../lib/platform/routing";
import { usePlatformBasePath, usePlatformWorkspaceId } from "./PlatformRouteContext";
import { Select } from "../_components/Select";

import {CheckoutClient} from "./CheckoutClient";
import {PaymentControls,PaymentDialog,Downgrade} from "./PaymentControls";
import type {Settings} from "../../lib/billing/click-cards";

type BillingData = {
  paymentSettings?:Settings;
  workspace: { name: string; type: string; role: string };
  entitlements: WorkspaceEntitlements;
  usage: Awaited<ReturnType<typeof workspaceUsage>>;
  answerLimit?: number;
  members: Awaited<ReturnType<typeof companyMemberUsage>>;
  professional: { status: string } | null;
  subscription: { planCode: string; planNameRu: string | null; planNameUz: string | null; planNameEn: string | null } | null;
  templateCounts: Record<string, { total: number }>;
  payments: { id: string; amountMinor: number; status: string; createdAt: string; clickPurchase: boolean; refundStatus: string | null; refundTicketId: string | null;
    receiptType?: "advance"|"sale"|null; saleReceiptLookup?: boolean; fiscalReceipts?: {kind:"sale"|"refund";seller:"juro"|"lawyer"|"combined"}[] | null }[];
  paymentOptions: Record<string, string>;
  clickExtrasAvailable: boolean;
  openOrders: {id:string;amountMinor:number}[];
};

const icons = { free: Sparkles, starter: FileCheck2, advanced: Layers3, company: Building2, lawyer: BriefcaseBusiness };
const legacyPlanNames = {
  individual: { ru: "Индивидуальный", uz: "Individual tarif", en: "Individual" },
  business: { ru: "Бизнес", uz: "Biznes", en: "Business" },
  legal_team: { ru: "Юридическая команда", uz: "Yuridik jamoa", en: "Legal team" },
} as const;

export function BillingClient({ locale, accountType }: { locale: PlatformLocale; accountType: AccountType; workspaceId?: string }) {
  const workspaceId = usePlatformWorkspaceId();
  const base = usePlatformBasePath();
  const [result, setResult] = useState<{ workspaceId: string; data: BillingData | null }>();
  const [attempt, setAttempt] = useState(0);
  const [checkout,setCheckout]=useState("");
  const refresh=()=>setAttempt(n=>n+1);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const [refundPayment, setRefundPayment] = useState<string | null>(null);
  const [refundTicket, setRefundTicket] = useState("");
  const [refundTickets, setRefundTickets] = useState<{ workspaceId: string; tickets: { id: string; subject: string }[] }>();
  const [refundReason, setRefundReason] = useState("");
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundMessage, setRefundMessage] = useState("");
  const text = (ru: string, uz: string, en: string) => ({ ru, uz, en })[locale];
  const number = new Intl.NumberFormat(({ ru: "ru-UZ", uz: "uz-UZ", en: "en-US" })[locale]);
  const percentage = new Intl.NumberFormat(number.resolvedOptions().locale, { style: "percent", maximumFractionDigits: 1 });
  const money = (minor: number) => number.format(minor / 100) + " " + text("сум", "so‘m", "UZS");
  const load = result?.workspaceId === workspaceId ? result : undefined;
  const data = load?.data;
  const terms = data?.entitlements;
  const active = terms?.readOnly ? undefined : terms?.planCode === "lawyer" ? historicalLawyerPlan : subscriptionPlans.find(plan => plan.code === terms?.planCode);
  const displayedPlan = terms?.readOnly ? subscriptionPlans.find(plan => plan.code === "company") : active;
  const PlanIcon = displayedPlan ? icons[displayedPlan.code] : WalletCards;
  const legacyPlanName = terms && Object.hasOwn(legacyPlanNames, terms.planCode)
    ? legacyPlanNames[terms.planCode as keyof typeof legacyPlanNames][locale] : undefined;
  const savedPlan = data?.subscription?.planCode === terms?.planCode ? data?.subscription : null;
  const savedPlanName = (locale === "ru" ? savedPlan?.planNameRu : locale === "uz" ? savedPlan?.planNameUz : savedPlan?.planNameEn)?.trim();
  const planName = displayedPlan?.name[locale] ?? (savedPlanName || legacyPlanName);
  const answers = text("Ответы ИИ", "AI javoblari", "AI answers");
  const drafts = text("Подготовка документов", "Hujjat tayyorlash", "AI document drafts");
  const pages = text("Страницы анализа", "Tahlil sahifalari", "Analysis pages");
  const cases = text("Активные дела", "Faol ishlar", "Active cases");
  const storage = text("Хранилище", "Xotira", "Storage");
  const currentPlanLabel = text("Ваш тариф", "Joriy tarif", "Your plan");
  const monthlyLabel = text("В месяц", "Oyiga", "Per month");
  const byteLabel = (value: number) => value >= 1_000_000_000
    ? number.format(value / 1_000_000_000) + " GB"
    : number.format(Math.round(value / 100_000) / 10) + " MB";

  async function openCheckout(planVersionId: string, adjustment?: "upgrade" | "answers" | "drafts" | "pages") {
    setQuoting(true);
    setQuoteError("");
    try {
      const response = await fetch("/api/checkout/create", {
        method: "POST",
        headers: {"content-type": "application/json", "x-juro-csrf": "1"},
        body: JSON.stringify({ requestId: crypto.randomUUID(), locale, workspaceId, planVersionId, adjustment }),
      });
      const result = await response.json();
      if (!response.ok && typeof result.error === "string") {
        setQuoteError(result.error);
        return;
      }
      if (!response.ok || !result.order?.id) throw new Error();
      setCheckout(result.order.id);
    } catch {
      setQuoteError(text("Не удалось открыть оплату.", "To‘lovni ochib bo‘lmadi.", "Checkout could not be opened."));
    } finally {
      setQuoting(false);
    }
  }

  async function contactSupport(paymentId: string) {
    setRefundBusy(true);
    setRefundMessage("");
    try {
      const response = await fetch("/api/platform/support-tickets", {
        method: "POST",
        headers: {"content-type": "application/json", "x-juro-csrf": "1", "x-juro-workspace-id": workspaceId},
        body: JSON.stringify({ category: "tariff", severity: "normal", locale, paymentId, message: refundReason,
          ...(refundTickets?.workspaceId === workspaceId && refundTicket ? { ticketId: refundTicket } : {}),
          subject: text("Запрос на возврат", "Qaytarim so‘rovi", "Refund request") }),
      });
      if (!response.ok) throw new Error();
      setRefundPayment(null);
      setRefundReason("");
      setRefundMessage(text("Обращение отправлено.", "Murojaat yuborildi.", "Support request sent."));
      setAttempt(current => current + 1);
    } catch {
      setRefundMessage(text("Не удалось отправить обращение.", "Murojaatni yuborib bo‘lmadi.", "The support request could not be sent."));
    } finally { setRefundBusy(false); }
  }

  const refundLabels: Record<string, string> = {
    requested: text("На рассмотрении", "Ko‘rib chiqilmoqda", "Under review"),
    declined: text("Отклонён", "Rad etildi", "Declined"),
    processing: text("Обрабатывается", "Jarayonda", "Processing"),
    review: text("Проверяется", "Tekshirilmoqda", "Needs attention"),
    refunded: text("Возвращён", "Qaytarildi", "Refunded"),
  };

  useEffect(() => {
    if (!refundPayment) return;
    const request = new AbortController();
    void fetch("/api/platform/support-tickets?refund=1", {
      cache: "no-store", headers: { "x-juro-workspace-id": workspaceId }, signal: request.signal,
    }).then(async response => {
      if (!response.ok) return;
      const body = await response.json();
      if (!request.signal.aborted) setRefundTickets({workspaceId,tickets:body.tickets});
    }).catch(() => {});
    return () => request.abort();
  }, [refundPayment, workspaceId]);

  useEffect(() => {
    const request = new AbortController();
    void fetch("/api/platform/billing", {
      cache: "no-store", headers: { "x-juro-workspace-id": workspaceId }, signal: request.signal,
    }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json() as BillingData;
      if (!request.signal.aborted) setResult({ workspaceId, data });
    }).catch(() => {
      if (!request.signal.aborted) setResult({ workspaceId, data: null });
    });
    return () => request.abort();
  }, [workspaceId, attempt]);

  const usage = data && terms ? [
    ["answers", MessagesSquare, answers, data.usage.answers, data.answerLimit ?? terms.limits.answers, number.format],
    ["drafts", FileCheck2, drafts, data.usage.drafts, terms.limits.drafts, number.format],
    ["pages", FileChartColumn, pages, data.usage.pages, terms.limits.pages, number.format],
    ["cases", BriefcaseBusiness, cases, data.usage.cases, terms.limits.activeCases, number.format],
    ["storage", HardDrive, storage, data.usage.bytes, terms.limits.storageBytes, byteLabel],
  ] as const : [];
  const extras = [
    ["answers", MessagesSquare, answers],
    ["drafts", FileCheck2, drafts],
    ["pages", FileChartColumn, pages],
  ] as const;

  return <div className="workspace-page subscription-page">
    {!data && <h1 className="sr-only">{text("Тариф и оплата", "Tarif va to‘lov", "Plan and billing")}</h1>}
    {!load && <p role="status" className="billing-loading">{text("Загружаем данные пространства…", "Makon ma’lumotlari yuklanmoqda…", "Loading workspace usage…")}</p>}
    {load && !data && <div role="alert" className="billing-error">
      <CircleAlert aria-hidden="true" />
      <span>{text("Не удалось загрузить использование.", "Foydalanish ma’lumotlari yuklanmadi.", "We could not load workspace usage.")}</span>
      <button type="button" onClick={() => { setResult(undefined); setAttempt(value => value + 1); }}>{text("Повторить", "Qayta urinish", "Retry")}</button>
    </div>}
    {checkout && checkout!=="downgrade" && <PaymentDialog locale={locale} close={()=>setCheckout("")}>
      <CheckoutClient locale={locale} accountType={accountType} workspaceId={workspaceId} orderId={checkout}/>
    </PaymentDialog>}
    {checkout==="downgrade" && data?.paymentSettings && <Downgrade settings={data.paymentSettings} locale={locale} workspaceId={workspaceId} refresh={refresh} close={()=>setCheckout("")}/>}
    {data && terms && <section className="subscription-summary" aria-labelledby="active-plan">
      <div className="subscription-summary-heading">
        <div className="subscription-current">
          <span className="subscription-current-icon"><PlanIcon aria-hidden="true" /></span>
          <div>
            <p className="subscription-current-label">{terms.readOnly ? text("Истёкший тариф", "Muddati tugagan tarif", "Expired plan") : currentPlanLabel}</p>
            <h1 id="active-plan">{planName}</h1>
            <p className="subscription-workspace">{data.workspace.name}</p>
          </div>
        </div>
        <div className="subscription-summary-meta">
          {terms.readOnly ? <p className="subscription-cycle"><LockKeyhole aria-hidden="true" />{text("Доступны чтение и экспорт", "O‘qish va eksport qilish mumkin", "Read and export access")}</p>
            : <p className="subscription-cycle">
              <CalendarDays aria-hidden="true" />
              <span>{text("Лимиты обновятся", "Limitlar yangilanadi", "Allowances reset")}</span>
              <time dateTime={terms.periodEnd}>{formatPlatformLongDate(terms.periodEnd, locale)}</time>
            </p>}
          {data.workspace.type === "business" && <Link href={base + "/team"}>{text("Команда", "Jamoa", "Team")}<ArrowUpRight aria-hidden="true" /></Link>}
        </div>
      </div>
      <dl className="subscription-meters">{usage.map(([key, Icon, label, used, limit, format]) => {
        const showLimit = !terms.readOnly && (terms.version !== null || key === "answers") && limit > 0;
        const usedLabel = format(used);
        const limitLabel = format(limit);
        return <div key={key} data-tone={key} data-limit={showLimit && used >= limit ? "reached" : undefined}>
          <dt><Icon aria-hidden="true" />{label}</dt>
          <dd>
            <div className="subscription-meter-value"><strong>{usedLabel}</strong>{showLimit && <span> / {limitLabel}</span>}</div>
            {showLimit && <div className="subscription-meter-track">
              <progress aria-label={label} aria-valuetext={text(`${usedLabel} из ${limitLabel}`, `${usedLabel} / ${limitLabel}`, `${usedLabel} of ${limitLabel}`)} max={limit} value={Math.min(used, limit)} />
              <span aria-hidden="true">{percentage.format(used / limit)}</span>
            </div>}
          </dd>
        </div>;
      })}</dl>
      {data.professional && <p className="subscription-profile"><BriefcaseBusiness aria-hidden="true" />{data.professional.status === "public_approved"
        ? text("Профиль опубликован", "Profil e’lon qilingan", "Professional profile published")
        : text("Профиль ещё не опубликован", "Profil hali e’lon qilinmagan", "Professional profile awaiting publication")}</p>}
    </section>}
    {data?.paymentSettings && (data.paymentSettings.available||data.paymentSettings.enabled||data.paymentSettings.cards.length>0||data.paymentSettings.pending)&&
      <PaymentControls settings={data.paymentSettings} locale={locale} workspaceId={workspaceId} refresh={refresh}/>}
    <section aria-labelledby="plan-catalogue" className="subscription-catalogue">
      <div className="subscription-section-heading">
        <h2 id="plan-catalogue">{text("Сравнить тарифы", "Tariflarni solishtirish", "Compare plans")}</h2>
        {!Object.keys(data?.paymentOptions ?? {}).length && <p className="subscription-notice"><LockKeyhole aria-hidden="true" />{text("Покупка и продление пока недоступны", "Sotib olish va uzaytirish hozircha mavjud emas", "Purchases and renewals are currently unavailable")}</p>}
      </div>
      {quoteError && <p role="alert">{quoteError}</p>}
      {!!data?.openOrders?.length && <ul>{data.openOrders.map(order => <li key={order.id}>
        <Link href={`${base}/orders/${encodeURIComponent(order.id)}/payment`}>
          {text("Открыть платёж", "To‘lovni ochish", "Open payment")} · {money(order.amountMinor)}
        </Link>
      </li>)}</ul>}
      <div className="subscription-grid">
        {subscriptionPlans.map(plan => {
          const Icon = icons[plan.code];
          const selected = active?.code === plan.code;
          const planVersionId = data?.paymentOptions?.[plan.code];
          const upgrading = terms?.planCode === "starter" && plan.code === "advanced";
          const downgrading = terms?.planCode === "advanced" && plan.code === "starter";
          const purchaseAllowed = planVersionId && !((selected || downgrading) && data?.paymentSettings?.prepaid && (!downgrading || data.paymentSettings.pending)) && !(selected && data?.paymentSettings?.pending) && (terms?.planCode === "free" || selected || terms?.readOnly || upgrading || downgrading);
          const templates = data?.templateCounts[plan.code];
          const labels = [answers, drafts, pages, text("Страниц за запуск", "Bir tahlilda sahifalar", "Pages per run"), cases, storage, text("Размер файла", "Fayl hajmi", "Per file")];
          const quantities = [plan.limits.answers, plan.limits.drafts, plan.limits.pages, plan.limits.pagesPerRun,
            plan.limits.activeCases, byteLabel(plan.limits.storageBytes), byteLabel(plan.limits.fileBytes)];
          return <article key={plan.code} id={`plan-${plan.code}`} className={selected ? "subscription-card selected" : "subscription-card"} data-plan={plan.code} data-tone={plan.code}>
            <header className="subscription-card-cover">
              <Icon className="subscription-card-watermark" aria-hidden="true" />
              <div className="subscription-card-mark">
                <span><Icon aria-hidden="true" /></span>
                {selected && <small><Check aria-hidden="true" />{currentPlanLabel}</small>}
              </div>
              <h3>{plan.name[locale]}</h3>
              <p>{plan.audience[locale]}</p>
              <div className="subscription-card-price"><strong>{money(plan.priceMinor)}</strong><small>{monthlyLabel}</small></div>
            </header>
            <div className="subscription-card-body">
              <p className="subscription-card-benefit"><Check aria-hidden="true" />{plan.benefit[locale]}</p>
              <dl className="subscription-card-limits">{labels.map((label, index) => <div key={label}><dt>{label}</dt><dd>{quantities[index]}</dd></div>)}</dl>
              {templates && <dl className="subscription-card-templates"><div>
                <dt><PanelsTopLeft aria-hidden="true" />{text("Шаблоны", "Andozalar", "Templates")}</dt>
                <dd>{number.format(templates.total)}</dd>
              </div></dl>}
              {purchaseAllowed && <button type="button" disabled={quoting} onClick={() => downgrading && !data?.paymentSettings?.pending ? setCheckout("downgrade") : void openCheckout(planVersionId, upgrading ? "upgrade" : undefined)}>
                {selected || (downgrading && data?.paymentSettings?.pending) ? text("Продлить", "Uzaytirish", "Renew")
                  : upgrading ? text("Повысить тариф", "Tarifni oshirish", "Upgrade")
                  : downgrading ? text("На следующий месяц", "Keyingi oy uchun", "Choose for next month")
                  : text("Выбрать", "Tanlash", "Choose plan")}
              </button>}
            </div>
          </article>;
        })}
      </div>
    </section>
    <section className="subscription-extras" aria-labelledby="extras-title">
      <div className="subscription-section-heading">
        <h2 id="extras-title"><Files aria-hidden="true" />{text("Дополнительные услуги", "Qo‘shimcha xizmatlar", "Optional services")}</h2>
        {(!data?.clickExtrasAvailable || !Object.keys(data.paymentOptions).length) && <p className="subscription-notice"><LockKeyhole aria-hidden="true" />{text("Покупка пока недоступна", "Sotib olish hozircha mavjud emas", "Currently unavailable to purchase")}</p>}
      </div>
      <dl className="subscription-extra-grid">{extras.map(([key, Icon, label]) => <div key={key} data-tone={key}>
        <dt><span className="subscription-extra-icon"><Icon aria-hidden="true" /></span><span>{label}</span></dt>
        <dd><strong>{money(subscriptionExtras[key].priceMinor)}</strong><span>+{number.format(subscriptionExtras[key].units)}</span>
          {terms && !terms.readOnly && data?.clickExtrasAvailable && data.paymentOptions?.[terms.planCode] && <button type="button" disabled={quoting}
            onClick={() => void openCheckout(data.paymentOptions[terms.planCode]!, key)}>
            {text("Купить", "Sotib olish", "Buy")}
          </button>}</dd>
      </div>)}</dl>
    </section>
    {!!data?.members.length && <details className="subscription-details">
      <summary>{text("Использование по участникам", "A’zolar bo‘yicha foydalanish", "Usage by member")}</summary>
      <table><thead><tr><th scope="col">{text("Участник", "A’zo", "Member")}</th><th scope="col">{answers}</th><th scope="col">{drafts}</th><th scope="col">{pages}</th></tr></thead>
        <tbody>{data.members.map(member => <tr key={member.userId}><th scope="row">{member.name}</th><td>{member.answers}</td><td>{member.drafts}</td><td>{member.pages}</td></tr>)}</tbody>
      </table>
    </details>}
    {!!data?.payments.length && <details className="subscription-details">
      <summary>{text("История платежей", "To‘lovlar tarixi", "Financial history")}</summary>
      {refundMessage && <p role="status">{refundMessage}</p>}
      <ul>{data.payments.map(payment => <li key={payment.id}><time dateTime={payment.createdAt}>{formatPlatformLongDate(payment.createdAt, locale)}</time> · {money(payment.amountMinor)} · {
        ({ paid: text("Оплачен", "To‘langan", "Paid"), settled: text("Завершён", "Yakunlangan", "Settled"), refunded: text("Возвращён", "Qaytarilgan", "Refunded") } as Record<string, string>)[payment.status] ?? payment.status
      } {payment.saleReceiptLookup && payment.status === "settled" && !payment.fiscalReceipts?.length && <a href={`/api/platform/billing/receipt/${encodeURIComponent(payment.id)}`} target="_blank" rel="noreferrer">
        {text("Фискальный чек", "Fiskal chek", "Fiscal receipt")}
      </a>}
        {payment.receiptType === "advance" && <span> · {text("Авансовый чек оформляет CLICK","Avans chekini CLICK beradi","CLICK issues the advance receipt")}</span>}
        {payment.fiscalReceipts?.map(({kind,seller}) => <a key={`${kind}-${seller}`}
          href={`/api/platform/billing/receipt/${encodeURIComponent(payment.id)}?kind=${kind}&seller=${seller}`} target="_blank" rel="noreferrer">
          {kind === "refund" ? text("Чек возврата", "Qaytarim cheki", "Refund receipt") : text("Фискальный чек", "Fiskal chek", "Fiscal receipt")}
          {seller === "juro" ? " · JURO" : seller === "lawyer" ? text(" · Юрист"," · Yurist"," · Lawyer") : ""}
        </a>)}
        {payment.refundStatus && payment.refundTicketId ? <> · <Link href={`${base}/help?ticket=${encodeURIComponent(payment.refundTicketId)}#help-support`}>
          {refundLabels[payment.refundStatus]}
        </Link></>
        : payment.status === "settled" && payment.clickPurchase && <button type="button" onClick={() => {
          setRefundPayment(payment.id); setRefundTicket(""); setRefundTickets(undefined); setRefundReason(""); setRefundMessage("");
        }}>{text("Обратиться в поддержку", "Yordamga murojaat qilish", "Contact support about this payment")}</button>}
        {refundPayment === payment.id && <form onSubmit={event => { event.preventDefault(); void contactSupport(payment.id); }}>
          {refundTickets?.workspaceId === workspaceId && refundTickets.tickets.length > 0 && <label>
            {text("Обращение", "Murojaat", "Support ticket")}
            <Select value={refundTicket} onChange={event => setRefundTicket(event.target.value)} disabled={refundBusy}>
              <option value="">{text("Создать обращение", "Murojaat yaratish", "Create a ticket")}</option>
              {refundTickets.tickets.map(ticket => <option key={ticket.id} value={ticket.id}>{ticket.subject}</option>)}
            </Select>
          </label>}
          <label>{text("Причина обращения", "Murojaat sababi", "Reason for contacting support")}
            <textarea value={refundReason} onChange={event => setRefundReason(event.target.value)} required minLength={10} maxLength={8000}/>
          </label>
          <button type="submit" disabled={refundBusy || refundReason.trim().length < 10}>{text("Отправить", "Yuborish", "Send")}</button>
        </form>}
      </li>)}</ul>
    </details>}
  </div>;
}
