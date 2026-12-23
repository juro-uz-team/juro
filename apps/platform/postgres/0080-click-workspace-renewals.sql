SET search_path TO app,public;

CREATE TABLE click_cards (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id),
  payer_id text NOT NULL REFERENCES user_profiles(id),
  service_id text NOT NULL,
  sealed_token text,
  label text,
  preferred boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  UNIQUE (workspace_id,payer_id,id),
  CHECK (NOT preferred OR (removed_at IS NULL AND label IS NOT NULL))
);
CREATE UNIQUE INDEX click_card_preferred ON click_cards(workspace_id,payer_id) WHERE preferred;

CREATE TABLE click_renewals (
  workspace_id text PRIMARY KEY REFERENCES workspaces(id),
  payer_id text NOT NULL REFERENCES user_profiles(id),
  card_id text,
  plan text CHECK(plan IN ('starter','advanced','company')),
  amount_minor integer CHECK(amount_minor>0),
  due_at timestamptz,
  authorized_at timestamptz,
  disabled_at timestamptz,
  revision integer NOT NULL DEFAULT 0,
  grace_until timestamptz,
  retry_at timestamptz,
  pending_plan text CHECK(pending_plan='starter'),
  FOREIGN KEY (workspace_id,payer_id,card_id) REFERENCES click_cards(workspace_id,payer_id,id),
  CHECK (authorized_at IS NULL OR (card_id IS NOT NULL AND amount_minor IS NOT NULL AND plan IS NOT NULL AND due_at IS NOT NULL))
);
CREATE INDEX click_renewals_due ON click_renewals(due_at) WHERE authorized_at IS NOT NULL;

CREATE TABLE click_term_quotes (
  order_id text PRIMARY KEY REFERENCES marketplace_orders(id),
  prior_payment_id text REFERENCES paid_subscription_months(payment_id),
  starts_at timestamptz,
  prepaid_difference integer NOT NULL DEFAULT 0
);
ALTER TABLE click_subscription_adjustments ADD COLUMN prepaid_payment_id text REFERENCES paid_subscription_months(payment_id);
ALTER TABLE click_subscription_adjustments ADD COLUMN prepaid_limits text;
CREATE VIEW click_effective_adjustments AS
  SELECT month_payment_id,kind,units,limits_json,payment_id FROM click_subscription_adjustments
  UNION ALL
  SELECT prepaid_payment_id,kind,units,prepaid_limits,payment_id FROM click_subscription_adjustments
  WHERE prepaid_payment_id IS NOT NULL;

CREATE TABLE click_card_charges (
  attempt_id text PRIMARY KEY REFERENCES payment_attempts(id),
  card_id text NOT NULL REFERENCES click_cards(id),
  revision integer NOT NULL,
  mode text NOT NULL CHECK(mode IN ('single','enroll','renew','retry')),
  due_at timestamptz,
  dispatched_at timestamptz,
  document_id text,
  resolved_at timestamptz
);
CREATE UNIQUE INDEX click_recurring_once ON click_card_charges(card_id,due_at,mode) WHERE mode IN ('renew','retry');
CREATE TABLE click_renewal_notices (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id),
  payer_id text NOT NULL REFERENCES user_profiles(id),
  revision integer NOT NULL,
  due_at timestamptz NOT NULL,
  kind text NOT NULL,
  sent_at timestamptz
);
CREATE TABLE click_finance_returns (
  id text PRIMARY KEY,
  payment_id text NOT NULL REFERENCES payments(id),
  reviewer text NOT NULL REFERENCES user_profiles(id),
  amount_minor integer NOT NULL CHECK(amount_minor>0),
  evidence text NOT NULL UNIQUE,
  receipt text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION app.subscription_capacity(workspace_key text)
RETURNS TABLE(active_cases integer, storage_bytes bigint, file_bytes integer, read_only boolean)
LANGUAGE sql STABLE SET search_path TO app, public AS $$
  WITH click_workspace AS (
    SELECT w.type, s.plan_code FROM subscriptions s JOIN workspaces w ON w.id=s.workspace_id
    WHERE s.workspace_id=workspace_key AND s.provider='click'
  ), current_month AS (
    SELECT m.payment_id,p.code,v.entitlements_json::jsonb->'limits' AS limits
    FROM paid_subscription_months m JOIN subscription_plan_versions v ON v.id=m.plan_version_id
    JOIN subscription_plans p ON p.id=v.plan_id
    WHERE m.workspace_id=workspace_key AND m.refunded_at IS NULL AND m.starts_at<=now() AND (m.ends_at>now() OR EXISTS (
      SELECT 1 FROM click_renewals r WHERE r.workspace_id=m.workspace_id AND r.due_at=m.ends_at AND r.grace_until>now()))
    ORDER BY m.starts_at DESC LIMIT 1
  ), effective AS (
    SELECT w.type,w.plan_code,m.code,COALESCE(a.limits_json::jsonb,m.limits) AS limits
    FROM click_workspace w LEFT JOIN current_month m ON true
    LEFT JOIN click_effective_adjustments a ON a.month_payment_id=m.payment_id AND a.kind='upgrade'
      AND EXISTS(SELECT 1 FROM payments p WHERE p.id=a.payment_id AND p.status='settled')
  )
  SELECT COALESCE((limits->>'activeCases')::integer,
           CASE code WHEN 'starter' THEN 5 WHEN 'advanced' THEN 20 WHEN 'company' THEN 50 ELSE 1 END),
         COALESCE((limits->>'storageBytes')::bigint,
           CASE code WHEN 'starter' THEN 1000000000 WHEN 'advanced' THEN 5000000000 WHEN 'company' THEN 15000000000 ELSE 100000000 END),
         COALESCE((limits->>'fileBytes')::integer,CASE WHEN code IS NULL THEN 5000000 ELSE 25000000 END),
         code IS NULL AND type='business' AND plan_code='company'
  FROM effective
  UNION ALL
  SELECT * FROM legacy_subscription_capacity(workspace_key) WHERE NOT EXISTS (SELECT 1 FROM click_workspace)
$$;
