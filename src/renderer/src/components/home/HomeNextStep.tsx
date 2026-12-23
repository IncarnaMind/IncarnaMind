import { useCallback, useMemo, useRef, useState } from "react";
import { homeNextHandle, useHandle } from "../../commands/handles";
import { files } from "../../core";
import { exportMind, useExports } from "../../exports";
import type { HomeNextStep as Step } from "../../homeNextStep";
import { nextStepParts } from "../../homeNextStepWords";
import { useLanguage, useT } from "../../i18n";
import { pressCheckFrom } from "../../itemCard";
import { addedFilesRead } from "../../itemCheck";
import { showCheckCard, startCheckAsking } from "../../mindCheck";
import { useAppStore } from "../../store";
import { buttonStyle } from "../ui";

/** Opens the Mind where Home is, once its tab is in the layout: its card and result line need it there. */
const openInPlace = async (mindId: string): Promise<void> => {
  await useAppStore.getState().changeLayout({
    type: "open",
    item: { kind: "mind", mindId },
    where: { in: "place" },
  });
};

/** Opens a file where Home is: its Check and its card are in its tab's header (#4170). */
const openFileInPlace = async (documentId: string): Promise<void> => {
  await useAppStore.getState().changeLayout({
    type: "open",
    item: { kind: "document", documentId },
    where: { in: "place" },
  });
};

export function HomeNextStep({ step }: { step: Step }) {
  const t = useT();
  const language = useLanguage();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const parts = nextStepParts(step, t, language);
  const label = parts.name === null ? parts.before : `${parts.before}${parts.name}${parts.after}`;
  const run = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    const store = useAppStore.getState();
    try {
      switch (step.kind) {
        case "check":
          if ("file" in step) {
            const { documentId, addedWith } = step.file;
            const item = { kind: "file", documentId } as const;
            await openFileInPlace(documentId);
            if (!addedWith || (await addedFilesRead(item, addedWith))) await pressCheckFrom(item);
          } else await startCheckAsking(step.note.mind.id);
          break;
        case "look":
          if ("file" in step) await openFileInPlace(step.file.documentId);
          else {
            await openInPlace(step.note.mind.id);
            showCheckCard(step.note.mind.id);
          }
          break;
        case "export":
          await openInPlace(step.note.mind.id);
          await exportMind(step.note.mind.id, "docx");
          break;
        case "exported":
          await files.openSavedFile(step.saved.path);
          useExports.getState().dismiss();
          break;
      }
    } catch (error) {
      store.reportError(error);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, [step]);
  const handle = useMemo(() => ({ label, busy, run }), [label, busy, run]);
  useHandle(homeNextHandle, handle);
  return (
    <button
      type="button"
      data-testid="home-next-step"
      data-step={step.kind}
      disabled={busy}
      aria-label={label}
      title={label}
      onClick={() => void run()}
      className={`${buttonStyle("secondary")} max-w-full`}
    >
      {parts.name === null ? (
        <span className="min-w-0 truncate">{parts.before}</span>
      ) : (
        <span className="flex min-w-0 items-center">
          {parts.before && <span className="shrink-0 whitespace-pre">{parts.before}</span>}
          <span data-testid="home-next-step-name" className="min-w-0 truncate">
            {parts.name}
          </span>
          {parts.after && <span className="shrink-0 whitespace-pre">{parts.after}</span>}
        </span>
      )}
    </button>
  );
}
