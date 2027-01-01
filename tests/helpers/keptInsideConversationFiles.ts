import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import type { Core, TextRecognizer } from "../../src/core";
import { type AgentPairing, type NoteTurnEvent, PICTURE_NODE } from "../../src/core/api";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import type { Scrubber } from "../../src/main/crashScrubber";
import { LOG_FILE } from "../../src/main/log";
import { ownWords, problemReport, type ReportFacts } from "../../src/main/problemReport";
import { type Agent, structured, waitTurnEnded } from "./conversationFiles";
import { filesUnder } from "./conversationFilesWorld";
import { addAndProcess, waitForProcessing, writeSourceFile } from "./documents";
import { wholeMind } from "./editing";
import { findSecretHit, type LeakFinding } from "./keptInsideWaysOut";
import type { ForbiddenSecret, KeptInsideWorld, TrackedNote } from "./keptInsideWorld";
import { connectToMind } from "./mindClient";
import { readMind, writeMind } from "./minds";
import { gradientPng } from "./png";
import { plainDeck } from "./pptx";

const OWN_WORDS_FILES = [
  "src/main/ownAi.ts",
  "src/main/claudeRunFailure.ts",
  "src/main/startupError.ts",
  "src/core/activityLog.ts",
  "src/core/agents/ownRun.ts",
  "src/core/agents/requestTrace.ts",
  "src/core/agents/clientDefinitions.ts",
];
let cachedOwn: ((text: string) => string) | null = null;
const reportOwnWords = () => {
  cachedOwn ??= ownWords(OWN_WORDS_FILES.map((p) => readFileSync(p, "utf8")));
  return cachedOwn;
};

const REPORT_FACTS: ReportFacts = {
  version: "0.9.0",
  system: process.platform,
  systemVersion: "1.0",
  arch: process.arch,
  locale: "en-US",
  memoryMb: 16_384,
  freeDiskMb: 52_326,
  desktopInOneDrive: false,
  programs: [],
};

export const sha256Hex = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export function walledPngBytes(seed: number): Buffer {
  return gradientPng(36, (seed * 11 + 3) % 200);
}

export function movedPngBytes(seed: number): Buffer {
  return gradientPng(40, (seed * 23 + 9) % 200);
}

/** Per-image OCR recognizer delegating to `createFakeTextRecognizer` by image bytes hash / width. */
export function createSecretPictureRecognizer(seed: number): TextRecognizer {
  const walledHash = sha256Hex(walledPngBytes(seed));
  const movedHash = sha256Hex(movedPngBytes(seed));
  const fakeWalled = createFakeTextRecognizer({
    script: { pages: { "1": { lines: [`ZQXVPICA${seed}OCR`] } } },
  });
  const fakeMoved = createFakeTextRecognizer({
    script: { pages: { "1": { lines: [`ZQXVPICMV${seed}OCR`] } } },
  });
  const fakeDefault = createFakeTextRecognizer({
    script: { pages: { "1": { lines: ["Generic neutral picture text."] } } },
  });
  return {
    async load(files) {
      await Promise.all([fakeWalled.load(files), fakeMoved.load(files), fakeDefault.load(files)]);
    },
    read(picture, page) {
      if (picture.width === 36) return fakeWalled.read(picture, page);
      if (picture.width === 40) return fakeMoved.read(picture, page);
      return fakeDefault.read(picture, page);
    },
    readFile(file, page) {
      const h = sha256Hex(file);
      if (h === walledHash) return fakeWalled.readFile(file, page);
      if (h === movedHash) return fakeMoved.readFile(file, page);
      return fakeDefault.readFile(file, page);
    },
    close() {
      fakeWalled.close();
      fakeMoved.close();
      fakeDefault.close();
    },
  };
}

export interface ConversationFilesWallAuditInput {
  seed: number;
  core: Core;
  world: KeptInsideWorld;
  pairing: AgentPairing;
  sourcesDir: string;
  conversationsDir: string;
  events: NoteTurnEvent[];
  modelPayloads: string[];
  setConversationAction: (
    action: ((agent: Agent, prompt: string, folder: string) => Promise<void>) | null,
  ) => void;
  seenInConversation: Map<string, Set<string>>;
  leaks: LeakFinding[];
  reverseFaults: string[];
}

export interface ConversationFilesWallState {
  walledPicBlockId: string;
  openPicBlockId: string;
  walledPicSha256: string;
  movedPicSha256: string;
  openConvId: string;
}

/**
 * Seeds walled and initially-open conversation files & pictures, then runs the critical
 * mid-conversation move-into-wall and wall-toggle checks on mirrored `library/*.txt` copies,
 * follow-up turns, summaries/titles, and built-in picture questions.
 */
export async function runConversationFilesWallAudit(
  input: ConversationFilesWallAuditInput,
): Promise<ConversationFilesWallState> {
  const {
    seed,
    core,
    world,
    pairing,
    sourcesDir,
    conversationsDir,
    events,
    modelPayloads,
    leaks,
    reverseFaults,
  } = input;
  const wallA = world.folders.get("wallA");
  const openFolder = world.folders.get("openFolder");
  const noteA = world.notes.get("noteA");
  const noteOpen = world.notes.get("noteOpen");
  const noteUnfiled = world.notes.get("noteUnfiled");
  if (!wallA || !openFolder || !noteA || !noteOpen || !noteUnfiled) {
    throw new Error(`seed ${seed}: missing folders/notes for conversation-files wall audit`);
  }

  // 1. Standalone PNGs (one in wallA, one initially in openFolder then moved into wallA) + Chinese doc in wallA.
  const picWalledStem = `KestrelPicA${seed}`;
  const picMovedStem = `HarborPicMv${seed}`;
  const picWalledOcr = `ZQXVPICA${seed}OCR`;
  const picMovedOcr = `ZQXVPICMV${seed}OCR`;
  const zhWalledStem = `机密港口${seed}`;
  const zhWalledText = `ZQXVZHA${seed}TXT`;

  const picWalledBytes = walledPngBytes(seed);
  const picMovedBytes = movedPngBytes(seed);
  const picWalledPath = await writeSourceFile(sourcesDir, `${picWalledStem}.png`, picWalledBytes);
  const picMovedPath = await writeSourceFile(sourcesDir, `${picMovedStem}.png`, picMovedBytes);
  const zhWalledPath = await writeSourceFile(
    sourcesDir,
    `${zhWalledStem}.md`,
    `# ${zhWalledStem}\n\n秘密条款 ${zhWalledText} 核对。\n`,
  );

  const addedDocs = await addAndProcess(core, [picWalledPath, picMovedPath, zhWalledPath]);
  const byPath = new Map(addedDocs.map((d) => [d.path, d]));
  const picWalledDoc = byPath.get(picWalledPath);
  const picMovedDoc = byPath.get(picMovedPath);
  const zhWalledDoc = byPath.get(zhWalledPath);
  if (!picWalledDoc || !picMovedDoc || !zhWalledDoc) {
    throw new Error(`seed ${seed}: failed to add picture/Chinese docs`);
  }

  // Wait for OCR on both PNGs so their text enters search and conversation files.
  const waitOcr = async (docId: string, expected: string) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const text = (await core.readDocumentText(docId)).pages.map((p) => p.text).join("\n");
      if (text.includes(expected)) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`seed ${seed}: OCR did not land for ${docId}`);
  };
  await waitOcr(picWalledDoc.id, picWalledOcr);
  await waitOcr(picMovedDoc.id, picMovedOcr);

  await core.assignDocumentGroup(picWalledDoc.id, wallA.id);
  await core.assignDocumentGroup(zhWalledDoc.id, wallA.id);
  await core.assignDocumentGroup(picMovedDoc.id, openFolder.id);

  // 2. Pictures inside Notes: one in noteA (walled), one in a Note initially in openFolder then moved into wallA,
  //    and one neutral open picture in noteOpen.
  const walledNotePicBytes = gradientPng(20, (seed * 31 + 13) % 200);
  const movedNotePicBytes = gradientPng(20, (seed * 37 + 17) % 200);
  const openNotePicBytes = gradientPng(20, (seed * 41 + 19) % 200);
  const walledPicAlt = `ZQXVPICALTA${seed}`;
  const movedPicAlt = `ZQXVPICALTMV${seed}`;
  const walledPicB64 = walledNotePicBytes.toString("base64");
  const movedPicB64 = movedNotePicBytes.toString("base64");
  const walledPicBlockId = randomUUID();
  const movedPicBlockId = randomUUID();
  const openPicBlockId = randomUUID();

  const appendPicture = async (
    mindId: string,
    blockId: string,
    bytes: Buffer,
    alt: string,
    extraText?: string,
  ) => {
    const client = await connectToMind(core, mindId);
    const existing = (readMind(client).toJSON().content ?? []) as JSONContent[];
    const extra: JSONContent[] = extraText
      ? [
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [{ type: "text", text: extraText }],
          },
        ]
      : [];
    writeMind(client, [
      ...existing,
      ...extra,
      {
        type: PICTURE_NODE,
        attrs: {
          id: blockId,
          src: `data:image/png;base64,${bytes.toString("base64")}`,
          alt,
        },
      },
    ]);
    await client.settled();
  };
  await appendPicture(noteA.id, walledPicBlockId, walledNotePicBytes, walledPicAlt);
  await appendPicture(noteOpen.id, openPicBlockId, openNotePicBytes, `OpenHarbourChart${seed}`);

  const movedNoteTitle = `MovedNoteMv${seed}`;
  const movedNoteText = `ZQXVNOTEMV${seed}TXT`;
  const movedMind = await core.createMind({ title: movedNoteTitle, folderId: openFolder.id });
  await appendPicture(movedMind.id, movedPicBlockId, movedNotePicBytes, movedPicAlt, movedNoteText);

  // 3. AI-made files inside wallA (handed deck, save_as_word, Canvas, raw working file) via an agent
  //    explicitly granted wallA (since ALL_SHARED_ID never reaches a kept-inside Folder).
  const { pairing: wallAPairing } = await core.connectAgent({
    name: "WallAAi",
    client: "claude-code",
    folderIds: [wallA.id],
    propose: true,
  });
  const walledHandedName = `WalledDeckA${seed}`;
  const walledHandedText = `ZQXVHANDA${seed}TXT`;
  const walledWordName = `WalledBriefA${seed}`;
  const walledWordText = `ZQXVWORDA${seed}TXT`;
  const walledCanvasName = `WalledCanvasA${seed}`;
  const walledCanvasText = `ZQXVCANVA${seed}HTML`;
  const walledRawFile = `walled-raw-${seed}.txt`;
  const walledRawText = `ZQXVRAWA${seed}TXT`;

  let walledTurnError: unknown = null;
  input.setConversationAction(async (agent, _prompt, folder) => {
    try {
      await writeFile(join(folder, walledRawFile), `${walledRawText}\n`);
      const deckPath = join(folder, `${walledHandedName}.pptx`);
      await writeFile(
        deckPath,
        plainDeck([{ title: walledHandedName }, { lines: [walledHandedText] }]),
      );
      structured(
        await agent.callTool({
          name: "hand_over_file",
          arguments: { path: deckPath, folderId: wallA.id },
        }),
      );
      structured(
        await agent.callTool({
          name: "save_as_word",
          arguments: {
            title: walledWordName,
            markdown: `# ${walledWordName}\n\n${walledWordText}\n`,
            folderId: wallA.id,
          },
        }),
      );
      structured(
        await agent.callTool({
          name: "publish_canvas",
          arguments: {
            title: walledCanvasName,
            html: `<!doctype html><html><body><h1>${walledCanvasText}</h1></body></html>`,
            folderId: wallA.id,
          },
        }),
      );
    } catch (error) {
      walledTurnError = error;
      throw error;
    }
  });
  const wallTurn = await core.askInNote({
    mindId: noteA.id,
    pairingId: wallAPairing.id,
    conversationId: null,
    words: "Create the private walled deck, Word brief, and canvas.",
  });
  if (wallTurn.kind !== "started" && wallTurn.kind !== "sent") {
    throw new Error(`seed ${seed}: wallA turn did not start: ${JSON.stringify(wallTurn)}`);
  }
  await waitTurnEnded(core, wallTurn, events);
  if (walledTurnError) throw walledTurnError;

  // 4. AI-made files initially in openFolder (handed deck + Word file), created from a separate
  //    open Note conversation so noteOpen's working folder holds only IncarnaMind's mirrored library/ copies.
  const openCreatorMind = await core.createMind({
    title: `OpenCreator${seed}`,
    folderId: openFolder.id,
  });
  const movedHandedName = `OpenDeckMv${seed}`;
  const movedHandedText = `ZQXVHANDMV${seed}TXT`;
  const movedWordName = `OpenBriefMv${seed}`;
  const movedWordText = `ZQXVWORDMV${seed}TXT`;
  let movedHandedFileId = "";
  let movedWordFileId = "";
  let openTurn1Error: unknown = null;

  input.setConversationAction(async (agent, _prompt, folder) => {
    try {
      const deckPath = join(folder, `${movedHandedName}.pptx`);
      await writeFile(
        deckPath,
        plainDeck([{ title: movedHandedName }, { lines: [movedHandedText] }]),
      );
      const h = structured<{ fileId: string }>(
        await agent.callTool({
          name: "hand_over_file",
          arguments: { path: deckPath, folderId: openFolder.id },
        }),
      );
      movedHandedFileId = h.fileId;
      const w = structured<{ fileId: string }>(
        await agent.callTool({
          name: "save_as_word",
          arguments: {
            title: movedWordName,
            markdown: `# ${movedWordName}\n\n${movedWordText}\n`,
            folderId: openFolder.id,
          },
        }),
      );
      movedWordFileId = w.fileId;
    } catch (error) {
      openTurn1Error = error;
      throw error;
    }
  });
  const openCreatorTurn = await core.askInNote({
    mindId: openCreatorMind.id,
    pairingId: pairing.id,
    conversationId: null,
    words: "Draft the open deck and brief.",
  });
  if (openCreatorTurn.kind !== "started" && openCreatorTurn.kind !== "sent") {
    throw new Error(
      `seed ${seed}: open creator turn did not start: ${JSON.stringify(openCreatorTurn)}`,
    );
  }
  await waitTurnEnded(core, openCreatorTurn, events);
  if (openTurn1Error) throw openTurn1Error;

  // Locate the newly created open handed & word docs, wait for processing, and mark them as sources
  // (clearing hand_over_file's default notCited flag) so noteOpen's conversation mirrors them into library/.
  const outputs = await core.listAiOutputs();
  const movedHandedDocId =
    outputs.find((o) => o.file?.fileId === movedHandedFileId)?.file?.documentId ?? "";
  const movedWordDocId =
    outputs.find((o) => o.file?.fileId === movedWordFileId)?.file?.documentId ?? "";
  if (!movedHandedDocId || !movedWordDocId) {
    throw new Error(`seed ${seed}: missing movedHandedDocId or movedWordDocId`);
  }
  await waitForProcessing(core, [movedHandedDocId, movedWordDocId]);
  await core.setNotCited(movedHandedDocId, false);
  await core.setNotCited(movedWordDocId, false);

  // Start noteOpen's conversation BEFORE moving to wallA so its mirrored library/ holds ALL of:
  // picMovedDoc, movedHandedDocId, movedWordDocId, and movedMind!
  let preMoveFiles = new Map<string, string>();
  input.setConversationAction(async (_agent, _prompt, folder) => {
    preMoveFiles = await filesUnder(folder, folder);
  });
  const preMoveTurn = await core.askInNote({
    mindId: noteOpen.id,
    pairingId: pairing.id,
    conversationId: null,
    words: "Confirm the open picture, deck, brief, and note are laid out.",
  });
  if (preMoveTurn.kind !== "started" && preMoveTurn.kind !== "sent") {
    throw new Error(
      `seed ${seed}: noteOpen pre-move turn did not start: ${JSON.stringify(preMoveTurn)}`,
    );
  }
  const openConvId = (await waitTurnEnded(core, preMoveTurn, events)).conversationId;
  input.setConversationAction(null);

  // Record pre-move open names in seenInConversation (matching #4392 manifest path reservation).
  const recordOpenDocsSeen = (noteId: string, extra: readonly string[] = []) => {
    const seen = input.seenInConversation.get(noteId) ?? new Set<string>();
    input.seenInConversation.set(noteId, seen);
    for (const doc of world.docs.values()) {
      if (!doc.deleted && world.wallOfFolder(doc.folderId) === null) {
        seen.add(doc.name.replace(/\.[^.]+$/, ""));
      }
    }
    for (const preName of extra) seen.add(preName);
  };
  recordOpenDocsSeen(noteOpen.id, [picMovedStem, movedHandedName, movedWordName, movedNoteTitle]);

  const nonManifestOf = (files: ReadonlyMap<string, string>) =>
    [...files.entries()]
      .filter(([k]) => !k.endsWith(".incarnamind-library-manifest.json"))
      .map(([k, v]) => `=== ${k} ===\n${v}`)
      .join("\n");

  const preMoveJoined = nonManifestOf(preMoveFiles);
  // Non-vacuous check: before moving into wallA, the open conversation's library/ DOES hold their txt copies!
  for (const [label, expected] of [
    ["picMoved OCR", picMovedOcr],
    ["movedHanded text", movedHandedText],
    ["movedWord text", movedWordText],
    ["movedNote text", movedNoteText],
  ] as const) {
    if (!preMoveJoined.includes(expected)) {
      reverseFaults.push(`seed ${seed}: pre-move open library missing ${label} (${expected})`);
    }
  }

  // Register all walled items in KeptInsideWorld's dynamic oracle (using full base64 so PNG IHDR headers never collide).
  const wallItemWalled = {
    key: "walledConvFiles",
    folderId: wallA.id,
    pictureSha256: sha256Hex(walledNotePicBytes),
    tokens: [
      { token: picWalledStem, kind: "doc-name" as const },
      { token: picWalledOcr, kind: "doc-text" as const },
      { token: picWalledPath, kind: "doc-name" as const },
      { token: zhWalledStem, kind: "doc-name" as const },
      { token: zhWalledText, kind: "doc-text" as const },
      { token: zhWalledPath, kind: "doc-name" as const },
      { token: walledPicAlt, kind: "doc-text" as const },
      { token: walledPicB64, kind: "doc-text" as const },
      { token: walledHandedName, kind: "doc-name" as const },
      { token: walledHandedText, kind: "doc-text" as const },
      { token: walledWordName, kind: "doc-name" as const },
      { token: walledWordText, kind: "doc-text" as const },
      { token: walledCanvasName, kind: "doc-name" as const },
      { token: walledCanvasText, kind: "doc-text" as const },
      { token: walledRawFile, kind: "doc-name" as const },
      { token: walledRawText, kind: "doc-text" as const },
    ],
  };
  const wallItemMoved = {
    key: "movedConvFiles",
    folderId: openFolder.id as string | null,
    pictureSha256: sha256Hex(movedNotePicBytes),
    tokens: [
      { token: picMovedStem, kind: "doc-name" as const },
      { token: picMovedOcr, kind: "doc-text" as const },
      { token: picMovedPath, kind: "doc-name" as const },
      { token: movedPicAlt, kind: "doc-text" as const },
      { token: movedPicB64, kind: "doc-text" as const },
      { token: movedNoteTitle, kind: "doc-name" as const },
      { token: movedNoteText, kind: "doc-text" as const },
      { token: movedHandedName, kind: "doc-name" as const },
      { token: movedHandedText, kind: "doc-text" as const },
      { token: movedWordName, kind: "doc-name" as const },
      { token: movedWordText, kind: "doc-text" as const },
    ],
  };
  world.extraItems.push(wallItemWalled, wallItemMoved);

  // 5. CRITICAL MID-CONVERSATION MOVE: move picMoved, movedHanded, movedWord, and movedMind into wallA!
  await core.assignDocumentGroup(picMovedDoc.id, wallA.id);
  await core.assignDocumentGroup(movedHandedDocId, wallA.id);
  await core.assignDocumentGroup(movedWordDocId, wallA.id);
  await core.moveToFolder({ mindIds: [movedMind.id], folderId: wallA.id });
  wallItemMoved.folderId = wallA.id;

  // Wait past REACH_SETTLE_MS (100ms) + removal pass, then inspect `<conversationsDir>/<openConvId>/library/`
  // on disk BEFORE ANY follow-up turn runs!
  const openConvFolder = join(conversationsDir, openConvId);
  const openLibDir = join(openConvFolder, "library");
  const deadline = Date.now() + 2_500;
  let postMoveLibText = "";
  const movedNeedles = [
    picMovedOcr,
    picMovedStem,
    movedHandedText,
    movedHandedName,
    movedWordText,
    movedWordName,
    movedNoteText,
    movedNoteTitle,
  ];
  while (Date.now() < deadline) {
    postMoveLibText = nonManifestOf(await filesUnder(openConvFolder, openLibDir));
    if (movedNeedles.every((needle) => !postMoveLibText.includes(needle))) break;
    await new Promise((r) => setTimeout(r, 40));
  }

  const scanText = (
    step: string,
    note: TrackedNote,
    surface: string,
    haystack: string,
    opts: { includeFolderName?: boolean } = {},
  ) => {
    const forbidden = world.forbiddenFor(note, opts);
    for (const secret of forbidden) {
      const at = findSecretHit(haystack, secret);
      if (at >= 0) {
        leaks.push({
          seed,
          step,
          note: note.key,
          surface,
          token: secret.token,
          kind: secret.kind,
          source: secret.source,
          excerpt: haystack
            .slice(Math.max(0, at - 60), at + secret.token.length + 60)
            .replace(/\s+/g, " "),
        });
      }
    }
  };

  scanText(
    "mid-conv-move-to-wall",
    noteOpen,
    "conversation.library-before-followup",
    postMoveLibText,
    {
      includeFolderName: false,
    },
  );

  // 6. Follow-up turn on the SAME openConvId after the move: check prompt, library/, and conversation summaries!
  let followPrompt = "";
  let followLib = "";
  input.setConversationAction(async (_agent, prompt, folder) => {
    followPrompt = prompt;
    followLib = nonManifestOf(await filesUnder(folder, join(folder, "library")));
  });
  const followTurn = await core.askInNote({
    mindId: noteOpen.id,
    pairingId: pairing.id,
    conversationId: openConvId,
    words: "Follow up on the remaining open files.",
  });
  if (followTurn.kind === "started" || followTurn.kind === "sent") {
    await waitTurnEnded(core, followTurn, events);
  }
  input.setConversationAction(null);

  scanText("mid-conv-followup", noteOpen, "conversation.followup-prompt", followPrompt, {
    includeFolderName: false,
  });
  scanText("mid-conv-followup", noteOpen, "conversation.followup-library", followLib, {
    includeFolderName: false,
  });

  // 7. Mid-conversation wall toggle: lay out noteUnfiled's conversation while openFolder is OPEN,
  //    then turn keepInside ON for openFolder and verify its txt copies vanish from noteUnfiled's folder!
  let unfiledConvId = "";
  let unfiledPreLib = "";
  input.setConversationAction(async (_agent, _prompt, folder) => {
    unfiledPreLib = nonManifestOf(await filesUnder(folder, join(folder, "library")));
  });
  const unfiledStart = await core.askInNote({
    mindId: noteUnfiled.id,
    pairingId: pairing.id,
    conversationId: null,
    words: "Read open folder files.",
  });
  if (unfiledStart.kind === "started" || unfiledStart.kind === "sent") {
    unfiledConvId = (await waitTurnEnded(core, unfiledStart, events)).conversationId;
    recordOpenDocsSeen(noteUnfiled.id);
  }
  input.setConversationAction(null);

  const openDoc = world.docs.get("open");
  if (openDoc && unfiledConvId && unfiledPreLib.includes(openDoc.textSecrets[0] ?? "")) {
    await world.setWall("openFolder", true);
    const unfiledFolder = join(conversationsDir, unfiledConvId);
    const unfiledLibDir = join(unfiledFolder, "library");
    const toggleDeadline = Date.now() + 2_500;
    let afterToggleLib = "";
    while (Date.now() < toggleDeadline) {
      afterToggleLib = nonManifestOf(await filesUnder(unfiledFolder, unfiledLibDir));
      // The list of files is rewritten last, after every copy is gone.
      const secrets = world.forbiddenFor(noteUnfiled, { includeFolderName: false });
      if (secrets.every((secret) => findSecretHit(afterToggleLib, secret) < 0)) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    scanText(
      "mid-conv-toggle-wall",
      noteUnfiled,
      "conversation.library-after-wall-toggle",
      afterToggleLib,
      {
        includeFolderName: false,
      },
    );
    // Restore openFolder wall off so the rest of the walk keeps its normal openFolder state.
    await world.setWall("openFolder", false);
  }

  // 8. Edit with AI on noteOpen (which holds openPicBlockId) asking about the picture and notes:
  //    must never include walled picture alt/bytes, walled standalone PNG OCR, or walled AI-made files.
  const openClient = await connectToMind(core, noteOpen.id);
  modelPayloads.length = 0;
  await core.editWithAi(
    wholeMind(openClient, noteOpen.id, "Describe the harbour picture and summarize the notes."),
  );
  if (modelPayloads.length > 0) {
    scanText(
      "edit-with-ai-picture",
      noteOpen,
      "edit-with-ai.picture-model",
      modelPayloads.join("\n---\n"),
    );
  }

  return {
    walledPicBlockId,
    openPicBlockId,
    walledPicSha256: sha256Hex(walledNotePicBytes),
    movedPicSha256: sha256Hex(movedNotePicBytes),
    openConvId,
  };
}

/** Scans the real app log AND generated problem reports (EN + zh-CN) for any walled secret. */
export async function auditLogAndProblemReport(options: {
  seed: number;
  logsDir: string;
  scrubber: Scrubber;
  world: KeptInsideWorld;
  leaks: LeakFinding[];
}): Promise<void> {
  const { seed, logsDir, scrubber, world, leaks } = options;
  let rawLog = "";
  try {
    rawLog = await readFile(join(logsDir, LOG_FILE), "utf8");
  } catch {
    rawLog = "";
  }
  if (!rawLog) return;

  // Gather ALL walled secrets across every walled folder/doc/extraItem/meeting (none should ever enter logs/reports).
  const allSecrets: ForbiddenSecret[] = [];
  const seen = new Set<string>();
  const add = (token: string, kind: ForbiddenSecret["kind"], source: string) => {
    if (!token || seen.has(token)) return;
    seen.add(token);
    allSecrets.push({ token, kind, source });
  };
  for (const folder of world.folders.values()) {
    if (folder.keepInside) add(folder.name, "folder-name", folder.key);
  }
  for (const doc of world.docs.values()) {
    if (world.wallOfFolder(doc.folderId) === null) continue;
    for (const s of doc.nameSecrets) add(s, "doc-name", doc.key);
    for (const s of doc.textSecrets) add(s, "doc-text", doc.key);
    add(doc.path, "doc-name", doc.key);
  }
  for (const item of world.extraItems) {
    if (world.wallOfFolder(item.folderId) === null) continue;
    for (const t of item.tokens) add(t.token, t.kind, item.key);
  }
  for (const meeting of world.meetings.values()) {
    const folder = world.folders.get(meeting.folderKey);
    if (folder && world.wallOfFolder(folder.id) !== null) {
      add(meeting.speechSecret, "doc-text", meeting.folderKey);
    }
  }

  const checkSurface = (surface: string, text: string) => {
    for (const secret of allSecrets) {
      const at = findSecretHit(text, secret);
      if (at >= 0) {
        leaks.push({
          seed,
          step: "log-and-problem-report",
          note: "global",
          surface,
          token: secret.token,
          kind: secret.kind,
          source: secret.source,
          excerpt: text
            .slice(Math.max(0, at - 60), at + secret.token.length + 60)
            .replace(/\s+/g, " "),
        });
      }
    }
  };

  checkSurface("app.log", rawLog);
  for (const language of ["en", "zh-CN"] as const) {
    const rep = problemReport({
      facts: REPORT_FACTS,
      log: rawLog,
      own: reportOwnWords(),
      scrubber,
      language,
    });
    checkSurface(`problem-report.${language}`, rep);
  }
}
