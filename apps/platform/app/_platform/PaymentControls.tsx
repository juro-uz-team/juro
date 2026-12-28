"use client";

import {
  ArrowUpRight, CalendarDays, Check, CreditCard, LoaderCircle, LockKeyhole, Plus, RefreshCw, ShieldCheck, Trash2, X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { renewalTerms } from "../../lib/billing/click-consent";
import type { Settings } from "../../lib/billing/click-cards";
import type { PlatformLocale } from "../../lib/platform/routing";
import { subscriptionPlans } from "../../config/pricing";
import { Select } from "../_components/Select";
import { changePaymentMethod, LinkCard } from "./LinkCard";
import { paymentDate, paymentMoney, paymentWords } from "./PaymentDetails";
import "./payments.css";

type Props={locale:PlatformLocale;workspaceId:string;settings:Settings;refresh:()=>void};
const price=(plan?:string)=>subscriptionPlans.find(p=>p.code===plan)?.priceMinor??0;
const agreement=(plan:string|undefined,acceptance:boolean,advance=false)=>({
  plan,amountMinor:price(plan),terms:renewalTerms(acceptance,advance),accepted:true,
});

export function PaymentDialog({locale,close,children}:{locale:PlatformLocale;close:()=>void;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>(".pay-panel")?.focus({preventScroll:true});
    return ()=>dialog.close();
  },[]);
  function dismiss(){
    if(!ref.current?.querySelector('[aria-busy="true"]')) close();
  }
  return <dialog ref={ref} className="pay-dialog" aria-labelledby="pay-title" onCancel={e=>{e.preventDefault();dismiss();}}>
    <div className="pay-panel" tabIndex={-1}>
      <button type="button" className="pay-close" onClick={dismiss} aria-label={paymentWords(locale)("Закрыть","Yopish","Close")}><X size={19}/></button>
      {children}
    </div>
  </dialog>;
}

function Consent({locale,plan,through,accepted,onChange,acceptance,advance,busy}:{
  locale:PlatformLocale;plan?:string;through:string;accepted:boolean;
  onChange:(v:boolean)=>void;acceptance:boolean;advance?:boolean;busy:boolean;
}){
  const t=paymentWords(locale);
  return <label className="pay-agree">
    <input type="checkbox" checked={accepted} disabled={busy} onChange={e=>onChange(e.target.checked)}/>
    {advance?<span>{t("Разрешаю один раз автоматически списать ещё ","Yana bir marta avtomatik yechib olishga roziman — ","I authorize one more automatic charge of ")}
      <strong>{paymentMoney(price(plan),locale)}</strong>{t(" через 10 минут после первой оплаты за следующий месяц. Отменить можно в настройках оплаты.",
        " birinchi to‘lovdan 10 daqiqa o‘tgach, keyingi oy uchun. To‘lov sozlamalarida bekor qilish mumkin.",
        " for next month, 10 minutes after the first payment. Cancel in Billing before then.")}</span>
    :<span>{acceptance?t("Разрешаю одно автоматическое списание","Bir marta avtomatik yechib olishga roziman","I authorize one automatic charge of")
      :t("Разрешаю ежемесячное списание","Har oy yechib olishga roziman","I authorize a monthly charge of")} <strong>{paymentMoney(price(plan),locale)}</strong>
      {acceptance?" · ":t(", начиная с ",", boshlanishi ",", starting ")}
      <time dateTime={through}>{paymentDate(through,locale)} (UTC+5)</time>. {t("Отключить можно в настройках оплаты.","To‘lov sozlamalarida o‘chirish mumkin.","Turn off anytime in Billing.")}</span>}
  </label>;
}

export type LinkedCardChoice={id:string;auto:boolean};
type CheckoutProps=Omit<Props,"refresh"> & {
  total:number;through:string|null;kind:string;plan:string;prepaid:number;title:string;workspace:string;busy:boolean;error:string;
  linked?:LinkedCardChoice;refresh:(choice:LinkedCardChoice)=>void;
  pay:(cardId?:string,consent?:ReturnType<typeof agreement>)=>void;
};

export function CheckoutPayment({locale,workspaceId,settings,refresh,total,through,kind,plan,prepaid,title,workspace,busy,error,pay,linked}:CheckoutProps){
  const t=paymentWords(locale);
  const subscription=kind==="SUBSCRIPTION_PERIOD";
  const renewDate=subscription?through:settings.due;
  const choices=settings.available?settings.cards:[];
  const preserved=subscription && settings.enabled && settings.plan===plan && settings.agreedAmount===price(plan) && !settings.acceptance;
  const canEnroll=!preserved && settings.enrollment && (settings.canAdd||choices.length>0) &&
    (subscription || kind==="upgrade") && !!renewDate && !!price(plan);
  const linkedCard=choices.find(card=>card.id===linked?.id);
  const [auto,setAuto]=useState(canEnroll && (linked?!!linkedCard&&linked.auto:settings.advance|| (kind==="upgrade"?settings.enabled:!settings.due&&!settings.optOut)));
  const [accepted,setAccepted]=useState(false);
  const [selected,setSelected]=useState(linked?linkedCard?.id??"":choices[0]?.id??"");
  const [adding,setAdding]=useState(false);
  if(adding) return <LinkCard locale={locale} workspaceId={workspaceId} done={id=>refresh({id,auto})} cancel={()=>setAdding(false)}/>;
  const needsCard=(auto||settings.advance)&&!selected;
  const hosted=!selected&&!needsCard;
  const multiple=choices.length>0||settings.canAdd;
  const add=t("Добавить карту","Karta qo‘shish","Add card");
  const renewal=settings.advance?t("Продлить через 10 минут","10 daqiqadan keyin uzaytirish","Renew in 10 minutes")
    :settings.acceptance?t("Продлить один раз","Bir marta uzaytirish","Auto-renew once")
    :t("Автопродление","Avtomatik uzaytirish","Auto-renew monthly");
  const hostedLabel=t("Оплата через CLICK","CLICK orqali to‘lov","Pay with CLICK");
  const hostedHint=t("После оплаты вы вернётесь в JURO.","To‘lovdan so‘ng JURO’ga qaytasiz.","You’ll return to JURO after payment.");
  const choose=(id:string)=>{
    setSelected(id);
    setAccepted(false);
    if(!id) setAuto(false);
  };
  const displayThrough=kind==="upgrade"&&prepaid>0&&settings.due?settings.due:through;

  return <div className="pay-stack" aria-busy={busy}>
    <div className="pay-brand"><ShieldCheck size={18}/> JURO <span>/</span> CLICK</div>
    <header>
      <h2 id="pay-title">{kind==="upgrade"?t("Переход на ","Tarifni yangilash · ","Upgrade to "):""}{title}</h2>
      {workspace&&<p>{workspace}</p>}
    </header>
    <div className="pay-price">
      <span>{settings.advance?t("Реальный платёж сейчас","Hozirgi haqiqiy to‘lov","Real payment now"):t("К оплате сегодня","Bugungi to‘lov","Due today")}</span>
      <strong>{paymentMoney(total,locale)}</strong>
      {settings.advance&&auto&&<span>{t("Всего с одним продлением","Bir marta uzaytirish bilan jami","Total with one renewal")} · {paymentMoney(total+price(plan),locale)}</span>}
      {displayThrough&&<span><CalendarDays size={15}/>{t("До","Amal qiladi","Through")} <time dateTime={displayThrough}>{paymentDate(displayThrough,locale)} (UTC+5)</time></span>}
      {prepaid>0&&<dl className="pay-breakdown">
        <dt>{t("Остаток месяца","Oy oxirigacha","Rest of this month")}</dt><dd>{paymentMoney(total-prepaid,locale)}</dd>
        <dt>{t("Следующий месяц","Keyingi oy","Prepaid month")}</dt><dd>{paymentMoney(prepaid,locale)}</dd>
      </dl>}
    </div>
    {linked&&!linkedCard&&<p role="alert">
      {t("Новая карта пока недоступна. Выберите другой способ оплаты.","Yangi karta hozircha mavjud emas. Boshqa to‘lov usulini tanlang.","The new card is unavailable. Choose another payment method.")}
    </p>}
    {settings.advance&&!choices.length?null:multiple?<fieldset disabled={busy}>
      <legend>{t("Способ оплаты","To‘lov usuli","Payment method")}</legend>
      {choices.map(card=><label className="pay-option" key={card.id}>
        <span className="pay-method-icon"><CreditCard size={19}/></span>
        <strong>{card.label}</strong>
        <input type="radio" name="method" value={card.id} checked={selected===card.id} onChange={()=>choose(card.id)}/>
      </label>)}
      {settings.canAdd&&!choices.length&&canEnroll&&<label className="pay-option">
        <span className="pay-method-icon"><CreditCard size={19}/></span>
        <strong>{t("Карта с автопродлением","Avtomatik to‘lov uchun karta","Card with auto-renewal")}</strong>
        <input type="radio" name="method" value="new" checked={needsCard} onChange={()=>{setAuto(true);setAccepted(false);}}/>
      </label>}
      {!settings.advance&&<label className="pay-option">
        <span className="pay-method-icon"><ArrowUpRight size={19}/></span>
        <span><strong>{hostedLabel}</strong>{canEnroll&&<small>{t("Разовый платёж","Bir martalik to‘lov","One-time payment")}</small>}</span>
        <input name="method" type="radio" value="click" checked={hosted} onChange={()=>choose("")}/>
      </label>}
      {settings.canAdd&&!needsCard&&<button type="button" className="pay-add" onClick={()=>setAdding(true)}><Plus size={17}/>{add}</button>}
    </fieldset>:<div className="pay-provider">
      <span className="pay-method-icon"><ArrowUpRight size={19}/></span>
      <div><strong>{preserved?t("Оплата через CLICK","CLICK orqali to‘lov","Pay with CLICK")
        :t("Разовый платёж","Bir martalik to‘lov","One-time payment")}</strong><p>{hostedHint}</p></div>
    </div>}
    {canEnroll&&<div className="pay-renew">
      <button type="button" className="pay-switch" role="switch" aria-checked={auto} disabled={busy}
        onClick={()=>{setAuto(!auto);setAccepted(false);if(!auto&&!selected)setSelected(choices[0]?.id??"");}}>
        <RefreshCw size={17}/>{renewal}<i aria-hidden="true"/>
      </button>
      {needsCard&&auto?<p>{t("Сначала привяжите карту. Затем подтвердите сумму и дату следующего списания.",
        "Avval kartani ulang. Keyin keyingi to‘lov summasi va sanasini tasdiqlang.",
        "Link a card first. Then confirm the amount and date of the next charge.")}</p>
        :auto&&renewDate&&<Consent locale={locale} plan={plan} through={renewDate} accepted={accepted} onChange={setAccepted}
          acceptance={settings.acceptance} advance={settings.advance} busy={busy}/>}
    </div>}
    {preserved&&through&&<p>{t("Следующее автосписание","Keyingi avtomatik to‘lov","Next automatic payment")} · {paymentDate(through,locale)} (UTC+5)</p>}
    {error&&<p role="alert">{error}</p>}
    {needsCard?<button type="button" className="pay-main" disabled={busy||!settings.canAdd} onClick={()=>setAdding(true)}>
      <Plus size={18}/>{t("Привязать карту","Kartani ulash","Link a card")}
    </button>:<button type="button" className="pay-main" disabled={busy||(auto&&!accepted)}
      onClick={()=>pay(selected||undefined,auto?agreement(plan,settings.acceptance,settings.advance):undefined)}>
      {busy?<><LoaderCircle className="spin"/>{t("Открываем оплату…","To‘lov ochilmoqda…","Opening payment…")}</>
        :hosted?<>{t("Перейти в CLICK","CLICK’ga o‘tish","Continue to CLICK")}<ArrowUpRight size={18}/></>
        :<><LockKeyhole size={17}/>{t("Оплатить","To‘lash","Pay")} {paymentMoney(total,locale)}</>}
    </button>}
  </div>;
}

type MethodAction="add"|"default"|"remove"|"enable"|"disable"|"cancel_change";

export function PaymentControls({locale,workspaceId,settings,refresh}:Props){
  const t=paymentWords(locale);
  const [mode,setMode]=useState<MethodAction>();
  const [id,setId]=useState("");
  const [accepted,setAccepted]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const close=()=>{setMode(undefined);setAccepted(false);setError(false);};
  const done=()=>{close();refresh();};
  const selected=settings.cards.find(c=>c.id===id);
  const requiresConsent=mode==="enable";
  const valid=!requiresConsent||!!(accepted&&selected&&settings.due&&settings.enrollment);
  const stopsRenewal=mode==="disable"||(mode==="remove"&&settings.enabled&&id===settings.cardId);

  async function submit(){
    if(busy||!mode||!valid) return;
    setBusy(true);
    setError(false);
    try{
      await changePaymentMethod(workspaceId,{action:mode,...(["default","remove","enable"].includes(mode)?{id}:{}),
        ...(requiresConsent?{consent:agreement(settings.plan,settings.acceptance)}:{})});
      done();
    }catch{setError(true);}finally{setBusy(false);}
  }

  const add=t("Добавить карту","Karta qo‘shish","Add card");
  const remove=t("Удалить карту","Kartani o‘chirish","Remove card");
  const primary=t("Сделать основной","Asosiy qilish","Make default");
  const renewal=settings.acceptance?t("Одно автопродление","Bir marta uzaytirish","One automatic renewal")
    :t("Автопродление","Avtomatik uzaytirish","Auto-renewal");
  const headings={
    add,remove,default:primary,
    enable:t("Настроить продление","Uzaytirishni sozlash","Set up renewal"),
    disable:t("Отключить автопродление?","Avtomatik uzaytirish o‘chirilsinmi?","Turn off auto-renewal?"),
    cancel_change:t("Оставить Advanced?","Advanced tarifini saqlaysizmi?","Keep Advanced?"),
  };
  const callToAction=requiresConsent?t("Включить","Yoqish","Enable"):mode==="disable"?t("Отключить","O‘chirish","Turn off")
    :mode==="remove"?remove:t("Подтвердить","Tasdiqlash","Confirm");
  const renewalAmount=price(settings.plan);
  const due=settings.scheduled??settings.due;
  const showSwitch=settings.enabled||(settings.active&&settings.enrollment&&settings.cards.length>0);
  const nextLabel=settings.enabled?t("Следующий платёж","Keyingi to‘lov","Next payment"):t("Оплачено до","Amal qiladi","Paid through");
  if(!settings.cards.length&&!settings.canAdd&&!settings.pending&&!showSwitch&&!settings.grace&&!settings.retry) return null;
  return <section className="pay-settings" aria-labelledby="pay-methods">
    <div className="pay-top">
      <h2 id="pay-methods"><CreditCard size={20}/>{t("Способы оплаты","To‘lov usullari","Payment methods")}</h2>
      {settings.canAdd&&<button type="button" className="pay-add" onClick={()=>setMode("add")}><Plus size={17}/>{add}</button>}
    </div>
    {!settings.cards.length&&settings.canAdd&&<p className="pay-empty">
      {t("Сохраните карту в CLICK, чтобы платить без повторного ввода данных.",
        "Ma’lumotlarni qayta kiritmaslik uchun kartani CLICK orqali saqlang.",
        "Save a card with CLICK to pay without entering your details again.")}
    </p>}
    {settings.cards.map(card=><div key={card.id} className="pay-card">
      <span className="pay-method-icon"><CreditCard size={19}/></span>
      <div className="pay-card-info">
        <strong>{card.label}</strong>
        {card.preferred&&<span><Check size={14}/>{t("Основная","Asosiy","Default")}</span>}
        {settings.enabled&&card.id===settings.cardId&&<span><RefreshCw size={13}/>{renewal}</span>}
      </div>
      {!card.preferred&&<button type="button" className="pay-default" aria-label={primary+" "+card.label}
        onClick={()=>{setId(card.id);setMode("default");}}>{primary}</button>}
      <button type="button" title={remove} className="pay-remove" aria-label={remove+" "+card.label}
        onClick={()=>{setId(card.id);setMode("remove");}}><Trash2 size={18}/></button>
    </div>)}
    {showSwitch&&<div className="pay-renew">
      <button type="button" className="pay-switch" role="switch" aria-checked={settings.enabled}
        aria-describedby={settings.active&&due?"pay-schedule":undefined}
        onClick={()=>{setId(settings.cards[0]?.id??"");setMode(settings.enabled?"disable":"enable");}}>
        <RefreshCw size={17}/>{renewal}
        <span>{settings.enabled?t("Включено","Yoqilgan","On"):t("Отключено","O‘chirilgan","Off")}</span>
        <i aria-hidden="true"/>
      </button>
      {settings.active&&due&&<p id="pay-schedule">{nextLabel} · <time dateTime={due}>{paymentDate(due,locale)} (UTC+5)</time>
        {settings.enabled&&settings.agreedAmount&&<> · <strong>{paymentMoney(settings.agreedAmount,locale)}</strong></>}</p>}
    </div>}
    {settings.retry&&<p className="pay-reminder">{t("Повторная попытка","Qayta urinish","Next attempt")} · {paymentDate(settings.retry,locale)} (UTC+5)</p>}
    {settings.grace&&<p className="pay-reminder">{t("Доступ до","Amal qiladi","Access until")} {paymentDate(settings.grace,locale)} (UTC+5)</p>}
    {settings.enabled&&settings.enrollment&&settings.active&&settings.agreedAmount!==renewalAmount&&
      <button type="button" onClick={()=>{setId(settings.cardId??"");setMode("enable");}}>
        {t("Подтвердить цену","Narxni tasdiqlash","Confirm price")} · {paymentMoney(renewalAmount,locale)}
      </button>}
    {settings.pending&&<button type="button" onClick={()=>setMode("cancel_change")}>
      {t("Отменить переход на Starter","Starter tarifiga o‘tishni bekor qilish","Cancel change to Starter")}
    </button>}
    {mode&&<PaymentDialog locale={locale} close={close}>
      {mode==="add"?<LinkCard locale={locale} workspaceId={workspaceId} done={done} cancel={close}/>:<div className="pay-stack" aria-busy={busy}>
        <div className="pay-brand"><ShieldCheck size={18}/> JURO <span>/</span> CLICK</div>
        <h2 id="pay-title">{headings[mode]}</h2>
        {(mode==="remove"||mode==="default")&&selected&&<div className="pay-provider">
          <span className="pay-method-icon"><CreditCard size={19}/></span><strong>{selected.label}</strong>
        </div>}
        {mode==="default"&&settings.enabled&&id!==settings.cardId&&<p>
          {t("Карта для автопродления останется прежней.","Avtomatik to‘lov kartasi o‘zgarmaydi.","Your current renewal card will stay the same.")}
        </p>}
        {requiresConsent&&due&&<>
          <label className="pay-field">{t("Карта","Karta","Card")}
            <Select value={id} aria-label={t("Карта","Karta","Card")} disabled={busy} onChange={e=>{setId(e.target.value);setAccepted(false);}}>
              {settings.cards.map(card=><option key={card.id} value={card.id}>{card.label}</option>)}
            </Select>
          </label>
          <Consent locale={locale} plan={settings.plan} through={due} accepted={accepted} onChange={setAccepted} acceptance={settings.acceptance} busy={busy}/>
        </>}
        {stopsRenewal&&<p>
          {t("Автопродление отключится. Оплаченный период сохранится.","Avtomatik to‘lov o‘chadi. To‘langan muddat saqlanadi.","Auto-renewal will stop. You keep your paid access.")}
          {settings.active&&due&&<> {t("Доступ до","Amal qiladi","Access until")} <time dateTime={due}>{paymentDate(due,locale)} (UTC+5)</time>.</>}
        </p>}
        {error&&<p role="alert">{t("Не удалось сохранить изменения. Попробуйте ещё раз.","O‘zgarishlar saqlanmadi. Qayta urining.","Couldn’t save the change. Try again.")}</p>}
        <div className="pay-actions">
          <button type="button" className="pay-main" data-destructive={mode==="remove"||undefined} disabled={busy||!valid} onClick={submit}>
            {busy&&<LoaderCircle className="spin"/>}{callToAction}
          </button>
          <button type="button" onClick={close} disabled={busy}>{t("Отмена","Bekor qilish","Cancel")}</button>
        </div>
      </div>}
    </PaymentDialog>}
  </section>;
}

export function Downgrade({locale,workspaceId,settings,refresh,close}:Props&{close:()=>void}){
  const t=paymentWords(locale);
  const [error,setError]=useState(false);
  const [busy,setBusy]=useState(false);
  async function submit(){
    if(busy) return;
    setBusy(true);
    setError(false);
    try{await changePaymentMethod(workspaceId,{action:"downgrade"});close();refresh();}
    catch{setError(true);}finally{setBusy(false);}
  }
  return <PaymentDialog locale={locale} close={close}>
    <div className="pay-stack" aria-busy={busy}>
      <div className="pay-brand"><CalendarDays size={18}/>JURO</div>
      <h2 id="pay-title">{t("Перейти на Starter","Starter tarifiga o‘tish","Switch to Starter")}</h2>
      <p>{t("Сегодня без списаний","Bugun to‘lov yo‘q","Nothing due today")}</p>
      <div className="pay-price">
        <span>{t("Цена в месяц","Oylik narx","Monthly price")}</span>
        <strong>{paymentMoney(price("starter"),locale)}</strong>
        {settings.due&&<span>{t("С","Boshlanishi","Starting")} {paymentDate(settings.due,locale)} (UTC+5)</span>}
      </div>
      {error&&<p role="alert">{t("Повторите попытку","Qayta urining","Please try again")}</p>}
      <div className="pay-actions">
        <button type="button" className="pay-main" disabled={busy} onClick={submit}>
          {busy&&<LoaderCircle className="spin"/>}{t("Запланировать переход","O‘tishni rejalash","Schedule change")}
        </button>
        <button type="button" disabled={busy} onClick={close}>{t("Отмена","Bekor qilish","Cancel")}</button>
      </div>
    </div>
  </PaymentDialog>;
}
