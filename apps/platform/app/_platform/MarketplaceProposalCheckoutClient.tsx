"use client";

import { WorkspaceTitle } from "./WorkspaceTitle";
import { LockKeyhole } from "lucide-react";
import { Check, CircleAlert, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { platformBasePath, type AccountType, type PlatformLocale } from "../../lib/platform/routing";

const checkoutCopy = {
  ru: { title: "Подтвердите оплату услуги", description: "Цена и согласие на договор сохранены до перехода к защищённому платёжному событию.", action: "Подтвердить и перейти к оплате", failed: "Не удалось открыть защищённую оплату." },
  uz: { title: "Xizmat to‘lovini tasdiqlang", description: "Narx va shartnomaga rozilik himoyalangan to‘lov hodisasiga o‘tishdan oldin saqlandi.", action: "Tasdiqlash va to‘lovga o‘tish", failed: "Himoyalangan to‘lovni ochib bo‘lmadi." },
  en: { title: "Confirm service payment", description: "The agreed price and contract consent were recorded before opening the protected payment flow.", action: "Confirm and continue to payment", failed: "We could not open the protected payment flow." },
} as const;

type Quote = { lawyerGrossAmountMinor:number; juroGrossAmountMinor:number; clientTotalMinor:number };

export function MarketplaceProposalCheckoutClient({locale,accountType,orderId,workspaceId}:{
  locale:PlatformLocale;accountType:AccountType;orderId:string;workspaceId?:string;
}) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [quote,setQuote] = useState<Quote|null>(null);
  const router = useRouter();
  const copy = checkoutCopy[locale];
  const money = (minor:number) => new Intl.NumberFormat(locale,{style:"currency",currency:"UZS"}).format(minor/100);
  useEffect(() => {
    const controller = new AbortController();
    const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
    void fetch(`/api/checkout/${encodeURIComponent(orderId)}${query}`,{cache:"no-store",signal:controller.signal})
      .then(async response => {
        if (!response.ok) throw new Error(copy.failed);
        const data = await response.json();
        setQuote(data.pricingSnapshot);
      }).catch(() => { if (!controller.signal.aborted) setError(copy.failed); });
    return () => controller.abort();
  },[copy.failed,orderId,workspaceId]);
  async function confirm() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/checkout/${encodeURIComponent(orderId)}/confirm-marketplace`,{
        method:"POST",headers:{"content-type":"application/json","x-juro-csrf":"1"},
        body:JSON.stringify({requestId:crypto.randomUUID(),locale,accountType,...(workspaceId?{workspaceId}:{})}),
      });
      const data = await response.json() as {error?:string;redirectUrl?:string};
      if (!response.ok) throw new Error(data.error || copy.failed);
      if (data.redirectUrl) {
        const redirect = new URL(data.redirectUrl);
        if (redirect.origin !== "https://my.click.uz" || redirect.pathname !== "/services/pay") throw new Error(copy.failed);
        window.location.assign(redirect.href);
        return;
      }
      router.push(`${platformBasePath(locale,accountType,workspaceId)}/orders/${encodeURIComponent(orderId)}/payment`);
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : copy.failed);
      setBusy(false);
    }
  }
  return <section className="checkout-workspace workspace-page">
    <WorkspaceTitle icon={<LockKeyhole />} title={copy.title} description={copy.description}/>
    {error && <p className="billing-error" role="alert"><CircleAlert/>{error}</p>}
    {quote && <dl>
      <dt>{{ru:"Услуга юриста",uz:"Yurist xizmati",en:"Legal service"}[locale]}</dt><dd>{money(quote.lawyerGrossAmountMinor)}</dd>
      <dt>{{ru:"Вознаграждение JURO",uz:"JURO xizmati",en:"JURO fee"}[locale]}</dt><dd>{money(quote.juroGrossAmountMinor)}</dd>
      <dt>{{ru:"Итого",uz:"Jami",en:"Total"}[locale]}</dt><dd>{money(quote.clientTotalMinor)}</dd>
    </dl>}
    <button type="button" disabled={!quote||busy} onClick={() => void confirm()}>{busy?<LoaderCircle className="spin"/>:<Check/>}{copy.action}</button>
  </section>;
}
