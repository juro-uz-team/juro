import { notFound } from "next/navigation";
import { workspaceEntitlements } from "../../lib/billing/entitlements";
import { getOrCreateUserProfile } from "../../lib/document-builder/storage/db";
import { requireDatabase } from "../../lib/document-builder/storage/runtime";
import { platformBasePath, workspaceForAccountRoute, type AccountType, type PlatformLocale } from "../../lib/platform/routing";
import { requireSelectedWorkspace, workspacesForUser } from "../../lib/platform/workspace";
import { requireChatGPTUser } from "../chatgpt-auth";
import { MetadataCleaner } from "./MetadataCleaner";

export async function CleanerPage({ locale, accountType, workspaceId }: {
  locale: PlatformLocale; accountType: AccountType; workspaceId?: string;
}) {
  const base = platformBasePath(locale, accountType, workspaceId);
  const user = await getOrCreateUserProfile(await requireChatGPTUser(base + "/documents/clean"));
  const selected = await requireSelectedWorkspace(user, workspaceId);
  const workspace = workspaceId ? selected : workspaceForAccountRoute(selected, await workspacesForUser(user.id), accountType);
  if ((workspace.type === "business") !== (accountType === "business")) notFound();
  const { limits } = await workspaceEntitlements(requireDatabase(), workspace.id);
  return <MetadataCleaner locale={locale} maxBytes={limits.fileBytes} />;
}
