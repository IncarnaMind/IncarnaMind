/** What the tests of a Word file's Citations share: a Library, Notes that cite it, and the file's parts rewritten. */
import { deflateRawSync } from "node:zlib";
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";
import {
  CITATION_NODE,
  type CitationAttributes,
  type Core,
  type Logger,
  MIND_SETTINGS_FIELD,
} from "../../src/core";
import { writeZip } from "../../src/core/documents/formats/zip";
import { setCitationStyle } from "../../src/shared/mindCitationStyle";
import { createTempDataFolder, manualClock, queryDatabase, startCore } from "./core";
import { addAndProcess, writeSourceFile } from "./documents";
import { unzip } from "./docx";
import { connectToMind, type MindClient } from "./mindClient";
import { readMind, writeMind } from "./minds";
import { importWordBytes } from "./wordMinds";

export const LEDGER = "The ledger shows 9,931 crowns.";
export const SURVEY = "The north quay holds 42 boats.";
export const VERDICT = "The ledger gives a lower sum.";

export const text = (value: string): JSONContent => ({ type: "text", text: value });

export function citationNode(
  doc: { id: string; name: string; contentHash: string | null },
  quote: string,
  page = 1,
  more: Partial<CitationAttributes> = {},
): JSONContent {
  return {
    type: CITATION_NODE,
    attrs: {
      passageId: "passage-1",
      documentId: doc.id,
      documentName: doc.name,
      contentHash: doc.contentHash,
      pageFrom: page,
      pageTo: page,
      location: { kind: "page", from: page, to: page },
      quote,
      check: "found",
      checkReason: null,
      ...more,
    },
  };
}

export function collectNodes(client: MindClient, type: string): JSONContent[] {
  const found: JSONContent[] = [];
  readMind(client).descendants((node) => {
    if (node.type.name === type) found.push(node.toJSON());
  });
  return found;
}

export function plainText(content: JSONContent[] | undefined): string {
  return (content ?? [])
    .map((node) => (node.type === "hardBreak" ? "\n" : (node.text ?? "")))
    .join("");
}

/** Rewrites one XML part inside a `.docx` package, keeping all other parts intact. */
export function rewritePart(
  bytes: Uint8Array,
  partName: string,
  transform: (xml: string) => string,
): Buffer {
  const entries = unzip(bytes);
  const current = entries.get(partName)?.toString("utf8");
  if (current === undefined) throw new Error(`Missing part ${partName}`);
  const out = [...entries.entries()].map(([name, data]) => ({
    name,
    data: name === partName ? transform(current) : data,
  }));
  return Buffer.from(writeZip(out, deflateRawSync));
}

/** The entries an export changed, added or left out. */
export function changedEntries(before: Uint8Array, after: Uint8Array): string[] {
  const a = unzip(before);
  const b = unzip(after);
  const names = new Set([...a.keys(), ...b.keys()]);
  return [...names].filter((name) => !a.get(name)?.equals(b.get(name) ?? Buffer.alloc(0))).sort();
}

export function countRows(dataDir: string, mindId?: string): number {
  const rows = mindId
    ? queryDatabase(
        dataDir,
        "SELECT COUNT(*) AS n FROM word_export_citations WHERE mind_id = ? AND deleted_at IS NULL",
        [mindId],
      )
    : queryDatabase(
        dataDir,
        "SELECT COUNT(*) AS n FROM word_export_citations WHERE deleted_at IS NULL",
      );
  return Number((rows[0] as { n: number }).n);
}

export async function setupWithDocs(
  files: readonly { name: string; text: string }[],
  { clock = manualClock(), log }: { clock?: ReturnType<typeof manualClock>; log?: Logger } = {},
) {
  const dataDir = await createTempDataFolder();
  const sourcesDir = await createTempDataFolder();
  const core = startCore(dataDir, { now: clock.now, ...(log && { log }) });
  const paths: string[] = [];
  for (const file of files) {
    paths.push(await writeSourceFile(sourcesDir, file.name, file.text));
  }
  const docs = await addAndProcess(core, paths);
  return { core, dataDir, sourcesDir, docs, paths, clock };
}

/** Everything the new Note holds, in every state its document went through, as text. */
export const storedText = (client: MindClient): string =>
  Buffer.from(Y.encodeStateAsUpdate(client.doc)).toString("utf8");

/** A Library with a Folder that keeps its Documents inside, a ledger in it, and an open survey outside. */
export async function setupWithWall() {
  const { core, dataDir, docs } = await setupWithDocs([
    { name: "Ledger.txt", text: LEDGER },
    { name: "Survey.txt", text: SURVEY },
  ]);
  const [ledger, survey] = docs;
  if (!ledger || !survey) throw new Error("Expected two documents");
  const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
  await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true });
  const other = await core.createLibraryGroup({ name: "Other", description: "" });
  await core.assignDocumentGroup(ledger.id, vault.id);
  /** A Note in the Vault holding `content`, exported to Word. */
  const exported = async (content: JSONContent[], style?: "chicago-notes") => {
    const mind = await core.createMind({ title: "Accounts", folderId: vault.id });
    const client = await connectToMind(core, mind.id);
    if (style) {
      client.doc.transact(() => {
        setCitationStyle(client.doc.getMap(MIND_SETTINGS_FIELD), style);
      });
    }
    writeMind(client, content);
    return Buffer.from((await exportDocx(core, mind.id)).data);
  };
  const reopened = async (bytes: Buffer, folderId: string | null) =>
    importWordBytes(core, await createTempDataFolder(), bytes, { origin: "own", folderId });
  return { core, dataDir, ledger, survey, vault, other, exported, reopened };
}

export async function exportDocx(
  core: Core,
  mindId: string,
  options: Record<string, unknown> = {},
) {
  return core.exportMind(mindId, { format: "docx", ...options });
}
