import type { VirtualElement } from "@floating-ui/dom";
import { type Editor, Extension } from "@tiptap/core";
import { NodeSelection, type Transaction } from "@tiptap/pm/state";
import { useEffect, useMemo, useRef, useState } from "react";
import { TypingTextarea } from "../components/TypingTextarea";
import { useT } from "../i18n";
import { focusNow } from "./footnoteSchema";
import { fieldKey, MathField, type MathVisit, mathAt } from "./mathVisit";
import { Popover } from "./Popover";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    mathEditing: {
      /** Opens the LaTeX field of the formula at `pos`, going on with `visit` if it made it. */
      editMath: (pos: number, visit?: MathVisit) => ReturnType;
    };
  }
}

/**
 * Opening a formula's LaTeX field: `editMath`, and Enter on a formula selected
 * with the arrow keys. Clicking a formula opens it too (see `noteExtensions`).
 */
export const MathEditing = Extension.create<{
  onEdit: (pos: number, visit?: MathVisit) => void;
}>({
  name: "mathEditing",
  // Before the Enter handlers that would split the paragraph around the formula.
  priority: 1000,

  addOptions() {
    return { onEdit: () => undefined };
  },

  addCommands() {
    return {
      editMath:
        (pos, visit) =>
        ({ state, dispatch }) => {
          if (!mathAt(state.doc, pos)) return false;
          if (dispatch) this.options.onEdit(pos, visit);
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { selection } = editor.state;
        return selection instanceof NodeSelection && editor.commands.editMath(selection.from);
      },
    };
  },
});

/**
 * The LaTeX field of one formula, under it (`MathField`). One visit to it is one Undo step.
 */
export function MathEditor({
  editor,
  pos,
  visit,
  onClose,
}: {
  editor: Editor;
  pos: number;
  visit?: MathVisit;
  onClose(): void;
}) {
  const t = useT();
  const input = useRef<HTMLTextAreaElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const field = useMemo(() => new MathField(editor, pos, visit), [editor, pos, visit]);
  const [latex, setLatex] = useState(field.original);
  const anchor = useMemo<VirtualElement>(
    () => ({
      getBoundingClientRect: () => {
        const dom = editor.view.nodeDOM(field.pos);
        return dom instanceof Element ? dom.getBoundingClientRect() : new DOMRect();
      },
      contextElement: editor.view.dom,
    }),
    [editor, field],
  );

  // A frame later, after any focus the editor still has queued (Tiptap's `focus()` waits a frame).
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  // Follow the formula through edits; close if it is deleted.
  useEffect(() => {
    const follow = ({ transaction }: { transaction: Transaction }) => {
      if (!field.follow(transaction)) close.current();
    };
    editor.on("transaction", follow);
    return () => {
      editor.off("transaction", follow);
      field.end();
    };
  }, [editor, field]);

  const finish = (how: "submit" | "cancel", refocus: boolean) => {
    if (refocus) focusNow(editor);
    close.current();
    if (how === "cancel") field.cancel();
    else field.submit(latex, refocus);
  };

  return (
    <Popover
      anchor={anchor}
      onDismiss={() => finish("submit", false)}
      aria-label={t("editor.math.label")}
      className="editor-menu math-editor"
    >
      <TypingTextarea
        ref={input}
        data-testid="math-editor"
        aria-label={t("editor.math.label")}
        placeholder={t("editor.math.placeholder")}
        value={latex}
        rows={Math.min(6, latex.split("\n").length)}
        spellCheck={false}
        onChange={(event) => {
          setLatex(event.target.value);
          field.write(event.target.value);
        }}
        onKeyDown={(event) => {
          const how = fieldKey(event);
          if (!how) return;
          event.preventDefault();
          finish(how, true);
        }}
        className="math-input"
      />
      <p className="math-hint">{t("editor.math.hint")}</p>
    </Popover>
  );
}
