import { autoUpdate } from "@floating-ui/dom";
import { type Editor, useEditorState } from "@tiptap/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { shortcutLabel } from "../commands/keymap";
import { TABLE_MENU } from "../commands/tables";
import { ObjectMenu } from "../components/ObjectMenu";
import { openMenuFromRightClick } from "../components/usePopoverMenu";
import { useT } from "../i18n";
import { focusNow } from "./footnoteSchema";
import { BLOCK_ID_ATTRIBUTE } from "./noteSchema";
import { TableHandles } from "./TableHandles";
import { TableSizePopover } from "./TableSizePopover";
import { sameSpot, type TableSpot, tableSpot } from "./tableCommands";
import { withKeys } from "./withShortcut";

const BUTTON_SIZE = 20;
/** How far the button sits inside the cell's top-right corner. */
const INSET = 4;

/** In `frame`, not fixed, so it scrolls with the text and stays under the composer. */
function placeOnCell(cell: HTMLElement, anchor: HTMLElement, frame: HTMLElement): () => void {
  const place = () => {
    const box = cell.getBoundingClientRect();
    const shown = cell.closest(".tableWrapper")?.getBoundingClientRect() ?? box;
    const right = Math.min(box.right, shown.right);
    const origin = frame.getBoundingClientRect();
    anchor.style.left = `${right - INSET - BUTTON_SIZE - origin.left}px`;
    anchor.style.top = `${box.top + INSET - origin.top}px`;
    anchor.style.visibility =
      right - BUTTON_SIZE - INSET < Math.max(box.left, shown.left) ? "hidden" : "";
  };
  return autoUpdate(cell, anchor, place);
}

/**
 * The table's ⋯ button at the top-right corner of the cell the cursor is in, or ⌘/ (its command,
 * `table.menu`), and the table's hover handles. It opens the Block's menu, trimmed to editing the
 * table (`TABLE_MENU`): add rows and columns where the cursor is, turn the heading row on and off,
 * and delete rows, columns or the table, each an Undo step of its own. The Block handle and a
 * right-click open the whole Block menu. Drawn inside `.mind-editor-frame`.
 */
export function TableMenu({ editor }: { editor: Editor }) {
  const t = useT();
  const spot = useEditorState({
    editor,
    selector: ({ editor: current }): TableSpot | null =>
      current.isEditable ? tableSpot(current.state) : null,
    equalityFn: sameSpot,
  });
  const focused = useEditorState({ editor, selector: ({ editor: current }) => current.isFocused });
  const block = useEditorState({
    editor,
    selector: ({ editor: current }): string | null => {
      const { $from } = current.state.selection;
      const id: unknown = $from.depth > 0 ? $from.node(1).attrs[BLOCK_ID_ATTRIBUTE] : null;
      return typeof id === "string" ? id : null;
    },
  });
  const [open, setOpen] = useState(false);
  /** The menu was asked for (⌘/) and opens once its button is there. */
  const [asked, setAsked] = useState(false);
  const [sizing, setSizing] = useState(false);
  const shown = spot !== null && block !== null && (focused || open || asked);
  const anchor = useRef<HTMLDivElement>(null);

  useEffect(() => {
    editor.storage.tableKeys.openMenu = () => setAsked(true);
    editor.storage.tableResize.openSizePopover = () => requestAnimationFrame(() => setSizing(true));
    return () => {
      editor.storage.tableKeys.openMenu = null;
      editor.storage.tableResize.openSizePopover = null;
    };
  }, [editor]);

  // Its Delete takes the open menu away with the table, which never says it closed.
  useEffect(() => {
    if (block === null) setOpen(false);
  }, [block]);

  useEffect(() => {
    if (!asked) return;
    setAsked(false);
    const button = anchor.current?.querySelector("button");
    if (button) openMenuFromRightClick(button, 0);
  }, [asked]);

  const cellDom = useEditorState({
    editor,
    selector: ({ editor: current }): HTMLElement | null => {
      if (!current.isEditable || current.isDestroyed) return null;
      const currentSpot = tableSpot(current.state);
      if (!currentSpot) return null;
      const node = current.view.nodeDOM(currentSpot.cell);
      return node instanceof HTMLElement ? node : null;
    },
  });
  useLayoutEffect(() => {
    const element = anchor.current;
    const frame = element?.parentElement;
    if (!shown || !element || !frame || !cellDom) return;
    return placeOnCell(cellDom, element, frame);
  }, [cellDom, shown]);

  const label = t("editor.table.menu");

  return (
    <>
      <div
        ref={anchor}
        className="table-menu-anchor"
        hidden={!shown}
        // Keep the cursor in the cell: the menu acts where it is.
        onMouseDownCapture={(event) => {
          if (event.target instanceof Element && event.target.closest("[data-object-menu]")) {
            event.preventDefault();
          }
        }}
      >
        {block !== null && spot !== null && (
          <ObjectMenu
            target={{ kind: "block", id: block }}
            note={editor}
            label={label}
            hint={withKeys(t, label, shortcutLabel("table.menu"))}
            testId="table"
            className="table-menu-button"
            onOpenChange={setOpen}
            only={TABLE_MENU}
          />
        )}
      </div>
      <TableHandles
        editor={editor}
        spot={spot}
        block={block}
        focused={focused}
        menuOpen={open || sizing}
      />
      {sizing && (
        <TableSizePopover
          editor={editor}
          onClose={(refocus) => {
            if (refocus) focusNow(editor);
            setSizing(false);
          }}
        />
      )}
    </>
  );
}
