import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";

const targetBytes = 635 * 1024 * 1024;
const bigBytes = 20 * 1024 * 1024;
const names = ["passages_fts", "passages_own_fts", "annotation_text_fts", "document_names_fts"];

function size(path: string): number {
  return [path, `${path}-wal`].reduce(
    (sum, file) => sum + (existsSync(file) ? statSync(file).size : 0),
    0,
  );
}

function written(): number {
  return Number(/write_bytes:\s*(\d+)/.exec(readFileSync("/proc/self/io", "utf8"))?.[1] ?? 0);
}

function evict(path: string): void {
  const python =
    "import os,sys; f=os.open(sys.argv[1],os.O_RDONLY); os.posix_fadvise(f,0,0,os.POSIX_FADV_DONTNEED); os.close(f)";
  const result = spawnSync("python3", ["-c", python, path], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Cache eviction failed: ${result.stderr}`);
}

function paragraphs(): string[] {
  const beginnings = [
    "mar",
    "har",
    "con",
    "trans",
    "port",
    "ship",
    "dock",
    "ber",
    "fleet",
    "tide",
    "coast",
    "ledger",
    "north",
    "south",
    "trade",
    "water",
  ];
  const middles = [
    "a",
    "e",
    "i",
    "o",
    "u",
    "al",
    "er",
    "in",
    "or",
    "un",
    "ar",
    "en",
    "it",
    "on",
    "ur",
    "is",
  ];
  const endings = [
    "ing",
    "ment",
    "able",
    "al",
    "er",
    "ed",
    "ly",
    "ness",
    "s",
    "tion",
    "age",
    "ent",
    "ate",
    "ive",
    "ory",
    "ise",
  ];
  const chinese = [
    "港口",
    "记录",
    "潮汐",
    "船舶",
    "货物",
    "时间",
    "报告",
    "工作",
    "数量",
    "管理",
    "计划",
    "地区",
    "运输",
    "码头",
    "每年",
    "合同",
  ];
  let state = 7319;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  return Array.from({ length: 4096 }, () =>
    Array.from({ length: 180 }, (_, i) => {
      const n = next();
      return i % 4 === 0
        ? `${chinese[n % chinese.length]}${chinese[(n >>> 8) % chinese.length]}`
        : `${beginnings[n % 16]}${middles[(n >>> 8) % 16]}${endings[(n >>> 16) % 16]}`;
    }).join(" "),
  );
}

test("measure index work on a large Library", async ({ browserName }, info) => {
  test.skip(
    process.platform !== "linux",
    "The cold-cache and write counters use Linux facilities.",
  );
  test.setTimeout(60 * 60_000);
  const path = info.outputPath("library.db");
  let db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON");
  db.exec(
    "CREATE TABLE documents(id INTEGER PRIMARY KEY, text TEXT); CREATE TABLE parts(rowid INTEGER PRIMARY KEY, document_id INTEGER); CREATE INDEX parts_by_document ON parts(document_id)",
  );
  for (const name of names) {
    db.exec(
      `CREATE VIRTUAL TABLE ${name} USING fts5(text${name === "document_names_fts" ? "" : ", content='', contentless_delete=1"})`,
    );
  }
  const insertDocument = db.prepare("INSERT INTO documents VALUES (?, ?)");
  const insertPart = db.prepare("INSERT INTO parts VALUES (?, ?)");
  const inserts = names.map((name) => db.prepare(`INSERT INTO ${name}(rowid,text) VALUES (?,?)`));
  const patterns = paragraphs();
  const weights = [0.25, 0.5, 0.75, 1, 1, 1.25, 1.5, 1.75];
  const average = (targetBytes - bigBytes) / 1999;
  let sequence = 0;
  let totalBytes = 0;
  const importedAt = performance.now();
  for (let document = 1; document <= 2000; document++) {
    const expected =
      document === 2000
        ? bigBytes
        : Math.round(average * (weights[(document - 1) % weights.length] ?? 1));
    const text: string[] = [];
    let bytes = 0;
    while (bytes < expected) {
      const value = `${patterns[(document * 149 + text.length * 73) % patterns.length]} ${document === 1 && text.length === 0 ? "erasemarker" : document === 1999 && text.length === 0 ? "keepmarker" : ""}`;
      text.push(value);
      bytes += Buffer.byteLength(value);
    }
    totalBytes += bytes;
    db.exec("BEGIN");
    insertDocument.run(document, text.join("\n"));
    for (const part of text) {
      sequence++;
      insertPart.run(sequence, document);
      inserts[0]?.run(sequence, part);
      inserts[1]?.run(sequence, part);
    }
    inserts[2]?.run(document, `note document${document}`);
    inserts[3]?.run(document, `report document${document}`);
    db.exec("COMMIT");
  }
  const importMs = performance.now() - importedAt;
  const beforeDelete = size(path);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  evict(path);
  const opened = performance.now();
  db = new DatabaseSync(path);
  db.exec("PRAGMA secure_delete=ON");
  const openColdMs = performance.now() - opened;
  const ids = db.prepare("SELECT rowid FROM parts WHERE document_id <= 200").all();
  const deletePart = names
    .slice(0, 2)
    .map((name) => db.prepare(`DELETE FROM ${name} WHERE rowid = ?`));
  const deleteOther = names
    .slice(2)
    .map((name) => db.prepare(`DELETE FROM ${name} WHERE rowid = ?`));
  const deleteStarted = performance.now();
  db.exec("BEGIN");
  for (const row of ids) for (const statement of deletePart) statement.run(Number(row.rowid));
  for (let id = 1; id <= 200; id++) for (const statement of deleteOther) statement.run(id);
  db.exec(
    "DELETE FROM documents WHERE id <= 200; DELETE FROM parts WHERE document_id <= 200; COMMIT",
  );
  const delete200Ms = performance.now() - deleteStarted;
  const rereadIds = db.prepare("SELECT rowid FROM parts WHERE document_id = 2000").all();
  const rereadStart = performance.now();
  db.exec("BEGIN");
  for (const row of rereadIds) for (const statement of deletePart) statement.run(Number(row.rowid));
  db.exec("COMMIT");
  const rereadDelete20MbMs = performance.now() - rereadStart;
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  evict(path);
  db = new DatabaseSync(path);
  db.exec("PRAGMA secure_delete=ON");
  const before = size(path);
  const writesBefore = written();
  const started = performance.now();
  let longest = 0;
  let peak = before;
  let calls = 0;
  let coldFirst = 0;
  let mergeWorkMs = 0;
  for (const name of names) {
    const command = db.prepare(`INSERT INTO ${name}(${name}, rank) VALUES ('merge', ?)`);
    let step = -32;
    for (;;) {
      const changeBefore = Number(db.prepare("SELECT total_changes() AS n").get()?.n);
      const at = performance.now();
      command.run(step);
      const elapsed = performance.now() - at;
      mergeWorkMs += elapsed;
      if (calls === 0) coldFirst = elapsed;
      longest = Math.max(longest, elapsed);
      peak = Math.max(peak, size(path));
      calls++;
      expect(
        db
          .prepare("SELECT count(*) AS n FROM passages_fts WHERE passages_fts MATCH 'keepmarker'")
          .get()?.n,
      ).toBe(1);
      expect(
        db
          .prepare("SELECT count(*) AS n FROM passages_fts WHERE passages_fts MATCH 'erasemarker'")
          .get()?.n,
      ).toBe(0);
      const changed = Number(db.prepare("SELECT total_changes() AS n").get()?.n) - changeBefore;
      if (changed < 2) break;
      step = 32;
      if (calls > 100000) throw new Error("The merge did not finish.");
    }
  }
  const totalMs = performance.now() - started;
  const writeBytes = written() - writesBefore;
  const remains =
    Number(
      db
        .prepare("SELECT count(*) AS n FROM passages_fts_data WHERE instr(block, ?) > 0")
        .get(Buffer.from("erasemarker"))?.n,
    ) > 0;
  expect(remains).toBe(false);
  db.close();
  const result = {
    browserName,
    documents: 2000,
    textBytes: totalBytes,
    parts: sequence,
    beforeDelete,
    importMs,
    openColdMs,
    delete200Ms,
    rereadDelete20MbMs,
    calls,
    coldFirst,
    longest,
    mergeWorkMs,
    totalMs,
    writeBytes,
    before,
    peak,
    after: size(path),
    remains,
    cold: "posix_fadvise DONTNEED (advisory)",
  };
  console.log(JSON.stringify(result));
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    if (existsSync(file)) unlinkSync(file);
  }
  await info.attach("index-measurements", {
    body: Buffer.from(JSON.stringify(result, null, 2)),
    contentType: "application/json",
  });
});
