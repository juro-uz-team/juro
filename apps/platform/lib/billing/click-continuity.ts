import { randomUUID } from "node:crypto";
import { transaction } from "../practice/access";
import { BillingDomainError } from "./checkout-service";

export const withdrawableHandoff = `r.status IN ('access_granted','offer_proposed','offer_declined','service_proposal_proposed') AND EXISTS (
  SELECT 1 FROM click_handoff_orders h JOIN payment_attempts a ON a.order_id=h.order_id AND a.provider='click'
  JOIN payments payment ON payment.id=a.payment_id AND payment.status='settled'
  WHERE h.request_id=r.id AND h.grant_id=g.id
) AND NOT EXISTS (
  SELECT 1 FROM legal_service_proposals proposal WHERE proposal.lawyer_request_id=r.id AND proposal.status IN ('ACCEPTED','FUNDED')
) AND NOT EXISTS (
  SELECT 1 FROM lawyer_offers offer WHERE offer.lawyer_request_id=r.id AND offer.status='accepted'
)`;

export async function withdrawClickHandoff(requestId: string, lawyerUserId: string, run = transaction) {
  return run(async client => {
    const scope = (await client.query(`SELECT r.workspace_id FROM lawyer_requests r
      JOIN lawyer_profiles profile ON profile.id=r.lawyer_profile_id AND profile.user_id=$2 WHERE r.id=$1`,
    [requestId,lawyerUserId])).rows[0];
    const unavailable = () => new BillingDomainError("REQUEST_UNAVAILABLE",404,"Paid handoff unavailable for withdrawal.");
    if (!scope) throw unavailable();
    await client.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE",[scope.workspace_id]);
    const grant = (await client.query(`SELECT g.id FROM lawyer_requests r
      JOIN lawyer_profiles profile ON profile.id=r.lawyer_profile_id AND profile.user_id=$2
        AND profile.status='public_approved' AND profile.marketplace_status='public_approved'
      JOIN lawyer_access_grants g ON g.lawyer_request_id=r.id AND g.lawyer_user_id=$2 AND g.revoked_at IS NULL
        AND (g.expires_at IS NULL OR g.expires_at::timestamptz>clock_timestamp())
      WHERE r.id=$1 AND (${withdrawableHandoff}) FOR UPDATE OF r,g FOR SHARE OF profile`,
    [requestId,lawyerUserId])).rows[0];
    if (!grant) throw unavailable();
    await client.query("UPDATE lawyer_access_grants SET revoked_at=clock_timestamp(),revoke_reason='lawyer_withdrew' WHERE id=$1",[grant.id]);
    await client.query("UPDATE lawyer_requests SET status='access_revoked',updated_at=clock_timestamp() WHERE id=$1",[requestId]);
    await client.query("SELECT open_click_lawyer_continuity($1,$2,'lawyer_withdrew')",[lawyerUserId,requestId]);
    await client.query(`INSERT INTO workspace_audit_events(id,workspace_id,actor_user_id,entity_type,entity_id,action,metadata_json,created_at)
      VALUES($1,$2,$3,'lawyer_request',$4,'click_paid_handoff_withdrawn','{}',clock_timestamp())`,
    [randomUUID(),scope.workspace_id,lawyerUserId,requestId]);
  });
}

export async function contactClickContinuityClient(paymentId:string, reviewer:string, message:string, run=transaction) {
  return run(async client => {
    const row = (await client.query(`SELECT c.status,c.ticket_id,o.workspace_id,o.customer_user_id,u.locale
      FROM click_lawyer_continuity c JOIN marketplace_orders o ON o.id=c.order_id
      JOIN user_profiles u ON u.id=o.customer_user_id JOIN payments p ON p.id=c.payment_id
      WHERE c.payment_id=$1 AND p.status='settled' FOR UPDATE OF c`,[paymentId])).rows[0];
    if (!row || !["open","contacted"].includes(row.status)) throw new BillingDomainError("CONTINUITY_UNAVAILABLE",409,"This matter is unavailable.");
    if (row.ticket_id) return String(row.ticket_id);
    const ticket = randomUUID();
    const at = new Date().toISOString();
    const title = row.locale === "uz" ? "Ishingiz bo‘yicha yordam" : row.locale === "en" ? "Support with your matter" : "Помощь по вашему делу";
    const notification = row.locale === "uz" ? "JURO qo‘llab-quvvatlash xizmatidan yangi xabar bor."
      : row.locale === "en" ? "You have a new message from JURO Support." : "У вас новое сообщение от поддержки JURO.";
    await client.query(`INSERT INTO support_tickets(id,workspace_id,requester_user_id,category,severity,status,subject,created_at,updated_at)
      VALUES($1,$2,$3,'lawyer','normal','waiting_user',$4,$5,$5)`,[ticket,row.workspace_id,row.customer_user_id,title,at]);
    await client.query(`INSERT INTO support_messages(id,ticket_id,author_user_id,author_type,body,created_at)
      VALUES($1,$2,$3,'staff',$4,$5)`,[randomUUID(),ticket,reviewer,message,at]);
    await client.query(`INSERT INTO notifications(id,workspace_id,user_id,type,title,body,created_at)
      VALUES($1,$2,$3,'support_reply',$4,$5,$6)`,[randomUUID(),row.workspace_id,row.customer_user_id,title,notification,at]);
    await client.query(`UPDATE click_lawyer_continuity SET status='contacted',ticket_id=$2,updated_at=clock_timestamp()
      WHERE payment_id=$1`,[paymentId,ticket]);
    return ticket;
  });
}

export async function acceptClickReassignment(input:{
  userId:string;workspaceId:string;requestId:string;paymentId:string;documentIds:string[];
},run=transaction) {
  if (new Set(input.documentIds).size !== input.documentIds.length) throw new BillingDomainError("INVALID_INPUT",400,"Duplicate documents.");
  return run(async client => {
    await client.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE",[input.workspaceId]);
    const source = (await client.query(`SELECT c.status,c.source_request_id,c.replacement_request_id,c.replacement_grant_id
      FROM click_lawyer_continuity c JOIN marketplace_orders o ON o.id=c.order_id
      JOIN payments p ON p.id=c.payment_id AND p.status='settled'
      WHERE c.payment_id=$1 AND o.workspace_id=$2 AND o.customer_user_id=$3 FOR UPDATE OF c,p`,
    [input.paymentId,input.workspaceId,input.userId])).rows[0];
    if (!source) throw new BillingDomainError("CONTINUITY_UNAVAILABLE",404,"Replacement unavailable.");
    if (source.status === "reassigned" && source.replacement_request_id === input.requestId) {
      const same = await client.query(`SELECT 1 FROM consents WHERE id=$1
        AND (scope_json::jsonb->'documentIds') @> $2::jsonb AND (scope_json::jsonb->'documentIds') <@ $2::jsonb`,
      [`click-handoff:${source.replacement_grant_id}`,JSON.stringify(input.documentIds)]);
      if (same.rowCount) return String(source.replacement_grant_id);
    }
    if (source.status !== "contacted") throw new BillingDomainError("CONTINUITY_UNAVAILABLE",409,"Replacement unavailable.");
    const target = (await client.query(`SELECT r.id,r.case_id,p.user_id AS lawyer
      FROM lawyer_requests r JOIN lawyer_requests original ON original.id=$2 AND original.case_id=r.case_id
      JOIN lawyer_profiles p ON p.id=r.lawyer_profile_id AND p.status='public_approved' AND p.marketplace_status='public_approved'
      JOIN conflict_checks c ON c.lawyer_request_id=r.id AND c.lawyer_profile_id=p.id AND c.status='clear'
      JOIN workspace_members m ON m.workspace_id=r.workspace_id AND m.user_id=r.requester_user_id
        AND m.status='active' AND m.role IN ('owner','admin','lawyer','employee')
      WHERE r.id=$1 AND r.workspace_id=$3 AND r.requester_user_id=$4 AND r.lawyer_profile_id<>original.lawyer_profile_id
        AND r.status='awaiting_user_consent' AND case_visible_to(r.case_id,$4)
        AND NOT EXISTS(SELECT 1 FROM lawyer_access_grants g WHERE g.lawyer_request_id=r.id)
        AND NOT EXISTS(SELECT 1 FROM unnest($5::text[]) selected(id) WHERE NOT EXISTS(SELECT 1 FROM documents d
          WHERE d.id=selected.id AND d.case_id=r.case_id AND d.workspace_id=r.workspace_id
            AND d.owner_user_id=r.requester_user_id AND d.archived_at IS NULL))
      LIMIT 1 FOR UPDATE OF r FOR SHARE OF p,c,m`,
    [input.requestId,source.source_request_id,input.workspaceId,input.userId,input.documentIds])).rows[0];
    if (!target) throw new BillingDomainError("CONTINUITY_UNAVAILABLE",409,"Review the replacement lawyer and selected documents.");
    const grant = randomUUID();
    const at = new Date().toISOString();
    const scope = JSON.stringify({requestId:target.id,caseId:target.case_id,lawyerUserId:target.lawyer,
      documentIds:input.documentIds,replacedRequestId:source.source_request_id,paymentId:input.paymentId});
    await client.query(`INSERT INTO lawyer_access_grants(id,lawyer_request_id,case_id,lawyer_user_id,granted_by_user_id,created_at)
      VALUES($1,$2,$3,$4,$5,$6)`,[grant,target.id,target.case_id,target.lawyer,input.userId,at]);
    await client.query(`INSERT INTO consents(id,user_id,workspace_id,type,version,scope_json,granted_at)
      VALUES($1,$2,$3,'lawyer_case_access','2026-12-10',$4,$5)`,[`click-handoff:${grant}`,input.userId,input.workspaceId,scope,at]);
    await client.query(`UPDATE lawyer_access_grants SET revoked_at=$2,revoke_reason='client_reassigned'
      WHERE lawyer_request_id=$1 AND revoked_at IS NULL`,[source.source_request_id,at]);
    await client.query("UPDATE lawyer_requests SET status='access_revoked',updated_at=$2 WHERE id=$1 AND status='access_granted'",
      [source.source_request_id,at]);
    await client.query("UPDATE lawyer_requests SET status='access_granted',updated_at=$2 WHERE id=$1",[target.id,at]);
    await client.query(`UPDATE click_lawyer_continuity SET status='reassigned',replacement_request_id=$2,
      replacement_grant_id=$3,updated_at=clock_timestamp() WHERE payment_id=$1`,[input.paymentId,target.id,grant]);
    await client.query(`INSERT INTO workspace_audit_events(id,workspace_id,actor_user_id,entity_type,entity_id,action,metadata_json,created_at)
      VALUES($1,$2,$3,'lawyer_access_grant',$4,'click_lawyer_reassignment_accepted',$5,$6)`,
    [randomUUID(),input.workspaceId,input.userId,grant,scope,at]);
    return grant;
  });
}
