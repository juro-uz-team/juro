import { z } from "zod";
import { clickFiscalReceipt, clickMerchantCredentials } from "../../../../../../lib/billing/click-merchant";
import { requireApiUser, withApiErrors } from "../../../../../../lib/document-builder/auth/api";
import { requireDatabase } from "../../../../../../lib/document-builder/storage/runtime";

export const GET = withApiErrors(async (_request: Request, context: {params:Promise<{paymentId:string}>}) => {
  const user = await requireApiUser();
  const {paymentId} = await context.params;
  const headers = {"cache-control":"private, no-store"};
  if (!z.uuid().safeParse(paymentId).success) return Response.json({code:"RECEIPT_UNAVAILABLE"},{status:404,headers});
  const payment = await requireDatabase().prepare(`SELECT c.service_id AS serviceId,c.click_payment_document_id AS documentId
    FROM payments p JOIN payment_attempts a ON a.payment_id=p.id AND a.provider='click'
    JOIN click_shop_payments c ON c.payment_attempt_id=a.id JOIN marketplace_orders o ON o.id=a.order_id
    JOIN workspace_members m ON m.workspace_id=o.workspace_id AND m.user_id=o.customer_user_id AND m.status='active'
    WHERE p.id=? AND o.customer_user_id=? AND p.status='settled'`).bind(paymentId,user.id).first<{serviceId:string;documentId:string}>();
  const credentials = clickMerchantCredentials(payment?.serviceId);
  if (!payment || credentials?.serviceId !== payment.serviceId) return Response.json({code:"RECEIPT_UNAVAILABLE"},{status:404,headers});
  const url = await clickFiscalReceipt(credentials,payment.documentId).catch(() => null);
  if (!url) return Response.json({code:"RECEIPT_PENDING"},{status:404,headers});
  return new Response(null,{status:303,headers:{...headers,location:url,"referrer-policy":"no-referrer"}});
});
