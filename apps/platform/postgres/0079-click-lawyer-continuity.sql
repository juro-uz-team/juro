SET search_path TO app,public;

CREATE TABLE click_lawyer_continuity (
  payment_id text PRIMARY KEY REFERENCES payments(id) ON DELETE RESTRICT,
  order_id text NOT NULL UNIQUE REFERENCES marketplace_orders(id) ON DELETE RESTRICT,
  source_request_id text NOT NULL REFERENCES lawyer_requests(id) ON DELETE RESTRICT,
  ticket_id text UNIQUE REFERENCES support_tickets(id) ON DELETE RESTRICT,
  replacement_request_id text UNIQUE REFERENCES lawyer_requests(id) ON DELETE RESTRICT,
  replacement_grant_id text UNIQUE REFERENCES lawyer_access_grants(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK(reason IN ('verification_changed','lawyer_withdrew')),
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','contacted','reassigned','refunded')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((replacement_request_id IS NULL)=(replacement_grant_id IS NULL)),
  CHECK(status<>'reassigned' OR replacement_grant_id IS NOT NULL)
);

CREATE FUNCTION app.open_click_lawyer_continuity(lawyer_key text, request_key text, continuity_reason text)
RETURNS void LANGUAGE sql SET search_path TO app,public AS $$
  INSERT INTO click_lawyer_continuity(payment_id,order_id,source_request_id,reason)
  SELECT p.id,o.id,r.id,continuity_reason FROM payments p
  JOIN payment_attempts a ON a.payment_id=p.id AND a.provider='click'
  JOIN marketplace_orders o ON o.id=a.order_id AND o.status='ACTIVE'
  LEFT JOIN click_handoff_orders h ON h.order_id=o.id
  LEFT JOIN order_agreements agreement ON agreement.order_id=o.id
  LEFT JOIN legal_service_proposals proposal ON proposal.id=agreement.proposal_id
  JOIN lawyer_requests r ON r.id=COALESCE(h.request_id,proposal.lawyer_request_id)
  JOIN lawyer_profiles profile ON profile.id=r.lawyer_profile_id
  WHERE p.status='settled' AND profile.user_id=lawyer_key AND r.status<>'completed'
    AND (request_key IS NULL OR r.id=request_key)
    AND (h.grant_id IS NOT NULL OR proposal.status='FUNDED')
  ON CONFLICT (payment_id) DO NOTHING
$$;

CREATE FUNCTION app.click_capture_verification_loss()
RETURNS trigger LANGUAGE plpgsql SET search_path TO app,public AS $$
BEGIN
  IF OLD.status='public_approved' AND OLD.marketplace_status='public_approved'
    AND (NEW.status IS DISTINCT FROM 'public_approved' OR NEW.marketplace_status IS DISTINCT FROM 'public_approved') THEN
    PERFORM open_click_lawyer_continuity(OLD.user_id,NULL,'verification_changed');
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER click_capture_verification_loss AFTER UPDATE OF status,marketplace_status ON lawyer_profiles
FOR EACH ROW EXECUTE FUNCTION app.click_capture_verification_loss();
