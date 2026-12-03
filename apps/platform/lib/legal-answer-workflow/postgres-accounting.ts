import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { AttributedReceipt } from "./execution";
import type { ProviderLedger } from "./provider";
import { encodeProviderReceipt } from "./receipt-record";

type Caps = { generation: number; embedding: number };

async function assertReconciled(db: Pick<Pool, "query">) {
  const result = await db.query(`SELECT 1 FROM app.legal_answer_provider_usage
    WHERE state IN ('unknown', 'overrun') OR (state='dispatched' AND expires_at_ms<=$1) LIMIT 1`, [Date.now()]);
  if (result.rowCount) throw new Error("PROVIDER_USAGE_UNRECONCILED");
}

export async function openPostgresAnswerAccounting(pool: Pool, caps?: Caps) {
  async function requirePolicy(db: Pick<Pool, "query">, lock = false) {
    const result = await db.query<{ matches: boolean }>(`SELECT spending_caps IS NOT DISTINCT FROM $1::jsonb AS matches
      FROM app.legal_answer_accounting${lock ? " FOR UPDATE" : ""}`, [caps ? JSON.stringify(caps) : null]);
    if (!result.rows.length) throw new Error("ANSWER_ACCOUNTING_NOT_INITIALIZED");
    if (!result.rows[0].matches) throw new Error("SPENDING_POLICY_MISMATCH");
  }
  await requirePolicy(pool);

  // A capped reserve and dispatch share a database lock across application processes.
  async function withPolicy<T>(work: (db: Pick<Pool, "query">) => Promise<T>): Promise<T> {
    if (!caps) return work(pool);
    const client: PoolClient = await pool.connect();
    try {
      await client.query("BEGIN");
      await requirePolicy(client, true);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  const ledger = {
    ...(caps ? { assertReconciled: () => assertReconciled(pool) } : {}),
    reserve: input => withPolicy(async db => {
      const { phase, category, maximumMicrousd, expiresAt } = input;
      if (phase !== "operating" || (category !== "generation" && category !== "embedding")
        || !Number.isSafeInteger(maximumMicrousd) || maximumMicrousd <= 0
        || !Number.isFinite(expiresAt) || expiresAt <= Date.now()
        || (caps && expiresAt > Date.now() + 300_000)) throw new Error("OPERATING_RESERVATION_INVALID");
      if (caps) {
        await assertReconciled(db);
        const used = await db.query<{ total: string }>(`SELECT COALESCE(sum(accounted_microusd),0)::text AS total
          FROM app.legal_answer_provider_usage WHERE category=$1`, [category]);
        if (BigInt(used.rows[0].total) + BigInt(maximumMicrousd) > BigInt(caps[category])) {
          throw new Error("PROVIDER_SPENDING_CAP");
        }
      }
      const id = randomUUID();
      await db.query(`INSERT INTO app.legal_answer_provider_usage
        (id,category,maximum_microusd,accounted_microusd,state,expires_at_ms)
        VALUES($1,$2,$3,$3,'reserved',$4)`, [id, category, maximumMicrousd, expiresAt]);
      return id;
    }),
    dispatch: id => withPolicy(async db => {
      if (caps) await assertReconciled(db);
      const result = await db.query(`UPDATE app.legal_answer_provider_usage SET state='dispatched'
        WHERE id=$1 AND state='reserved' AND expires_at_ms>$2`, [id, Date.now()]);
      if (result.rowCount !== 1) throw new Error("OPERATING_RESERVATION_STATE");
    }),
    cancel: id => withPolicy(async db => {
      const result = await db.query(`UPDATE app.legal_answer_provider_usage SET state='cancelled',
        actual_microusd=0,accounted_microusd=0 WHERE id=$1 AND state='reserved'`, [id]);
      if (result.rowCount !== 1) throw new Error("OPERATING_RESERVATION_STATE");
    }),
    async settle(id, charged) {
      if (charged !== null && (!Number.isSafeInteger(charged) || charged < 0)) throw new Error("OPERATING_CHARGE_INVALID");
      const state = await withPolicy(async db => {
        const updated = await db.query<{ state: string }>(`UPDATE app.legal_answer_provider_usage
          SET state=CASE WHEN $2::bigint IS NULL THEN 'unknown' WHEN $3 AND $2>maximum_microusd THEN 'overrun'
            ELSE 'settled' END, actual_microusd=$2, accounted_microusd=COALESCE($2,maximum_microusd)
          WHERE id=$1 AND state IN ('dispatched','unknown') RETURNING state`, [id, charged, Boolean(caps)]);
        if (updated.rowCount) return updated.rows[0].state;
        if (caps && charged !== null && (await db.query(`SELECT 1 FROM app.legal_answer_provider_usage
          WHERE id=$1 AND state='settled' AND actual_microusd=$2`, [id, charged])).rowCount) return "settled";
        throw new Error("OPERATING_RESERVATION_STATE");
      });
      if (state === "overrun") throw new Error("SPENDING_BOUND_EXCEEDED");
    },
  } satisfies ProviderLedger;
  return {
    ledger,
    async receipt(value: AttributedReceipt) {
      const { record, body, sha256 } = encodeProviderReceipt(value);
      await pool.query(`INSERT INTO app.legal_answer_provider_receipts
        (run_id,category,reservation_id,event,body,sha256) VALUES($1,$2,$3,$4,$5,$6)`,
      [record.runId, record.category, record.receipt.reservationId, record.receipt.event, body, sha256]);
    },
    close() { /* The application owns the shared PostgreSQL pool. */ },
  };
}
