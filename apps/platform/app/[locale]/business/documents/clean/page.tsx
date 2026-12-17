import { notFound } from "next/navigation";
import { redirectLegacyBusinessRoute } from "../../../../_platform/LegacyBusinessRoute";
import { isLocale } from "../../../../../lib/platform/routing";

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return redirectLegacyBusinessRoute(locale, ["documents", "clean"]);
}
