import * as Y from "yjs";
import {
  type CheckItemInput,
  type CheckItemStart,
  type Core,
  type CoreBridge,
  MIND_CONTENT_FIELD,
} from "../../src/core";
import type { MindClient } from "./mindClient";

/** A file version's check document as the window reads it (#4170), read again when it changes. */
export interface FileCheckClient extends Pick<MindClient, "doc" | "blocks" | "settled"> {
  targetId: string;
  documentId: string;
  contentHash: string;
}

const checked = new Map<string, { documentId: string; contentHash: string }>();

/**
 * Reads a file version's check document through the core's public interface, as the file's tab
 * does: `settled` reads it again. Throws when the version was never checked.
 */
export async function connectToFileCheck(
  core: CoreBridge,
  documentId: string,
  contentHash?: string,
): Promise<FileCheckClient> {
  const item = {
    kind: "file",
    documentId,
    ...(contentHash !== undefined && { contentHash }),
  } as const;
  const first = await core.readCheckDoc(item);
  if (!first || first.of.kind !== "file") throw new Error(`The file ${documentId} has no check.`);
  const { contentHash: hash } = first.of;
  const sameBytes = (a: Uint8Array, b: Uint8Array) =>
    a.length === b.length && a.every((byte, index) => byte === b[index]);
  const load = (state: Uint8Array) => {
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, state);
    return fresh;
  };
  let lastState = first.state;
  let doc = load(first.state);
  const read = async () => {
    const now = await core.readCheckDoc({ ...item, contentHash: hash });
    if (!now || sameBytes(now.state, lastState)) return;
    lastState = now.state;
    doc = load(now.state);
  };
  checked.set(first.targetId, { documentId, contentHash: hash });
  core.on("checkDoc.changed", (changed) => {
    if (changed.targetId === first.targetId) void read();
  });
  return {
    get doc() {
      return doc;
    },
    get blocks() {
      return doc.getXmlFragment(MIND_CONTENT_FIELD);
    },
    settled: read,
    targetId: first.targetId,
    documentId,
    contentHash: hash,
  };
}

/** A file's check by its target: one this test read already, or a handed-over file's (#4170). */
export async function connectToHandedCheck(
  core: CoreBridge,
  targetId: string,
): Promise<FileCheckClient> {
  const read = checked.get(targetId);
  if (read) return connectToFileCheck(core, read.documentId, read.contentHash);
  const handed = await core.handedFileOf(targetId);
  const version = handed?.versions.find((each) => each.mindId === targetId);
  if (!handed?.file.documentId || !version) throw new Error(`No file's check is ${targetId}.`);
  return connectToFileCheck(core, handed.file.documentId, version.contentHash);
}

/** Presses Check on a file (#4170): its check document made, its claims found and checked. */
export async function checkFile(
  core: Core,
  documentId: string,
  more: Omit<CheckItemInput, "item"> & { contentHash?: string } = {},
): Promise<{ start: CheckItemStart; client: FileCheckClient | null }> {
  const { contentHash, ...input } = more;
  const start = await core.checkItem({
    item: { kind: "file", documentId, ...(contentHash !== undefined && { contentHash }) },
    ...input,
  });
  if (start.kind === "refused") return { start, client: null };
  return { start, client: await connectToFileCheck(core, documentId, contentHash) };
}

/** What IncarnaMind's own model's run on a file ended with; throws for any other start. */
export function appResult(start: CheckItemStart) {
  if (start.kind !== "app")
    throw new Error(`The check didn't run on IncarnaMind's model: ${start.kind}`);
  return start.result;
}
