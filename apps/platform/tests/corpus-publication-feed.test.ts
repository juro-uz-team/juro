import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { Pool } from "pg";
import { syncCorpusPublicationFeed } from "../lib/legal/corpus-publication-feed";

test("catalogue reordering stays out of the publication feed and catch-up total", async t => {
  const dir = mkdtempSync(join(tmpdir(), "juro-feed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "journal.sqlite");
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TABLE baseline(pin); INSERT INTO baseline VALUES ('${"a".repeat(64)}');
      CREATE TABLE catchup_handoff(id,activated); INSERT INTO catchup_handoff VALUES (1,30);
      CREATE TABLE runs(day,completed,catchup); INSERT INTO runs VALUES ('day',20,1);
      CREATE TABLE updates(day,id,source,url,title,language,kind,observed,work);
      CREATE TABLE hidden_updates(id); INSERT INTO hidden_updates VALUES ('${"b".repeat(64)}');
      INSERT INTO updates VALUES ('day','${"c".repeat(64)}','10','https://lex.uz/docs/10','Act','en','edition',10,NULL),
        ('day','${"b".repeat(64)}','10','https://lex.uz/docs/10','Act','en','metadata_changed',11,NULL);`);
  } finally {
    db.close();
  }
  const saved: unknown[] = [];
  const totals: unknown[] = [];
  const pool = { connect: async () => ({
    release() {},
    async query(sql: string, args: unknown[]) {
      if (sql.includes("INSERT INTO app.corpus_publication_updates")) saved.push(args[0]);
      if (sql.includes("INSERT INTO app.notifications")) totals.push(args[1]);
      return { rows: [{ locked: true }] };
    },
  }) } as unknown as Pool;
  await syncCorpusPublicationFeed(pool, path);
  assert.deepEqual(saved, ["c".repeat(64)]);
  assert.deepEqual(totals, ["1"]);
});
