import {z} from "zod";

export const renewalConsent="click-monthly-v1";
const singleRenewalConsent="click-renew-once-v1";
export const renewalTerms=(acceptance:boolean)=>acceptance?singleRenewalConsent:renewalConsent;
export const consentSchema=z.object({
  accepted:z.literal(true),
  terms:z.enum([renewalConsent,singleRenewalConsent]),
  plan:z.enum(["starter","advanced","company"]),
  amountMinor:z.number().int().positive(),
}).strict();
