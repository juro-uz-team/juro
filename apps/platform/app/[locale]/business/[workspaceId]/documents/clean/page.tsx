import { notFound } from "next/navigation";
import { isLocale, isWorkspaceId } from "../../../../../../lib/platform/routing";
import { CleanerPage } from "../../../../../_platform/CleanerPage";

export default async function Page({ params }: { params: Promise<{ locale: string; workspaceId: string }> }) {
  const { locale, workspaceId } = await params;
  if (!isLocale(locale) || !isWorkspaceId(workspaceId)) notFound();
  return <CleanerPage locale={locale} accountType="business" workspaceId={workspaceId} />;
}
