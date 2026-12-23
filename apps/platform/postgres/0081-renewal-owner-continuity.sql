SET search_path TO app,public;

CREATE FUNCTION app.stop_previous_owner_renewals() RETURNS trigger
LANGUAGE plpgsql SET search_path TO app,public AS $$
BEGIN
  IF OLD.role='owner' AND OLD.status='active' AND
    (TG_OP='DELETE' OR NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.status<>'active' OR NEW.role<>'owner') THEN
    UPDATE click_renewals SET authorized_at=NULL,disabled_at=now(),card_id=NULL,retry_at=NULL,
      pending_plan=NULL,revision=revision+1 WHERE workspace_id=OLD.workspace_id AND payer_id=OLD.user_id;
    UPDATE click_cards SET preferred=false,removed_at=now()
      WHERE workspace_id=OLD.workspace_id AND payer_id=OLD.user_id AND removed_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER stop_previous_owner_renewals
AFTER DELETE OR UPDATE OF user_id,workspace_id,status,role ON workspace_members
FOR EACH ROW EXECUTE FUNCTION app.stop_previous_owner_renewals();

ALTER TABLE click_card_charges ADD COLUMN checked_at timestamptz;
CREATE INDEX click_charge_recovery ON click_card_charges(checked_at NULLS FIRST,dispatched_at)
  WHERE dispatched_at IS NOT NULL AND resolved_at IS NULL;
