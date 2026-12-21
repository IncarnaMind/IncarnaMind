import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  type ChatModelChoice,
  type ChatProvider,
  type Core,
  DATABASE_FILE,
  InvalidInputError,
} from "../../src/core";
import type { SystemCalendarEvent } from "../../src/core/adapters";
import { createFakeSystemCalendar } from "../../src/core/calendars/fakeSystem";
import { openDatabase } from "../../src/core/storage";
import { mindModelOf, setMindModel } from "../../src/shared/mindModel";
import { resolveProposals } from "../../src/shared/proposals";
import { answerEnded } from "../helpers/citations";
import {
  createMemoryKeychain,
  createTempDataFolder,
  manualClock,
  nextEvent,
  saveProviderUnasked,
  startCore,
} from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { judgesNothing, type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { stoppedMeeting, transcribingCore, until } from "../helpers/transcription";

const OWN_MODEL = "gpt-5-mini";
const SETTINGS_MODEL = "claude-haiku-5-5";
const OTHER_MODEL = "gpt-6-luna";
const LOCAL_MODEL = "qwen3.5:4b";

/** Seeds a Note's own pick in `mind_updates`, as earlier versions wrote it. */
function seedOwnPickInDb(dataDir: string, mindId: string, pick: ChatModelChoice): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const doc = new Y.Doc();
    try {
      const existing = db.all<{ data: Uint8Array }>(
        "SELECT data FROM mind_updates WHERE mind_id = ? AND deleted_at IS NULL ORDER BY rowid",
        [mindId],
      );
      for (const row of existing) Y.applyUpdate(doc, row.data);
      const before = Y.encodeStateVector(doc);
      setMindModel(doc, pick);
      const update = Y.encodeStateAsUpdate(doc, before);
      const at = new Date().toISOString();
      db.run(
        "INSERT INTO mind_updates (id, mind_id, data, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)",
        [randomUUID(), mindId, update, at, at],
      );
    } finally {
      doc.destroy();
    }
  } finally {
    db.close();
  }
}

async function allowAllFlows(core: Core, provider: ChatProvider): Promise<void> {
  if (!provider.service) return;
  for (const flow of ["chat", "checks", "edits"] as const) {
    await core.allowDataFlow(flow, provider.service.id).catch(() => undefined);
  }
}

function invitation(title: string, startMinutes: number): SystemCalendarEvent {
  const origin = manualClock().now().getTime();
  const time = (minutes: number) => new Date(origin + minutes * 60_000).toISOString();
  return {
    calendarId: "work",
    id: title,
    externalId: title,
    occurrence: null,
    title,
    start: time(startMinutes),
    end: time(startMinutes + 20),
    status: "confirmed",
    allDay: false,
    organizer: null,
    attendees: [{ name: "Lee", email: "lee@example.test", self: false, status: "accepted" }],
    url: null,
    notes: null,
    location: null,
  };
}

/**
 * Scripted model that handles checks, Edit with AI, call help, meeting notes and meeting briefs,
 * letting each test assert the exact provider and modelId in `models.specs`.
 */
function multiFeatureModels() {
  return scriptedModels(
    scriptedModel(
      (call: ModelCall) => {
        if (call.system.includes("meeting")) {
          return {
            text: "★ Confirm by Friday\n→ keeps it moving",
          };
        }
        return {
          text: "<text>The harbour opens at sunrise.</text>\n<why>Clarified opening time</why>",
        };
      },
      {
        judgesItsAnswers: true,
        generate(call) {
          if (call.system.includes("Prepare three distinct")) {
            const parts = JSON.parse(call.prompt).sources as { source: number; text: string }[];
            const row = parts.find((each) => each.text.includes("annual rate is $540"));
            const number = row?.source ?? 101;
            return {
              text: JSON.stringify([
                {
                  question: "What is the annual price?",
                  source: number,
                  quote: "The annual rate is $540.",
                },
                {
                  question: "When is payment due?",
                  source: number,
                  quote: "Payment is due within 30 days.",
                },
                {
                  question: "Is there an early rebate?",
                  source: number,
                  quote: "Customers get a rebate of $100.",
                },
              ]),
            };
          }
          if (call.prompt.includes("<transcript>")) {
            return {
              text: JSON.stringify({
                sections: [
                  {
                    heading: "Summary",
                    bullets: ["Confirmed pricing terms."],
                  },
                ],
              }),
            };
          }
          if (call.system.includes("claims") || call.prompt.includes("1.")) {
            return { text: "1: claim" };
          }
          return judgesNothing(call);
        },
      },
    ),
  );
}

describe("older per-Note model picks (#4902)", () => {
  test("check, Edit with AI, call help, meeting notes and meeting brief all use the Note's own pick before forget, the Settings model after forget, and its own pick again after Undo", async () => {
    const work = invitation("Review Northbridge terms sheet", 25);
    const system = createFakeSystemCalendar({
      access: "allowed",
      calendars: [{ id: "work", title: "Work", source: "Local", kind: "local" }],
      events: [work],
    });
    const models = multiFeatureModels();
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir, {
      systemCalendar: system,
      createChatModel: models.createChatModel,
    });
    try {
      const openai = await core.saveChatProvider({
        kind: "openai",
        apiKey: "sk-openai-test",
        modelId: OWN_MODEL,
        keepDefault: true,
      });
      const anthropic = await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-anthropic-test",
        modelId: SETTINGS_MODEL,
      });
      await allowAllFlows(core, openai);
      await allowAllFlows(core, anthropic);
      const own: ChatModelChoice = { providerId: openai.id, modelId: OWN_MODEL };

      // 1. Note for Check + Edit with AI.
      const folder = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(
          folder,
          "Northbridge terms sheet.txt",
          "The annual rate is $540. Payment is due within 30 days.",
        ),
      ]);
      if (!doc) throw new Error("Missing source document");

      const checkMind = await core.createMind({ title: "Old check note" });
      const checkClient = await connectToMind(core, checkMind.id);
      const text = "The harbour opens at dawn.";
      writeMind(checkClient, [note(text)]);
      setMindModel(checkClient.doc, own);
      await checkClient.settled();
      const blockId = String(checkClient.blocks.get(0).getAttribute("id"));

      // 2. Stopped meeting Note for Meeting notes (fill) — recorded and stopped before the live call.
      const fillMind = await core.createMind({ title: "Old fill note" });
      const fillClient = await connectToMind(core, fillMind.id);
      writeMind(fillClient, [note("Meeting agenda and pricing.")]);
      setMindModel(fillClient.doc, own);
      await fillClient.settled();
      const fillMeeting = await core.createMeeting({ mindId: fillMind.id });
      await core.startMeeting({ meetingId: fillMeeting.id });
      record(6_000);
      await until(core, fillMeeting.id, (t) => t.lines >= 2);
      await core.stopMeeting(fillMeeting.id);
      await until(core, fillMeeting.id, (t) => t.state === "saved");
      await vi.waitFor(
        async () => {
          const current = (await core.listMeetings()).find((each) => each.id === fillMeeting.id);
          expect(current?.fill?.state).toMatch(/^(filled|failed)$/);
        },
        { timeout: 5_000 },
      );

      // 3. Live meeting Note for Call help.
      const callMind = await core.createMind({ title: "Old call note" });
      const callClient = await connectToMind(core, callMind.id);
      setMindModel(callClient.doc, own);
      await callClient.settled();
      const liveCall = await core.createMeeting({ mindId: callMind.id });
      await core.startMeeting({ meetingId: liveCall.id });
      record(3_000);
      await until(core, liveCall.id, (t) => t.lines >= 1);

      // 4. Upcoming calendar Note for Meeting brief.
      await core.connectCalendar("mac");
      const events = await core.listCalendarEvents({ from: work.start, to: work.end });
      const event = events.find((each) => each.title === work.title);
      if (!event) throw new Error("Missing calendar event");
      const briefMindId = (await core.takeEventNotes(event.id)).mindId;
      const group = await core.createLibraryGroup({ name: "Northbridge", description: "" });
      await core.moveToFolder({
        mindIds: [briefMindId],
        documentIds: [doc.id],
        folderId: group.id,
      });
      const briefClient = await connectToMind(core, briefMindId);
      setMindModel(briefClient.doc, own);
      await briefClient.settled();

      const lastSpecAfter = async (workFn: () => Promise<void>) => {
        const before = models.specs.length;
        await workFn();
        const added = models.specs.slice(before);
        expect(added.length).toBeGreaterThan(0);
        return added.map((each) => ({ kind: each.kind, modelId: each.modelId }));
      };

      const runCheck = () =>
        lastSpecAfter(async () => {
          await core.findMindClaims({ requestId: randomUUID(), mindId: checkMind.id, mode: "all" });
        });

      const runEdit = () =>
        lastSpecAfter(async () => {
          const edited = await core.editWithAi({
            requestId: randomUUID(),
            mindId: checkMind.id,
            from: { blockId, offset: 0 },
            to: { blockId, offset: text.length },
            text,
            action: "improve",
          });
          expect(edited.kind).not.toBe("not-ready");
          // Reject any proposals so the block text stays identical for the next phase.
          checkClient.doc.transact(() => {
            resolveProposals(checkClient.blocks, () => true, "reject");
          });
          await checkClient.settled();
        });

      const runCallHelp = () =>
        lastSpecAfter(async () => {
          const asked = await core.askMeetingHelp({
            meetingId: liveCall.id,
            kind: "answer",
          });
          if (asked.asked) await answerEnded(core, asked.answerId);
        });

      const runMeetingNotes = () =>
        lastSpecAfter(async () => {
          const currentBefore = (await core.listMeetings()).find(
            (each) => each.id === fillMeeting.id,
          );
          if (currentBefore?.fill?.state === "filled") {
            await core.undoMeetingFill(fillMeeting.id);
          }
          const before = models.specs.length;
          await core.fillMeetingNotes(fillMeeting.id);
          await vi.waitFor(
            async () => {
              expect(models.specs.length).toBeGreaterThan(before);
              const current = (await core.listMeetings()).find(
                (each) => each.id === fillMeeting.id,
              );
              expect(current?.fill?.state).toMatch(/^(filled|failed|off)$/);
            },
            { timeout: 5_000 },
          );
        });

      const runMeetingBrief = () =>
        lastSpecAfter(async () => {
          // Toggle notCited briefly to clear any cached brief for the same route on Undo.
          await core.setNotCited(doc.id, true);
          await core.setNotCited(doc.id, false);
          const prep = await core.getMeetingBriefPreparation(briefMindId);
          expect(prep?.route).toBeTruthy();
          if (!prep?.route) throw new Error("Expected brief route");
          await core.prepareMeetingBrief(briefMindId, prep.route.id);
        });

      const ownExpected = { kind: "openai", modelId: OWN_MODEL };
      const settingsExpected = { kind: "anthropic", modelId: SETTINGS_MODEL };

      // Phase 1: BEFORE forget — all 5 features send to the Note's own pick.
      const listed = await core.listNoteModelPicks();
      expect(listed.total).toBe(4);
      expect(listed.groups).toHaveLength(1);
      expect(listed.groups[0]).toMatchObject({ model: own, count: 4, local: false });
      expect(mindModelOf(checkClient.doc)).toEqual(own);

      expect(await runCheck()).toContainEqual(ownExpected);
      expect(await runEdit()).toContainEqual(ownExpected);
      expect(await runCallHelp()).toContainEqual(ownExpected);
      expect(await runMeetingNotes()).toContainEqual(ownExpected);
      expect(await runMeetingBrief()).toContainEqual(ownExpected);

      // Phase 2: AFTER forget — all 5 features send to the Settings model.
      const forgotten = await core.forgetNoteModelPicks(listed.notes);
      expect(forgotten).toHaveLength(4);
      expect((await core.listNoteModelPicks()).total).toBe(0);
      // Loaded Note's synced Yjs doc updates immediately too.
      expect(mindModelOf(checkClient.doc)).toBeNull();

      expect(await runCheck()).toContainEqual(settingsExpected);
      expect(await runEdit()).toContainEqual(settingsExpected);
      expect(await runCallHelp()).toContainEqual(settingsExpected);
      expect(await runMeetingNotes()).toContainEqual(settingsExpected);
      expect(await runMeetingBrief()).toContainEqual(settingsExpected);

      // Phase 3: AFTER Undo — all 5 features send to the Note's own pick again.
      const restored = await core.restoreNoteModelPicks(forgotten);
      expect(restored).toHaveLength(4);
      expect((await core.listNoteModelPicks()).total).toBe(4);
      expect(mindModelOf(checkClient.doc)).toEqual(own);

      expect(await runCheck()).toContainEqual(ownExpected);
      expect(await runEdit()).toContainEqual(ownExpected);
      expect(await runCallHelp()).toContainEqual(ownExpected);
      expect(await runMeetingNotes()).toContainEqual(ownExpected);
      expect(await runMeetingBrief()).toContainEqual(ownExpected);
    } finally {
      core.close();
    }
  });

  test("excludes Notes equal to Settings, without a pick, deleted/in Trash, and removed local models (#2853)", async () => {
    const dataDir = await createTempDataFolder();
    const keychain = createMemoryKeychain();
    const models = multiFeatureModels();
    const { core, record } = await transcribingCore(dataDir, {
      keychain,
      createChatModel: models.createChatModel,
    });
    try {
      const local = await core.saveChatProvider({ kind: "ollama", modelId: LOCAL_MODEL });
      const openai = await saveProviderUnasked(core, {
        kind: "openai",
        apiKey: "sk-openai",
        modelId: OWN_MODEL,
        keepDefault: true,
      });
      const anthropic = await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-anthropic",
        modelId: SETTINGS_MODEL,
      });
      await allowAllFlows(core, openai);
      await allowAllFlows(core, anthropic);

      const own: ChatModelChoice = { providerId: openai.id, modelId: OWN_MODEL };
      const sameAsSettings: ChatModelChoice = {
        providerId: anthropic.id,
        modelId: SETTINGS_MODEL,
      };
      const removedLocal: ChatModelChoice = { providerId: local.id, modelId: LOCAL_MODEL };

      // 1. Eligible Note (live, pick on saved service, differs from Settings).
      const eligible = await core.createMind({ title: "Eligible" });
      seedOwnPickInDb(dataDir, eligible.id, own);

      // 2. Note with pick equal to Settings model.
      const equal = await core.createMind({ title: "Equal" });
      seedOwnPickInDb(dataDir, equal.id, sameAsSettings);

      // 3. Note with no pick.
      await core.createMind({ title: "No pick" });

      // 4. Note in Trash (Recently deleted).
      const trashed = await core.createMind({ title: "Trashed" });
      seedOwnPickInDb(dataDir, trashed.id, own);
      await core.deleteMind(trashed.id);

      // 5. Permanently deleted (purged) Note.
      const purged = await core.createMind({ title: "Purged" });
      seedOwnPickInDb(dataDir, purged.id, own);
      await core.deleteMind(purged.id);
      await core.deletePermanently([{ kind: "mind", id: purged.id }]);

      // 6. Note with a removed local model (#2853).
      const localNote = await core.createMind({ title: "Removed local" });
      const localClient = await connectToMind(core, localNote.id);
      writeMind(localClient, [note("Local meeting notes.")]);
      setMindModel(localClient.doc, removedLocal);
      await localClient.settled();
      await core.deleteChatProvider(local.id);

      const listed = await core.listNoteModelPicks();
      expect(listed.total).toBe(1);
      expect(listed.notes).toEqual([{ mindId: eligible.id, model: own }]);
      expect(listed.groups).toHaveLength(1);
      expect(listed.hasLocal).toBe(false);
      expect(listed.settingsIsCloud).toBe(true);

      // Forgetting leaves the removed-local Note untouched, and its meeting still waits (#2853).
      const forgotten = await core.forgetNoteModelPicks();
      expect(forgotten).toEqual([{ mindId: eligible.id, model: own }]);
      expect(mindModelOf(localClient.doc)).toEqual(removedLocal);

      const meeting = await core.createMeeting({ mindId: localNote.id });
      await core.startMeeting({ meetingId: meeting.id });
      record(6_000);
      await until(core, meeting.id, (t) => t.lines >= 2);
      const specsBeforeStop = models.specs.length;
      await stoppedMeeting(core, dataDir, meeting.id);
      await vi.waitFor(async () => {
        const current = (await core.listMeetings()).find((each) => each.id === meeting.id);
        expect(current?.fill).toMatchObject({
          state: "off",
          problem: { kind: "model-removed" },
        });
      });
      expect(models.specs.slice(specsBeforeStop)).toEqual([]);
    } finally {
      core.close();
    }
  });

  test("leaves untouched any Note whose pick changed between read and forget, or between forget and Undo", async () => {
    const dataDir = await createTempDataFolder();
    const keychain = createMemoryKeychain();
    const models = multiFeatureModels();
    const core = startCore(dataDir, { keychain, createChatModel: models.createChatModel });
    try {
      const openai = await saveProviderUnasked(core, {
        kind: "openai",
        apiKey: "sk-openai",
        modelId: OWN_MODEL,
        keepDefault: true,
      });
      await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-anthropic",
        modelId: SETTINGS_MODEL,
      });

      const pickA: ChatModelChoice = { providerId: openai.id, modelId: OWN_MODEL };
      const pickB: ChatModelChoice = { providerId: openai.id, modelId: OTHER_MODEL };

      const noteKeep = await core.createMind({ title: "Unchanged" });
      const noteChangedBeforeForget = await core.createMind({ title: "Changed before forget" });
      const noteChangedBeforeUndo = await core.createMind({ title: "Changed before undo" });

      const cKeep = await connectToMind(core, noteKeep.id);
      const cBeforeForget = await connectToMind(core, noteChangedBeforeForget.id);
      const cBeforeUndo = await connectToMind(core, noteChangedBeforeUndo.id);
      setMindModel(cKeep.doc, pickA);
      setMindModel(cBeforeForget.doc, pickA);
      setMindModel(cBeforeUndo.doc, pickA);
      await Promise.all([cKeep.settled(), cBeforeForget.settled(), cBeforeUndo.settled()]);

      const listed = await core.listNoteModelPicks();
      expect(listed.total).toBe(3);

      // Mutate one Note's pick in between read and forget.
      setMindModel(cBeforeForget.doc, pickB);
      await cBeforeForget.settled();

      const forgotten = await core.forgetNoteModelPicks(listed.notes);
      expect(forgotten.map((each) => each.mindId).sort()).toEqual(
        [noteKeep.id, noteChangedBeforeUndo.id].sort(),
      );
      expect(mindModelOf(cKeep.doc)).toBeNull();
      expect(mindModelOf(cBeforeUndo.doc)).toBeNull();
      // The one changed in between stayed at pickB.
      expect(mindModelOf(cBeforeForget.doc)).toEqual(pickB);

      // Mutate another Note's pick in between forget and Undo.
      setMindModel(cBeforeUndo.doc, pickB);
      await cBeforeUndo.settled();

      const restored = await core.restoreNoteModelPicks(forgotten);
      expect(restored).toEqual([{ mindId: noteKeep.id, model: pickA }]);
      expect(mindModelOf(cKeep.doc)).toEqual(pickA);
      // The one changed in between forget and Undo was NOT overwritten.
      expect(mindModelOf(cBeforeUndo.doc)).toEqual(pickB);

      // Malformed input is rejected cleanly.
      await expect(core.forgetNoteModelPicks("bad" as never)).rejects.toBeInstanceOf(
        InvalidInputError,
      );
      await expect(core.restoreNoteModelPicks("bad" as never)).rejects.toBeInstanceOf(
        InvalidInputError,
      );
    } finally {
      core.close();
    }
  });

  test("reports local-to-cloud flags accurately, sends nothing on forget, and asks for consent on the next request", async () => {
    const dataDir = await createTempDataFolder();
    const keychain = createMemoryKeychain();
    const models = multiFeatureModels();
    const core = startCore(dataDir, { keychain, createChatModel: models.createChatModel });
    try {
      const local = await core.saveChatProvider({ kind: "ollama", modelId: LOCAL_MODEL });
      const anthropic = await saveProviderUnasked(core, {
        kind: "anthropic",
        apiKey: "sk-anthropic",
        modelId: SETTINGS_MODEL,
        keepDefault: true,
      });
      await core.updateSettings({
        user: { chatModel: { providerId: anthropic.id, modelId: SETTINGS_MODEL } },
      });
      const docPath = join(await createTempDataFolder(), "memo.txt");
      await writeFile(docPath, "Quarterly revenue reached $12M.");
      const added = await core.addDocuments([docPath]);
      const docId = added.documents[0]?.id ?? "";
      await vi.waitFor(async () => {
        const doc = (await core.listDocuments()).find((each) => each.id === docId);
        expect(doc?.status).toBe("ready");
      });

      const localNote = await core.createMind({ title: "Local note" });
      const client = await connectToMind(core, localNote.id);
      writeMind(client, [note("Quarterly revenue reached $12M.")]);
      setMindModel(client.doc, { providerId: local.id, modelId: LOCAL_MODEL });
      await client.settled();

      const listed = await core.listNoteModelPicks();
      expect(listed.total).toBe(1);
      expect(listed.hasLocal).toBe(true);
      expect(listed.localCount).toBe(1);
      expect(listed.settingsIsCloud).toBe(true);
      expect(listed.groups[0]?.local).toBe(true);

      // Forgetting sends nothing and triggers no consent request.
      const consentAsked: string[] = [];
      core.on("consent.requested", (req) => consentAsked.push(req.flow.service.id));
      const specsBefore = models.specs.length;
      const forgotten = await core.forgetNoteModelPicks(listed.notes);
      expect(forgotten).toHaveLength(1);
      expect(models.specs.length).toBe(specsBefore);
      expect(consentAsked).toEqual([]);

      // The next request follows the Settings model's consent path (asks, sends nothing if declined).
      const asked = nextEvent(core, "consent.requested");
      const checking = core.findMindClaims({
        requestId: randomUUID(),
        mindId: localNote.id,
        mode: "all",
      });
      const request = await asked;
      expect(request.flow.service.id).toBe(anthropic.service?.id);
      await core.respondToConsent(request.requestId, false);
      const outcome = await checking;
      expect(outcome).toMatchObject({
        kind: "not-ready",
        readiness: { reason: "consent-declined" },
      });
      expect(models.specs.length).toBe(specsBefore);
    } finally {
      core.close();
    }
  });
});
