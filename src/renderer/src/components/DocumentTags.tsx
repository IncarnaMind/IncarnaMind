import { type ReactNode, useEffect } from "react";
import type { Document, Tag } from "../../../core/api";
import { organizeHeld, organizesNewDocuments } from "../../../shared/libraryModels";
import { useT } from "../i18n";
import { openReview, refreshReview, tagDocuments, useOrganizeReview } from "../organizeReview";
import { useAppStore } from "../store";
import { taggingProblem } from "../taggingProblem";
import { placeOf, resumeTagging } from "../taggingStop";
import { TagLineIcon } from "./icons";
import { pickerLabel, TagPicker, tagPopoverClass, useTagPopover } from "./TagPicker";

/**
 * A Document's Tags button and the Tag picker it opens (see `TagPicker`):
 * the sidebar's row offers it when pointed at. Under the picker, "Re-tag
 * automatically" (or Organize) and "Manage Tags…".
 */
export function DocumentTagMenu({
  item,
  buttonClassName,
  tabIndex,
  children,
}: {
  item: Document;
  buttonClassName: string;
  tabIndex?: number;
  children?: ReactNode;
}) {
  const t = useT();
  const popover = useTagPopover();
  const label = pickerLabel(t, [item]);
  return (
    <>
      <button
        {...popover.buttonProps}
        type="button"
        data-testid="document-tags-menu"
        aria-label={label}
        title={label}
        tabIndex={tabIndex}
        className={buttonClassName}
      >
        {children ?? <TagLineIcon />}
      </button>
      <div
        {...popover.popoverProps}
        role="dialog"
        aria-label={label}
        data-testid="document-tags-popover"
        className={tagPopoverClass}
      >
        {/* Only while open: every Document has this popover, and Tag names in each would read as its own text. */}
        {popover.open && (
          <TagPicker
            documentIds={[item.id]}
            label={label}
            onReposition={popover.reposition}
            footer={<DocumentTagFooter item={item} close={popover.close} />}
          />
        )}
      </div>
    </>
  );
}

type NoTagsWhy = "stopped" | "waiting" | "noTags" | "noFit";

const whyKeys = {
  stopped: "status.taggingStopped",
  waiting: "tags.state.waiting",
  noTags: "tags.state.noTags",
  noFit: "tags.state.noFit",
} as const;

/** `waiting`: Tags proposed for it wait in the Review (#2339). */
function whyNoTags(item: Document, tags: readonly Tag[], waiting: boolean): NoTagsWhy | null {
  if (item.status !== "ready") return null;
  if (item.tagging === "stopped") return "stopped";
  if (item.tags.length > 0) return null;
  if (waiting) return "waiting";
  if (item.tagging !== "tagged" && item.tagging !== "no-tags") return null;
  if (tags.length === 0) return "noTags";
  // Tagged before any Tag existed (before "no-tags" was kept), it was never checked against one.
  const firstTag = tags.reduce(
    (first, tag) => (tag.createdAt < first ? tag.createdAt : first),
    "~",
  );
  return item.tagging === "tagged" && item.updatedAt >= firstTag ? "noFit" : null;
}

const footerButton =
  "h-7 shrink-0 rounded-md px-2 text-small text-ink-secondary hover:bg-hover hover:text-ink";

/**
 * Under a Document's Tag picker: why it has no Tags (Tagging stopped, Tags
 * waiting in the Review, no Tag fits, no Tags yet), where automatic tagging is (waiting, working, failed)
 * for those Organize doesn't hold, "Re-tag automatically" (Organize for those
 * it holds) and "Manage Tags…".
 */
export function DocumentTagFooter({ item, close }: { item: Document; close(): void }) {
  const t = useT();
  const library = useAppStore((state) => state.library);
  const tags = useAppStore((state) => state.tags);
  const review = useOrganizeReview((state) => state.review);
  // Frozen, Suggestions are kept but nothing opens them, and a Re-tag only adds to them (#4649).
  const frozen = library === null || library.organizeFrozen === true;
  useEffect(() => {
    if (review === null && !frozen)
      void refreshReview().catch((error: unknown) => useAppStore.getState().reportError(error));
  }, [review, frozen]);
  const waiting =
    !frozen &&
    (review?.items.some((each) => each.documentId === item.id && each.tags.length > 0) ?? false);
  const why = whyNoTags(item, tags, waiting);
  const held = organizeHeld(library).has(item.id);
  const taggingLine =
    item.status !== "ready" || held
      ? null
      : item.tagging === "pending"
        ? t("tags.state.pending")
        : item.tagging === "tagging"
          ? t("tags.state.tagging")
          : item.tagging === "failed"
            ? t("tags.state.failed")
            : null;
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {why && (
        <div
          data-testid="document-tagging-why"
          data-why={why}
          className="flex min-h-7 min-w-0 items-center gap-1.5 px-1 text-small text-ink-meta"
        >
          {why !== "noFit" && (
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-attention" />
          )}
          <span className="min-w-0 truncate">{t(whyKeys[why])}</span>
          {why === "stopped" && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                data-testid="document-tagging-resume"
                onClick={() => {
                  close();
                  void resumeTagging([placeOf(library, item.id)]).catch((error: unknown) =>
                    useAppStore.getState().reportError(error),
                  );
                }}
                className={footerButton}
              >
                {t("tagging.resume")}
              </button>
            </>
          )}
          {why === "waiting" && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                data-testid="document-tagging-review"
                onClick={() => {
                  close();
                  openReview();
                }}
                className={footerButton}
              >
                {t("library.review")}
              </button>
            </>
          )}
          {why === "noTags" && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                data-testid="document-tagging-add-tag"
                onClick={() => {
                  close();
                  useAppStore.getState().openTagsDialog();
                }}
                className={footerButton}
              >
                {t("tags.state.addTag")}
              </button>
            </>
          )}
        </div>
      )}
      <div className="flex min-h-8 min-w-0 items-center">
        {taggingLine && (
          <span
            data-testid="document-tagging"
            title={item.taggingError ? taggingProblem(item.taggingError, t) : undefined}
            className="flex max-w-28 items-center gap-1.5 px-1 text-small text-ink-meta"
          >
            {item.tagging === "failed" && (
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-attention" />
            )}
            <span className="truncate">{taggingLine}</span>
          </span>
        )}
        {item.status === "ready" && !frozen && (
          <button
            type="button"
            data-testid="retag-document"
            onClick={() => {
              close();
              // Organize re-sorts a Document it holds; any other is re-tagged into the Review (#2339).
              if (held && organizesNewDocuments(library))
                void useAppStore.getState().retagDocuments([item.id]);
              else
                void tagDocuments([item.id]).catch((error: unknown) =>
                  useAppStore.getState().reportError(error),
                );
            }}
            className={footerButton}
          >
            {t(held && organizesNewDocuments(library) ? "library.classify" : "tags.menu.retag")}
          </button>
        )}
        <button
          type="button"
          data-testid="open-tags-dialog"
          onClick={() => {
            close();
            useAppStore.getState().openTagsDialog();
          }}
          className={footerButton}
        >
          {t("tags.menu.manage")}
        </button>
      </div>
    </div>
  );
}
