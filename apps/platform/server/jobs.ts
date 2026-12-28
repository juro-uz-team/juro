import "../lib/runtime/node-globals";
import { setTimeout as pause } from "node:timers/promises";
import { resolve } from "node:path";
import { reclaimObjects } from "../lib/storage/object-reclamation";
import { database, closeRuntimeDatabases } from "../lib/storage/connection";
import { PostgresQueue } from "../lib/storage/queue";
import { getSelfHostedRuntime } from "../lib/runtime/self-hosted";
import { JOB_KINDS, expectedQueueName, handleQueue } from "../worker/platform-jobs";
import { dispatchOutbox } from "../worker/platform-outbox";
import { handleScheduled } from "../worker/platform-scheduled";
import { consumeNativeHealth, nativeHealthEnabled, nativeHealthQueueName } from "../worker/native-dependency-health";
import { runClickJobs } from "../lib/billing/click-schedule";
import { advanceWindowOpen } from "../lib/billing/click-shop";
import { runPracticeJobs } from "../lib/practice/jobs";
import { syncCorpusPublicationFeed } from "../lib/legal/corpus-publication-feed";

const env = getSelfHostedRuntime();
const pool = database().pool;
const names = [...new Set(JOB_KINDS.map(kind => expectedQueueName(kind, env.APP_ENV)))];
if (nativeHealthEnabled(env)) names.push(nativeHealthQueueName(env.APP_ENV));
const queues = [...names, ...names.map(name => `${name}-dlq`)].map(name => new PostgresQueue(pool, name));
let stopping = false;
let lastHousekeeping = 0;
let lastClickRun = 0;
const documentQueue = (name: string) => /-(document-analysis|document-export|ocr-processing|malware-scan)(-dlq)?$/.test(name);
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

while (!stopping) {
  try {
    if (Date.now() - lastClickRun >= (advanceWindowOpen() ? 10_000 : 300_000)) {
      lastClickRun = Date.now();
      try { await runClickJobs(); }
      catch { console.error("CLICK billing jobs failed"); }
    }
    if (Date.now() - lastHousekeeping >= 300_000) {
      lastHousekeeping = Date.now();
      await reclaimObjects(pool, resolve(process.env.OBJECT_STORAGE_PATH ?? "../../.data/objects"), undefined, {wait:false});
      try { await handleScheduled({ cron: "*/5 * * * *", scheduledTime: Date.now(), noRetry() {} }, env); }
      catch (error) { console.error("Scheduled housekeeping failed", error instanceof Error ? error.message : "Unknown error"); }
      try { await runPracticeJobs(); }
      catch { console.error("Practice housekeeping failed"); }
      if (process.env.LEGAL_CORPUS_MAINTENANCE_JOURNAL) {
        try { await syncCorpusPublicationFeed(pool, process.env.LEGAL_CORPUS_MAINTENANCE_JOURNAL); }
        catch (error) { console.error("Corpus publication feed sync failed", error instanceof Error ? error.name : "Unknown error"); }
      }
    }
    await dispatchOutbox(env);
    let processed = false;
    for (const queue of queues) {
      if (stopping) break;
      const claim = await queue.claim();
      if (!claim) continue;
      processed = true;
      if (queue.name.endsWith("-dlq") && (!documentQueue(queue.name) || claim.attempts > 11)) {
        await queue.park(claim);
        continue;
      }
      // Heartbeats fence acknowledgements after a lost lease, including process pauses.
      let leaseLost = false;
      const heartbeat = setInterval(() => {
        void queue.renew(claim).then(renewed => { if (!renewed) leaseLost = true; }).catch(() => { leaseLost = true; });
      }, 30_000);
      let retrySeconds: number | undefined;
      const retry = (options?: { delaySeconds?: number }) => { retrySeconds = options?.delaySeconds ?? 30; };
      const message = { ...claim, ack() { retrySeconds = undefined; }, retry };
      try {
        const batch = { queue: queue.name, metadata: { metrics: await queue.metrics() },
          messages: [message], ackAll: message.ack, retryAll: retry };
        if (!await consumeNativeHealth(batch, env)) await handleQueue(batch, env);
        if (!leaseLost) {
          if (retrySeconds === undefined) await queue.acknowledge(claim);
          else if (claim.attempts >= (documentQueue(queue.name) ? 4 : 6) && !queue.name.endsWith("-dlq")) await queue.deadLetter(claim);
          else await queue.retry(claim, retrySeconds);
        }
      } catch {
        if (!leaseLost) {
          if (claim.attempts >= (documentQueue(queue.name) ? 4 : 6) && !queue.name.endsWith("-dlq")) await queue.deadLetter(claim);
          else await queue.retry(claim, 30);
        }
      } finally { clearInterval(heartbeat); }
    }
    if (!processed) await pause(1000);
  } catch (error) {
    console.error("Job worker iteration failed", error instanceof Error ? error.message : "Unknown error");
    await pause(5000);
  }
}
await closeRuntimeDatabases();
