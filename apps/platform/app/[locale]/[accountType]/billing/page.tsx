import { renderAccountModuleRoute } from "../../../_platform/ModuleRoutePage";

export const dynamic = "force-dynamic";

export default async function BillingPage({ params, searchParams }: {
  params: Promise<{ locale: string; accountType: string }>;
  searchParams: Promise<{ plan?: string | string[] }>;
}) {
  const { locale, accountType } = await params;
  const { plan } = await searchParams;
  const planHint = plan === "free" || plan === "starter" || plan === "advanced" || plan === "company" ? plan : undefined;
  return renderAccountModuleRoute({ locale, accountType, module: "billing", planHint });
}
