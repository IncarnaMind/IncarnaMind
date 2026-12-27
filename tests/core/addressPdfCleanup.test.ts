import { readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { type Database, openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess } from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";

const fault = vi.hoisted(() => ({
  enabled: false,
  relocated: false,
  armed: false,
  fired: false,
  refuseOwnership: false,
  ownershipRefused: false,
}));

vi.mock("../../src/core/storage", async (original) => {
  const storage = await original<typeof import("../../src/core/storage")>();
  return {
    ...storage,
    openDatabase(path: string): Database {
      const db = storage.openDatabase(path);
      let depth = 0;
      return {
        ...db,
        run(sql, values = []) {
          db.run(sql, values);
          if (fault.enabled && sql.includes("UPDATE documents SET path = ?")) {
            fault.relocated = true;
          }
        },
        transaction<T>(run: () => T): T {
          depth++;
          try {
            const result = db.transaction(run);
            if (depth === 1 && fault.relocated) {
              fault.relocated = false;
              fault.armed = true;
            }
            return result;
          } finally {
            depth--;
          }
        },
        get<Row>(sql: string, values: readonly import("../../src/core/storage").SqlValue[] = []) {
          if (fault.armed) {
            fault.armed = false;
            fault.fired = true;
            throw new Error("The database refused a later read");
          }
          return db.get<Row>(sql, values);
        },
        all<Row>(sql: string, values: readonly import("../../src/core/storage").SqlValue[] = []) {
          if (fault.refuseOwnership && sql.includes("FROM sqlite_schema t")) {
            fault.refuseOwnership = false;
            fault.ownershipRefused = true;
            throw new Error("The ownership read was refused");
          }
          return db.all<Row>(sql, values);
        },
      };
    },
  };
});

async function pdfAddress(bytes: Uint8Array) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/pdf" });
    response.end(bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/copy.pdf`;
}

async function relocatedDocument(refuseOwnership: boolean, throughLink: boolean) {
  const bytes = buildPdf([{ lines: ["The harbour has 48 volunteers."] }]);
  const address = await pdfAddress(bytes);
  const data = await createTempDataFolder();
  const alias = throughLink ? join(await createTempDataFolder(), "Library") : data;
  if (throughLink) await symlink(data, alias, "dir");
  const source = join(await createTempDataFolder(), "original.pdf");
  await writeFile(source, bytes);
  const core = startCore(alias, { webPages: { fetch } });
  try {
    const [document] = await addAndProcess(core, [source]);
    if (!document) throw new Error("Document was not added");
    await rm(source);
    fault.fired = false;
    fault.ownershipRefused = false;
    fault.refuseOwnership = refuseOwnership;
    fault.enabled = true;
    await expect(core.saveWebPage({ address })).rejects.toThrow(
      "The database refused a later read",
    );
    fault.enabled = false;
    expect(fault.fired).toBe(true);
    expect(fault.ownershipRefused).toBe(refuseOwnership);
    const kept = (await core.listDocuments()).find((each) => each.id === document.id);
    expect(kept?.path).toBe(await realpath(join(data, "Sources", "copy.pdf")));
    expect(await readFile(kept?.path ?? "")).toEqual(Buffer.from(bytes));
  } finally {
    fault.enabled = false;
    fault.armed = false;
    fault.relocated = false;
    fault.refuseOwnership = false;
    await core.close();
  }
}

test.each([false, true])(
  "a relocated Document keeps its PDF after a later failure (ownership read refused: %s)",
  (refuseOwnership) => relocatedDocument(refuseOwnership, false),
  60_000,
);

test.skipIf(process.platform === "win32")(
  "a relocated Document keeps its PDF when the data folder is a symbolic link",
  () => relocatedDocument(false, true),
  60_000,
);

test.each([
  "unclaimed",
  "another record",
  "a relative record",
  "a record listing the path",
  "an unreadable path list",
  "ownership unavailable",
  "recently deleted Document",
])(
  "a failed add only removes its downloaded copy when it is %s",
  async (owner) => {
    const bytes = buildPdf([{ lines: ["The harbour has 48 volunteers."] }]);
    const address = await pdfAddress(bytes);
    const data = await createTempDataFolder();
    const core = startCore(data, { webPages: { fetch } });
    const path = join(data, "Sources", "copy.pdf");
    let deletedId: string | null = null;
    try {
      if (owner === "recently deleted Document") {
        const source = join(await createTempDataFolder(), "copy.pdf");
        await writeFile(source, bytes);
        const [document] = await addAndProcess(core, [source]);
        if (!document) throw new Error("Document was not added");
        deletedId = document.id;
        const db = openDatabase(join(data, DATABASE_FILE));
        db.run("UPDATE documents SET path = ? WHERE id = ?", [path, document.id]);
        db.close();
        await core.deleteDocument(document.id);
      }
      const db = openDatabase(join(data, DATABASE_FILE));
      if (owner === "another record") {
        db.run(
          `INSERT INTO agent_files (id, title, kind, path, pairing_id, agent, created_at, updated_at)
           VALUES ('file', 'PDF', 'pdf', ?, 'pairing', 'Program', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
          [path],
        );
      }
      if (owner === "a relative record") {
        db.run(
          `INSERT INTO deck_kept (id, document_id, file, content_hash, size, created_at, updated_at)
           VALUES ('kept', 'document', 'Sources/copy.pdf', 'hash', 1,
             '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
        );
      }
      if (owner === "a record listing the path" || owner === "an unreadable path list") {
        db.run(
          `INSERT INTO agent_pairings (id, name, created_paths, created_at, updated_at)
           VALUES ('pairing', 'Program', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
          [owner === "an unreadable path list" ? "not valid JSON" : JSON.stringify([path])],
        );
      }
      db.exec(`CREATE TRIGGER refuse_source BEFORE INSERT ON found_sources
        BEGIN SELECT RAISE(FAIL, 'disk full'); END`);
      db.close();
      if (owner === "ownership unavailable") {
        fault.ownershipRefused = false;
        fault.refuseOwnership = true;
      }
      await expect(core.saveWebPage({ address })).rejects.toThrow("disk full");
      if (owner === "unclaimed") expect(await readdir(join(data, "Sources"))).toEqual([]);
      else expect(await readFile(path)).toEqual(Buffer.from(bytes));
      if (owner === "ownership unavailable") expect(fault.ownershipRefused).toBe(true);
      if (deletedId) {
        await core.restore([{ kind: "document", id: deletedId }]);
        expect(
          (await core.listDocuments()).find((document) => document.id === deletedId)?.path,
        ).toBe(path);
      }
    } finally {
      fault.refuseOwnership = false;
      await core.close();
    }
  },
  60_000,
);
