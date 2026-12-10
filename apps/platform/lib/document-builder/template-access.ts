import { workspaceEntitlements, type WorkspaceEntitlements } from "../billing/entitlements";
import { SubscriptionLimitError } from "../billing/usage";
import type { BuilderLanguage } from "./registry/engine";
import { publishedDefinitions, resolvedDocument } from "./registry/published";
import type { DocumentDefinition, DocumentLibraryItem } from "./registry/types";
import { requireDatabase } from "./storage/runtime";
import type { SqlDatabase } from "../storage/database";

export type WorkspaceLibraryItem = DocumentLibraryItem & { languages: readonly BuilderLanguage[] };

export function templateLanguages(definition: DocumentDefinition): BuilderLanguage[] {
  const paragraphs = definition.generationSchema.paragraphs.filter(paragraph => paragraph.kind !== "spacer");
  return (["ru", "uz"] as const).filter(language =>
    paragraphs.length > 0 && paragraphs.every(paragraph => Boolean(paragraph.text[language]?.trim())));
}

export async function verifiedTemplatePractitioner(db: SqlDatabase, userId: string) {
  return Boolean(await db.prepare(`SELECT 1 FROM lawyer_profiles p JOIN user_profiles u ON u.id=p.user_id
    WHERE u.id=? AND u.account_type='lawyer' AND p.status='public_approved'
      AND p.marketplace_status='public_approved' LIMIT 1`).bind(userId).first());
}

export function templateAvailableOnPlan(definition: DocumentDefinition, plan: WorkspaceEntitlements["planCode"], verified = false) {
  if (definition.status !== "published") return false;
  if (definition.allowedPlans?.length) {
    const legacy = { starter: "individual", advanced: "individual", company: "business", lawyer: "advanced" } as const;
    return (verified && definition.allowedPlans.includes("lawyer"))
      || (plan !== "lawyer" && definition.allowedPlans.includes(plan))
      || (Object.hasOwn(legacy, plan) && definition.allowedPlans.includes(legacy[plan as keyof typeof legacy]));
  }
  return plan !== "free" || definition.popular;
}

export function templatesOnPlan(definitions: readonly DocumentDefinition[], plan: WorkspaceEntitlements["planCode"], verified = false): WorkspaceLibraryItem[] {
  return definitions.flatMap(definition => {
    if (!templateAvailableOnPlan(definition, plan, verified)) return [];
    const languages = templateLanguages(definition);
    if (languages.length === 0) return [];
    const { code, categorySlug, titleRu, titleUz, descriptionRu, descriptionUz, status, editorialStatus, estimatedMinutes, popular } = definition;
    return [{ code, categorySlug, titleRu, titleUz, descriptionRu, descriptionUz, status, editorialStatus, estimatedMinutes, popular, languages }];
  });
}

export async function workspaceTemplateLibrary(terms: (WorkspaceEntitlements & { verifiedPractitioner:boolean }) | null) {
  return terms?.readOnly ? [] : templatesOnPlan(await publishedDefinitions(), terms?.planCode ?? "free", terms?.verifiedPractitioner);
}

export async function assertTemplatePlan(code: string, language: BuilderLanguage, workspaceId: string, db = requireDatabase(), userId?:string) {
  const [definition, terms] = await Promise.all([resolvedDocument(code, undefined, db), workspaceEntitlements(db, workspaceId)]);
  const verified = Boolean(userId && definition?.allowedPlans?.includes("lawyer") && await verifiedTemplatePractitioner(db,userId));
  if (!definition || terms.readOnly || !templateAvailableOnPlan(definition, terms.planCode, verified) || !templateLanguages(definition).includes(language)) {
    throw new SubscriptionLimitError("TEMPLATE_PLAN_UNAVAILABLE");
  }
}
