import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { DATABASE_FILE } from "../../src/core";
import { alignInlineNodes, type InlineNewToken } from "../../src/core/agents/inlineKeep";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { checkUpdateCitation } from "../../src/core/agents/updateCitationGuard";
import { withNamedWords } from "../../src/core/agents/updateCitationSpan";
import {
  ALL_SHARED_ID,
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  DOCUMENT_CHIP_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MIND_CONTENT_FIELD,
} from "../../src/core/api";
import { LEGACY_PICTURE_IN_NOTE, PICTURE_IN_NOTE } from "../../src/core/exports/markdownPictures";
import { splitWords } from "../../src/core/proposals/diff";
import { openDatabase } from "../../src/core/storage";
import { decideProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder, manualClock } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { wholeMind } from "../helpers/editing";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";
import { fakePrinter } from "../helpers/printer";

const NOW = "2026-12-27T10:00:00.000Z";
const TINY_PNG_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function countSqlReads<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; total: number; mindUpdates: number; fullScans: number }> {
  let total = 0;
  let mindUpdates = 0;
  let fullScans = 0;
  const origGet = StatementSync.prototype.get;
  const origAll = StatementSync.prototype.all;
  const origIter = StatementSync.prototype.iterate;
  const bump = (stmt: StatementSync) => {
    total++;
    if (stmt.sourceSQL.includes("mind_updates")) {
      mindUpdates++;
      if (stmt.sourceSQL.includes("instr(data")) fullScans++;
    }
  };
  StatementSync.prototype.get = function (this: StatementSync, ...args: unknown[]) {
    bump(this);
    return Reflect.apply(origGet, this, args);
  } as typeof origGet;
  StatementSync.prototype.all = function (this: StatementSync, ...args: unknown[]) {
    bump(this);
    return Reflect.apply(origAll, this, args);
  } as typeof origAll;
  StatementSync.prototype.iterate = function (this: StatementSync, ...args: unknown[]) {
    bump(this);
    return Reflect.apply(origIter, this, args);
  } as typeof origIter;
  try {
    const result = await fn();
    return { result, total, mindUpdates, fullScans };
  } finally {
    StatementSync.prototype.get = origGet;
    StatementSync.prototype.all = origAll;
    StatementSync.prototype.iterate = origIter;
  }
}

describe("Point 1: table column alignment survives AI read/write and exports", () => {
  test("named read, whole read, new right-aligned column, Word, HTML/PDF, and share page keep right alignment", async () => {
    await buildAgentShim();
    const { printer } = fakePrinter();
    const { core } = await startAgentsCore(
      scriptedModel(() => ({ text: "" })),
      { printer },
    );
    let agent: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
    try {
      const outDir = await createTempDataFolder();
      await mkdir(outDir, { recursive: true });
      await core.setOutputLocation(outDir);
      await core.setAgentsEnabled(true);

      const folder = await core.createLibraryGroup({ name: "Reports", description: "" });
      const mind = await core.createMind({ title: "Numbers", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        { type: "paragraph", attrs: { id: "p-intro" }, content: [{ type: "text", text: "Intro" }] },
      ]);
      await client.settled();

      const conn = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      agent = await connectLegacyAgent(conn.launch);

      // 1. AI adds a table with a right-aligned column.
      const read1 = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const parsed1 = JSON.parse((read1.content as { text: string }[])[0]?.text ?? "{}") as {
        version: string;
      };
      const added = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: parsed1.version,
          changes: [
            {
              paragraph: "¶1+",
              text: "| Item | Amount |\n| --- | ---: |\n| Apples | 1,840 |\n| Pears | 610 |",
            },
          ],
        },
      });
      expect(added.isError).not.toBe(true);
      await client.settled();
      client.doc.transact(() =>
        decideProposals(client.doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "accept"),
      );
      await client.settled();

      // Named read must return ---: instead of ---.
      const readNamed = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const namedData = JSON.parse((readNamed.content as { text: string }[])[0]?.text ?? "{}") as {
        markdown: string;
        version: string;
      };
      expect(namedData.markdown).toContain("| --- | ---: |");

      // Whole read must also return ---:.
      const readWhole = await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id } });
      const wholeData = JSON.parse((readWhole.content as { text: string }[])[0]?.text ?? "{}") as {
        markdown: string;
      };
      expect(wholeData.markdown).toContain("| --- | ---: |");

      // 2. AI rewrites the table to add a new right-aligned column.
      const addCol = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: namedData.version,
          changes: [
            {
              paragraph: "¶2",
              text: "| Item | Amount | Share |\n| --- | ---: | ---: |\n| Apples | 1,840 | 75% |\n| Pears | 610 | 25% |",
            },
          ],
        },
      });
      expect(addCol.isError).not.toBe(true);
      await client.settled();
      client.doc.transact(() =>
        decideProposals(client.doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "accept"),
      );
      await client.settled();

      const readAfterAddCol = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const afterAddCol = JSON.parse(
        (readAfterAddCol.content as { text: string }[])[0]?.text ?? "{}",
      ) as {
        markdown: string;
        version: string;
      };
      expect(afterAddCol.markdown).toContain("| --- | ---: | ---: |");

      // 2b. Adding a plain (---) column beside a right-aligned column must NOT inherit right alignment,
      // and sending --- for an existing right-aligned column must keep its alignment.
      const addPlainCol = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: afterAddCol.version,
          changes: [
            {
              paragraph: "¶2",
              text: "| Item | Amount | Share | Notes |\n| --- | --- | ---: | --- |\n| Apples | 1,840 | 75% | Good |\n| Pears | 610 | 25% | Fair |\n| Plums | 120 | 5% | New |",
            },
          ],
        },
      });
      expect(addPlainCol.isError).not.toBe(true);
      await client.settled();
      client.doc.transact(() =>
        decideProposals(client.doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "accept"),
      );
      await client.settled();
      const readAfterPlain = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: mind.id, named: true },
      });
      const afterPlain = JSON.parse(
        (readAfterPlain.content as { text: string }[])[0]?.text ?? "{}",
      ) as { markdown: string; version: string };
      expect(afterPlain.markdown).toContain("| --- | ---: | ---: | --- |");

      // 2c. Whole-table takeover (work.taken): --- preserves old alignment unless another column sends a marker.
      const takeOverDoc = new Y.Doc();
      const takeOverBlocks = takeOverDoc.getXmlFragment(MIND_CONTENT_FIELD);
      const mkTableNote = () => {
        takeOverBlocks.delete(0, takeOverBlocks.length);
        const intro = new Y.XmlElement("paragraph");
        intro.setAttribute(BLOCK_ID_ATTRIBUTE, "tp-1");
        intro.insert(0, [new Y.XmlText("Intro")]);
        takeOverBlocks.insert(0, [intro]);
        const n0 = namedNote(takeOverBlocks, { citation: () => null, waiting: "(w)", busy: "(b)" });
        proposeNamed(
          takeOverBlocks,
          n0,
          [
            {
              kind: "add",
              after: 0,
              text: "| Item | Amount |\n| --- | ---: |\n| Apples | 1,840 |\n| Pears | 610 |",
            },
          ],
          {
            request: "req-seed",
            made: {
              source: "outside-agent",
              agent: "Claude Code",
              pairingId: "p-1",
              createdAt: NOW,
            },
            cited: () => null,
            notFound: "[not found]",
            newId: () => randomUUID(),
          },
        );
        takeOverDoc.transact(() => decideProposals(takeOverBlocks, () => true, "accept"));
      };
      const ownMade = {
        source: "outside-agent" as const,
        agent: "Claude Code",
        pairingId: "p-1",
        createdAt: NOW,
      };
      const runTakeover = (replacement: string) => {
        mkTableNote();
        const runWords = { citation: () => null, waiting: "(w)", busy: "(b)", yours: " (yours)" };
        const n1 = namedNote(takeOverBlocks, runWords);
        proposeNamed(takeOverBlocks, n1, [{ kind: "remove", at: 1 }], {
          request: "req-rm",
          made: ownMade,
          cited: () => null,
          notFound: "[not found]",
          newId: () => randomUUID(),
        });
        const own = new Set(["req-rm"]);
        const n2 = namedNote(takeOverBlocks, runWords, { ownPending: own });
        expect(n2.paragraphs[1]?.yours).toBe("removed");
        proposeNamed(takeOverBlocks, n2, [{ kind: "rewrite", at: 1, text: replacement }], {
          request: "req-re",
          made: ownMade,
          own,
          cited: () => null,
          notFound: "[not found]",
          newId: () => randomUUID(),
        });
        takeOverDoc.transact(() => decideProposals(takeOverBlocks, () => true, "accept"));
        return namedNote(takeOverBlocks, runWords).text;
      };
      expect(
        runTakeover("| Region | Revenue |\n| --- | --- |\n| North | 5 |\n| South | 9 |"),
      ).toContain("| --- | ---: |");
      expect(
        runTakeover("| Region | Revenue |\n| :--- | --- |\n| North | 5 |\n| South | 9 |"),
      ).toContain("| :--- | --- |");

      // 3. Word, HTML (PDF source), and share page all preserve right alignment.
      const docx = await core.exportMind(mind.id, { format: "docx" });
      const xml =
        (await unzip(Buffer.from(docx.data))).get("word/document.xml")?.toString("utf8") ?? "";
      expect(xml).toContain('<w:jc w:val="right"/>');

      const html = await core.exportMind(mind.id, { format: "html" });
      const htmlText = Buffer.from(html.data).toString("utf8");
      expect(htmlText).toContain('class="align-right"');

      const share = await core.exportMind(mind.id, { format: "share-page" });
      const shareText = Buffer.from(share.data).toString("utf8");
      expect(shareText).toContain('class="align-right"');
      expect(shareText).toContain(".align-right{text-align:right}");
    } finally {
      await agent?.close().catch(() => {});
      await core.close();
    }
  });
});

describe("Point 2: updateCitationSpan falls back to prose match when chip name hides sentence match", () => {
  test("accepts rewrite of A. B old. when Document chip named A. stands after first A.", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    p.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-1");
    const t1 = new Y.XmlText("A.");
    const chip = new Y.XmlElement(DOCUMENT_CHIP_NODE);
    chip.setAttribute("documentId", "doc-a");
    chip.setAttribute("name", "A.");
    const t2 = new Y.XmlText(" B old");
    const oldCite = new Y.XmlElement(CITATION_NODE);
    oldCite.setAttribute(BLOCK_ID_ATTRIBUTE, "cite-1");
    oldCite.setAttribute("documentId", "doc-1");
    oldCite.setAttribute("contentHash", "old-hash");
    oldCite.setAttribute("quote", "old quote");
    const t3 = new Y.XmlText(".");
    p.insert(0, [t1, chip, t2, oldCite, t3]);
    blocks.insert(0, [p]);

    const request = "req-update";
    const purpose = withNamedWords(
      {
        kind: "update-citation",
        target: {
          blockId: "blk-1",
          citationId: "cite-1",
          documentId: "doc-1",
          newContentHash: "new-hash",
          before: "A. ",
          sentence: "B old.",
          after: "",
        },
      },
      [{ paragraph: "¶1", replaces: "A. B old.", text: "C. B new [cite:new]." }],
    );

    const note = namedNote(blocks, {
      citation: () => null,
      waiting: "(waiting)",
      busy: "(busy)",
    });

    const wrote = proposeNamed(
      blocks,
      note,
      [{ kind: "rewrite", at: 0, text: "C. B new [cite:new]." }],
      {
        request,
        made: {
          source: "outside-agent",
          agent: "Claude Code",
          pairingId: "pair-1",
          createdAt: NOW,
        },
        cited: (token) =>
          token === "new"
            ? {
                minted: { documentId: "doc-1", quote: "new quote", pageFrom: 1 },
                attributes: {
                  documentId: "doc-1",
                  contentHash: "new-hash",
                  quote: "new quote",
                  pageFrom: 1,
                },
                citable: true,
              }
            : null,
        notFound: "[not found]",
        newId: () => randomUUID(),
      },
    );
    expect(wrote.waiting).toBeGreaterThan(0);

    expect(purpose).not.toBeNull();
    if (!purpose) throw new Error("Expected update-citation purpose.");
    const refusal = checkUpdateCitation(blocks, request, purpose);
    expect(refusal).toBeNull();
  });
});

describe("Point 3: two pictures with the same alt text in one paragraph", () => {
  test("mixed legacy and current placeholder spelling aligns both without leaking literal placeholder text", () => {
    const pic = `![Chart](${PICTURE_IN_NOTE})`;
    const legacy = `![Chart](${LEGACY_PICTURE_IN_NOTE})`;
    const tokenize = (s: string) => splitWords(s);
    const toNew = (s: string): InlineNewToken[] => tokenize(s).map((w) => ({ key: w, text: w }));
    const old = [
      { key: "Alpha", text: "Alpha" },
      { key: " ", text: " " },
      {
        key: "\u0000nimage1",
        inlineShown: pic,
        keep: true as const,
        node: { name: "image", attributes: { src: "a.png", alt: "Chart" } },
      },
      { key: " ", text: " " },
      { key: "beta", text: "beta" },
      { key: " ", text: " " },
      {
        key: "\u0000nimage2",
        inlineShown: pic,
        keep: true as const,
        node: { name: "image", attributes: { src: "b.png", alt: "Chart" } },
      },
      { key: " ", text: " " },
      { key: "gamma", text: "gamma" },
    ];
    const aligned = alignInlineNodes(old, toNew(`Alpha ${legacy} beta ${pic} gamma`), tokenize);
    expect(aligned.filter((t) => t.node).map((t) => t.key)).toEqual([
      "\u0000nimage1",
      "\u0000nimage2",
    ]);
    expect(
      aligned
        .filter((t) => !t.node)
        .map((t) => t.text)
        .join(""),
    ).not.toContain("picture-in-note");

    // Two pictures whose alt texts differ only by NBSP vs space must share the same canonical key.
    const nbspOld = [
      {
        key: "\u0000nimage1",
        inlineShown: `![A\u00a0B](${PICTURE_IN_NOTE})`,
        keep: true as const,
        node: { name: "image", attributes: { src: "a.png", alt: "A\u00a0B" } },
      },
      { key: " ", text: " " },
      {
        key: "\u0000nimage2",
        inlineShown: `![A B](${PICTURE_IN_NOTE})`,
        keep: true as const,
        node: { name: "image", attributes: { src: "b.png", alt: "A B" } },
      },
    ];
    const nbspAligned = alignInlineNodes(
      nbspOld,
      toNew(`![A B](${PICTURE_IN_NOTE}) ![A B](${PICTURE_IN_NOTE})`),
      tokenize,
    );
    expect(nbspAligned.filter((t) => t.node).map((t) => t.key)).toEqual([
      "\u0000nimage1",
      "\u0000nimage2",
    ]);
    expect(
      nbspAligned
        .filter((t) => !t.node)
        .map((t) => t.text)
        .join(""),
    ).not.toContain("picture-in-note");
  });

  test("when AI hands back only one of two same-alt pictures in a rewrite, both stay with no literal placeholder text", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    p.setAttribute(BLOCK_ID_ATTRIBUTE, "p-pics");
    const pic1 = new Y.XmlElement("image");
    pic1.setAttribute("src", TINY_PNG_URL);
    pic1.setAttribute("alt", "Chart");
    const pic2 = new Y.XmlElement("image");
    pic2.setAttribute("src", `${TINY_PNG_URL}#2`);
    pic2.setAttribute("alt", "Chart");
    p.insert(0, [
      new Y.XmlText("Start "),
      pic1,
      new Y.XmlText(" middle "),
      pic2,
      new Y.XmlText(" end."),
    ]);
    blocks.insert(0, [p]);

    const note = namedNote(blocks, { citation: () => null, waiting: "(w)", busy: "(b)" });
    const wrote = proposeNamed(
      blocks,
      note,
      [{ kind: "rewrite", at: 0, text: `Shortened ![Chart](${PICTURE_IN_NOTE}) ending.` }],
      {
        request: "req-pic",
        made: {
          source: "outside-agent",
          agent: "Claude Code",
          pairingId: "pair-1",
          createdAt: NOW,
        },
        cited: () => null,
        notFound: "[not found]",
        visuals: {
          pictures: new Map(),
          language: "en",
          notFound: "[not found]",
          line: () => "",
          newId: () => randomUUID(),
        },
        newId: () => randomUUID(),
      },
    );
    expect(wrote.waiting).toBeGreaterThan(0);
    doc.transact(() => decideProposals(blocks, () => true, "accept"));

    const images = p
      .toArray()
      .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement && c.nodeName === "image");
    const text = p
      .toArray()
      .filter((c): c is Y.XmlText => c instanceof Y.XmlText)
      .map((t) => t.toString())
      .join("");
    expect(images.map((img) => img.getAttribute("src"))).toEqual([
      TINY_PNG_URL,
      `${TINY_PNG_URL}#2`,
    ]);
    expect(text).not.toContain(PICTURE_IN_NOTE);
    expect(text).not.toContain("![Chart]");
  });
});

describe("Point 4: kept withheld Citation cannot be moved to another place in the paragraph", () => {
  test("Edit with AI refuses moving a kept withheld Citation to another sentence in the same paragraph", async () => {
    const replies: string[] = [];
    const model = scriptedModel(() => ({ text: replies.shift() ?? "" }));
    const { core } = await startAgentsCore(model, {}, { modelSetUp: true });
    try {
      core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
      const sources = await createSourceFolder();
      const file = await writeSourceFile(
        sources,
        "secret.txt",
        "Vault revenue reached 999 million.\n",
      );
      const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
      await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true });
      const [doc] = await addAndProcess(core, [file]);
      if (!doc) throw new Error("Expected added Document.");
      await core.assignDocumentGroup(doc.id, vault.id);

      const open = await core.createLibraryGroup({ name: "Open", description: "" });
      const mind = await core.createMind({ title: "Outside", folderId: open.id });
      const client = await connectToMind(core, mind.id);
      const citeAttrs = {
        id: "kept-cite-1",
        documentId: doc.id,
        documentName: doc.name,
        contentHash: doc.contentHash,
        pageFrom: 1,
        pageTo: 1,
        quote: "Vault revenue reached 999 million.",
      };
      writeMind(client, [
        {
          type: "paragraph",
          attrs: { id: "p-1" },
          content: [
            { type: "text", text: "First claim" },
            { type: CITATION_NODE, attrs: citeAttrs },
            { type: "text", text: ". Second claim." },
          ],
        },
      ]);
      await client.settled();

      const editAndCheck = async (
        targetMindId: string,
        targetClient: typeof client,
        reply: string,
        expected: "proposed" | "not-placed",
      ) => {
        replies.push(reply);
        const res = await core.editWithAi({
          ...wholeMind(targetClient, targetMindId, ""),
          action: "improve",
          requestId: randomUUID(),
        });
        expect(res.kind, reply).toBe(expected);
        if (res.kind === "proposed") {
          targetClient.doc.transact(() =>
            decideProposals(
              targetClient.doc.getXmlFragment(MIND_CONTENT_FIELD),
              () => true,
              "reject",
            ),
          );
          await targetClient.settled();
        }
      };

      // English Edit with AI: allowed rewrites (swap, swap+reword, new sentence before, split, merge).
      for (const allowed of [
        "Revised first claim [1]. Second claim.",
        "Second claim. First claim [1].",
        "The second claim comes first. The first claim [1] follows.",
        "Here is the view. First claim [1]. Second claim.",
        "First. Claim [1]. Second claim.",
        "First claim [1], and second claim.",
      ]) {
        await editAndCheck(mind.id, client, allowed, "proposed");
      }

      // English Edit with AI: refused moves (mark moved alone, whole new paragraph on wrong sentence).
      for (const refusedReply of [
        "First claim. Second claim [1].",
        "Epsilon zeta. Eta theta [1].",
      ]) {
        await editAndCheck(mind.id, client, refusedReply, "not-placed");
      }

      // Chinese Edit with AI: same 5 allowed + 2 refused cases without spaces after 。.
      const zhMind = await core.createMind({ title: "Outside ZH", folderId: open.id });
      const zhClient = await connectToMind(core, zhMind.id);
      writeMind(zhClient, [
        {
          type: "paragraph",
          attrs: { id: "p-zh" },
          content: [
            { type: "text", text: "收入增长" },
            { type: CITATION_NODE, attrs: { ...citeAttrs, id: "kept-cite-zh" } },
            { type: "text", text: "。成本下降。" },
          ],
        },
      ]);
      await zhClient.settled();
      for (const allowedZh of [
        "成本下降。收入增长 [1]。",
        "成本略有下降。今年收入增长 [1]。",
        "概述如下。收入增长 [1]。成本下降。",
        "收入。增长 [1]。成本下降。",
        "收入增长 [1]，成本下降。",
      ]) {
        await editAndCheck(zhMind.id, zhClient, allowedZh, "proposed");
      }
      for (const refusedZh of ["收入增长。成本下降 [1]。", "天气转晴。道路畅通 [1]。"]) {
        await editAndCheck(zhMind.id, zhClient, refusedZh, "not-placed");
      }

      // Also verify propose_changes (English and Chinese) and its dedicated refusal wording.
      await core.setAgentsEnabled(true);
      const conn = await core.connectAgent({
        name: "Claude Code",
        folderIds: [open.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(conn.launch);
      try {
        await buildAgentShim();
        const resetEn = async () => {
          writeMind(client, [
            {
              type: "paragraph",
              attrs: { id: "p-1" },
              content: [
                { type: "text", text: "First claim" },
                { type: CITATION_NODE, attrs: citeAttrs },
                { type: "text", text: ". Second claim." },
              ],
            },
          ]);
          await client.settled();
        };
        const resetZh = async () => {
          writeMind(zhClient, [
            {
              type: "paragraph",
              attrs: { id: "p-zh" },
              content: [
                { type: "text", text: "收入增长" },
                { type: CITATION_NODE, attrs: { ...citeAttrs, id: "kept-cite-zh" } },
                { type: "text", text: "。成本下降。" },
              ],
            },
          ]);
          await zhClient.settled();
        };
        const proposeAndCheck = async (
          targetMindId: string,
          reset: () => Promise<void>,
          text: string,
          shouldRefuse: boolean,
        ) => {
          await reset();
          const read = await agent.callTool({
            name: "read_mind",
            arguments: { mindId: targetMindId, named: true },
          });
          const parsed = JSON.parse((read.content as { text: string }[])[0]?.text ?? "{}") as {
            markdown: string;
            version: string;
          };
          expect(parsed.markdown).toContain("[kept:1]");
          const res = await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: parsed.version,
              changes: [{ paragraph: "¶1", text }],
            },
          });
          const body = (res.content as { text: string }[])[0]?.text ?? "";
          if (shouldRefuse) {
            expect(res.isError, `${text} -> ${body}`).toBe(true);
            return body;
          }
          expect(res.isError, `${text}: ${body}`).not.toBe(true);
          return body;
        };

        for (const allowed of [
          "Revised first claim [kept:1]. Second claim.",
          "Second claim. First claim [kept:1].",
          "The second claim comes first. The first claim [kept:1] follows.",
          "Here is the view. First claim [kept:1]. Second claim.",
          "First. Claim [kept:1]. Second claim.",
          "First claim [kept:1], and second claim.",
        ]) {
          await proposeAndCheck(mind.id, resetEn, allowed, false);
        }
        for (const refusedText of [
          "First claim. Second claim [kept:1].",
          "Epsilon zeta. Eta theta [kept:1].",
        ]) {
          const msg = await proposeAndCheck(mind.id, resetEn, refusedText, true);
          expect(msg).toContain("[kept:1] belongs to the sentence it stands on.");
          expect(msg).not.toContain("Cite only with");
        }

        await core.updateSettings({ user: { language: "zh-CN" } });
        for (const allowedZh of [
          "成本下降。收入增长 [kept:1]。",
          "成本略有下降。今年收入增长 [kept:1]。",
          "概述如下。收入增长 [kept:1]。成本下降。",
          "收入。增长 [kept:1]。成本下降。",
          "收入增长 [kept:1]，成本下降。",
        ]) {
          await proposeAndCheck(zhMind.id, resetZh, allowedZh, false);
        }
        for (const refusedZh of [
          "收入增长。成本下降 [kept:1]。",
          "天气转晴。道路畅通 [kept:1]。",
        ]) {
          const msg = await proposeAndCheck(zhMind.id, resetZh, refusedZh, true);
          expect(msg).toContain("[kept:1] 属于它所在的那一句话。");
        }
      } finally {
        await agent.close().catch(() => {});
      }
    } finally {
      await core.close();
    }
  });
});

describe("Point 6: list_minds without a kept-inside Folder batches Note reads", () => {
  async function measureListMindsWithoutWall(noteCount: number) {
    const clock = manualClock();
    const { core, dataDir } = await startAgentsCore(
      scriptedModel(() => ({ text: "" })),
      { now: clock.now },
    );
    let agent: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
    try {
      await core.setAgentsEnabled(true);
      const open = await core.createLibraryGroup({ name: "Open", description: "" });
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const plainDoc = new Y.Doc();
      const plainP = new Y.XmlElement("paragraph");
      plainP.insert(0, [new Y.XmlText("Plain first line")]);
      plainDoc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [plainP]);
      const plainBytes = Y.encodeStateAsUpdate(plainDoc);

      const leftOutDoc = new Y.Doc();
      const leftOutP = new Y.XmlElement("paragraph");
      leftOutP.setAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE, false as unknown as string);
      leftOutP.insert(0, [new Y.XmlText("Hidden first line")]);
      leftOutDoc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [leftOutP]);
      const leftOutBytes = Y.encodeStateAsUpdate(leftOutDoc);

      db.transaction(() => {
        for (let i = 0; i < noteCount; i++) {
          const id = `untitled-${String(i).padStart(4, "0")}`;
          const isLeftOut = i === 0;
          db.run(
            `INSERT INTO minds (id, title, auto_title, folder_id, created_at, updated_at, edited_at)
             VALUES (?, '', ?, ?, ?, ?, ?)`,
            [id, isLeftOut ? "Hidden first line" : `Auto ${i}`, open.id, NOW, NOW, NOW],
          );
          db.run(
            `INSERT INTO mind_updates (id, mind_id, data, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, ?, NULL)`,
            [`mu-${i}`, id, isLeftOut ? leftOutBytes : plainBytes, NOW, NOW],
          );
        }
      });
      db.close();

      const conn = await core.connectAgent({
        name: "List AI",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const connected = await connectLegacyAgent(conn.launch);
      agent = connected;

      const measured = await countSqlReads(() =>
        connected.callTool({ name: "list_minds", arguments: {} }),
      );
      const payload = JSON.parse(
        (measured.result.content as { text: string }[])[0]?.text ?? "{}",
      ) as {
        folders: { id: string; minds: { id: string; title: string }[] }[];
      };
      const listed = payload.folders.find((f) => f.id === open.id)?.minds ?? [];
      return {
        total: measured.total,
        mindUpdates: measured.mindUpdates,
        hiddenTitle: listed.find((m) => m.id === "untitled-0000")?.title,
        plainTitle: listed.find((m) => m.id === "untitled-0001")?.title,
      };
    } finally {
      await agent?.close().catch(() => {});
      await core.close();
    }
  }

  test("SQLite reads do not scale per Note when no Folder keeps its work inside", {
    timeout: 60_000,
  }, async () => {
    await buildAgentShim();
    const small = await measureListMindsWithoutWall(20);
    const large = await measureListMindsWithoutWall(200);

    expect(small.hiddenTitle).toBe("Untitled");
    expect(small.plainTitle).toBe("Auto 1");
    expect(large.hiddenTitle).toBe("Untitled");
    expect(large.plainTitle).toBe("Auto 1");
    expect(large.mindUpdates).toBeLessThanOrEqual(small.mindUpdates + 5);
    expect(large.total).toBeLessThanOrEqual(small.total + 25);
  });

  test("failed save retried after listing another Note keeps left-out title hidden, and one edit in 200 Notes reads only that Note", {
    timeout: 60_000,
  }, async () => {
    await buildAgentShim();
    const clock = manualClock();
    const { core, dataDir } = await startAgentsCore(
      scriptedModel(() => ({ text: "" })),
      { now: clock.now },
    );
    let agent: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
    try {
      await core.setAgentsEnabled(true);
      const open = await core.createLibraryGroup({ name: "Open", description: "" });
      const noteA = await core.createMind({ title: "", folderId: open.id });
      const noteB = await core.createMind({ title: "", folderId: open.id });

      // Give noteB a plain first line and unload it so list_minds reads it from storage.
      const clientB = await connectToMind(core, noteB.id);
      writeMind(clientB, [
        { type: "paragraph", attrs: { id: "p-b" }, content: [{ type: "text", text: "Public B" }] },
      ]);
      await clientB.settled();
      await core.closeMind(noteB.id);

      // Open noteA, make its next mind_updates write fail once, and write a left-out first line.
      const clientA = await connectToMind(core, noteA.id);
      const failDb = openDatabase(join(dataDir, DATABASE_FILE));
      failDb.exec(
        `CREATE TRIGGER refuse_note_a BEFORE INSERT ON mind_updates
         WHEN NEW.mind_id = '${noteA.id}' BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
      );
      failDb.close();
      writeMind(clientA, [
        {
          type: "paragraph",
          attrs: { id: "p-a", [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
          content: [{ type: "text", text: "Secret draft line" }],
        },
      ]);
      await clientA.settled();
      expect((await core.unsavedChanges())?.mindIds).toContain(noteA.id);

      // List while noteA is still loaded with unsaved changes (seeds nothingLeftOut from storage).
      const conn = await core.connectAgent({
        name: "List AI",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const connected = await connectLegacyAgent(conn.launch);
      agent = connected;
      await connected.callTool({ name: "list_minds", arguments: {} });

      // Allow persistence, retry, unload noteA, and verify list_minds still hides its autoTitle.
      const okDb = openDatabase(join(dataDir, DATABASE_FILE));
      okDb.exec("DROP TRIGGER refuse_note_a");
      okDb.close();
      expect(await core.saveChangesAgain()).toBeNull();
      await core.closeMind(noteA.id);

      const afterRetry = await connected.callTool({ name: "list_minds", arguments: {} });
      const afterPayload = JSON.parse(
        (afterRetry.content as { text: string }[])[0]?.text ?? "{}",
      ) as { folders: { id: string; minds: { id: string; title: string }[] }[] };
      const mindsListed = afterPayload.folders.find((f) => f.id === open.id)?.minds ?? [];
      expect(mindsListed.find((m) => m.id === noteA.id)?.title).toBe("Untitled");
      expect(mindsListed.find((m) => m.id === noteB.id)?.title).toBe("Public B");

      // Now populate 200 untitled Notes, seed once, edit ONE Note, unload it, and measure reads.
      const bulkDb = openDatabase(join(dataDir, DATABASE_FILE));
      const plainDoc = new Y.Doc();
      const plainP = new Y.XmlElement("paragraph");
      plainP.insert(0, [new Y.XmlText("Plain bulk line")]);
      plainDoc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [plainP]);
      const plainBytes = Y.encodeStateAsUpdate(plainDoc);
      bulkDb.transaction(() => {
        for (let i = 0; i < 200; i++) {
          const id = `bulk-${String(i).padStart(4, "0")}`;
          bulkDb.run(
            `INSERT INTO minds (id, title, auto_title, folder_id, created_at, updated_at, edited_at)
             VALUES (?, '', ?, ?, ?, ?, ?)`,
            [id, `Bulk ${i}`, open.id, NOW, NOW, NOW],
          );
          bulkDb.run(
            `INSERT INTO mind_updates (id, mind_id, data, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, ?, NULL)`,
            [`bmu-${i}`, id, plainBytes, NOW, NOW],
          );
        }
      });
      bulkDb.close();

      // Warm cache on all 200 Notes.
      await connected.callTool({ name: "list_minds", arguments: {} });
      // Edit just ONE Note and unload it.
      const editedClient = await connectToMind(core, "bulk-0005");
      writeMind(editedClient, [
        {
          type: "paragraph",
          attrs: { id: "p-e" },
          content: [{ type: "text", text: "Edited bulk 5" }],
        },
      ]);
      await editedClient.settled();
      await core.closeMind("bulk-0005");

      // Next list_minds must read only that one edited Note (plus 1 pairing scan, no includeInContext rescan), NOT all 200.
      const afterEdit = await countSqlReads(() =>
        connected.callTool({ name: "list_minds", arguments: {} }),
      );
      expect(afterEdit.fullScans).toBeLessThanOrEqual(1);
      expect(afterEdit.mindUpdates).toBeLessThanOrEqual(10);
    } finally {
      await agent?.close().catch(() => {});
      await core.close();
    }
  });
});
