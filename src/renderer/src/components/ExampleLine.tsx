import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useRef } from "react";
import { useConnectedAgentsRead, useReadAgentsToAsk } from "../askYourAi";
import { shownClaims } from "../editor/claimChecks";
import { scrollMindTo } from "../editor/reviewPick";
import { showClaimCard } from "../editor/showClaimCard";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { useAddYourDocuments } from "./AddYourDocuments";
import { FilePlusIcon, FindSourcesLineIcon } from "./icons";
import { noAiFor, useNoAiDecision } from "./NoAiLine";
import { ProblemLine } from "./ProblemLine";

/**
 * The example's one line, just above its input (#3791): that it is an example, the credit paper's
 * with the one figure its source contradicts, and the way to the User's own files. With no AI app
 * connected and no model set up, the input can't show, and the same block says to connect one, or
 * why the one connected is paused (#4292), on the same edge, line under line.
 */
export function ExampleLine({ place, editor }: { place: string; editor: Editor }) {
  const t = useT();
  const addMenu = useAddYourDocuments("example-add");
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
  const told = useRef(false);
  useEffect(() => {
    // Once: a save that is refused shows it as unseen again.
    if (!unseen || told.current) return;
    told.current = true;
    updateGettingStarted({ seen: true });
  }, [unseen, updateGettingStarted]);
  const link =
    "inline-flex items-center gap-1.5 rounded-sm text-left text-accent-strong underline-offset-2 hover:underline focus-visible:outline-offset-0";
  return (
    <>
      <p data-testid="example-line" className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span>{t("examples.line")}</span>
        {hasCheck && (
          <button
            type="button"
            data-testid="example-show-mismatch"
            className={link}
            onClick={reveal}
          >
            <FindSourcesLineIcon aria-hidden="true" className="shrink-0" />
            {t("examples.line.credit")}
          </button>
        )}
        <button
          {...addMenu.buttonProps}
          type="button"
          data-testid="example-add-own"
          className={link}
        >
          <FilePlusIcon aria-hidden="true" className="shrink-0" />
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
