"use client";

import type { KeyboardEvent } from "react";
import type { PlatformLocale } from "../../lib/platform/routing";
import { paymentWords } from "./PaymentDetails";

const length=6;
const cells=(form:HTMLFormElement)=>Array.from(form.querySelectorAll<HTMLInputElement>(".pay-code input"));

// The digits stay in the form. React only needs to know whether it is complete.
export function readPaymentCode(form:HTMLFormElement) {
  const inputs=cells(form);
  return inputs.length===length && inputs.every(input=>/^\d$/.test(input.value))
    ?inputs.map(input=>input.value).join(""):"";
}

type Props={locale:PlatformLocale;busy:boolean;invalid:boolean;onEdit:(ready:boolean)=>void};
export function PaymentCode({locale,busy,invalid,onEdit}:Props){
  const t=paymentWords(locale);
  function fill(target:HTMLInputElement,index:number,raw:string){
    const form=target.form!;
    const inputs=cells(form);
    const digits=raw.replace(/\D/g,"");
    const start=digits.length===length?0:index;
    if(digits.length>length-start) {
      target.value="";
    } else if(digits.length){
      for(let i=0;i<digits.length;i++) inputs[start+i]!.value=digits[i]!;
      const next=inputs[Math.min(start+digits.length,length-1)]!;
      next.focus();
      if(start+digits.length===length) next.setSelectionRange(1,1);
      else next.select();
    } else target.value="";
    onEdit(Boolean(readPaymentCode(form)));
  }
  function navigate(event:KeyboardEvent<HTMLInputElement>,index:number){
    if(event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
    const input=event.currentTarget;
    const inputs=cells(input.form!);
    let next=index;
    switch(event.key){
      case "ArrowLeft": next--;break;
      case "ArrowRight": next++;break;
      case "Home": next=0;break;
      case "End": next=length-1;break;
      case "Backspace":
        if(input.value || !index) return;
        inputs[--next]!.value="";
        onEdit(false);
        break;
      default:return;
    }
    event.preventDefault();
    inputs[next]?.focus();
    inputs[next]?.select();
  }
  return <fieldset className="pay-code" disabled={busy} aria-describedby="pay-card-hint">
    <legend>{t("Код из SMS","SMS kodi","SMS code")}</legend>
    <div dir="ltr" className="pay-digits">
      {Array.from({length},(_,i)=><input key={i} type="text" inputMode="numeric" required
        name={i===0?"otp":undefined} autoComplete={i===0?"one-time-code":"off"}
        maxLength={i===0?length:1} pattern="[0-9]" placeholder="·" spellCheck={false}
        aria-label={t(`Цифра ${i+1} из 6`,`6 ta raqamdan ${i+1}-si`,`Digit ${i+1} of 6`)}
        aria-invalid={invalid} aria-describedby={invalid?"pay-card-error":undefined}
        onFocus={e=>e.currentTarget.select()} onClick={e=>e.currentTarget.select()}
        onKeyDown={e=>navigate(e,i)}
        onPaste={e=>{
          const value=e.clipboardData.getData("text");
          e.preventDefault();
          if(/^[\d\s-]+$/.test(value) && /\d/.test(value)) fill(e.currentTarget,i,value);
        }}
        onInput={e=>fill(e.currentTarget,i,e.currentTarget.value)}/>)}
    </div>
  </fieldset>;
}
