import type { AgentPairing } from "../../../core/api";
import { forgetAsked, type useAskedAgent } from "../askedAgent";
import { checkOnceConnected } from "../checkOnceConnected";
import { CheckWithOther } from "../components/CheckWithOther";
import { countItAction } from "../countIt";
import type { CardNeedsAi, CardProblem } from "../editor/HealthCardBody";
import type { CheckedItem } from "../fileCheckStore";
import { useFixFirst } from "../fixFirst";
import { useT } from "../i18n";
import { dismissItemOutcome, type FileCheckOutcome, itemKey } from "../itemCheck";
import { useOtherCheckers } from "../otherCheckers";
import { anotherCanCheck, mendedElsewhere } from "../ownCheckWords";
import { useAppStore } from "../store";
import type { fileCheckProblem } from "./fileCheckProblem";
import { useDocumentsCame } from "./useDocumentsCame";
import { forgetFileChanged, useEditAsNote } from "./useEditAsNote";

/** Why a file's or a Canvas's check gave nothing or stopped, and what helps, as its card says it. */
export function useItemCardProblem({
  item,
  version,
  wordFile,
  targetId,
  outcome,
  problem,
  asked,
  rest,
  changed,
  onTryAgain,
  onCheckWith,
  onClose,
}: {
  item: CheckedItem;
  /** The version of the file its tab shows. */
  version: string | undefined;
  /** A Word file's name. */
  wordFile: string | null;
  targetId: string | null;
  outcome: FileCheckOutcome | undefined;
  /** What `outcome`, or a check that couldn't be read, says. */
  problem: ReturnType<typeof fileCheckProblem>;
  /** The check on the User's own AI that failed. */
  asked: ReturnType<typeof useAskedAgent>;
  /** Some of it has its result, and the next check asks about what waits. */
  rest: boolean;
  /** The file changed since it was checked. */
  changed: { text: string; onCheck(): void } | null;
  onTryAgain(): void;
  onCheckWith(agent: AgentPairing): void;
  /** Closes the card. */
  onClose(): void;
}): CardProblem | CardNeedsAi | null {
  const t = useT();
  useDocumentsCame(item, outcome, problem);
  const refused = outcome?.kind === "own-ai-refused" ? outcome : null;
  const why = refused?.problem ?? asked?.asked.problem?.problem;
  const client = refused?.client ?? asked?.asked.agent.client ?? null;
  const checkers = useOtherCheckers(item, anotherCanCheck(why) ? client : null) ?? [];
  const { before, words, instead } = useFixFirst(why, client, "file-check", asked?.asked.at);
  const other = checkers.length > 0 && (
    <CheckWithOther checkers={checkers} rest={rest} onPress={onCheckWith} testId="file-check" />
  );
  const asNote = useEditAsNote(item, problem?.next === "as-note" ? (version ?? null) : null, {
    name: wordFile ?? "",
    onOpened: onClose,
    check: true,
  });
  const tryAgain = {
    label: t("checks.tryAgain"),
    testId: "file-check-try-again",
    onClick: onTryAgain,
  };
  const next = instead === undefined ? tryAgain : (instead ?? undefined);
  if (problem) {
    const dismiss = () => {
      dismissItemOutcome(item);
      onClose();
    };
    if (problem.next === "connect") {
      const onLeave = () => {
        dismiss();
        checkOnceConnected(item, onTryAgain);
      };
      return { needsAi: true, onLeave, onClose: dismiss };
    }
    if (problem.next === "add-documents") {
      const { folderId } = problem;
      return {
        text: problem.words,
        action: {
          label: t("sidebar.plus.addDocuments"),
          testId: "file-check-add-documents",
          onClick: () => {
            dismiss();
            const store = useAppStore.getState();
            void (folderId ? store.pickDocumentsIntoFolder(folderId) : store.pickDocuments());
          },
        },
        onClose: dismiss,
      };
    }
    if (problem.sharedText) {
      return {
        text: problem.words,
        action: countItAction(problem.sharedText, t, onTryAgain),
        onClose: dismiss,
      };
    }
    if (asNote) {
      return {
        text: problem.words,
        action: {
          label: t("checks.file.checkAsNote"),
          testId: "file-check-as-note",
          onClick: () => asNote.run(),
          disabled: asNote.working,
        },
        onClose: dismiss,
      };
    }
    return {
      text: words ?? problem.words,
      ...(before && { before }),
      action:
        problem.next === "again"
          ? next
          : {
              label: problem.actionLabel ?? t("agents.ownCheck.openSettings"),
              testId: "file-check-open-settings",
              onClick: () => {
                dismiss();
                useAppStore.getState().openSettings(problem.settingsPage ?? "ai");
              },
            },
      other,
      onClose: dismiss,
    };
  }
  if (asked) {
    // Nothing here helps until the User changed it in the program: Close brings Check back.
    const elsewhere = mendedElsewhere(why);
    return {
      text: words ?? asked.words,
      ...(asked.said !== null && { said: asked.said }),
      ...(before && { before }),
      ...(!elsewhere && { action: next }),
      other,
      onClose: () => {
        if (elsewhere && targetId) forgetAsked({ kind: "check", mindId: targetId });
        onClose();
      },
    };
  }
  if (!changed) return null;
  return {
    text: changed.text,
    action: {
      label: t("checks.file.checkNew"),
      testId: "file-check-new-version",
      onClick: changed.onCheck,
    },
    onClose: () => {
      forgetFileChanged(itemKey(item));
      onClose();
    },
  };
}
