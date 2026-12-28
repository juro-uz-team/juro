"use client";

import { Check, CreditCard, LoaderCircle, MessageSquareText, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { PlatformLocale } from "../../lib/platform/routing";
import { paymentWords } from "./PaymentDetails";

export async function changePaymentMethod(workspaceId:string, data:object) {
  const response=await fetch("/api/platform/billing/cards",{
    method:"POST", cache:"no-store", redirect:"error",
    headers:{"content-type":"application/json","x-juro-csrf":"1","x-juro-workspace-id":workspaceId},
    body:JSON.stringify(data),
  });
  if(!response.ok) throw new Error();
  return response.json() as Promise<{id?:string}>;
}

// Keep card details in the inputs only. Preserve the cursor when editing a group.
function formatCardField(input:HTMLInputElement) {
  const expiry=input.name==="expiry";
  const prefix=input.value.slice(0,input.selectionStart??input.value.length);
  const offset=prefix.replace(/\D/g,"").length;
  const digits=input.value.replace(/\D/g,"").slice(0,expiry?4:16);
  const value=expiry ? digits.replace(/^(\d\d)(\d)/,"$1/$2") : digits.replace(/(\d{4})(?=\d)/g,"$1 ");
  if(value===input.value) return;
  input.value=value;
  let cursor=0, seen=0;
  while(cursor<value.length && seen<offset) {
    if(/\d/.test(value[cursor]!)) seen++;
    cursor++;
  }
  input.setSelectionRange(cursor,cursor);
}

type CardProps={
  locale:PlatformLocale;workspaceId:string;done:(id:string)=>void;cancel:()=>void;
};

export function LinkCard({locale,workspaceId,done,cancel}:CardProps) {
  const t=paymentWords(locale);
  const [id,setId]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const step=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{step.current?.focus();},[id]);

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy) return;
    const form=event.currentTarget;
    const values=new FormData(form);
    form.reset();
    setBusy(true);
    setError(false);
    try {
      if(id) {
        await changePaymentMethod(workspaceId,{action:"verify",id,code:values.get("otp")});
        done(id);
      } else {
        const data=await changePaymentMethod(workspaceId,{action:"request",
          number:String(values.get("pan")).replace(/\s/g,""),expiry:String(values.get("expiry")).replace("/","")});
        if(!data.id) throw new Error();
        setId(data.id);
      }
    } catch {setError(true);}
    finally {setBusy(false);}
  }

  const back=()=>{
    if(id) {setId("");setError(false);}
    else cancel();
  };
  return <form className="pay-stack" method="post" action="/api/platform/billing/cards" onSubmit={submit} aria-busy={busy}>
    <div className="pay-brand"><ShieldCheck size={18}/>CLICK</div>
    <header>
      <h2 id="pay-title" ref={step} tabIndex={-1}>
        {id?t("Подтвердите карту","Kartani tasdiqlang","Verify your card"):t("Добавить карту","Karta qo‘shish","Add a card")}
      </h2>
      <p id="pay-card-hint">{id
        ?t("Введите код, который CLICK отправил на номер, привязанный к карте.","Kartangizga ulangan raqamga CLICK yuborgan kodni kiriting.","Enter the code CLICK sent to the phone linked to this card.")
        :t("CLICK отправит код по SMS. При привязке карты деньги не списываются.","CLICK SMS orqali kod yuboradi. Kartani ulashda pul yechilmaydi.","CLICK will send you an SMS code. Adding a card won’t charge it.")}</p>
    </header>
    {id?<label className="pay-field" key="sms">
      {t("Код из SMS","SMS kodi","SMS code")}
      <span className="pay-input">
        <MessageSquareText size={18} aria-hidden="true"/>
        <input name="otp" disabled={busy} inputMode="numeric" autoComplete="one-time-code" maxLength={8}
          pattern="[0-9]{4,8}" required aria-describedby="pay-card-hint"/>
      </span>
    </label>:<div className="pay-fields" key="card">
      <label className="pay-field">{t("Номер карты","Karta raqami","Card number")}
        <span className="pay-input">
          <CreditCard size={19} aria-hidden="true"/>
          <input name="pan" disabled={busy} autoComplete="cc-number" inputMode="numeric"
            onInput={e=>formatCardField(e.currentTarget)} pattern="[0-9]{4}( [0-9]{4}){3}|[0-9]{16}"
            placeholder="0000 0000 0000 0000" required maxLength={19}/>
        </span>
      </label>
      <label className="pay-field">{t("Срок действия","Amal muddati","Expiry")}
        <input name="expiry" disabled={busy} autoComplete="cc-exp" inputMode="numeric"
          onInput={e=>formatCardField(e.currentTarget)} pattern="(0[1-9]|1[0-2])/?[0-9]{2}" maxLength={5}
          placeholder={t("ММ/ГГ","OO/YY","MM/YY")} required/>
      </label>
    </div>}
    {error&&<p role="alert">{id
      ?t("Код не подошёл или истёк. Проверьте SMS или запросите новый код, введя данные карты заново.","Kod noto‘g‘ri yoki muddati o‘tgan. SMSni tekshiring yoki karta ma’lumotlarini qayta kiriting.","The code may be incorrect or expired. Check your SMS or re-enter the card to get a new code.")
      :t("Не удалось отправить код. Проверьте данные карты и попробуйте ещё раз.","Kod yuborilmadi. Karta ma’lumotlarini tekshirib qayta urining.","We couldn’t send a code. Check the card details and try again.")}</p>}
    <div className="pay-actions">
      <button type="submit" className="pay-main" disabled={busy}>
        {busy?<LoaderCircle className="spin"/>:id?<Check size={18}/>:<MessageSquareText size={18}/>}
        {id?t("Подтвердить карту","Kartani tasdiqlash","Verify card"):t("Получить код","Kod olish","Send code")}
      </button>
      <button type="button" disabled={busy} onClick={back}>
        {id?t("Изменить данные карты","Karta ma’lumotlarini o‘zgartirish","Edit card details"):t("Назад","Orqaga","Back")}
      </button>
    </div>
  </form>;
}
