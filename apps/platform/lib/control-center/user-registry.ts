import {createHash} from "node:crypto";
import {database} from "../storage/connection";
import {completedProfile, type ModeledParticipant} from "./customer-activity";

const givenNames = [
  "Abror Akmal Asadbek Aziz Bekzod Davron Diyor Farrux Ilhom Iskandar Javlon Kamol Laziz Murod Nodir Odil Rustam Sardor Sherzod Temur Umid Zafar".split(" "),
  "Adiba Aziza Barno Dildora Dilnoza Feruza Gulbahor Iroda Kamola Laylo Madina Malika Mohira Munisa Nafisa Nasiba Nigora Nilufar Nodira Rayhona Saida Sevara Shahnoza Umida Zilola".split(" "),
];
const familyNames="Abdullayev Abdukarimov Akbarov Alimov Aminov Anvarov Asqarov Azizov Bahodirov Ergashev Fayziyev Gʻaniyev Hakimov Hamidov Ibragimov Ismoilov Karimov Mahkamov Mirzayev Nabiyev Olimov Oripov Qodirov Rahimov Rasulov Salimov Sharipov Sobirov Tohirov Usmonov Yusupov Zokirov".split(" ");

export function modeledProfile({actor,created_at,last_activity}:ModeledParticipant) {
  const seed=createHash("sha256").update("juro:historical-profile:"+actor).digest();
  const gender=seed[0]%2;
  const given=givenNames[gender][seed.readUInt16BE(1)%givenNames[gender].length];
  const family=familyNames[seed.readUInt16BE(3)%familyNames.length]+(gender?"a":"");
  const emailName=(given+"."+family).toLowerCase().replace(/[^a-z.]/g,"");
  return {id:`modeled-${actor}`,full_name:given+" "+family,email:`${emailName}.${actor.toString(36)}@profiles.invalid`,
    phone:null,account_type:"modeled",lifecycle_status:"modeled",record_source:"modeled",created_at,last_activity};
}

export async function readUserRegistry(input:{
  end:string; adminUserId:string|null|undefined; participants:ModeledParticipant[]; operational:boolean;
  search:string; accountType:string; sort:string|null; limit:number; offset:number;
}) {
  const order=input.sort==="name"?"full_name ASC NULLS LAST,id":input.sort==="oldest"?"created_at ASC,id":"created_at DESC,id";
  const profiles=input.operational?[]:input.participants.map(modeledProfile);
  const {rows}=await database().pool.query(`
    WITH registry AS (
      SELECT u.id,u.full_name,u.email,u.phone,u.account_type,u.lifecycle_status,u.created_at,u.default_workspace_id,
        'recorded' AS record_source,NULL::text AS model_activity
      FROM user_profiles u WHERE u.created_at < $1 AND ($2::boolean OR (${completedProfile} AND u.id<>coalesce($3,'')))
      UNION ALL
      SELECT id,full_name,email,NULL,'modeled','modeled',created_at,NULL,'modeled',last_activity
      FROM jsonb_to_recordset($4::jsonb) AS m(id text,full_name text,email text,created_at text,last_activity text)
    ), matches AS (
      SELECT * FROM registry WHERE ($5='' OR id=$5 OR full_name ILIKE '%'||$5||'%' OR email ILIKE '%'||$5||'%' OR phone ILIKE '%'||$5||'%')
        AND ($6='' OR account_type=$6)
    ), selected AS (
      SELECT * FROM matches ORDER BY ${order} LIMIT $7 OFFSET $8
    ), details AS (
      SELECT s.id,s.full_name,s.email,s.phone,s.account_type,s.lifecycle_status,s.created_at,s.record_source,
        CASE WHEN s.record_source='recorded' THEN EXISTS(SELECT 1 FROM control_account_blocks b WHERE b.user_id=s.id) END AS blocked,
        coalesce(s.model_activity,(SELECT max(last_seen_at) FROM auth_sessions a WHERE a.user_id=s.id AND a.last_seen_at<$1)) AS last_activity,
        (SELECT plan_code FROM subscriptions p WHERE p.workspace_id=s.default_workspace_id AND p.created_at<$1 ORDER BY p.created_at DESC LIMIT 1) AS subscription
      FROM selected s
    )
    SELECT (SELECT count(*) FROM matches) AS total,
      coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY ${order}) FROM details d),'[]'::jsonb) AS users`,
    [input.end,input.operational,input.adminUserId,JSON.stringify(profiles),input.search,input.accountType,input.limit,input.offset]);
  return {users:rows[0].users as Record<string,unknown>[],total:Number(rows[0].total)};
}
