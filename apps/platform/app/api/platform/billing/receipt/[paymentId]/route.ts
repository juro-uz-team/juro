import { z } from "zod";
import { payerClickReceipt } from "../../../../../../lib/billing/click-fiscal";
import { requireApiUser, withApiErrors } from "../../../../../../lib/document-builder/auth/api";
import { requireDatabase } from "../../../../../../lib/document-builder/storage/runtime";

const receiptCopy = {
  ru:["Чек пока недоступен","Попробуйте ещё раз или откройте чек позже в истории платежей. Повторно платить не нужно.","Проверить ещё раз"],
  uz:["Chek hozircha mavjud emas","Qayta urinib ko‘ring yoki chekni keyinroq to‘lovlar tarixidan oching. Qayta to‘lash shart emas.","Qayta tekshirish"],
  en:["Receipt unavailable","Try again or open the receipt later from your payment history. You don’t need to pay again.","Check again"],
};

// A receipt opens in its own tab. Keep the response private and independent of the app shell.
function pendingReceipt(language:string|null) {
  const locale=language==="ru"||language==="uz"?language:"en";
  const [title,note,retry]=receiptCopy[locale];
  return new Response(`<!doctype html>
    <html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} · JURO</title><link rel="stylesheet" href="/payment-receipt.css"></head>
    <body><main><div>JURO <span> / </span> CLICK</div><h1>${title}</h1><p>${note}</p>
    <a href="">${retry}</a></main></body></html>`,{status:503,headers:{
      "cache-control":"private, no-store","content-type":"text/html; charset=utf-8",
      "referrer-policy":"no-referrer","x-robots-tag":"noindex, nofollow",
      "content-security-policy":"default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    }});
}

export const GET = withApiErrors(async (request: Request, context: {params:Promise<{paymentId:string}>}) => {
  const user = await requireApiUser();
  const {paymentId} = await context.params;
  const headers = {"cache-control":"private, no-store"};
  const query = new URL(request.url).searchParams;
  const kind = z.enum(["sale","refund","advance"]).safeParse(query.get("kind") ?? "sale");
  const seller = z.enum(["juro","lawyer","combined"]).safeParse(query.get("seller") ?? "juro");
  const unavailable = () => Response.json({code:"RECEIPT_UNAVAILABLE"},{status:404,headers});
  if (!z.uuid().safeParse(paymentId).success || !kind.success || !seller.success) return unavailable();
  const receipt = await payerClickReceipt(requireDatabase(),user.id,paymentId,kind.data,seller.data);
  if (!receipt) return unavailable();
  if (!receipt.url) {
    if (request.headers.get("accept")?.includes("text/html")) return pendingReceipt(query.get("locale"));
    return Response.json({code:"RECEIPT_PENDING"},{status:404,headers});
  }
  return new Response(null,{status:303,headers:{...headers,location:receipt.url,"referrer-policy":"no-referrer"}});
});
