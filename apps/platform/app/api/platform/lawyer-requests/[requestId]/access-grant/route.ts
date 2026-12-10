import { parseJsonRequest } from "../../../../../../lib/auth/input";
import { assertSafeWrite, requireApiUser, withApiErrors } from "../../../../../../lib/document-builder/auth/api";
import { isoNow } from "../../../../../../lib/document-builder/storage/db";
import { requireDatabase, runtimeEnv } from "../../../../../../lib/document-builder/storage/runtime";
import { workspaceEntitlements } from "../../../../../../lib/billing/entitlements";
import { lawyerAccessGrantSchema, localizedHandoffError } from "../../../../../../lib/platform/lawyer-request";
import { workspaceForContentEditor, requireSelectedWorkspace } from "../../../../../../lib/platform/workspace";
import { recordLawyerAccessGrantCompletionEvidence } from "../../../../../../worker/dependency-health-evidence";
import { clickSalesAvailable } from "../../../../../../lib/billing/click-shop";
import { createSubscriptionCheckout, BillingDomainError } from "../../../../../../lib/billing/checkout-service";
import { acceptClickReassignment } from "../../../../../../lib/billing/click-continuity";

function response(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "private, no-store", pragma: "no-cache" } });
}

type Context = { params: Promise<{ requestId: string }> };

function handoffReplacements(db: ReturnType<typeof requireDatabase>, userId: string, workspaceId: string, caseId: string, profileId: string) {
  return db.prepare(`SELECT continuity.payment_id AS paymentId,continuity.ticket_id AS ticketId,profile.display_name AS formerLawyer
    FROM click_lawyer_continuity continuity JOIN payments payment ON payment.id=continuity.payment_id AND payment.status='settled'
    JOIN marketplace_orders o ON o.id=continuity.order_id JOIN lawyer_requests r ON r.id=continuity.source_request_id
    JOIN lawyer_profiles profile ON profile.id=r.lawyer_profile_id
    WHERE continuity.status='contacted' AND o.customer_user_id=? AND o.workspace_id=? AND r.case_id=? AND r.lawyer_profile_id<>?
    ORDER BY continuity.created_at DESC LIMIT 10`).bind(userId,workspaceId,caseId,profileId).all();
}

export const GET = withApiErrors(async function GET(request: Request, context: Context) {
  const user = await requireApiUser();
  const workspace = await requireSelectedWorkspace(user, request.headers.get("x-juro-workspace-id"));
  const { requestId } = await context.params;
  const db = requireDatabase();
  const intake = await db.prepare(`SELECT r.case_id AS caseId,p.display_name AS lawyer,r.lawyer_profile_id AS profileId,
    json_extract(r.requested_scope_json,'$.paidTransfer') AS paidTransfer
    FROM lawyer_requests r JOIN lawyer_profiles p ON p.id=r.lawyer_profile_id AND p.status='public_approved' AND p.marketplace_status='public_approved'
    JOIN conflict_checks c ON c.lawyer_request_id=r.id AND c.lawyer_profile_id=p.id AND c.status='clear'
    WHERE r.id=? AND r.workspace_id=? AND r.requester_user_id=? AND r.status='awaiting_user_consent'
      AND case_visible_to(r.case_id,?)`).bind(requestId,workspace.id,user.id,user.id)
    .first<{ caseId: string; lawyer: string; profileId: string; paidTransfer: string|null }>();
  if (!intake) return response({ code: "REQUEST_UNAVAILABLE" }, 404);
  const documents = await db.prepare(`SELECT id,title FROM documents
    WHERE case_id=? AND workspace_id=? AND owner_user_id=? AND archived_at IS NULL ORDER BY title,id`)
    .bind(intake.caseId,workspace.id,user.id).all<{ id: string; title: string }>();
  const replacements = await handoffReplacements(db,user.id,workspace.id,intake.caseId,intake.profileId);
  return response({ lawyer: intake.lawyer, documents: documents.results,
    checkoutAvailable: !replacements.results.length && intake.paidTransfer === "required" && clickSalesAvailable(), replacements:replacements.results });
});

export const POST = withApiErrors(async function POST(request: Request, context: Context) {
  const startedAt = Date.now();
  assertSafeWrite(request);
  const user = await requireApiUser();
  const workspace = await workspaceForContentEditor(user, request.headers.get("x-juro-workspace-id"));
  const { requestId } = await context.params;
  const parsed = await parseJsonRequest(request, lawyerAccessGrantSchema, 8_192);
  const locale = parsed.ok ? parsed.data.locale : "ru";
  if (!parsed.ok) return response({ code: "INVALID_INPUT", error: localizedHandoffError(locale, "INVALID_INPUT") }, 400);

  const db = requireDatabase();
  const entitlements = await workspaceEntitlements(db, workspace.id);
  if (!entitlements.lawyerHandoff) return response({ code: "PLAN_LIMIT", error: localizedHandoffError(locale, "PLAN_LIMIT") }, 403);
  if (parsed.data.replacementPaymentId) {
    if (!parsed.data.documentIds) return response({code:"INVALID_INPUT"},400);
    try {
      const grantId = await acceptClickReassignment({userId:user.id,workspaceId:workspace.id,requestId,
        paymentId:parsed.data.replacementPaymentId,documentIds:parsed.data.documentIds});
      return response({ok:true,grantId,status:"access_granted"},201);
    } catch (error) {
      if (error instanceof BillingDomainError) return response({code:error.code},error.status);
      throw error;
    }
  }

  const handoff = await db.prepare(
    `SELECT r.id,r.case_id AS caseId,r.lawyer_profile_id AS profileId,p.user_id AS lawyerUserId,
      json_extract(r.requested_scope_json,'$.paidTransfer') AS paidTransfer
     FROM lawyer_requests r
     JOIN lawyer_profiles p ON p.id=r.lawyer_profile_id AND p.status='public_approved' AND p.marketplace_status='public_approved'
     JOIN conflict_checks c ON c.lawyer_request_id=r.id AND c.lawyer_profile_id=p.id AND c.status='clear'
     WHERE r.id=? AND r.workspace_id=? AND r.requester_user_id=? AND r.status='awaiting_user_consent'
       AND case_visible_to(r.case_id,?) LIMIT 1`,
  ).bind(requestId, workspace.id, user.id, user.id).first<{ id: string; caseId: string; profileId: string; lawyerUserId: string; paidTransfer: string | null }>();
  if (!handoff) return response({ code: "CONFLICT_REQUIRED", error: localizedHandoffError(locale, "CONFLICT_REQUIRED") }, 409);
  if ((await handoffReplacements(db,user.id,workspace.id,handoff.caseId,handoff.profileId)).results.length) {
    return response({code:"REPLACEMENT_CONSENT_REQUIRED"},409);
  }

  if (handoff.paidTransfer === "required") {
    if (!clickSalesAvailable()) return response({ code: "HANDOFF_PAYMENT_UNAVAILABLE", error: localizedHandoffError(locale, "HANDOFF_PAYMENT_UNAVAILABLE") }, 503);
    const {checkoutRequestId, documentIds} = parsed.data;
    if (!checkoutRequestId || !documentIds || new Set(documentIds).size !== documentIds.length) return response({code:"INVALID_INPUT"},400);
    const visible = await db.prepare("SELECT id FROM documents WHERE case_id=? AND workspace_id=? AND owner_user_id=? AND archived_at IS NULL")
      .bind(handoff.caseId,workspace.id,user.id).all<{id:string}>();
    const owned = new Set(visible.results.map(row => row.id));
    if (!documentIds.every(id => owned.has(id))) return response({code:"INVALID_INPUT"},400);
    try {
      const quote = await createSubscriptionCheckout(db,{workspaceId:workspace.id,userId:user.id},{
        requestId:checkoutRequestId,planVersionId:handoff.id,provider:"click",handoff:{lawyerUserId:handoff.lawyerUserId,documentIds},
      });
      return response({orderId:quote.order.id},201);
    } catch (error) {
      if (error instanceof BillingDomainError) return response({code:error.code},error.status);
      throw error;
    }
  }

  const existing = await db.prepare(
    "SELECT id FROM lawyer_access_grants WHERE lawyer_request_id=? LIMIT 1",
  ).bind(handoff.id).first();
  if (existing) return response({ code: "GRANT_EXISTS", error: localizedHandoffError(locale, "GRANT_EXISTS") }, 409);

  const now = isoNow();
  const grantId = crypto.randomUUID();
  const results = await db.batch([
    db.prepare(
      `INSERT INTO lawyer_access_grants
        (id,lawyer_request_id,case_id,lawyer_user_id,granted_by_user_id,created_at)
       SELECT ?,r.id,r.case_id,p.user_id,?,?
       FROM lawyer_requests r
       JOIN lawyer_profiles p ON p.id=r.lawyer_profile_id
        AND p.status='public_approved' AND p.marketplace_status='public_approved'
       JOIN conflict_checks c ON c.lawyer_request_id=r.id
        AND c.lawyer_profile_id=p.id AND c.status='clear'
       WHERE r.id=? AND r.workspace_id=? AND r.requester_user_id=?
        AND r.case_id=? AND p.user_id=? AND r.status='awaiting_user_consent'
        AND NOT EXISTS (
          SELECT 1 FROM lawyer_access_grants existing
          WHERE existing.lawyer_request_id=r.id
        )`,
    ).bind(
      grantId, user.id, now, handoff.id, workspace.id, user.id,
      handoff.caseId, handoff.lawyerUserId,
    ),
    db.prepare(
      `UPDATE lawyer_requests SET status='access_granted',updated_at=?
       WHERE id=? AND status='awaiting_user_consent'
        AND EXISTS (SELECT 1 FROM lawyer_access_grants WHERE id=? AND lawyer_request_id=?)`,
    ).bind(now, handoff.id, grantId, handoff.id),
    db.prepare(
      `INSERT INTO consents (id,user_id,workspace_id,type,version,scope_json,granted_at)
       SELECT ?,?,?,'lawyer_case_access','2026-08-06',?,?
       WHERE EXISTS (SELECT 1 FROM lawyer_access_grants WHERE id=? AND lawyer_request_id=?)`,
    ).bind(
      crypto.randomUUID(), user.id, workspace.id,
      JSON.stringify({ requestId: handoff.id, caseId: handoff.caseId, lawyerUserId: handoff.lawyerUserId, phoneContact: true, reciprocalPhoneDisclosure: true }),
      now, grantId, handoff.id,
    ),
    db.prepare(
      `INSERT INTO workspace_audit_events
        (id,workspace_id,actor_user_id,entity_type,entity_id,action,metadata_json,created_at)
       SELECT ?,?,?,'lawyer_access_grant',?,'lawyer_case_access_granted',?,?
       WHERE EXISTS (SELECT 1 FROM lawyer_access_grants WHERE id=? AND lawyer_request_id=?)`,
    ).bind(
      crypto.randomUUID(), workspace.id, user.id, grantId,
      JSON.stringify({ requestId: handoff.id, caseId: handoff.caseId, lawyerUserId: handoff.lawyerUserId, phoneContact: true, reciprocalPhoneDisclosure: true }),
      now, grantId, handoff.id,
    ),
  ]);
  if (Number(results[0]?.meta.changes ?? 0) !== 1) {
    return response({ code: "CONFLICT_REQUIRED", error: localizedHandoffError(locale, "CONFLICT_REQUIRED") }, 409);
  }
  await recordLawyerAccessGrantCompletionEvidence({
    APP_ENV: runtimeEnv().APP_ENV ?? "development",
    DB: db,
  }, startedAt);
  return response({ ok: true, grantId, status: "access_granted" }, 201);
});

export const DELETE = withApiErrors(async function DELETE(request: Request, context: Context) {
  assertSafeWrite(request);
  const user = await requireApiUser();
  const workspace = await requireSelectedWorkspace(user, request.headers.get("x-juro-workspace-id"));
  const { requestId } = await context.params;
  const db = requireDatabase();
  const grant = await db.prepare(
    `SELECT g.id,r.case_id AS caseId
     FROM lawyer_access_grants g JOIN lawyer_requests r ON r.id=g.lawyer_request_id
     WHERE g.lawyer_request_id=? AND r.workspace_id=? AND r.requester_user_id=? AND g.revoked_at IS NULL LIMIT 1`,
  ).bind(requestId, workspace.id, user.id).first<{ id: string; caseId: string }>();
  if (!grant) return response({ code: "REQUEST_UNAVAILABLE" }, 404);

  const now = isoNow();
  await db.batch([
    db.prepare("UPDATE lawyer_access_grants SET revoked_at=?,revoke_reason='user_revoked' WHERE id=? AND revoked_at IS NULL")
      .bind(now, grant.id),
    db.prepare("UPDATE lawyer_requests SET status='access_revoked',updated_at=? WHERE id=? AND status='access_granted'")
      .bind(now, requestId),
    db.prepare(
      "INSERT INTO workspace_audit_events (id,workspace_id,actor_user_id,entity_type,entity_id,action,metadata_json,created_at) VALUES (?,?,?,'lawyer_access_grant',?,'lawyer_case_access_revoked',?,?)",
    ).bind(crypto.randomUUID(), workspace.id, user.id, grant.id, JSON.stringify({ requestId, caseId: grant.caseId, reason: "user_revoked" }), now),
  ]);
  return response({ ok: true, status: "access_revoked" });
});
