import { ui, locale, localizedLabels, languageControl, withLocale } from "./control-i18n";
import { clickTermsPanel, type ClickTerms } from "./click-terms";
import {recordSource,  escape, css, navigation, icon, themeScript, table, value, labels, registrationChart, accountFields } from "./control-ui";
const ADMIN_SESSION_COOKIE = "juro_admin_session";
const ADMIN_CSRF_COOKIE = "juro_admin_csrf";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const LAWYER_MARKETPLACE_STATUSES = [
  "profile_incomplete",
  "pending_review",
  "changes_requested",
  "public_approved",
  "rejected",
  "suspended",
  "blocked",
  "archived",
] as const;
const RESTRICTED_LAWYER_MARKETPLACE_STATUSES = new Set<string>(["suspended", "blocked", "archived"]);
// A moderation form can carry both a 2,000-character redaction and a reason.
// Keep a bounded server-side limit while allowing both fields plus CSRF encoding.
const MAX_FORM_BYTES = 8_192;

type PlatformReply<T> = { response: Response; body: T | null };
type Dashboard = {
  roles: string[];
  expiresAt: string;
  counts: {
    pendingLawyerProfiles: number;
    approvedLawyerProfiles: number;
    activeLawyerRequests: number;
    adminAuditEvents: number;
  };
};
type Profile = {
  professionalType?:string;documentCount?:number;resubmitted?:boolean;
  id: string;
  displayName: string;
  status: string;
  marketplaceStatus: string;
  profileRevision: number;
  city: string | null;
  region: string | null;
  experienceYears: number | null;
  priceDescription: string | null;
  availabilityStatus: string;
  updatedAt: string;
};
type Review = {
  id: string;
  lawyerName: string;
  overallRating: number;
  speedRating: number;
  qualityRating: number;
  communicationRating: number;
  body: string | null;
  status: string;
  createdAt: string;
};
function cookie(request: Request, name: string): string | null {
  const source = request.headers.get("cookie");
  if (!source) return null;
  for (const item of source.split(";")) {
    const [candidate, ...parts] = item.trim().split("=");
    if (candidate !== name) continue;
    try {
      const value = decodeURIComponent(parts.join("="));
      return TOKEN_PATTERN.test(value) ? value : null;
    } catch {
      return null;
    }
  }
  return null;
}

function escaped(value: unknown): string {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;",
  })[character] ?? character);
}

function lawyerMarketplaceStatus(value: string | null): (typeof LAWYER_MARKETPLACE_STATUSES)[number] {
  return LAWYER_MARKETPLACE_STATUSES.includes(value as (typeof LAWYER_MARKETPLACE_STATUSES)[number])
    ? value as (typeof LAWYER_MARKETPLACE_STATUSES)[number]
    : "pending_review";
}

function lawyerStatusLabel(status: string): string {
  return {
    profile_incomplete: ui("Профиль не завершён"),
    pending_review: ui("На проверке"),
    changes_requested: ui("Нужны исправления"),
    public_approved: ui("Одобрен"),
    rejected: ui("Отклонён"),
    suspended: ui("Временно скрыт"),
    blocked: ui("Заблокирован"),
    archived: ui("Архивирован"),
  }[status] ?? status;
}

function page(environment: Env["APP_ENV"], title: string, body: string, options: { notice?: string; role?: string } = {}): Response {
  const notice = options.notice ? `<p class="notice">${escaped(options.notice)}</p>` : "";
  const environmentLabel = environment === "production" ? "Production" : environment === "staging" ? "Staging" : ui("Локальная среда");
  const brand=ui`<a class="brand" href="/" aria-label="JURO — обзор"><span class="brand-art"><img class="brand-light" src="/assets/juro-mark-on-light.png" alt=""><img class="brand-dark" src="/assets/juro-mark-on-dark.png" alt=""></span>JURO</a><p class="brand-caption">CONTROL CENTER</p>`;
  const nav=ui`<nav class="nav" aria-label="Разделы центра">${navigation()}</nav>`;
  return new Response(ui`<!doctype html><html lang="${locale()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><link rel="icon" href="/assets/juro-app-icon.png"><title>${escaped(title)} · JURO Control Center</title><style>${css}</style><script src="/assets/control.js"></script></head><body><a class="skip-link" href="#main">К содержимому</a><div class="shell"><aside class="sidebar"><div>${brand}</div>${nav}<div class="aside-bottom"><span class="environment-dot"></span>${environmentLabel}<br><span class="small">Asia/Tashkent · Администратор</span></div></aside><div class="main-wrap"><header class="topbar"><button class="icon-button mobile-menu" type="button" data-menu-open aria-label="Открыть меню">${icon("menu")}</button><form action="/search" role="search">${icon("search")}<input name="q" type="search" placeholder="Найти пользователя, обращение…" aria-label="Глобальный поиск" minlength="2" required><kbd>Ctrl K</kbd></form><div class="toolbar-actions">${languageControl()}<a class="icon-button" href="/notifications" aria-label="Уведомления" title="Уведомления">${icon("bell")}</a><button class="icon-button" data-theme-toggle type="button" aria-label="Переключить тему" title="Переключить тему"><span class="theme-moon">${icon("theme")}</span><span class="theme-sun">${icon("sun")}</span></button><span class="toolbar-divider"></span><a class="icon-button" href="/logout" aria-label="Выйти" title="Выйти">${icon("logout")}</a></div></header><main id="main"><div class="page-heading"><div><p class="eyebrow">Центр управления</p><h1>${escaped(title)}</h1></div><span class="page-date">JURO / Администрирование</span></div>${notice}${body}</main></div></div><dialog class="mobile-navigation" aria-label="Навигация"><div class="mobile-navigation-header">${brand}<button class="icon-button" data-menu-close aria-label="Закрыть меню">${icon("close")}</button></div>${nav}</dialog></body></html>`, { headers: securityHeaders() });
}

function securityHeaders(): Headers {
  return new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "private, no-store",
    pragma: "no-cache",
    "referrer-policy": "same-origin",
    "x-robots-tag": "noindex, nofollow, noarchive",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "permissions-policy": "camera=(), microphone=(), payment=(), geolocation=()",
    "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; font-src 'self'; style-src 'unsafe-inline'; script-src 'self';",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
  });
}

// Secrets are injected by the native server and validated before use.
function requiredSecret(env: Env, name: string): string {
  const value: unknown = Reflect.get(env, name);
  if (typeof value !== "string" || value.length < 32) {
    throw new Error("ADMIN_INTERNAL_SECRET_UNAVAILABLE");
  }
  return value;
}

function platformTokenSecretName(env: Env): "ADMIN_INTERNAL_TOKEN" | "ADMIN_CONSOLE_TOKEN" {
  return env.APP_ENV === "production" ? "ADMIN_CONSOLE_TOKEN" : "ADMIN_INTERNAL_TOKEN";
}

async function platform<T>(env: Env, path: string, init: RequestInit & { session?: string } = {}): Promise<PlatformReply<T>> {
  const headers = new Headers(init.headers);
  headers.set("x-juro-admin-internal-token", requiredSecret(env, platformTokenSecretName(env)));
  if (init.session) headers.set("x-juro-admin-session", init.session);
  const response = await env.PLATFORM_ADMIN_API.fetch(new Request(`https://admin-service.internal${path}`, {
    method: init.method ?? "GET", headers, body: init.body,
  }));
  let body: T | null = null;
  try { body = await response.json() as T; } catch { /* fixed error handling below */ }
  return { response, body };
}

async function constantTimeEqual(left: string | null, right: string | null): Promise<boolean> {
  if (!left || !right) return false;
  const encoder = new TextEncoder();
  const [leftHash, rightHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(left)),
    crypto.subtle.digest("SHA-256", encoder.encode(right)),
  ]);
  const a = new Uint8Array(leftHash); const b = new Uint8Array(rightHash); let delta = 0;
  for (let i = 0; i < a.length; i += 1) delta |= a[i]! ^ b[i]!;
  return delta === 0;
}

async function csrf(request: Request, maxBytes = MAX_FORM_BYTES): Promise<boolean> {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const length = Number(request.headers.get("content-length"));
  if (Number.isFinite(length) && length > maxBytes) return false;
  const form = await request.clone().formData();
  const field = form.get("_csrf");
  return typeof field === "string" && constantTimeEqual(field, cookie(request, ADMIN_CSRF_COOKIE));
}

function sessionCookies(token: string, csrfToken: string, expiresAt: string): string[] {
  const seconds = Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1_000));
  return [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`,
    `${ADMIN_CSRF_COOKIE}=${encodeURIComponent(csrfToken)}; Path=/; Secure; SameSite=Strict; Max-Age=${seconds}`,
  ];
}

function clearCookies(): string[] {
  return [
    `${ADMIN_SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
    `${ADMIN_CSRF_COOKIE}=; Path=/; Secure; SameSite=Strict; Max-Age=0`,
  ];
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = securityHeaders(); headers.set("location", location); for (const item of cookies) headers.append("set-cookie", item);
  return new Response(null, { status: 303, headers });
}

async function lawyerList(request: Request, env: Env, session: string, notice?: string): Promise<Response> {
  const selectedStatus = lawyerMarketplaceStatus(new URL(request.url).searchParams.get("status"));
  const result = await platform<{ profiles: Profile[];page:number }>(env, `/api/internal/admin/lawyers?status=${encodeURIComponent(selectedStatus)}&page=${new URL(request.url).searchParams.get("page")??1}`, { session });
  if (!result.response.ok || !result.body) return redirect("/login", clearCookies());
  const filters = LAWYER_MARKETPLACE_STATUSES.map(status=>`<a href="/lawyers?status=${encodeURIComponent(status)}"${status===selectedStatus?' aria-current="page"':''}>${escaped(lawyerStatusLabel(status))}</a>`).join("");
  const rows=result.body.profiles.map(profile=>ui`<tr><td><a href="/lawyers/${encodeURIComponent(profile.id)}">${escaped(profile.displayName||ui("Без имени"))}</a><br><span class="small">${value(profile.professionalType)}${profile.resubmitted?ui(" · Повторная подача"):""}</span></td><td><span class="badge">${escape(lawyerStatusLabel(profile.marketplaceStatus))}</span></td><td>${value(profile.city)}</td><td>${value(profile.experienceYears)}</td><td>${value(profile.documentCount)}</td><td>${value(profile.updatedAt)}</td><td><a href="/lawyers/${encodeURIComponent(profile.id)}">Открыть →</a></td></tr>`).join("");
  return page(env.APP_ENV,ui("Профессиональные аккаунты"),ui`<p class="page-description">Проверяйте сведения и документы, принимайте решения и управляйте доступом к каталогу.</p><nav class="filters" aria-label="Статус профиля">${filters}</nav><section class="panel"><h2>${escape(lawyerStatusLabel(selectedStatus))}</h2>${rows?ui`<div class="scroll" tabindex="0" role="region" aria-label="Профессиональные аккаунты"><table><thead><tr><th scope="col">Профиль</th><th scope="col">Статус</th><th scope="col">Город</th><th scope="col">Стаж, лет</th><th scope="col">Документы</th><th scope="col">Обновлён</th><th scope="col">Действие</th></tr></thead><tbody>${rows}</tbody></table></div>`:ui`<div class="empty">${icon("shield")}<h3>В этой категории пока нет профилей</h3><p>Выберите другой статус, чтобы посмотреть остальные аккаунты.</p></div>`}${paginate(new URL(request.url),result.body.page,result.body.profiles.length===25)}</section>`,{notice});
}

async function moderate(request: Request, env: Env, session: string, profileId: string): Promise<Response> {
  if (!await csrf(request)) return page(env.APP_ENV, ui("Запрос отклонён"), ui("<p>Проверка происхождения или CSRF не пройдена.</p>"));
  const form = await request.formData();
  const decision = form.get("decision"); const reason = form.get("reason");
  if ((decision !== "approved" && decision !== "changes_requested" && decision !== "rejected") || typeof reason !== "string" || reason.trim().length < 1 || reason.trim().length > 2_000) return lawyerList(request, env, session, ui("Проверьте решение и причину."));
  const result = await platform<{ ok: boolean }>(env, `/api/internal/admin/lawyers/${encodeURIComponent(profileId)}/moderate`, {
    method: "POST", session, headers: { "content-type": "application/json" }, body: JSON.stringify({ decision, reason: reason.trim() }),
  });
  if(result.response.ok && result.body?.ok && form.get("next")==="1") {
    const next=await platform<{profiles:Profile[]}>(env,"/api/internal/admin/lawyers?status=pending_review",{session});
    return redirect(next.body?.profiles[0]?`/lawyers/${next.body.profiles[0].id}`:"/lawyers?status=pending_review");
  }
  return lawyerList(request, env, session, result.response.ok && result.body?.ok ? ui("Решение сохранено. Уведомление поставлено в очередь доставки.") : ui("Профиль изменился или решение нельзя применить."));
}

async function transitionLifecycle(request: Request, env: Env, session: string, profileId: string): Promise<Response> {
  if (!await csrf(request)) return page(env.APP_ENV, ui("Запрос отклонён"), ui("<p>Проверка происхождения или CSRF не пройдена.</p>"));
  const form = await request.formData();
  const action = form.get("action"); const reason = form.get("reason");
  if ((action !== "suspend" && action !== "block" && action !== "archive" && action !== "restore") || typeof reason !== "string" || reason.trim().length < 1 || reason.trim().length > 2_000) {
    return lawyerList(request, env, session, ui("Проверьте действие и причину."));
  }
  const result = await platform<{ ok?: boolean; code?: string }>(env, `/api/internal/admin/lawyers/${encodeURIComponent(profileId)}/lifecycle`, {
    method: "POST", session, headers: { "content-type": "application/json" }, body: JSON.stringify({ action, reason: reason.trim() }),
  });
  if (result.response.ok && result.body?.ok) return lawyerList(request, env, session, ui("Изменение доступа сохранено в журнале действий."));
  if (result.response.status === 403) return lawyerList(request, env, session, ui("Административная сессия недействительна. Войдите заново и повторите действие."));
  if (result.body?.code === "PROFILE_STATE_CONFLICT") return lawyerList(request, env, session, ui("Профиль уже изменился. Обновите список и проверьте текущий статус."));
  return lawyerList(request, env, session, ui("Изменение доступа сейчас недоступно."));
}

async function reviewList(request: Request, env: Env, session: string, notice?: string): Promise<Response> {
  const result = await platform<{ reviews: Review[] }>(env, "/api/internal/admin/reviews?status=pending&limit=50", { session });
  if (!result.response.ok || !result.body) return redirect("/login", clearCookies());
  const csrfToken = cookie(request, ADMIN_CSRF_COOKIE) ?? "";
  const rows = result.body.reviews.map((review) => ui`<tr><td>${escaped(review.lawyerName)}<br><small>${escaped(review.createdAt)}</small></td><td>${escaped(`${review.overallRating}/5`)}<br><small>Скорость ${escaped(review.speedRating)}, качество ${escaped(review.qualityRating)}, коммуникация ${escaped(review.communicationRating)}</small></td><td class="review-body">${escaped(review.body ?? ui("Без текста"))}</td><td><form method="post" action="/reviews/${encodeURIComponent(review.id)}/moderate"><input type="hidden" name="_csrf" value="${escaped(csrfToken)}"><label>Редакция без персональных данных<textarea name="moderatedBody" maxlength="2000"></textarea></label><label>Причина<textarea name="reason" required maxlength="2000" minlength="1"></textarea></label><div class="actions"><button name="decision" value="approved">Одобрить</button><button class="danger" name="decision" value="rejected">Отклонить</button></div></form></td></tr>`).join("");
  return page(env.APP_ENV, ui("Модерация отзывов"), ui`<section class="panel"><p>Отзыв публикуется только после проверки. При обнаружении контактов одобрение отклоняется, пока текст не будет отредактирован.</p><table><thead><tr><th>Юрист</th><th>Оценка</th><th>Отзыв</th><th>Решение</th></tr></thead><tbody>${rows || ui("<tr><td colspan=\"4\">Нет отзывов на проверке.</td></tr>")}</tbody></table></section>`, { notice, role: "lawyer moderation" });
}

async function moderateReview(request: Request, env: Env, session: string, reviewId: string): Promise<Response> {
  if (!await csrf(request)) return page(env.APP_ENV, ui("Запрос отклонён"), ui("<p>Проверка происхождения или CSRF не пройдена.</p>"));
  const form = await request.formData();
  const decision = form.get("decision"); const reason = form.get("reason"); const rawModeratedBody = form.get("moderatedBody");
  const moderatedBody = typeof rawModeratedBody === "string" && rawModeratedBody.trim() ? rawModeratedBody.trim() : undefined;
  if ((decision !== "approved" && decision !== "changes_requested" && decision !== "rejected") || typeof reason !== "string" || reason.trim().length < 1 || reason.trim().length > 2_000 || (moderatedBody !== undefined && moderatedBody.length > 2_000)) return reviewList(request, env, session, ui("Проверьте решение, текст и причину."));
  const result = await platform<{ ok?: boolean; code?: string }>(env, `/api/internal/admin/reviews/${encodeURIComponent(reviewId)}/moderate`, {
    method: "POST", session, headers: { "content-type": "application/json" }, body: JSON.stringify({ decision, reason: reason.trim(), ...(moderatedBody ? { moderatedBody } : {}) }),
  });
  if (result.response.ok && result.body?.ok) return reviewList(request, env, session, ui("Решение сохранено и записано в audit."));
  if (result.body?.code === "LIKELY_PERSONAL_DATA") return reviewList(request, env, session, ui("Удалите контакты или другие персональные данные перед одобрением."));
  return reviewList(request, env, session, ui("Отзыв изменился или решение нельзя применить."));
}

const application = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (request.method === "GET" && url.pathname === "/health") return Response.json({ status: "ok", environment: env.APP_ENV }, { headers: { "cache-control": "no-store" } });
      if (request.method === "GET" && url.pathname === "/assets/control.js") return new Response(themeScript,{headers:{"content-type":"text/javascript","cache-control":"no-store"}});
      if (url.pathname === "/login") return login(request,env);
      if (url.pathname.startsWith("/api/")) {
        const session=cookie(request,ADMIN_SESSION_COOKIE);
        if (!session) return Response.json({code:"ACCESS_DENIED"},{status:403});
        if(request.method!=="GET") return Response.json({code:"METHOD_NOT_ALLOWED"},{status:405});
        const headers=new Headers({"x-juro-admin-internal-token":requiredSecret(env,platformTokenSecretName(env)),"x-juro-admin-session":session});
        return env.PLATFORM_ADMIN_API.fetch(new Request(`https://admin-service.internal/api/internal/admin/control/${url.pathname.slice(5)}${url.search}`,{headers}));
      }
      if (request.method === "GET" && url.pathname === "/logout") return page(env.APP_ENV, ui("Выход"), ui`<form method="post" action="/logout"><input type="hidden" name="_csrf" value="${escaped(cookie(request, ADMIN_CSRF_COOKIE) ?? "")}"><button>Завершить admin-сеанс</button></form>`);
      if (request.method === "POST" && url.pathname === "/logout") {
        if (!await csrf(request)) return page(env.APP_ENV, ui("Запрос отклонён"), ui("<p>CSRF не пройдена.</p>"));
        const session = cookie(request, ADMIN_SESSION_COOKIE);
        if (session) {
          await platform<{ ok: boolean }>(env, "/api/internal/admin/session/logout", { method: "POST", session });
        }
        return redirect("/login", clearCookies());
      }
      const session = cookie(request, ADMIN_SESSION_COOKIE);
      if (!session) return redirect("/login", clearCookies());
      const sessionCheck=await platform<unknown>(env,"/api/internal/admin/control/session",{session});
      if(!sessionCheck.response.ok) return redirect("/login",clearCookies());
      if (request.method === "GET" && url.pathname === "/") return controlPage(request,env,session,"overview");
      if (["users","finance","analytics","ai","documents","content","site-content","support","system","search","notifications"].includes(url.pathname.split("/")[1]??"")) return controlPage(request,env,session,url.pathname.slice(1));
      const profileMatch=/^\/lawyers\/([0-9a-f-]{36})$/.exec(url.pathname);
      if(request.method === "GET" && profileMatch) return professionalDetail(request,env,session,profileMatch[1]!);
      if (request.method === "GET" && url.pathname === "/lawyers") return lawyerList(request, env, session);
      if (request.method === "GET" && url.pathname === "/reviews") return reviewList(request, env, session);
      const match = /^\/lawyers\/([0-9a-f-]{36})\/moderate$/.exec(url.pathname);
      if (request.method === "POST" && match && profileIdValid(match[1])) return moderate(request, env, session, match[1]);
      const lifecycleMatch = /^\/lawyers\/([0-9a-f-]{36})\/lifecycle$/.exec(url.pathname);
      if (request.method === "POST" && lifecycleMatch && profileIdValid(lifecycleMatch[1])) return transitionLifecycle(request, env, session, lifecycleMatch[1]);
      const reviewMatch = /^\/reviews\/([0-9a-f-]{36})\/moderate$/.exec(url.pathname);
      if (request.method === "POST" && reviewMatch && profileIdValid(reviewMatch[1])) return moderateReview(request, env, session, reviewMatch[1]);
      return page(env.APP_ENV, ui("Не найдено"), ui("<p>Этот административный маршрут отсутствует.</p>"));
    } catch (error) {
      console.error(JSON.stringify({ event: "admin.request_failed", path: url.pathname }));
      return page(env.APP_ENV, ui("Временно недоступно"), ui("<p>Защищённая операция не выполнена. Повторите позже. Если ошибка сохраняется, проверьте подключение сервера и миграции.</p>"));
    }
  },
} satisfies { fetch(request: Request, env: Env): Promise<Response> };

function profileIdValid(value: string | undefined): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

function freshCsrf():string{const b=new Uint8Array(32);crypto.getRandomValues(b);return btoa(String.fromCharCode(...b)).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");}
async function login(request:Request,env:Env):Promise<Response>{
 const csrfToken=cookie(request,ADMIN_CSRF_COOKIE)??freshCsrf();let challengeId="",notice="";
 if(request.method==="POST"){
  if(!await csrf(request))return new Response(ui("Запрос отклонён"),{status:403,headers:securityHeaders()});
  const f=await request.formData(),ip=request.headers.get("x-juro-client-ip")??"unknown";
  if(f.get("action")==="request"){
   const r=await platform<{challengeId:string}>(env,"/api/internal/admin/auth/request",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email:String(f.get("email")??""),ip})});
   challengeId=r.body?.challengeId??"";notice=r.response.ok?ui("Если адресу разрешён доступ, на него отправлен код. Повторная отправка доступна через 60 секунд."):ui("Не удалось запросить код. Проверьте настройки доставки.");
  }else{
   challengeId=String(f.get("challengeId")??"");
   const r=await platform<{token:string;csrfToken:string;expiresAt:string}>(env,"/api/internal/admin/auth/verify",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({challengeId,code:String(f.get("code")??""),ip})});
   if(r.response.ok&&r.body?.token)return redirect("/",sessionCookies(r.body.token,r.body.csrfToken,r.body.expiresAt));
   notice=ui("Код неверен, истёк или число попыток исчерпано.");
  }
 }
 const headers=securityHeaders();headers.append("set-cookie",`${ADMIN_CSRF_COOKIE}=${csrfToken}; Path=/; Secure; SameSite=Strict; Max-Age=900`);
 const h=`<input type="hidden" name="_csrf" value="${escape(csrfToken)}">`;
 const body=challengeId?ui`<form method="post">${h}<input type="hidden" name="action" value="verify"><input type="hidden" name="challengeId" value="${escape(challengeId)}"><label>Код из письма<input class="otp" name="code" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autofocus></label><button>Войти</button></form><p class="small">Срок действия указан в письме · не более 5 попыток</p><a href="/login">Запросить новый код</a>`:ui`<form method="post">${h}<input type="hidden" name="action" value="request"><label>E-mail<input name="email" type="email" autocomplete="email" required autofocus maxlength="254"></label><button>Получить код</button></form><p class="small">Только для разрешённого администратора.</p>`;
 return new Response(ui`<!doctype html><html lang="${locale()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/assets/juro-app-icon.png"><title>Вход · JURO Control Center</title><style>${css}</style><script src="/assets/control.js"></script></head><body><main class="login"><header class="login-header"><div class="brand"><span class="brand-art"><img class="brand-light" src="/assets/juro-mark-on-light.png" alt=""><img class="brand-dark" src="/assets/juro-mark-on-dark.png" alt=""></span>JURO</div><div class="login-preferences"><button class="icon-button" data-theme-toggle type="button" aria-label="Переключить тему" title="Переключить тему"><span class="theme-moon">${icon("theme")}</span><span class="theme-sun">${icon("sun")}</span></button>${languageControl()}</div></header><h1>Control Center</h1><p class="muted">Управление экосистемой JURO</p>${notice?`<p class="notice" role="status">${escape(notice)}</p>`:""}${body}</main></body></html>`,{headers});
}
type Row=Record<string,unknown>;
const titles:Record<string,string>=localizedLabels({notifications:"Уведомления","site-content":"Контент сайта",overview:"Обзор JURO",users:"Пользователи",finance:"Финансы",analytics:"Аналитика",ai:"Управление AI",documents:"Шаблоны документов",content:"База знаний",support:"Обращения",system:"Система и журнал действий",search:"Поиск по JURO"});
const panel=(title:string,body:string)=>`<section class="panel"><h2>${escape(title)}</h2>${body}</section>`;
function observationCaption(weeks: Row[] | undefined, section: "analytics" | "finance") {
 if(!weeks?.length) return "";
 const sum=(key:string)=>weeks.reduce((n,w)=>n+Number(w[key]??0),0);
 const count=(key:string,n=sum(key))=>`${escape(labels[key])} · ${value(n)}`;
 const latest=weeks[weeks.length-1];
 const parts=section==="finance" ? [count("commitments")] : [
   count("interviews")+(weeks.some(w=>w.minimum_interviews)?"+":""),
   weeks.every(w=>w.validated_customers!=null)?count("validated_customers"):ui("Число подтвердивших известно не за все недели"),
   count("solution_tests"),
 ];
 if(section==="finance") {
   if(latest.commitment_type) parts.push(ui(latest.commitment_type==="written_pilot"?"Письменное согласие на платный пилот":"Согласован следующий шаг к покупке"));
   if(latest.interested_above!=null) parts.push(`${ui("Заинтересованные клиенты")} &gt; ${value(latest.interested_above)}`);
 } else {
   if(sum("experiments")) parts.push(count("experiments"),count("experiment_participants"));
   if(sum("law_firm_interviews")) parts.push(`${ui("Юрфирмы")} · ${value(sum("law_firm_interviews"))}`);
 }
 return `<p class="small">${ui("За полные периоды наблюдения")} · ${parts.join(" / ")}</p>`;
}
function paginate(url:URL,n:number,next:boolean){const link=(p:number)=>{const u=new URL(url);u.searchParams.set("page",String(p));return escape(u.pathname+u.search);};return ui`<div class="pagination">${n>1?ui`<a href="${link(n-1)}">← Предыдущая</a>`:"<span></span>"}<span>Страница ${n}</span>${next?ui`<a href="${link(n+1)}">Следующая →</a>`:"<span></span>"}</div>`;}
function periods(url:URL){return ui`<form class="filters"><label>Период<select name="period">${[["today",ui("Сегодня")],["7",ui("7 дней")],["30",ui("30 дней")],["90",ui("90 дней")],["year",ui("Год")]].map(([v,l])=>`<option value="${v}"${(url.searchParams.get("period")??"30")===v?" selected":""}>${l}</option>`).join("")}</select></label><label>Начало периода<input type="date" name="since" value="${escape(url.searchParams.get("since"))}"></label><label>Конец периода<input type="date" name="until" value="${escape(url.searchParams.get("until"))}"></label><button>Применить</button><span class="small">Asia/Tashkent</span></form>`;}
function filter(url:URL,options:string[]=[],sortable=false){return ui`<form class="filters">${sortable?ui`<label>Конец периода<input type="date" name="until" value="${escape(url.searchParams.get("until"))}"></label>`:""}<label>Поиск<input name="q" type="search" placeholder="Имя, email или ключевое слово" value="${escape(url.searchParams.get("q"))}"></label>${options.length?ui`<label>${sortable?ui("Тип аккаунта"):ui("Статус")}<select name="status"><option value="">Все</option>${options.map(o=>`<option value="${o}"${url.searchParams.get("status")===o?" selected":""}>${value(o)}</option>`).join("")}</select></label>`:""}${sortable?ui`<label>Порядок<select name="sort">${[["newest",ui("Сначала новые")],["oldest",ui("Сначала старые")],["name",ui("По имени")]].map(([v,l])=>`<option value="${v}"${(url.searchParams.get("sort")??"newest")===v?" selected":""}>${l}</option>`).join("")}</select></label>`:""}<button>Применить</button>${url.search?ui`<a href="${escape(url.pathname)}">Сбросить</a>`:""}</form>`;}

function clickFinancePage(data:{reviewAuthority:string;terms?:ClickTerms;monthly?:Row[];latest?:string;settlements:Row[];fiscal:Row[];recovery:Row[];continuity:Row[]},csrfField:string) {
 const canReview=data.reviewAuthority==="allowed";
 const website=data.terms && data.terms.serviceId===data.terms.website.serviceId;
 const paymentForm=canReview?ui`<details><summary>Добавить строку выписки</summary><form method="post">
  ${csrfField}<input type="hidden" name="action" value="statement">
  <label>Сервис CLICK<input name="serviceId" inputmode="numeric" value="${escape(data.terms?.serviceId)}" ${website?"readonly":""} required></label>
  <label>Строка отчёта<input name="reference" required></label>
  <label>Номер расчётной выписки<input name="batchReference" required></label>
  <label>Платёжный документ CLICK<input name="documentId" inputmode="numeric" required></label>
  <label>Движение<select name="movement"><option value="payout">Зачисление</option><option value="refund">Списание по возврату</option></select></label>
  ${website?'<input type="hidden" name="beneficiary" value="juro">':ui`<label>Получатель<select name="beneficiary"><option value="juro">JURO</option><option value="lawyer">Юрист</option></select></label>
  <label>Получатель Split Shop<input name="counterpartyId" type="number" min="1"></label>`}
  <label>Сумма до комиссии, тийин<input name="gross" type="number" min="1" required></label>
  <label>Комиссия, тийин<input name="fee" type="number" required></label>
  <label>Сумма по выписке, тийин<input name="net" type="number" min="0" required></label>
  <label>Дата и время по Ташкенту<input type="datetime-local" name="occurredAt" step="1" required></label>
  <button type="submit">Сверить движение</button>
 </form></details>`:"";
 const documents=data.fiscal.length?data.fiscal.map(row=>{
  const sellers=row.seller==="combined"?["juro","lawyer"]:[String(row.seller)];
  const fieldset=sellers.map(seller=>ui`<fieldset>
     <legend>${seller==="juro"?"JURO":"Юрист"}</legend>
     <label>Услуга<input name="${seller}:name" maxlength="63" required></label>
     <label>ИКПУ<input name="${seller}:classification" pattern="[0-9]{17}" required></label>
     <label>Код упаковки<input name="${seller}:package" pattern="[0-9]{1,20}" required></label>
     <label>Количество<input name="${seller}:quantity" type="number" min="1" required></label>
     <label>Ставка НДС, %<input name="${seller}:vat" type="number" min="0" max="100" required></label>
     <label>ИНН или ПИНФЛ принципала<input name="${seller}:taxId" pattern="[0-9]{9}|[0-9]{14}" ${row.seller==="combined"&&seller==="lawyer"?"required":""}></label>
    </fieldset>`).join("");
  return ui`<article class="panel"><p><a href="/finance/payments/${escape(row.payment_id)}">Платёж ${escape(row.payment_id)}</a> · ${escape(row.kind)} · ${escape(row.seller)} · ${escape(row.status)}</p>
   ${canReview&&row.can_link&&row.status!=="available"?ui`<form method="post">
    ${csrfField}<input type="hidden" name="paymentId" value="${escape(row.payment_id)}">
    <input type="hidden" name="kind" value="${escape(row.kind)}"><input type="hidden" name="seller" value="${escape(row.seller)}">
    <label>Платёжный документ для чека<input name="documentId" readonly value="${escape(row.click_payment_document_id)}"></label>
    <label>Ссылка на запись в отчёте<input name="evidenceReference" required></label>
    <button name="action" value="fiscal_lookup" formnovalidate>Проверить чек в CLICK</button>
    ${row.kind==="sale"&&row.status==="pending"?ui`<details><summary>Данные для отправки чека</summary>
     ${fieldset}
     <label>Картой, тийин<input name="card" type="number" min="0" value="0"></label>
     <label>Кошельком, тийин<input name="wallet" type="number" min="0" value="0"></label>
     <label>Наличными, тийин<input name="cash" type="number" min="0" value="0"></label>
     <button name="action" value="fiscal_submit">Отправить данные в CLICK</button>
    </details>`:""}
   </form>`:row.status!=="available"&&!row.can_link?ui("<p>Для этого чека CLICK должен подтвердить связь с исходным платежом.</p>"):""}
  </article>`;
 }).join(""):ui("<p>Фискальных документов пока нет.</p>");
 const recovery=data.recovery.length?data.recovery.map(row=>ui`<article class="panel">
   <p>Попытка ${escape(row.attempt_id)} · CLICK ${escape(row.click_payment_document_id)} · ${escape(row.provider_status)}</p>
   ${canReview?ui`<form method="post">${csrfField}<input type="hidden" name="action" value="recover_payment">
    <input type="hidden" name="attemptId" value="${escape(row.attempt_id)}">
    <label>Номер документа в отчёте CLICK<input name="documentId" inputmode="numeric" required></label>
    <label>Сумма в отчёте, тийин<input name="amountMinor" type="number" min="1" required></label>
    <label>Строка отчёта<input name="evidenceReference" required></label>
    <label>Подтверждённый результат<select name="resolution">${row.payment_id?ui`<option value="refunded">Полный возврат</option>`:ui`
       <option value="paid">Оплачен</option><option value="cancelled">Отменён</option>`}</select></label>
    ${!row.payment_id?ui`<label>Дата и время оплаты из отчёта, Ташкент<input type="datetime-local" name="occurredAt" step="1"></label>`:""}
    <button type="submit">Проверить и сверить результат</button>
   </form>`:""}
  </article>`).join(""):ui("<p>Платежей для сверки пока нет.</p>");
 const continuity=data.continuity.length?data.continuity.map(row=>ui`<article class="panel">
  <p><a href="/finance/payments/${escape(row.payment_id)}">Платёж</a> · ${escape(row.order_type)} · ${escape(row.reason)} · ${escape(row.status)}</p>
  ${row.ticket_id?ui`<p><a href="/support/${escape(row.ticket_id)}">Обращение</a></p>`:""}
  ${canReview&&row.status==="open"?ui`<form method="post">${csrfField}<input type="hidden" name="action" value="contact_continuity">
    <input type="hidden" name="paymentId" value="${escape(row.payment_id)}">
    <label>Сообщение клиенту<textarea name="message" minlength="10" maxlength="4000" required></textarea></label>
    <button type="submit">Создать обращение</button>
  </form>`:""}
 </article>`).join(""):ui("<p>Обращений о замене пока нет.</p>");
 const results:Record<string,string>={matched:"Движение сверено.",review:"Запись требует сверки.",available:"Чек доступен.",published:"Условия подписок опубликованы.",
  pending:"Чек ожидается.",submitted:"Данные приняты CLICK.",paid:"Оплата подтверждена.",cancelled:"Отмена подтверждена.",refunded:"Полный возврат подтверждён.",
  contacted:"Создано обращение клиента."};
 return ui`<p><a href="/finance">Финансы</a> · <a href="/finance/refunds">Запросы на возврат</a></p>`
   +(data.latest&&results[data.latest]?ui`<p role="status">${escape(results[data.latest])}</p>`:"")
   +(canReview?"":data.reviewAuthority==="reauth"?ui('<p class="notice">Подтвердите вход с 2FA в JURO и войдите в панель заново. На подтверждение условий есть 15 минут.</p>')
     :ui('<p class="notice">Для сверки требуется назначение администратора и подтверждённый вход с 2FA.</p>'))
   +(data.terms?panel(ui("Условия подписок CLICK"),clickTermsPanel(data.terms,canReview,csrfField)):"")
   +(data.monthly?.length?panel(ui("Авансы и перечисления по месяцам"),
     `<div class="finance-breakdown">${table(data.monthly,["month","advance_minor","returned_minor","expected_fee_minor","fee_minor","bank_minor"])}</div>`
     +ui('<p class="small">Время Ташкента. Ожидаемая комиссия рассчитана по авансам. Фактическая комиссия и перечисления учитываются по дате сверенной операции в выписке.</p>')):"")
   +panel(ui("Расчёты с CLICK"),paymentForm+table(data.settlements.map(row=>row.review_reason==="commission_mismatch"
      ? {...row,review_reason:ui("Комиссия отличается от расчёта при оплате")} : row),["reference","batch_reference","payment_document_id","movement","beneficiary",
    "gross_minor","fee_minor","net_minor","occurred_at","status","review_reason"]))
   +panel(ui("Проверить статус в CLICK"),ui`<form class="filters" method="get">
     <label>ID платежа, заказа или попытки JURO<input name="check" required maxlength="36" minlength="36" autocomplete="off"></label>
     <button type="submit">Проверить статус</button>
    </form><p class="small">Только чтение. Код Merchant API не меняет состояние платежа.</p>`)
   +panel(ui("Восстановление результатов оплаты"),recovery)
   +(data.continuity.length?panel(ui("Замена юриста по оплаченному делу"),continuity):"")
   +panel(ui("Фискальные чеки CLICK"),documents);
}

async function controlPage(request:Request,env:Env,session:string,section:string):Promise<Response>{
 const url=new URL(request.url),root=section.split("/")[0]!;
 if(section==="users" && request.method==="GET" && (url.searchParams.has("scope") || url.searchParams.get("status")==="modeled")){
  url.searchParams.delete("scope");
  if(url.searchParams.get("status")==="modeled")url.searchParams.delete("status");
  return redirect(url.pathname+url.search);
 }
 const h=`<input type="hidden" name="_csrf" value="${escape(cookie(request,ADMIN_CSRF_COOKIE)??"")}">`;
 let notice="";
 if(request.method==="POST"){
  if(!await csrf(request,1048576))return new Response(ui("Запрос отклонён"),{status:403,headers:securityHeaders()});
  const f=await request.formData();let data:unknown,endpoint=section;
  if(section==="finance/click"){
   const field=(key:string)=>String(f.get(key)??"").trim();
   const action=field("action");
   if(action==="statement"){
    const occurred=field("occurredAt");
    const occurredAt=occurred.length===16?occurred+":00+05:00":occurred+"+05:00";
    data={evidence:{serviceId:field("serviceId"),reference:field("reference"),batchReference:field("batchReference"),
     documentId:field("documentId"),movement:field("movement"),beneficiary:field("beneficiary"),
     counterpartyId:field("counterpartyId")?Number(field("counterpartyId")):null,currency:"UZS",
     gross:Number(field("gross")),fee:Number(field("fee")),net:Number(field("net")),occurredAt}};
   }else if(action==="publish_subscription_terms"){
    const rate=(key:string)=>/^\d{1,5}$/.test(field(key))?Number(field(key)):null;
    data={action,acquiringRateBps:rate("acquiringRateBps"),vatRateBps:rate("vatRateBps"),evidenceReference:field("evidenceReference")};
   }else if(action==="recover_payment"){
    const occurred=field("occurredAt");
    data={action,attemptId:field("attemptId"),documentId:field("documentId"),amountMinor:Number(field("amountMinor")),
     resolution:field("resolution"),evidenceReference:field("evidenceReference"),
     ...(occurred?{occurredAt:occurred+(occurred.length===16?":00+05:00":"+05:00")}:{})};
   }else if(action==="contact_continuity"){
    data={action,paymentId:field("paymentId"),message:field("message")};
   }else if(action==="fiscal_lookup"||action==="fiscal_submit"){
    const seller=field("seller");
    const common={action,paymentId:field("paymentId"),seller,kind:field("kind"),documentId:field("documentId"),evidenceReference:field("evidenceReference")};
    data=action==="fiscal_lookup"?common:{...common,items:(seller==="combined"?["juro","lawyer"]:[seller]).map(key=>({
     seller:key,name:field(key+":name"),classification:field(key+":classification"),packageCode:field(key+":package"),
     quantity:Number(field(key+":quantity")),vatPercent:Number(field(key+":vat")),
     ...(field(key+":taxId")?{principalTaxId:field(key+":taxId")}:{})
    })),tender:{received_card:Number(field("card")),received_ecash:Number(field("wallet")),received_cash:Number(field("cash"))}};
   }else return new Response(ui("Неизвестное действие"),{status:400,headers:securityHeaders()});
  }else if(section==="finance/refunds"){
   const decision=String(f.get("decision"));
   if(!["approve","decline","confirmed","proportional"].includes(decision))return new Response(ui("Неизвестное действие"),{status:400,headers:securityHeaders()});
   data={paymentId:String(f.get("paymentId")),reason:String(f.get("reason")??""),
    ...(decision==="proportional"?{amountMinor:Number(f.get("amountMinor")),receipt:String(f.get("receipt")??""),evidence:String(f.get("evidence")??"")}:
     decision==="confirmed"?{providerEvidence:String(f.get("providerEvidence")??"")}:{approve:decision==="approve"})};
  }else if(root==="users"){
   const action=String(f.get("action")),fields:Record<string,string>={};for(const [k,v]of f)if(k.startsWith("field:")&&typeof v==="string")fields[k.slice(6)]=v;
   data={action,reason:String(f.get("reason")??""),...(action==="delete"?{confirmation:String(f.get("confirmation")??"")} : {}),...(action==="edit"?{fields}:{})};
  }else if(root==="support")data={action:String(f.get("action")),body:String(f.get("body")??"")};
  else if(root==="site-content"){
   endpoint="site-content";const action=String(f.get("action"));
   data=action==="save_draft"?{action,...(f.get("id")?{id:String(f.get("id"))}:{}),kind:String(f.get("kind")),slug:String(f.get("slug")),locale:String(f.get("locale")),position:Number(f.get("position")),title:String(f.get("title")),description:String(f.get("description")),body:String(f.get("body")),image:f.get("image")?String(f.get("image")):null,seoTitle:String(f.get("seoTitle")),seoDescription:String(f.get("seoDescription"))}:{action,id:String(f.get("id")),...(f.get("versionId")?{versionId:String(f.get("versionId"))}:{})};
  }
  else if(root==="content"){
   endpoint="content";const action=String(f.get("action")),articleId=String(f.get("articleId")??"");
   if(action==="save_draft"){
    const content=JSON.parse(String(f.get("content")));for(const key of ["slug","category","titleRu","titleUz","summaryRu","summaryUz"])content[key]=String(f.get(key));
    for(const key of ["titleEn","summaryEn"])content[key]=String(f.get(key)??"").trim()||null;
    for(const language of ["Ru","Uz","En"]){const blocks=content["body"+language];if(blocks)for(let i=0;i<blocks.length;i++){blocks[i].heading=String(f.get(`body:${language}:${i}:heading`)??blocks[i].heading);blocks[i].paragraphs=String(f.get(`body:${language}:${i}:paragraphs`)??blocks[i].paragraphs.join("\n\n")).split(/\n\s*\n/).map((v:string)=>v.trim()).filter(Boolean);}}
    data={action,...(articleId?{articleId}:{}),content};
   }else data={action,articleId,...(action==="publish"?{versionId:String(f.get("versionId"))}:{status:"archived"})};
  }
  else if(root==="documents"){
   if(f.get("categoryAction")){endpoint="document-categories";data={slug:String(f.get("slug")),titleRu:String(f.get("titleRu")),titleUz:String(f.get("titleUz")),position:Number(f.get("position")),active:f.get("active")==="on"};}else{
   if(section==='documents/new')endpoint=`documents/${url.searchParams.get("code")}`;
   const action=String(f.get("action"));
   try{
    if(action==="save_draft"){
     const definition=JSON.parse(String(f.get("definition")));
     definition.allowedPlans=String(f.get("allowedPlans")??"").split(",").map(v=>v.trim()).filter(Boolean);
     for(const k of ["titleRu","titleUz","descriptionRu","descriptionUz","categorySlug","status"])definition[k]=String(f.get(k)??definition[k]);
     for(let si=0;si<definition.questionnaire.length;si++)for(let fi=0;fi<definition.questionnaire[si].fields.length;fi++){
      const field=definition.questionnaire[si].fields[fi],prefix=`question:${si}:${fi}:`;
      if(f.has(prefix+"ru")){field.label.ru=String(f.get(prefix+"ru"));field.label.uz=String(f.get(prefix+"uz"));field.required=f.get(prefix+"required")==="on";const dependency=String(f.get(prefix+"condition")??"").trim();if(dependency)field.condition={field:dependency,operator:String(f.get(prefix+"operator")),value:String(f.get(prefix+"value")??"")};else delete field.condition;}
     }
     if(String(f.get("newParagraphRu")??"").trim())definition.generationSchema.paragraphs.push({id:`paragraph-${crypto.randomUUID()}`,kind:"body",text:{ru:String(f.get("newParagraphRu")),uz:String(f.get("newParagraphUz")??"")}});
     for(let i=0;i<definition.generationSchema.paragraphs.length;i++){const p=definition.generationSchema.paragraphs[i];if(f.has(`paragraph:${i}:ru`)){p.text.ru=String(f.get(`paragraph:${i}:ru`));p.text.uz=String(f.get(`paragraph:${i}:uz`));}}
     if(f.get("newFieldId")){if(!definition.questionnaire.length)definition.questionnaire.push({id:"main",title:{ru:ui("Сведения"),uz:"Ma’lumotlar"},fields:[]});definition.questionnaire[Number(f.get("stepIndex")??0)].fields.push({id:String(f.get("newFieldId")),type:String(f.get("newFieldType")),label:{ru:String(f.get("newFieldRu")),uz:String(f.get("newFieldUz"))},required:f.get("newFieldRequired")==="on"});}
     data={action,definition};
    }else if(action==="preview"){
     const answers:Record<string,string>={};for(const[k,v]of f)if(k.startsWith("test:")&&typeof v==="string")answers[k.slice(5)]=v;
     data={action,versionId:String(f.get("versionId")),answers};
    }else data={action,versionId:String(f.get("versionId"))};
   }catch{return page(env.APP_ENV,ui("Шаблон"),ui("<p>Не удалось проверить поля шаблона. Изменения не сохранены.</p>"));}
  }
  }
  else if(root==="system"){endpoint=f.get("key")?"system/settings":"system/retry-email";data=f.get("key")?{key:String(f.get("key")),value:String(f.get("key")).startsWith("feature.")?f.get("value")==="true":Number(f.get("value"))}:{id:String(f.get("id"))};}
  else if(root==="ai"){
   endpoint=String(f.get("endpoint"));const provider=String(f.get("provider"));
   if(endpoint==="ai/settings"){
    const settings:Record<string,unknown>={expectedVersion:Number(f.get("expectedVersion")),reason:String(f.get("reason")),responseTone:String(f.get("responseTone"))};for(const k of ["openaiChatModel","openaiDeepModel","anthropicChatFallbackModel","anthropicDocumentModel","openaiDocumentFallbackModel"])settings[k]=String(f.get(k));
    data={settings,systemInstructions:String(f.get("systemInstructions")??""),apply:f.get("apply")!=="false"};
   }else data=endpoint==="ai/circuit"?{provider,state:String(f.get("state"))}:{provider,dailyCostLimitMicrousd:Math.round(Number(f.get("budget"))*1e6),rollingFailureLimit:Number(f.get("failures")),rollingWindowMinutes:Number(f.get("window")),enabled:true,effectiveFrom:new Date().toISOString()};
  }else return new Response(ui("Нет такого действия"),{status:405});
  const r=await platform<{code?:string;articleId?:string;id?:string;status?:string;preview?:{plainText:string}}>(env,`/api/internal/admin/control/${endpoint}`,{session,method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)});
  if(r.response.ok && r.body?.preview)notice="PREVIEW:"+r.body.preview.plainText;
  else if(r.response.ok && root==="site-content" && r.body?.id)return redirect(`/site-content/${r.body.id}?saved=1`);
  else if(r.response.ok && section==="finance/click")return redirect("/finance/click?result="+encodeURIComponent(r.body?.status??"saved"));
  else if(r.response.ok)return redirect(root==="content"&&r.body?.articleId?`/content/${encodeURIComponent(r.body.articleId)}`:url.pathname+"?saved=1");
  if(!r.response.ok)notice=r.body?.code==="ADMIN_JURO_PROFILE_REQUIRED"?ui("Для этого действия требуется существующий профиль JURO с разрешённым e-mail администратора."):ui("Изменение не сохранено. Проверьте поля и состояние объекта.");
 }
 const checkPayment=section==="finance/refunds"||section==="finance/click"?url.searchParams.get("check"):null;
 if(checkPayment && /^[a-f0-9-]{36}$/i.test(checkPayment)){
  const result=await platform<{providerStatus:number|null;documentId:string|null}>(env,`/api/internal/admin/control/finance/refunds?check=${encodeURIComponent(checkPayment)}`,{session});
  notice=result.body?.providerStatus==null?ui("Статус CLICK недоступен."):ui`Документ CLICK ${result.body.documentId} · payment_status = ${result.body.providerStatus}`;
  url.searchParams.delete("check");
 }
 const r=await platform<any>(env,`/api/internal/admin/control/${section}${url.search}`,{session});
 if(r.response.status===403)return redirect("/login",clearCookies());
 if(!r.response.ok||!r.body)return page(env.APP_ENV,titles[root]??ui("Карточка"),ui('<p class="notice">Не удалось загрузить данные. Проверьте подключение сервера и миграции.</p>'));
 const d=r.body;let body="";const tbl=(rows:Row[],cols:string[],link?:{key:string;path:string;suffix?:string})=>table(rows??[],cols,link);
 if(section==="finance/click"){
  body=clickFinancePage(d,h);
 }else if(section==="finance/refunds"){
  const canDecide=d.reviewAuthority==="allowed";
  body=ui`<p><a href="/finance">Финансы</a></p>`+panel(ui("Запросы на возврат"),
   (d.reviewAuthority==="reauth"?ui('<p class="notice">Подтвердите вход с 2FA в JURO и войдите в панель заново.</p>')
    : !canDecide?ui('<p class="notice">Для решения требуется право подтверждать возвраты.</p>'):"")+
   (d.requests.length ? d.requests.map((row:Row)=>ui`<article class="panel">
    <h3>${escape(row.subject)} · ${value(Number(row.amount_minor)/100)} ${escape(row.currency)}</h3>
    <p>${escape(row.request_reason)}</p><p>${escape(row.product)} · ${escape(row.payment_status)} · ${escape(row.status)} · <a href="/support/${escape(row.ticket_id)}">Обращение</a></p>
    <p class="small"><a href="/finance/payments/${escape(row.id)}">Платёж</a> · Заказ ${escape(row.order_id)} · CLICK ${escape(row.click_payment_document_id)}</p>
    ${row.term_start && row.term_end ? ui`<p>Период ${escape(row.term_start)} — ${escape(row.term_end)}. Использовано за период — ответов ${value(row.answers_used)}, черновиков ${value(row.drafts_used)}, страниц ${value(row.pages_used)}.</p>` : ""}
    ${row.adjustment_kind && row.adjustment_kind!=="upgrade" ? ui`<p>Дополнительный пакет — ${value(row.adjustment_units)} единиц.</p>` : ""}
    ${row.order_type==="LAWYER_HANDOFF" ? ui`<p>${row.handoff_delivered?"Доступ был предоставлен":"Доступ не предоставлен"} · документов ${value(row.handoff_documents)}</p>` : ""}
    ${row.proposal_status ? ui`<p>Статус предложения — ${escape(row.proposal_status)}</p>` : ""}
    ${row.settlement_status ? ui`<p>Расчёты с юристом — ${escape(row.settlement_status)}</p>` : ""}
    ${row.status==="requested" ? ui`<p>${row.merchant_review_available ? "Проверьте условия возврата платежа в CLICK." : "Возврат через API сейчас недоступен. Одобренный запрос поступит на сверку."}</p>` : ""}
    ${row.decision_reason?ui`<p>${escape(row.decision_reason)}</p>`:""}
    <p><a href="?check=${escape(row.id)}">Проверить статус в CLICK</a></p>
    ${canDecide && row.status==="requested"?ui`<form method="post">${h}
      <input type="hidden" name="paymentId" value="${escape(row.id)}">
      <label>Причина решения<textarea name="reason" required minlength="4" maxlength="2000"></textarea></label>
      <button name="decision" value="approve">Одобрить полный возврат</button>
      <button name="decision" value="decline">Отклонить</button>
    </form>`:""}
    ${Number(row.returned_minor)>0 ? ui`<p>Возвращено частично · ${value(row.returned_minor)} тийин</p>`:""}
    ${canDecide && row.order_type==="SUBSCRIPTION" && ["requested","review"].includes(String(row.status))?ui`<details>
      <summary>Зафиксировать частичный возврат через финансовый отдел</summary>
      <form method="post">${h}
      <input type="hidden" name="paymentId" value="${escape(row.id)}">
      <label>Подтверждённая сумма в тийинах<input name="amountMinor" type="number" min="1" step="1" required></label>
      <label>Номер подтверждения<input name="evidence" pattern="[A-Za-z0-9_-]{4,96}" required></label>
      <label>Ссылка на чек возврата<input name="receipt" type="url" required></label>
      <label>Сообщение клиенту<textarea name="reason" required minlength="4" maxlength="2000"></textarea></label>
      <button name="decision" value="proportional">Записать выполненный возврат</button>
      </form></details>`:""}
    ${canDecide && !Number(row.returned_minor) && ["processing","review"].includes(String(row.status))?ui`<form method="post">${h}
      <input type="hidden" name="paymentId" value="${escape(row.id)}">
      <label>Номер подтверждения возврата в CLICK<input name="providerEvidence" pattern="[A-Za-z0-9_-]{4,96}" required></label>
      <label>Сообщение клиенту<textarea name="reason" required minlength="4" maxlength="2000"></textarea></label>
      <button name="decision" value="confirmed">Зафиксировать подтверждённый возврат</button>
    </form>`:""}
   </article>`).join("") : ui("<p>Запросов пока нет.</p>")))+panel(ui("Платежи на сверке"),
     tbl(d.exceptions,["id","provider_status","click_payment_document_id","updated_at"]));
 }else if(section.startsWith("finance/payments/")){
  body=ui`<p><a href="/finance/refunds">Запросы на возврат</a> · <a href="/finance/click?check=${escape(section.split("/")[2])}">Проверить статус в CLICK</a></p>`+
   panel(ui("Платёж"),tbl(d.payments,["id","workspace_id","subscription_id","amount_minor","currency","status","provider_payment_id","received_at"]));
 }else if(root==="overview"){
  const a=d.audience,pending=d.professionals.filter((p:Row)=>p.marketplace_status==="pending_review").reduce((s:number,p:Row)=>s+Number(p.count),0);
  const change=Number(a.previous_registrations)>0?ui`${Math.round((a.registrations/a.previous_registrations-1)*100)}% к предыдущему периоду`:ui("Нет базы сравнения");
  const m=(l:string,n:unknown,href:string,c:string)=>`<a class="metric" href="${href}"><span>${l}</span><strong>${n===null?"—":value(n)}</strong><span>${c}</span></a>`;
  const modeled=ui("Включая историческую оценку");
  const range=escape(url.search);
  const estimate=(amount:unknown,description:string)=>Number(amount)>0 ? `${description} · ${modeled}` : description;
  body=periods(url)+ui`<p class="muted">Что происходит, что изменилось и что требует решения</p><div class="metrics">${m(ui("Пользователи"),a.total,"/users"+range,estimate(d.modeled?.total,ui("На конец периода")))}${m(ui("Новые регистрации"),a.registrations,"/analytics"+range,estimate(d.modeled?.registrations||d.modeled?.previousRegistrations,change))}${m(ui("Активные пользователи"),a.active,"/analytics"+range,estimate(d.modeled?.active,ui("За выбранный период")))}${m(ui("На рассмотрении"),pending,"/lawyers?status=pending_review",ui("Профессиональные профили"))}${m(ui("Запросы AI"),d.ai.requests,"/ai"+range,estimate(d.modeled?.requests,ui("За выбранный период")))}${m(ui("Ошибки AI"),d.ai.errors,"/ai"+range,ui("Технические ошибки"))}</div>`;
  body+=`<div class="grid">${panel(ui("Регистрации по дням"),d.trend.length?ui`${(d.modeled?.active||d.modeled?.registrations)?`<p class="small">${modeled}</p>`:""}${registrationChart(d.trend)}<details><summary>Данные графика</summary>${tbl(d.trend,["day","registrations","active_users","requests"])}</details>`:ui('<p class="muted">Нет регистраций за период.</p>'))}${panel(ui("Требует внимания"),`<div class="attention-list">${[["/lawyers?status=pending_review",ui("Проверка профилей"),ui("Сведения и документы специалистов"),pending,"shield"],["/support?status=open",ui("Обращения"),ui("Вопросы пользователей"),d.attention.tickets,"message"],["/system",ui("Доставка уведомлений"),ui("Сообщения с ошибками"),d.attention.failed_deliveries,"bell"]].map(([href,label,caption,count,glyph])=>`<a href="${href}">${icon(String(glyph))}<span><strong>${label}</strong><small>${caption}</small></span><b>${value(count)}</b></a>`).join("")}</div>`)}</div>`+panel(ui("Посещения"),`<p class="small">${escape(ui(d.traffic.message))}</p>`+tbl(d.traffic.totals,["application","visitors","sessions","page_views"]))+panel(ui("Финансы по валютам"),ui`<a href="/finance">Открыть финансовый раздел</a>`+tbl(d.financial.metrics,["currency","gross_received_minor","mrr_minor","paying_workspaces"]));
 }else if(root==="users"&&section==="users"){
  const rows=d.users.map((user:Row)=>({...user,dataset:ui("Данные платформы")}));
  const columns=["full_name","email","phone","account_type","dataset","created_at","blocked","last_activity","subscription"];
  const link={key:"full_name",path:"/users/",suffix:url.searchParams.get("until")?"?until="+encodeURIComponent(url.searchParams.get("until")!):""};
  body=filter(url,["individual","entrepreneur","business","lawyer"],true)+ui`<p class="muted">Найдено: ${value(d.total)}</p><a class="button" href="/api/users/export${escape(url.search)}">Экспорт CSV (до 10 000 записей)</a>`
    +panel(ui("Реестр"),tbl(rows,columns,link)+paginate(url,d.page,d.page*25<d.total));
 }
 else if(root==="users" && d.user?.record_source==="modeled"){
  const u=d.user;
  body=panel(ui("Профиль"),ui('<p class="small">Смоделированный профиль. Имя и адрес электронной почты вымышлены. Даты взяты из исторической модели активности.</p>')+
    tbl([u],["full_name","email","account_type","blocked","created_at","last_activity"]));
 }
 else if(root==="users"){
  const u=d.user;body=`<p class="muted">${escape(u.id)} · ${value(u.lifecycle_status)} · ${u.blocked?ui("Заблокирован"):ui("Доступ разрешён")}</p>`+panel(ui("Профиль"),ui`<form method="post">${h}<input name="action" type="hidden" value="edit">${accountFields(u)}<p class="small">Смена контакта сбрасывает его подтверждение. Административные права здесь не назначаются.</p><button>Сохранить профиль</button></form>`);
  body+=`<div class="grid">${panel(ui("Доступ"),ui`<form method="post">${h}<input name="action" type="hidden" value="${u.blocked?"unblock":"block"}"><label>Причина<textarea name="reason" required maxlength="4000"></textarea></label><button class="${u.blocked?"":"danger"}">${u.blocked?ui("Разблокировать"):ui("Заблокировать и прекратить сеансы")}</button></form>`)}${panel(ui("Служебная заметка"),ui`<form method="post">${h}<input name="action" type="hidden" value="note"><label>Только для администратора<textarea name="reason" required maxlength="4000"></textarea></label><button>Добавить</button></form>${tbl(d.notes,["body","created_at"])}`)}</div>`+panel(ui("Профессиональные профили"),tbl(d.profiles,["display_name","status","marketplace_status"]))+panel(ui("Подписки"),tbl(d.subscriptions,["plan_code","status","current_period_ends_at"]))+panel(ui("Платежи"),observationCaption(d.observations,"finance")+tbl(d.payments,["amount_minor","currency","status","created_at"]))+panel(ui("Обращения"),tbl(d.tickets,["subject","status","created_at"],{key:"subject",path:"/support/"}));
  body+=panel(ui("Удаление аккаунта"),ui`<details><summary>Открыть параметры удаления</summary><p>JURO удалит или обезличит персональные данные и частные файлы через существующий механизм удаления. Финансовые записи и минимальный журнал сохраняются. При зависимостях, требующих передачи рабочего пространства, удаление будет остановлено с указанием причины.</p><form method="post">${h}<input type="hidden" name="action" value="delete"><label>Причина<textarea name="reason" required maxlength="4000"></textarea></label><label>Подтвердите удаление: введите ID пользователя<input name="confirmation" required pattern="${escape(u.id)}" autocomplete="off"></label><button class="danger">Удалить и обезличить данные</button></form></details>`);
 }else if(root==="finance")body=ui`<p><a href="/finance/refunds">Запросы на возврат</a> · <a href="/finance/click">Сверка CLICK</a></p>`+periods(url)+(d.integration.state!=="connected"?`<p class="notice">${escape(ui(d.integration.message))}</p>`:"")+panel(ui("Платежи"),observationCaption(d.observations,"finance")+tbl(d.payments,["id","workspace_id","subscription_id","seat_count","amount_minor","currency","status","provider_payment_id","created_at"]))+panel(ui("Подписки"),ui`<p class="small">Активные подписки · ${value(d.subscribers.filter((s:Row)=>s.status==="active").reduce((total:number,s:Row)=>total+Number(s.count),0))}</p>`+tbl(d.subscriptions,["id","plan_code","status","provider","assigned_on","billing_period","current_period_ends_at","cancel_at_period_end"])+paginate(url,d.page,d.hasNext))+panel(ui("Платежи по валюте и статусу"),tbl(d.totals,["currency","status","amount_minor","count"]))+panel(ui("Финансовые показатели"),(d.includesModeledAudience?ui('<p class="small">ARPU и доля платящих используют аудиторию обзора, включая историческую оценку.</p>'):"")+tbl(d.metrics,["currency","gross_received_minor","refunded_minor","net_after_recorded_refunds_minor","mrr_minor","arr_minor","arpu_minor","arppu_minor","paying_workspaces","paying_users","payment_conversion","subscriber_churn","revenue_churn","recognized_revenue_minor","provider_fees_minor"]))+panel(ui("Состояния и переходы подписок"),tbl(d.subscribers,["status","plan_code","count","expiring"])+ui`<p class="small">История состояний: ${escape(d.historyStartedAt??ui("нет данных"))}</p>`+tbl(d.transitions,["subscription_id","status","plan_code","recorded_at"]))+panel(ui("Проведённые финансовые записи"),tbl(d.ledger,["currency","code","debit_net_minor","entries"]))+panel(ui("Расходы AI"),ui`<p>Оценка, микро USD: ${value(d.ai.estimated_cost_microusd)}</p><p class="small">Расходы остальных направлений не учтены.</p>`)+panel(ui("Регулярная выручка"),tbl(d.mrr,["currency","mrr_minor"])+ui`<details><summary>Методика расчёта</summary>${Object.values(d.definitions).map(v=>`<p class="small">${escape(ui(String(v)))}</p>`).join("")}</details>`);
 else if(root==="analytics")body=periods(url)+panel(ui("Завершённые регистрации"),ui('<p class="small">Завершённые регистрации по дням и типам аккаунтов.</p>')+observationCaption(d.observations,"analytics")+tbl(d.registrations,["day","account_type","record_source","count"]))+panel(ui("Использование AI-функций"),tbl(d.features,["feature","status","runs","users"]))+panel(ui("Посещаемость и воронки"),ui`<p class="notice">Посещаемость собирается после согласия посетителя. История до подключения недоступна.</p><p class="muted">Событийные воронки и окно расчёта приведены ниже.</p>`);
 else if(root==="ai"){
  body=periods(url)+panel(ui("Использование"),ui('<p class="small">Стоимость — оценка из журнала запросов, микро USD (1 USD = 1 000 000); это не счёт провайдера.</p>')+tbl(d.summary,["provider","model","status","requests","users","input_tokens","output_tokens","estimated_cost_microusd","average_latency_ms"]))+panel(ui("Технический журнал"),tbl(d.runs,["id","provider","model","status","latency_ms","error_code","created_at"])+paginate(url,d.page,d.runs.length===25));
  body+=`<div class="grid">${panel(ui("Бюджет провайдера"),ui`<form method="post">${h}<input name="endpoint" type="hidden" value="ai/budget"><label>Провайдер<select name="provider"><option>openai</option><option>anthropic</option></select></label><label>Дневной бюджет, USD<input name="budget" type="number" min="0.01" step="0.01" required></label><label>Порог ошибок<input name="failures" type="number" min="2" max="100000" value="10" required></label><label>Окно, минуты<input name="window" type="number" min="1" max="1440" value="15" required></label><button>Применить к backend</button></form>`)}${panel(ui("Доступность провайдера"),ui`<form method="post">${h}<input name="endpoint" type="hidden" value="ai/circuit"><label>Провайдер<select name="provider"><option>openai</option><option>anthropic</option></select></label><label>Режим<select name="state"><option value="open">Остановить запросы</option><option value="closed">Возобновить запросы</option></select></label><button>Применить</button></form><p class="small">Действует через существующую серверную защиту провайдеров.</p>`)}</div>`+panel(ui("Текущая маршрутизация"),`<dl>${Object.entries(d.settings.current).filter(([k])=>/Model|Tone|version|source/.test(k)).map(([k,v])=>`<dt>${escape(k)}</dt><dd>${value(v)}</dd>`).join("")}</dl>`);
  const settingForm=(settings:Record<string,unknown>,instructions:string,caption:string)=>ui`<form method="post">${h}<input name="endpoint" type="hidden" value="ai/settings"><input name="expectedVersion" type="hidden" value="${escape(d.history[0]?.version??0)}"><div class="details">${[["openaiChatModel",ui("Чат OpenAI"),"openai"],["openaiDeepModel",ui("Глубокий анализ OpenAI"),"openai"],["anthropicChatFallbackModel",ui("Резервный чат Anthropic"),"anthropic"],["anthropicDocumentModel",ui("Документы Anthropic"),"anthropic"],["openaiDocumentFallbackModel",ui("Резервные документы OpenAI"),"openai"]].map(([k,label,provider])=>`<label>${label}<select name="${k}">${d.settings.allowlist[provider!].map((model:string)=>`<option${settings[k!]===model?" selected":""}>${escape(model)}</option>`).join("")}</select></label>`).join("")}<label>Стиль ответа<select name="responseTone">${["clear","formal","concise"].map(t=>`<option${settings.responseTone===t?" selected":""}>${t}</option>`).join("")}</select></label></div><label>Дополнительные системные инструкции<textarea name="systemInstructions" maxlength="16000">${escape(instructions)}</textarea></label><label>Причина изменения<input name="reason" minlength="10" maxlength="500" required></label><div class="actions"><button name="apply" value="false">Сохранить черновик</button><button name="apply" value="true">${caption}</button></div></form>`;
  body+=panel(ui("Маршрутизация и системные инструкции"),settingForm(d.settings.current,d.settings.current.systemInstructions??"",ui("Применить к backend")));
  body+=panel(ui("Версии и возврат"),d.history.map((ver:Row)=>ui`<details><summary>Версия ${escape(ver.version)} · ${value(ver.created_at)} · ${ver.applied_at?ui("Применена"):ui("Черновик")}</summary>${settingForm(ver.settings as Row,String(ver.system_instructions),ui("Применить эту версию"))}</details>`).join("")||ui('<p class="muted">Административных версий пока нет.</p>'));
 }else if(root==="documents"&&section==="documents")body=filter(url)+panel(ui("Конструктор документов"),tbl(d.registry,["key","category","active","version"],{key:"key",path:"/documents/"})+paginate(url,d.page,d.page*25<d.registryTotal))+panel(ui("Статистика библиотеки"),ui('<p class="small">Частные документы пользователей здесь не отображаются.</p>')+tbl(d.templates,["key","category","active","documents","generated","updated_at"])+paginate(url,d.page,d.templates.length===25))+panel(ui("Новый шаблон"),ui('<form action="/documents/new" method="get"><label>Семизначный код<input name="code" pattern="[0-9]{7}" required></label><button>Создать</button></form>'))+panel(ui("Категории"),ui`<form method="post">${h}<input name="categoryAction" value="save" type="hidden"><label>Адрес категории<input name="slug" pattern="[a-z0-9-]+" required></label><label>Русский<input name="titleRu" required></label><label>Узбекский<input name="titleUz" required></label><label>Порядок<input name="position" type="number" value="0" min="0"></label><label><input name="active" type="checkbox" checked> Активна</label><button>Сохранить категорию</button></form>`);
 else if(root==="documents"){
  const def=d.definition;
  body=panel(ui("Версии"),d.versions.map((v:Row)=>ui`<div class="actions"><span>${escape(v.version)} · ${value(v.created_at)} · ${v.published_at?ui("Опубликовано"):ui("Черновик")}</span><form method="post">${h}<input type="hidden" name="versionId" value="${escape(v.id)}"><button name="action" value="publish">Опубликовать / вернуть эту версию</button></form></div>`).join("")||ui('<p class="muted">Административных версий пока нет.</p>'));
  body+=panel(ui("Описание, вопросы и текст"),ui`<form method="post">${h}<input name="action" value="save_draft" type="hidden"><input type="hidden" name="definition" value="${escape(JSON.stringify(def))}"><div class="details"><label>Название на русском<input name="titleRu" value="${escape(def.titleRu)}" required maxlength="300"></label><label>Название на узбекском<input name="titleUz" value="${escape(def.titleUz)}" required maxlength="300"></label><label>Категория<input name="categorySlug" value="${escape(def.categorySlug)}" required></label><label>Доступность<select name="status">${[["draft",ui("Черновик")],["published",ui("Опубликован")],["archived",ui("Архив")]].map(([key,label])=>`<option value="${key}"${def.status===key?" selected":""}>${label}</option>`).join("")}</select></label></div><label>Тарифы через запятую (пусто — все)<input name="allowedPlans" value="${escape((def.allowedPlans??[]).join(","))}"></label><label>Описание на русском<textarea name="descriptionRu">${escape(def.descriptionRu)}</textarea></label><label>Описание на узбекском<textarea name="descriptionUz">${escape(def.descriptionUz)}</textarea></label><h3>Вопросы конструктора</h3>${def.questionnaire.map((step:any,si:number)=>`<details><summary>${escape(step.title.ru)}</summary>${step.fields.map((field:any,fi:number)=>ui`<fieldset style="border:1px solid var(--line);padding:16px;margin:12px 0"><legend>${escape(field.id)} · ${escape(field.type)}</legend><div class="details"><label>Вопрос на русском<input name="question:${si}:${fi}:ru" value="${escape(field.label.ru)}" required></label><label>Вопрос на узбекском<input name="question:${si}:${fi}:uz" value="${escape(field.label.uz)}" required></label></div><label><span><input type="checkbox" name="question:${si}:${fi}:required"${field.required?" checked":""}> Обязательно заполнить</span></label><div class="details"><label>Показывать при условии: ID поля<input name="question:${si}:${fi}:condition" value="${escape(field.condition?.field)}"></label><label>Условие<select name="question:${si}:${fi}:operator">${["equals","not-equals","includes","truthy","falsy","filled","empty"].map(o=>`<option${field.condition?.operator===o?" selected":""}>${o}</option>`).join("")}</select></label><label>Значение<input name="question:${si}:${fi}:value" value="${escape(field.condition?.value)}"></label></div></fieldset>`).join("")}</details>`).join("")}<details><summary>Добавить вопрос</summary><div class="details"><label>ID нового поля<input name="newFieldId" pattern="[-a-zA-Z0-9_.]+"></label><label>Тип<select name="newFieldType">${["short-text","long-text","date","number","money","email","phone"].map(v=>`<option>${v}</option>`).join("")}</select></label><label>Шаг<select name="stepIndex">${def.questionnaire.length?def.questionnaire.map((st:any,i:number)=>`<option value="${i}">${escape(st.title.ru)}</option>`).join(""):ui('<option value="0">Первый шаг</option>')}</select></label><label>На русском<input name="newFieldRu"></label><label>На узбекском<input name="newFieldUz"></label><label><span><input name="newFieldRequired" type="checkbox"> Обязательный</span></label></div></details><details><summary>Юридический текст шаблона</summary><p class="small">Существующее содержание изменяется только явно введёнными вами значениями.</p><label>Новый абзац на русском<textarea name="newParagraphRu"></textarea></label><label>Новый абзац на узбекском<textarea name="newParagraphUz"></textarea></label>${def.generationSchema.paragraphs.map((p:any,i:number)=>ui`<label>${escape(p.id)} · Русский<textarea name="paragraph:${i}:ru">${escape(p.text.ru)}</textarea></label><label>Узбекский<textarea name="paragraph:${i}:uz">${escape(p.text.uz)}</textarea></label>`).join("")}</details><button>Сохранить новую версию</button></form>`);
  body+=panel(ui("Тестовое заполнение"),d.versions.length?ui`<form method="post">${h}<label>Сохранённая версия<select name="versionId">${d.versions.map((v:Row)=>`<option value="${escape(v.id)}">${escape(v.version)}</option>`).join("")}</select></label><div class="details">${def.questionnaire.flatMap((st:any)=>st.fields).map((f:any)=>`<label>${escape(f.label.ru)}<input name="test:${escape(f.id)}"></label>`).join("")}</div><button name="action" value="preview">Предпросмотр сформированного текста</button></form>${notice.startsWith("PREVIEW:")?`<pre>${escape(notice.slice(8))}</pre>`:""}`:ui('<p class="muted">Сначала сохраните версию.</p>'));
 }
 else if(root==="support"&&section==="support")body=filter(url,["open","in_progress","resolved","closed"])+panel(ui("Обращения"),tbl(d.tickets,["subject","category","severity","status","full_name","created_at"],{key:"subject",path:"/support/"})+paginate(url,d.page,d.tickets.length===25));
 else if(root==="support"){
  if(!d.ticket)return page(env.APP_ENV,ui("Обращение не найдено"),ui("<p>Запись недоступна.</p>"));
  body=`<p>${escape(d.ticket.subject)} · ${value(d.ticket.status)}</p>`+panel(ui("Переписка"),tbl(d.messages,["author_type","body","created_at"]));
  body+=`<div class="grid">${panel(ui("Ответ пользователю"),ui`<form method="post">${h}<input name="action" type="hidden" value="reply"><label>Публичный ответ<textarea name="body" required maxlength="4000"></textarea></label><button>Отправить внутри JURO</button></form>`)}${panel(ui("Внутренняя заметка"),ui`<form method="post">${h}<input name="action" type="hidden" value="note"><label>Не видна пользователю<textarea name="body" required maxlength="4000"></textarea></label><button>Сохранить</button></form>${tbl(d.notes,["body","created_at"])}`)}</div>`+panel(ui("Статус"),ui`<form method="post">${h}<input name="action" type="hidden" value="status"><label>Обработка<select name="body">${["open","in_progress","resolved","closed"].map(s=>`<option value="${s}"${s===d.ticket.status?" selected":""}>${value(s)}</option>`).join("")}</select></label><button>Изменить статус</button></form>`);
 }else if(root==="system")body=panel(ui("Интеграции"),`<dl>${Object.entries(d.integrations).map(([k,v])=>`<dt>${escape(({email:ui("Электронная почта"),payments:ui("Платежи"),analytics:ui("Аналитика"),database:ui("База данных")} as Record<string,string>)[k]??k)}</dt><dd>${value(v)}</dd>`).join("")}</dl>`)+panel(ui("Доставка уведомлений"),tbl(d.delivery,["subject","status","attempts","last_error","created_at"])+d.delivery.filter((v:Row)=>v.status==="failed").map((v:Row)=>ui`<form method="post">${h}<input name="id" type="hidden" value="${escape(v.id)}"><button>Повторить: ${escape(v.subject)}</button></form>`).join(""))+panel(ui("Журнал действий"),tbl(d.audit,["created_at","actor_email","action","entity_type","entity_id"])+paginate(url,d.page,d.audit.length===25));
 else if(root==="notifications")body=panel(ui("Требует внимания"),d.notifications.length?d.notifications.map((v:Row)=>`<p><span class="badge">${escape(v.type)}</span> <a href="${v.type==='professional'?'/lawyers/'+encodeURIComponent(String(v.id)):v.type==='support'?'/support/'+encodeURIComponent(String(v.id)):'/system'}">${escape(v.title)}</a> · ${value(v.created_at)}</p>`).join(''):ui('<p class="muted">Новых задач нет.</p>'));
 else if(root==="search")body=filter(url)+panel(ui("Результаты"),d.results.length?d.results.map((v:Row)=>`<p><span class="badge">${v.record_source==="modeled"?recordSource(v.record_source):escape(v.type)}</span> <a href="${v.type==="user"?"/users/"+encodeURIComponent(String(v.id)):v.type==="support"?"/support/"+encodeURIComponent(String(v.id)):v.type==="professional"?"/lawyers/"+encodeURIComponent(String(v.id)):"/documents"}">${escape(v.title)}</a></p>`).join(""):ui('<p class="muted">Введите не менее двух символов. Совпадений пока нет.</p>'));
 else if(root==="site-content"){
  if(section==="site-content")body=ui`<a class="button" href="/site-content/new">Создать материал</a>`+panel(ui("Материалы сайта"),table(d.items,["title","kind","locale","slug","position","published_version_id"],{key:"title",path:"/site-content/"}));
  else{
   const v=d.versions[0]??{},item={...(d.item??{}),...(v.slug?{slug:v.slug,locale:v.locale,kind:v.kind,position:v.position}:{})};
   body=panel(ui("Редактор материала"),ui`<form method="post">${h}<input name="action" value="save_draft" type="hidden"><input name="id" value="${escape(item.id)}" type="hidden"><div class="details"><label>Тип<select name="kind">${[["faq","FAQ"],["news",ui("Новость")],["page",ui("Страница")]].map(([k,l])=>`<option value="${k}"${item.kind===k?" selected":""}>${l}</option>`).join("")}</select></label><label>Язык<select name="locale">${["ru","uz","en"].map(l=>`<option${item.locale===l?" selected":""}>${l}</option>`).join("")}</select></label><label>Адрес (slug)<input name="slug" pattern="[a-z0-9-]+" required maxlength="120" value="${escape(item.slug)}"></label><label>Порядок<input name="position" type="number" min="0" max="10000" value="${escape(item.position??0)}" required></label></div><label>Заголовок / вопрос<input name="title" value="${escape(v.title)}" required maxlength="300"></label><label>Описание<textarea name="description" maxlength="500">${escape(v.description)}</textarea></label><label>Текст / ответ<textarea name="body" maxlength="20000" style="min-height:240px">${escape(v.body)}</textarea></label><label>Изображение (путь к существующему файлу)<input name="image" value="${escape(v.image)}" pattern="/[-a-zA-Z0-9/_.]+"></label><label>SEO-заголовок<input name="seoTitle" value="${escape(v.seo_title)}" maxlength="300"></label><label>SEO-описание<textarea name="seoDescription" maxlength="500">${escape(v.seo_description)}</textarea></label><button>Сохранить новую версию</button></form>`);
   body+=panel(ui("Предпросмотр"),`<h3>${escape(v.title)}</h3><p>${escape(v.description)}</p><div class="review-body">${escape(v.body)}</div>`);
   body+=panel(ui("История и публикация"),d.versions.map((ver:Row)=>ui`<div class="actions"><span>${value(ver.created_at)} · ${escape(ver.title)} ${item.published_version_id===ver.id?ui("· Опубликовано"):""}</span><form method="post">${h}<input name="action" value="publish" type="hidden"><input name="id" value="${escape(item.id)}" type="hidden"><input name="versionId" value="${escape(ver.id)}" type="hidden"><button>Опубликовать эту версию</button></form></div>`).join("")+(item.id?ui`<form method="post">${h}<input name="action" value="unpublish" type="hidden"><input name="id" value="${escape(item.id)}" type="hidden"><button>Снять с публикации</button></form>`:""));
  }
 }
 else if(root==="content"){
  body=ui('<div class="actions"><a class="button" href="/site-content">FAQ, новости и страницы сайта</a></div>')+(Array.isArray(d)?panel(ui("База знаний JURO"),tbl(d,["titleRu","slug","category","status"],{key:"titleRu",path:"/content/"})):panel(ui("Версии материала"),tbl(d.versions??[],["versionId","versionNumber","titleRu","publishedAt"])));
  const version=d.versions?.[0];const content={slug:d.slug??"",category:d.category??"general",titleRu:version?.titleRu??"",titleUz:version?.titleUz??"",titleEn:version?.titleEn??null,summaryRu:version?.summaryRu??"",summaryUz:version?.summaryUz??"",summaryEn:version?.summaryEn??null,bodyRu:version?.bodyRu??[{heading:ui("Материал"),paragraphs:[""]}],bodyUz:version?.bodyUz??[{heading:"Material",paragraphs:[""]}],bodyEn:version?.bodyEn??null,relatedSlugs:version?.relatedSlugs??[]};
  body+=panel(Array.isArray(d)?ui("Новый материал"):ui("Редактор материала"),ui`${Array.isArray(d)?ui("<details><summary>Создать материал базы знаний</summary>"):""}<form method="post">${h}<input name="action" value="save_draft" type="hidden"><input name="articleId" value="${escape(d.articleId??"")}" type="hidden"><input name="content" value="${escape(JSON.stringify(content))}" type="hidden"><div class="details">${[["slug",ui("Адрес материала")],["category",ui("Категория")],["titleRu",ui("Название на русском")],["titleUz",ui("Название на узбекском")],["titleEn",ui("Название на английском")],["summaryRu",ui("Описание на русском")],["summaryUz",ui("Описание на узбекском")],["summaryEn",ui("Описание на английском")]].map(([key,label])=>`<label>${label}<input name="${key}" value="${escape((content as any)[key])}"${key.endsWith("En")?"":" required"}></label>`).join("")}</div>${["Ru","Uz","En"].map(language=>((content as any)["body"+language]??[]).map((block:any,i:number)=>ui`<label>Заголовок блока · ${language}<input name="body:${language}:${i}:heading" value="${escape(block.heading)}"></label><label>Абзацы · ${language}<textarea name="body:${language}:${i}:paragraphs">${escape(block.paragraphs.join("\n\n"))}</textarea></label>`).join("")).join("")}<p class="small">Разделяйте абзацы пустой строкой. Сохранение создаёт черновик.</p><button>Сохранить версию</button></form>${Array.isArray(d)?"</details>":""}`);
  if(d.articleId)body+=panel(ui("Публикация"),(d.versions??[]).map((v:any)=>ui`<form method="post" class="actions">${h}<input name="articleId" value="${escape(d.articleId)}" type="hidden"><input name="versionId" value="${escape(v.versionId)}" type="hidden"><input name="action" value="publish" type="hidden"><span>Версия ${escape(v.versionNumber)} · ${escape(v.titleRu)}</span><button>Опубликовать</button></form>`).join("")+ui`<form method="post">${h}<input name="articleId" value="${escape(d.articleId)}" type="hidden"><input name="action" value="set_status" type="hidden"><button class="danger">Снять с публикации</button></form>`);
 }
 if(root==="system"){
  const settings=new Map(d.settings.map((row:Row)=>[row.key,row.value]));
  body+=panel(ui("Доступность функций"),Object.entries(d.features).map(([key,label])=>ui`<form method="post" class="actions">${h}<input name="key" type="hidden" value="feature.${escape(key)}"><label>${escape(ui(String(label)))}<select name="value"><option value="true"${settings.get('feature.'+key)!==false?" selected":""}>Доступна</option><option value="false"${settings.get('feature.'+key)===false?" selected":""}>Остановлена</option></select></label><button>Применить</button></form>`).join(""));
  body+=panel(ui("Лимит AI"),ui`<p class="small">Глобальный защитный потолок запросов на пользователя за месяц. Он ограничивает существующий лимит тарифа, коммерческие условия не изменяются.</p><form method="post">${h}<input type="hidden" name="key" value="ai.max_monthly_cycles"><label>Потолок запросов<input name="value" type="number" min="1" max="100000" required value="${escape(settings.get('ai.max_monthly_cycles')??'')}"></label><button>Применить</button></form>`);
 }
 if(root==="analytics") {
  body+=panel(ui("Сегменты и окно конверсии"),ui`<form class="filters">${["period","since","until"].map(k=>`<input type="hidden" name="${k}" value="${escape(url.searchParams.get(k))}">`).join("")}<label>Приложение<select name="application"><option value="">Все отдельно</option>${["website","app","lawyer"].map(k=>`<option${url.searchParams.get("application")===k?" selected":""}>${k}</option>`).join("")}</select></label>${[["source",ui("Источник")],["account_type",ui("Тип аккаунта")],["device",ui("Устройство")],["plan_code",ui("Тариф")]].map(([k,l])=>`<label>${l}<input name="${k}" value="${escape(url.searchParams.get(k))}"></label>`).join("")}<label>Окно, дней<input name="window" type="number" min="1" max="90" value="${escape(url.searchParams.get("window")??30)}"></label><button>Применить</button></form>`);
  const funnels=await platform<any>(env,`/api/internal/admin/control/funnels${url.search}`,{session});
  if(funnels.response.ok&&funnels.body){const f=funnels.body;body+=panel(ui("Последовательные воронки"),ui`<details><summary>Методика расчёта</summary>${Object.values(f.definitions).map(v=>`<p class="small">${escape(ui(String(v)))}</p>`).join("")}</details>`+ui`<p>Начало событий: ${escape(f.collectionStartedAt??ui("событий пока нет"))}</p>`+tbl(f.funnel,["application","visits","registration_started","registered","first_use","repeated","paid","immature"]))+panel(ui("Удержание по когортам"),tbl(f.cohorts,["cohort","registrations","mature_week_two","retained_week_two","mature_week_five","retained_week_five","retention_week_two","retention_week_five"]))+panel(ui("Воронка профессиональных заявок"),tbl(f.professionals,["submitted","reviewed","approved","published","first_consultation"]));}
  const product=await platform<any>(env,`/api/internal/admin/control/product${url.search}`,{session});
  if(product.response.ok&&product.body)body+=panel(ui("Использование продукта"),tbl(product.body.features,["feature","status","runs","users"]))+panel(ui("Когорты и удержание AI"),`<p class="small">${escape(ui(product.body.definition))}${product.body.modeled?" · "+ui("Включая историческую оценку"):""}</p>`+tbl(product.body.cohorts,["cohort","registrations","week_two_ai_users"]));
  const traffic=await platform<any>(env,`/api/internal/admin/control/traffic${url.search}`,{session});
  if(traffic.response.ok&&traffic.body){const t=traffic.body;body+=panel(ui("Посещаемость по приложениям"),ui`<p class="small">${escape(ui(t.definition))}</p><p class="small">Начало сбора: ${value(t.collectionStartedAt)}</p>`+tbl(t.totals,["application","page_views","visitors","sessions"]))+panel(ui("Популярные страницы"),tbl(t.pages,["application","page","views"]))+panel(ui("Источники и UTM"),tbl(t.sources,["application","source","medium","campaign","views"]))+panel(ui("Устройства"),tbl(t.devices,["application","device","views"]));}
 }
 return page(env.APP_ENV,root==="users"&&d.user?String(d.user.full_name||d.user.email):titles[root]??ui("Карточка"),body,{notice:notice||(url.searchParams.has("saved")?ui("Изменение сохранено."):undefined)});
}

async function professionalDetail(request:Request,env:Env,session:string,id:string){
 const r=await platform<{profile:Row;decisions:Row[];details:Row;documents:Row[]}>(env,`/api/internal/admin/control/professionals/${encodeURIComponent(id)}`,{session});
 if(!r.response.ok||!r.body?.profile)return page(env.APP_ENV,ui("Профиль недоступен"),ui("<p>Не удалось загрузить карточку.</p>"));
 const p=r.body.profile,h=`<input type="hidden" name="_csrf" value="${escape(cookie(request,ADMIN_CSRF_COOKIE)??"")}">`;
 const type=p.firm_name?ui("Юридическая организация / представитель"):p.advocate_status!=="not_declared"?ui("Адвокат"):ui("Юрист");
 const fields=["full_name","email","phone","account_type","firm_name","bio","city","region","education","experience_years","specialties_json","languages_json","profile_revision"];
 let body=`<p class="muted">${type} · ${escape(lawyerStatusLabel(String(p.marketplace_status)))}</p>`+panel(ui("Профессиональные сведения"),ui`<dl>${fields.map(k=>`<dt>${escape(labels[k]??({firm_name:ui("Организация"),bio:ui("О себе"),city:ui("Город"),region:ui("Регион"),education:ui("Образование"),experience_years:ui("Стаж"),specialties_json:ui("Специализации"),languages_json:ui("Языки"),profile_revision:ui("Редакция")} as Record<string,string>)[k]??k)}</dt><dd>${value(p[k])}</dd>`).join("")}</dl><p class="small">Проверка профиля JURO не является гарантией качества услуг.</p>`)+panel(ui("Тип и организация"),r.body.details?table([r.body.details],["professional_type","organization_name","registration_number","license_number","representatives"]):ui("<p>Дополнительные сведения ещё не поданы.</p>"))+panel(ui("Закрытые подтверждающие документы"),r.body.documents.length?`<ul>${r.body.documents.map(v=>ui`<li><a href="/api/professional-files/${encodeURIComponent(String(v.id))}">${escape(v.file_name)}</a> · ${escape(v.kind)} · Редакция ${escape(v.revision)}</li>`).join("")}</ul>`:ui("<p>Документы ещё не приложены.</p>"))+panel(ui("История решений"),table(r.body.decisions,["decision","reason","created_at"]))+(p.marketplace_status==="pending_review"?panel(ui("Решение"),ui`<form method="post" action="/lawyers/${encodeURIComponent(id)}/moderate">${h}<input type="hidden" name="next" value="1"><label>Причина или требуемые сведения<textarea name="reason" required maxlength="2000"></textarea></label><div class="actions"><button name="decision" value="approved">Подтвердить и перейти к следующему</button><button name="decision" value="changes_requested">Запросить информацию и перейти к следующему</button><button name="decision" value="rejected" class="danger">Отклонить и перейти к следующему</button></div></form>`):"");
 body+=panel(ui("Управление доступом"),ui`<details><summary>Ограничения профиля</summary><p class="small">Изменение доступа записывается в историю. Укажите причину решения.</p><form method="post" action="/lawyers/${encodeURIComponent(id)}/lifecycle?status=${encodeURIComponent(String(p.marketplace_status))}">${h}<label>Причина<textarea name="reason" required minlength="1" maxlength="2000"></textarea></label><div class="actions">${RESTRICTED_LAWYER_MARKETPLACE_STATUSES.has(lawyerMarketplaceStatus(String(p.marketplace_status)))?ui('<button name="action" value="restore">Снять ограничение</button>'):ui('<button name="action" value="suspend">Временно скрыть</button><button name="action" value="archive">Архивировать</button><button class="danger" name="action" value="block">Заблокировать</button>')}</div></form></details>`);

 return page(env.APP_ENV,String(p.display_name),body);
}

export default { fetch(request:Request,env:Env):Promise<Response> { return withLocale(request,()=>application.fetch(request,env)); } };
