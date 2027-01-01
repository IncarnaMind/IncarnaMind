import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { Fragment } from "react";
import { CheckLineIcon, CloseLineIcon, MoreLineIcon } from "../components/icons";
import { iconButtonClass, menuClass, menuItemClass, menuRuleClass } from "../components/ui";
import { usePopoverMenu } from "../components/usePopoverMenu";
import { useT } from "../i18n";
import { authorKey } from "../reviewPane";
import { decideInPane, itemsOf } from "./reviewActions";
import { waitingChanges } from "./theirChanges";

export function ReviewPaneMenu({
  editor,
  mindId,
  onDecided,
}: {
  editor: Editor;
  mindId: string;
  /** With nothing left waiting the menu goes, and its focus with it. */
  onDecided(): void;
}) {
  const t = useT();
  const menu = usePopoverMenu({ focus: "first", align: "end" });
  const waiting = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      waitingChanges(itemsOf(current)).map(({ id, author }) => ({ id, author })),
  });
  if (waiting.length === 0) return null;
  const authors = [...new Set(waiting.map((each) => authorKey(each.author)))];
  const decide = (ids: string[], outcome: "accept" | "reject") => {
    menu.close();
    decideInPane(editor, mindId, ids, outcome);
    onDecided();
  };
  const item = (testId: string, label: string, ids: string[], outcome: "accept" | "reject") => (
    <button
      key={testId}
      type="button"
      role="menuitem"
      data-testid={testId}
      onClick={() => decide(ids, outcome)}
      className={`${menuItemClass} pl-2`}
    >
      {outcome === "accept" ? (
        <CheckLineIcon className="shrink-0" />
      ) : (
        <CloseLineIcon className="shrink-0" />
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
  const all = waiting.map((each) => each.id);
  return (
    <>
      <button
        {...menu.buttonProps}
        type="button"
        data-testid="review-more"
        aria-label={t("review.more")}
        title={t("review.more")}
        className={iconButtonClass}
      >
        <MoreLineIcon />
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t("review.more")}
        data-testid="review-more-menu"
        className={menuClass}
      >
        {menu.open && (
          <>
            {item("review-accept-all", t("proposal.acceptAll"), all, "accept")}
            {item("review-reject-all", t("proposal.rejectAll"), all, "reject")}
            {authors.length > 1 &&
              authors.map((key) => {
                const name = key === "" ? t("proposal.unknownAuthor") : key;
                const ids = waiting
                  .filter((each) => authorKey(each.author) === key)
                  .map((each) => each.id);
                return (
                  <Fragment key={key}>
                    <div className={menuRuleClass} />
                    {item(
                      "review-accept-author",
                      t("review.acceptAuthor", { person: name }),
                      ids,
                      "accept",
                    )}
                    {item(
                      "review-reject-author",
                      t("review.rejectAuthor", { person: name }),
                      ids,
                      "reject",
                    )}
                  </Fragment>
                );
              })}
          </>
        )}
      </div>
    </>
  );
}
