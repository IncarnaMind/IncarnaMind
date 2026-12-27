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
): Promise<{ result: T; total: number; mindUpdates: number }> {
  let total = 0;
  let mindUpdates = 0;
  const origGet = StatementSync.prototype.get;
  const origAll = StatementSync.prototype.all;
  const origIter = StatementSync.prototype.iterate;
  const bump = (stmt: StatementSync) => {
    total++;
    if (stmt.sourceSQL.includes("mind_updates")) mindUpdates++;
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
    return { result, total, mindUpdates };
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
      };
      expect(afterAddCol.markdown).toContain("| --- | ---: | ---: |");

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

      // Moving [1] from first sentence to second sentence must be refused.
      replies.push("First claim. Second claim [1].");
      const moved = await core.editWithAi({
        ...wholeMind(client, mind.id, ""),
        action: "improve",
        requestId: randomUUID(),
      });
      expect(moved.kind).toBe("not-placed");

      // Full-paragraph rewrite moving [1] to sentence 2 (leaving keyed deletion marks) must also be refused.
      replies.push("Epsilon zeta. Eta theta [1].");
      const fullRewriteMoved = await core.editWithAi({
        ...wholeMind(client, mind.id, ""),
        action: "improve",
        requestId: randomUUID(),
      });
      expect(fullRewriteMoved.kind).toBe("not-placed");

      // Keeping [1] on its sentence while editing words must still succeed.
      replies.push("Revised first claim [1]. Second claim.");
      const kept = await core.editWithAi({
        ...wholeMind(client, mind.id, ""),
        action: "improve",
        requestId: randomUUID(),
      });
      expect(kept.kind).toBe("proposed");

      // Chinese paragraph without spaces after 。: moving [1] to sentence 2 must be refused.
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
      replies.push("天气转晴。道路畅通 [1]。");
      const zhMoved = await core.editWithAi({
        ...wholeMind(zhClient, zhMind.id, ""),
        action: "improve",
        requestId: randomUUID(),
      });
      expect(zhMoved.kind).toBe("not-placed");

      // Also verify propose_changes refuses moving a kept withheld Citation ([kept:1]).
      await core.setAgentsEnabled(true);
      client.doc.transact(() =>
        decideProposals(client.doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "reject"),
      );
      await client.settled();
      const conn = await core.connectAgent({
        name: "Claude Code",
        folderIds: [open.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(conn.launch);
      try {
        await buildAgentShim();
        const read = await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true },
        });
        const parsed = JSON.parse((read.content as { text: string }[])[0]?.text ?? "{}") as {
          markdown: string;
          version: string;
        };
        expect(parsed.markdown).toContain("[kept:1]");
        const movedByAgent = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: parsed.version,
            changes: [{ paragraph: "¶1", text: "First claim. Second claim [kept:1]." }],
          },
        });
        expect(movedByAgent.isError).toBe(true);
        const keptByAgent = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: parsed.version,
            changes: [{ paragraph: "¶1", text: "Revised first claim [kept:1]. Second claim." }],
          },
        });
        expect(keptByAgent.isError).not.toBe(true);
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
});
