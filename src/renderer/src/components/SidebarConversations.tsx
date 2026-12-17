import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { NoteConversationSummary } from "../../../core/api";
import {
  conversationRows,
  drawnConversationIndices,
  endedSignOf,
  scrollTopForRow,
} from "../conversationRows";
import { core } from "../core";
import { useT } from "../i18n";
import {
  openColumnAt,
  refreshNoteConversations,
  renameNoteConversation,
  selectConversation,
  setSelectedPairingForMind,
  useNoteConversations,
} from "../noteConversations";
import { isGoing, listen as listenToNoteAsks, useNoteAsks } from "../ownAiInNote";
import { useRequests } from "../requests";
import { useAppStore } from "../store";
import { isTreeDeleteKey, TREE_ROW } from "../treeKeys";
import { useRename } from "../useRename";
import { useWindowed } from "../useWindowed";
import { InlineName } from "./InlineName";
import { MoreLineIcon } from "./icons";
import {
  clearsActions,
  rowActionButtonClass,
  rowActionsClass,
  rowButtonClass,
  rowClass,
} from "./sidebarRows";
import { menuClass, menuItemClass } from "./ui";
import { usePopoverMenu } from "./usePopoverMenu";

export interface ConversationsNav {
  handleKey(event: KeyboardEvent<HTMLElement>, container: HTMLElement): boolean;
}

function open(conversation: NoteConversationSummary, mindId: string): void {
  // The row may be named by a Note its request made: opening it shows what this conversation
  // ended with, and nothing of the asking Note's other conversations (#4603).
  if (conversation.endedIn && conversation.endedIn !== mindId) {
    void core
      .markNoteTurnsSeen({ conversationId: conversation.id })
      .catch(useAppStore.getState().reportError);
  }
  setSelectedPairingForMind(mindId, conversation.pairingId);
  selectConversation(conversation.pairingId, conversation.id);
  useAppStore.getState().openMind(mindId);
  openColumnAt(null);
}

function ConversationRow({
  conversation,
  mindId,
  name,
  index,
}: {
  conversation: NoteConversationSummary;
  mindId: string;
  name: string;
  index: number;
}) {
  const t = useT();
  const rename = useRename<HTMLButtonElement>(`sidebar-conversation:${conversation.id}`);
  const menu = usePopoverMenu({ focus: "first" });
  const liveAsk = useNoteAsks((state) => state.byConversation[conversation.id]);
  const liveState =
    liveAsk && isGoing(liveAsk) ? (liveAsk.questions.length > 0 ? "waiting" : "working") : null;
  const ended = useAppStore((state) => endedSignOf(conversation, mindId, state.layout));
  const askDelete = () => useRequests.getState().ask({ deleteNoteConversation: conversation });
  return (
    <div
      data-testid="sidebar-conversation"
      data-conversation-id={conversation.id}
      className={rowClass(false)}
    >
      {rename.renaming ? (
        <div className="flex h-full w-full min-w-0 items-center px-1">
          <InlineName
            value={conversation.title ?? name}
            label={t("sidebar.conversation.renameLabel", { name })}
            {...rename.field((next) => renameNoteConversation(conversation.id, next))}
          />
        </div>
      ) : (
        <button
          type="button"
          {...TREE_ROW}
          ref={rename.nameProps.ref}
          data-testid="sidebar-conversation-open"
          data-conversation-index={index}
          title={name}
          onClick={() => open(conversation, mindId)}
          onKeyDown={(event) => {
            rename.nameProps.onKeyDown(event);
            if (!event.defaultPrevented && isTreeDeleteKey(event)) {
              event.preventDefault();
              askDelete();
            }
          }}
          className={`${rowButtonClass} ${clearsActions.menu}`}
        >
          {liveState ? (
            <span
              data-testid="conversation-live-dot"
              data-state={liveState}
              aria-hidden="true"
              className="conversation-live-dot"
            />
          ) : (
            ended && (
              <>
                <span
                  data-testid="conversation-ended-dot"
                  data-state={ended}
                  aria-hidden="true"
                  className="conversation-ended-dot"
                />
                <span className="sr-only">{t(`sidebar.conversation.ended.${ended}`)}</span>
              </>
            )
          )}
          <span className="min-w-0 flex-1 truncate">{name}</span>
        </button>
      )}
      {!rename.renaming && (
        <div className={rowActionsClass}>
          <button
            {...menu.buttonProps}
            type="button"
            tabIndex={-1}
            data-testid="sidebar-conversation-more"
            aria-label={t("sidebar.conversation.more", { name })}
            title={t("sidebar.conversation.more", { name })}
            className={rowActionButtonClass}
          >
            <MoreLineIcon />
          </button>
          <div {...menu.menuProps} role="menu" aria-label={name} className={menuClass}>
            {menu.open && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="sidebar-conversation-rename"
                  onClick={() => {
                    menu.close();
                    rename.start();
                  }}
                  className={`${menuItemClass} pl-2`}
                >
                  {t("noteColumn.rename")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="sidebar-conversation-delete"
                  onClick={() => {
                    menu.close();
                    askDelete();
                  }}
                  className={`${menuItemClass} pl-2`}
                >
                  {t("noteColumn.deleteCommand")}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const ROW_HEIGHT = 28;

/**
 * Conversations (#4169): each Note's conversation with the User's own AI, newest first by its last
 * request, named by its Note. Pressing one opens its Note with the conversation open; its ⋯
 * renames it or deletes it, which never deletes the Note.
 */
export function SidebarConversations({ navRef }: { navRef?: RefObject<ConversationsNav | null> }) {
  const t = useT();
  const list = useNoteConversations((state) => state.list);
  const loaded = useNoteConversations((state) => state.loaded);
  const minds = useAppStore((state) => state.minds);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [pinnedIndex, setPinnedIndex] = useState<number | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const pendingFocus = useRef<number | null>(null);
  const body = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // Hears requests end, and marks a Note seen once it is in front, from launch (#4603).
    listenToNoteAsks();
    void refreshNoteConversations().catch(useAppStore.getState().reportError);
  }, []);
  const rows = conversationRows(list, minds, t("noteColumn.title"));
  const count = rows.length;
  const focusedIndex =
    focusedId !== null ? rows.findIndex((entry) => entry.conversation.id === focusedId) : -1;
  const lines = useCallback(() => count, [count]);
  const view = useWindowed(scroller, body, lines, ROW_HEIGHT, null);

  useEffect(() => {
    if (focusedId !== null && focusedIndex === -1) setFocusedId(null);
  }, [focusedId, focusedIndex]);

  const focusIndex = useCallback(
    (raw: number) => {
      if (count === 0) return;
      const index = Math.max(0, Math.min(count - 1, raw));
      if (scroller) {
        scroller.scrollTop = scrollTopForRow(
          index,
          ROW_HEIGHT,
          scroller.scrollTop,
          scroller.clientHeight,
        );
        const existing = scroller.querySelector<HTMLElement>(
          `[data-conversation-index="${index}"]`,
        );
        if (existing) {
          pendingFocus.current = null;
          existing.focus({ preventScroll: true });
          return;
        }
      }
      pendingFocus.current = index;
      setPinnedIndex(index);
    },
    [count, scroller],
  );

  useLayoutEffect(() => {
    if (pinnedIndex === null || pendingFocus.current !== pinnedIndex || !scroller) return;
    const button = scroller.querySelector<HTMLElement>(
      `[data-conversation-index="${pinnedIndex}"]`,
    );
    if (!button) return;
    pendingFocus.current = null;
    button.focus({ preventScroll: true });
  }, [pinnedIndex, scroller]);

  useEffect(() => {
    if (
      pinnedIndex !== null &&
      (pinnedIndex >= count || (pinnedIndex >= view.from && pinnedIndex < view.to))
    ) {
      setPinnedIndex(null);
    }
  }, [pinnedIndex, view.from, view.to, count]);

  useEffect(() => {
    if (!navRef) return;
    navRef.current = {
      handleKey(event, container) {
        if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
        if (count === 0) return false;
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "End") {
          return false;
        }
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (!target?.matches("[data-tree-row]")) return false;
        if (event.key === "End") {
          event.preventDefault();
          focusIndex(count - 1);
          return true;
        }
        const rawIndex = target.dataset.conversationIndex;
        if (rawIndex !== undefined) {
          const index = Number(rawIndex);
          if (event.key === "ArrowDown") {
            if (index + 1 < count) {
              event.preventDefault();
              focusIndex(index + 1);
            }
            return true;
          }
          if (index > 0) {
            event.preventDefault();
            focusIndex(index - 1);
            return true;
          }
          const priorRows = Array.from(
            container.querySelectorAll<HTMLElement>("[data-tree-row]"),
          ).filter((row) => !row.closest('[data-testid="sidebar-conversations"]'));
          const before = priorRows.at(-1);
          if (before) {
            event.preventDefault();
            before.focus();
            return true;
          }
          return false;
        }
        if (event.key === "ArrowDown") {
          const priorRows = Array.from(
            container.querySelectorAll<HTMLElement>("[data-tree-row]"),
          ).filter((row) => !row.closest('[data-testid="sidebar-conversations"]'));
          if (target === priorRows.at(-1)) {
            event.preventDefault();
            focusIndex(0);
            return true;
          }
        }
        return false;
      },
    };
    return () => {
      navRef.current = null;
    };
  }, [navRef, count, focusIndex]);

  const indices = drawnConversationIndices(view.from, view.to, count, [
    pinnedIndex,
    focusedIndex >= 0 ? focusedIndex : null,
  ]);
  return (
    <section
      data-testid="sidebar-conversations"
      aria-label={t("sidebar.conversations")}
      className="flex min-h-0 flex-1 flex-col"
    >
      <h2 className="mt-3.5 mb-1 px-2 text-small text-ink-meta">{t("sidebar.conversations")}</h2>
      <div
        ref={setScroller}
        data-testid="sidebar-conversations-scroller"
        className="thin-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto pb-3"
      >
        <ul
          ref={body}
          aria-label={t("sidebar.conversations")}
          className="relative m-0 shrink-0 list-none p-0"
          style={{ height: count * ROW_HEIGHT }}
        >
          {indices.map((index) => {
            const entry = rows[index];
            if (!entry) return null;
            const id = entry.conversation.id;
            return (
              <li
                key={id}
                aria-setsize={count}
                aria-posinset={index + 1}
                className="absolute inset-x-0"
                style={{ top: index * ROW_HEIGHT }}
                onFocus={() => setFocusedId(id)}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    setFocusedId((current) => (current === id ? null : current));
                  }
                }}
              >
                <ConversationRow
                  conversation={entry.conversation}
                  mindId={entry.mindId}
                  name={entry.name}
                  index={index}
                />
              </li>
            );
          })}
        </ul>
        {loaded && count === 0 && (
          <p data-testid="sidebar-conversations-empty" className="px-2 text-small text-ink-meta">
            {t("sidebar.conversations.empty")}
          </p>
        )}
      </div>
    </section>
  );
}
