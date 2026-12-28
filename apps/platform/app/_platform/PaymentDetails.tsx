"use client";

import { ArrowUpRight, Check, Copy, ReceiptText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatPlatformDate, formatPlatformLongDate } from "../../lib/platform/date-time";
import type { PlatformLocale } from "../../lib/platform/routing";
import "./payment-details.css";

export function paymentDate(value: string, locale: PlatformLocale) {
  const time={hour:"2-digit",minute:"2-digit",hourCycle:"h23"} as const;
  if(locale==="uz") return formatPlatformLongDate(value,locale)+" "+formatPlatformDate(value,"en",time);
  return formatPlatformDate(value,locale,{day:"numeric",month:"short",year:"numeric",...time});
}

export function paymentWords(locale: PlatformLocale) {
  return (ru:string,uz:string,en:string) => ({ru,uz,en})[locale];
}

export function paymentMoney(minor:number,locale:PlatformLocale) {
  const amount=new Intl.NumberFormat(locale==="en"?"en-GB":"ru-UZ",{maximumFractionDigits:2}).format(minor/100);
  return amount+"\u00a0"+paymentWords(locale)("сум","so‘m","UZS");
}

export function InvoiceNumber({value,locale}:{value:string;locale:PlatformLocale}) {
  const t = paymentWords(locale);
  const [result,setResult] = useState<"copied"|"error">();
  const timeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(()=>()=>clearTimeout(timeout.current),[]);
  const message = result === "copied" ? t("Скопировано","Nusxalandi","Copied")
    : result === "error" ? t("Скопируйте вручную","Qo‘lda nusxa oling","Copy manually") : "";
  const label = t("Скопировать номер счёта","Hisob raqamidan nusxa olish","Copy invoice number");
  async function copy() {
    try { await navigator.clipboard.writeText(value); setResult("copied"); }
    catch { setResult("error"); }
    clearTimeout(timeout.current);
    timeout.current=setTimeout(()=>setResult(undefined),2200);
  }
  return <span className="payment-invoice">
    <bdi>{value}</bdi>
    <button type="button" onClick={copy} aria-label={label} title={label}>
      {result==="copied" ? <Check size={16}/> : <Copy size={15}/>}
    </button>
    <span role="status">{message}</span>
  </span>;
}

type ReceiptLinkProps={
  paymentId:string; locale:PlatformLocale;
  kind:"advance"|"sale"|"refund"; seller?:"juro"|"lawyer"|"combined"; refunded?:boolean;
};

export function ReceiptLink({paymentId,locale,kind,seller="juro",refunded}:ReceiptLinkProps) {
  const t=paymentWords(locale);
  const label = kind==="refund" ? t("Чек возврата","Qaytarim cheki","Refund receipt")
    : kind==="advance" ? refunded ? t("Чек оплаты","To‘lov cheki","Original receipt")
      : t("Авансовый чек","Avans cheki","Advance receipt")
    : t("Фискальный чек","Fiskal chek","Fiscal receipt");
  const params=new URLSearchParams({kind,seller,locale});
  const title=label+(seller==="lawyer" ? t(" · Юрист"," · Yurist"," · Lawyer") : "");
  return <a className="payment-link payment-receipt" href={"/api/platform/billing/receipt/"+encodeURIComponent(paymentId)+"?"+params}
    target="_blank" rel="noopener noreferrer" aria-label={title+" "+t("(в новой вкладке)","(yangi oynada)","(new tab)")}>
    <ReceiptText size={17} aria-hidden="true"/><span>{title}</span><ArrowUpRight size={15} aria-hidden="true"/>
  </a>;
}
