import { safeAuthReturnPath } from "../../../lib/auth/return-path";
import { lawyerHostTarget } from "../../../worker/lawyer-host-router";

export function GET(request: Request) {
  const legacy = new URL(request.url);
  legacy.pathname = legacy.pathname.slice("/legacy-lawyer".length) || "/";
  if (/%(?:2f|5c|00)/iu.test(legacy.pathname)) return new Response(null, { status: 404 });
  const target = lawyerHostTarget(legacy);
  if (!target) return new Response(null, { status: 404 });

  const returnTo = safeAuthReturnPath(target.searchParams.get("returnTo") ?? undefined);
  if (returnTo && /^\/(?:ru|uz|en)\/auth\//u.test(target.pathname)) {
    const mapped = lawyerHostTarget(new URL(returnTo, legacy));
    const mappedReturnTo = mapped && safeAuthReturnPath(mapped.pathname + mapped.search + mapped.hash);
    if (mappedReturnTo) target.searchParams.set("returnTo", mappedReturnTo);
  }
  return new Response(null, { status: 308, headers: { location: target.pathname + target.search } });
}
