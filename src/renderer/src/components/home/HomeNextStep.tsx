import { useCallback, useMemo, useRef, useState } from "react";
import { mindName } from "../../../../shared/naming";
import { homeNextHandle, useHandle } from "../../commands/handles";
import { files } from "../../core";
import { exportMind, useExports } from "../../exports";
import type { HomeNextStep as Step } from "../../homeNextStep";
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

const NAME_MARK = "\u0000";

function nextStepParts(
  step: Step,
  t: ReturnType<typeof useT>,
  language: ReturnType<typeof useLanguage>,
): { before: string; name: string | null; after: string } {
  const split = (template: string, name: string) => {
    const [before = "", after = ""] = template.split(NAME_MARK);
    return { before, name, after };
  };
  if (step.kind === "check" && step.again) {
    return split(
      t(step.count === 1 ? "home.next.checkAgain.one" : "home.next.checkAgain", {
        mind: NAME_MARK,
        count: new Intl.NumberFormat(language).format(step.count),
      }),
      "file" in step ? step.file.name : mindName(step.note.mind) || t("mind.untitled"),
    );
  }
  if ("file" in step) {
    return step.kind === "check"
      ? split(t("home.next.check", { mind: NAME_MARK }), step.file.name)
      : split(
          t(step.count === 1 ? "home.next.look.one" : "home.next.look", {
            mind: NAME_MARK,
            count: new Intl.NumberFormat(language).format(step.count),
          }),
          step.file.name,
        );
  }
  if (step.kind === "exported") return { before: t("home.next.exported"), name: null, after: "" };
  const mind = mindName(step.note.mind) || t("mind.untitled");
  const state = step.note.state;
  // Amber for an unread file in the check's own scope, with no claim to look at: the badge's words.
  if (step.kind === "look" && state && state.look === 0 && state.unread > 0) {
    return split(
      t("home.next.unread", {
        mind: NAME_MARK,
        files: t(state.unread === 1 ? "unread.count.one" : "unread.count", {
          count: new Intl.NumberFormat(language).format(state.unread),
        }),
      }),
      mind,
    );
  }
  if (step.kind === "look") {
    return split(
      t(step.count === 1 ? "home.next.look.one" : "home.next.look", {
        mind: NAME_MARK,
        count: new Intl.NumberFormat(language).format(step.count),
      }),
      mind,
    );
  }
  return split(t(`home.next.${step.kind}`, { mind: NAME_MARK }), mind);
}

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
