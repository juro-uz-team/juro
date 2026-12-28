"use client";

import {Check,ChevronRight,CreditCard,LoaderCircle,LockKeyhole,Plus,RefreshCw,ShieldCheck,Trash2,X} from "lucide-react";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {renewalTerms} from "../../lib/billing/click-consent";
import type {Settings} from "../../lib/billing/click-cards";
import type {PlatformLocale} from "../../lib/platform/routing";
import {subscriptionPlans} from "../../config/pricing";
import "./payments.css";

type Props={locale:PlatformLocale;workspaceId:string;settings:Settings;refresh:()=>void};
const words=(locale:PlatformLocale)=>(ru:string,uz:string,en:string)=>({ru,uz,en})[locale];
const format=(value:number,locale:PlatformLocale)=>new Intl.NumberFormat(locale,{maximumFractionDigits:2}).format(value/100)+" UZS";
const date=(value:string,locale:PlatformLocale)=>new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Tashkent"}).format(new Date(value));
const price=(plan?:string)=>subscriptionPlans.find(p=>p.code===plan)?.priceMinor??0;
const agreement=(plan:string|undefined,acceptance:boolean)=>({plan,amountMinor:price(plan),terms:renewalTerms(acceptance),accepted:true});

export function PaymentDialog({locale,close,children}:{locale:PlatformLocale;close:()=>void;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} className="pay-dialog" aria-labelledby="pay-title" onCancel={e=>{e.preventDefault();close();}}>
    <div className="pay-panel">
      <button type="button" className="pay-close" onClick={close} aria-label={words(locale)("Закрыть","Yopish","Close")}><X size={19}/></button>
      {children}
    </div>
  </dialog>;
}

async function change(workspaceId:string,data:object){
  const response=await fetch("/api/platform/billing/cards",{method:"POST",cache:"no-store",redirect:"error",headers:{"content-type":"application/json",
    "x-juro-csrf":"1","x-juro-workspace-id":workspaceId},body:JSON.stringify(data)});
  if(!response.ok) throw new Error();
  return response.json();
}

function LinkCard({locale,workspaceId,done,cancel}:{locale:PlatformLocale;workspaceId:string;done:()=>void;cancel:()=>void}){
  const t=words(locale);
  const [id,setId]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  return <form className="pay-stack" method="post" action="/api/platform/billing/cards" onSubmit={async e=>{
    e.preventDefault();
    if(busy) return;
    const form=e.currentTarget;
    const values=new FormData(form);
    form.reset();
    setBusy(true);setError(false);
    try{
      if(id){
        await change(workspaceId,{action:"verify",id,code:values.get("otp")});done();
      }else{
        const data=await change(workspaceId,{action:"request",number:String(values.get("pan")).replace(/\s/g,""),
          expiry:String(values.get("expiry")).replace("/","")});
        setId(data.id);
      }
    }catch{setError(true);}finally{setBusy(false);}
  }}>
    <div className="pay-brand"><ShieldCheck/> CLICK</div>
    <h2 id="pay-title">{id?t("Подтвердите карту","Kartani tasdiqlang","Verify your card"):t("Добавить карту","Karta qo‘shish","Add a card")}</h2>
    {id?<label>{t("Код из SMS","SMS kodi","SMS code")}<input name="otp" disabled={busy} inputMode="numeric" autoComplete="one-time-code" maxLength={8} pattern="[0-9]{4,8}" required/></label>:<>
      <p>{t("CLICK отправит код для привязки карты. Деньги не спишутся.","CLICK kartani ulash uchun kod yuboradi. Pul yechilmaydi.","CLICK will text you a verification code. Adding a card won’t charge it.")}</p>
      <label>{t("Номер карты","Karta raqami","Card number")}<input name="pan" disabled={busy} autoComplete="cc-number" inputMode="numeric" pattern="[0-9]{4}( [0-9]{4}){3}|[0-9]{16}" maxLength={19} placeholder="0000 0000 0000 0000" required/></label>
      <label>{t("Срок действия","Amal qilish muddati","Expiry")}<input name="expiry" disabled={busy} autoComplete="cc-exp" inputMode="numeric" pattern="(0[1-9]|1[0-2])/?[0-9]{2}" maxLength={5} placeholder="MM/YY" required/></label></>}
    {error&&<div role="alert">{t("Проверьте данные и повторите попытку.","Ma’lumotlarni tekshirib qayta urining.","Check your details and try again.")}</div>}
    <button className="pay-main" disabled={busy}>{busy?<LoaderCircle className="spin"/>:id?t("Подтвердить","Tasdiqlash","Verify card"):t("Получить код","Kod olish","Send code")}</button>
    <button type="button" onClick={cancel}>{t("Назад","Orqaga","Back")}</button>
  </form>;
}

function Consent({locale,plan,through,accepted,onChange,acceptance}:{locale:PlatformLocale;plan?:string;through:string;accepted:boolean;onChange:(v:boolean)=>void;acceptance:boolean}){
  const t=words(locale);
  return <label className="pay-agree"><input type="checkbox" checked={accepted} onChange={e=>onChange(e.target.checked)}/>
    <span>{acceptance?t("Разрешаю одно автоматическое продление за","Bir marta avtomatik uzaytirishga roziman","I authorize one automatic renewal for")
      :t("Разрешаю ежемесячное списание","Har oy yechib olishga roziman","I authorize a monthly charge of")} <strong>{format(price(plan),locale)}</strong>
    {" · "}{date(through,locale)} (UTC+5). {words(locale)("Отключить можно в разделе оплаты.","To‘lovlar bo‘limida o‘chirish mumkin.","Turn off anytime in Billing.")}</span>
  </label>;
}

export function CheckoutPayment({locale,workspaceId,settings,refresh,total,through,kind,plan,prepaid,title,workspace,busy,error,pay}:Props & {
  total:number;through:string|null;kind:string;plan:string;prepaid:number;title:string;workspace:string;busy:boolean;error:string;
  pay:(cardId?:string,consent?:ReturnType<typeof agreement>)=>void;
}){
  const t=words(locale);
  const subscription=kind==="SUBSCRIPTION_PERIOD";
  const renewDate=subscription?through:settings.due;
  const canEnroll=settings.enrollment && (settings.canAdd||settings.cards.length>0) && (subscription || kind==="upgrade") && !!renewDate && !!price(plan);
  const [auto,setAuto]=useState(canEnroll && (kind==="upgrade"?settings.enabled:!settings.due&&!settings.optOut));
  const [accepted,setAccepted]=useState(false);
  const [selected,setSelected]=useState(settings.available?settings.cards[0]?.id??"":"");
  const [adding,setAdding]=useState(false);
  if(adding) return <LinkCard locale={locale} workspaceId={workspaceId} done={refresh} cancel={()=>setAdding(false)}/>;
  const choices=settings.available?settings.cards:[];
  const needsCard=auto&&!selected;
  const preserved=subscription && settings.enabled && settings.plan===plan;
  return <div className="pay-stack">
    <div className="pay-brand"><ShieldCheck size={19}/> JURO <span>/</span> CLICK</div>
    <header><p>{workspace}</p><h2 id="pay-title">{title}</h2></header>
    <div className="pay-price">
      <span>{t("К оплате сегодня","Bugungi to‘lov","Due today")}</span>
      <strong>{format(total,locale)}</strong>
      {through&&<span>{t("До","Amal qiladi","Through")} {date(through,locale)}</span>}
    </div>
    {prepaid>0&&<dl className="pay-breakdown"><dt>{t("Остаток месяца","Oy oxirigacha","Rest of this month")}</dt><dd>{format(total-prepaid,locale)}</dd>
      <dt>{t("Следующий месяц","Keyingi oy","Prepaid month")}</dt><dd>{format(prepaid,locale)}</dd></dl>}
    <fieldset><legend>{t("Способ оплаты","To‘lov usuli","Payment method")}</legend>
      {choices.map(card=><label className="pay-option" key={card.id}><CreditCard/><strong>{card.label}</strong>
        <input type="radio" name="method" checked={selected===card.id} onChange={()=>{setSelected(card.id);setAccepted(false);}}/></label>)}
      <label className="pay-option"><span className="pay-click">CLICK</span><span>{t("Перейти в CLICK","CLICK orqali","Open CLICK")}</span>
        <input name="method" type="radio" checked={!selected&&!auto} onChange={()=>{setSelected("");setAuto(false);setAccepted(false);}}/></label>
      {settings.canAdd&&!needsCard&&<button type="button" onClick={()=>setAdding(true)}><Plus size={17}/>{t("Добавить карту","Karta qo‘shish","Add card")}</button>}
    </fieldset>
    {canEnroll&&!preserved&&<div className="pay-renew">
      <button type="button" className="pay-switch" role="switch" aria-checked={auto} onClick={()=>{setAuto(!auto);setAccepted(false);if(!auto&&!selected)setSelected(choices[0]?.id??"");}}>
        <RefreshCw size={17}/>{settings.acceptance?t("Продлить один раз","Bir marta uzaytirish","Auto-renew once"):t("Автопродление","Avtomatik uzaytirish","Auto-renew monthly")}<i/></button>
      {auto&&renewDate&&<Consent locale={locale} plan={plan} through={renewDate} accepted={accepted} onChange={setAccepted} acceptance={settings.acceptance}/>}
    </div>}
    {preserved&&through&&<p>{t("Следующее автосписание","Keyingi avtomatik to‘lov","Next automatic payment")} · {date(through,locale)}</p>}
    {error&&<div role="alert">{error}</div>}
    {needsCard?<button type="button" className="pay-main" disabled={!settings.canAdd} onClick={()=>setAdding(true)}><Plus/>{t("Привязать карту","Kartani ulash","Link a card")}</button>:
      <button type="button" className="pay-main" disabled={busy||auto&&!accepted} onClick={()=>pay(selected||undefined,auto?agreement(plan,settings.acceptance):undefined)}>
        {busy?<LoaderCircle className="spin"/>:<LockKeyhole size={17}/>}{t("Оплатить","To‘lash","Pay")} {format(total,locale)}<ChevronRight size={17}/></button>}
  </div>;
}

export function PaymentControls({locale,workspaceId,settings,refresh}:Props){
  const t=words(locale);
  const [mode,setMode]=useState("");
  const [id,setId]=useState("");
  const [accepted,setAccepted]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const close=()=>{setMode("");setAccepted(false);setError(false);};
  const done=()=>{close();refresh();};
  async function submit(){
    setBusy(true);setError(false);
    try{
      await change(workspaceId,{action:mode,...(["default","remove","enable"].includes(mode)?{id}:{}),...(mode==="enable"?{consent:agreement(settings.plan,settings.acceptance)}:{})});
      done();
    }catch{setError(true);}finally{setBusy(false);}
  }
  const on=t("Включить","Yoqish","Enable"),off=t("Отключить","O‘chirish","Disable");
  const remove=t("Удалить карту","Kartani o‘chirish","Remove card");
  const primary=t("Сделать основной","Asosiy qilish","Make default");
  const renewal=t("Автопродление","Avtomatik uzaytirish","Auto-renewal");
  const active=settings.active;
  return <section className="pay-settings">
    <div className="pay-top"><div><h2><CreditCard/>{t("Способы оплаты","To‘lov usullari","Payment methods")}</h2>
      {settings.due&&<p>{renewal} · {settings.enabled?t("Включено","Yoqilgan","On"):t("Отключено","O‘chirilgan","Off")} · {date(settings.due,locale)}</p>}
      {settings.retry&&<p>{t("Повторная попытка","Qayta urinish","Retry")} · {date(settings.retry,locale)}</p>}
      {settings.grace&&<p>{t("Доступ до","Amal qiladi","Access until")} {date(settings.grace,locale)}</p>}
    </div>
    {settings.canAdd&&<button onClick={()=>setMode("add")}><Plus size={17}/>{t("Добавить карту","Karta qo‘shish","Add card")}</button>}
    </div>
    {settings.cards.map(card=><div key={card.id} className="pay-card"><CreditCard/><strong>{card.label}</strong>
      {card.preferred?<span><Check size={14}/>{t("Основная","Asosiy","Default")}</span>:<button onClick={()=>{setId(card.id);setMode("default");}}>{primary}</button>}
      {settings.enabled&&card.id===settings.cardId&&<span>{renewal}</span>}
      <button aria-label={remove+" "+card.label} onClick={()=>{setId(card.id);setMode("remove");}}><Trash2 size={18}/></button>
    </div>)}
    {(settings.enabled||active&&settings.enrollment&&settings.cards.length>0)&&<button className="pay-switch" role="switch" aria-checked={settings.enabled}
      onClick={()=>{setId(settings.cards[0]?.id??"");setMode(settings.enabled?"disable":"enable");}}>{renewal} · {format(price(settings.plan),locale)}<i/></button>}
    {settings.enabled&&settings.enrollment&&settings.agreedAmount!==price(settings.plan)&&
      <button onClick={()=>{setId(settings.cardId??"");setMode("enable");}}>
        {t("Подтвердить цену","Narxni tasdiqlash","Confirm price")} · {format(price(settings.plan),locale)}
      </button>}
    {settings.pending&&<button onClick={()=>setMode("cancel_change")}>{t("Отменить переход на Starter","Starter tarifiga o‘tishni bekor qilish","Cancel change to Starter")}</button>}
    {mode&&<PaymentDialog locale={locale} close={close}>{mode==="add"?<LinkCard locale={locale} workspaceId={workspaceId} done={done} cancel={close}/>:<div className="pay-stack">
      <h2 id="pay-title">{mode==="remove"?remove:mode==="default"?primary:mode==="cancel_change"?t("Оставить Advanced","Advanced tarifini saqlash","Keep Advanced"):renewal}</h2>
      {mode==="enable"&&settings.due&&<>
        <label>{t("Карта","Karta","Card")}<select value={id} onChange={e=>{setId(e.target.value);setAccepted(false);}}>{settings.cards.map(card=><option key={card.id} value={card.id}>{card.label}</option>)}</select></label>
        <Consent locale={locale} plan={settings.plan} through={settings.due} accepted={accepted} onChange={setAccepted} acceptance={settings.acceptance}/>
      </>}
      {(mode==="disable"||mode==="remove"&&settings.enabled&&id===settings.cardId)&&<p>{t("Автопродление отключится. Оплаченный период сохранится.","Avtomatik to‘lov o‘chadi. To‘langan muddat saqlanadi.","Auto-renewal will stop. You keep your paid access.")}</p>}
      {mode==="remove"&&<strong>{settings.cards.find(c=>c.id===id)?.label}</strong>}
      {error&&<div role="alert">{t("Повторите попытку","Qayta urining","Please try again")}</div>}
      <button className="pay-main" disabled={busy||mode==="enable"&&!accepted} onClick={submit}>{mode==="enable"?on:mode==="disable"?off:mode==="remove"?remove:t("Подтвердить","Tasdiqlash","Confirm")}</button>
    </div>}</PaymentDialog>}
  </section>;
}

export function Downgrade({locale,workspaceId,settings,refresh,close}:Props&{close:()=>void}){
  const t=words(locale);
  const [error,setError]=useState(false);
  const [busy,setBusy]=useState(false);
  return <PaymentDialog locale={locale} close={close}><div className="pay-stack">
    <h2 id="pay-title">{t("Перейти на Starter","Starter tarifiga o‘tish","Switch to Starter")}</h2>
    <p>{t("Сегодня без списаний","Bugun to‘lov yo‘q","Nothing due today")}</p>
    <strong>{format(price("starter"),locale)} · {settings.due&&date(settings.due,locale)}</strong>
    {error&&<div role="alert">{t("Повторите попытку","Qayta urining","Please try again")}</div>}
    <button className="pay-main" disabled={busy} onClick={async()=>{setBusy(true);try{await change(workspaceId,{action:"downgrade"});close();refresh();}catch{setError(true);}finally{setBusy(false);}}}>
      {t("Запланировать переход","O‘tishni rejalash","Schedule change")}
    </button></div></PaymentDialog>;
}
