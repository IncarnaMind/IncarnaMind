import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { MessageKey } from "../../../shared/i18n";
import { keysHere, pressesShortcut } from "../commands/keymap";
import { commands, labelOf } from "../commands/registry";
import { mindInFront } from "../commands/targets";
import { core } from "../core";
import { foldersAmongAlike } from "../documentPlaces";
import { errorMessage } from "../errors";
import { findable, staleFound } from "../finding";
import "../findingKinds";
import { useLanguage, useT } from "../i18n";
import { prepareName } from "../matcher";
import { exit } from "../motion";
import {
  actionGroup,
  activeOf,
  annotationTextGroup,
  documentTextGroup,
  findings,
  meetingTextGroup,
  meetingTextItems,
  nameGroups,
  noteGroup,
  type PaletteGroup,
  type PaletteItem,
  rankedNamesAndActions,
  readQuery,
  recentGroup,
  runItem,
  searchesWords,
  usePalette,
} from "../palette";
import { closestGroup, nothingHolds } from "../paletteClosest";
import { conversationTextGroup, searchSaid } from "../paletteConversations";
import { isFull, MOST_FOUND, opensInPreview, shortened } from "../paletteShortened";
import { useAppStore } from "../store";
import { SearchLineIcon } from "./icons";
import { Key, PaletteOption } from "./PaletteOption";
import { ProblemMark } from "./ProblemLine";
import { errorTextClass } from "./ui";
import { useFocusReturn } from "./useFocusReturn";
import { useFound } from "./useFound";
import { useBackdropClose } from "./useModal";

/** How long a search must stay pending after the last keystroke before showing loading cues. */
const PENDING_CUES_DELAY_MS = 400;

const OWN_TITLES: Record<string, MessageKey> = {
  recent: "palette.group.recent",
  actions: "palette.group.actions",
  notes: "palette.group.notes",
  annotations: "annotations.search.title",
  meetingText: "palette.group.meetingText",
  documentText: "palette.group.documentText",
  conversationText: "palette.group.conversationText",
  closest: "palette.group.closest",
};

/** Folds every name in idle time once ⌘K opens, so the first key typed waits for none. */
function usePreparedNames(names: () => readonly string[]): void {
  const latest = useRef(names);
  latest.current = names;
  useEffect(() => {
    const all = latest.current();
    let at = 0;
    let handle = 0;
    const step = (deadline: IdleDeadline) => {
      while (at < all.length && deadline.timeRemaining() > 1) prepareName(all[at++] ?? "");
      if (at < all.length) handle = requestIdleCallback(step);
    };
    handle = requestIdleCallback(step);
    return () => cancelIdleCallback(handle);
  }, []);
}

/**
 * ⌘K, a native modal <dialog> opened by ⌘K (Ctrl+K) or the sidebar's Search.
 * The field keeps the focus and owns the keys; Esc closes and gives the focus
 * back where it was.
 */
export function CommandPalette() {
  const open = usePalette((state) => state.open);
  return open ? <Palette /> : null;
}

function Palette() {
  const t = useT();
  const language = useLanguage();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const focus = useFocusReturn();
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  const context = usePalette((state) => state.context);
  const minds = useAppStore((state) => state.minds);
  const documents = useAppStore((state) => state.documents);
  const alike = useAppStore((state) => foldersAmongAlike(state.documents, state.linkedFolders));
  const version = useSyncExternalStore(findable.subscribe, findable.version);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is when the objects changed.
  const found = useMemo(() => findings(t), [version, t]);

  usePreparedNames(() => [
    ...found.kinds.flatMap(({ objects }) => objects.map((object) => object.name)),
    ...commands.list(context).map((command) => labelOf(command, context, t)),
  ]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    focus.remember();
    element.showModal();
    field.current?.focus();
  }, [focus]);

  const { text, words, actionsOnly } = useMemo(() => readQuery(query), [query]);
  const searching = !actionsOnly && searchesWords(text);
  const notes = useFound(searching, text, core.searchMinds);
  const passages = useFound(searching, text, (words) =>
    core.searchDocumentText(words, { limit: MOST_FOUND }),
  );
  const annotations = useFound(searching, text, (words) =>
    core.searchAnnotations(words, { limit: MOST_FOUND }),
  );
  const said = useFound(searching, text, searchSaid);

  const matched: PaletteGroup[] = useMemo(() => {
    if (actionsOnly) return actionGroup(words, context, language, found.names, true);
    if (words.length === 0) {
      return [
        ...recentGroup(minds, found, mindInFront()),
        ...actionGroup([], context, language, found.names),
      ];
    }
    return [
      ...rankedNamesAndActions(
        nameGroups(words, found),
        actionGroup(words, context, language, found.names),
        words,
      ),
      ...(notes ? noteGroup(notes.items, minds, t) : []),
      ...(passages ? meetingTextGroup(meetingTextItems(passages.items, documents, minds, t)) : []),
      ...(passages ? documentTextGroup(passages.items, documents, t, alike) : []),
      ...(annotations ? annotationTextGroup(annotations.items, documents, t, alike) : []),
      ...(said ? conversationTextGroup(said.items, minds, t) : []),
    ];
  }, [
    actionsOnly,
    words,
    found,
    context,
    language,
    t,
    notes,
    passages,
    annotations,
    said,
    minds,
    documents,
    alike,
  ]);

  const asyncHits = [notes, passages, annotations, said] as const;
  const looking = searching && asyncHits.some((each) => each === null || each.query !== text);
  const none = searching && !looking && nothingHolds(matched);
  const closest = useFound(none, text, core.searchClosest, 0);
  const nearest = useMemo(
    () => (closest ? closestGroup(closest.items, minds, documents, found, t, alike) : []),
    [closest, minds, documents, found, t, alike],
  );

  const groups = useMemo(
    () =>
      shortened([...matched, ...nearest], whole, t, [
        ...(isFull(notes) ? ["notes"] : []),
        ...(isFull(passages) ? ["meetingText", "documentText"] : []),
        ...(isFull(annotations) ? ["annotations"] : []),
      ]),
    [matched, nearest, whole, t, notes, passages, annotations],
  );

  const waiting = looking || (none && closest?.query !== text);
  const [pendingForText, setPendingForText] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) {
      setPendingForText(null);
      return;
    }
    const timer = setTimeout(() => setPendingForText(text), PENDING_CUES_DELAY_MS);
    return () => clearTimeout(timer);
  }, [waiting, text]);
  const showPending = waiting && pendingForText === text;
  const failed = searching
    ? (notes?.failed ?? passages?.failed ?? annotations?.failed ?? said?.failed ?? closest?.failed)
    : undefined;
  const problem = failed ? errorMessage(failed.error, t) : undefined;

  const items = groups.flatMap((group) => group.items);
  const isStale = staleFound(text, asyncHits);
  const hasStale = waiting && items.some(isStale);
  const active = activeOf(items, activeKey, isStale);
  const previewable = opensInPreview(active);
  const opensTab = previewable || (active?.kind === "object" && active.ref.kind === "canvas");

  // biome-ignore lint/correctness/useExhaustiveDependencies: the option chosen now is when to scroll, not what is read.
  useLayoutEffect(() => {
    list.current
      ?.querySelector('[role="option"][aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [active?.key]);

  const close = () => {
    const element = dialog.current;
    if (!element?.open) return;
    exit(element, {});
    element.close();
    focus.giveBack(element);
    // Now, not on the dialog's close event a task later: ⌘K pressed meanwhile opens it again.
    usePalette.getState().hide();
  };
  useBackdropClose(dialog, close);

  const choose = (item: PaletteItem, inTab = false) => {
    if (item.kind === "more") {
      setWhole((shown) => new Set([...shown, item.groupId]));
      setActiveKey(item.next);
      return;
    }
    // Closed first, so the focus is back where it was before what was chosen moves it.
    close();
    runItem(item, { inTab, context }).catch((error: unknown) =>
      useAppStore.getState().reportError(error),
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" || pressesShortcut("palette.open", event.nativeEvent)) {
      // Here rather than the dialog's cancel, which Chromium may refuse to stop a second time.
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length === 0) return;
      const down = event.key === "ArrowDown";
      const at = active ? items.indexOf(active) : down ? -1 : 0;
      const step = down ? 1 : -1;
      setActiveKey(items[(at + step + items.length) % items.length]?.key ?? null);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (active) choose(active, event.metaKey || event.ctrlKey);
    }
  };

  const optionId = (item: PaletteItem) => `${id}-${items.indexOf(item)}`;
  const option = (item: PaletteItem) => (
    <PaletteOption
      key={item.key}
      id={optionId(item)}
      item={item}
      active={item.key === active?.key}
      stale={showPending && isStale(item)}
      onPoint={() => item.key !== active?.key && setActiveKey(item.key)}
      onChoose={(inTab) => choose(item, inTab)}
    />
  );

  return (
    <dialog
      ref={dialog}
      data-testid="palette"
      aria-label={t("palette.label")}
      onKeyDown={onKeyDown}
      onClose={() => usePalette.getState().hide()}
      className="mx-auto mt-16 mb-auto open:flex max-h-[calc(100vh-96px)] w-[640px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl bg-sheet p-0 text-ink shadow-popover backdrop:bg-transparent"
    >
      <div className="relative flex h-[52px] shrink-0 items-center gap-2.5 border-b border-rule px-4">
        <SearchLineIcon className="shrink-0 text-ink-meta" />
        <input
          ref={field}
          value={query}
          data-testid="palette-search"
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={active ? optionId(active) : undefined}
          aria-label={t("palette.label")}
          placeholder={t("palette.placeholder")}
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setWhole(new Set());
            setActiveKey(null);
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-ink-meta"
        />
        <Key>esc</Key>
        {showPending && (
          <div
            aria-hidden="true"
            data-testid="palette-loading-bar"
            className="palette-loading-bar"
          />
        )}
      </div>
      <div
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label={t("palette.results")}
        aria-busy={waiting || undefined}
        data-testid="palette-results"
        className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-2"
      >
        {groups.map((group) => (
          <Group
            key={group.id}
            id={`${id}-${group.id}`}
            group={group}
            title={t(group.title ?? OWN_TITLES[group.id] ?? "palette.results")}
          >
            {group.items.map(option)}
          </Group>
        ))}
        {problem !== undefined ? (
          <p id={`${id}-status`} role="alert" className={`px-2 pt-3 ${errorTextClass}`}>
            <ProblemMark />
            {problem}
          </p>
        ) : (
          groups.length === 0 &&
          query.trim() !== "" &&
          (!waiting || showPending) && (
            <p
              id={`${id}-status`}
              role="status"
              data-testid={waiting ? "palette-searching" : "palette-empty"}
              className="px-2 pt-6 pb-4 text-center text-ui leading-5 text-ink-secondary"
            >
              {t(
                waiting
                  ? "palette.searching"
                  : actionsOnly
                    ? "palette.empty.actions"
                    : "palette.empty",
              )}
            </p>
          )
        )}
      </div>
      <div
        data-testid="palette-hints"
        className="flex h-9 shrink-0 items-center gap-3 border-t border-rule px-4 text-small whitespace-nowrap text-ink-meta"
      >
        {showPending && hasStale && !active ? (
          <span
            id={`${id}-status`}
            role="status"
            data-testid="palette-searching"
            className="min-w-0 truncate"
          >
            {t("palette.searching")}
          </span>
        ) : (
          <>
            <Hint keys="↑↓" label={t("palette.hint.move")} />
            <Hint
              keys={keysHere("Enter")}
              label={t(previewable ? "palette.hint.preview" : "palette.hint.open")}
            />
            {opensTab && (
              <Hint
                keys={keysHere("CmdOrCtrl+Enter")}
                label={t(previewable ? "palette.hint.keepTab" : "palette.hint.openTab")}
              />
            )}
          </>
        )}
        <span className="ml-auto min-w-0 truncate">{t("palette.hint.actionsOnly")}</span>
      </div>
    </dialog>
  );
}

function Group({
  id,
  group,
  title,
  children,
}: {
  id: string;
  group: PaletteGroup;
  title: string;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: options in a listbox are grouped by role, which a fieldset can't be.
    <div role="group" aria-labelledby={id} data-testid="palette-group" data-group={group.id}>
      <div id={id} className="px-2 pt-3 pb-1 text-small leading-[18px] text-ink-meta">
        {title}
      </div>
      {children}
    </div>
  );
}

function Hint({ keys, label }: { keys: string; label: string }) {
  return (
    <span>
      <span aria-hidden="true">
        <Key>{keys}</Key>{" "}
      </span>
      {label}
    </span>
  );
}
