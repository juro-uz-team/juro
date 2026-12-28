import { ui, formatLocale, localizedLabels } from "./control-i18n";
export const escape = (value:unknown) => String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]!);
export const labels:Record<string,string>=localizedLabels({
 month:"Месяц",advance_minor:"Авансы",returned_minor:"Возвращено",expected_fee_minor:"Ожидаемая комиссия",bank_minor:"По выписке",
 gross_minor:"Сумма до комиссии",fee_minor:"Комиссия CLICK",net_minor:"К перечислению",product:"Тариф или пакет",
 payment_document_id:"Документ CLICK",review_reason:"Причина проверки",batch_reference:"Выписка",reference:"Строка",
 movement:"Операция",beneficiary:"Получатель",occurred_at:"Дата операции",
 seat_count:"Количество мест",assigned_on:"Назначена",debit_net_minor:"Сальдо по дебету",
 dataset:"Набор данных",record_source:"Источник",activity_period:"Период",active_users:"Активные пользователи",interviews:"Интервью с клиентами",
 validated_customers:"Подтвердили проблему",validation_rate:"Доля подтвердивших",solution_tests:"Тесты решения",experiments:"Эксперименты проверки проблемы",
 experiment_participants:"Активные пользователи в эксперименте",interested_above:"Заинтересованные клиенты",
 commitments:"Договорённости о покупке",commitment_type:"Вид договорённости",paying_customers:"Оплатившие клиенты",
 id:"ID",recognized_revenue_minor:"Признанная выручка",provider_fees_minor:"Комиссия по ledger",paying_users:"Платящие пользователи",gross_received_minor:"Поступления",refunded_minor:"Возвраты",net_after_recorded_refunds_minor:"После возвратов",arr_minor:"ARR",arpu_minor:"ARPU",arppu_minor:"ARPPU",paying_workspaces:"Платящие аккаунты",payment_conversion:"Доля платящих",subscriber_churn:"Отток подписчиков",revenue_churn:"Отток MRR",expiring:"Истекают за 7 дней",recorded_at:"Дата изменения",visits:"Посетители",registration_started:"Начали регистрацию",registered:"Завершили регистрацию",first_use:"Первое действие",repeated:"Повторное использование",paid:"Оплата",immature:"Окно ещё открыто",submitted:"Подано",reviewed:"Рассмотрено",approved:"Подтверждено",published:"Опубликовано",first_consultation:"Первое обращение",mature_week_two:"Созрели к неделе 2",retained_week_two:"Вернулись на неделе 2",mature_week_five:"Созрели к неделе 5",retained_week_five:"Вернулись на неделе 5",retention_week_two:"Удержание, неделя 2",retention_week_five:"Удержание, неделя 5",professional_type:"Тип профиля",organization_name:"Организация",registration_number:"Регистрация",license_number:"Лицензия",representatives:"Представители",full_name:"Полное имя",email:"E-mail",phone:"Телефон",account_type:"Тип аккаунта",theme_preference:"Оформление",cohort:"Когорта",week_two_ai_users:"AI на второй неделе",registrations:"Регистрации",application:"Приложение",page_views:"Просмотры",visitors:"Посетители",sessions:"Сессии",page:"Страница",views:"Просмотры",source:"Источник",medium:"Канал",campaign:"Кампания",device:"Устройство",kind:"Тип материала",position:"Порядок",published_version_id:"Опубликованная версия",version:"Версия",published_at:"Опубликовано",mrr_minor:"MRR",decision:"Решение",created_at:"Дата",updated_at:"Обновлено",last_activity:"Активность",subscription:"Тариф",lifecycle_status:"Состояние",blocked:"Блокировка",display_name:"Профиль",marketplace_status:"Публикация",status:"Статус",subject:"Тема",category:"Категория",severity:"Приоритет",amount_minor:"Сумма",currency:"Валюта",provider_payment_id:"Операция провайдера",workspace_id:"Рабочее пространство",subscription_id:"Подписка",plan_code:"Тариф",provider:"Провайдер",billing_period:"Период",current_period_ends_at:"До",cancel_at_period_end:"Отмена",user_id:"Пользователь",model:"Модель",input_tokens:"Входные токены",output_tokens:"Выходные токены",estimated_cost_microusd:"Оценка, микро USD",latency_ms:"Время, мс",error_code:"Ошибка",requests:"Запросы",users:"Пользователи",average_latency_ms:"Среднее время, мс",key:"Код",active:"Опубликован",documents:"Создания",generated:"Сформировано",action:"Действие",entity_type:"Объект",entity_id:"ID объекта",actor_email:"Администратор",attempts:"Попытки",last_error:"Доставка",count:"Количество",day:"День",runs:"Запуски",feature:"Функция",body:"Текст",author_type:"Автор",reason:"Причина",articleId:"ID",titleRu:"Заголовок",slug:"Адрес",versionNumber:"Версия",first_name:"Имя",last_name:"Фамилия",middle_name:"Отчество",birth_date:"Дата рождения",locale:"Язык",company_name:"Организация",organization_role:"Роль в организации",primary_goal:"Цель",timezone:"Часовой пояс",registered_address:"Адрес",id_document_type:"Тип документа",id_document_number:"Номер документа",id_issued_by:"Кем выдан",id_issue_date:"Дата выдачи",pinfl:"ПИНФЛ"});
const states:Record<string,string>=localizedLabels({recorded:"Данные платформы",modeled:"Историческая оценка",public_approved:"Одобрен",profile_incomplete:"Профиль не завершён",entrepreneur:"Предприниматель",pending_review:"На проверке",approved:"Подтверждён",changes_requested:"Нужны уточнения",rejected:"Отклонён",suspended:"Временно скрыт",blocked:"Заблокирован",connected:"Подключено",not_connected:"Не подключено",capture:"Локальное сохранение писем",professional:"Профессиональный профиль",support:"Обращение",active:"Активен",deleted:"Удалён",individual:"Физическое лицо",business:"Бизнес",lawyer:"Юрист",open:"Открыто",in_progress:"В работе",resolved:"Решено",closed:"Закрыто",draft:"Черновик",published:"Опубликовано",archived:"Архив",pending:"Ожидает",failed:"Ошибка",succeeded:"Успешно",completed:"Завершено",sent:"Отправлено",staff:"Поддержка",user:"Пользователь",consumed:"Использовано",reserved:"Зарезервировано",released:"Освобождено"});
export function value(v:unknown,translateState=true):string{
 if(v===null||v===undefined)return ui('<span class="muted">Нет данных</span>');
 if(typeof v==="number")return escape(new Intl.NumberFormat(formatLocale()).format(v));
 if(typeof v==="object")return Array.isArray(v)?v.map(item=>value(item,translateState)).join(", "):escape(JSON.stringify(v));
 if(typeof v==="boolean")return v?ui("Да"):ui("Нет");
 if(typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v))return escape(new Intl.DateTimeFormat(formatLocale(),{timeZone:"UTC",dateStyle:"short"}).format(new Date(v)));
 if(typeof v==="string"&&/^\d{4}-\d{2}-\d{2}T/.test(v))return escape(new Intl.DateTimeFormat(formatLocale(),{timeZone:"Asia/Tashkent",dateStyle:"short",timeStyle:"short"}).format(new Date(v)));
 return escape(translateState?(states[String(v)]??v):v);
}
export function table(rows:Record<string,unknown>[],columns:string[],link?:{key:string;path:string;suffix?:string}):string{
 if(!rows.length)return ui('<div class="empty"><h3>Записей пока нет</h3><p>В выбранной выборке нет сохранённых данных.</p></div>');
 function contents(row:Record<string,unknown>,key:string){
  const currency=String(row.currency??"");
  if(key.endsWith("_minor") && row[key]!=null && /^[A-Z]{3}$/.test(currency)){
   const money=new Intl.NumberFormat(formatLocale(),{style:"currency",currency});
   const decimals=money.resolvedOptions().maximumFractionDigits??2;
   return escape(money.format(Number(row[key])/10**decimals));
  }
  if(!link || link.key!==key)return cell(row[key],key);
  const href=link.path+encodeURIComponent(String(row.id??row.articleId))+(link.suffix??"");
  return `<a href="${escape(href)}">${value(row[key],false)}</a>`;
 }
 const cells=columns.map(key=>({key,label:escape(labels[key]??key),money:key.endsWith("_minor")}));
 return ui`<div class="scroll" tabindex="0" role="region" aria-label="Таблица данных"><table><thead><tr>${cells.map(({label})=>`<th scope="col">${label}</th>`).join("")}</tr></thead>
  <tbody>${rows.map(r=>`<tr>${cells.map(({key,label,money})=>`<td class="${typeof r[key]==="number"||money?"numeric":""}"${money?` data-amount="${label}"`:""}>${contents(r,key)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
export { css } from "./control-styles";
export { themeScript } from "./control-script";

export function recordSource(valueToRender:unknown):string {
 return valueToRender==="modeled"?ui("Модель JURO"):value(valueToRender);
}
function cell(v:unknown,key:string):string {
 if(key==="provider" && v==="bulk_purchase")return ui("Групповая покупка");
 if(key==="status" && v==="paid")return ui('<span class="status good">Оплачен</span>');
 if(key==="status" && v==="expired")return ui('<span class="status">Истёк</span>');
 if(key==="record_source")return recordSource(v);
 if(!["status","marketplace_status","lifecycle_status","blocked"].includes(key)||v==null)return value(v,["account_type","professional_type","author_type","decision"].includes(key));
 const status=String(v);const tone=["active","approved","public_approved","published","succeeded","completed","resolved","false"].includes(status)?"good":["failed","rejected","blocked","true"].includes(status)?"bad":"pending";
 return `<span class="status ${tone}">${value(v)}</span>`;
}
export function icon(name:string):string {
 const paths:Record<string,string>={
 sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
 briefcase:'<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V4h8v3M3 12a24 24 0 0 0 18 0M10 13v3h4v-3"/>',
 review:'<path d="M9 4H5v17h14V4h-4M9 3h6v4H9zM8 12l2 2 5-4M8 18h8"/>',
 star:'<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/>',
 wallet:'<path d="M20 8V5H5a2 2 0 0 1 0-4h13v4M3 3v16a2 2 0 0 0 2 2h15V8H5a2 2 0 0 1-2-2"/><path d="M20 12h-5v5h5M17 14.5h.01"/>',
 ai:'<rect x="6" y="6" width="12" height="12" rx="3"/><path d="M9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4M10 10h4v4h-4z"/>',
 book:'<path d="M12 5C9 3 5 3 2 4v15c3-1 7-1 10 1 3-2 7-2 10-1V4c-3-1-7-1-10 1v15"/>',
 globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 9h18M3 15h18"/>',
overview:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',users:'<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6m2 3a6 6 0 0 1 3 5v2"/>',shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6zM8 12l3 3 5-6"/>',chart:'<path d="M4 3v17h17M8 15v-4m5 4V7m5 8V4"/>',document:'<path d="M14 3H5v18h14V8zM14 3v5h5M8 12h8m-8 4h6"/>',message:'<path d="M21 15a3 3 0 0 1-3 3H8l-5 3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3zM7 8h10M7 12h7"/>',search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',theme:'<path d="M21 13a9 9 0 0 1-10-10 9 9 0 1 0 10 10z"/>',menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>',logout:'<path d="M10 4H4v16h6M9 12h12m-4-4 4 4-4 4"/>',settings:'<path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="9" cy="18" r="2"/>'};
 return `<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]??paths.document}</svg>`;
}
export function navigation():string {
 const groups=[{title:ui("Рабочее пространство"),items:[["/",ui("Обзор"),"overview"],["/users",ui("Пользователи"),"users"],["/lawyers?status=public_approved",ui("Профессиональные аккаунты"),"briefcase"],["/lawyers?status=pending_review",ui("Проверка заявок"),"review"],["/reviews",ui("Отзывы"),"star"],["/support",ui("Обращения"),"message"]]},{title:ui("Ресурсы и аналитика"),items:[["/analytics",ui("Аналитика"),"chart"],["/finance",ui("Финансы"),"wallet"],["/ai",ui("Управление AI"),"ai"],["/documents",ui("Документы"),"document"],["/content",ui("База знаний"),"book"],["/site-content",ui("Контент сайта"),"globe"]]},{title:ui("Управление"),items:[["/system",ui("Система"),"settings"]]}];
 return groups.map(g=>`<div class="nav-group"><p class="nav-caption">${g.title}</p>${g.items.map(([href,label,glyph])=>`<a href="${href}">${icon(glyph)}<span>${label}</span></a>`).join("")}</div>`).join("");
}
export function registrationChart(rows:Record<string,unknown>[]):string {
 const max=Math.max(1,...rows.map(r=>Number(r.registrations)||0));
 const width=560,height=180,left=36,bottom=150,plot=width-left-12;
 const step=plot/rows.length,bar=Math.min(32,step*.65);
 const date=(v:unknown)=>String(v).slice(0,10).split('-').reverse().slice(0,2).join('.');
 return ui`<svg class="trend-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Регистрации по дням; точные значения в таблице ниже"><title>Регистрации по дням</title>${[0,.5,1].map(f=>`<line class="chart-grid" x1="${left}" x2="${width}" y1="${bottom-f*125}" y2="${bottom-f*125}"/><text class="chart-label" x="${left-8}" y="${bottom-f*125+4}" text-anchor="end">${Math.round(max*f)}</text>`).join('')}${rows.map((r,i)=>{const x=left+step*(i+.5),h=(Number(r.registrations)||0)/max*125;return `<rect class="chart-bar" x="${x-bar/2}" y="${bottom-h}" width="${bar}" height="${h}" rx="3"><title>${escape(date(r.day))}: ${escape(r.registrations)}</title></rect>${rows.length<8||i===0||i===rows.length-1||i===Math.floor(rows.length/2)?`<text class="chart-label" x="${x}" y="173" text-anchor="middle">${escape(date(r.day))}</text>`:''}`}).join('')}</svg>`;
}

export function accountFields(user:Record<string,unknown>):string {
 const choices:Record<string,string[][]>={locale:[["ru",ui("Русский")],["uz","O‘zbekcha"],["en","English"]],theme_preference:[["system",ui("Как на устройстве")],["light",ui("Светлая")],["dark",ui("Тёмная")]]};
 const field=(key:string)=>{
  const current=String(user[key]??"");const title=key==="full_name"?ui("Отображаемое имя"):labels[key];
  if(choices[key]){const options=[...choices[key]];if(!options.some(([v])=>v===current))options.unshift([current,current||ui("Не указан")]);return `<label>${escape(title)}<select name="field:${key}">${options.map(([v,label])=>`<option value="${escape(v)}"${v===current?' selected':''}>${escape(label)}</option>`).join("")}</select></label>`;}
  const type=key==="email"?"email":key==="phone"?"tel":["birth_date","id_issue_date"].includes(key)?"date":"text";
  return `<label>${escape(title)}<input name="field:${key}" type="${type}" value="${escape(type==="date"?current.slice(0,10):current)}"${key==="email"?' required':''} maxlength="2000"></label>`;
 };
 const group=(title:string,keys:string[])=>`<fieldset><legend>${title}</legend><div class="details">${keys.map(field).join("")}</div></fieldset>`;
 return group(ui("Личные данные и контакты"),["full_name","first_name","last_name","middle_name","email","phone"])+group(ui("Аккаунт и организация"),["locale","theme_preference","account_type","timezone","company_name","organization_role","primary_goal"])+ui`<details><summary>Дополнительные персональные сведения</summary>${group(ui("Адрес и удостоверение личности"),["birth_date","registered_address","id_document_type","id_document_number","id_issued_by","id_issue_date","pinfl"])}</details>`;
}
