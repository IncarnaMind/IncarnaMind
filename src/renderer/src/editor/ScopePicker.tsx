import { type Editor, Extension, type Range } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import { PluginKey } from "@tiptap/pm/state";
import { ReactRenderer } from "@tiptap/react";
import { Suggestion, type SuggestionProps } from "@tiptap/suggestion";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  ANSWER_BLOCK,
  DOCUMENT_CHIP_NODE,
  QUESTION_BLOCK,
  type SearchScope,
} from "../../../core/api";
import type { MessageKey } from "../../../shared/i18n";
import { NO_SCOPE } from "../../../shared/searchScope";
import {
  DocumentLineIcon,
  FolderLineIcon,
  LinkLineIcon,
  LockLineIcon,
  MindLineIcon,
} from "../components/icons";
import { foldersAmongAlike } from "../documentPlaces";
import { folderWallOf } from "../folders";
import { useT } from "../i18n";
import { useTextSearch } from "../libraryTextSearch";
import {
  blockedFrom,
  CHOICE_KINDS,
  type ChoiceKind,
  meetingChoices,
  type ScopeChoice,
  scopeChoices,
} from "../scope";
import { useAppStore } from "../store";
import { resolveDocPos } from "./docPos";
import { inNoteText, listenForDocumentPickerKeys, takeTypedTrigger } from "./documentPicker";
import { asOneStep } from "./editorUndo";
import { mindIdOf } from "./openEditors";
import { suggestionMenu } from "./suggestionMenu";

const DOCUMENTS_ONLY: readonly ChoiceKind[] = ["document"];

/** Moves through a list of choices from the keyboard of the field it opened from. */
export interface ChoiceListHandle {
  /** Arrows move, Enter or Tab chooses. True if the key was used. */
  onKeyDown(event: Pick<KeyboardEvent, "key" | "isComposing">): boolean;
}

type ScopePickerListProps = SuggestionProps<ScopeChoice, ScopeChoice> & {
  ref?: Ref<ChoiceListHandle>;
};

const GROUP_LABELS: Record<ChoiceKind, MessageKey> = {
  folder: "scope.picker.folders",
  document: "scope.picker.documents",
};

/** Whether an "@" typed here can name a Document: in the text of a Note, not in code, a Question or an Answer. */
export function inNote(state: EditorState, pos: number): boolean {
  const $pos = resolveDocPos(state.doc, pos);
  if (!$pos?.parent.inlineContent || $pos.parent.type.spec.code) return false;
  for (let depth = $pos.depth; depth > 0; depth--) {
    const name = $pos.node(depth).type.name;
    if (name === ANSWER_BLOCK || name === QUESTION_BLOCK) return false;
  }
  return true;
}

/**
 * Puts a chip naming the Document where the "@" was typed, in place of the
 * "@" and what was typed after it (`range`).
 */
function addChip(editor: Editor, range: Range, choice: ScopeChoice): void {
  // One step of the Note's Undo, so ⌘Z takes back the chip and nothing else typed before it.
  asOneStep(editor, () =>
    editor
      .chain()
      .focus()
      .insertContentAt(range, [
        { type: DOCUMENT_CHIP_NODE, attrs: { documentId: choice.id, name: choice.name } },
        { type: "text", text: " " },
      ])
      .run(),
  );
}

export const scopePickerAllows = (editor: Editor, state: EditorState, pos: number): boolean =>
  !editor.view.composing && inNote(state, pos);

/**
 * Typing `@` in a Note (at the start of a line or after a space) opens a
 * picker of Documents, filtered by what is typed after it. Arrows choose,
 * Enter or Tab puts a chip in the text that opens the Document; Esc closes.
 */
export const ScopePicker = Extension.create({
  name: "scopePicker",
  // Before the Note's own Enter: while the picker is open, Enter chooses.
  priority: 1100,

  addProseMirrorPlugins() {
    const key = new PluginKey("scopePicker");
    return [
      Suggestion<ScopeChoice, ScopeChoice>({
        editor: this.editor,
        pluginKey: key,
        char: "@",
        // In the text of a Note: in code, a Question or an Answer an "@" is just an "@".
        // Never while a Chinese input method is composing, whose "@" is the method's (#281).
        allow: ({ editor, state, range }) => scopePickerAllows(editor, state, range.from),
        // The list reads the Folders, Tags and Documents from the app store itself.
        items: () => [],
        command: ({ editor, range, props: choice }) => addChip(editor, range, choice),
        floatingUi: suggestionMenu,
        render: () => {
          let renderer: ReactRenderer<ChoiceListHandle, ScopePickerListProps> | null = null;
          let unmount: (() => void) | null = null;
          let stopKeys: (() => void) | undefined;
          let cancelled = false;
          return {
            onStart(props) {
              renderer = new ReactRenderer(ScopePickerList, { editor: props.editor, props });
              unmount = props.mount(renderer.element);
              if (inNoteText(props.editor)) {
                const view = props.editor.view;
                stopKeys = listenForDocumentPickerKeys(props.editor, (event) => {
                  const plugin = key.get(view.state);
                  return plugin?.props.handleKeyDown?.call(plugin, view, event) ?? false;
                });
              }
            },
            onUpdate(props) {
              renderer?.updateProps(props);
            },
            onKeyDown({ event }) {
              cancelled = event.key === "Escape";
              return renderer?.ref?.onKeyDown(event) ?? false;
            },
            onExit(props) {
              // Tear down the picker overlay before restoring the Note's selection so unmount
              // cannot disturb focus, then remove a command-typed "@" and restore any selection.
              stopKeys?.();
              const wasCancelled = cancelled;
              cancelled = false;
              unmount?.();
              renderer?.destroy();
              renderer = null;
              unmount = null;
              takeTypedTrigger(props.editor, props.range.to, wasCancelled);
            },
          };
        },
      }),
    ];
  },
});

/** A choice's icon: the sidebar's line icons, in its muted ink. */
function ChoiceIcon({ choice }: { choice: ScopeChoice }) {
  const className = "size-4 text-ink-meta";
  if (choice.walled) return <LockLineIcon className={className} />;
  if (choice.sourceLocation) return <LinkLineIcon className={className} />;
  if (choice.kind === "folder") return <FolderLineIcon className={className} />;
  if (choice.meeting) return <MindLineIcon className={className} />;
  return <DocumentLineIcon kind={choice.documentKind ?? "text"} className={className} />;
}

function ScopePickerList({ editor, query, command, ref }: ScopePickerListProps) {
  const mindId = mindIdOf(editor);
  const folderId = useAppStore(
    (state) => state.minds.find((each) => each.id === mindId)?.folderId ?? null,
  );
  return (
    <ScopeChoiceList
      scope={NO_SCOPE}
      ownFolderId={folderId}
      kinds={DOCUMENTS_ONLY}
      query={query}
      onChoose={command}
      ref={ref}
    />
  );
}

/**
 * The Folders, Tags and Documents a Search scope can add, under their labels,
 * filtered by `query`, leaving out those `scope` has already. The first is
 * chosen; arrows move and Enter or Tab chooses (see `ChoiceListHandle`). The
 * "@" picker of a Note, and of the Note's input.
 */
export function ScopeChoiceList({
  scope,
  ownFolderId = null,
  onOpenNote,
  query,
  onChoose,
  id,
  onSelect,
  kinds,
  ref,
}: {
  scope: SearchScope;
  /** The current Note's Folder, used to tell an inside wall from an outside one. */
  ownFolderId?: string | null;
  /** Opens a Note in a walled Folder without adding it to this scope. */
  onOpenNote?(folderId: string): void;
  /** Only these kinds, e.g. Documents for a chip in a Note; all by default. */
  kinds?: readonly ChoiceKind[];
  query: string;
  onChoose(choice: ScopeChoice): void;
  /** The listbox's id, and its options' (`${id}-${index}`), for a field's `aria-activedescendant`. */
  id?: string;
  /** Hears which option is chosen, by its index (-1: none), for `aria-activedescendant`. */
  onSelect?(index: number): void;
  ref?: Ref<ChoiceListHandle>;
}) {
  const t = useT();
  const folders = useAppStore((state) => state.folders);
  const groups = useAppStore((state) => state.library?.groups);
  // The Note's Folder may be inside a wall, not only be one.
  const currentWalled =
    groups && ownFolderId !== undefined && ownFolderId !== null
      ? folderWallOf(groups, ownFolderId)
      : null;
  const tags = useAppStore((state) => state.tags);
  const documents = useAppStore((state) => state.documents);
  const alike = useAppStore((state) => foldersAmongAlike(state.documents, state.linkedFolders));
  const assignments = useAppStore((state) => state.library?.assignments);
  const documentWalls = useAppStore((state) => state.library?.documentWalls);
  const minds = useAppStore((state) => state.minds);
  const library = { folders, groups, tags, documents, assignments, documentWalls, minds, t };
  // Words said in a meeting find it as its Note's choice, as the Library's search does (#2528).
  const inside = useTextSearch(query);
  const named = scopeChoices(library, scope, query);
  const shown = [...named, ...meetingChoices(library, scope, inside.matches, named)].filter(
    (choice) => !kinds || kinds.includes(choice.kind),
  );
  // One order for what is drawn and what the arrows walk (#2579).
  const grouped: { key: string; label: string; items: ScopeChoice[] }[] = CHOICE_KINDS.flatMap(
    (kind) => {
      const ofKind = shown.filter((item) => item.kind === kind);
      if (ofKind.length === 0) return [];
      // A meeting is its Note's choice, under the sidebar's own group (#2579).
      if (kind !== "document") return [{ key: kind, label: t(GROUP_LABELS[kind]), items: ofKind }];
      return [
        { key: "notes", label: t("sidebar.notes"), items: ofKind.filter((item) => item.meeting) },
        {
          key: "documents",
          label: t(GROUP_LABELS.document),
          items: ofKind.filter((item) => !item.meeting),
        },
      ].filter((group) => group.items.length > 0);
    },
  );
  const listed = grouped.flatMap((group) => group.items);
  const isBlocked = (item: ScopeChoice) => blockedFrom(library, item, currentWalled);
  const nothing = kinds
    ? documents.length === 0
    : folders.length + (groups?.length ?? 0) + documents.length === 0;
  // The choice belongs to a query: typing more starts again from the top.
  const [choice, setChoice] = useState({ query, index: 0 });
  const selected = choice.query === query ? Math.min(choice.index, listed.length - 1) : 0;
  const setSelected = (index: number) => setChoice({ query, index });
  const options = useRef<(HTMLElement | null)[]>([]);
  const reportSelected = useRef(onSelect);
  reportSelected.current = onSelect;

  useEffect(() => {
    options.current[selected]?.scrollIntoView({ block: "nearest" });
    reportSelected.current?.(selected);
  }, [selected]);

  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      // Nothing to choose: Enter is the Note's own.
      if (event.isComposing || listed.length === 0) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setSelected((selected + step + listed.length) % listed.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        const item = listed[selected];
        if (item && !isBlocked(item)) onChoose(item);
        else if (item?.kind === "folder" && onOpenNote) onOpenNote(item.id);
        return true;
      }
      return false;
    },
  }));

  return (
    <div
      id={id}
      role="listbox"
      data-testid="scope-picker"
      aria-label={t(kinds ? "scope.picker.documents" : "scope.picker.label")}
      className="editor-menu suggestion-menu scope-picker"
    >
      {listed.length === 0 && (
        <p className="scope-picker-empty">
          {t(
            kinds
              ? nothing
                ? "editor.chip.picker.none"
                : "editor.chip.picker.empty"
              : nothing
                ? "scope.picker.none"
                : "scope.picker.empty",
          )}
        </p>
      )}
      {grouped.map(({ key, label, items }) => (
        // biome-ignore lint/a11y/useSemanticElements: a group of a listbox's options, which a fieldset can't hold.
        <div key={key} role="group" aria-label={label}>
          <p aria-hidden="true" className="scope-picker-heading">
            {label}
          </p>
          {items.map((item) => {
            const index = listed.indexOf(item);
            if (isBlocked(item)) {
              return (
                <div
                  key={`${item.kind}:${item.id}`}
                  ref={(element) => {
                    options.current[index] = element;
                  }}
                  id={id && `${id}-${index}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === selected}
                  // A locked Folder can't join the scope, but it opens a Note there.
                  aria-disabled={item.kind === "folder" && onOpenNote ? undefined : "true"}
                  data-testid="scope-choice"
                  data-kind={item.kind}
                  data-id={item.id}
                  data-walled="true"
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setSelected(index)}
                  className="editor-menu-item scope-picker-item--walled"
                >
                  <span className="scope-picker-icon">
                    <ChoiceIcon choice={item} />
                  </span>
                  <span className="truncate" aria-disabled="true">
                    {item.name}
                  </span>
                  {item.kind === "folder" && index === selected && onOpenNote ? (
                    <button
                      type="button"
                      data-testid="scope-open-note"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => onOpenNote(item.id)}
                      className="scope-picker-path underline"
                    >
                      {t("scope.openNote")}
                    </button>
                  ) : (
                    item.count !== undefined && (
                      <span data-testid="scope-choice-count" className="scope-picker-path">
                        {item.count === 0 ? t("scope.picker.empty.hint") : item.count}
                      </span>
                    )
                  )}
                </div>
              );
            }
            return (
              <button
                key={`${item.kind}:${item.id}`}
                ref={(element) => {
                  options.current[index] = element;
                }}
                id={id && `${id}-${index}`}
                type="button"
                role="option"
                aria-selected={index === selected}
                data-testid="scope-choice"
                data-kind={item.kind}
                data-id={item.id}
                // Keep the cursor where it is typed in.
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setSelected(index)}
                onClick={() => onChoose(item)}
                data-empty={item.count === 0 ? "true" : undefined}
                className={`editor-menu-item ${item.count === 0 ? "scope-picker-item--empty" : ""}`}
              >
                <span className="scope-picker-icon">
                  <ChoiceIcon choice={item} />
                </span>
                <span className="truncate">{item.name}</span>
                {alike.has(item.id) && (
                  <span className="scope-picker-path">{alike.get(item.id)}</span>
                )}
                {item.count !== undefined && (
                  <span data-testid="scope-choice-count" className="scope-picker-path">
                    {item.count === 0 ? t("scope.picker.empty.hint") : item.count}
                  </span>
                )}
                {item.path.length > 0 && (
                  <span className="scope-picker-path">{item.path.join(" / ")}</span>
                )}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
