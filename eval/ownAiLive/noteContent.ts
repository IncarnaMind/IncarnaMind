import { getSchema, type JSONContent } from "@tiptap/core";
import { updateYFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import type { LiveCoreHost } from "./hostTypes";

const mindSchema = getSchema(noteExtensions());

/** Writes `blocks` as the whole content of an empty Note, as the editor would. */
export async function writeNoteContent(
  host: Pick<LiveCoreHost, "readMindSnapshot" | "applyMindUpdate">,
  mindId: string,
  blocks: JSONContent[],
): Promise<void> {
  const snapshot = await host.readMindSnapshot(mindId);
  const doc = new Y.Doc();
  try {
    if (snapshot) Y.applyUpdate(doc, Uint8Array.from(snapshot.state));
    const before = Y.encodeStateVector(doc);
    const content = mindSchema.nodeFromJSON({ type: "doc", content: blocks });
    doc.transact(() => {
      updateYFragment(doc, doc.getXmlFragment(MIND_CONTENT_FIELD), content, {
        mapping: new Map(),
        isOMark: new Map(),
      });
    });
    await host.applyMindUpdate(mindId, Y.encodeStateAsUpdate(doc, before));
  } finally {
    doc.destroy();
  }
}
