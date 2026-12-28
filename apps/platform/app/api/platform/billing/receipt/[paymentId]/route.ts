import { z } from "zod";
import { clickAdvanceReceipt } from "../../../../../../lib/billing/click-website";
import { clickFiscalReceipt, clickMerchantCredentials, clickReceiptUrl } from "../../../../../../lib/billing/click-merchant";
import { requireApiUser, withApiErrors } from "../../../../../../lib/document-builder/auth/api";
import { requireDatabase } from "../../../../../../lib/document-builder/storage/runtime";

export const GET = withApiErrors(async (request: Request, context: {params:Promise<{paymentId:string}>}) => {
  const user = await requireApiUser();
  const {paymentId} = await context.params;
  const headers = {"cache-control":"private, no-store"};
  const query = new URL(request.url).searchParams;
  const kind = query.get("kind") ?? "sale";
  const seller = query.get("seller") ?? "juro";
  if (!z.uuid().safeParse(paymentId).success || !["sale","refund"].includes(kind) || !["juro","lawyer","combined"].includes(seller)) {
    return Response.json({code:"RECEIPT_UNAVAILABLE"},{status:404,headers});
  }
  const payment = await requireDatabase().prepare(`SELECT c.service_id AS serviceId,c.click_payment_document_id AS documentId,
    f.receipt_url AS receiptUrl,o.order_type AS orderType,p.status
    FROM payments p JOIN payment_attempts a ON a.payment_id=p.id AND a.provider='click'
    JOIN click_shop_payments c ON c.payment_attempt_id=a.id JOIN marketplace_orders o ON o.id=a.order_id
    JOIN workspace_members m ON m.workspace_id=o.workspace_id AND m.user_id=o.customer_user_id AND m.status='active'
    LEFT JOIN click_fiscal_documents f ON f.payment_id=p.id AND f.kind=? AND f.seller=? AND f.status='available'
    WHERE p.id=? AND o.customer_user_id=? AND p.status IN ('settled','refunded')`).bind(kind,seller,paymentId,user.id)
    .first<{serviceId:string;documentId:string;receiptUrl:string|null;orderType:string;status:string}>();
  const receiptUrl = payment?.receiptUrl && clickReceiptUrl(payment.receiptUrl);
  if (receiptUrl) return new Response(null,{status:303,headers:{...headers,location:receiptUrl,"referrer-policy":"no-referrer"}});
  if (!payment || kind !== "sale" || seller !== "juro" || payment.status !== "settled" || payment.orderType === "LEGAL_SERVICE"
    || clickAdvanceReceipt(payment.serviceId,payment.orderType)) {
    return Response.json({code:"RECEIPT_UNAVAILABLE"},{status:404,headers});
  }
  const credentials = clickMerchantCredentials(payment?.serviceId);
  if (!payment || credentials?.serviceId !== payment.serviceId) return Response.json({code:"RECEIPT_UNAVAILABLE"},{status:404,headers});
  const url = await clickFiscalReceipt(credentials,payment.documentId).catch(() => null);
  if (!url) return Response.json({code:"RECEIPT_PENDING"},{status:404,headers});
  return new Response(null,{status:303,headers:{...headers,location:url,"referrer-policy":"no-referrer"}});
});
