"use client";

import {
  ArrowRight, ArrowUpRight, BriefcaseBusiness, Building2, CalendarDays, Check, CircleAlert, FileChartColumn,
  FileCheck2, Files, HardDrive, Layers3, LoaderCircle, LockKeyhole, MessagesSquare, PanelsTopLeft, Sparkles, WalletCards,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { historicalLawyerPlan, subscriptionExtras, subscriptionPlans, type TopUpKind } from "../../config/pricing";
import type { WorkspaceEntitlements } from "../../lib/billing/entitlements";
import type { companyMemberUsage, workspaceUsage } from "../../lib/billing/usage";
import { formatPlatformLongDate } from "../../lib/platform/date-time";
import type { AccountType, PlatformLocale } from "../../lib/platform/routing";
import { usePlatformBasePath, usePlatformWorkspaceId } from "./PlatformRouteContext";
import { PaymentHistory, type PaymentRow } from "./PaymentHistory";
import { paymentDate, paymentMoney } from "./PaymentDetails";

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
  payments: PaymentRow[];
  paymentOptions: Record<string, string>;
  clickExtrasAvailable: boolean;
  answerPackAvailable: boolean;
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
  return <BillingWorkspace key={workspaceId} locale={locale} accountType={accountType} workspaceId={workspaceId}/>;
}

function BillingWorkspace({locale,accountType,workspaceId}:{locale:PlatformLocale;accountType:AccountType;workspaceId:string}) {
  const base = usePlatformBasePath();
  const [result, setResult] = useState<{ workspaceId: string; data: BillingData | null }>();
  const [attempt, setAttempt] = useState(0);
  const [checkout,setCheckout]=useState("");
  const refresh=()=>setAttempt(n=>n+1);
  const [quoting, setQuoting] = useState("");
  const [quoteError, setQuoteError] = useState<{key:string;message:string}>();
  const text = (ru: string, uz: string, en: string) => ({ ru, uz, en })[locale];
  const number = new Intl.NumberFormat(({ ru: "ru-UZ", uz: "uz-UZ", en: "en-US" })[locale]);
  const percentage = new Intl.NumberFormat(number.resolvedOptions().locale, { style: "percent", maximumFractionDigits: 1 });
  const money = (minor: number) => paymentMoney(minor,locale);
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

  async function openCheckout(purchase: {planVersionId:string; adjustment?:"upgrade"|TopUpKind} | {freeTopUp:TopUpKind}) {
    if(quoting) return;
    const key="freeTopUp" in purchase?purchase.freeTopUp:
      purchase.adjustment&&purchase.adjustment!=="upgrade"?purchase.adjustment:purchase.planVersionId;
    setQuoting(key);
    setQuoteError(undefined);
    try {
      const response = await fetch("/api/checkout/create", {
        method: "POST",
        headers: {"content-type": "application/json", "x-juro-csrf": "1"},
        body: JSON.stringify({ requestId: crypto.randomUUID(), locale, workspaceId, ...purchase }),
      });
      const result = await response.json();
      if (!response.ok && typeof result.error === "string") {
        setQuoteError({key,message:result.error});
        return;
      }
      if (!response.ok || !result.order?.id) throw new Error();
      setCheckout(result.order.id);
    } catch {
      setQuoteError({key,message:text("Не удалось открыть оплату. Попробуйте ещё раз.", "To‘lovni ochib bo‘lmadi. Qayta urining.", "Couldn’t open checkout. Please try again.")});
    } finally {
      setQuoting("");
    }
  }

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

  // A pack can expire between plan resets while the billing page is open.
  useEffect(() => {
    if (!terms) return;
    const next = Math.min(Date.parse(terms.periodEnd), ...(terms.topUps ?? []).map(pack => Date.parse(pack.expiresAt)));
    const delay = next - Date.now();
    if (!Number.isFinite(delay) || delay <= 0) return;
    const timer = window.setTimeout(() => setAttempt(n => n + 1),Math.min(delay + 500,2_147_483_647));
    return () => window.clearTimeout(timer);
  },[terms]);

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
  const free = terms?.planCode === "free" && !terms.readOnly;
  const currentVersion = terms && data?.paymentOptions?.[terms.planCode];
  const canTopUp = data?.workspace.role === "owner" && data.clickExtrasAvailable && !terms?.readOnly &&
    (free || (currentVersion && data.paymentSettings?.active));

  return <div className="workspace-page subscription-page">
    {!data && <h1 className="sr-only">{text("Тариф и оплата", "Tarif va to‘lov", "Plan and billing")}</h1>}
    {!load && <p role="status" className="billing-loading">{text("Загружаем данные пространства…", "Makon ma’lumotlari yuklanmoqda…", "Loading workspace usage…")}</p>}
    {load && !data && <div role="alert" className="billing-error">
      <CircleAlert aria-hidden="true" />
      <span>{text("Не удалось загрузить использование.", "Foydalanish ma’lumotlari yuklanmadi.", "We could not load workspace usage.")}</span>
      <button type="button" onClick={() => { setResult(undefined); setAttempt(value => value + 1); }}>{text("Повторить", "Qayta urinish", "Retry")}</button>
    </div>}
    {checkout && checkout!=="downgrade" && <PaymentDialog locale={locale} close={()=>{setCheckout("");refresh();}}>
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
              <span>{text("Лимиты тарифа обновятся", "Tarif limitlari yangilanadi", "Plan allowances reset")}</span>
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
      {!!terms.topUps?.length && <section className="subscription-active-packs" aria-labelledby="active-packs-title">
        <h2 id="active-packs-title">{terms.readOnly ? text("Ваши пакеты","Paketlaringiz","Your packs")
          : text("Активные пакеты","Faol paketlar","Active packs")}</h2>
        <p>{terms.readOnly
          ? text("Продлите тариф, чтобы использовать остаток до указанных дат.",
            "Qolgan limitlardan ko‘rsatilgan muddatgacha foydalanish uchun tarifni uzaytiring.",
            "Renew your plan to use the remaining units before the dates shown.")
          : text("Сначала расходуются лимиты с ближайшим сроком действия.",
            "Avval muddati eng yaqin limitlar sarflanadi.","Units that expire soonest are used first.")}</p>
        <ul>{terms.topUps.map((pack,index) => {
          const [,Icon,label] = extras.find(([key]) => key === pack.kind)!;
          const left = number.format(pack.remaining), total = number.format(pack.units);
          return <li data-tone={pack.kind} key={`${pack.kind}-${pack.expiresAt}-${index}`}>
            <span className="subscription-extra-icon"><Icon aria-hidden="true"/></span>
            <strong>{label}</strong>
            <span>{text(`Осталось ${left} из ${total}`,`${total} tadan ${left} ta qoldi`,`${left} of ${total} left`)}</span>
            <time dateTime={pack.expiresAt}>{text("До","Amal qilish muddati","Expires")} {paymentDate(pack.expiresAt,locale)} (UTC+5)</time>
          </li>;
        })}</ul>
      </section>}
      {data.professional && <p className="subscription-profile"><BriefcaseBusiness aria-hidden="true" />{data.professional.status === "public_approved"
        ? text("Профиль опубликован", "Profil e’lon qilingan", "Professional profile published")
        : text("Профиль ещё не опубликован", "Profil hali e’lon qilinmagan", "Professional profile awaiting publication")}</p>}
    </section>}
    {!!data?.openOrders?.length && <ul className="payment-open">{data.openOrders.map(order => <li key={order.id}>
      <Link href={`${base}/orders/${encodeURIComponent(order.id)}/payment`}>
        <WalletCards aria-hidden="true"/><span>{text("Открыть платёж", "To‘lovni ochish", "Open payment")}</span>
        <strong>{money(order.amountMinor)}</strong><ArrowUpRight size={18} aria-hidden="true"/>
      </Link>
    </li>)}</ul>}
    {data && terms && <section className="subscription-extras" aria-labelledby="extras-title">
      <div className="subscription-section-heading">
        <h2 id="extras-title"><Files aria-hidden="true" />{text("Дополнительные услуги", "Qo‘shimcha xizmatlar", "Optional services")}</h2>
        {!canTopUp && <p className="subscription-notice"><LockKeyhole aria-hidden="true" />
          {data.workspace.role!=="owner"
            ?text("Купить пакет может владелец пространства","Paketni makon egasi sotib olishi mumkin","Only the workspace owner can buy packs")
            :terms.readOnly || data.paymentSettings?.grace
              ?text("Чтобы купить пакет, продлите тариф","Paket sotib olish uchun tarifni uzaytiring","Renew your plan to buy a pack")
              :text("Покупка пока недоступна", "Sotib olish hozircha mavjud emas", "Purchases are currently unavailable")}</p>}
      </div>
      {canTopUp&&<p className="subscription-extra-note" id="pack-terms">
        {free?text("Разовая покупка без подписки.","Obunasiz bir martalik xarid.","One-time purchase. No subscription required.")
          :text("Разовая покупка без автопродления.","Avtomatik uzaytirilmaydigan bir martalik xarid.","Packs are one-time purchases.")}
        {" "}{terms.planCode==="company" ? text("Каждый пакет действует один месяц с момента оплаты. Для использования нужен активный тариф компании.",
          "Har bir paket to‘lovdan boshlab bir oy amal qiladi. Foydalanish uchun kompaniya tarifi faol bo‘lishi kerak.",
          "Each pack lasts one month from payment. Your Company plan must be active to use it.")
          : text("Каждый пакет действует один месяц с момента оплаты, даже если тариф изменится.",
          "Har bir paket to‘lovdan boshlab bir oy amal qiladi, hatto tarif o‘zgarsa ham.",
          "Each pack lasts one month from payment, even if you change plans.")}
      </p>}
      <dl className="subscription-extra-grid">{extras.map(([key, Icon, label]) => {
        const pack=subscriptionExtras[key];
        const price=money(pack.priceMinor);
        const capped=key==="answers" && data.answerPackAvailable===false;
        return <div key={key} data-tone={key}>
          <dt id={`pack-${key}`}><span className="subscription-extra-icon"><Icon aria-hidden="true" /></span>
            <span>{label}</span><strong>+{number.format(pack.units)}</strong>
          </dt>
          <dd>
            {quoteError?.key===key&&<p className="payment-notice" role="alert">{quoteError.message}</p>}
            {canTopUp&&capped?<span>{text("Этот пакет превысит месячный лимит ответов","Bu paket oylik javoblar limitidan oshib ketadi","This pack would exceed the monthly answer limit")}</span>
            :canTopUp?<button type="button" disabled={!!quoting} aria-busy={quoting===key} aria-describedby="pack-terms"
              aria-labelledby={`buy-${key} pack-${key}`}
              onClick={() => void openCheckout(free ? {freeTopUp:key} : {planVersionId:currentVersion!,adjustment:key})}>
              <span id={`buy-${key}`}>{text(`Купить за ${price}`,`${price} ga sotib olish`,`Buy for ${price}`)}</span>
              {quoting===key?<LoaderCircle className="spin" aria-hidden="true"/>:<ArrowRight aria-hidden="true"/>}
            </button>:<strong>{price}</strong>}
          </dd>
        </div>;
      })}</dl>
    </section>}
    {data?.paymentSettings&&
      <PaymentControls settings={data.paymentSettings} locale={locale} workspaceId={workspaceId} refresh={refresh}/>}
    {!!data?.payments.length && <PaymentHistory key={workspaceId} locale={locale} workspaceId={workspaceId} payments={data.payments}
      base={base} money={money} refresh={refresh}/>}
    <section aria-labelledby="plan-catalogue" className="subscription-catalogue">
      <div className="subscription-section-heading">
        <h2 id="plan-catalogue">{text("Сравнить тарифы", "Tariflarni solishtirish", "Compare plans")}</h2>
        {data&&!Object.keys(data.paymentOptions ?? {}).length && <p className="subscription-notice"><LockKeyhole aria-hidden="true" />{text("Покупка и продление тарифов пока недоступны", "Tarif sotib olish va uzaytirish hozircha mavjud emas", "Plan purchases and renewals are currently unavailable")}</p>}
      </div>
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
              {purchaseAllowed && <div className="subscription-buy">
                {quoteError?.key===planVersionId&&<p className="payment-notice" role="alert">{quoteError.message}</p>}
                <button type="button" disabled={!!quoting} aria-busy={quoting===planVersionId} onClick={() => downgrading && !data?.paymentSettings?.pending ? setCheckout("downgrade") : void openCheckout({planVersionId, adjustment:upgrading ? "upgrade" : undefined})}>
                {quoting===planVersionId&&<LoaderCircle className="spin" aria-hidden="true"/>}
                {selected || (downgrading && data?.paymentSettings?.pending) ? text("Продлить", "Uzaytirish", "Renew")
                  : upgrading ? text("Повысить тариф", "Tarifni oshirish", "Upgrade")
                  : downgrading ? text("На следующий месяц", "Keyingi oy uchun", "Choose for next month")
                  : text("Выбрать", "Tanlash", "Choose plan")}
              </button></div>}
            </div>
          </article>;
        })}
      </div>
    </section>
    {!!data?.members.length && <details className="subscription-details">
      <summary>{text("Использование по участникам", "A’zolar bo‘yicha foydalanish", "Usage by member")}</summary>
      <table><thead><tr><th scope="col">{text("Участник", "A’zo", "Member")}</th><th scope="col">{answers}</th><th scope="col">{drafts}</th><th scope="col">{pages}</th></tr></thead>
        <tbody>{data.members.map(member => <tr key={member.userId}><th scope="row">{member.name}</th><td>{member.answers}</td><td>{member.drafts}</td><td>{member.pages}</td></tr>)}</tbody>
      </table>
    </details>}
  </div>;
}
