import { createContext, useContext } from "react";
import type { NoteAction, NoteAnswered } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { useT } from "../../i18n";
import { visible } from "../../visibleText";
import { libraryLookText } from "./libraryLookWords";
import { SLOT } from "./ownAskWords";
import { ourToolStepText } from "./ownToolCardWords";

const NOT_RUN: ReadonlySet<NoteAnswered> = new Set(["deny", "refused", "stopped", "closed"]);

/** The Note currently in front, so step rows say "this note" only when it matches (#4850). */
export const FrontMindContext = createContext<string | undefined>(undefined);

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
  const tense = by && NOT_RUN.has(by) ? "didnt" : going ? "doing" : "did";
  const answered = by ? t(`ownAsk.by.${by}` as MessageKey) : null;
  if (action.library) {
    const text = libraryLookText(action.library, tense, t);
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
  if (action.kind === "tool" && action.ourTool) {
    const text = ourToolStepText(
      t,
      action.ourTool,
      tense === "did" && failed ? "failed" : tense,
      resolvedFront,
    );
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
  const value = visible(action.value).trim() === "" ? "" : visible(action.value);
  const [before = "", after = ""] = t(
    `ownAsk.${tense}.${action.kind}${value ? "" : ".any"}` as MessageKey,
    { value: SLOT, server: visible(action.server ?? "") },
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
