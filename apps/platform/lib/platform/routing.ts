export const PLATFORM_LOCALES = ["ru", "uz", "en"] as const;
export type PlatformLocale = typeof PLATFORM_LOCALES[number];

export const AUTHENTICATED_PLATFORM_UI_LOCALES = ["ru", "uz", "en"] as const;
export type AuthenticatedPlatformUiLocale =
  typeof AUTHENTICATED_PLATFORM_UI_LOCALES[number];
export type PersonalAccountType = "individual" | "entrepreneur" | "lawyer";
export type AccountType = PersonalAccountType | "business";

export const INTERNAL_REQUEST_PATH_HEADER = "x-juro-request-path";

/** Match the document path only. A return URL in a query string must not change its script policy. */
export function isPaymentPage(requestPath: string): boolean {
  let path: string;
  try { path = decodeURIComponent(requestPath.split(/[?#]/u,1)[0]); }
  catch { return true; }
  return /^\/billing\/?$/u.test(path) ||
    /^\/(?:ru|uz|en)\/(?:individual|entrepreneur|lawyer|business(?:\/[^/]+)?)\/(?:billing|checkout|orders)(?:\/|$)/u.test(path);
}

export const CASE_SECTIONS = [
  "overview",
  "chat",
  "documents",
  "analyses",
  "plan",
  "calendar",
  "sources",
  "participants",
  "lawyer",
  "activity",
  "access",
] as const;
export type CaseSection = typeof CASE_SECTIONS[number];

export const PLATFORM_MODULES = [
  "dashboard",
  "ai-chat",
  "cases",
  "document-review",
  "monitoring",
  "action-plan",
  "calendar",
  "consultations",
  "history",
  "archive",
  "team",
  "billing",
  "demo-payments",
  "security",
  "help",
  "profile",
  "settings",
] as const;
export type PlatformModule = typeof PLATFORM_MODULES[number];

const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9_-]{3,128}$/;

export function isLocale(value: string): value is PlatformLocale {
  return PLATFORM_LOCALES.includes(value as PlatformLocale);
}

/**
 * Keep authenticated-locale readiness explicit so a future locale cannot enter
 * the protected product shell before its complete UI and API copy is available.
 */
export function isAuthenticatedPlatformLocaleReady(
  value: string,
): value is AuthenticatedPlatformUiLocale {
  return AUTHENTICATED_PLATFORM_UI_LOCALES.includes(
    value as AuthenticatedPlatformUiLocale,
  );
}

const AUTHENTICATED_PLATFORM_ROUTE =
  /^\/(?:ru|uz|en)\/(?:admin|business|entrepreneur|individual|lawyer|onboarding)(?:\/|$)/u;

export function isAuthenticatedPlatformPathReady(pathname: string): boolean {
  if (!AUTHENTICATED_PLATFORM_ROUTE.test(pathname)) return true;
  const locale = pathname.split("/", 3)[1] ?? "";
  return isAuthenticatedPlatformLocaleReady(locale);
}

export function isPersonalAccountType(
  value: string,
): value is PersonalAccountType {
  return value === "individual" || value === "entrepreneur" || value === "lawyer";
}

export function isAccountType(value: string): value is AccountType {
  return value === "business" || isPersonalAccountType(value);
}

export function isWorkspaceId(value: string): boolean {
  return WORKSPACE_ID_PATTERN.test(value);
}

export function workspaceTypeForAccountType(
  value: AccountType,
): "individual" | "business" {
  return value === "business" ? "business" : "individual";
}

export function workspaceForAccountRoute<
  T extends { type: "individual" | "business" },
>(
  defaultWorkspace: T,
  availableWorkspaces: readonly T[],
  accountType: AccountType,
): T {
  const requestedType = workspaceTypeForAccountType(accountType);
  if (defaultWorkspace.type === requestedType) return defaultWorkspace;

  // A selected business workspace must not make canonical personal routes
  // unusable. The URL remains the source of truth for personal work surfaces;
  // explicit business routes still require their workspace identifier.
  if (requestedType === "individual") {
    return availableWorkspaces.find(workspace => workspace.type === "individual")
      ?? defaultWorkspace;
  }

  return defaultWorkspace;
}

export function isPlatformModule(value: string): value is PlatformModule {
  return PLATFORM_MODULES.includes(value as PlatformModule);
}

export function isCaseSection(value: string): value is CaseSection {
  return CASE_SECTIONS.includes(value as CaseSection);
}

export function platformBasePath(
  locale: PlatformLocale,
  accountType: AccountType,
  workspaceId?: string,
): string {
  if (accountType === "business" && workspaceId) {
    if (!isWorkspaceId(workspaceId)) throw new Error("INVALID_WORKSPACE_ID");
    return `/${locale}/business/${encodeURIComponent(workspaceId)}`;
  }
  return `/${locale}/${accountType}`;
}

export function platformPath(
  locale: PlatformLocale,
  accountType: AccountType,
  module: string,
  workspaceId?: string,
): string {
  return `${platformBasePath(locale, accountType, workspaceId)}/${module}`;
}

export function safeWorkspaceReturnPath(
  value: string | null,
  basePath: string,
  fallback: string,
): string {
  if (!value?.startsWith("/") || value.startsWith("//")) return fallback;

  let target: URL;
  try {
    target = new URL(value, "https://app.juro.local");
  } catch {
    return fallback;
  }

  if (
    target.origin !== "https://app.juro.local"
    || (target.pathname !== basePath && !target.pathname.startsWith(`${basePath}/`))
  ) {
    return fallback;
  }

  return `${target.pathname}${target.search}`;
}
