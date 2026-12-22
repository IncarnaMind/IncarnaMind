import { join } from "node:path";
import { type Core, DATABASE_FILE } from "../../src/core";
import { createDocuments } from "../../src/core/documents";
import { statIdentity } from "../../src/core/documents/files";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import type { UnitsReadPace } from "../../src/core/documents/unitsInPages";
import type { SearchEmbedder } from "../../src/core/embedding/active";
import { createFolders } from "../../src/core/folders";
import { type Database, openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "./core";
import { createSourceFolder } from "./documents";

function inertEmbedder(): SearchEmbedder {
  return {
    enabled: () => false,
    id: "inert",
    batchSize: 1,
    isReady: () => false,
    ensure: () => {},
    load: async () => false,
    embedPassages: async () => [],
    embedQuery: async () => new Float32Array(),
    notReadyError: () => new Error("Inert embedder"),
    onReady: () => {},
    onSwitch: () => {},
  };
}

/** The Library's Documents as the core reads them for a copy, over the database `core` left. */
function readerOf(db: Database, dataDir: string) {
  const now = () => new Date().toISOString();
  const documents = createDocuments({
    db,
    dataDir,
    now,
    model: inertEmbedder(),
    folders: createFolders(db, now),
    emitStatus: () => {},
    emitMoved: () => {},
    emitVaultsChanged: () => {},
    emitRemoved: () => {},
    foldersChanged: () => {},
    linkedFoldersChanged: () => {},
    readingSpeed: { read: () => null, write: () => {} },
    linkedFolders: {
      watch: () => ({ close: () => {} }),
      stat: statIdentity,
      retryMs: 60_000,
      detectDataless: false,
    },
    readsTimedByWriter: () => false,
  });
  // As the conversation's files take them (createCoreConversationFilesHooks).
  const source = {
    readUnits: (id: string) => documents.readUnits(id).units,
    readUnitsInPages: documents.readUnitsInPages,
    speakersOf: (id: string) => documents.speakersOf(id) ?? null,
    readFallbackPassages: (id: string) => documents.passagesCovering(id, null, null),
  };
  return { documents, source, close: () => documents.close() };
}

export async function libraryOf(
  build: (core: Core, sourceDir: string, dataDir: string) => Promise<string[]>,
) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  const ids = await build(core, await createSourceFolder(), dataDir);
  core.close();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  // Rows `buildSyntheticLibrary` wrote carry no reader version: opened again, the Library would
  // read their small files again, in place of the text the test gave them.
  db.run("UPDATE documents SET processing_version = ? WHERE processing_version < ?", [
    PROCESSING_VERSION,
    PROCESSING_VERSION,
  ]);
  const reader = readerOf(db, dataDir);
  return {
    db,
    ids,
    ...reader,
    close: () => {
      reader.close();
      db.close();
    },
  };
}

/** Yields as the write's slicer does, letting `onYield` act between two parts. */
export function paceOf(
  partBytes: number | undefined,
  onYield?: (count: number) => void,
): UnitsReadPace & {
  yields: number;
} {
  const pace = {
    yields: 0,
    partBytes,
    yieldNow: async () => {
      pace.yields += 1;
      onYield?.(pace.yields);
    },
  };
  return pace;
}

/** The Document's pages as one Unit, as a long text file is kept. */
export function oneUnit(db: Database, id: string): void {
  const rows = db.all<{ text: string }>(
    "SELECT text FROM document_pages WHERE document_id = ? AND deleted_at IS NULL ORDER BY page",
    [id],
  );
  db.transaction(() => {
    db.run("DELETE FROM document_pages WHERE document_id = ? AND page > 1", [id]);
    db.run("UPDATE document_pages SET text = ? WHERE document_id = ?", [
      rows.map((row) => row.text).join(""),
      id,
    ]);
  });
}
