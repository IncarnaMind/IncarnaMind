import type { OwnAiCheckProblem, SharedTextDocument } from "../../../core/api";
import type { Language } from "../../../core/language";
import type { MessageKey, MessageParams } from "../../../shared/i18n";
import { listOf } from "../../../shared/i18n/join";
import type { UnreadPlace } from "../../../shared/unreadPlaces";
import { unreadPlacesParts } from "../../../shared/unreadWords";
import { ownCheckProblemKey } from "../components/agents/agentWords";
import { type CheckButtonView, checkButtonOf } from "../editor/checkButtonState";
import type { CardStage } from "../editor/checkCardStage";
import type { FileCheckOutcome } from "../itemCheck";
import type { NoteState } from "../noteState";

type Translate = (key: MessageKey, params?: MessageParams) => string;

export type FileCheckNext =
  | "again"
  | "settings"
  | "connect"
  | "add-documents"
  | "count-it"
  | "as-note";

/** What a file's check that gave nothing says, and what helps: null when its results say it all. */
export function fileCheckProblem(
  outcome: FileCheckOutcome,
  t: Translate,
  language: Language,
): {
  words: string;
  next: FileCheckNext;
  settingsPage?: "ai" | "privacy";
  actionLabel?: string;
  folderId?: string;
  sharedText?: SharedTextDocument;
} | null {
  switch (outcome.kind) {
    case "checked":
      return null;
    case "failed":
      return outcome.error.kind === "cost-cap"
        ? { words: t("answer.error.cost-cap"), next: "settings" }
        : { words: t("checks.problem.failed"), next: "again" };
    case "not-ready":
      return { words: t("checks.problem.no-provider"), next: "connect" };
    case "local-mode":
      return { words: t("checks.problem.local-mode"), next: "settings" };
    case "nothing":
      return { words: t("checks.file.none"), next: "again" };
    case "busy":
      return { words: t("checks.file.busy"), next: "again" };
    case "no-folder":
      return { words: t("verify.noDocuments.folder"), next: "again" };
    case "only-cited":
      return {
        words: t("verify.noDocuments.folder"),
        next: "add-documents",
        folderId: outcome.folderId,
      };
    case "no-documents":
      if (outcome.unsearchable) {
        return { words: t(`checks.problem.no-documents.${outcome.unsearchable}`), next: "again" };
      }
      if (outcome.sharedText) {
        const { sharedText } = outcome;
        return {
          words: t("checks.problem.no-documents.sharedText", { name: sharedText.documentName }),
          next: "count-it",
          sharedText,
        };
      }
      return outcome.folderId === null
        ? { words: t("verify.noDocuments.all"), next: "add-documents" }
        : {
            words: t("verify.noDocuments.folder"),
            next: "add-documents",
            folderId: outcome.folderId,
          };
    case "saved-again":
      return {
        words: t(`error.check.savedAgain.${outcome.why}`, { name: outcome.name }),
        next: "again",
      };
    case "none-notice": {
      const { decision } = outcome;
      const words = t(decision.wording.key, decision.wording.values);
      if (decision.kind === "cant-read") {
        return {
          words,
          next: "settings",
          settingsPage: "ai",
          actionLabel: t("meetings.notesAgent.settings"),
        };
      }
      return {
        words,
        next: "settings",
        settingsPage: decision.settings,
        actionLabel: t(decision.actionLabel),
      };
    }
    case "own-ai-refused":
      return {
        words: t(ownCheckProblemKey(outcome.problem, outcome.client, { item: true }), {
          agent: outcome.agent,
          found: outcome.versions?.found ?? "",
          lowest: outcome.versions?.lowest ?? "",
        }),
        next: "again",
      };
    case "not-asked":
      switch (outcome.reason) {
        case "not-ready":
          return { words: t("checks.problem.no-provider"), next: "connect" };
        case "consent-needed":
          return { words: t("noteColumn.saved.notChecked.consent-needed"), next: "settings" };
        case "local-mode":
          return { words: t("checks.problem.local-mode"), next: "settings" };
        case "beyond-reach":
          return { words: t("checks.file.beyondReach"), next: "settings" };
        case "no-documents":
          return { words: t("verify.noDocuments.all"), next: "add-documents" };
        case "conversation-only": {
          if (outcome.asNote) {
            return { words: t("checks.file.asNote", { agent: outcome.agent }), next: "as-note" };
          }
          const names = listOf(outcome.can, language, "disjunction");
          const key = outcome.installed
            ? "checks.file.conversationOnly"
            : "checks.file.conversationOnly.none";
          return { words: t(key, { agent: outcome.agent, names }), next: "settings" };
        }
      }
  }
}

const CANT_START: ReadonlySet<OwnAiCheckProblem> = new Set<OwnAiCheckProblem>([
  "missing",
  "signed-out",
  "git-bash",
  "too-old",
]);

/**
 * Maps a file's or Canvas's check state and last outcome into its CheckButtonView.
 * Only a real failure (`outcome.kind === "failed"`, a failed external AI ask, or a program that is
 * missing, signed out or too old, #4995) shows the Failed pill; non-failure problems (no other Documents, busy, local mode, not ready, not asked) keep the
 * Check pill and explain in the card. A file with no checkable sentences gets the quiet
 * not-pressable state; one whose check left out its reference list too, pressable to open its
 * card, which counts them (#4244), as is one whose every sentence stands where no check reads (#4978).
 */
export function itemCheckButtonView(
  input: {
    state: NoteState | null;
    wholeCheck: boolean;
    /** Its last check ran to its end: what it found shows beside lines changed since (#4972). */
    ranToEnd?: boolean;
    /** What its card's head says. */
    stage?: CardStage | null;
    hasCheckDoc: boolean;
    referenceCount: number;
    /** The entries of its reference list its check left out, none when not given. */
    referencesLeftOut?: number;
    /** What says something and no check reads (#4978). */
    unreadPlaces?: readonly UnreadPlace[];
    running: { words: string; done: number; total: number; short?: string } | null;
    asked: { short: string; words: string; failed: boolean } | null;
    outcome: FileCheckOutcome | undefined;
    appRunning: boolean;
    justChecked?: boolean;
  },
  t: Translate,
  language: Language,
): CheckButtonView {
  // Reserve two-digit progress room before the file's sentence count arrives (#5269).
  const minWidestSentences = 10;
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  const widestDefault = t("checkButton.checking", {
    done: format(minWidestSentences),
    total: format(minWidestSentences),
  });
  const problem =
    input.outcome && !input.appRunning ? fileCheckProblem(input.outcome, t, language) : null;
  const askedFailed = input.asked?.failed === true;
  const checkFailed =
    problem !== null &&
    (input.outcome?.kind === "failed" ||
      (input.outcome?.kind === "own-ai-refused" && CANT_START.has(input.outcome.problem)));
  const leftOut = input.referencesLeftOut ?? 0;
  const unreadPlaces = input.unreadPlaces?.length ? input.unreadPlaces : undefined;
  const nothingToCheck =
    !input.appRunning &&
    input.running === null &&
    !askedFailed &&
    !checkFailed &&
    (input.referenceCount === 0 || leftOut > 0) &&
    (input.outcome?.kind === "nothing" || (input.hasCheckDoc && input.state === null));
  if (nothingToCheck) {
    return {
      kind: "unavailable",
      words: t("mindCheck.command"),
      count: null,
      short: null,
      title: unreadPlacesParts({ unreadPlaces }, t, language)[0] ?? t("checkButton.nothingToCheck"),
      tone: "neutral",
      mark: "check",
      disabled: leftOut === 0 && !unreadPlaces,
      fresh: false,
      widest: t("checkButton.checking.uncounted"),
    };
  }
  return (
    checkButtonOf(
      {
        state: input.state,
        running: input.running,
        asked: input.asked,
        failed: checkFailed ? problem.words : null,
        waiting: problem !== null || askedFailed,
        justChecked: input.justChecked === true,
        wholeCheck: input.wholeCheck,
        ranToEnd: input.ranToEnd,
        stage: input.stage,
        minWidestSentences,
      },
      t,
      language,
    ) ?? {
      kind: "check",
      words: t("mindCheck.command"),
      count: null,
      short: null,
      title: t("mindCheck.command"),
      tone: "neutral",
      mark: "check",
      fresh: input.justChecked === true,
      widest: widestDefault,
    }
  );
}
