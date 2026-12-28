import { createHash } from "node:crypto";
import { clickCredentials, clickSplitCredentials } from "./click-shop";
import { clickWebsite } from "./click-website";

export function clickMerchantCredentials(serviceId?: string) {
  const standard = clickCredentials();
  const split = serviceId && serviceId !== standard?.serviceId;
  const shop = split ? clickSplitCredentials() : standard;
  const userId = split ? process.env.CLICK_SPLIT_MERCHANT_USER_ID : process.env.CLICK_SERVICE_ID ? process.env.CLICK_MERCHANT_USER_ID : process.env.MERCHANT_USER_ID;
  return shop && userId && /^\d+$/.test(userId) ? { ...shop, userId } : null;
}

export function clickReversalCredentials(serviceId?: string) {
  const standard = clickCredentials();
  const approved = serviceId === standard?.serviceId ? process.env.CLICK_PRODUCTION_APPROVED
    : process.env.CLICK_SPLIT_PRODUCTION_APPROVED;
  return approved === "true" ? clickMerchantCredentials(serviceId) : null;
}

type MerchantCredentials = NonNullable<ReturnType<typeof clickMerchantCredentials>>;
type MerchantResult = { merchant_trans_id?:string; card_token?:string; card_number?:string; temporary?:boolean|0|1; error_code?: number; payment_id?: string; payment_status?: number; paymentId?: string; qrCodeURL?: string };

async function merchantRequest(credentials: MerchantCredentials, path: string, method: "DELETE" | "GET" | "POST", body?: string, group = "payment") {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const digest = createHash("sha1").update(timestamp + credentials.secret).digest("hex");
  const response = await fetch(`https://api.click.uz/v2/merchant/${group}/${path}`, {
    method,body,
    headers: { accept: "application/json", "content-type": "application/json", Auth: `${credentials.userId}:${digest}:${timestamp}` },
    cache: "no-store",redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    if(group==="card_token") console.warn("CLICK card operation HTTP status",method==="DELETE"?"delete":path,response.status);
    return null;
  }
  const parse = JSON.parse as (text:string, reviver:(key:string,value:unknown,context?:{source?:string})=>unknown) => MerchantResult;
  const result=parse(await response.text(),(key,value,context) => {
    return (key === "payment_id" || key === "paymentId") && typeof value === "number" ? context?.source : value;
  });
  if(group==="card_token" && result?.error_code!==0) {
    console.warn("CLICK card operation result",method==="DELETE"?"delete":path,
      Number.isInteger(result?.error_code)?result.error_code:"unrecognized");
  }
  return result;
}

export async function cardRequest(credentials: MerchantCredentials, action: "request"|"verify"|"payment"|"delete", token?:string, fields:Record<string,unknown>={}) {
  if (action==="delete") return merchantRequest(credentials,credentials.serviceId+"/"+encodeURIComponent(token!),"DELETE",undefined,"card_token");
  const service_id = Number(credentials.serviceId);
  if (!Number.isSafeInteger(service_id)) throw new Error("Invalid service");
  return merchantRequest(credentials,action,"POST",JSON.stringify({service_id,card_token:token,...fields}),"card_token");
}

async function clickPaymentRequest(credentials: MerchantCredentials, path: "reversal" | "ofd_data" | "status", paymentDocumentId: string, method: "DELETE" | "GET") {
  if (!/^\d{1,19}$/.test(paymentDocumentId)) return null;
  return merchantRequest(credentials,`${path}/${credentials.serviceId}/${paymentDocumentId}`,method);
}

export async function reverseClickPayment(credentials: MerchantCredentials, paymentDocumentId: string): Promise<boolean> {
  const result = await clickPaymentRequest(credentials,"reversal",paymentDocumentId,"DELETE");
  return result?.error_code === 0 && result.payment_id === paymentDocumentId;
}

export async function clickPaymentStatus(serviceId: string, paymentDocumentId: string) {
  const credentials = clickMerchantCredentials(serviceId);
  if (credentials?.serviceId !== serviceId) return null;
  const result = await clickPaymentRequest(credentials,"status",paymentDocumentId,"GET");
  if (result?.error_code !== 0 || result.payment_id !== paymentDocumentId || !Number.isInteger(result.payment_status)) return null;
  return result.payment_status;
}

export async function clickStatusByMerchantReference(serviceId: string, reference: string, businessDate: string,
  preparedDocumentId?: string) {
  const credentials = clickMerchantCredentials(serviceId);
  if (credentials?.serviceId !== serviceId || !/^[a-z0-9_-]{1,80}$/i.test(reference)
    || !/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) return null;
  const result = await merchantRequest(credentials,`status_by_mti/${serviceId}/${reference}/${businessDate}`,"GET");
  if (result?.error_code !== 0 || typeof result.payment_id !== "string" || !/^[1-9]\d{0,18}$/.test(result.payment_id)) return null;
  if (preparedDocumentId !== undefined && result.payment_id !== preparedDocumentId) return null;
  // The website service can omit the echo. In that case only the document from
  // the original signed Prepare can bind this response to the requested order.
  if (Object.hasOwn(result, "merchant_trans_id")) {
    if (result.merchant_trans_id !== reference) return null;
  } else if (serviceId !== clickWebsite.serviceId || !preparedDocumentId) return null;
  const status=result.payment_status ?? await clickPaymentStatus(serviceId,result.payment_id);
  return typeof status==="number" && Number.isInteger(status) ? {documentId:result.payment_id,status}:null;
}

export function clickReceiptUrl(value: string) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.origin === "https://ofd.soliq.uz" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export async function clickFiscalReceipt(credentials: MerchantCredentials, paymentDocumentId: string) {
  const result = await clickPaymentRequest(credentials,"ofd_data",paymentDocumentId,"GET");
  if (result?.paymentId !== paymentDocumentId || (result.error_code !== undefined && result.error_code !== 0)
    || !result.qrCodeURL) return null;
  return clickReceiptUrl(result.qrCodeURL);
}

export async function clickFiscalDocumentUnissued(credentials: MerchantCredentials, paymentDocumentId: string) {
  const raw = credentials.serviceId === clickCredentials()?.serviceId
    ? process.env.CLICK_FISCAL_UNISSUED_CODE : process.env.CLICK_SPLIT_FISCAL_UNISSUED_CODE;
  if (!raw || !/^-?[1-9]\d{0,8}$/.test(raw)) return false;
  const result = await clickPaymentRequest(credentials,"ofd_data",paymentDocumentId,"GET");
  return result?.error_code === Number(raw) && !result.qrCodeURL;
}

export async function submitClickFiscalItems(credentials: MerchantCredentials, documentId: string, items: object[], tender: {
  received_card: number; received_ecash: number; received_cash: number;
}) {
  if (!/^[1-9]\d{0,18}$/.test(documentId) || !/^[1-9]\d{0,18}$/.test(credentials.serviceId)) return false;
  const raw = (JSON as unknown as {rawJSON(value:string):unknown}).rawJSON;
  const body = JSON.stringify({service_id:raw(credentials.serviceId),payment_id:raw(documentId),items,...tender});
  return (await merchantRequest(credentials,"ofd_data/submit_items","POST",body))?.error_code === 0;
}
