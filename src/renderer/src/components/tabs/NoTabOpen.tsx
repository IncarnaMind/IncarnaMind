import { useRef, useState } from "react";
import type { DocumentKind } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { nameInLine } from "../../../../shared/naming";
import { useConnectedAgentsRead, useReadAgentsToAsk } from "../../askYourAi";
import { useT } from "../../i18n";
import { useJustAdded } from "../../justAdded";
import { usePasteStartsNote } from "../../pasteStartsNote";
import { allExamples, isOwnDocument, useAppStore } from "../../store";
import { checkAdded, useAddedDraft, usePickAdded } from "../AddedFileActions";
import { PlusLineIcon } from "../icons";
import { NoAiLine, noAiFor } from "../NoAiLine";
import { StartActions } from "../StartActions";
import { buttonStyle } from "../ui";

const CHECK_WORDS: Partial<Record<DocumentKind, { title: MessageKey; body: MessageKey }>> = {
  docx: { title: "mind.noneOpen.check.title", body: "mind.noneOpen.check.body" },
  pptx: { title: "mind.noneOpen.checkDeck.title", body: "mind.noneOpen.checkDeck.body" },
  xlsx: { title: "mind.noneOpen.checkWorkbook.title", body: "mind.noneOpen.checkWorkbook.body" },
};

const PICK_WORDS = {
  title: "mind.noneOpen.checkOne.title",
  body: "mind.noneOpen.checkOne.body",
} as const;

/** A window with no tab open: the starting buttons, or a way to check a file just added. */
export function NoTabOpen() {
  const t = useT();
  const createMind = useAppStore((state) => state.createMind);
  const hasDocuments = useAppStore((state) =>
    state.documents.some((document) => isOwnDocument(document, allExamples(state))),
  );
  useReadAgentsToAsk(null);
  const agents = useConnectedAgentsRead(null);
  const noAi = noAiFor(agents);
  const page = useRef<HTMLDivElement>(null);
  usePasteStartsNote(page);
  const [creating, setCreating] = useState(false);
  const { ids: added, adds } = useJustAdded();
  const draft = useAddedDraft(added, adds);
  const pick = usePickAdded(added, buttonStyle("primary"), adds);
  // A double-click's second press comes while the first Note is still being made: it makes
  // none (#2771).
  const newNote = async () => {
    if (creating) return;
    setCreating(true);
    try {
      await createMind({ titled: true, discardIfLeftEmpty: true });
    } finally {
      setCreating(false);
    }
  };
  const words = pick ? PICK_WORDS : draft && CHECK_WORDS[draft.kind];
  const whole = draft && t("undo.checkAdded", { name: draft.name });
  const checkingAdded = Boolean(draft || pick);
  return (
    <div
      ref={page}
      data-testid="mind-none-open"
      className="flex h-full flex-col items-center justify-center gap-2 px-10 pb-11 text-center"
    >
      <h1 className="font-sans text-heading font-semibold text-ink">
        {t(words?.title ?? "mind.noneOpen.title")}
      </h1>
      {words && <p className="max-w-sm text-ui text-ink-secondary">{t(words.body)}</p>}
      {checkingAdded ? (
        <div className="mt-3 flex max-w-full flex-wrap justify-center gap-2">
          {draft && (
            <button
              type="button"
              data-testid="empty-page-check"
              aria-label={whole}
              title={whole}
              onClick={() =>
                void checkAdded(draft, added).catch((error: unknown) =>
                  useAppStore.getState().reportError(error),
                )
              }
              className={`${buttonStyle("primary")} max-w-full`}
            >
              <span className="min-w-0 truncate">
                {t("undo.checkAdded", { name: nameInLine(draft.name) })}
              </span>
            </button>
          )}
          {pick?.button}
          {pick?.menu}
          <button type="button" onClick={() => void newNote()} className={buttonStyle("secondary")}>
            <PlusLineIcon />
            {t("sidebar.newMind")}
          </button>
        </div>
      ) : (
        <StartActions
          place="empty"
          primary={hasDocuments ? "new" : "add"}
          centered
          className="mt-3"
        />
      )}
      <p data-testid="empty-page-paste" className="mt-1 text-small text-ink-meta">
        {t("home.paste")}
      </p>
      {!checkingAdded && noAi && (
        <div className="mt-1">
          <NoAiLine testId="empty-page" />
        </div>
      )}
    </div>
  );
}
