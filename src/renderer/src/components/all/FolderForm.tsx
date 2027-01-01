import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LibraryGroup } from "../../../../core/api";
import { errorMessage } from "../../errors";
import { translateNow, useT } from "../../i18n";
import { useAppStore } from "../../store";
import { ProblemMark } from "../ProblemLine";
import { TypingTextarea } from "../TypingTextarea";
import { buttonStyle, errorTextClass, fieldLabelClass, inputClass } from "../ui";
import { focusPageFallback, useFocusReturn } from "../useFocusReturn";

/** Runs a change to the Library, then reads it again; says what went wrong, in place. */
function useLibraryAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (work: () => Promise<unknown>) => {
    setError(null);
    setBusy(true);
    try {
      await work();
      await useAppStore.getState().refreshLibrary();
      return true;
    } catch (failure) {
      setError(errorMessage(failure, translateNow));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, act };
}

/**
 * A Folder's name, description and evidence choice (#80), edited from its ⋯
 * (Edit description…), under its line in All (#4169).
 */
export function FolderForm({
  group,
  close,
  className = "",
}: {
  group: LibraryGroup;
  close(): void;
  className?: string;
}) {
  const t = useT();
  const { busy, error, act } = useLibraryAction();
  const formRef = useRef<HTMLFormElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusBack = useFocusReturn();
  useLayoutEffect(() => {
    focusBack.remember();
  }, [focusBack]);
  useEffect(() => {
    nameInput.current?.focus();
  }, []);
  const closeForm = () => {
    const element = formRef.current;
    close();
    if (!focusBack.giveBack(element)) focusPageFallback(element);
  };
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description);
  const [countsOwnFiles, setCountsOwnFiles] = useState(group.countsOwnFiles);
  // Settings counts IncarnaMind's files everywhere: there's nothing for a folder to switch.
  const leftOut = useAppStore((state) => state.settings?.user.leaveOutOwnFiles ?? true);
  return (
    <form
      ref={formRef}
      data-testid="folder-form"
      className={`max-w-xl border-y border-rule py-4 ${className}`}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        closeForm();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void act(async () => {
          await useAppStore.getState().editFolder(group.id, { name, description, countsOwnFiles });
          closeForm();
        });
      }}
    >
      <label className={fieldLabelClass}>
        {t("library.name")}
        <input
          ref={nameInput}
          required
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={inputClass}
        />
      </label>
      <label className={`${fieldLabelClass} mt-3`}>
        {t("library.description")}
        <TypingTextarea
          rows={2}
          maxLength={500}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={t("library.descriptionHint")}
          className={inputClass}
        />
      </label>
      {/* Checks leave the files IncarnaMind wrote out of their evidence; a folder can count them (#80). */}
      <label className="mt-3 flex cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          data-testid="folder-counts-own-files"
          checked={leftOut ? countsOwnFiles : true}
          disabled={!leftOut}
          onChange={(event) => setCountsOwnFiles(event.target.checked)}
          className="mt-1 size-4 shrink-0 accent-ink"
        />
        <span>
          <span className="text-ink">{t("library.countsOwnFiles")}</span>
          <span className="block text-ui text-ink-meta">
            {t(leftOut ? "library.countsOwnFiles.hint" : "library.countsOwnFiles.everywhere")}
          </span>
        </span>
      </label>
      {error && (
        <p role="alert" className={`${errorTextClass} mt-3`}>
          <ProblemMark />
          {error}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button type="submit" disabled={busy || !name.trim()} className={buttonStyle("primary")}>
          {t("library.save")}
        </button>
        <button type="button" className={buttonStyle("ghost")} onClick={closeForm}>
          {t("library.cancel")}
        </button>
      </div>
    </form>
  );
}
