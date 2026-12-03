import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import { openPostgresAnswerAccounting } from "../lib/legal-answer-workflow/postgres-accounting";
import { withPostgresRollback } from "./helpers/postgres-rollback";

test("PostgreSQL retains operating usage and enforces reservation transitions across runtimes", async () => {
  await withPostgresRollback(async (_, client) => {
    await client.query("INSERT INTO app.legal_answer_accounting(singleton) VALUES(true) ON CONFLICT DO NOTHING");
    const pool = { query: client.query.bind(client) } as Pool;
    const first = (await openPostgresAnswerAccounting(pool)).ledger;
    const second = (await openPostgresAnswerAccounting(pool)).ledger;
    await assert.rejects(openPostgresAnswerAccounting(pool, { generation: 1000, embedding: 1000 }), /SPENDING_POLICY_MISMATCH/);

    const input = { category: "generation", phase: "operating" as const, maximumMicrousd: 100, expiresAt: Date.now() + 30_000 };
    await assert.rejects(first.reserve({ ...input, phase: "diagnostic" }), /RESERVATION_INVALID/);
    const charged = await first.reserve(input);
    await second.dispatch(charged);
    await assert.rejects(first.cancel(charged), /RESERVATION_STATE/);
    await assert.rejects(first.dispatch(charged), /RESERVATION_STATE/);
    await second.settle(charged, 120);

    const unknown = await first.reserve({ ...input, category: "embedding" });
    await first.dispatch(unknown);
    await first.settle(unknown, null);
    const cancelled = await first.reserve(input);
    await second.cancel(cancelled);
    await assert.rejects(first.dispatch(cancelled), /RESERVATION_STATE/);

    const read = async (id: string) => (await client.query(`SELECT state,actual_microusd,accounted_microusd
      FROM app.legal_answer_provider_usage WHERE id=$1`, [id])).rows[0];
    assert.deepEqual(await read(charged), { state: "settled", actual_microusd: 120, accounted_microusd: 120 });
    assert.deepEqual(await read(unknown), { state: "unknown", actual_microusd: null, accounted_microusd: 100 });
    assert.deepEqual(await read(cancelled), { state: "cancelled", actual_microusd: 0, accounted_microusd: 0 });
    await second.settle(unknown, 4);
    assert.deepEqual(await read(unknown), { state: "settled", actual_microusd: 4, accounted_microusd: 4 });
  });
});
