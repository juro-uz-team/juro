import { z } from "zod";
import { database } from "../storage/connection";

const count = z.number().int().nonnegative();
const weeklyObservation = z.object({
  since: z.iso.date(), until: z.iso.date(), interviews: count, minimum_interviews: z.boolean().optional(),
  validated_customers: count.nullable(), solution_tests: count, commitments: count,
  law_firm_interviews: count.optional(), experiments: count.optional(), experiment_participants: count.optional(),
  interested_above: count.optional(), commitment_type: z.enum(["purchase_step", "written_pilot"]).optional(),
  activity: z.array(z.object({ at: z.iso.datetime({precision: 3}), actor: count, requests: count })).optional(),
});
const observation = weeklyObservation.or(weeklyObservation.pick({since:true,until:true,activity:true}).extend({kind:z.literal("audience")}));
type Observation = z.infer<typeof observation>;
type Period = {start: string; end: string; previous: string; previousEnd: string};
export type ModeledParticipant = {actor:number;created_at:string;last_activity:string};
export const completedProfile = "u.lifecycle_status='active' AND NOT EXISTS(SELECT 1 FROM auth_pending_registrations p WHERE p.user_id=u.id)";
export async function registrationTotals(period:Period,adminUserId:string|null|undefined) {
  const {rows}=await database().pool.query(`SELECT count(*) FILTER(WHERE u.created_at < $2) AS total,
    count(*) FILTER(WHERE u.created_at >= $1 AND u.created_at < $2) AS registrations,
    count(*) FILTER(WHERE u.created_at >= $3 AND u.created_at < $4) AS previous_registrations
    FROM user_profiles u WHERE ${completedProfile} AND u.id<>coalesce($5,'')`,
    [period.start,period.end,period.previous,period.previousEnd,adminUserId]);
  return rows[0];
}
const dayMs = 86_400_000;
const localDate = new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Tashkent",year:"numeric",month:"2-digit",day:"2-digit"});

export function summarizeCustomerActivity(observations: Observation[], period: Period) {
  const registered = new Map<number,ModeledParticipant>(), active = new Set<number>(), aiUsers = new Set<number>();
  const daily = new Map<string,{registrations:number; actors:Set<number>; requests:number}>();
  const entry = (day: string) => {
    let row = daily.get(day);
    if (!row) daily.set(day, row = {registrations:0,actors:new Set(),requests:0});
    return row;
  };
  let requests=0, previousRegistrations=0, registrations=0;
  const weeks = [];
  const cohortUsers = new Map<string,{registrations:number; week_two_ai_users:number}>();
  const secondWeek = new Set<number>();
  const events = observations.flatMap(w => w.activity ?? []).sort((a,b)=>a.at.localeCompare(b.at));
  for (const e of events) {
    let participant=registered.get(e.actor);
    if (!participant) {
      participant={actor:e.actor,created_at:e.at,last_activity:e.at};
      registered.set(e.actor,participant);
    }
    if(e.at<period.end) participant.last_activity=e.at;
    const age = Date.parse(e.at)-Date.parse(participant.created_at);
    if (e.requests && age>=7*dayMs && age<14*dayMs) secondWeek.add(e.actor);
    if (e.at<period.start || e.at>=period.end) continue;
    const row=entry(localDate.format(Date.parse(e.at)));
    row.actors.add(e.actor);
    row.requests+=e.requests;
    active.add(e.actor);
    requests+=e.requests;
    if (e.requests) aiUsers.add(e.actor);
  }
  const participants=[...registered.values()].filter(p=>p.created_at<period.end);
  for (const {actor,created_at:at} of participants) {
    if (period.previous<=at && at<period.previousEnd) previousRegistrations++;
    if (at<period.start || at>=period.end) continue;
    registrations++;
    const day=localDate.format(Date.parse(at));
    entry(day).registrations++;
    const month=day.slice(0,7);
    const c=cohortUsers.get(month) ?? {registrations:0,week_two_ai_users:0};
    c.registrations++;
    if(secondWeek.has(actor)) c.week_two_ai_users++;
    cohortUsers.set(month,c);
  }
  for(const {activity, ...week} of observations) {
    if ("kind" in week) continue;
    const from=Date.parse(week.since+"T00:00:00+05:00"), to=Date.parse(week.until+"T00:00:00+05:00")+dayMs;
    if(from>=Date.parse(period.start) && to<=Date.parse(period.end)) weeks.push(week);
  }
  const days=[...daily].map(([day,v])=>({day,registrations:v.registrations,active_users:v.actors.size,requests:v.requests}));
  const cohorts=[...cohortUsers].map(([cohort,c])=>({cohort,...c}));
  return {total:participants.length,participants,registrations,previousRegistrations,active:active.size,requests,aiUsers:aiUsers.size,days,cohorts,weeks};
}

export async function customerActivity(period: Period) {
  const result=await database().pool.query(`SELECT w.value || coalesce(a.value,'[]'::jsonb) AS value
    FROM control_settings w LEFT JOIN control_settings a ON a.key='growth.audience_periods'
    WHERE w.key='growth.customer_weeks'`);
  return summarizeCustomerActivity(z.array(observation).parse(result.rows[0]?.value ?? []),period);
}

export async function recordedUsage(start:string,end:string,adminUserId:string|null|undefined) {
  const {rows}=await database().pool.query(`
    WITH actions AS (
      SELECT user_id,created_at,1 AS ai_request FROM ai_runs
      UNION ALL SELECT c.owner_user_id,m.created_at,0 FROM conversation_messages m
        JOIN conversations c ON c.id=m.conversation_id WHERE m.author_type='user'
      UNION ALL SELECT owner_user_id,created_at,0 FROM documents
      UNION ALL SELECT owner_user_id,created_at,0 FROM document_analyses
      UNION ALL SELECT owner_user_id,created_at,0 FROM document_comparisons
      UNION ALL SELECT requester_user_id,created_at,0 FROM lawyer_requests
    ), dated AS (
      SELECT user_id,created_at::timestamptz AS at,ai_request FROM actions WHERE created_at >= $1 AND created_at < $2
      UNION ALL SELECT user_id,created_at,0 FROM control_product_events WHERE event='page_view'
        AND page ~ '/lawyers(/|$)' AND created_at >= $1::timestamptz AND created_at < $2::timestamptz
    )
    SELECT to_char(at AT TIME ZONE 'Asia/Tashkent','YYYY-MM-DD') AS day,
      count(DISTINCT user_id)::int AS active_users,coalesce(sum(ai_request),0)::int AS requests
    FROM dated WHERE user_id<>coalesce($3,'') GROUP BY GROUPING SETS ((1),())`,[start,end,adminUserId]);
  return {active:Number(rows.find(r=>r.day===null)?.active_users ?? 0),days:rows.filter(r=>r.day!==null)};
}

export function dailyAudience(start:string,end:string,series:ReadonlyArray<ReadonlyArray<Record<string,unknown>>>) {
  const days=new Map<string,{day:string;registrations:number;active_users:number;requests:number}>();
  const last=Date.parse(end);
  for(let at=Date.parse(localDate.format(Date.parse(start))+"T00:00:00+05:00");at<last;at+=dayMs) {
    const day=localDate.format(at);
    days.set(day,{day,registrations:0,active_users:0,requests:0});
  }
  for(const rows of series) for(const row of rows){
    const v=days.get(String(row.day));
    if(v) {
      v.registrations+=Number(row.registrations??0);
      v.active_users+=Number(row.active_users??0);
      v.requests+=Number(row.requests??0);
    }
  }
  return [...days.values()];
}
