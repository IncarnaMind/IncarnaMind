/**
 * Undo/Redo across an outside Proposal must never leave a text run carrying both
 * `proposalInsert` and `proposalDelete` (seed 15022138), and a Note that already holds both
 * marks on disk still opens cleanly and supports both Accept and Refuse.
 */
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import {
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { markKeyOf } from "../../src/shared/markKeys";
import { pendingProposals, resolveProposals, targetHash } from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, unzip } from "../helpers/docx";
import { stubEditorDom } from "../helpers/editorDom";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const NAMED = { citation: () => null, waiting: "", busy: "" };
const docXml = (data: Uint8Array) =>
  unzip(Buffer.from(data)).get("word/document.xml")?.toString("utf8") ?? "";

const openCores: Core[] = [];
afterEach(() => {
  for (const core of openCores.splice(0)) core.close();
  vi.unstubAllGlobals();
});

function suggestRewrite(client: MindClient, at: number, text: string): string {
  const note = namedNote(client.blocks, NAMED);
  const request = crypto.randomUUID();
  client.doc.transact(() => {
    proposeNamed(client.blocks, note, [{ kind: "rewrite", at, text }], {
      ...optionsWith(() => crypto.randomUUID()),
      request,
    });
    client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(request, {
      id: request,
      source: "outside-agent",
      agent: "Codex",
      pairingId: "test",
      createdAt: "2026-12-01T10:00:00.000Z",
    });
  }, "agent");
  return request;
}

function hasConflictingProposalMarks(blocks: Y.XmlFragment): boolean {
  const visit = (parent: Y.XmlFragment | Y.XmlElement): boolean => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as { attributes?: Record<string, unknown> }[]) {
          const keys = Object.keys(run.attributes ?? {}).filter((k) => run.attributes?.[k] != null);
          const hasIns = keys.some(
            (k) => k === PROPOSAL_INSERT_MARK || k.startsWith(`${PROPOSAL_INSERT_MARK}--`),
          );
          const hasDel = keys.some(
            (k) => k === PROPOSAL_DELETE_MARK || k.startsWith(`${PROPOSAL_DELETE_MARK}--`),
          );
          if (hasIns && hasDel) return true;
        }
      } else if (child instanceof Y.XmlElement && visit(child)) {
        return true;
      }
    }
    return false;
  };
  return visit(blocks);
}

describe("Undo after an outside Proposal never leaves both proposalInsert and proposalDelete", () => {
  test("plain Note: split before a waiting insertion, AI rewrites the first half, Undo and Redo stay valid", async () => {
    const core = startCore(await createTempDataFolder());
    openCores.push(core);
    const mind = await core.createMind({ title: "Draft" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "First sentence." }],
      },
    ]);
    await client.settled();

    stubEditorDom();
    const undo = withProposalUndo(
      new Y.UndoManager(client.blocks, {
        trackedOrigins: new Set([ySyncPluginKey, null]),
        captureTimeout: 0,
      }),
    );
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({
          document: client.doc,
          field: MIND_CONTENT_FIELD,
          yUndoOptions: { undoManager: undo },
        }),
      ],
    });
    try {
      suggestRewrite(client, 0, "First sentence. Added note.");
      await client.settled();

      editor.commands.setTextSelection(1 + "First sentence.".length);
      editor.commands.splitBlock();
      await client.settled();

      suggestRewrite(client, 0, "Completely different wording.");
      await client.settled();

      undo.undo();
      await client.settled();

      expect(hasConflictingProposalMarks(client.blocks)).toBe(false);
      expect(() => readMind(client)).not.toThrow();

      // Reopen from SQLite and verify clean export withholds the unaccepted insertion.
      const reopened = await connectToMind(core, mind.id);
      expect(() => readMind(reopened)).not.toThrow();
      const md = Buffer.from(
        (await core.exportMind(mind.id, { format: "markdown" })).data,
      ).toString("utf8");
      expect(md).toContain("First sentence.");
      expect(md).not.toContain("Added note.");
      expect(md).not.toContain("Completely different wording.");

      // Redo cleanly re-applies the split.
      undo.redo();
      await client.settled();
      expect(hasConflictingProposalMarks(client.blocks)).toBe(false);
      expect(() => readMind(client)).not.toThrow();
    } finally {
      editor.destroy();
    }
  });

  test("imported Word file: splitting before an imported insertion, AI rewriting, then Undo keeps valid marks", async () => {
    const core = startCore(await createTempDataFolder());
    openCores.push(core);
    const bytes = wordFile({
      body: `<w:p><w:r><w:t xml:space="preserve">Alpha sentence. </w:t></w:r><w:ins w:id="1" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:t>Inserted part.</w:t></w:r></w:ins></w:p>`,
    });
    const { mindId, client } = await importWordBytes(core, await createTempDataFolder(), bytes, {
      name: "Draft.docx",
      origin: "own",
    });
    await client.settled();
    stubEditorDom();
    const undo = withProposalUndo(
      new Y.UndoManager(client.blocks, {
        trackedOrigins: new Set([ySyncPluginKey, null]),
        captureTimeout: 0,
      }),
    );
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({
          document: client.doc,
          field: MIND_CONTENT_FIELD,
          yUndoOptions: { undoManager: undo },
        }),
      ],
    });
    try {
      editor.commands.setTextSelection(1 + "Alpha sentence. ".length);
      editor.commands.splitBlock();
      await client.settled();

      suggestRewrite(client, 0, "Replaced first half.");
      await client.settled();

      undo.undo();
      await client.settled();

      expect(hasConflictingProposalMarks(client.blocks)).toBe(false);
      expect(() => readMind(client)).not.toThrow();
      const exported = await core.exportMind(mindId, { format: "docx", cleanCopy: true });
      expect(acceptedParagraphs(docXml(exported.data)).join(" ")).not.toContain(
        "Replaced first half.",
      );
    } finally {
      editor.destroy();
    }
  });

  test("a Note already holding text with both proposalInsert and proposalDelete opens, exports cleanly, and supports Accept and Refuse", async () => {
    const core = startCore(await createTempDataFolder());
    openCores.push(core);
    const mind = await core.createMind({ title: "Already damaged" });
    const req1 = crypto.randomUUID();
    const req2 = crypto.randomUUID();
    const id1 = crypto.randomUUID();
    const id2 = crypto.randomUUID();
    const target1 = targetHash("");
    const target2 = targetHash("Original. ");
    const client = await connectToMind(core, mind.id);
    client.doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", "p1");
      const ytext = new Y.XmlText();
      p.insert(0, [ytext]);
      client.blocks.insert(0, [p]);
      ytext.insert(0, "Original. ", {
        [markKeyOf(PROPOSAL_DELETE_MARK, id2)]: { id: id2, request: req2, target: target2 },
      });
      ytext.insert(ytext.length, "Inserted.", {
        [GENERATED_MARK]: {},
        [markKeyOf(PROPOSAL_INSERT_MARK, id1)]: { id: id1, request: req1, target: target1 },
        [markKeyOf(PROPOSAL_DELETE_MARK, id2)]: { id: id2, request: req2, target: target2 },
      });
      ytext.insert(ytext.length, "Replacement.", {
        [GENERATED_MARK]: {},
        [markKeyOf(PROPOSAL_INSERT_MARK, id2)]: { id: id2, request: req2, target: target2 },
      });
      const requests = client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD);
      requests.set(req1, {
        id: req1,
        source: "outside-agent",
        agent: "Codex",
        pairingId: "test",
        createdAt: "2026-12-01T10:00:00.000Z",
      });
      requests.set(req2, {
        id: req2,
        source: "outside-agent",
        agent: "Codex",
        pairingId: "test",
        createdAt: "2026-12-01T10:01:00.000Z",
      });
    }, "agent");
    await client.settled();

    // 1. Opening in ProseMirror / Tiptap Editor does not throw.
    const reopened = await connectToMind(core, mind.id);
    expect(() => readMind(reopened)).not.toThrow();
    stubEditorDom();
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({ document: reopened.doc, field: MIND_CONTENT_FIELD }),
      ],
    });
    expect(() => editor.state.doc.check()).not.toThrow();
    editor.destroy();

    // 2. Clean Markdown and Word exports withhold unaccepted AI insertions.
    const md = Buffer.from((await core.exportMind(mind.id, { format: "markdown" })).data).toString(
      "utf8",
    );
    expect(md).toContain("Original.");
    expect(md).not.toContain("Inserted.");
    expect(md).not.toContain("Replacement.");

    // 3. Accept all and Refuse all both work cleanly on independent copies of the damaged Note.
    const state = Y.encodeStateAsUpdate(reopened.doc);
    const clone = () => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state);
      return doc;
    };

    const accepted = clone();
    const acceptedBlocks = accepted.getXmlFragment(MIND_CONTENT_FIELD);
    resolveProposals(acceptedBlocks, () => true, "accept");
    expect(hasConflictingProposalMarks(acceptedBlocks)).toBe(false);
    expect(pendingProposals(acceptedBlocks)).toHaveLength(0);
    expect(() => readMind({ blocks: acceptedBlocks })).not.toThrow();
    expect(readMind({ blocks: acceptedBlocks }).textContent).toBe("Inserted.Replacement.");

    const rejected = clone();
    const rejectedBlocks = rejected.getXmlFragment(MIND_CONTENT_FIELD);
    resolveProposals(rejectedBlocks, () => true, "reject");
    expect(hasConflictingProposalMarks(rejectedBlocks)).toBe(false);
    expect(pendingProposals(rejectedBlocks)).toHaveLength(0);
    expect(() => readMind({ blocks: rejectedBlocks })).not.toThrow();
    expect(readMind({ blocks: rejectedBlocks }).textContent).toBe("Original. ");

    // Individual accept / refuse of each request also leaves valid marks.
    const acceptFirst = clone();
    const acceptFirstBlocks = acceptFirst.getXmlFragment(MIND_CONTENT_FIELD);
    resolveProposals(acceptFirstBlocks, (ref) => ref.request === req1, "accept");
    expect(hasConflictingProposalMarks(acceptFirstBlocks)).toBe(false);
    expect(() => readMind({ blocks: acceptFirstBlocks })).not.toThrow();

    const rejectSecond = clone();
    const rejectSecondBlocks = rejectSecond.getXmlFragment(MIND_CONTENT_FIELD);
    resolveProposals(rejectSecondBlocks, (ref) => ref.request === req2, "reject");
    expect(hasConflictingProposalMarks(rejectSecondBlocks)).toBe(false);
    expect(() => readMind({ blocks: rejectSecondBlocks })).not.toThrow();
  });
});
