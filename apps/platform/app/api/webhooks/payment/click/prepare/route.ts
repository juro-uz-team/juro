import { clickCallbackResponse } from "../../../../../../lib/billing/click-http";

export function POST(request: Request) {
  return clickCallbackResponse(request, "0");
}
