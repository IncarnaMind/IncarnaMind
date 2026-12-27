import { useLayoutEffect, useRef, useState } from "react";
import { pressesShortcut } from "../commands/keymap";
import { nameKeyAction } from "../nameKeys";
import { clearRefusedDraft, keepRefusedDraft, refusedDraft } from "../refusedDraft";
import { useAppStore } from "../store";
import { rowInputClass } from "./sidebarRows";

/**
 * A name typed where it is shown (docs/agents/interaction.md, rule 1), for
 * every object that has one. Everything is selected at the start. Enter or
 * leaving the field saves; Esc cancels and keeps the old name; an unchanged
 * name, or a blank one unless `clearable`, changes nothing and counts as a
 * cancel. Enter while an input method is composing only confirms the
 * composition.
 */
export function InlineName({
  value,
  draftKey,
  label,
  placeholder,
  maxLength,
  testId,
  className = rowInputClass,
  clearable = false,
  onCommit,
  onCancel,
}: {
  value: string;
  draftKey?: string;
  /** What a screen reader calls the field: "Rename Board minutes". */
  label: string;
  placeholder?: string;
  maxLength?: number;
  testId?: string;
  className?: string;
  /** A blank name is saved, as a Mind's: it is then named by its first line again (#908). */
  clearable?: boolean;
  /** The new name, trimmed; its failure is reported as a problem. */
  onCommit(name: string): unknown;
  onCancel(): void;
}) {
  const [opened] = useState(() => (draftKey ? refusedDraft(draftKey, value) : undefined));
  const [draft, setDraft] = useState(() => opened ?? value);
  const field = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const edited = useRef(false);

  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const name = draft.trim();
    if (!save || (name === "" && !clearable) || name === value) {
      // A refusal that came after the field opened was never seen here.
      if (draftKey && (!save || refusedDraft(draftKey, value) === opened))
        clearRefusedDraft(draftKey);
      onCancel();
      return;
    }
    const work = Promise.resolve(onCommit(name));
    void (draftKey ? keepRefusedDraft(draftKey, draft, value, work) : work).catch(
      useAppStore.getState().reportError,
    );
  };

  return (
    <input
      ref={field}
      value={draft}
      aria-label={label}
      placeholder={placeholder}
      maxLength={maxLength}
      data-testid={testId}
      onChange={(event) => {
        edited.current = true;
        setDraft(event.target.value);
      }}
      onKeyDown={(event) => {
        if (
          !edited.current &&
          !event.nativeEvent.isComposing &&
          pressesShortcut("edit.undo", event.nativeEvent)
        ) {
          // Without its own edit, Chromium's native undo can jump focus back to a prior editor and blur this field.
          event.preventDefault();
          return;
        }
        const action = nameKeyAction({
          key: event.key,
          keyCode: event.keyCode,
          isComposing: event.nativeEvent.isComposing,
        });
        if (!action) return;
        event.preventDefault();
        // Esc cancels here, and closes nothing else.
        event.stopPropagation();
        finish(action === "save");
      }}
      onBlur={() => finish(true)}
      className={className}
    />
  );
}
