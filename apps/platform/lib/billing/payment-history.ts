import type { WorkspaceOption } from "../platform/workspace";
import type { SqlDatabase } from "../storage/database";
import { clickWebsite } from "./click-website";

/** Owners can see workspace totals. Order details, receipts and support links belong to the payer. */
export function paymentHistoryStatement(db:SqlDatabase,workspace:Pick<WorkspaceOption,"id"|"role">,userId:string) {
  return db.prepare(
  `SELECT p.id,p.amount_minor AS amountMinor,p.currency,p.status,p.created_at AS createdAt,
    r.status AS refundStatus,r.ticket_id AS refundTicketId,r.refunded_at AS refundedAt,
    purchase.order_id AS orderId,purchase.invoice_number AS invoiceNumber,
    purchase.provider_status AS providerStatus,
    (SELECT COALESCE(sum(amount_minor),0)::int FROM click_finance_returns WHERE payment_id=r.payment_id) AS partialRefundMinor,
    purchase.title_ru AS titleRu,purchase.title_uz AS titleUz,purchase.title_en AS titleEn,
    (SELECT jsonb_agg(jsonb_build_object('kind',f.kind,'seller',f.seller) ORDER BY f.kind,f.seller)
     FROM click_fiscal_documents f JOIN payment_attempts a ON a.payment_id=p.id AND a.provider='click'
     JOIN marketplace_orders o ON o.id=a.order_id AND o.customer_user_id=?
     WHERE f.payment_id=p.id AND f.status='available') AS fiscalReceipts,
    EXISTS(SELECT 1 FROM payment_attempts a JOIN marketplace_orders o ON o.id=a.order_id
      WHERE a.payment_id=p.id AND a.provider='click' AND o.customer_user_id=?) AS clickPurchase,
    (SELECT CASE WHEN o.order_type='SUBSCRIPTION' AND c.service_id=? THEN 'advance' ELSE 'sale' END
      FROM payment_attempts a JOIN marketplace_orders o ON o.id=a.order_id
      JOIN click_shop_payments c ON c.payment_attempt_id=a.id
      WHERE a.payment_id=p.id AND a.provider='click' AND o.customer_user_id=? AND o.order_type<>'LEGAL_SERVICE' LIMIT 1) AS receiptType
   FROM payments p LEFT JOIN click_refund_requests r ON r.payment_id=p.id AND EXISTS (
     SELECT 1 FROM support_tickets t WHERE t.id=r.ticket_id AND t.workspace_id=p.workspace_id AND t.requester_user_id=?
   )
   LEFT JOIN LATERAL (
     SELECT o.id AS order_id,o.provider_status,i.invoice_number,item.title_ru,item.title_uz,item.title_en
     FROM payment_attempts a JOIN marketplace_orders o ON o.id=a.order_id
     JOIN subscription_invoices i ON i.order_id=o.id
     JOIN order_items item ON item.order_id=o.id
     WHERE a.payment_id=p.id AND a.provider='click' AND o.order_type='SUBSCRIPTION'
       AND o.customer_user_id=? AND o.workspace_id=p.workspace_id
     ORDER BY item.created_at,item.id LIMIT 1
   ) purchase ON true
   WHERE p.workspace_id=? AND (?::boolean OR EXISTS(
     SELECT 1 FROM payment_attempts a JOIN marketplace_orders o ON o.id=a.order_id
     WHERE a.payment_id=p.id AND a.provider='click' AND o.customer_user_id=?
       AND o.order_type IN ('LEGAL_SERVICE','LAWYER_HANDOFF')
   )) ORDER BY p.created_at DESC LIMIT 30`,
  ).bind(userId, userId, clickWebsite.serviceId, userId, userId, userId, workspace.id, workspace.role === "owner", userId);
}
