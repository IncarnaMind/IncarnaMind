/**
 * Own-AI citations (in Note replies, `propose_changes`, and `create_mind`) save their cited page
 * snapshots just as built-in Answers do (#4256).
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import {
  ALL_SHARED_ID,
  type CitationAttributes,
  type CoreAdapters,
  type NoteTurnEvent,
} from "../../src/core";
import { recordLandedCitations, recordReplyCitations } from "../../src/core/agents/citedPlaces";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { savedPage } from "../helpers/citedPages";
import { conversationFilesOn, fileCitation, filesFolderOf } from "../helpers/conversationFilesOn";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Tide tables", "Harbours publish the times of high water every year."] },
]);

const unusedModel = () => scriptedModel(() => ({ text: "unused" }));

async function callJson<T>(
  agent: Awaited<ReturnType<typeof connectLegacyAgent>>,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = await agent.callTool({ name, arguments: args });
  const content = (result.content as { type: string; text?: string }[] | undefined) ?? [];
  const text = content.find((item) => item.type === "text")?.text ?? "";
  if (result.isError) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text) as T;
}

function handleBefore(text: string, phrase: string): string {
  const at = text.indexOf(phrase);
  if (at < 0) throw new Error(`Phrase not found in passages: ${phrase}`);
  const match = text
    .slice(0, at)
    .match(/\[:\d+\.\d+[a-z]{2}\]/g)
    ?.at(-1);
  if (!match) throw new Error(`No handle before phrase: ${phrase}`);
  return match;
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

// protects=own-AI propose_changes, create_mind, and Note conversation replies schedule cited-page snapshots with no built-in model (#4256); fails_when=citations made by an outside agent never reach citedPages.citationsMade so readCitedPage stays null
test("own-AI propose_changes, create_mind, and Note replies all save cited PDF pages with no built-in model (conversation files switch off)", async () => {
  const kept = await createTempDataFolder();
  let replyHandle = "";
  let tidesDocId = "";
  const ownRunner: NonNullable<CoreAdapters["ownAi"]> = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    purge: async () => true,
    run: async (request) => {
      request.started?.();
      const conn = await connectLegacyAgent(request.server);
      const read = await callJson<{ passages: { text: string }[] }>(conn, "read_passages", {
        documentId: tidesDocId,
        cited: true,
      });
      replyHandle = handleBefore(
        read.passages.map((each) => each.text).join("\n"),
        "Harbours publish the times of high water every year.",
      );
      await conn.close();
      return { kind: "finished", reply: `Harbours publish tide tables ${replyHandle}.` };
    },
  };

  const { core, models } = await startAgentsCore(
    unusedModel(),
    {
      ownAi: ownRunner,
      conversationFiles: false,
      canvasFiles: createCanvasFiles(join(kept, "Canvases")),
    },
    { modelSetUp: false },
  );
  const folder = await createSourceFolder();
  const pdfPath = join(folder, "Tides.pdf");
  await writeFile(pdfPath, TIDES);
  const [tidesDoc] = await addAndProcess(core, [pdfPath], 60_000);
  if (!tidesDoc) throw new Error("Expected Tides.pdf to be added.");
  tidesDocId = tidesDoc.id;

  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  try {
    const read = await callJson<{ passages: { text: string }[] }>(agent, "read_passages", {
      documentId: tidesDoc.id,
      cited: true,
    });
    const allText = read.passages.map((each) => each.text).join("\n");
    const page1Handle = handleBefore(allText, "The Moon raises two bulges");
    const page2Handle = handleBefore(allText, "Spring tides happen at new moon");

    const firstCitationOf = (doc: ReturnType<typeof readMind>): CitationAttributes | undefined => {
      let found: CitationAttributes | undefined;
      doc.descendants((node) => {
        if (!found && node.type.name === "citation") {
          found = node.attrs as CitationAttributes;
        }
      });
      return found;
    };

    // 1. create_mind saves page 1.
    const created = await callJson<{ mindId: string }>(agent, "create_mind", {
      title: "Created by agent",
      markdown: `The Moon raises two bulges ${page1Handle}.`,
    });
    const createdClient = await connectToMind(core, created.mindId);
    const createdCite = firstCitationOf(readMind(createdClient));
    expect(createdCite?.pageFrom).toBe(1);
    if (!createdCite) throw new Error("Expected Citation from create_mind.");
    const page1 = await savedPage(core, createdCite);
    expect(page1.type).toBe("image/jpeg");
    expect(page1.text.some((run) => run.text.includes("The Moon raises two bulges"))).toBe(true);

    // 2. propose_changes saves page 2.
    const note = await core.createMind({ title: "Edited by agent" });
    await callJson(agent, "propose_changes", {
      mindId: note.id,
      changes: [{ paragraph: "¶0+", text: `Spring tides happen at new moon ${page2Handle}.` }],
    });
    const editedClient = await connectToMind(core, note.id);
    const editedCite = firstCitationOf(readMind(editedClient));
    expect(editedCite?.pageFrom).toBe(2);
    if (!editedCite) throw new Error("Expected Citation from propose_changes.");
    const page2 = await savedPage(core, editedCite);
    expect(page2.type).toBe("image/jpeg");
    expect(page2.text.some((run) => run.text.includes("Spring tides happen"))).toBe(true);

    // 3. Note conversation reply saves page 3.
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));
    await core.askInNote({ mindId: note.id, words: "When do harbours publish tables?" });
    await expect
      .poll(() => events.some((event) => event.state !== "working"), { timeout: 10_000 })
      .toBe(true);
    const turns = await core.noteTurnsForMind(note.id);
    const replyCite = turns[0]?.citations?.[0]?.citation;
    expect(replyHandle).toBeTruthy();
    expect(replyCite?.pageFrom).toBe(3);
    if (!replyCite) throw new Error("Expected Citation from Note reply.");
    const page3 = await savedPage(core, replyCite);
    expect(page3.type).toBe("image/jpeg");
    expect(page3.text.some((run) => run.text.includes("Harbours publish"))).toBe(true);
    expect(models.specs).toHaveLength(0);
  } finally {
    await agent.close();
  }
}, 60_000);

test("standing MCP create_mind and propose_changes still save cited PDF pages with conversation files on, and conversation report_check resolves page 3 with no built-in model", async () => {
  const kept = await createTempDataFolder();
  let noteId = "";
  const ownRunner: NonNullable<CoreAdapters["ownAi"]> = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    purge: async () => true,
    run: async (request) => {
      request.started?.();
      const folder = filesFolderOf(request);
      if (!folder) throw new Error("Expected conversation files folder.");
      const cited = await fileCitation(
        folder,
        "Harbours publish the times of high water every year.",
      );
      if (!cited) throw new Error("Expected mirrored Tides file to hold page 3 quote.");
      const conn = await connectLegacyAgent(request.server);
      try {
        const task = await callJson<{ task: string; sentences: { n: number }[] }>(
          conn,
          "check_mind_yourself",
          { mindId: noteId },
        );
        await callJson(conn, "report_check", {
          mindId: noteId,
          task: task.task,
          results: [
            {
              n: task.sentences[0]?.n ?? 1,
              verdict: "supported",
              cites: [cited],
            },
          ],
        });
      } finally {
        await conn.close();
      }
      return { kind: "finished", reply: "Checked." };
    },
  };

  const { core, models } = await startAgentsCore(
    unusedModel(),
    {
      ...(await conversationFilesOn(ownRunner)),
      canvasFiles: createCanvasFiles(join(kept, "Canvases")),
    },
    { modelSetUp: false },
  );
  const folder = await createSourceFolder();
  const pdfPath = join(folder, "Tides.pdf");
  await writeFile(pdfPath, TIDES);
  const [tidesDoc] = await addAndProcess(core, [pdfPath], 60_000);
  if (!tidesDoc) throw new Error("Expected Tides.pdf to be added.");

  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  try {
    const read = await callJson<{ passages: { text: string }[] }>(agent, "read_passages", {
      documentId: tidesDoc.id,
      cited: true,
    });
    const allText = read.passages.map((each) => each.text).join("\n");
    const page1Handle = handleBefore(allText, "The Moon raises two bulges");
    const page2Handle = handleBefore(allText, "Spring tides happen at new moon");

    const firstCitationOf = (doc: ReturnType<typeof readMind>): CitationAttributes | undefined => {
      let found: CitationAttributes | undefined;
      doc.descendants((node) => {
        if (!found && node.type.name === "citation") {
          found = node.attrs as CitationAttributes;
        }
      });
      return found;
    };

    // 1. Standing MCP create_mind saves page 1.
    const created = await callJson<{ mindId: string }>(agent, "create_mind", {
      title: "Created by agent on files path",
      markdown: `The Moon raises two bulges ${page1Handle}.`,
    });
    const createdClient = await connectToMind(core, created.mindId);
    const createdCite = firstCitationOf(readMind(createdClient));
    expect(createdCite?.pageFrom).toBe(1);
    if (!createdCite) throw new Error("Expected Citation from create_mind.");
    const page1 = await savedPage(core, createdCite);
    expect(page1.type).toBe("image/jpeg");
    expect(page1.text.some((run) => run.text.includes("The Moon raises two bulges"))).toBe(true);

    // 2. Standing MCP propose_changes saves page 2.
    const editedNote = await core.createMind({ title: "Edited by agent on files path" });
    await callJson(agent, "propose_changes", {
      mindId: editedNote.id,
      changes: [{ paragraph: "¶0+", text: `Spring tides happen at new moon ${page2Handle}.` }],
    });
    const editedClient = await connectToMind(core, editedNote.id);
    const editedCite = firstCitationOf(readMind(editedClient));
    expect(editedCite?.pageFrom).toBe(2);
    if (!editedCite) throw new Error("Expected Citation from propose_changes.");
    const page2 = await savedPage(core, editedCite);
    expect(page2.type).toBe("image/jpeg");
    expect(page2.text.some((run) => run.text.includes("Spring tides happen"))).toBe(true);

    // 3. Note conversation report_check resolves a { file, quote } citation to page 3 with no model.
    const note = await core.createMind({ title: "Checked on files path" });
    noteId = note.id;
    const noteClient = await connectToMind(core, note.id);
    const { note: noteBlock, writeMind } = await import("../helpers/minds");
    writeMind(noteClient, [noteBlock("Harbours publish the times of high water every year.")]);
    await noteClient.settled();

    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));
    await core.askInNote({ mindId: note.id, words: "Check this Note." });
    await expect
      .poll(() => events.some((event) => event.state === "landed"), { timeout: 10_000 })
      .toBe(true);

    const doc = readMind(noteClient);
    let checkedCite: CitationAttributes | undefined;
    doc.descendants((node) => {
      if (!checkedCite && node.type.name === "text") {
        const mark = node.marks.find((m) => m.type.name === "claimCheck");
        const first = mark?.attrs?.evidence as CitationAttributes | null | undefined;
        if (first) checkedCite = first;
      }
    });
    expect(checkedCite?.pageFrom).toBe(3);
    expect(models.specs).toHaveLength(0);
  } finally {
    await agent.close();
  }
}, 60_000);

test("cited-page recording errors are handed to onError instead of failing completed writes", () => {
  const boom = new Error("cited_pages transaction failed");
  const reported: unknown[] = [];
  const throwing = () => {
    throw boom;
  };
  const tokens = new Map([
    [
      "t1",
      {
        cited: {
          attributes: {
            documentId: "doc-1",
            contentHash: "hash-1",
            pageFrom: 1,
            pageTo: 1,
            location: null,
          },
          minted: { documentId: "doc-1", quote: "quote", pageFrom: 1 },
          citable: true,
        },
      },
    ],
  ]);
  expect(() =>
    recordLandedCitations(tokens, throwing, (error) => reported.push(error)),
  ).not.toThrow();
  expect(() =>
    recordReplyCitations(
      [{ documentId: "doc-1", contentHash: "hash-1", pageFrom: 1, pageTo: 1, location: null }],
      "text",
      "pair-1",
      () => null,
      throwing,
      (error) => reported.push(error),
    ),
  ).not.toThrow();
  expect(reported).toEqual([boom, boom]);
});
