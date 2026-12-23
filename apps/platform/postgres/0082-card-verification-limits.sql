ALTER TABLE app.click_cards ADD COLUMN verification_attempts smallint NOT NULL DEFAULT 0;
CREATE INDEX click_card_request_history ON app.click_cards(workspace_id,payer_id,created_at);
