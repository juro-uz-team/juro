import { DatabaseSync } from "node:sqlite";
import type { AttributedReceipt } from "./execution";
import { decodeProviderReceipt, encodeProviderReceipt, validateReceiptRunId } from "./receipt-record";

const applicationId = 0x4a554a52;

/** Durable financial metadata only. This journal cannot open a spending ledger or application database. */
export class ProviderReceiptJournal {
  private readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    try {
      this.db.exec("PRAGMA busy_timeout=5000");
      this.db.exec("BEGIN IMMEDIATE");
      const identity = this.db.prepare("PRAGMA application_id").get()?.application_id;
      const tables = this.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()?.n;
      if (identity !== applicationId && (identity !== 0 || tables !== 0)) throw new Error("RECEIPT_JOURNAL_IDENTITY");
      this.db.exec(`PRAGMA application_id=${applicationId}`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS provider_receipts (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,run_id TEXT NOT NULL,category TEXT NOT NULL,
        reservation_id TEXT NOT NULL,event TEXT NOT NULL,body TEXT NOT NULL,sha256 TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS provider_receipts_run ON provider_receipts(run_id,sequence);
        CREATE TRIGGER IF NOT EXISTS provider_receipts_no_update BEFORE UPDATE ON provider_receipts
          BEGIN SELECT RAISE(ABORT,'RECEIPT_IMMUTABLE'); END;
        CREATE TRIGGER IF NOT EXISTS provider_receipts_no_delete BEFORE DELETE ON provider_receipts
          BEGIN SELECT RAISE(ABORT,'RECEIPT_IMMUTABLE'); END;`);
      this.db.exec("COMMIT");
      this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* No active transaction. */ }
      this.db.close();
      throw error;
    }
  }
  append(value: AttributedReceipt): void {
    const { record, body, sha256 } = encodeProviderReceipt(value);
    this.db.prepare(`INSERT INTO provider_receipts(run_id,category,reservation_id,event,body,sha256) VALUES(?,?,?,?,?,?)`)
      .run(record.runId, record.category, record.receipt.reservationId, record.receipt.event, body, sha256);
  }
  records(runId: string): AttributedReceipt[] {
    const rows = this.db.prepare("SELECT body,sha256 FROM provider_receipts WHERE run_id=? ORDER BY sequence")
      .all(validateReceiptRunId(runId));
    return rows.map(row => decodeProviderReceipt(row.body, row.sha256));
  }
  close() { this.db.close(); }
}
