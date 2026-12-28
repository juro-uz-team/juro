SET search_path TO app,public;

-- Both quote types deliver the same product. Anchor its lifetime to the
-- successful capture, independently of the plan or allowance at quote time.
CREATE VIEW click_top_up_grants AS
  SELECT q.order_id,p.workspace_id,p.id AS payment_id,q.kind,q.units,p.status,
    p.created_at::timestamptz AS purchased_at,
    ((p.created_at::timestamptz AT TIME ZONE 'Asia/Tashkent') + interval '1 month')
      AT TIME ZONE 'Asia/Tashkent' AS expires_at
  FROM (
    SELECT order_id,payment_id,workspace_id,kind,units FROM click_free_top_ups
    UNION ALL
    SELECT a.order_id,a.payment_id,m.workspace_id,a.kind,a.units
      FROM click_subscription_adjustments a JOIN paid_subscription_months m ON m.payment_id=a.month_payment_id
      WHERE a.kind IN ('answers','drafts','pages')
  ) q JOIN payments p ON p.id=q.payment_id AND p.workspace_id=q.workspace_id;

-- Each reservation records the units charged to each payment. A release
-- returns those units automatically. One page operation can span packs.
ALTER TABLE ai_usage_ledger ADD COLUMN top_up_spend jsonb;
ALTER TABLE subscription_usage ADD COLUMN top_up_spend jsonb;
CREATE INDEX ai_top_up_spend ON ai_usage_ledger(workspace_id) WHERE top_up_spend IS NOT NULL;
CREATE INDEX document_top_up_spend ON subscription_usage(workspace_id,metric) WHERE top_up_spend IS NOT NULL;

CREATE VIEW click_top_up_usage AS
  SELECT l.workspace_id,'answers'::text AS kind,l.period_start,l.status,
    debit.key AS payment_id,debit.value::integer AS units
  FROM ai_usage_ledger l CROSS JOIN LATERAL jsonb_each_text(l.top_up_spend) debit
  WHERE l.top_up_spend IS NOT NULL AND l.feature='legal_chat' AND l.status IN ('reserved','consumed')
  UNION ALL
  SELECT l.workspace_id,l.metric,l.period_start,l.status,debit.key,debit.value::integer
  FROM subscription_usage l CROSS JOIN LATERAL jsonb_each_text(l.top_up_spend) debit
  WHERE l.top_up_spend IS NOT NULL AND l.status IN ('reserved','consumed');

-- Previously spent units in the current period still cover their original
-- operations after expiry. Only unspent units cross an allowance reset.
CREATE VIEW click_top_up_balances AS
  SELECT g.*,g.units-COALESCE(usage.spent,0)::integer AS remaining,usage.by_period
  FROM click_top_up_grants g
  LEFT JOIN LATERAL (
    SELECT sum(period.units) AS spent,jsonb_object_agg(period.period_start,period.units) AS by_period
    FROM (
      SELECT u.period_start,sum(u.units) AS units FROM click_top_up_usage u
      WHERE u.workspace_id=g.workspace_id AND u.payment_id=g.payment_id AND u.kind=g.kind
      GROUP BY u.period_start
    ) period
  ) usage ON true
  WHERE g.status='settled';

-- Run inside the existing workspace/metric reservation lock. NULL rejects
-- the request. An empty object means the plan covers the entire request.
CREATE FUNCTION top_up_allocation(
  workspace_key text, metric_key text, member_key text, pooled boolean,
  period_key text, period_end_at timestamptz, included integer, ceiling_limit integer,
  requested integer, as_of timestamptz DEFAULT statement_timestamp()
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO app,public AS $$
DECLARE
  used bigint;
  left_to_fund integer := requested;
  debit integer;
  allocation jsonb := '{}';
  source record;
BEGIN
  IF requested < 0 OR period_end_at <= as_of OR period_key::timestamptz > as_of THEN RETURN NULL; END IF;
  IF metric_key='answers' THEN
    SELECT COALESCE(sum(l.units),0) INTO used FROM ai_usage_ledger l
      WHERE l.workspace_id=workspace_key AND l.period_start=period_key AND l.feature='legal_chat'
        AND (pooled OR l.user_id=member_key) AND l.status IN ('reserved','consumed');
  ELSE
    SELECT COALESCE(sum(l.units),0) INTO used FROM subscription_usage l
      WHERE l.workspace_id=workspace_key AND l.period_start=period_key AND l.metric=metric_key
        AND (pooled OR l.user_id=member_key) AND l.status IN ('reserved','consumed');
  END IF;
  IF ceiling_limit IS NOT NULL AND used+requested>ceiling_limit THEN RETURN NULL; END IF;
  IF included IS NULL THEN RETURN allocation; END IF;

  FOR source IN
    WITH packs AS MATERIALIZED (
      SELECT payment_id,expires_at,remaining,COALESCE((by_period->>period_key)::integer,0) AS covered
      FROM click_top_up_balances
      WHERE workspace_id=workspace_key AND kind=metric_key AND purchased_at<=as_of
        AND expires_at>period_key::timestamptz
    )
    SELECT payment_id,expires_at,remaining FROM packs WHERE expires_at>as_of AND remaining>0
    UNION ALL
    SELECT NULL,period_end_at,GREATEST(0,included-used+COALESCE(sum(covered),0)) FROM packs
    ORDER BY expires_at,payment_id NULLS FIRST
  LOOP
    debit := LEAST(left_to_fund,source.remaining);
    IF debit>0 AND source.payment_id IS NOT NULL THEN
      allocation := allocation || jsonb_build_object(source.payment_id,debit);
    END IF;
    left_to_fund := left_to_fund-debit;
    IF left_to_fund=0 THEN RETURN allocation; END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
