SET search_path TO app,public;

ALTER TABLE click_renewals ADD COLUMN acceptance boolean NOT NULL DEFAULT false;
ALTER TABLE click_card_charges ADD COLUMN acceptance boolean NOT NULL DEFAULT false;
