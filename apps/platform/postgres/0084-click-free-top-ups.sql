SET search_path TO app,public;

-- Free has an allowance window but no paid subscription month. The signed
-- capture links one payment to the quoted pack without creating a subscription.
CREATE TABLE click_free_top_ups (
  order_id text PRIMARY KEY REFERENCES marketplace_orders(id) ON DELETE RESTRICT,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('answers','drafts','pages')),
  units integer NOT NULL CHECK (units > 0),
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  payment_id text UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
  CHECK (period_start < period_end)
);

CREATE INDEX click_free_top_ups_allowance
  ON click_free_top_ups (workspace_id,period_start,period_end) WHERE payment_id IS NOT NULL;
