import { createContext, useContext } from "react";
import type { NoteAction, NoteAnswered } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { visible } from "../../visibleText";
import { libraryLookText } from "./libraryLookWords";
import { SLOT } from "./ownAskWords";
import { ourToolStepText, withLiveNoteTitle } from "./ownToolCardWords";

const NOT_RUN: ReadonlySet<NoteAnswered> = new Set(["deny", "refused", "stopped", "closed"]);

/** The Note currently in front, so step rows say "this note" only when it matches (#4850). */
export const FrontMindContext = createContext<string | undefined>(undefined);

/** Subscribes to the live title of an `ourTool` target Note so renames update open cards and steps (#4862). */
export function useLiveOurToolAction(action: NoteAction): NoteAction {
  const targetMindId = action.kind === "tool" ? action.ourTool?.mindId : undefined;
  const liveTitle = useAppStore((state) =>
    targetMindId ? state.minds?.find((mind) => mind.id === targetMindId)?.title : undefined,
  );
  return withLiveNoteTitle(action, liveTitle);
}

/** A step of the AI's own, as one line: what it did, or didn't, and how its question was answered. */
export function OwnStepText({
  action,
  by,
  going,
  failed,
  frontMindId,
  className,
}: {
  action: NoteAction;
  by?: NoteAnswered | undefined;
  going?: boolean | undefined;
  failed?: boolean | undefined;
  frontMindId?: string | undefined;
  className: string;
}) {
  const t = useT();
  const front = useContext(FrontMindContext);
  const resolvedFront = frontMindId ?? front;
  const liveAction = useLiveOurToolAction(action);
  const tense = by && NOT_RUN.has(by) ? "didnt" : going ? "doing" : "did";
  const wordTense = tense === "did" && failed ? (by ? "failed" : "didnt") : tense;
  const answered = by ? t(`ownAsk.by.${by}` as MessageKey) : null;
  if (liveAction.library) {
    const text = libraryLookText(liveAction.library, wordTense, t);
    return (
      <span
        data-testid="own-step"
        data-by={by}
        className={`${className} own-step-parts`}
        title={`${text}${answered ? ` · ${answered}` : ""}`}
      >
        <span className="own-step-fixed">{text}</span>
        {answered && <span className="own-step-fixed own-step-by">{` · ${answered}`}</span>}
      </span>
    );
  }
  if (liveAction.kind === "tool" && liveAction.ourTool) {
    const text = ourToolStepText(t, liveAction.ourTool, wordTense, resolvedFront);
    return (
      <span
        data-testid="own-step"
        data-by={by}
        className={`${className} own-step-parts`}
        title={`${text}${answered ? ` · ${answered}` : ""}`}
      >
        <span className="own-step-fixed">{text}</span>
        {answered && <span className="own-step-fixed own-step-by">{` · ${answered}`}</span>}
      </span>
    );
  }
  const value = visible(liveAction.value).trim() === "" ? "" : visible(liveAction.value);
  const [before = "", after = ""] = t(
    `ownAsk.${wordTense}.${liveAction.kind}${value ? "" : ".any"}` as MessageKey,
    { value: SLOT, server: visible(liveAction.server ?? "") },
  ).split(SLOT);
  return (
    <span
      data-testid="own-step"
      data-by={by}
      className={`${className} own-step-parts`}
      title={`${before}${value}${after}${answered ? ` · ${answered}` : ""}`}
    >
      {before && <span className="own-step-fixed">{before}</span>}
      {value && <code className="own-step-code own-ask-text">{value}</code>}
      {after && <span className="own-step-fixed">{after}</span>}
      {answered && <span className="own-step-fixed own-step-by">{` · ${answered}`}</span>}
    </span>
  );
}

/** The live line while a question waits: the attention dot in the running dots' place. */
export function WaitingLine({ seconds, announce }: { seconds: string | null; announce: string }) {
  const t = useT();
  return (
    <>
      <span aria-hidden="true" className="own-ask-dot" />
      <span className="min-w-0 flex-1 truncate">{t("approvals.answer.waiting")}</span>
      {seconds && <span className="note-ask-pill-time">{seconds}</span>}
      <span className="sr-only">{announce}</span>
    </>
  );
}
