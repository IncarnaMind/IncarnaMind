import { fingerprintOfBlocks } from "../../shared/mindState";
import { yieldTurnIfLong } from "../agents/passagesWithPauses";
import { confirmCheckQuote } from "../answers/checks/confirmQuote";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import { judgedNowSliced, waitForTypingPause } from "../answers/checks/judgedNowAsync";
import { judgedNow } from "../answers/checks/standing";
import { InvalidInputError, isRecord } from "../errors";
import { inFlow } from "../timing/flows";
import { setupFileNotes } from "./setupFileNotes";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiChecks(
  ctx: Stage36,
): Pick<
  Core,
  | "suggestNext"
  | "cancelSuggestion"
  | "acceptSuggestion"
  | "getSuggestionStatus"
  | "editWithAi"
  | "cancelEdit"
  | "respondToEditAsk"
  | "checkSentences"
  | "cancelCheck"
  | "checkClaim"
  | "chooseRecordCiteSource"
  | "checkItem"
  | "stopItemCheck"
  | "listItemCheckers"
  | "checkStates"
  | "readCheckDoc"
  | "fixedSince"
  | "confirmCheckQuote"
  | "pictureNotRead"
  | "editFileAsNote"
  | "planContradictionCheck"
  | "checkContradictions"
  | "planMindCheck"
  | "holdMindCheck"
  | "waitForCheckDocuments"
  | "findMindClaims"
  | "checkMind"
  | "libraryListsVersion"
  | "getFigureSchedule"
  | "getFigureScheduleChange"
  | "judgedWithNow"
  | "documentsAddedSinceChecks"
  | "getJevSettings"
  | "saveJevSettings"
  | "removeJevSettings"
  | "listDecisionHosts"
  | "setDecisionKey"
  | "removeDecisionKey"
  | "getCheckDecision"
  | "listSkills"
  | "previewSkillImport"
  | "importSkill"
  | "cancelSkillImport"
  | "setSkillEnabled"
  | "removeSkill"
  | "duplicateSkill"
  | "setMeetingTemplateFillUncovered"
  | "getSkillDraft"
  | "createSkill"
  | "updateSkill"
  | "listRemovedBuiltInSkills"
  | "restoreBuiltInSkills"
> {
  const {
    aiOutputs,
    checkDecisionKeyGone,
    checkItems,
    checkTargets,
    checks,
    content,
    decisionChoice,
    decisionHosts,
    decisionsChanged,
    editAsks,
    edits,
    figureScheduleChangeFor,
    fileChecks,
    handedFiles,
    jev,
    jevChanged,
    lifetime,
    readFigureSchedule,
    skills,
    skillsChanged,
    suggestions,
    userLibraryVersion,
    withWholeTableRelease,
  } = ctx;
  const fileNotes = setupFileNotes(ctx);
  return {
    suggestNext: (request) => inFlow("suggestion", () => suggestions.suggest(request)),
    cancelSuggestion: async (requestId) => suggestions.cancel(requestId),
    acceptSuggestion: async (input) => suggestions.accept(input),
    getSuggestionStatus: () => suggestions.status(),
    editWithAi: (input) => edits.editWithAi(input),
    cancelEdit: async (requestId) => edits.cancel(requestId),
    respondToEditAsk: async (input) => {
      if (!isRecord(input) || typeof input.requestId !== "string") {
        throw new InvalidInputError({ key: "error.edit.ask" });
      }
      editAsks.get(input.requestId)?.(input.accept === true);
    },
    checkSentences: (input) => inFlow(input.action, () => checks.checkSentences(input)),
    cancelCheck: async (requestId) => {
      checkItems.cancel(requestId);
      checks.cancel(requestId);
    },
    checkClaim: (input) => inFlow("check-claim", () => checks.checkClaim(input)),
    chooseRecordCiteSource: (input) =>
      inFlow("check-claim", () => checks.chooseRecordCiteSource(input)),
    checkItem: (input) =>
      inFlow("verify", async () =>
        fileNotes.offeredAsNote(input.item, await checkItems.checkItem(input)),
      ),
    stopItemCheck: async (item) => checkItems.stopItemCheck(item),
    listItemCheckers: (item) => checkItems.itemCheckers(item),
    checkStates: async (items) => {
      if (!Array.isArray(items) || items.length <= 1) return checkItems.checkStates(items);
      const results: ReturnType<typeof checkItems.checkStates> = [];
      let turnStarted = Date.now();
      for (const item of items) {
        turnStarted = await yieldTurnIfLong(turnStarted);
        if (lifetime.signal.aborted) return results;
        results.push(...checkItems.checkStates([item]));
      }
      return results;
    },
    readCheckDoc: async (item) => checkItems.readCheckDoc(item),
    fixedSince: async (item) => checkItems.fixedSince(item),
    confirmCheckQuote: async (input) => confirmCheckQuote(fileChecks.content, input),
    pictureNotRead: (input) => checks.pictureNotRead(input),
    editFileAsNote: (item) => fileNotes.edit(item),
    planContradictionCheck: (mindId) => checks.planContradictionCheck(mindId),
    checkContradictions: (input) =>
      inFlow("contradictions", () =>
        withWholeTableRelease(() => checks.checkContradictions(input)),
      ),
    planMindCheck: (mindId, mode, allDocuments, figureIds, blockIds) =>
      checks.planMindCheck(mindId, mode, allDocuments, figureIds, blockIds),
    holdMindCheck: async (input) => checks.holdMindCheck(input),
    waitForCheckDocuments: (input) => checks.waitForCheckDocuments(input),
    findMindClaims: (input) => inFlow("check-mind", () => checks.findMindClaims(input)),
    checkMind: async (input) => {
      const result = await inFlow("check-mind", () =>
        withWholeTableRelease(() => checks.checkMind(input)),
      );
      if (
        !lifetime.signal.aborted &&
        typeof input?.mindId === "string" &&
        handedFiles.ofMind(input.mindId)
      ) {
        aiOutputs.notify();
      }
      return result;
    },
    libraryListsVersion: async (mindId) => userLibraryVersion(mindId),
    getFigureSchedule: async (mindId) => readFigureSchedule(mindId),
    getFigureScheduleChange: async (mindId, since) => figureScheduleChangeFor(mindId, since),
    judgedWithNow: async (mindId) => {
      if (fileCheckIdOf(mindId) === null && content.isLoaded(mindId)) {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (!content.isLoaded(mindId)) break;
          const title = checkTargets.title(mindId);
          const live = content.read(mindId, (fragment) => ({
            fragment,
            basis: fingerprintOfBlocks(fragment),
          }));
          const sliced = await judgedNowSliced(live.fragment, title, live.basis, () =>
            content.isLoaded(mindId),
          );
          if (sliced !== null) {
            return { mindId, basis: live.basis, lines: Object.fromEntries(sliced) };
          }
          await waitForTypingPause();
        }
      }
      const title = checkTargets.title(mindId);
      return checkTargets.peek(mindId, (fragment) => ({
        mindId,
        basis: fingerprintOfBlocks(fragment),
        lines: Object.fromEntries(judgedNow(fragment, title)),
      }));
    },
    documentsAddedSinceChecks: async (mindId) => checks.documentsAddedSinceChecks(mindId),
    getJevSettings: () => jev.status(),
    saveJevSettings: async (input) => {
      await jev.save(input);
      return jevChanged();
    },
    removeJevSettings: async () => {
      await jev.remove();
      return jevChanged();
    },
    listDecisionHosts: () => decisionHosts.list(),
    setDecisionKey: async (input) => decisionsChanged(await decisionHosts.setKey(input)),
    removeDecisionKey: async (host) => {
      checkDecisionKeyGone([host]);
      return decisionsChanged(await decisionHosts.removeKey(host));
    },
    getCheckDecision: () => decisionChoice.status(),
    listSkills: async () => skills.list(),
    previewSkillImport: (path) => skills.preview(path),
    importSkill: async (importId) => {
      const skill = await skills.import(importId);
      skillsChanged();
      return skill;
    },
    cancelSkillImport: async (importId) => skills.cancel(importId),
    setSkillEnabled: async (skillId, enabled) => {
      const skill = skills.setEnabled(skillId, enabled);
      skillsChanged();
      return skill;
    },
    removeSkill: async (skillId) => {
      await skills.remove(skillId);
      skillsChanged();
    },
    duplicateSkill: async (skillId) => {
      const skill = await skills.duplicate(skillId);
      skillsChanged();
      return skill;
    },
    setMeetingTemplateFillUncovered: async (skillId, fill) => {
      const skill = skills.setMeetingFillUncovered(skillId, fill);
      skillsChanged();
      return skill;
    },
    getSkillDraft: async (skillId) => skills.draftOf(skillId),
    createSkill: async (draft) => {
      const result = await skills.create(draft);
      if (result.ok) skillsChanged();
      return result;
    },
    updateSkill: async (skillId, draft) => {
      const result = await skills.update(skillId, draft);
      if (result.ok) skillsChanged();
      return result;
    },
    listRemovedBuiltInSkills: async (options) => skills.removedBuiltIns(options),
    restoreBuiltInSkills: async (options) => {
      const restored = await skills.restoreBuiltIns(options);
      if (restored.length > 0) skillsChanged();
      return restored;
    },
  };
}
