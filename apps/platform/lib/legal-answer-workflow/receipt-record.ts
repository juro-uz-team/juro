import { createHash } from "node:crypto";
import { z } from "zod";
import type { AttributedReceipt } from "./execution";
import { providerErrorSchema } from "./provider-http";

const identifier = z.string().min(1).max(240);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const common = {
  event: z.enum(["reserved", "received", "usage", "settled", "failed"]), reservationId: identifier,
  requestSha256: z.string().regex(/^[a-f0-9]{64}$/u), at: z.iso.datetime(), maximumMicrousd: count,
  providerRequestId: identifier.optional(), inputTokens: count.optional(), chargedMicrousd: count.optional(),
  errorCode: z.string().regex(/^[A-Z][A-Z_]{0,119}$/u).optional(),
  httpStatus: z.number().int().min(100).max(599).optional(), providerError: providerErrorSchema.optional(),
};
const recordSchema = z.discriminatedUnion("category", [
  z.object({ runId: identifier, category: z.literal("generation"), receipt: z.object({ ...common,
    model: z.string().min(1).max(80), stage: z.enum(["interpret", "select", "assess", "write"]), responseId: identifier.optional(),
    outputTokens: count.optional(), reasoningTokens: count.optional(), cachedInputTokens: count.optional(), cacheWrite30mTokens: count.optional(), cacheWrite12hTokens: count.optional(),
    countedInputTokens: count.optional(),
    rates: z.object({ input: count, cachedInput: count, output: count }).strict(),
    requestedServiceTier: z.enum(["default", "fast"]).optional(), serviceTier: z.enum(["default", "fast"]).optional(),
  }).strict() }).strict(),
  z.object({ runId: identifier, category: z.literal("embedding"), receipt: z.object({ ...common,
    model: z.literal("text-embedding-3-large"), dimensions: z.union([z.literal(1536), z.literal(3072)]), inputRate: count,
  }).strict() }).strict(),
]);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export function encodeProviderReceipt(value: AttributedReceipt) {
  const parsed = recordSchema.safeParse(value);
  if (!parsed.success) throw new Error("RECEIPT_METADATA_INVALID");
  const record = parsed.data;
  const body = JSON.stringify(record);
  return { record, body, sha256: digest(body) };
}

export function decodeProviderReceipt(body: unknown, sha256: unknown): AttributedReceipt {
  if (typeof body !== "string" || digest(body) !== sha256) throw new Error("RECEIPT_JOURNAL_INTEGRITY");
  return recordSchema.parse(JSON.parse(body));
}

export function validateReceiptRunId(runId: string) {
  return identifier.parse(runId);
}
