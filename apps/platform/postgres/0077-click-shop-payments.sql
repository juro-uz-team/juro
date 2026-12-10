SET search_path TO app,public;

CREATE TABLE click_shop_payments (
  prepare_id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_attempt_id text NOT NULL UNIQUE REFERENCES payment_attempts(id) ON DELETE RESTRICT,
  service_id text NOT NULL,
  click_transaction_id text NOT NULL,
  click_payment_document_id text NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(service_id,click_transaction_id),
  UNIQUE(service_id,click_payment_document_id)
);

CREATE TABLE paid_subscription_months (
  payment_id text PRIMARY KEY REFERENCES payments(id) ON DELETE RESTRICT,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  plan_version_id text NOT NULL REFERENCES subscription_plan_versions(id) ON DELETE RESTRICT,
  anniversary timestamptz NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  refunded_at timestamptz,
  CHECK(anniversary <= starts_at AND starts_at < ends_at)
);

CREATE UNIQUE INDEX paid_subscription_months_start_uidx
  ON paid_subscription_months(workspace_id,starts_at) WHERE refunded_at IS NULL;

CREATE TABLE click_subscription_adjustments (
  order_id text PRIMARY KEY REFERENCES marketplace_orders(id) ON DELETE RESTRICT,
  month_payment_id text NOT NULL REFERENCES paid_subscription_months(payment_id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK(kind IN ('upgrade','answers','drafts','pages')),
  units integer NOT NULL CHECK(units >= 0),
  limits_json text,
  payment_id text UNIQUE REFERENCES payments(id) ON DELETE RESTRICT
);

CREATE TABLE click_refund_requests (
  payment_id text PRIMARY KEY REFERENCES payments(id) ON DELETE RESTRICT,
  ticket_id text NOT NULL UNIQUE REFERENCES support_tickets(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'requested'
    CHECK(status IN ('requested','declined','processing','review','refunded')),
  decision_by text REFERENCES user_profiles(id),
  decision_reason text,
  decided_at timestamptz,
  refunded_at timestamptz
);

CREATE TABLE click_handoff_orders (
  order_id text PRIMARY KEY REFERENCES marketplace_orders(id) ON DELETE RESTRICT,
  request_id text NOT NULL REFERENCES lawyer_requests(id) ON DELETE RESTRICT,
  lawyer_user_id text NOT NULL REFERENCES user_profiles(id) ON DELETE RESTRICT,
  document_ids jsonb NOT NULL CHECK(jsonb_typeof(document_ids)='array'),
  grant_id text UNIQUE REFERENCES lawyer_access_grants(id) ON DELETE RESTRICT
);

CREATE TABLE click_marketplace_payees (
  lawyer_profile_id text PRIMARY KEY REFERENCES lawyer_profiles(id) ON DELETE RESTRICT,
  counterparty_id integer NOT NULL CHECK(counterparty_id > 0),
  enabled boolean NOT NULL DEFAULT false
);

CREATE TABLE click_split_orders (
  order_id text PRIMARY KEY REFERENCES marketplace_orders(id) ON DELETE RESTRICT,
  lawyer_counterparty_id integer NOT NULL CHECK(lawyer_counterparty_id > 0),
  juro_counterparty_id integer NOT NULL CHECK(juro_counterparty_id > 0),
  CHECK(lawyer_counterparty_id <> juro_counterparty_id)
);

ALTER FUNCTION app.subscription_capacity(text) RENAME TO legacy_subscription_capacity;

CREATE FUNCTION app.subscription_capacity(workspace_key text)
RETURNS TABLE(active_cases integer, storage_bytes bigint, file_bytes integer, read_only boolean)
LANGUAGE sql STABLE SET search_path TO app, public AS $$
  WITH click_workspace AS (
    SELECT w.type, s.plan_code FROM subscriptions s JOIN workspaces w ON w.id=s.workspace_id
    WHERE s.workspace_id=workspace_key AND s.provider='click'
  ), current_month AS (
    SELECT m.payment_id,p.code,v.entitlements_json::jsonb->'limits' AS limits
    FROM paid_subscription_months m JOIN subscription_plan_versions v ON v.id=m.plan_version_id
    JOIN subscription_plans p ON p.id=v.plan_id
    WHERE m.workspace_id=workspace_key AND m.refunded_at IS NULL AND m.starts_at<=now() AND m.ends_at>now()
    ORDER BY m.starts_at DESC LIMIT 1
  ), effective AS (
    SELECT w.type,w.plan_code,m.code,COALESCE(a.limits_json::jsonb,m.limits) AS limits
    FROM click_workspace w LEFT JOIN current_month m ON true
    LEFT JOIN click_subscription_adjustments a ON a.month_payment_id=m.payment_id AND a.kind='upgrade'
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
