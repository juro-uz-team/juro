import { ui } from "./control-i18n";
import { escape, table, value } from "./control-ui";

export type ClickTerms = {
  website: {serviceId:string;acquiringRateBps:number;vatRateBps:number;itemName:string;classification:string;packageCode:string};
  serviceId: string | null;
  prices: Array<{code:string;units:number|null;currency:string;gross_minor:number;fee_minor:number;net_minor:number}>;
  current: {version:number;approved_at:string;provider_commission_rate_basis_points:number;
    payer_status:string;tax_rate:number;basis:string} | null;
  matches: boolean;
  publicCheckout: boolean;
};

export function clickTermsPanel(terms: ClickTerms, canReview: boolean, csrf: string) {
  const { website, serviceId, current, prices, matches } = terms;
  const websiteService = serviceId === website.serviceId;
  const labels: Record<string,string> = {
    starter:ui("Стартовый"),advanced:ui("Продвинутый"),company:ui("Для компаний"),
    answers:ui("Ответы"),drafts:ui("Черновики"),pages:ui("Страницы"),
  };
  const rows = prices.map(row => ({...row,product:labels[row.code] + (row.units ? ` × ${row.units}` : "")}));
  const active = current ? ui`<p><strong>Действующие условия</strong> · ${value(current.provider_commission_rate_basis_points/100)}% ·
    ${current.payer_status==="NOT_VAT_PAYER" && current.tax_rate===0 ? ui("Без НДС") : ui`НДС ${value(current.tax_rate/100)}%`}
    · ${ui("Версия")} ${value(current.version)} · ${value(current.approved_at)} · ${escape(current.basis)}</p>`
    : ui('<p class="notice">Условия ещё не опубликованы.</p>');
  const preview = ui`<p><strong>${escape(website.itemName)} · CLICK ${escape(website.serviceId)}</strong> · Без НДС ·
    ${terms.publicCheckout ? ui("Публичная оплата включена") : ui("Публичная оплата отключена")}</p>
    <p>Комиссию ${value(website.acquiringRateBps/100)}% оплачивает JURO. Цена для клиента не меняется.</p>
    <div class="finance-breakdown">${table(rows,["product","gross_minor","fee_minor","net_minor"])}</div>
    <p>CLICK оформляет авансовый чек при оплате. В конце месяца бухгалтер сверяет авансы и возвраты в Soliq.</p>
    <p class="small">ИКПУ ${escape(website.classification)} · Код упаковки ${escape(website.packageCode)}</p>`;
  const form = canReview && !(matches && websiteService) ? ui`<form method="post">
    ${csrf}<input type="hidden" name="action" value="publish_subscription_terms">
    ${websiteService ? `<input type="hidden" name="acquiringRateBps" value="${website.acquiringRateBps}">
      <input type="hidden" name="vatRateBps" value="${website.vatRateBps}">` : ui`
      <label>Комиссия, базисные пункты<input name="acquiringRateBps" type="number" min="0" max="10000" required></label>
      <label>НДС, базисные пункты<input name="vatRateBps" type="number" min="0" max="10000" required></label>`}
    <label>Номер документа (необязательно)<input name="evidenceReference" minlength="3" maxlength="120"></label>
    <p class="small">Finance сохранит ваше подтверждение и дату. Публикация не включает продажи.</p>
    <button type="submit">Опубликовать условия</button>
  </form>` : "";
  return active + (websiteService || !serviceId ? preview : "") + form;
}
