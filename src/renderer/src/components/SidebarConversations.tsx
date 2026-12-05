import { useEffect, useRef } from "react";
import type { NoteConversationSummary } from "../../../core/api";
import { conversationRows } from "../conversationRows";
import { useT } from "../i18n";
import {
  openColumnAt,
  refreshNoteConversations,
  renameNoteConversation,
  selectConversation,
  setSelectedPairingForMind,
  useNoteConversations,
} from "../noteConversations";
import { useRequests } from "../requests";
import { useAppStore } from "../store";
import { isTreeDeleteKey, TREE_ROW } from "../treeKeys";
import { useRename } from "../useRename";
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

function open(conversation: NoteConversationSummary, mindId: string): void {
  setSelectedPairingForMind(mindId, conversation.pairingId);
  selectConversation(conversation.pairingId, conversation.id);
  useAppStore.getState().openMind(mindId);
  openColumnAt(null);
}

function ConversationRow({
  conversation,
  mindId,
  name,
}: {
  conversation: NoteConversationSummary;
  mindId: string;
  name: string;
}) {
  const t = useT();
  const rename = useRename<HTMLButtonElement>(`sidebar-conversation:${conversation.id}`);
  const menu = usePopoverMenu({ focus: "first" });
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

/**
 * Conversations (#4169): each Note's conversation with the User's own AI, newest first by its last
 * request, named by its Note. Pressing one opens its Note with the conversation open; its ⋯
 * renames it or deletes it, which never deletes the Note.
 */
export function SidebarConversations() {
  const t = useT();
  const list = useNoteConversations((state) => state.list);
  const loaded = useNoteConversations((state) => state.loaded);
  const minds = useAppStore((state) => state.minds);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void refreshNoteConversations().catch(useAppStore.getState().reportError);
  }, []);
  const rows = conversationRows(list, minds, t("noteColumn.title"));
  return (
    <section
      data-testid="sidebar-conversations"
      aria-label={t("sidebar.conversations")}
      className="flex min-h-0 flex-1 flex-col"
    >
      <h2 className="mt-3.5 mb-1 px-2 text-small text-ink-meta">{t("sidebar.conversations")}</h2>
      <div
        ref={scroller}
        className="thin-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto pb-3"
      >
        {rows.map(({ conversation, mindId, name }) => (
          <ConversationRow
            key={conversation.id}
            conversation={conversation}
            mindId={mindId}
            name={name}
          />
        ))}
        {loaded && rows.length === 0 && (
          <p data-testid="sidebar-conversations-empty" className="px-2 text-small text-ink-meta">
            {t("sidebar.conversations.empty")}
          </p>
        )}
      </div>
    </section>
  );
}
