import { renderAccountModuleRoute } from "../../../_platform/ModuleRoutePage";

export const dynamic = "force-dynamic";

export default async function ConsultationsPage({ params, searchParams }: {
  params: Promise<{ locale: string; accountType: string }>;
  searchParams: Promise<{ view?: string | string[] }>;
}) {
  const { locale, accountType } = await params;
  return renderAccountModuleRoute({ locale, accountType, module: "consultations", clientConsultations:(await searchParams).view === "client" });
}
