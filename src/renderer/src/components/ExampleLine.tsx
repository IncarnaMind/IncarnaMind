import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect } from "react";
import { useConnectedAgentsRead, useReadAgentsToAsk } from "../askYourAi";
import { showClaimCard, useCardPlace } from "../editor/checkPlace";
import { shownClaims } from "../editor/claimChecks";
import { scrollMindTo } from "../editor/reviewPick";
import { useGap, useT } from "../i18n";
import { useAppStore } from "../store";
import { useAddYourDocuments } from "./AddYourDocuments";
import { useNoAiDecision } from "./NoAiLine";
import { ProblemLine } from "./ProblemLine";

/**
 * The example's one line, just above its input (#3791): that it is an example, the credit paper's
 * with the one figure its source contradicts, and the way to the User's own files. With no AI app
 * connected and no model set up, the input can't show, and the same block says to connect one, or
 * why the one connected is paused (#4292), on the same edge, line under line.
 */
export function ExampleLine({ mindId, editor }: { mindId: string; editor: Editor }) {
  const t = useT();
  const gap = useGap();
  const addMenu = useAddYourDocuments("example-add");
  const place = useCardPlace(mindId);
  const mismatch = (current: Editor) =>
    shownClaims(current.state).find((claim) => claim.shown.state === "contradicted");
  const hasCheck = useEditorState({
    editor,
    selector: ({ editor: current }) => Boolean(mismatch(current)),
  });
  const reveal = () => {
    const claim = mismatch(editor);
    if (!claim) return;
    scrollMindTo(editor, claim.sentence.from, claim.sentence.to);
    showClaimCard({ editor, place, claim });
  };
  const unseen = useAppStore((state) => state.settings?.device.gettingStarted.seen === false);
  const updateGettingStarted = useAppStore((state) => state.updateGettingStarted);
  const openSettings = useAppStore((state) => state.openSettings);
  useReadAgentsToAsk(null);
  const connected = useConnectedAgentsRead(null);
  const noAi = noAiFor(connected);
  const paused = useNoAiDecision(noAi);
  // Shown, the example has been seen: an empty note of the User's own keeps no guide after that (#1940).
  useEffect(() => {
    if (unseen) updateGettingStarted({ seen: true });
  }, [unseen, updateGettingStarted]);
  const said = t("examples.line");
  const link =
    "rounded-sm text-accent-strong underline-offset-2 hover:underline focus-visible:outline-offset-0";
  return (
    <>
      <p data-testid="example-line">
        {said}
        {gap(said, t(hasCheck ? "examples.line.credit" : "examples.line.add"))}
        {hasCheck && (
          <button
            type="button"
            data-testid="example-show-mismatch"
            className={`${link} me-3`}
            onClick={reveal}
          >
            {t("examples.line.credit")}
          </button>
        )}
        <button
          {...addMenu.buttonProps}
          type="button"
          data-testid="example-add-own"
          className={link}
        >
          {t("examples.line.add")}
        </button>
      </p>
      {noAi && paused?.kind === "paused" && (
        <ProblemLine
          role="status"
          testId="note-ask-no-ai"
          action={{
            label: t(paused.actionLabel),
            testId: "note-ask-settings",
            onClick: () => openSettings(paused.settings),
          }}
        >
          {t(paused.wording.key, paused.wording.values)}
        </ProblemLine>
      )}
      {noAi && paused?.kind !== "paused" && (
        <ProblemLine
          role="status"
          testId="note-ask-no-ai"
          action={{
            label: t("noteAsk.connect"),
            testId: "note-ask-connect",
            onClick: () => openSettings("ai"),
          }}
        >
          {t("noteAsk.connectToAsk")}
        </ProblemLine>
      )}
      {addMenu.menu}
    </>
  );
}

/** No way to ask in the example: no AI app connected (once that is read). */
export const noAiFor = (connected: readonly unknown[] | null): boolean =>
  connected !== null && connected.length === 0;
