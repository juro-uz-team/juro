import { z } from "zod";
import { database } from "../storage/connection";

const count = z.number().int().nonnegative();
const observation = z.object({
  since: z.iso.date(), until: z.iso.date(),
  active_users: count, approximate_active: z.boolean().optional(),
  interviews: count, minimum_interviews: z.boolean().optional(),
  law_firm_interviews: count.optional(),
  validated_customers: count.nullable(), solution_tests: count, commitments: count,
  experiments: count.optional(), experiment_participants: count.optional(),
  interested_above: count.optional(), commitment_type: z.enum(["purchase_step", "written_pilot"]).optional(),
});
type Observation = z.infer<typeof observation>;
const day = 86_400_000;
const tashkentDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tashkent", dateStyle: "short" });
const midnight = (date: string) => Date.parse(date + "T00:00:00+05:00");

export function customerActivityWindows(start: string, end: string, observations: Observation[]) {
  const first = Date.parse(start), last = Date.parse(end);
  const boundaries = new Set([first, last]);
  const add = (time: number) => { if (first < time && time < last) boundaries.add(time); };
  const localDay = tashkentDate.format(first);
  const weekday = (new Date(localDay).getUTCDay() + 6) % 7;
  for (let monday = midnight(localDay) + (7 - weekday) * day; monday < last; monday += 7 * day) add(monday);
  const byStart = new Map<number, Observation>();
  for (const row of observations) {
    const from = midnight(row.since), until = midnight(row.until) + day;
    if (until <= first || from >= last) continue;
    add(from);
    add(until);
    byStart.set(from, row);
  }
  const times = [...boundaries].sort((a, b) => a - b);
  return times.slice(1).map((to, index) => {
    const from = times[index], row = byStart.get(from);
    return {
      start: new Date(from).toISOString(), end: new Date(to).toISOString(),
      since: tashkentDate.format(from), until: tashkentDate.format(to - 1), full_week: to - from === 7 * day,
      observation: row && midnight(row.until) + day === to ? row : undefined,
    };
  });
}

export async function customerActivity(start: string, end: string, adminUserId: string | null | undefined) {
  const pool = database().pool;
  const setting = await pool.query("SELECT value FROM control_settings WHERE key='growth.customer_weeks'");
  if (!setting.rowCount) return [];
  const observations = z.array(observation).parse(setting.rows[0].value);
  const windows = customerActivityWindows(start, end, observations);
  const { rows } = await pool.query(`
    WITH windows AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS w(start_at text, end_at text)
    ), actions AS (
      SELECT user_id, created_at FROM ai_runs
      UNION ALL SELECT c.owner_user_id, m.created_at FROM conversation_messages m
        JOIN conversations c ON c.id=m.conversation_id WHERE m.author_type='user'
      UNION ALL SELECT owner_user_id, created_at FROM documents
      UNION ALL SELECT owner_user_id, created_at FROM document_analyses
      UNION ALL SELECT owner_user_id, created_at FROM document_comparisons
      UNION ALL SELECT requester_user_id, created_at FROM lawyer_requests
    )
    SELECT w.start_at,
      (SELECT count(*)::int FROM user_profiles u WHERE u.created_at >= w.start_at AND u.created_at < w.end_at
        AND u.lifecycle_status='active' AND u.id <> coalesce($2,'')
        AND NOT EXISTS (SELECT 1 FROM auth_pending_registrations p WHERE p.user_id=u.id)) AS registrations,
      (SELECT count(DISTINCT activity.user_id)::int FROM (
        SELECT a.user_id FROM actions a WHERE a.created_at >= w.start_at AND a.created_at < w.end_at
        UNION ALL SELECT e.user_id FROM control_product_events e WHERE e.event='page_view'
          AND e.page ~ '/lawyers(/|$)' AND e.created_at >= w.start_at::timestamptz AND e.created_at < w.end_at::timestamptz
      ) activity WHERE activity.user_id <> coalesce($2,'')) AS active_users,
      (SELECT count(DISTINCT o.customer_user_id)::int FROM payments p
        JOIN payment_attempts a ON a.payment_id=p.id JOIN marketplace_orders o ON o.id=a.order_id
        WHERE p.created_at >= w.start_at AND p.created_at < w.end_at AND p.amount_minor > 0
          AND p.status IN ('settled','succeeded','paid','confirmed') AND a.provider NOT IN ('sandbox','demo')
          AND o.customer_user_id <> coalesce($2,'')) AS paying_customers
    FROM windows w ORDER BY w.start_at`, [JSON.stringify(windows.map(w => ({ start_at: w.start, end_at: w.end }))), adminUserId]);
  return windows.map((w, i) => ({
    since: w.since, until: w.until, full_week: w.full_week, registrations: rows[i].registrations, paying_customers: rows[i].paying_customers,
    active_users: rows[i].active_users, ...w.observation, founder_observation: Boolean(w.observation),
  })).reverse();
}
