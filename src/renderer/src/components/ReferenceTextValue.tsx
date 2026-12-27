import { useEffect, useId, useRef, useState } from "react";
import type { ReferenceField, ReferenceFields } from "../../../core/api";
import { useT } from "../i18n";
import { readTyped } from "../referenceEditing";
import { clearRefusedDraft, refusedDraft } from "../refusedDraft";
import { ProblemMark } from "./ProblemLine";
import { TypingTextarea } from "./TypingTextarea";

type TextField = Exclude<ReferenceField, "type">;

/**
 * A field's value, edited in place: the text, or "Empty" (or "Needed to
 * cite"), which a click or Enter turns into a field. Enter saves, unless an
 * input method is composing; leaving the field saves too; Esc cancels. A
 * date or DOI that can't be one says why and stays open.
 */
export function TextValue({
  field,
  draftKey,
  label,
  text,
  shown = text,
  needed,
  source,
  editing,
  onEdit,
  onDone,
  onSave,
}: {
  field: TextField;
  draftKey: string;
  label: string;
  /** The value as it is edited. */
  text: string;
  /** The value as it is shown, if not as it is edited: a language's name with its code. */
  shown?: string | undefined;
  needed: boolean;
  source: string | null;
  editing: boolean;
  onEdit(): void;
  onDone(): void;
  onSave(value: ReferenceFields[TextField], words: string): void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(text);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const problemId = useId();
  /** Set while finishing, so the blur that follows Enter or Esc doesn't save again. */
  const finished = useRef(false);
  const opened = useRef<string | undefined>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the field starts from the saved text when it opens, not each time that text changes underneath it.
  useEffect(() => {
    if (!editing) return;
    finished.current = false;
    const refused = refusedDraft(draftKey, text);
    opened.current = refused;
    setDraft(refused ?? text);
    setProblem(null);
    if (refused !== undefined && input.current) input.current.value = refused;
    input.current?.focus();
    input.current?.select();
  }, [editing]);

  const finish = (save: boolean, refocus: boolean) => {
    if (finished.current) return;
    if (save && draft !== text) {
      const typed = readTyped(field, draft);
      if (!typed.ok) {
        setProblem(t(typed.problem));
        return;
      }
      onSave(typed.value, draft);
    }
    // A refusal that came after the field opened was never seen here.
    if (!save || (draft === text && refusedDraft(draftKey, text) === opened.current))
      clearRefusedDraft(draftKey);
    finished.current = true;
    onDone();
    if (refocus) requestAnimationFrame(() => button.current?.focus());
  };

  if (editing) {
    return (
      <div className="py-0.5">
        <TypingTextarea
          ref={input}
          rows={1}
          value={draft}
          data-testid={`reference-${field}-input`}
          aria-label={label}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? problemId : undefined}
          placeholder={
            field === "authors"
              ? t("reference.authors.placeholder")
              : field === "issued"
                ? t("reference.issued.placeholder")
                : undefined
          }
          onChange={(event) => {
            setDraft(event.target.value);
            setProblem(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter" || event.key === "Escape") {
              event.preventDefault();
              // Esc cancels here, and closes nothing else.
              event.stopPropagation();
              finish(event.key === "Enter", true);
            }
          }}
          onBlur={() => finish(true, false)}
          className="block w-full resize-none rounded-sm border border-accent bg-sheet px-1.5 py-1 text-ui leading-5 text-ink outline-1 outline-accent aria-invalid:border-warning [field-sizing:content]"
        />
        {problem && (
          <p id={problemId} role="alert" className="mt-1 text-small leading-[18px] text-ink">
            <ProblemMark />
            {problem}
          </p>
        )}
      </div>
    );
  }
  return (
    <button
      ref={button}
      type="button"
      data-testid={`reference-${field}`}
      aria-label={`${label}: ${shown || t(needed ? "reference.needed" : "reference.empty")}`}
      title={[source, t("reference.editHint")].filter(Boolean).join("\n")}
      onClick={onEdit}
      onKeyDown={(event) => {
        if (event.key === "F2") {
          event.preventDefault();
          onEdit();
        }
      }}
      className={`-ml-1.5 block min-h-7 w-full rounded-md px-1.5 py-1 text-left break-words hover:bg-hover ${
        text ? "text-ink" : "text-ink-placeholder"
      }`}
    >
      {shown || t(needed ? "reference.needed" : "reference.empty")}
    </button>
  );
}
