import {z} from "zod";

export const renewalConsent="click-monthly-v1";
const singleRenewalConsent="click-renew-once-v1";
export const advanceRenewalConsent="click-advance-once-10m-v1";
export const advanceDelayMs=10*60_000;
export const renewalTerms=(acceptance:boolean,advance=false)=>acceptance
  ? advance ? advanceRenewalConsent : singleRenewalConsent
  : renewalConsent;
export const consentSchema=z.object({
  accepted:z.literal(true),
  terms:z.enum([renewalConsent,singleRenewalConsent,advanceRenewalConsent]),
  plan:z.enum(["starter","advanced","company"]),
  amountMinor:z.number().int().positive(),
}).strict();
