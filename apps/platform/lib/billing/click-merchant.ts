import { createHash } from "node:crypto";
import { clickCredentials, clickSplitCredentials } from "./click-shop";

export function clickMerchantCredentials(serviceId?: string) {
  const standard = clickCredentials();
  const split = serviceId && serviceId !== standard?.serviceId;
  const shop = split ? clickSplitCredentials() : standard;
  const userId = split ? process.env.CLICK_SPLIT_MERCHANT_USER_ID : process.env.CLICK_MERCHANT_USER_ID;
  return shop && userId && /^\d+$/.test(userId) ? { ...shop, userId } : null;
}

type MerchantCredentials = NonNullable<ReturnType<typeof clickMerchantCredentials>>;
type MerchantResult = { error_code?: number; payment_id?: string; paymentId?: string; qrCodeURL?: string };

async function clickPaymentRequest(credentials: MerchantCredentials, path: "reversal" | "ofd_data", paymentDocumentId: string, method: "DELETE" | "GET") {
  if (!/^\d{1,19}$/.test(paymentDocumentId)) return null;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const digest = createHash("sha1").update(timestamp + credentials.secret).digest("hex");
  const response = await fetch(`https://api.click.uz/v2/merchant/payment/${path}/${credentials.serviceId}/${paymentDocumentId}`, {
    method,
    headers: { accept: "application/json", "content-type": "application/json", Auth: `${credentials.userId}:${digest}:${timestamp}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const payload = await response.text();
  // Preserve payment identities even if the provider encodes them as JSON numbers.
  return JSON.parse(payload.replace(/("(?:payment_id|paymentId)"\s*:\s*)(\d+)(?=\s*[,}])/g, '$1"$2"')) as MerchantResult;
}

export async function reverseClickPayment(credentials: MerchantCredentials, paymentDocumentId: string): Promise<boolean> {
  const result = await clickPaymentRequest(credentials,"reversal",paymentDocumentId,"DELETE");
  return result?.error_code === 0 && result.payment_id === paymentDocumentId;
}

export async function clickFiscalReceipt(credentials: MerchantCredentials, paymentDocumentId: string) {
  const result = await clickPaymentRequest(credentials,"ofd_data",paymentDocumentId,"GET");
  if (result?.paymentId !== paymentDocumentId || !result.qrCodeURL) return null;
  const url = new URL(result.qrCodeURL);
  return url.origin === "https://ofd.soliq.uz" ? url.href : null;
}
