import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "../practice/access";
import type { SqlDatabase } from "../storage/database";
import { BillingDomainError } from "./checkout-service";
import { clickAdvanceReceipt } from "./click-website";
import { clickFiscalDocumentUnissued, clickFiscalReceipt, clickMerchantCredentials, clickReceiptUrl, clickReversalCredentials, submitClickFiscalItems } from "./click-merchant";

type Seller = "juro" | "lawyer" | "combined";
type FiscalKind = "sale" | "refund";

/** Viewing a CLICK-issued advance never creates a sale or submits fiscal items. */
export async function payerClickReceipt(db: SqlDatabase, userId: string, paymentId: string,
  kind: FiscalKind | "advance", seller: Seller, lookup = clickFiscalReceipt) {
  const payment = await db.prepare(`SELECT c.service_id AS serviceId,c.click_payment_document_id AS documentId,
    f.receipt_url AS receiptUrl,o.order_type AS orderType,p.status
    FROM payments p JOIN payment_attempts a ON a.payment_id=p.id AND a.provider='click'
    JOIN click_shop_payments c ON c.payment_attempt_id=a.id JOIN marketplace_orders o ON o.id=a.order_id
    JOIN workspace_members m ON m.workspace_id=o.workspace_id AND m.user_id=o.customer_user_id AND m.status='active'
    LEFT JOIN click_fiscal_documents f ON f.payment_id=p.id AND f.kind=? AND f.seller=? AND f.status='available'
    WHERE p.id=? AND o.customer_user_id=? AND p.workspace_id=o.workspace_id AND p.status IN ('settled','refunded')`)
    .bind(kind,seller,paymentId,userId)
    .first<{serviceId:string;documentId:string;receiptUrl:string|null;orderType:string;status:string}>();
  if (!payment) return null;
  const advance = clickAdvanceReceipt(payment.serviceId,payment.orderType);
  if (kind === "advance" && (!advance || seller !== "juro")) return null;
  const saved = kind !== "advance" && payment.receiptUrl && clickReceiptUrl(payment.receiptUrl);
  if (saved) return {url:saved};
  if (kind === "sale" && (advance || payment.status !== "settled")) return null;
  if (kind === "refund" || seller !== "juro" || payment.orderType === "LEGAL_SERVICE") return null;
  const credentials = clickMerchantCredentials(payment.serviceId);
  if (credentials?.serviceId !== payment.serviceId) return null;
  const url = await lookup(credentials,payment.documentId).catch(() => null);
  return {url:url && clickReceiptUrl(url)};
}

export function clickFiscalSellers(split: boolean): Seller[] {
  if (!split) return ["juro"];
  if (process.env.CLICK_SPLIT_RECEIPT_MODE === "combined") return ["combined"];
  if (process.env.CLICK_SPLIT_RECEIPT_MODE === "separate") return ["juro","lawyer"];
  return [];
}

export async function queueClickFiscalDocuments(client: PoolClient, paymentId: string, kind: FiscalKind, split: boolean) {
  const sale = await client.query<{seller:Seller}>("SELECT seller FROM click_fiscal_documents WHERE payment_id=$1 AND kind='sale'",[paymentId]);
  const sellers = sale.rowCount ? sale.rows.map(row => row.seller) : clickFiscalSellers(split);
  await client.query(`INSERT INTO click_fiscal_documents(payment_id,kind,seller)
    SELECT $1,$2,seller FROM unnest($3::text[]) AS seller ON CONFLICT DO NOTHING`,[paymentId,kind,sellers]);
  return sellers;
}

const item = z.object({
  seller: z.enum(["juro","lawyer"]),
  name: z.string().trim().min(1).max(63),
  classification: z.string().regex(/^\d{17}$/),
  packageCode: z.string().regex(/^\d{1,20}$/),
  quantity: z.number().int().positive().max(100_000),
  vatPercent: z.number().int().min(0).max(100),
  principalTaxId: z.string().regex(/^(\d{9}|\d{14})$/).optional(),
}).strict();
const minor = z.number().int().min(0).max(9_999_999_999);
const receiptFields = {
  paymentId: z.uuid(),
  seller: z.enum(["juro","lawyer","combined"]),
  documentId: z.string().regex(/^[1-9]\d{0,18}$/),
  evidenceReference: z.string().trim().regex(/^[A-Za-z0-9_.:-]{3,180}$/),
};
export const clickFiscalSchema = z.discriminatedUnion("action",[
  z.object({...receiptFields,action:z.literal("fiscal_lookup"),kind:z.enum(["sale","refund"])}).strict(),
  z.object({...receiptFields,action:z.literal("fiscal_submit"),kind:z.literal("sale"),
    items:z.array(item).min(1).max(2),
    tender:z.object({received_card:minor,received_ecash:minor,received_cash:minor}).strict(),
  }).strict(),
]);
type FiscalInput = z.infer<typeof clickFiscalSchema>;

type FiscalPayment = {
  service_id: string; original_document_id: string; payment_status: string; split: boolean; order_type: string;
  juro_gross_amount_minor: number; juro_vat_amount_minor: number;
  lawyer_gross_amount_minor: number; lawyer_vat_amount_minor: number;
};

async function fiscalPayment(client: PoolClient, input: FiscalInput) {
  const payment = (await client.query<FiscalPayment>(`SELECT p.status AS payment_status,c.service_id,
    c.click_payment_document_id AS original_document_id,
    snapshot.juro_gross_amount_minor,snapshot.juro_vat_amount_minor,
    snapshot.lawyer_gross_amount_minor,snapshot.lawyer_vat_amount_minor,
    o.order_type, o.order_type='LEGAL_SERVICE' AS split
    FROM payments p JOIN payment_attempts a ON a.payment_id=p.id AND a.provider='click'
    JOIN click_shop_payments c ON c.payment_attempt_id=a.id JOIN marketplace_orders o ON o.id=a.order_id
    JOIN pricing_snapshots snapshot ON snapshot.id=o.accepted_pricing_snapshot_id
    WHERE p.id=$1 FOR UPDATE OF p`,[input.paymentId])).rows[0];
  if (!payment || !["settled","refunded"].includes(payment.payment_status)
    || (input.kind === "refund" && payment.payment_status !== "refunded")) {
    throw new BillingDomainError("FISCAL_RECEIPT_UNAVAILABLE",404,"Payment or receipt unavailable.");
  }
  if (input.kind === "sale" && clickAdvanceReceipt(payment.service_id,payment.order_type)) {
    throw new BillingDomainError("CLICK_ADVANCE_RECEIPT",409,"CLICK handles the advance receipt for this payment.");
  }
  const credentials = input.action === "fiscal_lookup" && input.kind === "sale" && payment.order_type === "SUBSCRIPTION"
    ? clickMerchantCredentials() : clickReversalCredentials(payment.service_id);
  if (!credentials || credentials.serviceId !== payment.service_id) {
    throw new BillingDomainError("FISCAL_RECEIPT_UNAVAILABLE",503,"Fiscal receipt access has not been enabled for this service.");
  }
  return {payment,credentials};
}

export async function processClickFiscalDocument(input: FiscalInput, reviewer: string, run = transaction,
  lookup = clickFiscalReceipt, submit = submitClickFiscalItems, unissued = clickFiscalDocumentUnissued) {
  const reservation = await run(async client => {
    const {payment,credentials} = await fiscalPayment(client,input);
    const sellers = await queueClickFiscalDocuments(client,input.paymentId,input.kind,payment.split);
    if (!sellers.includes(input.seller)) {
      throw new BillingDomainError("FISCAL_RECEIPT_UNAVAILABLE",404,"Receipt unavailable for this seller.");
    }
    // CLICK's documented receipt lookup returns the document itself. It cannot attest a link to another debit or a refund.
    if (input.kind === "refund" || sellers.length !== 1) {
      throw new BillingDomainError("FISCAL_RECEIPT_UNAVAILABLE",503,"CLICK must verify the link between this receipt and the original payment.");
    }
    if (input.documentId !== payment.original_document_id) {
      throw new BillingDomainError("FISCAL_DOCUMENT_CONFLICT",409,"Document does not match the original payment.");
    }
    const receipt = (await client.query(`SELECT * FROM click_fiscal_documents WHERE payment_id=$1 AND kind=$2 AND seller=$3 FOR UPDATE`,
    [input.paymentId,input.kind,input.seller])).rows[0]!;
    if (receipt.provider_document_id && receipt.provider_document_id !== input.documentId) {
      throw new BillingDomainError("FISCAL_DOCUMENT_CONFLICT",409,"The receipt already has a different provider reference.");
    }
    if (receipt.status === "available") return {payment,credentials,ready:true as const};
    if (input.action === "fiscal_lookup") return {payment,credentials,ready:false as const};
    const enabled = payment.split ? process.env.CLICK_SPLIT_FISCAL_SUBMISSION_APPROVED : process.env.CLICK_FISCAL_SUBMISSION_APPROVED;
    if (enabled !== "true" || payment.payment_status !== "settled") {
      throw new BillingDomainError("FISCAL_RECEIPT_UNAVAILABLE",503,"Fiscal submission has not been approved for this service.");
    }
    if (receipt.status !== "pending") {
      throw new BillingDomainError("FISCAL_ALREADY_SUBMITTED",409,"Check for the existing receipt before retrying.");
    }
    const items = fiscalItems(input,payment);
    const digest = createHash("sha256").update(JSON.stringify({items,tender:input.tender})).digest("hex");
    await client.query(`UPDATE click_fiscal_documents SET status='submitting',service_id=$4,provider_document_id=$5,
      payload_sha256=$6,evidence_reference=$7,reviewed_by=$8,updated_at=clock_timestamp()
      WHERE payment_id=$1 AND kind=$2 AND seller=$3`,
    [input.paymentId,input.kind,input.seller,payment.service_id,input.documentId,digest,input.evidenceReference,reviewer]);
    return {payment,credentials,items,ready:false as const};
  });
  if (reservation.ready) return "available";
  const providerUrl = await lookup(reservation.credentials,input.documentId).catch(() => null);
  const url = providerUrl && clickReceiptUrl(providerUrl);
  if (url) return storeFiscalResult(input,reservation.payment.service_id,reviewer,"available",url,run);
  if (input.action === "fiscal_lookup" || !reservation.items) return "pending";
  if (!await unissued(reservation.credentials,input.documentId).catch(() => false)) {
    return storeFiscalResult(input,reservation.payment.service_id,reviewer,"pending",null,run);
  }
  const current = await run(async client => (await client.query(`SELECT f.status,p.status AS payment_status
    FROM click_fiscal_documents f JOIN payments p ON p.id=f.payment_id
    WHERE f.payment_id=$1 AND f.kind=$2 AND f.seller=$3 AND f.provider_document_id=$4`,
  [input.paymentId,input.kind,input.seller,input.documentId])).rows[0]);
  if (current?.status === "available") return "available";
  if (current?.status !== "submitting" || current.payment_status !== "settled") {
    return storeFiscalResult(input,reservation.payment.service_id,reviewer,"review",null,run);
  }
  const accepted = await submit(reservation.credentials,input.documentId,reservation.items,input.tender).catch(() => false);
  return storeFiscalResult(input,reservation.payment.service_id,reviewer,accepted ? "submitted" : "review",null,run);
}

async function storeFiscalResult(input: FiscalInput, serviceId: string, reviewer: string,
  status: "available" | "pending" | "submitted" | "review", url: string | null, run: typeof transaction) {
  return run(async client => {
    const row = (await client.query(`UPDATE click_fiscal_documents SET service_id=$4,provider_document_id=$5,
      status=$6,receipt_url=$7,evidence_reference=$8,reviewed_by=$9,updated_at=clock_timestamp()
      WHERE payment_id=$1 AND kind=$2 AND seller=$3 AND status<>'available'
        AND (provider_document_id IS NULL OR provider_document_id=$5) RETURNING status`,
    [input.paymentId,input.kind,input.seller,serviceId,input.documentId,status,url,input.evidenceReference,reviewer])).rows[0];
    if (row) return status;
    const existing = (await client.query(`SELECT status,provider_document_id FROM click_fiscal_documents
      WHERE payment_id=$1 AND kind=$2 AND seller=$3`,[input.paymentId,input.kind,input.seller])).rows[0];
    if (existing?.status === "available" && existing.provider_document_id === input.documentId) return "available";
    throw new BillingDomainError("FISCAL_DOCUMENT_CONFLICT",409,"Receipt changed during lookup.");
  });
}

function fiscalItems(input: Extract<FiscalInput,{action:"fiscal_submit"}>, payment: FiscalPayment) {
  const sellers = input.seller === "combined" ? ["juro","lawyer"] : [input.seller];
  const invalid = () => new BillingDomainError("FISCAL_AMOUNT_MISMATCH",400,"Items and tender must match the captured amounts.");
  if (input.items.length !== sellers.length || !sellers.every(seller => input.items.some(line => line.seller === seller))) throw invalid();
  const items = input.items.map(line => {
    const price = line.seller === "lawyer" ? payment.lawyer_gross_amount_minor : payment.juro_gross_amount_minor;
    const vat = line.seller === "lawyer" ? payment.lawyer_vat_amount_minor : payment.juro_vat_amount_minor;
    if (price <= 0 || (vat !== price-Math.round(price*100/(100+line.vatPercent))
      && vat !== Math.round((price-vat)*line.vatPercent/100))
      || (input.seller === "combined" && line.seller === "lawyer" && !line.principalTaxId)) throw invalid();
    return {
      Name:line.name,SPIC:line.classification,PackageCode:line.packageCode,Amount:line.quantity,
      Price:price,VAT:vat,VATPercent:line.vatPercent,
      ...(line.principalTaxId ? {CommissionInfo:line.principalTaxId.length === 9 ? {TIN:line.principalTaxId} : {PINFL:line.principalTaxId}} : {}),
    };
  });
  if (items.reduce((total,line) => total+line.Price,0) !== Object.values(input.tender).reduce((total,amount) => total+amount,0)) throw invalid();
  return items;
}
