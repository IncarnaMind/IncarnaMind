/** Does one step of a plan (./plan.ts) through the core, and returns once the User was told it's done. */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { vi } from "vitest";
import * as Y from "yjs";
import type { Document } from "../../../src/core";
import type { DeckEdit } from "../../../src/core/api";
import { CITATION_NODE, PICTURE_NODE } from "../../../src/core/api";
import { sha256 } from "../documents";
import { connectToMind, type MindClient } from "../mindClient";
import { editMind, note } from "../minds";
import { PNG } from "../word";
import { audioOf } from "./audio";
import { DECK_BOX, deckOf } from "./deck";
import { untouched } from "./faults";
import type { Step } from "./plan";
import { settled } from "./view";
import { ADD, CHANGE_DECK, type World } from "./world";

const fileText = (name: string, lines: readonly string[]) => [`# ${name}`, ...lines].join("\n\n");

interface OpenNote {
  client: MindClient;
  undo: Y.UndoManager;
}

export function workIn(world: World) {
  const { core, places } = world;
  const open = new Map<string, OpenNote>();
  const saved = new Map<string, string>();
  const sittings = new Map<string, { id: string; steps: string[] }>();
  let call: string | null = null;
  let lastCall: string | null = null;
  let aiSteps: string[] = [];
  /** The versions kept, by the name given: one of an unchanged Note is the last one, renamed. */
  const kept = new Map<string, string>();
  /** Sentences `agents.ownCheck` said couldn't keep their evidence on each Note's last `checkNote`. */
  const unkeptChecks: Record<string, number> = {};
  core.on("agents.noteChanged", (change) => {
    if (change.kind === "changed" && change.step) aiSteps.push(change.step);
  });

  const pairingId = async () => (await core.getAgents()).pairings[0]?.id as string;
  const noteId = async (title: string) => {
    const found = (await core.listMinds()).find((each) => each.title === title);
    if (!found) throw new Error(`No Note “${title}”.`);
    return found.id;
  };
  const documentOf = async (name: string): Promise<Document> => {
    const found = (await core.listDocuments()).find((each) => each.name === name);
    if (!found) throw new Error(`No Document “${name}”.`);
    return found;
  };
  const folderId = async (name: string | null) => {
    if (name === null) return null;
    const found = (await core.getLibrary()).groups.find((each) => each.name === name);
    if (!found) throw new Error(`No Folder “${name}”.`);
    return found.id;
  };
  const deleted = async (kind: string, name: string) => {
    const found = (await core.listDeleted()).find(
      (each) => each.kind === kind && each.name === name,
    );
    if (!found) throw new Error(`No deleted ${kind} “${name}”.`);
    return { kind: found.kind, id: found.id };
  };
  const opened = async (title: string): Promise<OpenNote> => {
    const id = await noteId(title);
    const there = open.get(id);
    if (there) return there;
    const client = await connectToMind(core, id);
    const undo = new Y.UndoManager(client.blocks, { captureTimeout: 0 });
    const made = { client, undo };
    open.set(id, made);
    return made;
  };
  const shut = async (title: string) => {
    const id = await noteId(title);
    if (open.delete(id)) await core.closeMind(id);
  };
  const userSaves = (folder: string, name: string, lines: readonly string[]) => {
    untouched.mkdirSync(folder, { recursive: true });
    const path = join(folder, `${name}.md`);
    untouched.writeFileSync(path, fileText(name, lines));
    return path;
  };
  const ended = async (
    event: "agents.noteTurn" | "agents.ownCheck",
    start: () => Promise<unknown>,
  ): Promise<number> => {
    const over = new Promise<{ outcome: string; unkept: number }>((resolve) => {
      const off = core.on(event, (each) => {
        if ("state" in each && each.state === "working") return;
        off();
        resolve({
          outcome: "state" in each ? each.state : each.outcome,
          unkept: "unkept" in each && typeof each.unkept === "number" ? each.unkept : 0,
        });
      });
    });
    const started = await start();
    const { kind, start: begun } = (started ?? {}) as { kind?: string; start?: { kind: string } };
    // The User is told at once that there is nothing to check against.
    if (begun?.kind === "problem") return 0;
    if (kind !== undefined && kind !== "started" && kind !== "own-ai") {
      throw new Error(`It didn't start: ${JSON.stringify(started)}`);
    }
    const finished = await over;
    if (finished.outcome === "failed") throw new Error("The request is shown as failed.");
    return finished.unkept;
  };
  const added = async (paths: string[], where: { groupId?: string }) => {
    const { skipped } = await core.addDocuments(paths, where);
    if (skipped.length > 0) throw new Error(`Not added: ${JSON.stringify(skipped)}`);
  };
  const listed = async (folder: string) => {
    const path = join(places.files, folder);
    const found = (await core.listLinkedFolders()).find(
      (each) => basename(each.path) === basename(path),
    );
    if (!found) throw new Error(`No Linked folder “${folder}”.`);
    return found;
  };

  const deckWritten = (edit: DeckEdit) => {
    if (edit.kind !== "saved") throw new Error(`The deck wasn't written: ${JSON.stringify(edit)}`);
    return edit;
  };
  const askedOf = async (note: string, words: string) => {
    await ended("agents.noteTurn", async () =>
      core.askInNote({ mindId: await noteId(note), words, conversationId: null }),
    );
  };

  const run = async (step: Step): Promise<void> => {
    switch (step.do) {
      case "note":
        await core.createMind({ title: step.title, folderId: await folderId(step.folder) });
        return;
      case "type":
      case "pasteText": {
        const { client } = await opened(step.note);
        const added = step.do === "type" ? [step.text] : step.lines;
        editMind(client, (blocks) => [...blocks, ...added.map((text) => note(text))]);
        return client.settled();
      }
      case "pastePicture": {
        const { client } = await opened(step.note);
        const src = `data:image/png;base64,${PNG.toString("base64")}`;
        editMind(client, (blocks) => [
          ...blocks,
          { type: PICTURE_NODE, attrs: { src, alt: "Chart" } },
        ]);
        return client.settled();
      }
      case "undoTyping": {
        const { client, undo } = await opened(step.note);
        undo.undo();
        return client.settled();
      }
      case "renameNote":
        await core.renameMind(await noteId(step.note), step.to);
        return;
      case "duplicateNote":
        await core.duplicateMind(await noteId(step.note));
        return;
      case "deleteNote": {
        const id = await noteId(step.note);
        await shut(step.note);
        return core.deleteMind(id);
      }
      case "restoreNote":
        await core.restore([await deleted("mind", step.note)]);
        return;
      case "deleteForGood":
        return core.deletePermanently([await deleted("mind", step.note)]);
      case "keepVersion": {
        const id = await noteId(step.note);
        const { id: version } = await core.saveCheckpoint(id, "compare");
        await core.renameCheckpoint(id, version, step.name);
        kept.set(step.name, version);
        return;
      }
      case "backToVersion": {
        const id = await noteId(step.note);
        await core.restoreCheckpoint(id, kept.get(step.name) as string);
        return;
      }
      case "addFiles": {
        const paths = step.files.map((each) => userSaves(places.files, each.name, each.lines));
        const groupId = await folderId(step.folder);
        return added(paths, groupId === null ? {} : { groupId });
      }
      case "linkFolder": {
        const folder = join(places.files, step.folder);
        for (const each of step.files) userSaves(folder, each.name, each.lines);
        await core.addLinkedFolder(folder);
        return;
      }
      case "saveLinkedFile": {
        await settled(core);
        const path = userSaves(join(places.files, step.folder), step.file, step.lines);
        const saved = sha256(readFileSync(path));
        await vi.waitFor(
          async () => {
            const documents = await core.listDocuments();
            if (!documents.some((each) => each.path === path && each.contentHash === saved)) {
              throw new Error(`The new “${step.file}” wasn't read.`);
            }
          },
          { timeout: 20_000, interval: 20 },
        );
        return;
      }
      case "removeLinkedFolder":
        return core.removeLinkedFolder((await listed(step.folder)).id);
      case "renameFile":
        await core.renameDocument((await documentOf(step.file)).id, step.to);
        return;
      case "deleteFiles": {
        const ids: string[] = [];
        for (const file of step.files) ids.push((await documentOf(file)).id);
        return core.deleteDocuments(ids);
      }
      case "restoreFile":
        await core.restore([await deleted("document", step.file)]);
        return;
      case "newVersion": {
        await settled(core);
        const [old, added] = [await documentOf(step.file), await documentOf(step.added)];
        await core.makeNewVersion({ documentId: old.id, addedId: added.id });
        return;
      }
      case "highlight": {
        await settled(core);
        await core.createAnnotation({
          documentId: (await documentOf(step.file)).id,
          parts: [{ unit: null, text: step.line }],
          colour: "yellow",
          note: `About ${step.file}`,
        });
        return;
      }
      case "folder":
        await core.createLibraryGroup({
          name: step.name,
          description: "",
          parentId: await folderId(step.parent),
        });
        return;
      case "renameFolder": {
        const id = (await folderId(step.folder)) as string;
        await core.updateLibraryGroup(id, { name: step.to, description: "Renamed." });
        return;
      }
      case "deleteFolder":
        await core.deleteLibraryGroup((await folderId(step.folder)) as string);
        return;
      case "restoreFolder":
        await core.restore([await deleted("folder", step.folder)]);
        return;
      case "file": {
        const mindIds: string[] = [];
        for (const each of step.notes) mindIds.push(await noteId(each));
        const documentIds: string[] = [];
        for (const each of step.files) documentIds.push((await documentOf(each)).id);
        await core.moveToFolder({ mindIds, documentIds, folderId: await folderId(step.folder) });
        return;
      }
      case "language":
        await core.updateSettings({ user: { language: step.language } });
        return;
      case "author":
        await core.updateSettings({ user: { authorName: step.name } });
        return;
      case "key":
        await core.saveChatProvider({
          kind: step.provider,
          modelId: step.provider === "openai" ? "gpt-5-mini" : "claude-haiku-5-5",
          apiKey: step.key,
        });
        return;
      case "removeKey": {
        const [provider] = await core.listChatProviders();
        if (provider) await core.deleteChatProvider(provider.id);
        return;
      }
      case "openTab":
        await core.changeLayout("main", {
          type: "open",
          item: { kind: "mind", mindId: await noteId(step.note) },
        });
        return;
      case "closeTab": {
        const layout = await core.getLayout("main");
        const tab = layout.groups[0]?.tabs[0];
        if (tab) await core.changeLayout("main", { type: "close", tabId: tab.id });
        return;
      }
      case "export":
      case "exportAgain": {
        const id = await noteId(step.note);
        const key = `${id} ${step.format}`;
        const path = saved.get(key);
        const options = { format: step.format };
        const done =
          step.do === "exportAgain" && path !== undefined
            ? await core.rewriteMindExport(id, options, path)
            : await core.saveMindExport(id, options);
        if (done.status !== "saved") throw new Error(`It wasn't saved: ${JSON.stringify(done)}`);
        saved.set(key, done.file.path);
        return;
      }
      case "startCall": {
        const meeting = await core.createMeeting();
        await core.renameMind(meeting.mindId, step.title);
        await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
        call = meeting.id;
        lastCall = meeting.id;
        return;
      }
      case "talk":
        world.talk(step.seconds * 1_000);
        return;
      case "pauseCall":
        await core.pauseMeeting(call as string);
        return;
      case "resumeCall":
        await core.resumeMeeting(call as string);
        return;
      case "stopCall":
        await core.stopMeeting(call as string);
        call = null;
        return;
      case "keepLastAudio":
        if (!lastCall) throw new Error("No Meeting to keep.");
        if (
          (await audioOf(world)).some((meeting) => meeting.id === lastCall && meeting.parts > 0)
        ) {
          await core.keepMeetingAudio({ meetingId: lastCall, kept: true });
        }
        return;
      case "ask":
      case "askToChange": {
        const words = step.do === "ask" ? step.words : `${ADD}${step.line}`;
        if (step.do === "askToChange") aiSteps = [];
        return askedOf(step.note, words);
      }
      case "undoAiChange":
      case "redoAiChange": {
        const last = aiSteps.at(-1);
        if (last && step.do === "undoAiChange") await core.undoAgentChange(last);
        if (last && step.do === "redoAiChange") await core.redoAgentChange(last);
        return;
      }
      case "exportFigures": {
        const done = await core.saveFigureScheduleExport(await noteId(step.note));
        if (done.status !== "saved") throw new Error(`It wasn't saved: ${JSON.stringify(done)}`);
        return;
      }
      case "addDeck": {
        const path = join(places.files, `${step.deck}.pptx`);
        untouched.writeFileSync(path, deckOf(step.text));
        return added([path], {});
      }
      case "editDeck": {
        await settled(core);
        const deck = await documentOf(step.deck);
        const sitting = sittings.get(step.deck);
        const edit = deckWritten(
          await core.editDeck({
            documentId: deck.id,
            sittingId: sitting?.id ?? null,
            shown: deck.contentHash,
            edits: [
              {
                kind: "text",
                slide: 1,
                shape: DECK_BOX,
                paragraphs: [
                  { source: 0, runs: [{ source: { paragraph: 0, run: 0 }, text: step.text }] },
                ],
              },
            ],
          }),
        );
        const steps = [...(sitting?.steps ?? []), edit.stepId];
        sittings.set(step.deck, { id: edit.sittingId, steps });
        return;
      }
      case "undoDeckEdit": {
        const sitting = sittings.get(step.deck);
        const last = sitting?.steps.pop();
        if (sitting && last) deckWritten(await core.undoDeckEdit(sitting.id, last));
        return;
      }
      case "putDeckBack": {
        await settled(core);
        const deck = await documentOf(step.deck);
        const { sitting } = await core.keptDeckStates(deck.id);
        sittings.delete(step.deck);
        if (!sitting) throw new Error(`Nothing kept of “${step.deck}”.`);
        await core.restoreKeptDeck({
          documentId: deck.id,
          keptId: sitting.id,
          shown: deck.contentHash,
        });
        return;
      }
      case "askForDeckChange": {
        await settled(core);
        const { id } = await documentOf(step.deck);
        return askedOf(step.note, `${CHANGE_DECK}${id} ${step.text}`);
      }
      case "answerDeckChange": {
        await settled(core);
        const [waiting] = await core.deckProposals((await documentOf(step.deck)).id);
        if (!waiting) throw new Error(`No change of “${step.deck}” waits.`);
        if (step.accept) {
          await core.acceptDeckProposal(waiting.id);
          sittings.delete(step.deck);
        } else await core.rejectDeckProposal(waiting.id);
        return;
      }
      case "citeFile": {
        await settled(core);
        const document = await documentOf(step.file);
        const found = await core.findPassages({
          text: step.quote,
          mindId: null,
          scope: { folderIds: [], tagIds: [], documentIds: [document.id] },
        });
        const passage = found.find((each) => each.documentId === document.id);
        if (!passage) throw new Error(`No Passage of “${step.file}” holds its quoted words.`);
        const { client } = await opened(step.note);
        editMind(client, (blocks) => [
          ...blocks,
          {
            type: "paragraph",
            content: [
              { type: "text", text: `${passage.quote} ` },
              {
                type: CITATION_NODE,
                attrs: {
                  id: crypto.randomUUID(),
                  passageId: passage.passageId,
                  documentId: document.id,
                  documentName: document.name,
                  contentHash: document.contentHash,
                  pageFrom: passage.pageFrom,
                  pageTo: passage.pageTo,
                  location: passage.location,
                  quote: passage.quote,
                  check: "found",
                  checkReason: null,
                },
              },
            ],
          },
        ]);
        return client.settled();
      }
      case "checkNote": {
        await settled(core);
        const id = await noteId(step.note);
        const pairing = await pairingId();
        const unkept = await ended("agents.ownCheck", () => core.checkWithOwnAi(id, pairing));
        if (unkept > 0) unkeptChecks[step.note] = unkept;
        else delete unkeptChecks[step.note];
        return;
      }
      case "checkFile": {
        await settled(core);
        const { id } = await documentOf(step.file);
        const pairing = await pairingId();
        await ended("agents.ownCheck", () =>
          core.checkItem({ item: { kind: "file", documentId: id }, pairingId: pairing }),
        );
        return;
      }
    }
  };
  return { run, unkept: () => ({ ...unkeptChecks }) };
}
