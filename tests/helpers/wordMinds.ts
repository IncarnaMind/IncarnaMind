import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Core,
  type ImportWordFileInput,
  MIND_PROPOSAL_REQUESTS_FIELD,
  MIND_WORD_FIELD,
  MIND_WORD_SOURCES_FIELD,
} from "../../src/core";
import { createElement } from "../../src/core/answers/blocks";
import { readWordDocument } from "../../src/core/documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../../src/core/documents/formats/docxPackage";
import { recordChanges, recordSources } from "../../src/core/wordImports";
import { wordFileOf, wordImportProgressOf } from "../../src/shared/wordFiles";
import { unzip } from "./docx";
import { connectToMind, type MindClient } from "./mindClient";
import { buildZip } from "./zip";

/** Imports a Word file as a Mind and waits until every Block is in it; returns a client of the Mind. */
export async function importWordMind(
  core: Core,
  input: ImportWordFileInput,
): Promise<{ mindId: string; client: MindClient }> {
  const result = await core.importWordFile(input);
  if (!result.ok) throw new Error(`Refused: ${result.refusal}`);
  const client = await connectToMind(core, result.mind.id);
  await new Promise<void>((resolve) => {
    const check = () => {
      if (wordFileOf(client.doc) && wordImportProgressOf(client.doc) === null) {
        client.doc.off("update", check);
        resolve();
      }
    };
    client.doc.on("update", check);
    check();
  });
  return { mindId: result.mind.id, client };
}

/** Saves a Word file's bytes as `name` in `folder`, then imports it as `importWordMind` does. */
export async function importWordBytes(
  core: Core,
  folder: string,
  bytes: Buffer,
  { name = "Lease.docx", ...input }: Omit<ImportWordFileInput, "path"> & { name?: string },
): Promise<{ mindId: string; client: MindClient }> {
  const path = join(folder, name);
  await writeFile(path, bytes);
  return importWordMind(core, { ...input, path });
}

/** Imports a Word file the way alpha.14 (`main`, before #5192) imported it: without absorbing table marks. */
export async function importLegacyWordBytes(
  core: Core,
  folder: string,
  bytes: Buffer,
  input: Omit<ImportWordFileInput, "path"> & { name?: string },
): Promise<{ mindId: string; client: MindClient }> {
  const { mindId, client } = await importWordBytes(core, folder, bytes, input);
  const pkg = await openWordPackage(bytes);
  const { structure } = await readWordDocument(pkg, await reviewOf(pkg), new Set(), false);
  client.doc.transact(() => {
    const blocks = client.blocks;
    if (blocks.length > 0) blocks.delete(0, blocks.length);
    const sources = client.doc.getMap(MIND_WORD_SOURCES_FIELD);
    for (const key of [...sources.keys()]) sources.delete(key);
    const requests = client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD);
    for (const key of [...requests.keys()]) requests.delete(key);
    client.doc.getMap(MIND_WORD_FIELD).delete("tableChangesVersion");
    const created = structure.blocks.map(createElement);
    blocks.insert(0, created);
    for (const element of created) recordSources(client.doc, element, structure);
    recordChanges(client.doc, structure);
  }, "import");
  await client.settled();
  return { mindId, client };
}

/** A Word file as IncarnaMind wrote it on another computer: this one knows none of its Citation bookmarks (#109). */
export const fromAnotherComputer = (bytes: Buffer): Buffer =>
  buildZip(
    [...unzip(bytes)].map(([name, data]) => ({
      name,
      data: name.endsWith(".xml")
        ? data
            .toString("utf8")
            .replace(/_im_([0-9a-f]{16})/g, (_, id: string) => `_im_${[...id].reverse().join("")}`)
        : data,
    })),
  );
