import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import * as Y from "yjs";
import { APPLIED_CHANGE_KEY } from "../../shared/appliedChangeRecord";
import { translate } from "../../shared/i18n";
import { mindName } from "../../shared/naming";
import { wordFontsOf, wordLookOf } from "../../shared/wordLook";
import { RESULT_SETTINGS, withoutResults } from "../answers/checks/withoutResults";
import { DEFAULT_MIND_KIND } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import { MY_COMMENTS_KEY } from "../exports/noteComments";
import { accessFor, isKnownKind, parseKind } from "../mindAccess";
import { madeMindOptions, parseCreateMindInput, parseMindId } from "../minds";
import { touchedBy } from "../noteTouches";
import { unlessRefused } from "../refusedWrites";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiMinds(
  ctx: Stage36,
): Pick<
  Core,
  | "createMind"
  | "duplicateMind"
  | "saveMindAsSource"
  | "updateMindSourceSnapshot"
  | "restoreMindSourceSnapshot"
  | "removeMindSource"
  | "checkWordFile"
  | "importWordFile"
  | "discardWordFile"
  | "addWordOriginal"
  | "retryWordImport"
  | "removeWordImport"
  | "convertWordFile"
  | "officeConverter"
  | "convertWithOffice"
  | "showSkippedFile"
  | "wordFonts"
  | "listMinds"
  | "listCitedIn"
  | "renameMind"
  | "deleteMind"
  | "openMind"
  | "applyMindUpdate"
  | "unsavedChanges"
  | "saveChangesAgain"
  | "takeLostChanges"
  | "closeMind"
  | "settleUnfinished"
  | "saveCheckpoint"
  | "listCheckpoints"
  | "compareCheckpoints"
  | "restoreCheckpoint"
  | "renameCheckpoint"
> {
  const {
    CONVERTIBLE,
    acceptedFixAskRequests,
    adapters,
    agentChanges,
    checkpoints,
    citedIn,
    content,
    convertedCopy,
    db,
    discardWordCopy,
    documents,
    filePathOf,
    late,
    leftEmptyNotes,
    listedMinds,
    madeWhole,
    makeMind,
    mindSources,
    minds,
    mindsChanged,
    olderOfficeTarget,
    ownAiConversations,
    rebuildFigureRetention,
    recordFixAskLanded,
    removeMind,
    renameJoinedTranscripts,
    settings,
    settleUnfinished,
    skippedForShowing,
    unsaved,
    usageData,
    wordConversions,
    wordImports,
    writableMind,
  } = ctx;
  return {
    createMind: async (input) =>
      leftEmptyNotes.made(input, () =>
        makeMind(parseCreateMindInput(input), madeMindOptions(input)),
      ),
    duplicateMind: async (mindId) => {
      const source = minds.get(mindId);
      const name = mindName(source) || translate(settings.get().language, "mind.untitled");
      const settingsOfSource = content.readSettings(source.id, (mindSettings) => [
        ...mindSettings.entries(),
      ]);
      const asNew = () =>
        makeMind({
          title: translate(settings.get().language, "mind.copyName", { name }),
          kind: parseKind(source.kind) ?? DEFAULT_MIND_KIND,
          folderId: source.folderId,
        });
      const copy = madeWhole(asNew, (made) => {
        content.apply(made.id, withoutResults(content.state(source.id)));
        // The copy is the source's, choices included: the new-Mind defaults makeMind wrote would
        // otherwise race the source's in the merge, and one of the two would win by client id.
        content.editSettings(made.id, (mindSettings) => {
          for (const key of [...mindSettings.keys()]) mindSettings.delete(key);
          for (const [key, value] of settingsOfSource) {
            if (key === APPLIED_CHANGE_KEY || key === MY_COMMENTS_KEY || RESULT_SETTINGS.has(key))
              continue;
            mindSettings.set(key, value);
          }
        });
        wordImports.copyPackage(source.id, made.id);
        minds.setDuplicatedFrom(made.id, source.id);
      });
      return minds.get(copy.id);
    },
    saveMindAsSource: async (mindId) => mindSources.use(writableMind(mindId).id),
    updateMindSourceSnapshot: async (mindId) => mindSources.update(writableMind(mindId).id),
    restoreMindSourceSnapshot: async (documentId, input) => {
      if (
        !isRecord(input) ||
        typeof input.text !== "string" ||
        typeof input.snapshotAt !== "string" ||
        Number.isNaN(new Date(input.snapshotAt).getTime())
      )
        throw new InvalidInputError({ key: "error.mindSource.restore" });
      return mindSources.restore(documentId, {
        text: input.text,
        snapshotAt: input.snapshotAt,
      });
    },
    removeMindSource: async (mindId) => mindSources.remove(writableMind(mindId).id),
    checkWordFile: async (path, folderId) => wordImports.check(path, folderId),
    importWordFile: async (input) => {
      const path = isRecord(input) && typeof input.path === "string" ? input.path : null;
      // A .doc's converted copy is not the User's original: it is never added as one, and its
      // temporary folder goes once the import is done.
      const converted = path !== null && wordConversions.has(path);
      try {
        return await wordImports.import(
          converted && isRecord(input) ? { ...input, addOriginal: false } : input,
        );
      } finally {
        if (path !== null) await discardWordCopy(path);
      }
    },
    discardWordFile: async (pathInput) => {
      await discardWordCopy(filePathOf(pathInput));
    },
    addWordOriginal: async (mindId, path) => {
      const mind = writableMind(mindId);
      return wordImports.addOriginal(mind.id, path);
    },
    retryWordImport: async (mindId) => wordImports.retry(writableMind(mindId).id),
    removeWordImport: async (mindId) => wordImports.remove(writableMind(mindId).id),
    convertWordFile: async (pathInput) => {
      const path = filePathOf(pathInput);
      if (![".doc", ".dot"].includes(extname(path).toLowerCase())) {
        return { outcome: "problem", problem: "unsupported" };
      }
      const copy = await convertedCopy(path, "docx");
      if ("problem" in copy) return { outcome: "problem", problem: copy.problem };
      const folder = await mkdtemp(join(adapters.paths.tempDir ?? tmpdir(), "incarnamind-word-"));
      const converted = join(folder, copy.name);
      try {
        await writeFile(converted, copy.converted, { mode: 0o600 });
      } catch (error) {
        await rm(folder, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
      wordConversions.set(converted, folder);
      return { outcome: "converted", path: converted, name: copy.name };
    },
    officeConverter: async () => ({
      available: adapters.officeConverter ? await adapters.officeConverter.available() : false,
    }),
    convertWithOffice: async (pathInput) => {
      const path = filePathOf(pathInput);
      const target = CONVERTIBLE[extname(path).toLowerCase()] ?? (await olderOfficeTarget(path));
      if (!target) return { outcome: "problem", problem: "unsupported" };
      const copy = await convertedCopy(path, target);
      if ("problem" in copy) return { outcome: "problem", problem: copy.problem };
      const document = await documents.addConverted({
        from: basename(path),
        name: copy.name,
        kind: target,
        bytes: copy.converted,
      });
      return { outcome: "added", document };
    },
    showSkippedFile: async (pathInput) => {
      const path = filePathOf(pathInput);
      if (!skippedForShowing.has(path)) {
        throw new InvalidInputError({ key: "error.files.notSkipped.show" });
      }
      if (!adapters.shell) throw new Error("This copy of IncarnaMind can't show files.");
      adapters.shell.showItemInFolder(path);
    },
    wordFonts: async (mindId) => {
      const mind = minds.get(mindId);
      return content.peek(mind.id, (fragment) => {
        const look = fragment.doc && wordLookOf(fragment.doc);
        return look ? wordFontsOf(look) : [];
      });
    },
    listMinds: async () => listedMinds(),
    listCitedIn: async () => citedIn.list(),
    renameMind: async (mindId, title) => {
      const mind = minds.rename(mindId, title);
      mindsChanged();
      // A joined Transcript's name follows its Note (#2579): every view reads the Document's name.
      renameJoinedTranscripts(mind);
      // A Meeting being recorded takes its words from the title too (#1031).
      late.noteReadAgain?.(mind.id);
      return mind;
    },
    deleteMind: async (mindId) => {
      await removeMind(mindId);
    },
    openMind: async (mindId) => {
      const mind = minds.get(mindId);
      // A Mind this version may only read is shown from what is stored: nothing is
      // settled, compacted or written, so its Yjs state stays exactly as it was.
      if (!isKnownKind(mind.kind)) {
        return { mind, access: "update-required", state: Y.encodeStateAsUpdate(new Y.Doc()) };
      }
      const prepared = content.prepareOpen(mind.id, (version) => accessFor(mind.kind, version));
      if (prepared.access === "read-only") {
        return {
          mind,
          access: prepared.access,
          state: prepared.state ?? content.storedState(mind.id),
        };
      }
      await wordImports.convertParts(mind.id);
      unlessRefused(db, "Tidying a Note as it opened", () => rebuildFigureRetention(mind.id));
      settleUnfinished(mind.id);
      return { mind, access: prepared.access, state: content.state(mind.id) };
    },
    applyMindUpdate: async (mindId, update) => {
      const id = writableMind(leftEmptyNotes.written(mindId)).id;
      const apply = () => agentChanges.applied(id, () => content.apply(id, update));
      const applied = () =>
        ownAiConversations.noteChanged(
          id,
          touchedBy(
            content.read(id, (b) => b.doc),
            apply,
          ),
        );
      if (!usageData.isSending()) return applied();
      const before = content.read(id, (blocks) =>
        blocks.doc ? acceptedFixAskRequests(blocks.doc) : new Set<string>(),
      );
      applied();
      const after = content.read(id, (blocks) =>
        blocks.doc ? acceptedFixAskRequests(blocks.doc) : new Set<string>(),
      );
      for (const requestId of after) {
        if (!before.has(requestId)) recordFixAskLanded(requestId);
      }
    },
    unsavedChanges: async () => unsaved.summary(),
    saveChangesAgain: async () => {
      content.storeWaiting();
      return unsaved.summary();
    },
    takeLostChanges: async () => unsaved.takeLost(),
    closeMind: async (mindId) => {
      content.close(parseMindId(mindId));
    },
    settleUnfinished: async (mindId) => {
      const mind = minds.get(mindId);
      if (!isKnownKind(mind.kind)) return;
      if (accessFor(mind.kind, content.contentVersion(mind.id)) === "read-only") return;
      settleUnfinished(mind.id);
    },
    saveCheckpoint: async (mindId, reason) => checkpoints.save(mindId, reason),
    listCheckpoints: async (mindId) => checkpoints.list(mindId),
    compareCheckpoints: async (input) => checkpoints.compare(input),
    restoreCheckpoint: async (mindId, checkpointId) => checkpoints.restore(mindId, checkpointId),
    renameCheckpoint: async (mindId, checkpointId, name) =>
      checkpoints.rename(mindId, checkpointId, name),
  };
}
