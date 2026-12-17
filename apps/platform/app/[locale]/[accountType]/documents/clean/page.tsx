import { notFound } from "next/navigation";
import { isAccountType, isLocale } from "../../../../../lib/platform/routing";
import { CleanerPage } from "../../../../_platform/CleanerPage";

export default async function Page({ params }: { params: Promise<{ locale: string; accountType: string }> }) {
  const { locale, accountType } = await params;
  if (!isLocale(locale) || !isAccountType(accountType)) notFound();
  return <CleanerPage locale={locale} accountType={accountType} />;
}
