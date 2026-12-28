"use client";

import { Check, CreditCard, LoaderCircle, LockKeyhole, MessageSquareText, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { validCardExpiry } from "../../lib/billing/card-expiry";
import type { PlatformLocale } from "../../lib/platform/routing";
import { PaymentCode, readPaymentCode } from "./PaymentCode";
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
function formatCardField(input:HTMLInputElement,kind?:string) {
  const expiry=input.name==="expiry";
  const prefix=input.value.slice(0,input.selectionStart??input.value.length);
  let offset=prefix.replace(/\D/g,"").length;
  let digits=input.value.replace(/\D/g,"");
  if(expiry && digits.length===6 && digits.slice(2,4)==="20") digits=digits.slice(0,2)+digits.slice(-2);
  digits=digits.slice(0,expiry?4:16);
  // Deleting a separator must also move past the adjoining digit.
  if(kind==="deleteContentBackward" && offset>0 && offset% (expiry?2:4)===0 &&
    offset<digits.length && /\d$/.test(prefix) && /^\d/.test(input.value.slice(prefix.length))){
    digits=digits.slice(0,offset-1)+digits.slice(offset);
    offset--;
  }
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

function validNumber(input:HTMLInputElement){return /^\d{16}$/.test(input.value.replace(/\s/g,""));}
function validExpiry(input:HTMLInputElement){return validCardExpiry(input.value.replace("/",""));}

type CardProps={
  locale:PlatformLocale;workspaceId:string;done:(id:string)=>void;cancel:()=>void;
};

export function LinkCard({locale,workspaceId,done,cancel}:CardProps) {
  const t=paymentWords(locale);
  const [id,setId]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [ready,setReady]=useState(false);
  const [numberError,setNumberError]=useState(false);
  const [expiryError,setExpiryError]=useState(false);
  const formRef=useRef<HTMLFormElement>(null);
  const step=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    if(id) formRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    else {
      step.current?.focus();
      formRef.current?.closest("dialog")?.scrollTo({top:0,behavior:"instant"});
    }
  },[id]);
  useEffect(()=>{
    if(error) formRef.current?.querySelector<HTMLInputElement>("input")?.focus();
  },[error]);

  function edit(event:FormEvent<HTMLInputElement>) {
    const field=event.currentTarget;
    formatCardField(field,(event.nativeEvent as InputEvent).inputType);
    setError(false);
    if(field.name==="pan") setNumberError(false);
    else setExpiryError(field.value.length===5 && !validExpiry(field));
  }

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy) return;
    const form=event.currentTarget;
    const code=id?readPaymentCode(form):"";
    if(id && !code) return;
    if(!id) {
      const pan=form.querySelector<HTMLInputElement>("[name=pan]")!;
      const expiry=form.querySelector<HTMLInputElement>("[name=expiry]")!;
      const numberOk=validNumber(pan), expiryOk=validExpiry(expiry);
      setNumberError(!numberOk);
      setExpiryError(!expiryOk);
      if(!numberOk || !expiryOk) {
        (numberOk?expiry:pan).focus();
        return;
      }
    }
    const values=new FormData(form);
    form.reset();
    setReady(false);
    setBusy(true);
    setError(false);
    try {
      if(id) {
        await changePaymentMethod(workspaceId,{action:"verify",id,code});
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
    if(id) {setId("");setError(false);setReady(false);}
    else cancel();
  };
  return <form ref={formRef} className="pay-stack pay-link" method="post" action="/api/platform/billing/cards"
    noValidate onSubmit={submit} aria-busy={busy}>
    <div className="pay-link-top">
      <div className="pay-brand"><ShieldCheck size={18} aria-hidden="true"/>CLICK</div>
      <ol className="pay-steps">
        <li aria-current={!id?"step":undefined}><b>{id?<Check size={14} aria-hidden="true"/>:"1"}</b>{t("Карта","Karta","Card")}</li>
        <li aria-current={id?"step":undefined}><b>2</b>SMS</li>
      </ol>
    </div>
    <header>
      <h2 id="pay-title" ref={step} tabIndex={-1}>
        {id?t("Подтвердите карту","Kartani tasdiqlang","Verify your card"):t("Добавить карту","Karta qo‘shish","Add a card")}
      </h2>
      <p id="pay-card-hint">{id
        ?t("Введите 6 цифр из SMS от CLICK. Код отправлен на номер, привязанный к карте.","CLICK kartaga ulangan raqamga SMS yubordi. 6 xonali kodni kiriting.","Enter the 6-digit code CLICK sent to the phone linked to your card.")
        :t("CLICK отправит SMS на номер, привязанный к карте.","CLICK kartaga ulangan raqamga SMS yuboradi.","CLICK will text a code to the phone linked to your card.")}</p>
    </header>
    {id?<PaymentCode locale={locale} busy={busy} invalid={error} onEdit={complete=>{setReady(complete);setError(false);}}/>
    :<div className="pay-fields">
      <label className="pay-field pay-number">
        <span>{t("Номер карты","Karta raqami","Card number")}<CreditCard size={21} aria-hidden="true"/></span>
        <input name="pan" disabled={busy} autoComplete="cc-number" inputMode="numeric" dir="ltr"
          onInput={edit}
          aria-invalid={numberError} aria-describedby={numberError?"pay-number-error":undefined}
          placeholder="0000 0000 0000 0000" required maxLength={19}/>
        {numberError&&<small id="pay-number-error" role="alert">{t("Введите все 16 цифр карты.","Kartaning 16 ta raqamini kiriting.","Enter all 16 digits.")}</small>}
      </label>
      <div className="pay-valid">
        <label className="pay-field">{t("Срок действия","Amal muddati","Expiry date")}
          <input name="expiry" disabled={busy} autoComplete="cc-exp" inputMode="numeric" dir="ltr"
            onInput={edit}
            aria-invalid={expiryError} aria-describedby={expiryError?"pay-expiry-error":undefined}
            maxLength={7} placeholder={t("ММ/ГГ","OO/YY","MM/YY")} required/>
        </label>
        <span><LockKeyhole size={16} aria-hidden="true"/>{t("Без списания","Pul yechilmaydi","No charge to add")}</span>
      </div>
      {expiryError&&<small id="pay-expiry-error" role="alert">{t("Проверьте месяц и год. Срок действия карты не должен истечь.","Oy va yilni tekshiring. Karta muddati o‘tmagan bo‘lishi kerak.","Enter a valid month and year for an unexpired card.")}</small>}
    </div>}
    {error&&<p role="alert" id="pay-card-error">{id
      ?t("Код не подошёл или истёк. Проверьте SMS или запросите новый код, введя данные карты заново.","Kod noto‘g‘ri yoki muddati o‘tgan. SMSni tekshiring yoki karta ma’lumotlarini qayta kiriting.","The code may be incorrect or expired. Check your SMS or re-enter the card to get a new code.")
      :t("Не удалось отправить код. Проверьте данные карты и попробуйте ещё раз.","Kod yuborilmadi. Karta ma’lumotlarini tekshirib qayta urining.","We couldn’t send a code. Check the card details and try again.")}</p>}
    <div className="pay-actions">
      <button type="submit" className="pay-main" disabled={busy || Boolean(id && !ready)}>
        {busy?<LoaderCircle className="spin"/>:id?<Check size={18}/>:<MessageSquareText size={18}/>}
        {id?t("Подтвердить карту","Kartani tasdiqlash","Verify card"):t("Получить код","Kod olish","Send code")}
      </button>
      <button type="button" disabled={busy} onClick={back}>
        {id?t("Изменить данные карты","Karta ma’lumotlarini o‘zgartirish","Edit card details"):t("Назад","Orqaga","Back")}
      </button>
    </div>
  </form>;
}
