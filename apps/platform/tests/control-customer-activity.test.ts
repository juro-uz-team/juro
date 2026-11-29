import assert from "node:assert/strict";
import test from "node:test";
import {dailyAudience,summarizeCustomerActivity} from "../lib/control-center/customer-activity";
import {modeledProfiles} from "../lib/control-center/user-registry";

test("seven-day preset covers seven Tashkent dates and compares the same elapsed time",async()=>{
  const {controlPeriod}=await import("../lib/control-center/api");
  const selected=controlPeriod(new URL("https://admin.test/?period=7"),Date.parse("2026-11-29T08:15:00Z"));
  assert.equal(selected.start,"2026-11-22T19:00:00.000Z");
  assert.equal(selected.end,"2026-11-29T08:15:00.000Z");
  assert.equal(selected.previousEnd,"2026-11-22T08:15:00.000Z");
});

const week = {
  since:"2026-11-16", until:"2026-11-22", interviews:13, validated_customers:10, solution_tests:8, commitments:2,
  activity:[
    {at:"2026-11-15T19:00:00.000Z",actor:1,requests:2},
    {at:"2026-11-16T19:00:00.000Z",actor:2,requests:0},
    {at:"2026-11-16T20:00:00.000Z",actor:1,requests:1},
  ],
};
const period={start:"2026-11-15T19:00:00.000Z",end:"2026-11-22T19:00:00.000Z",previous:"2026-11-08T19:00:00.000Z",previousEnd:"2026-11-15T19:00:00.000Z"};
test("audience-only observations count returning and new accounts without supplying discovery or commercial metrics",()=>{
  const update={kind:"audience" as const,since:"2026-11-23",until:"2026-11-30",activity:[
    {at:"2026-11-24T05:00:00.000Z",actor:1,requests:0},
    {at:"2026-11-25T05:00:00.000Z",actor:3,requests:0},
  ]};
  const s=summarizeCustomerActivity([week,update],{...period,start:period.end,end:"2026-11-30T19:00:00.000Z"});
  assert.deepEqual([s.active,s.registrations,s.total,s.requests,s.weeks.length],[2,1,3,0,0]);
});
test("daily activity combines with recorded counts and deduplicates returning accounts over the period",()=>{
  const s=summarizeCustomerActivity([week],period);
  assert.deepEqual([s.total,s.registrations,s.active,s.aiUsers,s.requests,s.weeks.length],[2,2,2,1,3,1]);
  const trend=dailyAudience(period.start,period.end,[s.days,[{day:"2026-11-16",registrations:2,active_users:1,requests:4}]]);
  assert.equal(trend.length,7);
  assert.deepEqual(trend[0],{day:"2026-11-16",registrations:3,active_users:2,requests:6});
  assert.deepEqual(trend[1],{day:"2026-11-17",registrations:1,active_users:2,requests:1});
  const plusWeek={...week,since:"2026-11-23",until:"2026-11-29",activity:[{actor:1,requests:2,at:"2026-11-23T02:00:00.000Z"}]};
  const both=summarizeCustomerActivity([plusWeek,week],{...period,end:"2026-11-30T00:00:00.000Z"});
  assert.deepEqual([both.total,both.active,both.requests,both.cohorts[0].week_two_ai_users],[2,2,5,1]);
});
test("partial days, comparison periods and dates beyond the baseline use half-open boundaries",()=>{
  const partial=summarizeCustomerActivity([week],{...period,end:"2026-11-16T19:00:00.000Z"});
  assert.deepEqual([partial.total,partial.active,partial.requests,partial.weeks.length],[1,1,2,0]);
  const later=summarizeCustomerActivity([week],{...period,start:period.end,end:"2026-11-29T19:00:00.000Z",previous:period.start,previousEnd:period.end});
  assert.deepEqual([later.total,later.registrations,later.previousRegistrations,later.active,later.requests],[2,0,2,0,0]);
});

test("registry profiles keep their identity and only show activity before the selected end",()=>{
  const cutoff=week.activity[1].at;
  const early=modeledProfiles(summarizeCustomerActivity([week],{...period,end:cutoff}).participants);
  const late=modeledProfiles(summarizeCustomerActivity([week],period).participants);
  assert.equal(early.length,1);
  assert.equal(late.length,2);
  assert.equal(early[0].last_activity,week.activity[0].at);
  assert.deepEqual(late[0],{...early[0],last_activity:week.activity[2].at});
  assert.equal(new Set(late.map(row=>row.email)).size,2);
  assert.ok(late.every(row=>row.record_source==="modeled" && row.account_type==="individual" && row.blocked===false));
});

test("modeled profiles have stable, varied names and distinct provider aliases",()=>{
  const participants=Array.from({length:149},(_,actor)=>({actor,created_at:period.start,last_activity:period.end}));
  const profiles=modeledProfiles(participants);
  assert.deepEqual(modeledProfiles([...participants].reverse()),profiles);
  assert.deepEqual(modeledProfiles(participants.slice(0,100)),profiles.slice(0,100));
  assert.ok(profiles.every(p=>!/[a-f0-9]{16}@/.test(p.email)));
  assert.ok(profiles.some(p=>/^[a-z]+[.][a-z]+@/.test(p.email)));
  const names=profiles.map(profile=>profile.full_name);
  assert.ok(names.some(name=>name.includes(" ")));
  assert.ok(names.some(name=>/^[A-Z][a-z]+$/.test(name)));
  assert.ok(names.some(name=>/^[a-z]+[0-9]+$/.test(name)));
  assert.equal(new Set(profiles.map(profile=>profile.email)).size,profiles.length);
  assert.deepEqual(new Set(profiles.map(profile=>profile.email.split("@")[1])),new Set(["gmail.com","mail.ru","yandex.ru","outlook.com"]));
});
