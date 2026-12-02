/**
 * Linked-folder Not cited marks a hand-over sets (#3860): stored in `agent_file_not_cited` so a
 * quit or crash mid-hand-over or mid-take-back never leaves the User's file stuck Not cited on
 * restart, while any mark the User set by hand (before or during the hand-over) is never taken
 * back, and no check Note is left behind without its handed file.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { hashBytes } from "../../src/core/documents/files";
import { openDatabase } from "../../src/core/storage";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { checkReply, type Plan } from "../helpers/checks";
import { linkWithoutFolder, waitForProcessing } from "../helpers/documents";
import { refuseChangesOf, refuseWrites } from "../helpers/failingStorage";
import {
  gate,
  type Handed,
  handOver,
  OFFICE,
  PLANS,
  refusal,
  started,
  structured,
} from "../helpers/handedFiles";
import type { ModelCall } from "../helpers/models";
import { paragraph, wordFile } from "../helpers/word";

const en = translate.bind(null, "en") as (
  key: Parameters<typeof translate>[1],
  params?: Parameters<typeof translate>[2],
) => string;

const PILINGS = "The west slipway holds 19 timber pilings.";
const BEACON = "The east beacon flashes every six seconds.";

const restoredLogs = (lines: readonly string[]) =>
  lines.filter((line) => line.includes("handedFile.notCited.restored"));

const failedLogs = (lines: readonly string[]) =>
  lines.filter((line) => line.includes("handedFile.notCited.restoreFailed"));

/** Reads live and settled rows in `agent_file_not_cited` for a Document without altering state. */
function markRows(dataDir: string, documentId: string): { live: number; settled: number } {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    const live =
      db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM agent_file_not_cited WHERE document_id = ? AND deleted_at IS NULL",
        [documentId],
      )?.n ?? 0;
    const settled =
      db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM agent_file_not_cited WHERE document_id = ? AND deleted_at IS NOT NULL",
        [documentId],
      )?.n ?? 0;
    return { live, settled };
  } finally {
    db.close();
  }
}

/** Counts live `agent_files` rows pointing at `documentId`. */
function liveItemsFor(dataDir: string, documentId: string): number {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    return (
      db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM agent_files WHERE document_id = ? AND deleted_at IS NULL",
        [documentId],
      )?.n ?? 0
    );
  } finally {
    db.close();
  }
}

/** Reads `mind_id` on the newest live version for `documentId`, and whether its Word import finished. */
function latestVersionLink(
  dataDir: string,
  documentId: string,
): { mindId: string | null; importCompleted: boolean } {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    const row = db.get<{ mind_id: string | null }>(
      `SELECT v.mind_id FROM agent_file_versions v
       JOIN agent_files f ON f.id = v.file_id
       WHERE f.document_id = ? AND f.deleted_at IS NULL AND v.deleted_at IS NULL
       ORDER BY v.number DESC LIMIT 1`,
      [documentId],
    );
    const mindId = row?.mind_id ?? null;
    const pkg = mindId
      ? db.get<{ completed_at: string | null }>(
          "SELECT completed_at FROM word_packages WHERE mind_id = ? AND deleted_at IS NULL",
          [mindId],
        )
      : undefined;
    return {
      mindId,
      importCompleted: pkg?.completed_at !== null && pkg?.completed_at !== undefined,
    };
  } finally {
    db.close();
  }
}

/**
 * A Linked-folder hand-over environment whose check on `OFFICE` pauses at `held`, so the test can
 * inspect, act as the User, refuse, or quit mid-way.
 */
async function linkedWaiting({
  name = "Harbour review.docx",
  hold = true,
}: {
  name?: string;
  hold?: boolean;
} = {}) {
  const held = gate();
  let holding = hold;
  const plans: Record<string, Plan> = {
    ...PLANS,
    [OFFICE]: {
      ...PLANS[OFFICE],
      reply: (call: ModelCall) => {
        const reply = checkReply(call, PLANS);
        if (!holding) return reply;
        holding = false;
        return { ...reply, pause: { after: 0, until: held.shut, reached: held.reached } };
      },
    },
  };
  const set = await started([], { plans, folders: ["Other"] });
  const { core, coast, writer, files, more } = set;
  await linkWithoutFolder(core, files);
  await core.updateAgent(writer.pairing.id, { folderIds: [coast.id, NOT_IN_A_FOLDER_ID] });
  const agent = await connectLegacyAgent(writer.launch);
  const path = join(files, name);
  return {
    ...set,
    agent,
    path,
    held,
    handOver: (target = path) => handOver(agent, { path: target, folderId: coast.id }),
    refuse: async () => {
      await core.updateAgent(writer.pairing.id, { folderIds: more.map((each) => each.id) });
      held.open();
    },
  };
}

describe("Linked-folder Not cited recovery across quit and restart (#3860)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=an accepted Linked-folder hand-over settles its temporary agent_file_not_cited row on acceptance while keeping the Document Not cited (#3860, row 1); fails_when=done.settle() leaves a live agent_file_not_cited row behind after acceptance
  it("settles the temporary mark row on acceptance while keeping Not cited (row 1)", async () => {
    const waiting = await linkedWaiting({ hold: false });
    const { core, path, dataDir } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));

    const handed = structured<Handed>(await waiting.handOver());
    expect(handed).toMatchObject({ version: 1, status: "checked" });
    const doc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!doc) throw new Error("Missing Document.");
    expect(doc.notCited).toBe(true);
    expect(doc.handedBy).toBe("Claude Code");
    expect(markRows(dataDir, doc.id)).toEqual({ live: 0, settled: 1 });
  });

  // protects=a quit mid-hand-over before the check Note is created restores the Linked-folder Document to cited on next start, keeps file and Document unchanged, cleans up the unfinished copy, logs counts only, is idempotent, and lets a later hand-over start clean (#3860, rows 4–5); fails_when=the file stays Not cited after restart, its Document row or bytes change, a file name leaks into logs, or a later hand-over fails to start clean
  it("restores Not cited on start after a quit before the check Note is created, with no Note left behind (rows 4–5)", async () => {
    const waiting = await linkedWaiting({ hold: false });
    const { core, coast, writer, path, dataDir, log, restart } = waiting;
    const bytes = wordFile({ body: [paragraph(OFFICE), paragraph(PILINGS)].join("") });
    await writeFile(path, bytes);
    const beforeHash = hashBytes(bytes);

    // Fail right after linkDocument (when verify creates the check Note): no Note exists yet.
    const mend = refuseWrites(dataDir, { tables: ["minds"] });
    try {
      expect((await waiting.handOver()).isError).toBe(true);
    } finally {
      mend();
    }
    const before = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!before) throw new Error("The Linked folder Document wasn't indexed.");
    expect(before.notCited).toBe(true);
    expect(markRows(dataDir, before.id)).toEqual({ live: 1, settled: 0 });
    expect(await core.listMinds()).toEqual([]);
    await waitForProcessing(core, [before.id]);
    const snapshot = (await core.listDocuments()).find((each) => each.id === before.id);
    if (!snapshot) throw new Error("Missing Document snapshot.");

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    const after = (await reopened.listDocuments()).find((each) => each.id === before.id);
    expect(after).toBeDefined();
    expect(after?.notCited).toBe(false);
    expect(after?.handedBy).toBeNull();
    expect(markRows(dataDir, before.id)).toEqual({ live: 0, settled: 1 });
    expect(await reopened.listMinds()).toEqual([]);
    // File on disk and Document identity/content fields are identical before and after rollback.
    expect(hashBytes(new Uint8Array(readFileSync(path)))).toBe(beforeHash);
    expect(after).toMatchObject({
      id: snapshot.id,
      name: snapshot.name,
      path: snapshot.path,
      contentHash: snapshot.contentHash,
      linkedFolderId: snapshot.linkedFolderId,
      size: snapshot.size,
      tags: snapshot.tags,
    });
    // Evidence search finds the file again once restored.
    const evidence = await reopened.searchEvidence("timber pilings");
    expect(evidence.passages.map((passage) => passage.documentId)).toContain(before.id);

    // Logs only counts (restored + ended), never the file name.
    const lines = restoredLogs(log.lines.slice(loggedBefore));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"count":1');
    expect(lines[0]).toContain('"ended":1');
    expect(lines[0]).not.toContain("Harbour review");
    expect(lines[0]).not.toContain(".docx");

    // Start-up clean-up removes the unfinished copy folder from "Handed files".
    await vi.waitFor(() => {
      const handedRoot = join(dataDir, "Handed files");
      expect(existsSync(handedRoot) ? readdirSync(handedRoot) : []).toEqual([]);
    });

    // A second restart logs no recovery (idempotent).
    const secondStartLog = log.lines.length;
    await reopened.close();
    const third = await restart();
    expect(restoredLogs(log.lines.slice(secondStartLog))).toEqual([]);

    // A later hand-over of the same file starts clean at version 1 with one check Note.
    await third.setAgentsEnabled(true);
    const freshAgent = await connectLegacyAgent(writer.launch);
    const handed = structured<Handed>(await handOver(freshAgent, { path, folderId: coast.id }));
    expect(handed).toMatchObject({ version: 1, status: "checked" });
    expect((await third.listDocuments()).find((each) => each.id === before.id)?.notCited).toBe(
      true,
    );
    expect(await third.listMinds()).toHaveLength(1);
    await freshAgent.close();
    await third.close();
  });

  // protects=a setMind failure discards the just-created check Note immediately, and a quit during wordWritten already has mind_id recorded so no check Note is ever left without its handed file (#3860, point 1); fails_when=either path leaves an orphaned check Note with no handed file or creates a second Note on retry
  it("never leaves a check Note without its handed file on setMind failure or quit during wordWritten", async () => {
    // Sub-case A: setMind throws right after importWord creates the check Note -> Note discarded.
    const failedSetMind = await linkedWaiting({ hold: false });
    await writeFile(failedSetMind.path, wordFile({ body: paragraph(OFFICE) }));
    const mend = refuseChangesOf(failedSetMind.dataDir, "agent_file_versions", "mind_id");
    try {
      expect((await failedSetMind.handOver()).isError).toBe(true);
    } finally {
      mend();
    }
    expect(await failedSetMind.core.listMinds()).toEqual([]);
    const reopenedA = await failedSetMind.restart();
    const docA = (await reopenedA.listDocuments()).find((each) => each.name === "Harbour review");
    expect(docA).toMatchObject({ notCited: false, handedBy: null });
    expect(await reopenedA.listMinds()).toEqual([]);
    // Retry makes one Note, not two.
    await reopenedA.setAgentsEnabled(true);
    const agentA = await connectLegacyAgent(failedSetMind.writer.launch);
    const handedA = structured<Handed>(
      await handOver(agentA, { path: failedSetMind.path, folderId: failedSetMind.coast.id }),
    );
    expect(handedA).toMatchObject({ version: 1, status: "checked" });
    expect(await reopenedA.listMinds()).toHaveLength(1);
    await agentA.close();
    await reopenedA.close();

    // Sub-case B: quit while wordWritten is still writing batches (> 200 paragraphs) -> mind_id is
    // already recorded when the Note is created, so restart keeps the Note linked to its handed file.
    const longBody = [
      paragraph(OFFICE),
      ...Array.from({ length: 240 }, (_, i) =>
        paragraph(`Paragraph ${i + 1} of the harbour plan.`),
      ),
    ].join("");
    const midImport = await linkedWaiting({ hold: false });
    await writeFile(midImport.path, wordFile({ body: longBody }));
    let sawUnfinishedImport = false;
    let closing: Promise<void> | null = null;
    const stop = midImport.core.on("minds.changed", () => {
      if (closing) return;
      // Wait for verifyWordFile's microtask after importWord to run writeVerification + onCreated.
      closing = (async () => {
        await Promise.resolve();
        await Promise.resolve();
        const doc = (await midImport.core.listDocuments()).find(
          (each) => each.name === "Harbour review",
        );
        if (!doc) return;
        const link = latestVersionLink(midImport.dataDir, doc.id);
        if (link.mindId !== null && !link.importCompleted) {
          sawUnfinishedImport = true;
          await midImport.core.close();
        }
      })();
    });
    const asked = midImport.handOver().catch(() => undefined);
    await vi.waitFor(() => expect(sawUnfinishedImport).toBe(true), { timeout: 10_000 });
    stop();
    await closing;
    await asked;

    const reopenedB = await midImport.restart();
    const docB = (await reopenedB.listDocuments()).find((each) => each.name === "Harbour review");
    if (!docB) throw new Error("Missing Document after mid-import restart.");
    const mindsB = await reopenedB.listMinds();
    expect(mindsB).toHaveLength(1);
    expect(docB.notCited).toBe(true);
    expect(docB.handedBy).toBe("Claude Code");
    expect(latestVersionLink(midImport.dataDir, docB.id).mindId).toBe(mindsB[0]?.id);
    expect(markRows(midImport.dataDir, docB.id)).toEqual({ live: 0, settled: 1 });
    // Re-handing over the same bytes reuses version 1 and never makes a duplicate check Note.
    await reopenedB.setAgentsEnabled(true);
    const agentB = await connectLegacyAgent(midImport.writer.launch);
    const retried = structured<Handed>(
      await handOver(agentB, { path: midImport.path, folderId: midImport.coast.id }),
    );
    expect(retried.version).toBe(1);
    expect(await reopenedB.listMinds()).toHaveLength(1);
    await agentB.close();
    await reopenedB.close();
  });

  // protects=a quit after version 1 created its check Note while the check is still waiting keeps the Document Not cited on restart AND settles its temporary mark row (#3860, row 6); fails_when=restart clears Not cited on a completed version or leaves the temporary mark unsettled
  it("keeps a handed file Not cited and settles its temporary mark when a quit happened while its check waited (row 6)", async () => {
    const waiting = await linkedWaiting();
    const { core, path, dataDir, log, restart } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    const asked = waiting.handOver().catch(() => undefined);
    await waiting.held.at;
    const document = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!document) throw new Error("Missing Document.");
    expect(document.notCited).toBe(true);
    // Keep the check gate shut across restart so done.settle() cannot run before recovery.
    expect(markRows(dataDir, document.id)).toEqual({ live: 1, settled: 0 });
    expect(latestVersionLink(dataDir, document.id).mindId).not.toBeNull();

    const loggedBefore = log.lines.length;
    let reopened: Awaited<ReturnType<typeof restart>> | null = null;
    try {
      reopened = await restart();
    } finally {
      waiting.held.open();
      await asked;
    }

    const after = (await reopened.listDocuments()).find((each) => each.id === document.id);
    expect(after?.notCited).toBe(true);
    expect(after?.handedBy).toBe("Claude Code");
    expect(markRows(dataDir, document.id)).toEqual({ live: 0, settled: 1 });
    expect(restoredLogs(log.lines.slice(loggedBefore))).toEqual([]);
    await reopened.close();
  });

  // protects=a quit mid-take-back after agent_files was soft-deleted and before Not cited was cleared restores the Linked-folder Document on next start and logs only counts (#3860, row 7); fails_when=the Document stays Not cited forever after restart with no live handed item holding it
  it("restores Not cited on start after a quit cut short take-back before clearing the mark (row 7)", async () => {
    const waiting = await linkedWaiting();
    const { core, path, dataDir, log, restart } = waiting;
    const bytes = wordFile({ body: [paragraph(OFFICE), paragraph(PILINGS)].join("") });
    await writeFile(path, bytes);
    const asked = waiting.handOver();
    await waiting.held.at;
    const document = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!document) throw new Error("Missing Document.");
    expect(document.notCited).toBe(true);

    // Block clearing not_cited during take-back to reproduce a quit right after store.takeBack.
    const mend = refuseChangesOf(dataDir, "documents", "not_cited", "NEW.not_cited = 0");
    try {
      await waiting.refuse();
      expect(refusal(await asked)).toBe(en("agents.handOver.notFound"));
    } finally {
      mend();
    }
    const beforeRestart = (await core.listDocuments()).find((each) => each.id === document.id);
    expect(beforeRestart).toMatchObject({ notCited: true, handedBy: null });
    expect(markRows(dataDir, document.id)).toEqual({ live: 1, settled: 0 });
    await waitForProcessing(core, [document.id]);

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    const after = (await reopened.listDocuments()).find((each) => each.id === document.id);
    expect(after).toMatchObject({ id: document.id, path, notCited: false, handedBy: null });
    expect(markRows(dataDir, document.id)).toEqual({ live: 0, settled: 1 });
    expect(hashBytes(new Uint8Array(readFileSync(path)))).toBe(hashBytes(bytes));
    const evidence = await reopened.searchEvidence("timber pilings");
    expect(evidence.passages.map((passage) => passage.documentId)).toContain(document.id);
    const lines = restoredLogs(log.lines.slice(loggedBefore));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"count":1');
    expect(lines[0]).toContain('"ended":0');
    expect(lines[0]).not.toContain("Harbour review");
    await reopened.close();
  });

  // protects=a Document the User marked Not cited by hand alone (never handed over) has no agent_file_not_cited row and stays Not cited across restart while a cut-short hand-over beside it is restored (#3860, row 9); fails_when=startup recovery takes back a manual User Not cited mark
  it("keeps a Document marked Not cited by hand alone across quit and restart (row 9)", async () => {
    const waiting = await linkedWaiting({ hold: false });
    const { core, files, path, dataDir, log, restart } = waiting;
    const manualPath = join(files, "Manual workings.docx");
    await writeFile(manualPath, wordFile({ body: paragraph(BEACON) }));
    await core.reconcileDocuments();
    const manual = (await core.listDocuments()).find((each) => each.name === "Manual workings");
    if (!manual) throw new Error("Manual workings wasn't indexed.");
    await core.setNotCited(manual.id, true);
    expect(markRows(dataDir, manual.id)).toEqual({ live: 0, settled: 0 });

    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    const mend = refuseWrites(dataDir, { tables: ["minds"] });
    try {
      expect((await waiting.handOver()).isError).toBe(true);
    } finally {
      mend();
    }
    const handedDoc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!handedDoc) throw new Error("Harbour review wasn't indexed.");
    expect(markRows(dataDir, handedDoc.id)).toEqual({ live: 1, settled: 0 });

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    const docs = await reopened.listDocuments();
    expect(docs.find((each) => each.id === manual.id)?.notCited).toBe(true);
    expect(docs.find((each) => each.id === handedDoc.id)?.notCited).toBe(false);
    const lines = restoredLogs(log.lines.slice(loggedBefore));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"count":1');
    expect(lines[0]).toContain('"ended":1');
    await reopened.close();
  });

  // protects=a Document marked Not cited by the User before a hand-over never gets an agent_file_not_cited row, so restart ends the unfinished ghost item while keeping the User's Not cited mark (#3860, row 10); fails_when=linkDocument claims a pre-existing User mark or restart clears it
  it("keeps a Document marked Not cited by hand before a hand-over after quit and restart (row 10)", async () => {
    const waiting = await linkedWaiting({ hold: false });
    const { core, path, dataDir, log, restart } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    await core.reconcileDocuments();
    const doc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!doc) throw new Error("Harbour review wasn't indexed.");
    await core.setNotCited(doc.id, true);

    const mend = refuseWrites(dataDir, { tables: ["minds"] });
    try {
      expect((await waiting.handOver()).isError).toBe(true);
    } finally {
      mend();
    }
    // linkDocument must not insert an ownership row for a pre-existing User mark.
    expect(markRows(dataDir, doc.id)).toEqual({ live: 0, settled: 0 });

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    const after = (await reopened.listDocuments()).find((each) => each.id === doc.id);
    expect(after).toMatchObject({ id: doc.id, notCited: true, handedBy: null });
    const lines = restoredLogs(log.lines.slice(loggedBefore));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"count":0');
    expect(lines[0]).toContain('"ended":1');
    await reopened.close();
  });

  // protects=when the User explicitly marks Not cited by hand on a Document a hand-over marked, documents.setNotCited ends the live agent_file_not_cited row immediately so neither refusal nor restart takes the mark back (#3860, row 11); fails_when=documents.setNotCited leaves the temporary mark live and refusal or restart clears Not cited
  it("keeps the User's Not cited choice on a Document a hand-over marked, across refusal and restart (row 11)", async () => {
    // Sub-case A: User calls setNotCited(true) during the check, then the hand-over is refused and app restarts.
    const waiting = await linkedWaiting();
    const { core, path, dataDir, log, restart } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    const asked = waiting.handOver();
    await waiting.held.at;
    const doc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!doc) throw new Error("Missing Document.");
    expect(doc.notCited).toBe(true);
    expect(markRows(dataDir, doc.id)).toEqual({ live: 1, settled: 0 });

    // User explicitly marks the same Document Not cited by hand -> temporary mark ends at once.
    await core.setNotCited(doc.id, true);
    expect(markRows(dataDir, doc.id)).toEqual({ live: 0, settled: 1 });
    await waiting.refuse();
    expect(refusal(await asked)).toBe(en("agents.handOver.notFound"));
    expect((await core.listDocuments()).find((each) => each.id === doc.id)).toMatchObject({
      notCited: true,
      handedBy: null,
    });

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    expect((await reopened.listDocuments()).find((each) => each.id === doc.id)).toMatchObject({
      notCited: true,
      handedBy: null,
    });
    expect(restoredLogs(log.lines.slice(loggedBefore))).toEqual([]);
    await reopened.close();

    // Sub-case B: hand-over cut short before v1 finishes, User calls setNotCited(true) before quit, then restart.
    const cut = await linkedWaiting({ hold: false });
    await writeFile(cut.path, wordFile({ body: paragraph(OFFICE) }));
    const mend = refuseWrites(cut.dataDir, { tables: ["minds"] });
    try {
      expect((await cut.handOver()).isError).toBe(true);
    } finally {
      mend();
    }
    const cutDoc = (await cut.core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!cutDoc) throw new Error("Missing cut Document.");
    expect(markRows(cut.dataDir, cutDoc.id)).toEqual({ live: 1, settled: 0 });
    await cut.core.setNotCited(cutDoc.id, true);
    expect(markRows(cut.dataDir, cutDoc.id)).toEqual({ live: 0, settled: 1 });

    const cutLogged = cut.log.lines.length;
    const cutReopened = await cut.restart();
    expect((await cutReopened.listDocuments()).find((each) => each.id === cutDoc.id)).toMatchObject(
      { notCited: true, handedBy: null },
    );
    const cutLines = restoredLogs(cut.log.lines.slice(cutLogged));
    expect(cutLines).toHaveLength(1);
    expect(cutLines[0]).toContain('"count":0');
    expect(cutLines[0]).toContain('"ended":1');
    await cutReopened.close();
  });

  // protects=when the User clears Not cited ("Cite again") on a Document a hand-over marked, documents.setNotCited ends the live agent_file_not_cited row so a subsequent hand-set Not cited survives refusal/restart and a quit after Cite again logs 0 restored marks (#3860, row 12); fails_when=documents.setNotCited leaves the live row behind so refusal clears a later hand-set mark or recovery claims it
  it("respects the User clearing Not cited (and re-marking it by hand) during a hand-over across refusal and restart (row 12)", async () => {
    const waiting = await linkedWaiting();
    const { core, path, dataDir, log, restart } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    const asked = waiting.handOver();
    await waiting.held.at;
    const doc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!doc) throw new Error("Missing Document.");
    expect(markRows(dataDir, doc.id)).toEqual({ live: 1, settled: 0 });

    // User clicks "Cite again", then marks it Not cited by hand.
    await core.setNotCited(doc.id, false);
    expect(markRows(dataDir, doc.id)).toEqual({ live: 0, settled: 1 });
    expect((await core.listDocuments()).find((each) => each.id === doc.id)?.notCited).toBe(false);
    await core.setNotCited(doc.id, true);
    expect(markRows(dataDir, doc.id)).toEqual({ live: 0, settled: 1 });
    await waiting.refuse();
    expect(refusal(await asked)).toBe(en("agents.handOver.notFound"));
    expect((await core.listDocuments()).find((each) => each.id === doc.id)?.notCited).toBe(true);

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    expect((await reopened.listDocuments()).find((each) => each.id === doc.id)?.notCited).toBe(
      true,
    );
    expect(restoredLogs(log.lines.slice(loggedBefore))).toEqual([]);
    await reopened.close();

    // User clicks "Cite again" during a cut-short hand-over: mark row ends at once, restart ends
    // the ghost item with count: 0 (no spurious mark restoration).
    const cleared = await linkedWaiting({ hold: false });
    await writeFile(cleared.path, wordFile({ body: paragraph(OFFICE) }));
    const mend = refuseWrites(cleared.dataDir, { tables: ["minds"] });
    try {
      expect((await cleared.handOver()).isError).toBe(true);
    } finally {
      mend();
    }
    const clearedDoc = (await cleared.core.listDocuments()).find(
      (each) => each.name === "Harbour review",
    );
    if (!clearedDoc) throw new Error("Missing cleared Document.");
    expect(markRows(cleared.dataDir, clearedDoc.id)).toEqual({ live: 1, settled: 0 });
    await cleared.core.setNotCited(clearedDoc.id, false);
    expect(markRows(cleared.dataDir, clearedDoc.id)).toEqual({ live: 0, settled: 1 });

    const clearedLogged = cleared.log.lines.length;
    const clearedReopened = await cleared.restart();
    expect(
      (await clearedReopened.listDocuments()).find((each) => each.id === clearedDoc.id),
    ).toMatchObject({ notCited: false, handedBy: null });
    const clearedLines = restoredLogs(cleared.log.lines.slice(clearedLogged));
    expect(clearedLines).toHaveLength(1);
    expect(clearedLines[0]).toContain('"count":0');
    expect(clearedLines[0]).toContain('"ended":1');
    await clearedReopened.close();
  });

  // protects=a quit with two cut-short hand-overs on two different Linked-folder files restores both in one start transaction while keeping a finished handed file and a User-marked file Not cited (#3860, row 13); fails_when=only one cut-short file is restored, a finished/User-marked file is cleared, or the count/log hygiene is wrong
  it("restores two cut-short Linked-folder hand-overs in one start while keeping finished and User-marked files Not cited (row 13)", async () => {
    const waiting = await linkedWaiting({ hold: false });
    const { core, files, dataDir, log, restart } = waiting;
    const firstPath = join(files, "Harbour review.docx");
    const secondPath = join(files, "Quay memo.docx");
    const donePath = join(files, "Finished report.docx");
    const manualPath = join(files, "Manual workings.docx");

    await writeFile(donePath, wordFile({ body: paragraph(OFFICE) }));
    structured<Handed>(await waiting.handOver(donePath));

    await writeFile(manualPath, wordFile({ body: paragraph(BEACON) }));
    await core.reconcileDocuments();
    const manual = (await core.listDocuments()).find((each) => each.name === "Manual workings");
    if (!manual) throw new Error("Manual workings missing.");
    await core.setNotCited(manual.id, true);

    await writeFile(firstPath, wordFile({ body: paragraph(PILINGS) }));
    await writeFile(
      secondPath,
      wordFile({ body: [paragraph(OFFICE), paragraph(BEACON)].join("") }),
    );
    const mend = refuseWrites(dataDir, { tables: ["minds"] });
    try {
      expect((await waiting.handOver(firstPath)).isError).toBe(true);
      expect((await waiting.handOver(secondPath)).isError).toBe(true);
    } finally {
      mend();
    }

    const docsBefore = await core.listDocuments();
    const byName = (name: string) => {
      const found = docsBefore.find((each) => each.name === name);
      if (!found) throw new Error(`Missing ${name}`);
      return found;
    };
    const first = byName("Harbour review");
    const second = byName("Quay memo");
    const done = byName("Finished report");
    const manualNow = byName("Manual workings");
    expect([first.notCited, second.notCited, done.notCited, manualNow.notCited]).toEqual([
      true,
      true,
      true,
      true,
    ]);

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    const docsAfter = await reopened.listDocuments();
    expect(docsAfter.find((each) => each.id === first.id)?.notCited).toBe(false);
    expect(docsAfter.find((each) => each.id === second.id)?.notCited).toBe(false);
    expect(docsAfter.find((each) => each.id === done.id)?.notCited).toBe(true);
    expect(docsAfter.find((each) => each.id === manual.id)?.notCited).toBe(true);

    const lines = restoredLogs(log.lines.slice(loggedBefore));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"count":2');
    expect(lines[0]).toContain('"ended":2');
    expect(lines[0]).not.toContain("Harbour review");
    expect(lines[0]).not.toContain("Quay memo");
    await reopened.close();
  });

  // protects=two hand-overs on the same Linked-folder file clean up only the unfinished agent item on restart: if Agent 1 finished, Agent 2's unfinished item ends while Agent 1 keeps Not cited; if Agent 1 was mid-v1 on quit, restart restores Cited and Agent 2 starts clean at v1 (#3860, row 14); fails_when=Agent 2's ghost item survives restart, Agent 1's mark is cleared, or a mid-v1 quit blocks Agent 2
  it("handles two agents handing over the same Linked-folder file across quit and restart (row 14)", async () => {
    // Half 1: Agent 1 holds a finished v1, Agent 2's hand-over is cut short -> restart ends only
    // Agent 2's unfinished item while keeping Agent 1's finished item and Not cited mark.
    const waiting = await linkedWaiting({ hold: false });
    const { core, coast, path, dataDir, log, restart } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    structured<Handed>(await waiting.handOver());
    const doc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!doc) throw new Error("Missing Document.");
    expect(doc.notCited).toBe(true);
    expect(liveItemsFor(dataDir, doc.id)).toBe(1);

    const second = await core.connectAgent({
      name: "Gemini CLI",
      folderIds: [coast.id, NOT_IN_A_FOLDER_ID],
      propose: true,
    });
    const other = await connectLegacyAgent(second.launch);
    const mend = refuseWrites(dataDir, { tables: ["minds"] });
    try {
      expect((await handOver(other, { path, folderId: coast.id })).isError).toBe(true);
    } finally {
      mend();
    }
    await other.close();
    expect(liveItemsFor(dataDir, doc.id)).toBe(2);
    expect(markRows(dataDir, doc.id)).toEqual({ live: 0, settled: 1 });

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    expect((await reopened.listDocuments()).find((each) => each.id === doc.id)).toMatchObject({
      notCited: true,
      handedBy: "Claude Code",
    });
    expect(liveItemsFor(dataDir, doc.id)).toBe(1);
    const lines = restoredLogs(log.lines.slice(loggedBefore));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"count":0');
    expect(lines[0]).toContain('"ended":1');
    await reopened.close();

    // Half 2: Agent 1 cut short mid-v1 before any finished version -> restart restores Cited and
    // ends Agent 1's unfinished item, then Agent 2 starts clean at version 1.
    const mid = await linkedWaiting({ hold: false });
    const secondB = await mid.core.connectAgent({
      name: "Gemini CLI",
      folderIds: [mid.coast.id, NOT_IN_A_FOLDER_ID],
      propose: true,
    });
    await writeFile(mid.path, wordFile({ body: paragraph(OFFICE) }));
    // Stamp 1 ms before the connection to pin Linux's coarse filesystem mtime (#1741).
    const justBefore = new Date(Date.parse(secondB.pairing.createdAt) - 1);
    await utimes(mid.path, justBefore, justBefore);
    const mendB = refuseWrites(mid.dataDir, { tables: ["minds"] });
    try {
      expect((await mid.handOver()).isError).toBe(true);
    } finally {
      mendB();
    }
    const midDoc = (await mid.core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!midDoc) throw new Error("Missing mid Document.");
    expect(midDoc.notCited).toBe(true);
    expect(liveItemsFor(mid.dataDir, midDoc.id)).toBe(1);

    const midReopened = await mid.restart();
    expect((await midReopened.listDocuments()).find((each) => each.id === midDoc.id)).toMatchObject(
      { notCited: false, handedBy: null },
    );
    expect(liveItemsFor(mid.dataDir, midDoc.id)).toBe(0);
    await midReopened.setAgentsEnabled(true);
    const otherB = await connectLegacyAgent(secondB.launch);
    const handedB = structured<Handed>(
      await handOver(otherB, { path: mid.path, folderId: mid.coast.id }),
    );
    expect(handedB).toMatchObject({ version: 1, status: "checked" });
    expect((await midReopened.listDocuments()).find((each) => each.id === midDoc.id)).toMatchObject(
      { notCited: true, handedBy: "Gemini CLI" },
    );
    await otherB.close();
    await midReopened.close();
  });

  // protects=if recoverNotCited throws during start, start logs handedFile.notCited.restoreFailed and still runs cutShortTakeBacks and start-up clean-up, then recovers on the next start (#3860, point 3); fails_when=a recoverNotCited error blocks startUp clean-up or rejects core startup
  it("isolates a recoverNotCited failure on start so clean-up still runs and a later start recovers", async () => {
    const waiting = await linkedWaiting({ hold: false });
    const { core, files, path, dataDir, log, restart } = waiting;
    // Also leave an already-ended handed item's stale copy folder so startUp clean-up has work.
    const endedPath = join(files, "Ended draft.docx");
    await writeFile(endedPath, wordFile({ body: paragraph(BEACON) }));
    structured<Handed>(await waiting.handOver(endedPath));
    const endedDoc = (await core.listDocuments()).find((each) => each.name === "Ended draft");
    if (!endedDoc) throw new Error("Missing Ended draft.");
    let endedItemId: string;
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const row = db.get<{ id: string }>(
        "SELECT id FROM agent_files WHERE document_id = ? AND deleted_at IS NULL",
        [endedDoc.id],
      );
      if (!row) throw new Error("Missing Ended draft item.");
      endedItemId = row.id;
      const at = new Date().toISOString();
      db.run("UPDATE agent_files SET deleted_at = ?, updated_at = ? WHERE id = ?", [
        at,
        at,
        endedItemId,
      ]);
    } finally {
      db.close();
    }
    const endedFolder = join(dataDir, "Handed files", endedItemId);
    mkdirSync(endedFolder, { recursive: true });
    writeFileSync(join(endedFolder, "leftover.tmp"), "stale");
    expect(existsSync(endedFolder)).toBe(true);

    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    const mendMinds = refuseWrites(dataDir, { tables: ["minds"] });
    try {
      expect((await waiting.handOver()).isError).toBe(true);
    } finally {
      mendMinds();
    }
    const doc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!doc) throw new Error("Missing Document.");

    // Block UPDATE on agent_file_not_cited so recoverNotCited throws on restart.
    const breakRecovery = refuseChangesOf(dataDir, "agent_file_not_cited", "deleted_at");
    const loggedBefore = log.lines.length;
    let reopened: Awaited<ReturnType<typeof restart>>;
    try {
      reopened = await restart();
    } finally {
      breakRecovery();
    }
    expect(failedLogs(log.lines.slice(loggedBefore))).toHaveLength(1);
    // Start-up clean-up STILL ran even though recoverNotCited threw.
    await vi.waitFor(() => expect(existsSync(endedFolder)).toBe(false));
    expect((await reopened.listDocuments()).find((each) => each.id === doc.id)?.notCited).toBe(
      true,
    );
    await reopened.close();

    // Once the transient DB block is gone, the next start recovers cleanly.
    const recovered = await restart();
    expect((await recovered.listDocuments()).find((each) => each.id === doc.id)).toMatchObject({
      notCited: false,
      handedBy: null,
    });
    await vi.waitFor(() => {
      const handedRoot = join(dataDir, "Handed files");
      expect(existsSync(handedRoot) ? readdirSync(handedRoot) : []).toEqual([]);
    });
    await recovered.close();
  });
});
