import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";
import {
  type CitationAttributes,
  type Core,
  DATABASE_FILE,
  GENERATED_MARK,
  MIND_COMMENTS_FIELD,
  MIND_CONTENT_FIELD,
  MIND_FIGURE_RUNS_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  MIND_SETTINGS_FIELD,
  MIND_SIGN_OFFS_FIELD,
} from "../../src/core";
import { indexText } from "../../src/core/conversations/search";
import { openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { citationState } from "../../src/shared/citations";
import { pendingProposals } from "../../src/shared/proposals";
import { createTempDataFolder } from "./core";
import { addAndProcess, createSourceFolder, linkAndProcess, writeSourceFile } from "./documents";
import {
  type ConversationArtifacts,
  createConversationRuntime,
  seedConversationFilesAndPictures,
} from "./getBackConversationFiles";
import { KeptInsideWorld } from "./keptInsideWorld";
import { connectToMind } from "./mindClient";
import { editMind, heading, note, readMind } from "./minds";
import { xlsxOf } from "./office";
import { buildPdf } from "./pdf";
import { random } from "./random";
import { seedDocumentTag, seedTag } from "./tags";
import { paragraph, wordFile } from "./word";

const QUOTE = "The harbour counted 412 boats in March.";
const CHINESE = "港口在三月记录了四百一十二艘船。";

function shownBlocks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shownBlocks);
  if (value === null || typeof value !== "object") return value;
  const object = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, shownBlocks(item)]),
  );
  if (object.type === "citation" && object.attrs && typeof object.attrs === "object") {
    const { id: _id, ...attrs } = object.attrs as Record<string, unknown>;
    object.attrs = attrs;
  }
  return object;
}

function earlierConversation(dataDir: string, folderId: string, pdf: { id: string; name: string }) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const id = randomUUID();
  const question = randomUUID();
  const at = "2026-10-06T09:00:00.000Z";
  const text = "What did the harbour count?";
  try {
    db.run(
      `INSERT INTO conversations (id, title, auto_title, folder_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
      [id, "Harbour conversation", text, folderId, at, at],
    );
    const conversation = db.get<{ seq: number }>("SELECT seq FROM conversations WHERE id = ?", [
      id,
    ]);
    if (!conversation) throw new Error("The conversation was not made.");
    db.run("INSERT INTO conversations_fts (rowid, text) VALUES (?, ?)", [
      BigInt(conversation.seq),
      indexText("Harbour conversation"),
    ]);
    db.run(
      `INSERT INTO conversation_messages (id, conversation_id, position, kind, text, quotes, created_at, updated_at)
      VALUES (?, ?, 1, 'question', ?, ?, ?, ?)`,
      [
        question,
        id,
        text,
        JSON.stringify([
          {
            documentId: pdf.id,
            documentName: pdf.name,
            quote: QUOTE,
            pageFrom: 1,
            pageTo: 1,
            location: { kind: "page", from: 1, to: 1 },
            check: "found",
            checkReason: null,
          },
        ]),
        at,
        at,
      ],
    );
    const message = db.get<{ seq: number }>("SELECT seq FROM conversation_messages WHERE id = ?", [
      question,
    ]);
    if (!message) throw new Error("The question was not made.");
    db.run("INSERT INTO conversation_messages_fts (rowid, text) VALUES (?, ?)", [
      BigInt(message.seq),
      indexText(text),
    ]);
    return id;
  } finally {
    db.close();
  }
}

/** One made-up Library; its source files are outside its data folder. */
export async function makeGetBackLibrary(seed: number) {
  const dataDir = await createTempDataFolder();
  const sourceDir = await createSourceFolder();
  const conversationsDir = await createSourceFolder();
  const outDir = await createTempDataFolder();
  const judge = process.env.GET_BACK_JUDGE === "1";
  const runtime = createConversationRuntime(conversationsDir, outDir, QUOTE, judge);
  const core = await runtime.startInitial(dataDir);
  const world = new KeptInsideWorld(seed, random(seed), core, sourceDir);
  await world.init();
  const paths = [
    await writeSourceFile(sourceDir, `Report-${seed}.pdf`, buildPdf([{ lines: [QUOTE] }])),
    await writeSourceFile(sourceDir, `Record-${seed}.docx`, wordFile({ body: paragraph(QUOTE) })),
    await writeSourceFile(
      sourceDir,
      `Ledger-${seed}.xlsx`,
      xlsxOf([
        {
          name: "Boats",
          rows: [
            ["Count", 412],
            ["March", 412],
          ],
        },
      ]),
    ),
    await writeSourceFile(
      sourceDir,
      `Call-${seed}.vtt`,
      `WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n${QUOTE}\n`,
    ),
  ];
  const documents = await addAndProcess(core, paths);
  if (documents.length !== paths.length) throw new Error(`seed ${seed}: missing Documents`);
  const linked = await createSourceFolder();
  await writeSourceFile(linked, `Linked-${seed}.md`, `# Linked\n\n${QUOTE}\n`);
  await linkAndProcess(core, linked);
  const tag = seedTag(dataDir, { name: `Earlier tag ${seed}` });
  const pdf = documents[0];
  if (!pdf) throw new Error(`seed ${seed}: missing PDF`);
  seedDocumentTag(dataDir, pdf.id, tag.id);
  await core.createAnnotation({
    documentId: pdf.id,
    parts: [{ unit: 1, text: QUOTE }],
    colour: "yellow",
    note: CHINESE,
  });

  const target = world.notes.get("noteOpen");
  if (!target) throw new Error(`seed ${seed}: missing Note`);
  const folder = world.folders.get("openFolder");
  if (!folder) throw new Error(`seed ${seed}: missing Folder`);
  const artifacts: ConversationArtifacts = await seedConversationFilesAndPictures({
    seed,
    core,
    dataDir,
    sourceDir,
    targetMindId: target.id,
    folderId: folder.id,
    quote: QUOTE,
    conversationsDir,
    outDir,
    setTurnAct: runtime.setTurnAct,
    reopen: runtime.reopen,
    cleanupTempDirs: runtime.cleanupTempDirs,
  });
  const conversation = earlierConversation(dataDir, folder.id, pdf);
  const client = await connectToMind(core, target.id);
  const cited: JSONContent[] = [];
  for (const document of documents) {
    const pages = (await core.readDocumentText(document.id)).pages;
    const page = pages.find((each) => each.text.includes(document.kind === "xlsx" ? "412" : QUOTE));
    if (!page) throw new Error(`seed ${seed}: ${document.name} has no expected words`);
    const quote = document.kind === "xlsx" ? "March\t412" : QUOTE;
    const attrs = await core.citeSelection({
      documentId: document.id,
      parts: [{ unit: page.page, text: quote }],
    });
    if (attrs.check !== "found")
      throw new Error(
        `seed ${seed}: Citation of ${document.name} not found: ${JSON.stringify({ attrs, page })}`,
      );
    cited.push({
      type: "citation",
      attrs: { ...attrs, documentId: document.id, documentName: document.name },
    });
  }
  const proposal = { id: randomUUID(), request: randomUUID(), target: "x" };
  const rejected = { id: randomUUID(), request: randomUUID(), target: "x" };
  const checked = note(QUOTE);
  editMind(client, (blocks) => [
    heading(1, `Harbour ${seed} 港口`),
    checked,
    note(CHINESE),
    {
      type: "paragraph",
      content: [{ type: "text", text: "AI wrote these words.", marks: [{ type: GENERATED_MARK }] }],
    },
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "Waiting change",
          marks: [{ type: "proposalInsert", attrs: proposal }, { type: GENERATED_MARK }],
        },
      ],
    },
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "Another waiting change",
          marks: [{ type: "proposalInsert", attrs: rejected }, { type: GENERATED_MARK }],
        },
      ],
    },
    { type: "paragraph", content: cited },
    {
      type: "table",
      attrs: { id: randomUUID() },
      content: [
        {
          type: "tableRow",
          content: [
            { type: "tableHeader", attrs: { colspan: 2, rowspan: 1 }, content: [note("March")] },
          ],
        },
        {
          type: "tableRow",
          content: [
            { type: "tableCell", content: [note("Boats")] },
            { type: "tableCell", content: [note("412")] },
          ],
        },
      ],
    },
    {
      type: "picture",
      attrs: { src: artifacts.pastedPictureDataUrl, alt: "Pasted harbour chart" },
    },
    {
      type: "picture",
      attrs: { src: artifacts.droppedPictureDataUrl, alt: "Dropped jetty photo" },
    },
    ...blocks,
  ]);
  await client.settled();
  if (judge) {
    const blockId = String(checked.attrs?.id);
    const result = await core.checkSentences({
      requestId: randomUUID(),
      mindId: target.id,
      action: "check-against-documents",
      from: { blockId, offset: 0 },
      to: { blockId, offset: QUOTE.length },
      allDocuments: true,
    });
    if (result.kind !== "checked" || result.checked !== 1)
      throw new Error(`seed ${seed}: scripted Check did not finish: ${JSON.stringify(result)}`);
    await client.settled();
    if (
      !claimSpans(readMind(client), null).some(
        ({ sentence, check }) => sentence.text === QUOTE && check.state === "supported",
      )
    )
      throw new Error(`seed ${seed}: scripted Check left no Supported mark`);
  }
  return {
    core,
    dataDir,
    sourceDir,
    world,
    target: target.id,
    pdf: pdf.id,
    linked,
    tag: tag.id,
    conversation,
    artifacts,
  };
}

/** Reads the same public data a Note and Library window use, with no timestamps of an edit. */
export async function getBackReading(core: Core) {
  const [minds, documents, library, tags, conversations, kept, linked, canvases, noteConvs] =
    await Promise.all([
      core.listMinds(),
      core.listDocuments(),
      core.getLibrary(),
      core.listTags(),
      core.listConversations(),
      core.listKeptCitationTexts(),
      core.listLinkedFolders(),
      core.listCanvases(),
      core.noteConversations(),
    ]);
  const notes = [];
  for (const mind of [...minds].sort((a, b) => a.id.localeCompare(b.id))) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, (await core.openMind(mind.id)).state);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const parsed = readMind({ blocks });
    const citations: unknown[] = [];
    parsed.descendants((node) => {
      if (node.type.name !== "citation") return;
      const attrs = node.attrs as Partial<CitationAttributes>;
      const check = citationState(attrs, documents, kept);
      citations.push({
        quote: attrs.quote,
        documentId: attrs.documentId,
        check: check.check,
        reason: check.reason,
      });
    });
    notes.push({
      id: mind.id,
      title: mind.title,
      folderId: mind.folderId,
      blocks: shownBlocks(parsed.toJSON()),
      comments: doc.getMap(MIND_COMMENTS_FIELD).toJSON(),
      figureRuns: doc.getMap(MIND_FIGURE_RUNS_FIELD).toJSON(),
      signOffs: doc.getMap(MIND_SIGN_OFFS_FIELD).toJSON(),
      proposalRequests: doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).toJSON(),
      settings: doc.getMap(MIND_SETTINGS_FIELD).toJSON(),
      citations,
      proposals: pendingProposals(blocks),
      checkpoints: (await core.listCheckpoints(mind.id)).checkpoints.map(
        ({ id, name, reason }) => ({ id, name, reason }),
      ),
    });
    doc.destroy();
  }
  const files = [];
  for (const document of [...documents].sort((a, b) => a.id.localeCompare(b.id))) {
    files.push({
      id: document.id,
      name: document.name,
      kind: document.kind,
      hash: document.contentHash,
      text: (await core.readDocumentText(document.id)).pages.map(({ text }) => text),
      highlights: (await core.listAnnotations(document.id)).map(
        ({ id, quote, colour, note, check }) => ({ id, quote, colour, note, check }),
      ),
    });
  }
  return {
    notes,
    mindOrder: minds.map(({ id }) => id),
    files,
    fileOrder: documents.map(({ id }) => id),
    folders: library.groups.map(({ id, name, parentId, keepInside }) => ({
      id,
      name,
      parentId,
      keepInside,
    })),
    assignments: [...library.assignments].sort((a, b) => a.documentId.localeCompare(b.documentId)),
    tags: tags.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id)),
    linked: linked
      .map(({ id, path, folderId, status, layout }) => ({ id, path, folderId, status, layout }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    conversations: await Promise.all(
      conversations.map(async ({ id }) => {
        const value = await core.getConversation(id);
        const { updatedAt: _updated, ...conversation } = value.conversation;
        return { conversation, messages: value.messages };
      }),
    ),
    tagsOnDocuments: await Promise.all(
      tags.map(async ({ id }) => ({
        id,
        documents: (await core.listDocuments({ tagId: id })).map((document) => document.id).sort(),
      })),
    ),
    search: (await core.searchDocumentText("harbour counted"))
      .map(({ documentId }) => documentId)
      .sort(),
    noteSearch: (await core.searchMinds("harbour counted")).map(({ mindId }) => mindId).sort(),
    conversationSearch: (await core.searchConversations("harbour count"))
      .map(({ conversation }) => conversation.id)
      .sort(),
    canvases: await Promise.all(
      [...canvases]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(async (canvas) => ({
          id: canvas.id,
          title: canvas.title,
          folderId: canvas.folderId,
          version: canvas.version,
          versions: (await core.listCanvasVersions(canvas.id)).map(
            ({ number, title, restoredFrom }) => ({ number, title, restoredFrom }),
          ),
        })),
    ),
    noteConversations: await Promise.all(
      [...noteConvs]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(async (conv) => ({
          id: conv.id,
          title: conv.title,
          turns: (await core.noteConversation(conv.id)).map(
            ({ id, mindId, request, reply, outcome }) => ({
              id,
              mindId,
              request,
              reply,
              outcome,
            }),
          ),
        })),
    ),
  };
}
