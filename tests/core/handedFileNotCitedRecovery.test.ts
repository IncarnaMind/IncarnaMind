/**
 * Linked-folder Not cited marks a hand-over sets (#3860): stored in `agent_file_not_cited` so a
 * quit or crash mid-hand-over or mid-take-back never leaves the User's file stuck Not cited on
 * restart, while any mark the User set by hand (before or during the hand-over) is never taken
 * back.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { hashBytes } from "../../src/core/documents/files";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { checkReply, type Plan } from "../helpers/checks";
import { linkWithoutFolder, waitForProcessing } from "../helpers/documents";
import { refuseChangesOf } from "../helpers/failingStorage";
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

  // protects=a quit mid-hand-over before version 1 completes restores the Linked-folder Document to cited on next start, leaves the file on disk and Document row identical, cleans up the unfinished copy, logs only the count (no file name), and lets a later hand-over start clean (#3860, rows 4–5); fails_when=the file stays Not cited after restart, its Document row or disk bytes change, a file name leaks into the log, or a later hand-over fails to start clean
  it("restores Not cited on start after a quit mid-hand-over, keeps file and Document unchanged, and starts clean later", async () => {
    const waiting = await linkedWaiting({ hold: false });
    const { core, coast, writer, path, dataDir, log, restart } = waiting;
    const bytes = wordFile({ body: [paragraph(OFFICE), paragraph(PILINGS)].join("") });
    await writeFile(path, bytes);
    const beforeHash = hashBytes(bytes);

    const mend = refuseChangesOf(dataDir, "agent_file_versions", "mind_id");
    try {
      expect((await waiting.handOver()).isError).toBe(true);
    } finally {
      mend();
    }
    const before = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!before) throw new Error("The Linked folder Document wasn't indexed.");
    expect(before.notCited).toBe(true);
    await waitForProcessing(core, [before.id]);
    const snapshot = (await core.listDocuments()).find((each) => each.id === before.id);
    if (!snapshot) throw new Error("Missing Document snapshot.");

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    const after = (await reopened.listDocuments()).find((each) => each.id === before.id);
    expect(after).toBeDefined();
    expect(after?.notCited).toBe(false);
    expect(after?.handedBy).toBeNull();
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

    // Logs only the count, never the file name.
    const lines = restoredLogs(log.lines.slice(loggedBefore));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"count":1');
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

    // A later hand-over of the same file starts clean at version 1.
    await third.setAgentsEnabled(true);
    const freshAgent = await connectLegacyAgent(writer.launch);
    const handed = structured<Handed>(await handOver(freshAgent, { path, folderId: coast.id }));
    expect(handed).toMatchObject({ version: 1, status: "checked" });
    expect((await third.listDocuments()).find((each) => each.id === before.id)?.notCited).toBe(
      true,
    );
    await freshAgent.close();
    await third.close();
  });

  // protects=a quit mid-take-back after agent_files was soft-deleted and before Not cited was cleared restores the Linked-folder Document on next start and logs only the count (#3860, row 7); fails_when=the Document stays Not cited forever after restart with no live handed item holding it
  it("restores Not cited on start after a quit cut short take-back before clearing the mark", async () => {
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
    await waitForProcessing(core, [document.id]);

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    const after = (await reopened.listDocuments()).find((each) => each.id === document.id);
    expect(after).toMatchObject({ id: document.id, path, notCited: false, handedBy: null });
    expect(hashBytes(new Uint8Array(readFileSync(path)))).toBe(hashBytes(bytes));
    const evidence = await reopened.searchEvidence("timber pilings");
    expect(evidence.passages.map((passage) => passage.documentId)).toContain(document.id);
    const lines = restoredLogs(log.lines.slice(loggedBefore));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"count":1');
    expect(lines[0]).not.toContain("Harbour review");
    await reopened.close();
  });

  // protects=a quit after version 1 created its check Note (while its check waited) keeps the Document Not cited on restart because the handed file landed (#3860, row 6); fails_when=restart clears Not cited on a handed file whose check Note already exists
  it("keeps a handed file Not cited on start when a quit happened after its check Note was created", async () => {
    const waiting = await linkedWaiting();
    const { core, path, log, restart } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    const asked = waiting.handOver();
    await waiting.held.at;
    const document = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!document) throw new Error("Missing Document.");
    expect(document.notCited).toBe(true);

    // Quit while the check is still waiting (check Note already exists, v1.mind_id is set).
    const loggedBefore = log.lines.length;
    waiting.held.open();
    const reopened = await restart();
    await asked.catch(() => undefined);

    const after = (await reopened.listDocuments()).find((each) => each.id === document.id);
    expect(after?.notCited).toBe(true);
    expect(restoredLogs(log.lines.slice(loggedBefore))).toEqual([]);
    await reopened.close();
  });

  // protects=a Document the User marked Not cited by hand alone (never handed over) stays Not cited across a quit and restart while a cut-short hand-over beside it is restored (#3860, row 9); fails_when=startup recovery takes back a manual User Not cited mark
  it("keeps a Document marked Not cited by hand alone across quit and restart (row 9)", async () => {
    const waiting = await linkedWaiting({ hold: false });
    const { core, files, path, dataDir, log, restart } = waiting;
    const manualPath = join(files, "Manual workings.docx");
    await writeFile(manualPath, wordFile({ body: paragraph(BEACON) }));
    await core.reconcileDocuments();
    const manual = (await core.listDocuments()).find((each) => each.name === "Manual workings");
    if (!manual) throw new Error("Manual workings wasn't indexed.");
    await core.setNotCited(manual.id, true);

    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    const mend = refuseChangesOf(dataDir, "agent_file_versions", "mind_id");
    try {
      expect((await waiting.handOver()).isError).toBe(true);
    } finally {
      mend();
    }
    const handedDoc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!handedDoc) throw new Error("Harbour review wasn't indexed.");

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    const docs = await reopened.listDocuments();
    expect(docs.find((each) => each.id === manual.id)?.notCited).toBe(true);
    expect(docs.find((each) => each.id === handedDoc.id)?.notCited).toBe(false);
    const lines = restoredLogs(log.lines.slice(loggedBefore));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"count":1');
    await reopened.close();
  });

  // protects=a Document marked Not cited by the User before a hand-over stays Not cited after a quit mid-hand-over and restart, with the unfinished ghost item cleaned up (#3860, row 10); fails_when=restart clears the User's pre-existing Not cited mark or leaves a ghost handedBy on it
  it("keeps a Document marked Not cited by hand before a hand-over after quit and restart (row 10)", async () => {
    const waiting = await linkedWaiting({ hold: false });
    const { core, path, dataDir, log, restart } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    await core.reconcileDocuments();
    const doc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!doc) throw new Error("Harbour review wasn't indexed.");
    await core.setNotCited(doc.id, true);

    const mend = refuseChangesOf(dataDir, "agent_file_versions", "mind_id");
    try {
      expect((await waiting.handOver()).isError).toBe(true);
    } finally {
      mend();
    }

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    const after = (await reopened.listDocuments()).find((each) => each.id === doc.id);
    expect(after).toMatchObject({ id: doc.id, notCited: true, handedBy: null });
    expect(restoredLogs(log.lines.slice(loggedBefore))).toEqual([]);
    await reopened.close();
  });

  // protects=a Document marked Not cited by a hand-over that the User then explicitly marks Not cited by hand survives both refusal and a subsequent quit/restart (#3860, row 11); fails_when=takeBack or startup recovery clears Not cited after the User took ownership of the mark by hand
  it("keeps the User's Not cited choice on a Document a hand-over marked, across refusal and restart (row 11)", async () => {
    // Sub-case A: User calls setNotCited(true) during the check, then the hand-over is refused and app restarts.
    const waiting = await linkedWaiting();
    const { core, path, log, restart } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    const asked = waiting.handOver();
    await waiting.held.at;
    const doc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!doc) throw new Error("Missing Document.");
    expect(doc.notCited).toBe(true);

    // User explicitly marks the same Document Not cited by hand.
    await core.setNotCited(doc.id, true);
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

    // Sub-case B: hand-over cut short mid-v1, User calls setNotCited(true) before quit, then restart.
    const cut = await linkedWaiting({ hold: false });
    await writeFile(cut.path, wordFile({ body: paragraph(OFFICE) }));
    const mend = refuseChangesOf(cut.dataDir, "agent_file_versions", "mind_id");
    try {
      expect((await cut.handOver()).isError).toBe(true);
    } finally {
      mend();
    }
    const cutDoc = (await cut.core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!cutDoc) throw new Error("Missing cut Document.");
    await cut.core.setNotCited(cutDoc.id, true);
    const cutLogged = cut.log.lines.length;
    const cutReopened = await cut.restart();
    expect((await cutReopened.listDocuments()).find((each) => each.id === cutDoc.id)).toMatchObject(
      { notCited: true, handedBy: null },
    );
    expect(restoredLogs(cut.log.lines.slice(cutLogged))).toEqual([]);
    await cutReopened.close();
  });

  // protects=when the User clears Not cited ("Cite again") on a Document a hand-over marked, and optionally marks it Not cited again by hand, the User's choice stands across refusal and restart (#3860, row 12); fails_when=takeBack or startup recovery overrides the User's later hand-set Not cited mark or logs a spurious restoration
  it("respects the User clearing Not cited (and re-marking it by hand) during a hand-over across refusal and restart (row 12)", async () => {
    const waiting = await linkedWaiting();
    const { core, path, log, restart } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    const asked = waiting.handOver();
    await waiting.held.at;
    const doc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!doc) throw new Error("Missing Document.");

    // User clicks "Cite again", then marks it Not cited by hand.
    await core.setNotCited(doc.id, false);
    expect((await core.listDocuments()).find((each) => each.id === doc.id)?.notCited).toBe(false);
    await core.setNotCited(doc.id, true);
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

    // User clicks "Cite again" during a cut-short hand-over: stays cited with no spurious recovery log.
    const cleared = await linkedWaiting({ hold: false });
    await writeFile(cleared.path, wordFile({ body: paragraph(OFFICE) }));
    const mend = refuseChangesOf(cleared.dataDir, "agent_file_versions", "mind_id");
    try {
      expect((await cleared.handOver()).isError).toBe(true);
    } finally {
      mend();
    }
    const clearedDoc = (await cleared.core.listDocuments()).find(
      (each) => each.name === "Harbour review",
    );
    if (!clearedDoc) throw new Error("Missing cleared Document.");
    await cleared.core.setNotCited(clearedDoc.id, false);
    const clearedLogged = cleared.log.lines.length;
    const clearedReopened = await cleared.restart();
    expect(
      (await clearedReopened.listDocuments()).find((each) => each.id === clearedDoc.id),
    ).toMatchObject({ notCited: false, handedBy: null });
    expect(restoredLogs(cleared.log.lines.slice(clearedLogged))).toEqual([]);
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
    const mend = refuseChangesOf(dataDir, "agent_file_versions", "mind_id");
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
    expect(lines[0]).not.toContain("Harbour review");
    expect(lines[0]).not.toContain("Quay memo");
    await reopened.close();
  });

  // protects=when a first agent already holds a finished Linked-folder handed file, a second agent's failed/cut-short hand-over of the same file never clears Not cited on restart (#3860, row 14); fails_when=the second agent's failure or restart takes back Not cited while the first agent's finished item still holds the Document
  it("keeps Not cited when a second agent's hand-over of the same Linked-folder file is cut short while the first holds it (row 14)", async () => {
    const waiting = await linkedWaiting({ hold: false });
    const { core, coast, path, dataDir, log, restart } = waiting;
    await writeFile(path, wordFile({ body: paragraph(OFFICE) }));
    structured<Handed>(await waiting.handOver());
    const doc = (await core.listDocuments()).find((each) => each.name === "Harbour review");
    if (!doc) throw new Error("Missing Document.");
    expect(doc.notCited).toBe(true);

    const second = await core.connectAgent({
      name: "Gemini CLI",
      folderIds: [coast.id, NOT_IN_A_FOLDER_ID],
      propose: true,
    });
    const other = await connectLegacyAgent(second.launch);
    const mend = refuseChangesOf(dataDir, "agent_file_versions", "mind_id");
    try {
      expect((await handOver(other, { path, folderId: coast.id })).isError).toBe(true);
    } finally {
      mend();
    }
    await other.close();

    const loggedBefore = log.lines.length;
    const reopened = await restart();
    expect((await reopened.listDocuments()).find((each) => each.id === doc.id)?.notCited).toBe(
      true,
    );
    expect(restoredLogs(log.lines.slice(loggedBefore))).toEqual([]);
    await reopened.close();
  });
});
