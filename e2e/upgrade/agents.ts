import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page } from "@playwright/test";
import { type Citation, NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { openFromAll, searchAll } from "../all";
import { askInNote, pointAndClick, recordMeeting, stopMeeting } from "../app";
import { callTool, citeFound, publishCanvas } from "../canvases";
import { viaCore } from "./layout";
import { noteUpdate, readNote } from "./notes";

/** The stand-ins for the person's Claude Code and Codex, in `bin`, and the file that sets what they do. */
export async function standIns(bin: string) {
  await mkdir(bin, { recursive: true });
  const made: Record<string, string> = {};
  for (const [command, fake] of [
    ["claude", "fakeClaudeCode.mjs"],
    ["codex", "fakeCodex.mjs"],
  ] as const) {
    const script = join(__dirname, "..", "fixtures", fake);
    const windows = process.platform === "win32";
    const path = join(bin, windows ? `${command}.cmd` : command);
    await writeFile(
      path,
      windows
        ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
    );
    await chmod(path, 0o755);
    made[command] = path;
  }
  const mode = join(bin, "mode");
  await writeFile(mode, "explain");
  return {
    launch: {
      ownAi: made.claude,
      ownCodex: made.codex,
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: mode },
    },
  };
}

const turnsOf = (window: Page, mindId: string) =>
  viaCore(
    window,
    async (core, id) =>
      (await core.noteTurnsForMind(id)).map((turn) => ({
        outcome: turn.outcome,
        client: turn.client,
      })),
    mindId,
  );

/** Opens a Note from All, narrowing by its title so virtualised lists show it at any Library size. */
export async function openNote(window: Page, title: string): Promise<void> {
  await searchAll(window, title);
  await openFromAll(window, title);
}

/** Asks in the Note's conversation, allows the first request's consent, and waits for its end. */
export async function askedInNote(
  window: Page,
  mindId: string,
  title: string,
  words: string,
  target?: { pairingId?: string; conversationId?: string },
) {
  await openNote(window, title);
  const before = await turnsOf(window, mindId);
  let sendError: unknown = null;
  const sent = (
    target
      ? viaCore(window, (core, input) => core.askInNote(input), { mindId, words, ...target })
      : askInNote(window, words)
  ).catch((error: unknown) => {
    sendError = error;
  });
  const consent = window.getByTestId("consent-dialog");
  await expect
    .poll(
      async () => {
        if (sendError) throw sendError;
        if (await consent.isVisible())
          await pointAndClick(window, consent.getByTestId("consent-allow"));
        const turns = await turnsOf(window, mindId);
        return turns.length > before.length && turns.at(-1)?.outcome !== "working";
      },
      { timeout: 90_000 },
    )
    .toBe(true);
  await sent;
  if (sendError) throw sendError;
  return (await turnsOf(window, mindId)).at(-1);
}

/** Claude Code and Codex set up as Settings sets them up, each writing its files in the home folder. */
export async function setUpAgents(window: Page, home: string): Promise<void> {
  await writeFile(join(home, ".claude.json"), "{}\n");
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(join(home, ".codex", "config.toml"), "");
  await viaCore(
    window,
    async (core) => {
      await core.setAgentsEnabled(true);
      await core.setUpAgent({ client: "claude-code", folderIds: ["all"], propose: true });
    },
    null,
  );
}

export async function setUpCodex(window: Page): Promise<string> {
  return viaCore(
    window,
    async (core) =>
      (await core.setUpAgent({ client: "codex", folderIds: ["all"], propose: true })).pairing.id,
    null,
  );
}

/** A Note "Tide notes" whose two paragraphs an outside agent proposed to rewrite, still waiting. */
export async function waitingChangeAndCanvas(window: Page, quote: string): Promise<string> {
  const update = Array.from(
    noteUpdate([
      { runs: [{ text: "Tides rise twice a day at Kestrel Bay." }] },
      { runs: [{ text: "The harbour master posts the times each week." }] },
    ]),
  );
  // An outside agent reads and changes only the Notes in Folders shared with it.
  const { mindId, launch } = await viaCore(
    window,
    async (core, [change, unfiled]) => {
      const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
      const mind = await core.createMind({ title: "Tide notes", folderId: folder.id });
      await core.applyMindUpdate(mind.id, new Uint8Array(change));
      await core.closeMind(mind.id);
      const connected = await core.connectAgent({
        name: "Research assistant",
        folderIds: [folder.id, unfiled],
        propose: true,
      });
      return { mindId: mind.id, launch: connected.launch };
    },
    [update, NOT_IN_A_FOLDER_ID] as const,
  );
  const agent = new Client({ name: "upgrade-agent", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  try {
    const read = await callTool<{ version: string }>(agent, "read_mind", { mindId, named: true });
    const proposed = await callTool<{ status: string }>(agent, "propose_changes", {
      mindId,
      version: read.version,
      changes: [
        {
          paragraph: "¶1",
          text: "Spring currents shift every six hours along the outer breakwater.",
        },
        {
          paragraph: "¶2",
          text: "Local skippers check the barometer before clearing the northern channel.",
        },
      ],
    });
    expect(proposed.status).toBe("waiting");
    const cite = await citeFound(agent, quote, quote);
    await publishCanvas(
      agent,
      "Visits by week",
      `<!doctype html><meta charset="utf-8"><h1>Visits by week</h1><p>${quote} ${cite}</p>`,
    );
  } finally {
    await agent.close();
  }
  return mindId;
}

/** Adds a file that says `line`, a line of another Document, and three lines of its own. */
async function addedSummary(window: Page, folder: string, line: string): Promise<string> {
  const path = join(folder, "Harbour summary.md");
  const own = [
    "The summary was written for the harbour board.",
    "The board reads it before the autumn meeting.",
    "Its members ask for the winter figures next.",
  ];
  await writeFile(path, `# Harbour summary\n\n${[line, ...own].join("\n\n")}\n`);
  const documentId = await viaCore(
    window,
    async (core, given) => (await core.addDocuments([given])).documents[0]?.id ?? "",
    path,
  );
  await expect
    .poll(
      () =>
        viaCore(
          window,
          async (core, id) => (await core.listDocuments()).find((each) => each.id === id)?.status,
          documentId,
        ),
      { timeout: 60_000 },
    )
    .toBe("ready");
  return documentId;
}

/** Saves a check of a file that repeats `citation`'s quote, its mark holding that Citation. */
export async function seedSavedFileCheck(
  window: Page,
  folder: string,
  { documentId: sourceId, quote }: Pick<Citation, "documentId" | "quote">,
): Promise<string> {
  const { pairingId, launch } = await viaCore(
    window,
    async (core) => {
      const connected = await core.connectAgent({
        name: "Upgrade check seeder",
        folderIds: ["all"],
        propose: false,
      });
      return { pairingId: connected.pairing.id, launch: connected.launch };
    },
    null,
  );
  const agent = new Client({ name: "upgrade-check-seeder", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  try {
    // Cited before the file that repeats the quote is there to be found instead.
    const cite = await citeFound(agent, quote, quote);
    expect(cite).not.toBe("");
    const checkedId = await addedSummary(window, folder, quote);
    const targetId = await viaCore(
      window,
      async (core, [documentId, pairing]) => {
        const started = await core.checkItem({
          item: { kind: "file", documentId },
          pairingId: pairing,
        });
        if (started.kind === "refused") {
          throw new Error(`File check refused: ${JSON.stringify(started)}`);
        }
        await core.askAgent({
          pairingId: pairing,
          mindId: started.targetId,
          ask: { kind: "check" },
        });
        return started.targetId;
      },
      [checkedId, pairingId] as const,
    );
    const drawn = await callTool<{
      task?: string;
      sentences?: { n: number; text: string }[];
    }>(agent, "check_mind_yourself", { mindId: targetId });
    const sentences = drawn.sentences ?? [];
    const repeated = sentences.find(({ text }) => text.trim() === quote);
    const other = sentences.find((each) => each !== repeated);
    if (!drawn.task || !repeated || !other || sentences.length < 3) {
      throw new Error(`Expected >= 3 sentences in file check, got ${JSON.stringify(drawn)}`);
    }
    const reported = await callTool<{ marked?: number }>(agent, "report_check", {
      mindId: targetId,
      task: drawn.task,
      results: [
        { n: repeated.n, verdict: "supported", cites: [cite] },
        { n: other.n, verdict: "not found" },
      ],
    });
    expect(reported.marked).toBe(2);
    const state = await viaCore(
      window,
      async (core, documentId) =>
        Array.from((await core.readCheckDoc({ kind: "file", documentId }))?.state ?? []),
      checkedId,
    );
    const evidence = readNote(new Uint8Array(state)).marks.flatMap((mark) => mark.evidence ?? []);
    expect(evidence).toMatchObject([{ documentId: sourceId, quote }]);
    return targetId;
  } finally {
    await agent.close();
    await viaCore(window, (core, id) => core.disconnectAgent(id), pairingId).catch(() => undefined);
  }
}

/** Appends one new mark onto an existing saved file check after upgrade and verifies all marks remain. */
export async function appendFileCheckMark(
  window: Page,
  documentId: string,
  targetId: string,
): Promise<{ beforeMarks: number; afterMarks: number }> {
  const beforeState = await viaCore(
    window,
    async (core, id) => {
      const doc = await core.readCheckDoc({ kind: "file", documentId: id });
      return doc ? Array.from(doc.state) : null;
    },
    documentId,
  );
  if (!beforeState) throw new Error(`Missing upgraded file check for ${documentId}`);
  const beforeClaimMarks = readNote(new Uint8Array(beforeState)).marks.filter(
    (m) => m.name === "claimCheck",
  );
  const beforeMarks = beforeClaimMarks.length;
  const markedTexts = beforeClaimMarks.map((m) => m.on.trim()).filter((text) => text.length > 0);

  const { pairingId, launch } = await viaCore(
    window,
    async (core, target) => {
      const connected = await core.connectAgent({
        name: "Upgrade check verifier",
        folderIds: ["all"],
        propose: false,
      });
      await core.askAgent({
        pairingId: connected.pairing.id,
        mindId: target,
        ask: { kind: "check" },
      });
      return { pairingId: connected.pairing.id, launch: connected.launch };
    },
    targetId,
  );
  const agent = new Client({ name: "upgrade-check-verifier", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  try {
    const drawn = await callTool<{
      task?: string;
      sentences?: { n: number; text: string }[];
    }>(agent, "check_mind_yourself", { mindId: targetId });
    // After upgrade, an earlier "not found" mark may be redrawn as stale when re-extracted
    // Documents advance libraryVersion, so pick a sentence that is not already marked.
    const next = (drawn.sentences ?? []).find((sentence) => {
      const text = sentence.text.trim();
      return !markedTexts.some(
        (marked) => marked === text || marked.includes(text) || text.includes(marked),
      );
    });
    if (!drawn.task || !next) {
      throw new Error(`Expected an unmarked sentence after upgrade, got ${JSON.stringify(drawn)}`);
    }
    const reported = await callTool<{ marked?: number }>(agent, "report_check", {
      mindId: targetId,
      task: drawn.task,
      results: [{ n: next.n, verdict: "not found" }],
    });
    expect(reported.marked).toBe(1);
  } finally {
    await agent.close();
    await viaCore(window, (core, id) => core.disconnectAgent(id), pairingId).catch(() => undefined);
  }

  const afterState = await viaCore(
    window,
    async (core, id) => {
      const doc = await core.readCheckDoc({ kind: "file", documentId: id });
      return doc ? Array.from(doc.state) : null;
    },
    documentId,
  );
  if (!afterState) throw new Error(`Missing file check after append for ${documentId}`);
  const afterMarks = readNote(new Uint8Array(afterState)).marks.filter(
    (m) => m.name === "claimCheck",
  ).length;
  return { beforeMarks, afterMarks };
}

/** Three Meetings: the first keeps its audio, the second has its speakers named. */
export async function threeMeetings(window: Page): Promise<string[]> {
  const ids: string[] = [];
  for (const at of [0, 1, 2]) {
    await recordMeeting(window);
    await expect
      .poll(
        async () =>
          (await viaCore(window, (core) => core.listMeetings(), null))[0]?.transcript?.lines ?? 0,
        { timeout: 60_000 },
      )
      .toBeGreaterThanOrEqual(4);
    await stopMeeting(window);
    await expect
      .poll(
        async () =>
          (await viaCore(window, (core) => core.listMeetings(), null))[0]?.transcript?.state,
        { timeout: 60_000 },
      )
      .toBe("saved");
    const [meeting] = await viaCore(window, (core) => core.listMeetings(), null);
    if (!meeting) throw new Error("No Meeting was kept.");
    ids.push(meeting.id);
    if (at === 0)
      await viaCore(
        window,
        (core, id) => core.keepMeetingAudio({ meetingId: id, kept: true }),
        meeting.id,
      );
    if (at === 1 && meeting.transcript?.documentId)
      await viaCore(
        window,
        (core, documentId) =>
          core.setTranscriptSpeakers({
            documentId,
            speakers: { labels: { Them: "Dana" }, lines: {} },
          }),
        meeting.transcript.documentId,
      );
  }
  return ids;
}
