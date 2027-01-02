import type { VirtualElement } from "@floating-ui/dom";
import { isMacOS, posToDOMRect } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { type Editor, useEditorState } from "@tiptap/react";
import { BubbleMenu, type BubbleMenuProps } from "@tiptap/react/menus";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { MessageKey } from "../../../shared/i18n";
import { keysHere, shortcutLabel } from "../commands/keymap";
import {
  ChevronIcon,
  ClearFormatIcon,
  CommentLineIcon,
  LinkLineIcon,
  PageBreakLineIcon,
  SumIcon,
} from "../components/icons";
import { useT } from "../i18n";
import { commentCommandName, commentKeyshortcuts } from "./commentButton";
import { isComposing } from "./composing";
import { CustomSpacing, FormatMenu } from "./FormatMenu";
import { focusNow, footnotePlace, insertFootnote } from "./footnoteSchema";
import { FORMAT_OPEN, setLineSpacing } from "./formatCommands";
import { caretAnchor, LinkField } from "./LinkField";
import { VisibleTextSelection } from "./myNotes";
import { fixedAnchor, Popover } from "./Popover";
import { canInsertPageBreak, insertPageBreak, PAGE_BREAK_KEYS } from "./pageBreakSchema";
import {
  applyLink,
  asOwnUndoStep,
  canSelectionToMath,
  canTurnInto,
  clearFormatting,
  currentTurnInto,
  LINK_EDIT,
  selectionToMath,
  TURN_INTO,
} from "./selectionCommands";
import {
  forgetMenuClosed,
  keepMenuClosed,
  menuClosedOver,
  SELECTION_MENU_KEY,
} from "./selectionDismissal";
import { useLostEscape } from "./useLostEscape";
import { withKeys } from "./withShortcut";

type Mark = "bold" | "italic" | "underline" | "strike" | "link" | "code" | "highlight";

const PLUGIN_KEY = SELECTION_MENU_KEY;

/** A shortcut as the menu shows it: ⌘⇧H on macOS, Ctrl+Shift+H elsewhere. */
const shortcut = (key: string, shift = false) =>
  isMacOS() ? `⌘${shift ? "⇧" : ""}${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;

/** The format buttons in the order of the design: the glyph says what the mark does. */
const MARKS: readonly {
  mark: Mark;
  label: MessageKey;
  glyph: ReactNode;
  keys?: string;
  toggle(editor: Editor): boolean;
}[] = [
  {
    mark: "bold",
    label: "editor.format.bold",
    glyph: <span className="font-bold">B</span>,
    keys: shortcut("B"),
    toggle: (editor) => editor.chain().focus().toggleBold().run(),
  },
  {
    mark: "italic",
    label: "editor.format.italic",
    glyph: <span className="italic">I</span>,
    keys: shortcut("I"),
    toggle: (editor) => editor.chain().focus().toggleItalic().run(),
  },
  {
    mark: "underline",
    label: "editor.format.underline",
    glyph: <span className="underline">U</span>,
    keys: shortcut("U"),
    toggle: (editor) => editor.chain().focus().toggleUnderline().run(),
  },
  {
    mark: "strike",
    label: "editor.format.strike",
    glyph: <span className="line-through">S</span>,
    keys: shortcut("S", true),
    toggle: (editor) => editor.chain().focus().toggleStrike().run(),
  },
  {
    mark: "code",
    label: "editor.format.code",
    glyph: <span className="font-mono">{"</>"}</span>,
    keys: shortcut("E"),
    toggle: (editor) => editor.chain().focus().toggleCode().run(),
  },
  {
    mark: "highlight",
    label: "editor.format.highlight",
    glyph: <span className="format-highlight">H</span>,
    keys: shortcut("H", true),
    toggle: (editor) => editor.chain().focus().toggleHighlight().run(),
  },
];

/** The menu's controls, in the order the arrow keys go through them. */
const controlsOf = (menu: HTMLElement | null) =>
  Array.from(
    menu?.querySelectorAll<HTMLElement>(
      '[role^="menuitem"]:not([aria-disabled="true"]), [data-menu-field]',
    ) ?? [],
  );

/** Sets the menu's room for where it is now; true when that changed, so it is placed again. */
function fitToView(frame: HTMLElement | null, editor: Editor): boolean {
  const view = frame?.closest(".mind-scroller");
  const before = frame?.style.getPropertyValue("--selection-menu-room");
  // A short view can't hold the whole menu: its rows scroll and the field stays at its foot. The
  // room leaves the 8px padding at both ends of the view, and the 8px offset that comes after the slide.
  const room =
    frame && view ? `${besideSelection(frame, view, editor) ?? view.clientHeight - 24}px` : "100vh";
  frame?.style.setProperty("--selection-menu-room", room);
  return before !== room;
}

/** The least the menu shrinks to: its field and a row above it (styles.css, `.selection-menu`). */
const MENU_LEAST = 140;

/**
 * Where the whole menu fits neither below the selection nor above it in the view, the room on the
 * larger side: it shrinks to stand there, its rows scrolling, rather than slide over the words the
 * User is selecting. Null where it fits on one side, where neither side holds even its least, so
 * it takes the whole view, or where nothing is selected to keep clear of. The selection is the
 * Note's, where the menu stands, never the page's: with the keyboard in the menu's field, the
 * page's is in the field.
 */
function besideSelection(frame: HTMLElement, view: Element, editor: Editor): number | null {
  const menu = frame.querySelector<HTMLElement>(".selection-menu");
  const { from, to, empty } = editor.state.selection;
  if (!menu || empty || editor.isDestroyed) return null;
  const selected = posToDOMRect(editor.view, from, to);
  if (selected.width === 0 && selected.height === 0) return null;
  const within = view.getBoundingClientRect();
  // The 8px offset from the selection, and the 8px padding the slide keeps from the view's edge.
  const larger = Math.max(selected.top - within.top, within.bottom - selected.bottom) - 16;
  return menu.scrollHeight <= larger || larger < MENU_LEAST ? null : larger;
}

function hideMenu(editor: Editor) {
  keepMenuClosed(editor, editor.state.selection.from, editor.state.selection.to);
  editor.view.dispatch(editor.state.tr.setMeta(PLUGIN_KEY, "hide"));
}

// While the menu is hidden Tiptap takes its contents off the page, where a popover can't open
// (#1461): what the keys open then goes at the caret, outside the menu.
function openedAt<Anchor extends Element | VirtualElement>(
  editor: Editor,
  menuShown: boolean,
  inMenu: Anchor | null | undefined,
) {
  return menuShown && inMenu
    ? { at: "menu" as const, anchor: inMenu }
    : { at: "caret" as const, anchor: caretAnchor(editor) };
}

/** Shown over selected text, not over code or a selected Block, nor while a mouse button or an input method is working on the selection. */
function showsOver(editor: Editor, pressed: boolean): boolean {
  if (editor.isDestroyed) return false;
  const { selection, doc } = editor.state;
  if (pressed || editor.view.composing || !editor.isEditable) return false;
  if (menuClosedOver(editor)) return false;
  const scope = editor.view.dom.closest(".mind-tab-page") ?? editor.view.dom.parentElement;
  try {
    if (scope?.querySelector('[data-testid="block-actions"]:popover-open')) return false;
  } catch {
    // Non-browser test DOMs (linkedom) do not implement the :popover-open pseudo-class.
  }
  if (selection.empty || !(selection instanceof TextSelection)) return false;
  // Across lines My notes hides, only what Delete, typing and the marks keys do applies.
  if (selection instanceof VisibleTextSelection) return false;
  if (editor.isActive("codeBlock")) return false;
  return doc.textBetween(selection.from, selection.to).length > 0;
}

/**
 * The menu under selected text: "Text ›" to turn Blocks into headings, lists
 * and quotes, and the format buttons. The mouse and the keyboard (⌘/ moves
 * into it from the text, arrows go through it, Esc closes the innermost thing
 * open) reach every action, and none runs while an input method is composing.
 */
export function SelectionMenu({
  editor,
  comment,
}: {
  editor: Editor;
  /** Comment on the selection (#328): the words get a quiet underline, and the card opens to type. */
  comment?: { run(editor: Editor): void };
}) {
  const t = useT();
  const commentName = comment ? commentCommandName(t, shortcutLabel("comment.add")) : null;
  const frame = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const turnRow = useRef<HTMLButtonElement>(null);
  const linkButton = useRef<HTMLButtonElement>(null);
  const formatButton = useRef<HTMLButtonElement>(null);
  const shown = useRef(false);
  const pressed = useRef(false);
  const [turning, setTurning] = useState<"mouse" | "keyboard" | null>(null);
  const [linking, setLinking] = useState<{
    at: "menu" | "caret";
    anchor: Element | VirtualElement;
  } | null>(null);
  /**
   * The Aa menu: beside this menu, or at the caret (⌘K), or only its custom line spacing there.
   * Its anchor is made once, as the popover places itself again whenever its anchor changes;
   * beside this menu, it stays where it opened, though a choice moves the text and this menu with it.
   */
  const [formatting, setFormatting] = useState<{
    at: "menu" | "caret" | "custom";
    focus: boolean;
    anchor: VirtualElement;
  } | null>(null);
  const formatBeside = (focus: boolean) => {
    const anchor = fixedAnchor(menu.current);
    setTurning(null);
    if (anchor) setFormatting({ at: "menu", focus, anchor });
  };

  const closeMenu = useCallback(() => {
    const active = document.activeElement;
    if (!active || active === document.body || frame.current?.contains(active)) {
      editor.view.focus();
    }
    hideMenu(editor);
  }, [editor]);
  useLostEscape(shown, closeMenu);

  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      underline: current.isActive("underline"),
      strike: current.isActive("strike"),
      code: current.isActive("code"),
      highlight: current.isActive("highlight"),
      link: current.isActive("link"),
      turnable: canTurnInto(current),
      turn: currentTurnInto(current).label,
      // A formula replaces text in a Note only: not in a Question, an Answer, or pending deletions.
      oneLine: canSelectionToMath(current) && canTurnInto(current),
      // A footnote goes after the selection, in text: not in a Question or code.
      footnote: footnotePlace(current.state) !== null,
      pageBreak: canInsertPageBreak(current.state),
    }),
  });

  const shouldShow = useCallback<NonNullable<BubbleMenuProps["shouldShow"]>>(
    ({ editor: current, element, view }) =>
      showsOver(current, pressed.current) &&
      (view.hasFocus() || element.contains(document.activeElement)),
    [],
  );

  // While a mouse button is down the menu waits: it opens under what the User
  // has selected once they let go, rather than chasing the pointer.
  useEffect(() => {
    const dom = editor.view.dom;
    const press = () => {
      pressed.current = true;
    };
    // A press changes nothing by itself: only a selection change under it is the User's own (#1355).
    const selectionMoved = () => {
      if (pressed.current) forgetMenuClosed(editor);
    };
    const release = () => {
      if (!pressed.current) return;
      pressed.current = false;
      if (editor.isDestroyed || !showsOver(editor, false)) return;
      editor.view.dispatch(editor.state.tr.setMeta(PLUGIN_KEY, "show"));
      editor.view.dispatch(editor.state.tr.setMeta(PLUGIN_KEY, "updatePosition"));
    };
    // ⌘/ moves into the menu; Esc, with the focus still in the text, closes it, ahead of the editor's own use of Esc.
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!shown.current || event.isComposing || event.keyCode === 229) return;
      const modifier = isMacOS() ? event.metaKey : event.ctrlKey;
      if (event.key === "/" && modifier) {
        event.preventDefault();
        controlsOf(menu.current)[0]?.focus();
      } else if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopImmediatePropagation();
        hideMenu(editor);
      }
    };
    // The menu doesn't update while an input method composes, and ProseMirror
    // ends the composition a moment after its last change: look again then.
    const afterComposition = () =>
      setTimeout(() => {
        if (!editor.isDestroyed && shown.current && !showsOver(editor, false)) hideMenu(editor);
      }, 50);
    // ⌘K on a selection: its link's address.
    const editLink = () => {
      if (!editor.state.selection.empty) {
        setLinking(openedAt(editor, shown.current, linkButton.current));
      }
    };
    const openFormat = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === "custom") {
        setFormatting({ at: "custom", focus: true, anchor: caretAnchor(editor) });
        return;
      }
      const anchor = fixedAnchor(menu.current);
      setFormatting({ ...openedAt(editor, shown.current, anchor), focus: true });
    };
    dom.addEventListener(LINK_EDIT, editLink);
    dom.addEventListener(FORMAT_OPEN, openFormat);
    dom.addEventListener("compositionend", afterComposition);
    dom.addEventListener("mousedown", press);
    editor.on("selectionUpdate", selectionMoved);
    document.addEventListener("mouseup", release);
    dom.addEventListener("keydown", onKey, true);
    return () => {
      dom.removeEventListener(LINK_EDIT, editLink);
      dom.removeEventListener(FORMAT_OPEN, openFormat);
      dom.removeEventListener("compositionend", afterComposition);
      dom.removeEventListener("mousedown", press);
      editor.off("selectionUpdate", selectionMoved);
      document.removeEventListener("mouseup", release);
      dom.removeEventListener("keydown", onKey, true);
    };
  }, [editor]);

  const options = useRef({
    placement: "bottom-start" as const,
    offset: 8,
    shift: { crossAxis: true, padding: 8 },
    onShow: () => {
      shown.current = true;
      fitToView(frame.current, editor);
    },
    // Its room set after it was placed, it is placed again for the room it has now.
    onUpdate: () => {
      if (fitToView(frame.current, editor) && !editor.isDestroyed) {
        editor.view.dispatch(editor.state.tr.setMeta(PLUGIN_KEY, "updatePosition"));
      }
    },
    onHide: () => {
      shown.current = false;
      setTurning(null);
      setLinking((open) => (open?.at === "menu" ? null : open));
      setFormatting((open) => (open?.at === "menu" ? null : open));
    },
  }).current;

  /** Runs an action unless an input method is composing; the selection stays, so the next one can follow. */
  const act = (run: () => unknown) => {
    if (editor.view.composing) return;
    // Back in the text at once, so a key pressed right after the action reaches it.
    if (!editor.view.hasFocus()) editor.view.focus();
    asOwnUndoStep(editor, run);
  };

  const closeTurning = (refocus: boolean) => {
    setTurning(null);
    if (refocus) turnRow.current?.focus();
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      editor.view.focus();
      editor.commands.focus();
      hideMenu(editor);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const all = controlsOf(menu.current);
    const index = all.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowRight" && document.activeElement === turnRow.current) {
      event.preventDefault();
      setTurning("keyboard");
      return;
    }
    if (event.key === "ArrowRight" && document.activeElement === formatButton.current) {
      event.preventDefault();
      formatBeside(true);
      return;
    }
    const step =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? -1
          : 0;
    const next =
      event.key === "Home"
        ? all[0]
        : event.key === "End"
          ? all.at(-1)
          : step
            ? all[(index + step + all.length) % all.length]
            : undefined;
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  const turnInto = (run: () => boolean) => {
    act(() => {
      setTurning(null);
      run();
    });
  };

  const keepSelection = (event: { preventDefault(): void }) => event.preventDefault();

  const closeFormat = () => {
    focusNow(editor);
    setFormatting(null);
  };

  const linkField = linking && (
    <LinkField
      anchor={linking.anchor}
      current={editor.getAttributes("link").href as string | undefined}
      onApply={(typed) => {
        applyLink(editor, typed);
        setLinking(null);
      }}
      onClose={() => {
        focusNow(editor);
        setLinking(null);
      }}
    />
  );

  return (
    <>
      <BubbleMenu
        ref={frame}
        editor={editor}
        pluginKey={PLUGIN_KEY}
        updateDelay={50}
        shouldShow={shouldShow}
        options={options}
        className="selection-menu-frame"
      >
        <div
          ref={menu}
          role="menu"
          aria-label={t("editor.selection.label")}
          data-testid="selection-menu"
          onKeyDown={onMenuKeyDown}
          className="editor-menu selection-menu"
        >
          <div className="selection-types">
            {state.turnable && (
              <button
                ref={turnRow}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={turning !== null}
                data-testid="selection-turn-into"
                title={t("editor.turnInto.label")}
                onMouseDown={keepSelection}
                onClick={(event) =>
                  setTurning(turning ? null : event.detail === 0 ? "keyboard" : "mouse")
                }
                className="editor-menu-item selection-turn"
              >
                <span className="editor-menu-icon">T</span>
                <span className="flex-1 truncate">{t(state.turn)}</span>
                <ChevronIcon className="text-ink-meta" />
              </button>
            )}
            <button
              ref={formatButton}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={formatting?.at === "menu"}
              data-testid="format-aa"
              onMouseDown={keepSelection}
              onClick={(event) => {
                if (formatting) setFormatting(null);
                else formatBeside(event.detail === 0);
              }}
              className="editor-menu-item"
            >
              <span className="editor-menu-icon" aria-hidden>
                Aa
              </span>
              <span className="flex-1 truncate">{t("format.menu")}</span>
              <ChevronIcon className="text-ink-meta" />
            </button>
          </div>
          <hr className="selection-rule" />
          {/* biome-ignore lint/a11y/useSemanticElements: a group of a menu's items, which a fieldset can't hold. */}
          <div role="group" aria-label={t("editor.format.label")} className="selection-formats">
            {MARKS.slice(0, 4).map((each) => (
              <FormatButton
                key={each.mark}
                {...each}
                on={state[each.mark]}
                editor={editor}
                act={act}
              />
            ))}
            <button
              ref={linkButton}
              type="button"
              role="menuitemcheckbox"
              aria-checked={state.link}
              aria-haspopup="dialog"
              data-testid="format-link"
              title={`${t("editor.format.link")} ${shortcutLabel("link.edit")}`}
              aria-label={t("editor.format.link")}
              onMouseDown={keepSelection}
              onClick={(event) => {
                const anchor = event.currentTarget;
                act(() => setLinking({ at: "menu", anchor }));
              }}
              className="selection-format"
            >
              <LinkLineIcon />
            </button>
            {MARKS.slice(4, 5).map((each) => (
              <FormatButton
                key={each.mark}
                {...each}
                on={state[each.mark]}
                editor={editor}
                act={act}
              />
            ))}
            <button
              type="button"
              role="menuitem"
              aria-disabled={!state.oneLine}
              data-testid="format-math"
              title={t("editor.format.math")}
              aria-label={t("editor.format.math")}
              onMouseDown={keepSelection}
              onClick={() => {
                if (!state.oneLine) return;
                act(() => {
                  const at = selectionToMath(editor);
                  if (at !== null) editor.commands.editMath(at);
                });
              }}
              className="selection-format"
            >
              <SumIcon />
            </button>
            <button
              type="button"
              role="menuitem"
              aria-disabled={!state.footnote}
              data-testid="format-footnote"
              title={t("editor.format.footnote")}
              aria-label={t("editor.format.footnote")}
              onMouseDown={keepSelection}
              onClick={() => {
                // After the selection, as Word and Google Docs put one, and open to be written.
                if (state.footnote) act(() => insertFootnote(editor));
              }}
              className="selection-format"
            >
              <span aria-hidden="true" className="format-footnote">
                a<sup>1</sup>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              aria-disabled={!state.pageBreak}
              data-testid="format-page-break"
              title={withKeys(t, t("editor.pageBreak.insert"), keysHere(PAGE_BREAK_KEYS))}
              aria-label={t("editor.pageBreak.insert")}
              onMouseDown={keepSelection}
              onClick={() => {
                if (state.pageBreak) act(() => insertPageBreak(editor));
              }}
              className="selection-format"
            >
              <PageBreakLineIcon />
            </button>
            {MARKS.slice(5).map((each) => (
              <FormatButton
                key={each.mark}
                {...each}
                on={state[each.mark]}
                editor={editor}
                act={act}
              />
            ))}
            <button
              type="button"
              role="menuitem"
              data-testid="format-clear"
              title={t("editor.format.clear")}
              aria-label={t("editor.format.clear")}
              onMouseDown={keepSelection}
              onClick={() => act(() => clearFormatting(editor))}
              className="selection-format"
            >
              <ClearFormatIcon />
            </button>
            {comment && commentName && (
              <button
                type="button"
                role="menuitem"
                data-testid="selection-comment"
                title={commentName}
                aria-label={commentName}
                aria-keyshortcuts={commentKeyshortcuts()}
                onMouseDown={keepSelection}
                onClick={() => {
                  // The card opens at the words where the menu stood, and keeps the focus the menu
                  // would take back from it: close the menu first, then make the comment.
                  closeMenu();
                  act(() => comment.run(editor));
                }}
                className="selection-format"
              >
                <CommentLineIcon />
              </button>
            )}
          </div>
        </div>
        {turning && turnRow.current && (
          <TurnIntoMenu
            editor={editor}
            anchor={turnRow.current.parentElement ?? turnRow.current}
            focus={turning === "keyboard"}
            onChoose={turnInto}
            onClose={closeTurning}
          />
        )}
        {formatting?.at === "menu" && (
          <FormatMenu
            editor={editor}
            anchor={formatting.anchor}
            placement="right-start"
            focus={formatting.focus}
            onClose={(refocus) => {
              // Opened by mouse, the focus never left the text.
              if (refocus && formatting.focus) formatButton.current?.focus();
              setFormatting(null);
            }}
          />
        )}
        {linking?.at === "menu" && linkField}
      </BubbleMenu>
      {/* While the menu isn't shown, what is in it isn't on the page. */}
      {linking?.at === "caret" && linkField}
      {formatting?.at === "caret" && (
        <FormatMenu
          editor={editor}
          anchor={formatting.anchor}
          placement="bottom-start"
          focus={formatting.focus}
          onClose={closeFormat}
        />
      )}
      {formatting?.at === "custom" && (
        <CustomSpacing
          anchor={formatting.anchor}
          current={null}
          onApply={(multiple) => {
            closeFormat();
            setLineSpacing(editor, multiple);
          }}
          onClose={closeFormat}
        />
      )}
    </>
  );
}

function FormatButton({
  mark,
  label,
  glyph,
  keys,
  toggle,
  on,
  editor,
  act,
}: {
  mark: Mark;
  label: MessageKey;
  glyph: ReactNode;
  keys?: string;
  toggle(editor: Editor): boolean;
  on: boolean;
  editor: Editor;
  act(run: () => unknown): void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={on}
      data-testid={`format-${mark}`}
      title={withKeys(t, t(label), keys)}
      aria-label={t(label)}
      // Keep the selection in the editor.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => act(() => toggle(editor))}
      className="selection-format"
    >
      <span aria-hidden="true">{glyph}</span>
    </button>
  );
}

function TurnIntoMenu({
  editor,
  anchor,
  focus,
  onChoose,
  onClose,
}: {
  editor: Editor;
  anchor: HTMLElement;
  focus: boolean;
  onChoose(run: () => boolean): void;
  onClose(refocus: boolean): void;
}) {
  const t = useT();
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const current = TURN_INTO.findIndex((each) => each.active(editor));
  const chosen = useRef<HTMLButtonElement>(null);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isComposing(event)) return;
    const all = items.current.filter(
      (each): each is HTMLButtonElement =>
        each !== null && each.getAttribute("aria-disabled") !== "true",
    );
    const index = all.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    const next =
      event.key === "ArrowDown"
        ? all[(index + 1) % all.length]
        : event.key === "ArrowUp"
          ? all[(index - 1 + all.length) % all.length]
          : event.key === "Home"
            ? all[0]
            : event.key === "End"
              ? all.at(-1)
              : undefined;
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  return (
    <Popover
      anchor={anchor}
      placement="right-start"
      initialFocus={focus ? chosen : undefined}
      role="menu"
      aria-label={t("editor.turnInto.label")}
      data-testid="selection-turn-into-menu"
      onDismiss={() => onClose(false)}
      onKeyDown={onKeyDown}
      className="editor-menu w-[200px]"
    >
      {TURN_INTO.map((kind, index) => {
        const disabled = kind.disabled?.(editor) ?? false;
        return (
          <button
            key={kind.id}
            ref={(element) => {
              items.current[index] = element;
              if (index === Math.max(current, 0)) chosen.current = element;
            }}
            type="button"
            role="menuitemradio"
            aria-checked={index === current}
            aria-disabled={disabled || undefined}
            data-testid={`turn-into-${kind.id}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (!disabled) onChoose(() => kind.run(editor));
            }}
            className="editor-menu-item"
          >
            <span className="editor-menu-icon">{index === current ? "✓" : ""}</span>
            <span className="truncate">{t(kind.label)}</span>
          </button>
        );
      })}
    </Popover>
  );
}
