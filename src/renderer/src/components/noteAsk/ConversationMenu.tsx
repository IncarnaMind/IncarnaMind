import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../../i18n";
import {
  consumeNoteHistoryRequest,
  moveConversation,
  noteConversationTitle,
  setColumnOpen,
  startNewConversation,
  useNoteColumns,
  useNoteConversations,
} from "../../noteConversations";
import { focusNoteAsk, isGoing, useNoteAsks } from "../../ownAiInNote";
import {
  ChevronDownLineIcon,
  CloseLineIcon,
  DockBottomLineIcon,
  DockRightLineIcon,
  HistoryLineIcon,
  type Icon,
  PlusLineIcon,
} from "../icons";
import { MenuItemParts } from "../MenuItemParts";
import { menuClass, menuItemClass, menuRuleClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";
import { NoteHistoryPopover } from "./NoteHistoryPopover";

/**
 * The conversation's top row (#3765, #3731): at the left, the conversation's name (first request
 * or user-renamed title, or "New conversation" before its first turn), whose menu starts a new
 * conversation, moves it between the window's column and the Note's foot where both can stand, and
 * hides it; at the right end, a plus button that starts a new conversation as the menu's row does
 * and a clock button that opens the History popover (#3939). Each item gives the keyboard back to
 * the input, where it was before the menu took it.
 */
export function ConversationMenu({
  mindId,
  pairingId,
  conversationId,
  place,
  canMove,
  onHide,
  onPopoverOpenChange,
}: {
  mindId: string;
  pairingId: string;
  conversationId: string | null;
  place: "column" | "upward";
  /** The move to the column, upward: only while the column fits beside the groups. */
  canMove: boolean;
  onHide(): void;
  onPopoverOpenChange?(open: boolean): void;
}) {
  const t = useT();
  const menu = usePopoverMenu({ focus: "first" });
  const historyButton = useRef<HTMLButtonElement>(null);
  const [historyOpen, setHistoryOpen] = useState<false | "pointer" | "keyboard">(false);
  const popoverOpen = menu.open || historyOpen !== false;
  useLayoutEffect(() => {
    onPopoverOpenChange?.(popoverOpen);
  }, [popoverOpen, onPopoverOpenChange]);
  useLayoutEffect(() => () => onPopoverOpenChange?.(false), [onPopoverOpenChange]);
  const historyRequested = useNoteColumns((state) => state.historyOpenRequested);
  useEffect(() => {
    if (!historyRequested) return;
    consumeNoteHistoryRequest();
    setHistoryOpen("keyboard");
  }, [historyRequested]);

  const summary = useNoteConversations((state) =>
    conversationId ? state.list.find((each) => each.id === conversationId) : undefined,
  );
  const ask = useNoteAsks((state) =>
    conversationId !== null
      ? state.byConversation[conversationId]
      : ((pairingId ? state.pendingByPairing[pairingId] : undefined) ??
        state.pendingByPairing[mindId]),
  );
  // Disable "+" on the Note whose own conversation is running; from any other Note it stays
  // enabled so the User can start an independent conversation there (#4226).
  const thisNoteRunning = useNoteAsks((state) => {
    for (const entry of Object.values(state.byConversation)) {
      if (entry.mindId === mindId && isGoing(entry)) return true;
    }
    const pending =
      (pairingId ? state.pendingByPairing[pairingId] : undefined) ?? state.pendingByPairing[mindId];
    return pending !== undefined && pending.mindId === mindId && isGoing(pending);
  });
  const working = isGoing(ask);
  const liveTitle = working ? ask?.asked.words.trim() : "";
  const title = summary
    ? noteConversationTitle(summary, t("noteColumn.title"))
    : liveTitle
      ? liveTitle
      : conversationId === null
        ? t("noteColumn.new")
        : t("noteColumn.title");
  const whyNotNew = thisNoteRunning
    ? t("noteColumn.newBusy")
    : conversationId === null || !pairingId
      ? t("noteColumn.newEmpty")
      : null;
  const back = () => requestAnimationFrame(() => focusNoteAsk(mindId));
  const item = (testId: string, icon: Icon, label: string, run: () => void, disabled = false) => (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      disabled={disabled}
      onClick={() => {
        menu.close();
        run();
        back();
      }}
      className={`${menuItemClass} pl-2`}
    >
      <MenuItemParts icon={icon} label={label} />
    </button>
  );
  return (
    <>
      <button
        {...menu.buttonProps}
        type="button"
        data-testid="conversation-name"
        aria-label={`${title} — ${t("noteColumn.title")}`}
        title={title}
        className="note-conversation-name"
      >
        <span className="truncate">{title}</span>
        <ChevronDownLineIcon className="shrink-0" aria-hidden="true" />
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t("noteColumn.title")}
        data-testid="conversation-menu"
        className={menuClass}
      >
        {menu.open && (
          <>
            {item(
              "conversation-new",
              PlusLineIcon,
              t("noteColumn.new"),
              () => {
                if (pairingId) startNewConversation(pairingId, mindId);
              },
              !pairingId || thisNoteRunning,
            )}
            <div className={menuRuleClass} />
            {place === "column" &&
              item("conversation-move-down", DockBottomLineIcon, t("noteColumn.moveDown"), () =>
                moveConversation("upward"),
              )}
            {place === "upward" &&
              canMove &&
              item("conversation-move-left", DockRightLineIcon, t("noteColumn.moveLeft"), () =>
                moveConversation("column"),
              )}
            {item(
              place === "column" ? "note-column-close" : "note-ask-fold",
              CloseLineIcon,
              t("noteColumn.close"),
              () => (place === "column" ? setColumnOpen(false) : onHide()),
            )}
          </>
        )}
      </div>
      <button
        type="button"
        data-testid="conversation-new-button"
        aria-label={t("noteColumn.new")}
        // Not `disabled`: a disabled button shows no tooltip, and the tooltip is its reason.
        aria-disabled={whyNotNew !== null || undefined}
        title={whyNotNew ?? t("noteColumn.new")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (whyNotNew !== null) return;
          startNewConversation(pairingId, mindId);
          back();
        }}
        className="note-column-icon note-conversation-new-button"
      >
        <PlusLineIcon />
      </button>
      <button
        ref={historyButton}
        type="button"
        data-testid="conversation-history-button"
        aria-expanded={historyOpen !== false}
        aria-haspopup="dialog"
        aria-label={t("noteColumn.history")}
        title={t("noteColumn.history")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) =>
          setHistoryOpen((was) => (was ? false : event.detail === 0 ? "keyboard" : "pointer"))
        }
        className="note-column-icon"
      >
        <HistoryLineIcon />
      </button>
      {historyOpen !== false && historyButton.current && (
        <NoteHistoryPopover
          anchor={historyButton.current}
          mindId={mindId}
          pairingId={pairingId}
          activeId={conversationId}
          place={place}
          openedBy={historyOpen}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </>
  );
}
