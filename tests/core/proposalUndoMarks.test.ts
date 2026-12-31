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
  CITATION_NODE,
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
import { readMind, resolveChanges, writeMind } from "../helpers/minds";
import { random } from "../helpers/random";
import { commented, field, note, noteMark, PNG, picture, run, wordFile } from "../helpers/word";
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

  const commentCase = commented(1, "Dana", "Confirm the March figure.", run("in March."));
  const NEIGHBOUR_CASES: readonly {
    name: string;
    build: () => Buffer;
    partialRewrite1: string;
    partialRewrite2: string;
  }[] = [
    {
      name: "endnote reference",
      build: () =>
        wordFile({
          body: `<w:p>${run("Harbour staff costs rose to 90,905 in March.")}${noteMark("endnote", 2)}</w:p>`,
          endnotes: note("endnote", 2, ["Audit note for March."]),
        }),
      partialRewrite1: "Harbour staff costs rose to 53,545 after the audit.",
      partialRewrite2: "Harbour staff costs came to 73,129 under clause four.",
    },
    {
      name: "footnote reference",
      build: () =>
        wordFile({
          body: `<w:p>${run("Harbour staff costs rose to 90,905 in March.")}${noteMark("footnote", 2)}</w:p>`,
          footnotes: note("footnote", 2, ["Board minute from March."]),
        }),
      partialRewrite1: "Harbour staff costs rose to 53,545 after the audit.",
      partialRewrite2: "Harbour staff costs came to 73,129 under clause four.",
    },
    {
      name: "Citation field",
      build: () =>
        wordFile({
          body: `<w:p>${run("Harbour staff costs rose to 90,905 in March.")}${field("CITATION Har26 \\l 1033", "(Harbour, 2026)")}</w:p>`,
        }),
      partialRewrite1: "Harbour staff costs rose to 53,545 after the audit.",
      partialRewrite2: "Harbour staff costs came to 73,129 under clause four.",
    },
    {
      name: "inline picture",
      build: () =>
        wordFile({
          body: `<w:p>${run("Harbour staff costs rose to 90,905 in March.")}${picture("rIdPic1", "Chart")}</w:p>`,
          media: { rIdPic1: { name: "media/chart.png", data: PNG } },
        }),
      partialRewrite1: "Harbour staff costs rose to 53,545 after the audit.",
      partialRewrite2: "Harbour staff costs came to 73,129 under clause four.",
    },
    {
      name: "comment anchor",
      build: () =>
        wordFile({
          body: `<w:p>${run("Harbour staff costs rose to 90,905 ")}${commentCase.inline}</w:p>`,
          comments: commentCase.comment,
        }),
      partialRewrite1: "Harbour staff costs rose to 53,545 after the audit.",
      partialRewrite2: "Harbour staff costs came to 73,129 under clause four.",
    },
  ];

  for (const each of NEIGHBOUR_CASES) {
    test(`${each.name}: two suggestions, and accept between them then Undo and Reject all, restore the original Word file byte-for-byte`, async () => {
      const original = each.build();
      const origParts = unzip(original);
      const scenarios: readonly {
        label: string;
        acceptFirst: boolean;
        first: string;
        second: string;
      }[] = [
        {
          label: "two suggestions back-to-back (second refused while first waits)",
          acceptFirst: false,
          first: "Winter revenue stood at 53,545 after the audit.",
          second: "The winter fund came to 73,129 under clause four.",
        },
        {
          label: "full rewrite accepted then second suggestion then Undo",
          acceptFirst: true,
          first: "Winter revenue stood at 53,545 after the audit.",
          second: "The winter fund came to 73,129 under clause four.",
        },
        {
          label: "partial rewrite accepted then second suggestion then Undo",
          acceptFirst: true,
          first: each.partialRewrite1,
          second: each.partialRewrite2,
        },
      ];

      for (const scenario of scenarios) {
        const core = startCore(await createTempDataFolder());
        openCores.push(core);
        const { mindId, client } = await importWordBytes(
          core,
          await createTempDataFolder(),
          original,
          { name: "Report.docx", origin: "own" },
        );
        const undo = withProposalUndo(
          new Y.UndoManager(client.blocks, {
            trackedOrigins: new Set([null, "editor"]),
            captureTimeout: 0,
          }),
        );

        const req1 = suggestRewrite(client, 0, scenario.first);
        await client.settled();

        let req2: string | null = null;
        if (scenario.acceptFirst) {
          const accepted = await resolveChanges(client, "accept");
          expect(accepted.length, `${each.name} / ${scenario.label}: accepted`).toBeGreaterThan(0);
          req2 = suggestRewrite(client, 0, scenario.second);
        } else {
          expect(() => suggestRewrite(client, 0, scenario.second)).toThrow();
        }
        await client.settled();

        while (undo.undoStack.length > 0) undo.undo();
        await client.settled();
        expect(hasConflictingProposalMarks(client.blocks), scenario.label).toBe(false);

        const requests = new Set([req1, ...(req2 ? [req2] : [])]);
        client.doc.transact(
          () => resolveProposals(client.blocks, (ref) => requests.has(ref.request), "reject"),
          "agent",
        );
        await client.settled();

        const { data } = await core.exportMind(mindId, { format: "docx" });
        const nowParts = unzip(data);
        expect(nowParts.size, `${each.name} / ${scenario.label}: part count`).toBe(origParts.size);
        for (const [partName, bytes] of origParts) {
          expect(nowParts.get(partName), `${each.name} / ${scenario.label}: ${partName}`).toEqual(
            bytes,
          );
        }
      }
    });
  }

  test("IncarnaMind Citation node: accept between two suggestions then Undo and Reject all leaves no rejected AI words", async () => {
    const core = startCore(await createTempDataFolder());
    openCores.push(core);
    const mind = await core.createMind({ title: "Cited" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Harbour staff costs rose to 90,905 in March." },
          {
            type: CITATION_NODE,
            attrs: {
              passageId: "p-1",
              documentId: "d-1",
              documentName: "Ledger.pdf",
              contentHash: "h-1",
              pageFrom: 1,
              pageTo: 1,
              location: { kind: "page", from: 1, to: 1 },
              quote: "90,905 in March",
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    await client.settled();
    const undo = withProposalUndo(
      new Y.UndoManager(client.blocks, {
        trackedOrigins: new Set([null, "editor"]),
        captureTimeout: 0,
      }),
    );

    const req1 = suggestRewrite(client, 0, "Winter revenue stood at 53,545 after the audit.");
    await client.settled();
    const accepted = await resolveChanges(client, "accept");
    expect(accepted.length).toBeGreaterThan(0);

    const req2 = suggestRewrite(client, 0, "The winter fund came to 73,129 under clause four.");
    await client.settled();

    while (undo.undoStack.length > 0) undo.undo();
    await client.settled();

    client.doc.transact(
      () =>
        resolveProposals(
          client.blocks,
          (ref) => ref.request === req1 || ref.request === req2,
          "reject",
        ),
      "agent",
    );
    await client.settled();

    expect(readMind(client).textContent).toBe("Harbour staff costs rose to 90,905 in March.");
  });

  test("User-typed words inside a pending suggestion still survive Reject after Undo on the same paragraph", async () => {
    const core = startCore(await createTempDataFolder());
    openCores.push(core);
    const original = wordFile({
      body: `<w:p>${run("Harbour staff costs rose to 90,905 in March.")}${noteMark("endnote", 2)}</w:p>`,
      endnotes: note("endnote", 2, ["Audit note."]),
    });
    const { client } = await importWordBytes(core, await createTempDataFolder(), original, {
      name: "Report.docx",
      origin: "own",
    });
    const undo = withProposalUndo(
      new Y.UndoManager(client.blocks, {
        trackedOrigins: new Set([null, "editor"]),
        captureTimeout: 0,
      }),
    );

    const req1 = suggestRewrite(client, 0, "Harbour staff costs rose to 53,545 after the audit.");
    await client.settled();
    const accepted = await resolveChanges(client, "accept");
    expect(accepted.length).toBeGreaterThan(0);

    const req2 = suggestRewrite(client, 0, "Harbour staff costs came to 73,129 under clause four.");
    await client.settled();

    // User types their own note inside the pending suggestion (no GENERATED_MARK) under an untracked
    // origin so it stays across the earlier Accept's Undo, simulating another edit inside the run.
    const para = client.blocks.get(0) as Y.XmlElement;
    const text = para.toArray().find((child): child is Y.XmlText => child instanceof Y.XmlText);
    if (!text) throw new Error("Paragraph text missing");
    const insRun = (
      text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]
    ).find((r) =>
      Object.keys(r.attributes ?? {}).some((k) => k.startsWith(`${PROPOSAL_INSERT_MARK}--`)),
    );
    const insKey = Object.keys(insRun?.attributes ?? {}).find((k) =>
      k.startsWith(`${PROPOSAL_INSERT_MARK}--`),
    );
    if (!insKey) throw new Error("Missing proposalInsert key");
    client.doc.transact(() => {
      text.insert(text.length, " (confirmed by Robin)", {
        [insKey]: insRun?.attributes?.[insKey],
      });
    }, "typing-other");
    await client.settled();

    undo.undo();
    await client.settled();

    client.doc.transact(
      () =>
        resolveProposals(
          client.blocks,
          (ref) => ref.request === req1 || ref.request === req2,
          "reject",
        ),
      "agent",
    );
    await client.settled();

    const finalText = readMind(client).textContent;
    expect(finalText).toContain("Harbour staff costs rose to 90,905 in March.");
    expect(finalText).toContain("(confirmed by Robin)");
    expect(finalText).not.toContain("73,129");
    expect(finalText).not.toContain("53,545");
  });

  test("Undo and Redo of marking AI text as the User's own still clears generated mark on Redo", async () => {
    const core = startCore(await createTempDataFolder());
    openCores.push(core);
    const mind = await core.createMind({ title: "Mine" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "AI drafted clause.", marks: [{ type: GENERATED_MARK }] }],
      },
    ]);
    await client.settled();

    const undo = withProposalUndo(
      new Y.UndoManager(client.blocks, {
        trackedOrigins: new Set([null, "editor"]),
        captureTimeout: 0,
      }),
    );

    const para = client.blocks.get(0) as Y.XmlElement;
    const text = para.toArray().find((child): child is Y.XmlText => child instanceof Y.XmlText);
    if (!text) throw new Error("Paragraph text missing");

    const hasGenerated = () =>
      (text.toDelta() as { attributes?: Record<string, unknown> }[]).some(
        (run) => run.attributes?.[GENERATED_MARK] != null,
      );

    expect(hasGenerated()).toBe(true);
    client.doc.transact(() => {
      text.format(0, text.length, { [GENERATED_MARK]: null });
    }, "editor");
    expect(hasGenerated()).toBe(false);

    undo.undo();
    expect(hasGenerated()).toBe(true);

    undo.redo();
    expect(hasGenerated()).toBe(false);
  });

  test("Undo and Redo of marking a pending suggestion as the User's own keeps those words on Reject", async () => {
    const core = startCore(await createTempDataFolder());
    openCores.push(core);
    const mind = await core.createMind({ title: "MinePending" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "Original clause." }],
      },
    ]);
    await client.settled();

    const undo = withProposalUndo(
      new Y.UndoManager(client.blocks, {
        trackedOrigins: new Set([null, "editor"]),
        captureTimeout: 0,
      }),
    );

    const req = suggestRewrite(client, 0, "Keep my clause.");
    await client.settled();

    const para = client.blocks.get(0) as Y.XmlElement;
    const text = para.toArray().find((child): child is Y.XmlText => child instanceof Y.XmlText);
    if (!text) throw new Error("Paragraph text missing");

    const runs = text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[];
    let offset = 0;
    let insStart = -1;
    let insLen = 0;
    for (const run of runs) {
      const len = typeof run.insert === "string" ? run.insert.length : 1;
      if (
        Object.keys(run.attributes ?? {}).some((k) => k.startsWith(`${PROPOSAL_INSERT_MARK}--`))
      ) {
        insStart = offset;
        insLen = len;
        break;
      }
      offset += len;
    }
    expect(insStart).toBeGreaterThanOrEqual(0);

    client.doc.transact(() => {
      text.format(insStart, insLen, { [GENERATED_MARK]: null });
    }, "editor");

    undo.undo();
    undo.redo();

    client.doc.transact(
      () => resolveProposals(client.blocks, (ref) => ref.request === req, "reject"),
      "agent",
    );
    await client.settled();

    expect(readMind(client).textContent).toContain("Keep my clause.");
  });

  test("Mark as mine, Undo, later agent insertion inside it, then Redo keeps claimed words and still rejects later AI words", async () => {
    const core = startCore(await createTempDataFolder());
    openCores.push(core);
    const mind = await core.createMind({ title: "MineThenAgent" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "AI drafted clause.", marks: [{ type: GENERATED_MARK }] }],
      },
    ]);
    await client.settled();

    const undo = withProposalUndo(
      new Y.UndoManager(client.blocks, {
        trackedOrigins: new Set([null, "editor"]),
        captureTimeout: 0,
      }),
    );

    const para = client.blocks.get(0) as Y.XmlElement;
    const text = para.toArray().find((child): child is Y.XmlText => child instanceof Y.XmlText);
    if (!text) throw new Error("Paragraph text missing");

    // 1. User marks the AI text as their own, then presses Undo.
    client.doc.transact(() => {
      text.format(0, text.length, { [GENERATED_MARK]: null });
    }, "editor");
    undo.undo();

    // 2. An agent inserts a pending suggestion inside that text (piggybacking on the restored generated marker).
    const req = suggestRewrite(client, 0, "AI drafted revised clause.");
    await client.settled();

    // 3. User presses Redo ("Mark as mine") and then rejects the agent's suggestion.
    undo.redo();
    client.doc.transact(
      () => resolveProposals(client.blocks, (ref) => ref.request === req, "reject"),
      "agent",
    );
    await client.settled();

    expect(readMind(client).textContent).toBe("AI drafted clause.");
    const hasGenerated = (text.toDelta() as { attributes?: Record<string, unknown> }[]).some(
      (run) => run.attributes?.[GENERATED_MARK] != null,
    );
    expect(hasGenerated).toBe(false);
  });

  test("Undo then Redo across an agent insertion inside User typing keeps User words unmarked and AI words marked", () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    doc.transact(() => {
      frag.insert(0, [p]);
      p.insert(0, [text]);
      text.insert(0, "USERTEXT", {});
      text.insert(4, "aiwords", { [GENERATED_MARK]: {} });
    }, "agent");

    const undo = withProposalUndo(
      new Y.UndoManager(frag, { trackedOrigins: new Set(["editor"]), captureTimeout: 0 }),
    );
    const shown = () =>
      (text.toDelta() as { insert: string; attributes?: Record<string, unknown> }[])
        .map((r) => (r.attributes?.[GENERATED_MARK] != null ? `[${r.insert}]` : r.insert))
        .join("");

    // 1. User types XY inside the AI words: USER[ai]XY[words]TEXT
    doc.transact(() => text.insert(6, "XY", { [GENERATED_MARK]: null }), "editor");
    expect(shown()).toBe("USER[ai]XY[words]TEXT");

    // 2. Agent inserts AI words between X and Y: USER[ai]X[ab]Y[words]TEXT
    doc.transact(() => text.insert(7, "ab", { [GENERATED_MARK]: {} }), "agent");
    expect(shown()).toBe("USER[ai]X[ab]Y[words]TEXT");

    // 3. Undo removes XY while keeping ai, ab, and words marked as AI.
    undo.undo();
    expect(shown()).toBe("USER[ai][abwords]TEXT");

    // 4. Redo restores X and Y as User words, not marked as AI.
    undo.redo();
    expect(shown()).toBe("USER[ai]X[ab]Y[words]TEXT");

    // A second Undo/Redo cycle keeps the exact same marks.
    undo.undo();
    expect(shown()).toBe("USER[ai][abwords]TEXT");
    undo.redo();
    expect(shown()).toBe("USER[ai]X[ab]Y[words]TEXT");
  });

  test("Undo of a User deletion restores User words unmarked and AI words marked across later agent edits", () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    doc.transact(() => {
      frag.insert(0, [p]);
      p.insert(0, [text]);
      text.insert(0, "USERTEXT", {});
      text.insert(4, "aiwords", { [GENERATED_MARK]: {} });
    }, "agent");

    const undo = withProposalUndo(
      new Y.UndoManager(frag, { trackedOrigins: new Set(["editor"]), captureTimeout: 0 }),
    );
    const shown = () =>
      (text.toDelta() as { insert: string; attributes?: Record<string, unknown> }[])
        .map((r) => (r.attributes?.[GENERATED_MARK] != null ? `[${r.insert}]` : r.insert))
        .join("");

    // User deletes "ER" next to AI words, agent inserts AI words at the boundary, then User undoes.
    doc.transact(() => text.delete(2, 2), "editor");
    doc.transact(() => text.insert(2, "ab", { [GENERATED_MARK]: {} }), "agent");
    undo.undo();
    for (const r of text.toDelta() as { insert: string; attributes?: Record<string, unknown> }[]) {
      const gen = r.attributes?.[GENERATED_MARK] != null;
      if (/[A-Z]/.test(r.insert)) expect(gen, shown()).toBe(false);
      if (/[a-z]/.test(r.insert)) expect(gen, shown()).toBe(true);
    }

    // User deletes AI words "wo", marks surrounding text as mine, then undoes both.
    const woAt = text.toString().indexOf("wo");
    doc.transact(() => text.delete(woAt, 2), "editor");
    doc.transact(() => text.format(0, text.length, { [GENERATED_MARK]: null }), "editor");
    undo.undo();
    undo.undo();
    for (const r of text.toDelta() as { insert: string; attributes?: Record<string, unknown> }[]) {
      const gen = r.attributes?.[GENERATED_MARK] != null;
      if (/[A-Z]/.test(r.insert)) expect(gen, shown()).toBe(false);
      if (/[a-z]/.test(r.insert)) expect(gen, shown()).toBe(true);
    }
  });

  test("random Undo/Redo walks never mark User words as AI or strip AI words' generated mark", () => {
    type Run = { insert: string; attributes?: Record<string, unknown> };
    const runWalk = (seed: number, agentOnly: boolean) => {
      const rng = random(seed);
      const next = (k: number) => Math.floor(rng.next() * k);
      const doc = new Y.Doc();
      doc.clientID = 1;
      const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const p = new Y.XmlElement("paragraph");
      const text = new Y.XmlText();
      doc.transact(() => {
        frag.insert(0, [p]);
        p.insert(0, [text]);
        text.insert(0, "USERTEXT", {});
        text.insert(4, "aiwords", { [GENERATED_MARK]: {} });
      }, "agent");
      const undo = withProposalUndo(
        new Y.UndoManager(frag, { trackedOrigins: new Set(["editor"]), captureTimeout: 0 }),
      );
      let mined = false;
      for (let i = 0; i < 25; i++) {
        const len = text.length;
        const op = next(10);
        const at = next(len + 1);
        if (op < 2) {
          doc.transact(() => text.insert(at, "XY", { [GENERATED_MARK]: null }), "editor");
        } else if (op < 3) {
          const origin = agentOnly ? "agent" : next(2) ? "agent" : "editor";
          doc.transact(() => text.insert(at, "ab", { [GENERATED_MARK]: {} }), origin);
        } else if (op < 4 && len > 3) {
          const k = 1 + next(3);
          doc.transact(() => text.delete(next(len - k), k), "editor");
        } else if (op < 5 && len > 3) {
          const k = 1 + next(4);
          doc.transact(() => text.format(next(len - k), k, { [GENERATED_MARK]: null }), "editor");
          mined = true;
        } else if (op < 6 && len > 3) {
          const k = 1 + next(4);
          const origin = next(2) ? "agent" : "editor";
          doc.transact(() => text.format(next(len - k), k, { bold: next(2) ? {} : null }), origin);
        } else if (op < 8) {
          undo.undo();
        } else {
          undo.redo();
        }
        for (const r of text.toDelta() as Run[]) {
          const gen = r.attributes?.[GENERATED_MARK] != null;
          if (gen && /[A-Z]/.test(r.insert))
            return `seed ${seed} (agentOnly=${agentOnly}): user marked`;
          if (!gen && !mined && /[a-z]/.test(r.insert)) {
            return `seed ${seed} (agentOnly=${agentOnly}): ai bare`;
          }
        }
      }
      undo.destroy();
      return null;
    };

    const failures: string[] = [];
    for (const agentOnly of [false, true]) {
      for (let seed = 1; seed <= 1500; seed++) {
        const fault = runWalk(seed, agentOnly);
        if (fault) failures.push(fault);
      }
    }
    expect(failures).toEqual([]);
  });

  test("Undo skipping a no-op entry applies the deeper Mark as mine entry, and destroy detaches all doc listeners", () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    doc.transact(() => {
      frag.insert(0, [p]);
      p.insert(0, [text]);
      text.insert(0, "AI clause.", { [GENERATED_MARK]: {} });
    }, "agent");

    const undo = withProposalUndo(
      new Y.UndoManager(frag, { trackedOrigins: new Set(["editor"]), captureTimeout: 0 }),
    );
    const hasGenerated = () =>
      (text.toDelta() as { attributes?: Record<string, unknown> }[]).some(
        (run) => run.attributes?.[GENERATED_MARK] != null,
      );

    // 1. Mark AI clause as mine.
    doc.transact(() => text.format(0, text.length, { [GENERATED_MARK]: null }), "editor");
    expect(hasGenerated()).toBe(false);

    // 2. Insert unmarked Z in a separate history entry, then agent deletes Z (making it a no-op).
    doc.transact(() => text.insert(text.length, "Z", { [GENERATED_MARK]: null }), "editor");
    doc.transact(() => text.delete(text.length - 1, 1), "agent");

    // 3. Undo skips the no-op Z entry and undoes "Mark as mine", restoring generated.
    undo.undo();
    expect(hasGenerated()).toBe(true);

    // Repeated Redo/Undo cycles keep working cleanly without growing spans.
    for (let i = 0; i < 12; i++) {
      undo.redo();
      expect(hasGenerated()).toBe(false);
      undo.undo();
      expect(hasGenerated()).toBe(true);
    }

    // Destroying the wrapped manager leaves no destroy or afterTransaction listeners on doc.
    undo.destroy();
    const observers = (doc as unknown as { _observers: Map<string, Set<unknown>> })._observers;
    expect(observers.get("destroy")?.size ?? 0).toBe(0);
    expect(observers.get("afterTransaction")?.size ?? 0).toBe(0);
  });

  test("Undo restoring both text and a table row keeps restored AI characters marked", () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    const table = new Y.XmlElement("table");
    const makeRow = (label: string) => {
      const row = new Y.XmlElement("tableRow");
      const cell = new Y.XmlElement("tableCell");
      const cellP = new Y.XmlElement("paragraph");
      const cellT = new Y.XmlText();
      cellT.insert(0, label);
      cellP.insert(0, [cellT]);
      cell.insert(0, [cellP]);
      row.insert(0, [cell]);
      return row;
    };
    doc.transact(() => {
      frag.insert(0, [p, table]);
      p.insert(0, [text]);
      text.insert(0, "USERTEXT", {});
      text.insert(4, "aiwords", { [GENERATED_MARK]: {} });
      table.insert(0, [makeRow("R1"), makeRow("R2")]);
    }, "agent");

    const undo = withProposalUndo(
      new Y.UndoManager(frag, { trackedOrigins: new Set(["editor"]), captureTimeout: 0 }),
    );

    // Delete "E" and insert unmarked "XY" in one tracked step, then agent inserts AI "ab" between X and Y.
    doc.transact(() => {
      text.delete(2, 1);
      text.insert(4, "XY", { [GENERATED_MARK]: null });
    }, "editor");
    doc.transact(() => text.insert(5, "ab", { [GENERATED_MARK]: {} }), "agent");

    // In one tracked step, delete generated "o" and delete a table row so Undo triggers alignRestoredRows.
    const oAt = text.toString().indexOf("o");
    doc.transact(() => {
      text.delete(oAt, 1);
      table.delete(1, 1);
    }, "editor");

    undo.undo();
    for (const run of text.toDelta() as {
      insert: string;
      attributes?: Record<string, unknown>;
    }[]) {
      const gen = run.attributes?.[GENERATED_MARK] != null;
      if (/[a-z]/.test(run.insert)) expect(gen, text.toString()).toBe(true);
      if (/[A-Z]/.test(run.insert)) expect(gen, text.toString()).toBe(false);
    }
    undo.destroy();
  });
});
