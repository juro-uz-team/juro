import { parseJsonRequest } from "../../../../lib/auth/input";
import { localizedRequestFormatError } from "../../../../lib/auth/request-locale";
import { assertSafeWrite, requireApiUser, withApiErrors } from "../../../../lib/document-builder/auth/api";
import { isoNow } from "../../../../lib/document-builder/storage/db";
import { requireDatabase } from "../../../../lib/document-builder/storage/runtime";
import { supportTicketSchema } from "../../../../lib/platform/support";
import { trackSupportTicketCreated } from "../../../../lib/platform/analytics";
import { requireSelectedWorkspace } from "../../../../lib/platform/workspace";
import { BillingDomainError } from "../../../../lib/billing/checkout-service";
import { requestClickRefund } from "../../../../lib/billing/click-refunds";

function response(body: unknown, status = 200) { return Response.json(body, { status, headers: { "cache-control": "private, no-store", pragma: "no-cache" } }); }

export const GET = withApiErrors(async function GET(request: Request) {
  const user = await requireApiUser();
  const workspace = await requireSelectedWorkspace(user,request.headers.get("x-juro-workspace-id"));
  const db = requireDatabase();
  if (new URL(request.url).searchParams.get("refund") === "1") {
    const tickets = await db.prepare(`SELECT t.id,t.subject FROM support_tickets t
      WHERE t.workspace_id=? AND t.requester_user_id=? AND t.status NOT IN ('resolved','closed')
        AND NOT EXISTS(SELECT 1 FROM click_refund_requests r WHERE r.ticket_id=t.id)
      ORDER BY t.updated_at DESC LIMIT 100`).bind(workspace.id,user.id).all();
    return response({tickets:tickets.results});
  }
  const tickets = await db.prepare("SELECT id,category,severity,status,subject,created_at AS createdAt,updated_at AS updatedAt,closed_at AS closedAt FROM support_tickets WHERE workspace_id=? AND requester_user_id=? ORDER BY updated_at DESC LIMIT 100").bind(workspace.id, user.id).all();
  return response({ tickets: tickets.results });
});

export const POST = withApiErrors(async function POST(request: Request) {
  assertSafeWrite(request);
  const user = await requireApiUser();
  const workspace = await requireSelectedWorkspace(user,request.headers.get("x-juro-workspace-id"));
  const parsed = await parseJsonRequest(request, supportTicketSchema, 10_240);
  if (!parsed.ok) return response({ code: "INVALID_INPUT", error: localizedRequestFormatError(request) }, parsed.error === "payload_too_large" ? 413 : 400);
  if (parsed.data.paymentId) {
    try {
      const ticketId = await requestClickRefund({ ...parsed.data, paymentId: parsed.data.paymentId,
        workspaceId: workspace.id, userId: user.id });
      return response({ ok: true, ticketId }, 201);
    } catch (error) {
      if (error instanceof BillingDomainError) return response({ code: error.code }, error.status);
      throw error;
    }
  }
  const db = requireDatabase(); const now = isoNow(); const ticketId = crypto.randomUUID();
  await db.batch([
    db.prepare("INSERT INTO support_tickets (id,workspace_id,requester_user_id,category,severity,status,subject,created_at,updated_at) VALUES (?,?,?,?,?,'open',?,?,?)").bind(ticketId, workspace.id, user.id, parsed.data.category, parsed.data.severity, parsed.data.subject, now, now),
    db.prepare("INSERT INTO support_messages (id,ticket_id,author_user_id,author_type,body,created_at) VALUES (?,?,?,'requester',?,?)").bind(crypto.randomUUID(), ticketId, user.id, parsed.data.message, now),
    db.prepare("INSERT INTO workspace_audit_events (id,workspace_id,actor_user_id,entity_type,entity_id,action,metadata_json,created_at) VALUES (?,?,?,'support_ticket',?,'support_ticket_created',?,?)").bind(crypto.randomUUID(), workspace.id, user.id, ticketId, JSON.stringify({ category: parsed.data.category, severity: parsed.data.severity }), now),
  ]);
  trackSupportTicketCreated({ category: parsed.data.category, severity: parsed.data.severity, locale: parsed.data.locale });
  return response({ ok: true, ticketId, status: "open" }, 201);
});
