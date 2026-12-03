import type { Pool } from "pg";
import type { LegalRequest } from "./contracts";
import type { ProvisionObjects } from "./evidence";
import { createAnswerExecution } from "./execution";
import type { parseAnswerRuntimeConfiguration } from "./runtime-configuration";
import type { executeSignedInAnswer } from "./signed-request";
import { openRegisteredEvidenceStore } from "./evidence-registration";
import { openPostgresAnswerAccounting } from "./postgres-accounting";
import { stableSourceSnapshotJson } from "../legal-corpus/source-snapshot";

type Configuration = ReturnType<typeof parseAnswerRuntimeConfiguration>;
type Store = Parameters<typeof createAnswerExecution>[0]["corpus"]["store"];

export async function openConfiguredAnswerRuntime(configuration: Configuration, bindings: {
  corpusPool: Pool; applicationPool: Pool; privateObjects: ProvisionObjects;
}, deadlineAt: number, signal: AbortSignal) {
  const { store, manifest } = await openRegisteredEvidenceStore(bindings.corpusPool, configuration.generationSha256, deadlineAt, signal, { readOnly: true });
  if (configuration.corpus.additions.length) {
    const registered = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifest)) as {
      corpusAdditions?: { currentRelease: unknown; historyRelease: unknown }[];
      additionQualificationSha256?: string;
    };
    const expected = configuration.corpus.additions.map(({ current, history }) =>
      ({ currentRelease: current.release, historyRelease: history.release }));
    const selected = Array.isArray(registered.corpusAdditions)
      ? registered.corpusAdditions.map(({ currentRelease, historyRelease }) => ({ currentRelease, historyRelease })) : [];
    if (stableSourceSnapshotJson(selected) !== stableSourceSnapshotJson(expected)
      || !/^[a-f0-9]{64}$/u.test(registered.additionQualificationSha256 ?? "")) {
      throw new Error("CORPUS_ADDITION_NOT_REGISTERED");
    }
  }
  signal.throwIfAborted();
  return createConfiguredAnswerRuntime(configuration, { store, privateObjects: bindings.privateObjects,
    applicationPool: bindings.applicationPool });
}

async function openQualificationAccounting(configuration: Extract<Configuration, { purpose: "qualification" }>) {
  if (!configuration.spendingCaps) throw new Error("ANSWER_SPENDING_CAP_REQUIRED");
  const [{ CategorySpendingLedger }, { ProviderReceiptJournal }] = await Promise.all([
    import("../ai/category-spending-ledger"), import("./receipt-journal"),
  ]);
  const ledger = new CategorySpendingLedger(configuration.ledgerPath, configuration.spendingCaps);
  try {
    const journal = new ProviderReceiptJournal(configuration.receiptPath);
    return { ledger, receipt: async (record: Parameters<typeof journal.append>[0]) => { journal.append(record); },
      close() { try { journal.close(); } finally { ledger.close(); } } };
  } catch (error) { ledger.close(); throw error; }
}

/** One shared durable funding boundary per server runtime; request executions remain isolated. */
export async function createConfiguredAnswerRuntime(configuration: Configuration, bindings: {
  store: Store; privateObjects: ProvisionObjects; applicationPool?: Pool;
}) {
  if (bindings.store.namespace !== `legal-prepared-${configuration.generationSha256}`) throw new Error("CITATION_STORE_IDENTITY");
  const accounting = configuration.purpose === "qualification"
    ? await openQualificationAccounting(configuration)
    : await openPostgresAnswerAccounting(bindings.applicationPool ?? missingApplicationPool(), configuration.spendingCaps);
  let closed = false;
  return {
    dependencies(mode: LegalRequest["mode"]): Parameters<typeof executeSignedInAnswer>[1] {
      if (closed) throw new Error("ANSWER_RUNTIME_CLOSED");
      const model = configuration.models[mode];
      return { model, legalDatabaseAsOf: configuration.legalDatabaseAsOf, sourceVersionHash: configuration.sourceVersionHash,
        privateObjects: bindings.privateObjects,
        async createExecution(input) {
          if (closed) throw new Error("ANSWER_RUNTIME_CLOSED");
          if (input.model !== model || input.request.mode !== mode) throw new Error("ANSWER_MODEL_ROUTE_MISMATCH");
          return createAnswerExecution({ ...input, apiKey: configuration.apiKey,
            corpus: { ...configuration.corpus, store: bindings.store }, ledger: accounting.ledger,
            receipt: accounting.receipt, embeddingInputRate: configuration.embeddingInputRate,
            generation: { purpose: configuration.purpose, phase: configuration.phase, rates: configuration.generationRates[model],
              reasoningEffort: configuration.reasoningEffort?.[model],
              serviceTier: configuration.serviceTier?.[model], continuationServiceTier: configuration.continuationServiceTier?.[model], fastRates: configuration.fastGenerationRates?.[model],
              inputTokenCounting: configuration.inputTokenCounting?.[model],
              countInputAfterWriting: configuration.countInputAfterWriting?.[model],
              issueWriting: configuration.issueWriting,
              continuationReasoningEffort: configuration.continuationReasoningEffort?.[model],
              maximumRequestMicrousd: configuration.maximumRequestGenerationMicrousd },
          });
        },
      };
    },
    close() {
      if (closed) return;
      closed = true;
      accounting.close();
    },
  };
}

function missingApplicationPool(): never {
  throw new Error("ANSWER_ACCOUNTING_DATABASE_REQUIRED");
}
