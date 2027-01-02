import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner, Pictures } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createRequestTraceStore } from "../../src/main/requestTraceStore";
import { createFileKeychain, SECRETS_FILE, type SecretCipher } from "../../src/main/secretsFile";
import { agentSocketAnswers } from "./agentClients";
import { agentsAdapter, buildAgentShim, connectLegacyAgent, startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { type Agent, makeRunner, structured, waitTurnEnded } from "./conversationFiles";
import { filesUnder } from "./conversationFilesWorld";
import { NO_MODEL_FILES, startCore } from "./core";
import { addAndProcess, waitForProcessing, writeSourceFile } from "./documents";
import { gradientPng } from "./png";
import { plainDeck } from "./pptx";

export const STANDALONE_PNG_OCR = "Harbour beacon photo counted 412 vessels.";

export interface ConversationArtifacts {
  readonly conversationsDir: string;
  readonly outDir: string;
  readonly pairingId: string;
  readonly mainConvId: string;
  readonly disposableMindId: string;
  readonly disposableConvId: string;
  readonly rawMainFile: string;
  readonly rawMainBytes: Buffer;
  readonly rawDisposableFile: string;
  readonly handedFileId: string;
  readonly handedDocId: string;
  readonly handedCheckMindId: string;
  readonly handedV1Bytes: Buffer;
  readonly handedV2Bytes: Buffer;
  readonly wordFileId: string;
  readonly wordDocId: string;
  readonly wordOutputPath: string;
  readonly wordBytes: Buffer;
  readonly canvasId: string;
  readonly canvasV1Html: string;
  readonly canvasV2Html: string;
  readonly canvasAssetName: string;
  readonly canvasV1Asset: Buffer;
  readonly canvasV2Asset: Buffer;
  readonly standalonePngDocId: string;
  readonly standalonePngPath: string;
  readonly standalonePngBytes: Buffer;
  readonly chineseDocId: string;
  readonly dupDocIds: readonly [string, string];
  readonly emptyDocId: string;
  readonly goneDocId: string;
  readonly pastedPictureDataUrl: string;
  readonly droppedPictureDataUrl: string;
  reopen(dataDir: string): Promise<Core>;
  cleanupTempDirs(): Promise<void>;
}

const TINY_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

const testCipher: SecretCipher = {
  protection: () => "os",
  allowPlainText: () => {},
  encrypt: async (plainText) => Buffer.from(plainText, "utf8"),
  decrypt: async (cipherText) => cipherText.toString("utf8"),
};

export function createConversationRuntime(
  conversationsDir: string,
  outDir: string,
  quote: string,
  judge: boolean,
) {
  const pictures: Pictures = { png: async () => TINY_PNG };
  const checkModel = checkingModel({ [quote]: { verdict: "supported", quote } });
  let turnAct: ((agent: Agent, folder: string) => Promise<void>) | null = null;
  const { adapter: ownAi, folderFor } = makeRunner(
    conversationsDir,
    async (agent, _request, folder) => {
      if (turnAct) await turnAct(agent, folder);
      return { kind: "finished", reply: "Reviewed and created the requested files." };
    },
  );
  // Real purge matching src/main/ownAi.ts: removes the conversation working folder on disk.
  ownAi.purge = async (key: string) => {
    await rm(join(conversationsDir, key), { recursive: true, force: true, maxRetries: 3 });
    return true;
  };
  const scanScript = {
    pages: {
      "1": {
        lines: [{ text: STANDALONE_PNG_OCR, x: 0.05, y: 0.1, width: 0.9, height: 0.08 }],
      },
    },
  };
  const adaptersFor = async (dir: string) => {
    const store = createConversationFilesStore({
      folderOf: (key) => folderFor(key),
      conversationsRoot: () => conversationsDir,
      stateFile: join(dir, "conversation-files-dirs.json"),
    });
    const canvasFiles = createCanvasFiles(join(dir, "Canvases"));
    const requestTraces = createRequestTraceStore(dir, {
      info() {},
      warn() {},
      error() {},
    });
    const keychain = createFileKeychain(join(dir, SECRETS_FILE), testCipher);
    return {
      ownAi: ownAi as OwnAiRunner,
      conversationFilesStore: store,
      canvasFiles,
      requestTraces,
      keychain,
      pictures,
      agents: await agentsAdapter(dir),
      textRecognizer: createFakeTextRecognizer({ script: scanScript }),
      textRecognitionModelSource: NO_MODEL_FILES,
    };
  };
  const startInitial = async (dataDir: string) => {
    await buildAgentShim();
    const extra = await adaptersFor(dataDir);
    if (judge) {
      const started = await startAgentsCore(checkModel, extra, { dataDir, modelSetUp: true });
      return started.core;
    }
    return startCore(dataDir, extra);
  };
  const reopen = async (dataDir: string) => {
    const socketPath = agentSocketPath(dataDir);
    await expect.poll(() => agentSocketAnswers(socketPath)).toBe(false);
    const extra = await adaptersFor(dataDir);
    const reopened = startCore(dataDir, {
      ...extra,
      ...(judge && { createChatModel: () => checkModel }),
    });
    reopened.on("consent.requested", (request) => {
      void reopened.respondToConsent(request.requestId, true);
    });
    if ((await reopened.getAgents()).enabled) {
      await reopened.setAgentsEnabled(true);
    }
    return reopened;
  };
  return {
    setTurnAct(fn: ((agent: Agent, folder: string) => Promise<void>) | null) {
      turnAct = fn;
    },
    startInitial,
    reopen,
    async cleanupTempDirs() {
      await rm(conversationsDir, { recursive: true, force: true });
      await rm(outDir, { recursive: true, force: true });
    },
  };
}

export async function seedConversationFilesAndPictures(options: {
  seed: number;
  core: Core;
  dataDir: string;
  sourceDir: string;
  targetMindId: string;
  folderId: string;
  quote: string;
  conversationsDir: string;
  outDir: string;
  setTurnAct: (fn: ((agent: Agent, folder: string) => Promise<void>) | null) => void;
  reopen: (dataDir: string) => Promise<Core>;
  cleanupTempDirs: () => Promise<void>;
}): Promise<ConversationArtifacts> {
  const { seed, core, sourceDir, targetMindId, folderId, quote, conversationsDir, outDir } =
    options;
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  await mkdir(outDir, { recursive: true });
  await core.setOutputLocation(outDir);
  await core.setAgentsEnabled(true);
  await core.updateSettings({ user: { checkAssistantWrites: false } });

  // 1. Additional Documents covering pptx, md, png (separate picture), Chinese name, duplicate names,
  //    0-byte file, and a file moved/deleted after being added.
  const pptxPath = await writeSourceFile(
    sourceDir,
    `DeckSource-${seed}.pptx`,
    plainDeck([{ title: `Harbour Deck ${seed}` }, { lines: [quote] }]),
  );
  const mdPath = await writeSourceFile(
    sourceDir,
    `Notes-${seed}.md`,
    `# Harbour Notes\n\n${quote}\n`,
  );
  const standalonePngBytes = gradientPng(48, (seed * 17) % 200);
  const standalonePngPath = await writeSourceFile(
    sourceDir,
    `Photo-${seed}.png`,
    standalonePngBytes,
  );
  const chinesePath = await writeSourceFile(
    sourceDir,
    `港口月报-${seed}.md`,
    `# 港口月报\n\n${quote}\n`,
  );
  const dupDirA = join(sourceDir, "dupA");
  const dupDirB = join(sourceDir, "dupB");
  await mkdir(dupDirA, { recursive: true });
  await mkdir(dupDirB, { recursive: true });
  const dupAPath = await writeSourceFile(dupDirA, `Shared-${seed}.md`, `Copy A: ${quote}\n`);
  const dupBPath = await writeSourceFile(dupDirB, `Shared-${seed}.md`, `Copy B: ${quote}\n`);
  const emptyPath = await writeSourceFile(sourceDir, `Empty-${seed}.md`, "");
  const gonePath = await writeSourceFile(sourceDir, `Gone-${seed}.md`, `Temporary: ${quote}\n`);

  const added = await addAndProcess(core, [
    pptxPath,
    mdPath,
    standalonePngPath,
    chinesePath,
    dupAPath,
    dupBPath,
    emptyPath,
    gonePath,
  ]);
  const byPath = new Map(added.map((doc) => [doc.path, doc]));
  const standalonePngDoc = byPath.get(standalonePngPath);
  const chineseDoc = byPath.get(chinesePath);
  const dupADoc = byPath.get(dupAPath);
  const dupBDoc = byPath.get(dupBPath);
  const emptyDoc = byPath.get(emptyPath);
  const goneDoc = byPath.get(gonePath);
  if (!standalonePngDoc || !chineseDoc || !dupADoc || !dupBDoc || !emptyDoc || !goneDoc) {
    throw new Error(`seed ${seed}: failed to add conversation-files Documents`);
  }
  expect(standalonePngDoc.kind).toBe("image");
  // Wait for standalone PNG OCR text to land so mirrored library copies include it.
  await expect
    .poll(
      async () =>
        (await core.readDocumentText(standalonePngDoc.id)).pages.map((p) => p.text).join("\n"),
      {
        timeout: 15_000,
      },
    )
    .toContain(STANDALONE_PNG_OCR);

  // Assign these Documents into openFolder so everything stays tidy inside the Folder.
  for (const doc of added) {
    await core.assignDocumentGroup(doc.id, folderId);
  }
  // 0-byte file reports no text cleanly without failing the Library.
  expect(["no-text", "failed", "ready"]).toContain(emptyDoc.status);

  // Remove the source file of `goneDoc` and reconcile: app reports it missing cleanly.
  await rm(gonePath, { force: true });
  await core.reconcileDocuments();
  const goneAfter = (await core.listDocuments()).find((d) => d.id === goneDoc.id);
  expect(goneAfter?.fileStatus).toBe("missing");

  // 2. Connect an own-AI pairing with write access and run a Note conversation that creates:
  //    - a raw file in the conversation working folder
  //    - a handed-over file (v1, then updated to v2)
  //    - a Word file via save_as_word
  //    - a Canvas (v1, then updated to v2) with a PNG asset
  const { pairing } = await core.connectAgent({
    name: "GetBackAi",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });

  const events: NoteTurnEvent[] = [];
  const off = core.on("agents.noteTurn", (event) => events.push(event));

  const rawMainFile = `working-notes-${seed}.txt`;
  const rawMainBytes = Buffer.from(`AI working scratch for seed ${seed}\n${quote}\n`, "utf8");
  const handedV1Bytes = plainDeck([
    { title: `AI Deck ${seed}` },
    { lines: [`Version 1 count ${seed}: 412 boats.`] },
  ]);
  const handedV2Bytes = plainDeck([
    { title: `AI Deck ${seed}` },
    { lines: [`Version 2 updated count ${seed}: 425 boats.`] },
  ]);
  const canvasAssetName = `chart-${seed}.png`;
  const canvasV1Asset = gradientPng(32, (seed * 13 + 7) % 200);
  const canvasV2Asset = gradientPng(32, (seed * 29 + 11) % 200);
  const canvasV1Html = `<!doctype html><html><body><h1>Canvas v1 ${seed}</h1><img src="${canvasAssetName}"></body></html>`;
  const canvasV2Html = `<!doctype html><html><body><h1>Canvas v2 ${seed}</h1><img src="${canvasAssetName}"></body></html>`;

  let handedFileId = "";
  let handedCheckMindId = "";
  let wordFileId = "";
  let wordOutputPath = "";
  let canvasId = "";
  let mirroredSeen: Map<string, string> = new Map();

  let turnError: unknown = null;
  options.setTurnAct(async (agent, folder) => {
    try {
      mirroredSeen = await filesUnder(folder, folder);

      // Raw file in conversation working folder
      await writeFile(join(folder, rawMainFile), rawMainBytes);

      // Handed-over file v1 then v2
      const deckPath = join(folder, `HandedDeck-${seed}.pptx`);
      await writeFile(deckPath, handedV1Bytes);
      const v1 = structured<{ fileId: string; version: number; mindId: string | null }>(
        await agent.callTool({
          name: "hand_over_file",
          arguments: { path: deckPath, folderId },
        }),
      );
      expect(v1.version).toBe(1);
      handedFileId = v1.fileId;

      await writeFile(deckPath, handedV2Bytes);
      const v2 = structured<{ fileId: string; version: number; mindId: string | null }>(
        await agent.callTool({
          name: "hand_over_file",
          arguments: { path: deckPath, folderId },
        }),
      );
      expect(v2.fileId).toBe(handedFileId);
      expect(v2.version).toBe(2);
      handedCheckMindId = v2.mindId ?? v1.mindId ?? "";

      // Word file via save_as_word (from Markdown so it never hits KeptInsideWorld's walled refs in noteOpen)
      const savedWord = structured<{ fileId: string; saved: string | null; version: number }>(
        await agent.callTool({
          name: "save_as_word",
          arguments: {
            title: `SavedBrief-${seed}`,
            markdown: `# Harbour brief ${seed}\n\n${quote}\n`,
            folderId,
          },
        }),
      );
      wordFileId = savedWord.fileId;
      wordOutputPath = savedWord.saved ?? "";
      expect(wordOutputPath).not.toBe("");

      // Canvas v1 then v2 published from the Note conversation (inline PNG data URL, as Note runs disallow reading arbitrary paths in publish_canvas).
      const pub = structured<{ canvasId: string; version: number }>(
        await agent.callTool({
          name: "publish_canvas",
          arguments: {
            title: `Harbour Canvas ${seed}`,
            html: canvasV1Html,
            folderId,
          },
        }),
      );
      canvasId = pub.canvasId;
      expect(pub.version).toBe(1);

      const upd = structured<{ canvasId: string; version: number }>(
        await agent.callTool({
          name: "update_canvas",
          arguments: {
            canvasId,
            version: 1,
            title: `Harbour Canvas ${seed} v2`,
            html: canvasV2Html,
          },
        }),
      );
      expect(upd.version).toBe(2);
    } catch (error) {
      turnError = error;
      throw error;
    }
  });

  const mainStart = await core.askInNote({
    mindId: targetMindId,
    pairingId: pairing.id,
    words: "Make the deck, Word brief, and canvas from our harbour files.",
  });
  const mainEnded = await waitTurnEnded(core, mainStart, events);
  if (turnError) throw turnError;
  expect(mainEnded.state).toBe("landed");
  const mainConvId = mainEnded.conversationId;

  // Also attach a PNG file asset to the Canvas (v3) via a connected agent so Canvases/ stores both HTML and binary asset blobs.
  const directConn = await core.connectAgent({
    name: "GetBackCanvasAgent",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const directAgent = await connectLegacyAgent(directConn.launch);
  try {
    const assetPath = join(sourceDir, canvasAssetName);
    await writeFile(assetPath, canvasV2Asset);
    const updAsset = structured<{ canvasId: string; version: number }>(
      await directAgent.callTool({
        name: "update_canvas",
        arguments: {
          canvasId,
          version: 2,
          title: `Harbour Canvas ${seed} v3`,
          html: canvasV2Html,
          files: [assetPath],
        },
      }),
    );
    expect(updAsset.version).toBe(3);
  } finally {
    await directAgent.close();
  }

  // Verify mirrored library/ txt copies included Chinese filename, both duplicate names, and PNG OCR text.
  const mirroredPaths = [...mirroredSeen.keys()];
  const mirroredJoined = [...mirroredSeen.values()].join("\n");
  expect(mirroredPaths.some((p) => p.endsWith("INDEX.txt"))).toBe(true);
  expect(mirroredPaths.some((p) => p.includes(`港口月报-${seed}`))).toBe(true);
  expect(mirroredPaths.filter((p) => p.includes(`Shared-${seed}`)).length).toBeGreaterThanOrEqual(
    2,
  );
  expect(mirroredJoined).toContain(STANDALONE_PNG_OCR);

  // Locate handed & Word Documents in Library via listAiOutputs (exact fileId match).
  const outputs = await core.listAiOutputs();
  const handedOutput = outputs.find((o) => o.file?.fileId === handedFileId);
  const wordOutput = outputs.find((o) => o.file?.fileId === wordFileId);
  const handedDocId = handedOutput?.file?.documentId ?? "";
  const wordDocId = wordOutput?.file?.documentId ?? "";
  if (!handedDocId || !wordDocId) {
    throw new Error(
      `seed ${seed}: missing handedDoc or wordDoc in Library (outputs=${JSON.stringify(outputs.map((o) => ({ kind: o.kind, name: o.name, fileId: o.file?.fileId, docId: o.file?.documentId })))})`,
    );
  }
  await waitForProcessing(core, [handedDocId, wordDocId]);
  const wordBytes = await readFile(wordOutputPath);

  // Verify v1 and v2 bytes via public saveHandedFileCopy right now
  const v1Copy = await core.saveHandedFileCopy({ documentId: handedDocId, version: { number: 1 } });
  const v2Copy = await core.saveHandedFileCopy({ documentId: handedDocId, version: { number: 2 } });
  expect(await readFile(v1Copy.path)).toEqual(handedV1Bytes);
  expect(await readFile(v2Copy.path)).toEqual(handedV2Bytes);

  // 3. Second disposable Note with its own conversation & raw file (for permanent Note deletion test).
  const disposableMind = await core.createMind({ title: `Disposable ${seed}`, folderId });
  const rawDisposableFile = `disposable-notes-${seed}.txt`;
  options.setTurnAct(async (_agent, folder) => {
    await writeFile(join(folder, rawDisposableFile), `Disposable scratch ${seed}\n`);
  });
  const dispStart = await core.askInNote({
    mindId: disposableMind.id,
    pairingId: pairing.id,
    conversationId: null,
    words: "Keep a short scratch note for this disposable Note.",
  });
  const dispEnded = await waitTurnEnded(core, dispStart, events);
  expect(dispEnded.state).toBe("landed");
  const disposableConvId = dispEnded.conversationId;
  options.setTurnAct(null);
  off();

  const pastedPictureDataUrl = `data:image/png;base64,${gradientPng(24, (seed * 7 + 3) % 200).toString("base64")}`;
  const droppedPictureDataUrl = `data:image/png;base64,${gradientPng(24, (seed * 19 + 5) % 200).toString("base64")}`;

  return {
    conversationsDir,
    outDir,
    pairingId: pairing.id,
    mainConvId,
    disposableMindId: disposableMind.id,
    disposableConvId,
    rawMainFile,
    rawMainBytes,
    rawDisposableFile,
    handedFileId,
    handedDocId,
    handedCheckMindId,
    handedV1Bytes,
    handedV2Bytes,
    wordFileId,
    wordDocId,
    wordOutputPath,
    wordBytes,
    canvasId,
    canvasV1Html,
    canvasV2Html,
    canvasAssetName,
    canvasV1Asset,
    canvasV2Asset,
    standalonePngDocId: standalonePngDoc.id,
    standalonePngPath,
    standalonePngBytes,
    chineseDocId: chineseDoc.id,
    dupDocIds: [dupADoc.id, dupBDoc.id],
    emptyDocId: emptyDoc.id,
    goneDocId: goneDoc.id,
    pastedPictureDataUrl,
    droppedPictureDataUrl,
    reopen: options.reopen,
    cleanupTempDirs: options.cleanupTempDirs,
  };
}

/** Verifies every surviving AI-made file, Canvas, standalone PNG, and raw conversation file opens with exact bytes. */
export async function assertConversationArtifactsIntact(
  core: Core,
  artifacts: ConversationArtifacts,
  label: string,
  { checkRawMain = true }: { checkRawMain?: boolean } = {},
): Promise<void> {
  // Handed file v1 & v2 bytes
  const v1Copy = await core.saveHandedFileCopy({
    documentId: artifacts.handedDocId,
    version: { number: 1 },
  });
  const v2Copy = await core.saveHandedFileCopy({
    documentId: artifacts.handedDocId,
    version: { number: 2 },
  });
  expect(await readFile(v1Copy.path), `${label}: handed v1 bytes`).toEqual(artifacts.handedV1Bytes);
  expect(await readFile(v2Copy.path), `${label}: handed v2 bytes`).toEqual(artifacts.handedV2Bytes);

  // Word file Document bytes
  const wordCopy = await core.saveHandedFileCopy({
    documentId: artifacts.wordDocId,
    version: null,
  });
  expect(await readFile(wordCopy.path), `${label}: word doc bytes`).toEqual(artifacts.wordBytes);

  // Canvas v1, v2 (from Note conversation) & v3 (with binary PNG asset) HTML + asset bytes
  for (const [ver, expectedHtml, expectedAsset] of [
    [1, artifacts.canvasV1Html, null],
    [2, artifacts.canvasV2Html, null],
    [3, artifacts.canvasV2Html, artifacts.canvasV2Asset],
  ] as const) {
    const frame = await core.showCanvas(artifacts.canvasId, ver);
    const host = new URL(frame.url).hostname;
    const htmlServed = await core.serveCanvas(host, "/");
    expect(htmlServed, `${label}: canvas v${ver} html`).not.toBeNull();
    const htmlText = new TextDecoder().decode(htmlServed?.bytes);
    expect(
      htmlText.replace(/<script>\(function\(\)\{[\s\S]*?<\/script>/, ""),
      `${label}: canvas v${ver} html text`,
    ).toBe(expectedHtml);
    if (expectedAsset) {
      const assetServed = await core.serveCanvas(host, `/${artifacts.canvasAssetName}`);
      expect(assetServed, `${label}: canvas v${ver} asset`).not.toBeNull();
      expect(Buffer.from(assetServed?.bytes ?? []), `${label}: canvas v${ver} asset bytes`).toEqual(
        expectedAsset,
      );
    }
  }

  // Standalone PNG Library Document bytes + OCR text
  const docs = await core.listDocuments();
  const pngDoc = docs.find((d) => d.id === artifacts.standalonePngDocId);
  expect(pngDoc?.fileStatus, `${label}: standalone png status`).toBe("available");
  expect(await readFile(artifacts.standalonePngPath), `${label}: standalone png bytes`).toEqual(
    artifacts.standalonePngBytes,
  );
  const pngText = (await core.readDocumentText(artifacts.standalonePngDocId)).pages
    .map((p) => p.text)
    .join("\n");
  expect(pngText, `${label}: standalone png OCR`).toContain(STANDALONE_PNG_OCR);

  // Gone Document still says missing cleanly
  const goneDoc = docs.find((d) => d.id === artifacts.goneDocId);
  expect(goneDoc?.fileStatus, `${label}: gone doc status`).toBe("missing");

  // Raw conversation working file
  if (checkRawMain) {
    const rawPath = join(artifacts.conversationsDir, artifacts.mainConvId, artifacts.rawMainFile);
    expect(existsSync(rawPath), `${label}: raw conversation file exists`).toBe(true);
    expect(await readFile(rawPath), `${label}: raw conversation file bytes`).toEqual(
      artifacts.rawMainBytes,
    );
  }
}

/** Lists every file remaining recursively under `dir`, or [] if `dir` does not exist. */
export async function listFilesRecursive(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath ?? dir, entry.name));
}

/** Permanently deletes AI-made files, Canvas, disposable Note, and conversation, asserting nothing lingers on disk or temp. */
export async function verifyPermanentDeletionsCleanDisk(
  core: Core,
  dataDir: string,
  artifacts: ConversationArtifacts,
  targetMindId: string,
): Promise<void> {
  // 0. Removing the original agent working file does not break reading the kept handed file,
  //    and readHandedFile reports onDisk: null cleanly.
  const deckInConv = join(
    artifacts.conversationsDir,
    artifacts.mainConvId,
    `HandedDeck-${artifacts.handedV1Bytes.length > 0 ? "" : ""}`,
  );
  void deckInConv;
  for (const name of await readdir(join(artifacts.conversationsDir, artifacts.mainConvId))) {
    if (name.startsWith("HandedDeck-") && name.endsWith(".pptx")) {
      await rm(join(artifacts.conversationsDir, artifacts.mainConvId, name), { force: true });
    }
  }
  const readMissingSource = await core.readHandedFile(artifacts.handedDocId);
  expect(readMissingSource.onDisk).toBeNull();
  const stillOpen = await core.saveHandedFileCopy({
    documentId: artifacts.handedDocId,
    version: { number: 2 },
  });
  expect(await readFile(stillOpen.path)).toEqual(artifacts.handedV2Bytes);

  // 1. Permanently delete handed-over Document -> its folder in Handed files/ must vanish; Word file untouched.
  await core.deleteDocument(artifacts.handedDocId);
  await core.deletePermanently([{ kind: "document", id: artifacts.handedDocId }]);
  const handedDir = join(dataDir, "Handed files", artifacts.handedFileId);
  expect(await listFilesRecursive(handedDir), "purged handed file folder").toEqual([]);
  const wordStill = await core.saveHandedFileCopy({
    documentId: artifacts.wordDocId,
    version: null,
  });
  expect(await readFile(wordStill.path)).toEqual(artifacts.wordBytes);

  // 1b. Lay out fresh mirrored .txt copies in mainConvId (so this check is never vacuous after
  //     earlier soft-delete/restore), assert Chinese & standalone PNG .txt copies ARE on disk,
  //     then permanently delete both Documents while mainConvId stays LIVE and assert both vanish!
  const followEvents: NoteTurnEvent[] = [];
  const offFollow = core.on("agents.noteTurn", (event) => followEvents.push(event));
  try {
    const followStart = await core.askInNote({
      mindId: targetMindId,
      pairingId: artifacts.pairingId,
      conversationId: artifacts.mainConvId,
      words: "Confirm the harbour files are laid out.",
    });
    const followEnded = await waitTurnEnded(core, followStart, followEvents);
    expect(followEnded.state).toBe("landed");
  } finally {
    offFollow();
  }
  const readMirrored = async () => {
    const files = await filesUnder(
      join(artifacts.conversationsDir, artifacts.mainConvId),
      join(artifacts.conversationsDir, artifacts.mainConvId),
    );
    const nonManifest = [...files.entries()]
      .filter(([k]) => !k.endsWith(".incarnamind-library-manifest.json"))
      .map(([k, v]) => `${k}\n${v}`)
      .join("\n");
    return {
      hasChinese: nonManifest.includes("港口月报-"),
      hasPngOcr: nonManifest.includes(STANDALONE_PNG_OCR),
    };
  };
  expect(await readMirrored(), "mirrored copies present before permanent Document delete").toEqual({
    hasChinese: true,
    hasPngOcr: true,
  });
  await core.deleteDocument(artifacts.chineseDocId);
  await core.deleteDocument(artifacts.standalonePngDocId);
  await core.deletePermanently([
    { kind: "document", id: artifacts.chineseDocId },
    { kind: "document", id: artifacts.standalonePngDocId },
  ]);
  await expect
    .poll(readMirrored, { timeout: 5_000 })
    .toEqual({ hasChinese: false, hasPngOcr: false });

  // 2. Permanently delete Word Document -> its folder in Handed files/ must vanish; no leftover .part files.
  await core.deleteDocument(artifacts.wordDocId);
  await core.deletePermanently([{ kind: "document", id: artifacts.wordDocId }]);
  const wordDir = join(dataDir, "Handed files", artifacts.wordFileId);
  expect(await listFilesRecursive(wordDir), "purged word file folder").toEqual([]);
  const allHandedLeft = await listFilesRecursive(join(dataDir, "Handed files"));
  expect(
    allHandedLeft.filter((f) => f.endsWith(".part") || f.endsWith(".tmp")),
    "no leftover temp files in Handed files",
  ).toEqual([]);

  // 3. Permanently delete Canvas -> its blobs in Canvases/ must vanish; no leftover .part files.
  await core.deleteCanvas(artifacts.canvasId);
  await core.deletePermanently([{ kind: "canvas", id: artifacts.canvasId }]);
  const canvasBlobsLeft = await listFilesRecursive(join(dataDir, "Canvases"));
  expect(canvasBlobsLeft, "purged canvas blobs").toEqual([]);

  // 4. Permanently delete disposable Note -> its own-AI conversation + working folder (library/ + raw file) must vanish;
  //    mainConvId and targetMindId stay untouched!
  await core.deleteMind(artifacts.disposableMindId);
  await core.deletePermanently([{ kind: "mind", id: artifacts.disposableMindId }]);
  const convsAfterNotePurge = await core.noteConversations();
  expect(convsAfterNotePurge.some((c) => c.id === artifacts.disposableConvId)).toBe(false);
  expect(convsAfterNotePurge.some((c) => c.id === artifacts.mainConvId)).toBe(true);
  expect(
    await listFilesRecursive(join(artifacts.conversationsDir, artifacts.disposableConvId)),
    "purged disposable Note conversation folder",
  ).toEqual([]);
  expect(
    existsSync(join(artifacts.conversationsDir, artifacts.mainConvId, artifacts.rawMainFile)),
    "main conversation raw file untouched after disposable Note purge",
  ).toBe(true);

  // 5. Permanently delete main own-AI conversation -> its folder (library/ + raw file) & traces & state entry vanish;
  //    targetMindId and its pictures stay untouched!
  await core.deleteNoteConversation(artifacts.mainConvId);
  expect(
    await listFilesRecursive(join(artifacts.conversationsDir, artifacts.mainConvId)),
    "purged main conversation folder",
  ).toEqual([]);
  const tracesLeft = await listFilesRecursive(join(dataDir, "request-traces"));
  expect(
    tracesLeft.filter(
      (f) => f.includes(artifacts.mainConvId) || f.includes(artifacts.disposableConvId),
    ),
    "purged conversation request traces",
  ).toEqual([]);
  const statePath = join(dataDir, "conversation-files-dirs.json");
  if (existsSync(statePath)) {
    const stateText = await readFile(statePath, "utf8");
    expect(stateText).not.toContain(artifacts.mainConvId);
    expect(stateText).not.toContain(artifacts.disposableConvId);
  }
  const mindsAfter = await core.listMinds();
  expect(mindsAfter.some((m) => m.id === targetMindId)).toBe(true);
}
