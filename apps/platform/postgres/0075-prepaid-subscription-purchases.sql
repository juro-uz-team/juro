SET search_path TO app, public;

-- A purchase can fund several assigned seats without identifying their JURO workspaces.
CREATE TABLE prepaid_subscription_purchases (
  id text PRIMARY KEY,
  paid_on date NOT NULL,
  assigned_on date NOT NULL CHECK (assigned_on >= paid_on),
  ends_on date CHECK (ends_on > assigned_on),
  seat_count integer NOT NULL CHECK (seat_count > 0),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  source_note text NOT NULL CHECK (length(trim(source_note)) > 0),
  payment_id text UNIQUE REFERENCES payments(id) ON DELETE RESTRICT
);

CREATE VIEW control_finance_receipts AS
  SELECT p.id, p.workspace_id, p.subscription_id, p.provider_payment_id, p.amount_minor,
         p.currency, p.status, p.created_at::timestamptz AS received_at, b.seat_count,
         NULL::date AS paid_on
  FROM payments p LEFT JOIN prepaid_subscription_purchases b ON b.payment_id = p.id
  WHERE NOT EXISTS (SELECT 1 FROM payment_attempts a WHERE a.payment_id = p.id AND a.provider IN ('sandbox','demo'))
  UNION ALL
  SELECT b.id, NULL, NULL, NULL, b.amount_minor, b.currency, 'paid',
         b.paid_on::timestamp AT TIME ZONE 'Asia/Tashkent', b.seat_count, b.paid_on
  FROM prepaid_subscription_purchases b WHERE b.payment_id IS NULL;

CREATE FUNCTION control_finance_subscriptions_at(period_end timestamptz)
RETURNS TABLE (id text, workspace_id text, provider text, plan_code text, status text,
               billing_period text, current_period_ends_at timestamptz, cancel_at_period_end integer,
               listed_at timestamptz, assigned_on date)
LANGUAGE sql STABLE SET search_path TO app, public AS $$
  SELECT s.id, s.workspace_id, s.provider, s.plan_code, s.status, s.billing_period,
         nullif(s.current_period_ends_at,'')::timestamptz, s.cancel_at_period_end::integer,
         s.created_at::timestamptz AS listed_at, NULL::date AS assigned_on
  FROM subscriptions s WHERE s.provider NOT IN ('sandbox','demo') AND s.created_at::timestamptz < period_end
  UNION ALL
  SELECT b.id || '/' || seat.number, NULL, 'bulk_purchase', NULL,
         CASE WHEN b.ends_on::timestamp AT TIME ZONE 'Asia/Tashkent' < period_end THEN 'expired' ELSE 'active' END, NULL,
         b.ends_on::timestamp AT TIME ZONE 'Asia/Tashkent', NULL,
         b.assigned_on::timestamp AT TIME ZONE 'Asia/Tashkent', b.assigned_on
  FROM prepaid_subscription_purchases b CROSS JOIN LATERAL generate_series(1, b.seat_count) seat(number)
  WHERE b.assigned_on::timestamp AT TIME ZONE 'Asia/Tashkent' < period_end;
$$;
