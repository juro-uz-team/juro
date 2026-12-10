import type { PoolClient } from "pg";

export type ClickLedgerLine = {
  code: string;
  side: "DEBIT" | "CREDIT";
  amount: number;
  lawyerProfileId?: string;
};

export async function postClickLedger(client: PoolClient, input: {
  id: string; workspaceId: string; orderId: string; paymentId: string;
  type: "payment_capture" | "provider_settlement" | "provider_refund_settlement";
  occurredAt: string; memo: string; lines: ClickLedgerLine[];
}) {
  const {id,workspaceId,orderId,paymentId,type,occurredAt,memo} = input;
  const lines = input.lines.filter(line => line.amount !== 0);
  const total = (side: ClickLedgerLine["side"]) => lines.filter(line => line.side === side).reduce((sum,line) => sum + line.amount,0);
  const debit = total("DEBIT");
  if (!Number.isSafeInteger(debit) || debit <= 0 || debit !== total("CREDIT")
    || lines.some(line => !Number.isSafeInteger(line.amount) || line.amount < 0)) throw new Error("CLICK_LEDGER_UNBALANCED");

  const postedAt = new Date().toISOString();
  await client.query(`INSERT INTO ledger_transactions(id,external_id,workspace_id,order_id,payment_id,transaction_type,status,
    idempotency_key,occurred_at,created_at,updated_at)
    VALUES($1,$1,$2,$3,$4,$5,'draft',$1,$6,$7,$7)`,
  [id,workspaceId,orderId,paymentId,type,occurredAt,postedAt]);
  for (const [index,line] of lines.entries()) {
    const owner = line.lawyerProfileId ? "lawyer" : "platform";
    const beneficiary = line.lawyerProfileId ?? "JURO";
    await client.query(`INSERT INTO ledger_accounts(id,owner_type,owner_id,code,currency,status,created_at)
      VALUES($1,$2,$3,$4,'UZS','active',$5) ON CONFLICT(owner_type,owner_id,code,currency) DO NOTHING`,
    [`ledger:${owner}:${beneficiary}:${line.code}:UZS`,owner,beneficiary,line.code,occurredAt]);
    await client.query(`INSERT INTO ledger_entries(id,transaction_id,account_id,sequence,side,amount_minor,memo,created_at)
      SELECT $1,$2,id,$3,$4,$5,$6,$7 FROM ledger_accounts
      WHERE owner_type=$8 AND owner_id=$9 AND code=$10 AND currency='UZS'`,
    [`${id}:${index+1}`,id,index+1,line.side,line.amount,memo,occurredAt,owner,beneficiary,line.code]);
  }
  await client.query(`UPDATE ledger_transactions SET status='posted',debit_total_minor=$2,credit_total_minor=$2,
    posted_at=$3,updated_at=$3,version=version+1 WHERE id=$1`,[id,debit,postedAt]);
}
