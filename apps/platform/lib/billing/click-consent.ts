import {z} from "zod";

export const renewalConsent="click-monthly-v1";
export const consentSchema=z.object({
  accepted:z.literal(true),
  terms:z.literal(renewalConsent),
  plan:z.enum(["starter","advanced","company"]),
  amountMinor:z.number().int().positive(),
}).strict();
