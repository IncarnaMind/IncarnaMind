import type { NotJudgedReason } from "../../answers/checks/judgedOutside";
import type { NotAskedReason, OutsideCheck } from "../../answers/checks/mindCheck";
import type { Mind } from "../../api";
import { type LibraryLists, libraryVersion } from "../../library/lists";
import { AgentRefusedError, NotReachedError, text } from "../refusals";
import { noDocumentsRefusal } from "../reportMovedFiles";
import type { AccessStage3 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCitationCore } from "./citationCore";
import { HOUR_MS, MAX_CHECKS_AN_HOUR, SENT } from "./constants";
import type { createNotePaging } from "./notePaging";
import type { createNoteTold } from "./noteTold";
import type { AdmittedPairing } from "./noteTypes";
import { reachedFolders } from "./reach";
import type { createReadParts } from "./readParts";

export function createCheckTargets(
  base: AccessStage3,
  callFormatMod: ReturnType<typeof createCallFormat>,
  readPartsMod: ReturnType<typeof createReadParts>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  notePagingMod: ReturnType<typeof createNotePaging>,
  noteToldMod: ReturnType<typeof createNoteTold>,
) {
  const { deps, directKey, grant, t } = base;
  const { assertEditableMind } = callFormatMod;
  const { namesSaid } = readPartsMod;
  const { checkReach } = citationCoreMod;
  const { mindInScope, reaches, wrote } = notePagingMod;
  const { workFor } = noteToldMod;
  /**
   * The Library's lists this pairing's grant covers for a Check of `mindId` (#2525); undefined
   * when the pairing currently reaches no Folder or unfiled scope.
   */
  const listsForCheck = (pairing: AdmittedPairing, mindId: string): LibraryLists | undefined =>
    reachedFolders(deps, pairing).size > 0 ? workFor(pairing).lists(mindId).lists : undefined;
  const libraryVersionOf = (pairing: AdmittedPairing, mindId: string): string | null => {
    const lists = listsForCheck(pairing, mindId);
    return lists ? libraryVersion(lists) : null;
  };
  /**
   * The Check of a Note going now, started if none an agent started is: its sentences go to the
   * User's AI model, so a pairing starts `MAX_CHECKS_AN_HOUR` at most. Joining one is free, and so
   * is one that sent nothing: not allowed, held by the window's own Check, or with nothing new.
   */
  const checkOf = (pairing: AdmittedPairing, mindId: string): Promise<OutsideCheck> => {
    const { running, started } = deps.checkRuns;
    const going = running.get(mindId);
    if (going) return going;
    const now = deps.clock();
    const lately = (started.get(pairing.id) ?? []).filter((at) => at > now - HOUR_MS);
    if (lately.length >= MAX_CHECKS_AN_HOUR) {
      throw new AgentRefusedError(
        "too-many",
        t("agents.check.tooMany", { max: MAX_CHECKS_AN_HOUR }),
      );
    }
    started.set(pairing.id, [...lately, now]);
    const run = deps.checkNote(mindId, [...checkReach(pairing)], listsForCheck(pairing, mindId));
    run.then(
      (outcome) => {
        if (outcome.asked && outcome.usage && SENT.has(outcome.result.kind)) {
          deps.onOutsideMindCheck?.({
            pairingId: pairing.id,
            startedBy: grant?.kind === "conversation" ? "conversation" : "outside_agent",
            usage: outcome.usage,
          });
        }
        if (outcome.asked && SENT.has(outcome.result.kind)) return;
        const times = started.get(pairing.id) ?? [];
        const counted = times.indexOf(now);
        started.set(
          pairing.id,
          times.filter((_, index) => index !== counted),
        );
      },
      // A call that stopped waiting leaves it running: its failure is still said somewhere.
      (error: unknown) => {
        if (running.get(mindId) === run) running.delete(mindId);
        deps.reportError(error);
      },
    );
    running.set(mindId, run);
    return run;
  };
  const noDocuments = (mind: Mind, pairing: AdmittedPairing) =>
    noDocumentsRefusal(
      mind,
      { t, names: namesSaid },
      {
        omitted: deps.chosenScopeOmitted?.(mind.id),
        documentsLaidOut: (grant?.kind === "conversation" && grant.documentsLaidOut) || null,
        liveDocuments: deps.liveDocuments,
        reach: () => checkReach(deps.reachOf(pairing.id)),
      },
    );
  /** The Documents are there, only not read yet (#3906): the agent may try again in a while. */
  const stillReading = () => new AgentRefusedError("invalid", t("agents.check.reading"));
  /** Why a Check of `mind` sent nothing, in plain words. */
  const notAsked = (
    reason: NotAskedReason,
    mind: Mind,
    pairing: AdmittedPairing,
  ): AgentRefusedError => {
    switch (reason) {
      case "local-mode":
        return new AgentRefusedError("local-mode", t("agents.problem.local-mode"));
      case "beyond-reach":
        return new AgentRefusedError("outside-scope", t("agents.check.beyondReach"));
      case "no-documents":
        return noDocuments(mind, pairing);
      case "consent-needed":
        return new AgentRefusedError("chat-not-ready", t("agents.check.consent"));
      case "not-ready":
        return new AgentRefusedError("chat-not-ready", t("agents.check.notReady"));
    }
  };
  /**
   * The Note (or reply check target, #3889) a check by the agent's own model takes: one it wrote,
   * the Note its conversation is in (#3967), or one the User asked it to check.
   */
  const checkTargetInScope = (pairing: AdmittedPairing, mindId: string): Mind => {
    const file = deps.fileCheckTarget?.(mindId);
    if (!file) return mindInScope(pairing, mindId);
    if (!reaches(pairing, file)) throw new NotReachedError(t("agents.problem.not-found"));
    return file;
  };
  /** A Note this agent wrote and may write to: the only kind it has checked. */
  const ownNote = (pairing: AdmittedPairing, mindId: unknown): Mind => {
    if (!pairing.propose) {
      throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
    }
    const mind = checkTargetInScope(pairing, text(mindId, "mindId", 200));
    if (!wrote(pairing, mind.id)) {
      assertEditableMind(mind.id);
      throw new AgentRefusedError("invalid", t("agents.check.notYours"));
    }
    return mind;
  };
  /**
   * `checkTargetInScope`, and the Note or Canvas in no Folder the User pressed Check on, for that
   * run's grant alone: its sentences go to this run, never to `read_mind` or a conversation
   * (#4292, ADR-0013). A file stays out, as its check would send a Document never given.
   */
  const pressedTargetInScope = (pairing: AdmittedPairing, mindId: string): Mind => {
    if (grant?.kind === "check" && !grant.reply && grant.mindId === mindId) {
      const target =
        deps.fileCheckTarget?.(mindId) ?? deps.minds().find((each) => each.id === mindId);
      if (target?.folderId === null && !deps.checkedDocumentOf?.(mindId)) return target;
    }
    return checkTargetInScope(pairing, mindId);
  };
  const noteToCheck = (pairing: AdmittedPairing, mindId: unknown): Mind => {
    if (grant?.kind === "check") {
      if (mindId !== grant.mindId) {
        throw new AgentRefusedError("invalid", t("agents.problem.checkRun"));
      }
      if (grant.reply) {
        const scopeMind = mindInScope(pairing, grant.reply.scopeMindId);
        return { ...scopeMind, id: grant.mindId };
      }
      return pressedTargetInScope(pairing, grant.mindId);
    }
    if (grant?.kind === "conversation" && mindId === grant.front.mindId) {
      return mindInScope(pairing, grant.front.mindId);
    }
    if (typeof mindId === "string") {
      const asked = deps.askedChecks.holds(pairing.id, mindId);
      if (asked || deps.checkRuns.newerVersionStops?.has(directKey(pairing.id, mindId))) {
        const target = checkTargetInScope(pairing, text(mindId, "mindId", 200));
        if (asked) return target;
        assertEditableMind(target.id);
      }
    }
    return ownNote(pairing, mindId);
  };
  const notJudged = (
    reason: NotJudgedReason,
    mind: Mind,
    pairing: AdmittedPairing,
  ): AgentRefusedError => {
    switch (reason) {
      case "beyond-reach":
        return new AgentRefusedError("outside-scope", t("agents.check.beyondReach"));
      case "no-documents":
        return noDocuments(mind, pairing);
      case "reading":
        return stillReading();
      case "changed":
        return new AgentRefusedError("changed", t("agents.check.taskChanged"));
      case "unknown-task":
        return new AgentRefusedError("changed", t("agents.check.taskUnknown"));
    }
  };
  return {
    listsForCheck,
    libraryVersionOf,
    checkOf,
    noDocuments,
    stillReading,
    notAsked,
    checkTargetInScope,
    ownNote,
    pressedTargetInScope,
    noteToCheck,
    notJudged,
  };
}
