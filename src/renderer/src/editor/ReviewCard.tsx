import { isMacOS } from "@tiptap/core";
import type { RedlineChangeCheck } from "../../../shared/redline";
import { keysHere } from "../commands/keymap";
import { CheckLineIcon, CloseLineIcon } from "../components/icons";
import { buttonStyle } from "../components/ui";
import { useLanguage, useT } from "../i18n";
import { RedlineCardWhy, RedlineVerdictGlyph } from "./RedlineCheckBar";
import { type ChangeItem, type ExcerptPart, initialsOf, madeByLine } from "./theirChanges";
import { withKeys } from "./withShortcut";

export type ShownReviewItem = Omit<ChangeItem, "from" | "to">;

export const ACCEPT_KEYS = "CmdOrCtrl+Enter";
export const REJECT_KEYS = "CmdOrCtrl+Backspace";

function Excerpt({ parts, testId }: { parts: readonly ExcerptPart[]; testId: string }) {
  return (
    <span data-testid={testId} className="review-card-excerpt">
      {parts.map((part, index) =>
        part.kind === "insert" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one excerpt, in order.
          <ins key={index}>{part.text}</ins>
        ) : part.kind === "delete" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one excerpt, in order.
          <del key={index}>{part.text}</del>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one excerpt, in order.
          <span key={index}>{part.text}</span>
        ),
      )}
    </span>
  );
}

const spoken = (parts: readonly ExcerptPart[], kind: ExcerptPart["kind"]) =>
  parts
    .filter((part) => part.kind === kind)
    .map((part) => part.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

export function ReviewCard({
  item,
  check,
  hideAuthor,
  selected,
  tabbable,
  onSelect,
  onDecide,
}: {
  item: ShownReviewItem;
  check: RedlineChangeCheck | null;
  hideAuthor: boolean;
  selected: boolean;
  tabbable: boolean;
  onSelect(): void;
  onDecide(outcome: "accept" | "reject"): void;
}) {
  const t = useT();
  const language = useLanguage();
  const made = madeByLine(item, t, language);
  const removed = spoken(item.excerpt, "delete");
  const added = spoken(item.excerpt, "insert");
  const wordless =
    removed === "" && added === ""
      ? t(
          item.excerpt.some((part) => part.kind === "delete")
            ? "wordAtom.kind.deletion"
            : "wordAtom.kind.insertion",
        )
      : null;
  const what = wordless
    ? wordless
    : removed && added
      ? t("proposal.announce.replace", { removed, added })
      : added
        ? t("proposal.announce.add", { added })
        : t("proposal.announce.remove", { removed });
  const status =
    item.state === "accepted"
      ? t("review.accepted")
      : item.state === "rejected"
        ? t("review.rejected")
        : item.state === "kept"
          ? t("review.kept")
          : item.outOfDate
            ? t("proposal.outOfDate")
            : null;
  return (
    <li
      data-testid="review-change"
      data-state={item.state}
      className="review-card"
      data-selected={selected || undefined}
    >
      <button
        type="button"
        data-review-id={item.id}
        tabIndex={tabbable ? 0 : -1}
        aria-current={selected || undefined}
        aria-label={[hideAuthor ? null : made, item.clause, what, status]
          .filter(Boolean)
          .join(t("review.separator"))}
        title={hideAuthor ? undefined : made}
        onClick={onSelect}
        className="review-card-main"
      >
        {!hideAuthor && (
          <span className="review-card-initials" aria-hidden="true">
            {initialsOf(item.author)}
          </span>
        )}
        <span className="review-card-body">
          <span className="review-card-head">
            {item.clause && (
              <b data-testid="review-clause" className="review-card-clause">
                {item.clause}
              </b>
            )}
            {status ? (
              <span
                data-testid="review-status"
                title={item.state === "kept" ? t("review.kept.why") : undefined}
                className="review-card-status"
              >
                {item.state === "accepted" && <CheckLineIcon />}
                {item.state === "rejected" && <CloseLineIcon />}
                {status}
              </span>
            ) : (
              check && (
                <span className="review-card-status">
                  <RedlineVerdictGlyph check={check} />
                </span>
              )
            )}
          </span>
          {wordless ? (
            <span data-testid="review-excerpt" className="review-card-excerpt review-card-what">
              {wordless}
            </span>
          ) : (
            <Excerpt parts={item.excerpt} testId="review-excerpt" />
          )}
        </span>
      </button>
      {selected && check && <RedlineCardWhy check={check} />}
      {selected && item.state === "waiting" && (
        <div className="review-card-actions">
          <button
            type="button"
            data-testid="review-accept"
            aria-disabled={item.outOfDate || undefined}
            aria-keyshortcuts={isMacOS() ? "Meta+Enter" : "Control+Enter"}
            title={
              item.outOfDate
                ? t("proposal.cantAccept.theirs")
                : withKeys(t, t("proposal.accept"), keysHere(ACCEPT_KEYS))
            }
            onClick={(event) => {
              if (event.detail <= 1 && !item.outOfDate) onDecide("accept");
            }}
            className={`${buttonStyle("secondary", "sm")} aria-disabled:cursor-default aria-disabled:opacity-50`}
          >
            <CheckLineIcon />
            {t("proposal.accept")}
          </button>
          <button
            type="button"
            data-testid="review-reject"
            aria-keyshortcuts={isMacOS() ? "Meta+Backspace" : "Control+Backspace"}
            title={withKeys(t, t("proposal.reject"), keysHere(REJECT_KEYS))}
            onClick={(event) => {
              if (event.detail <= 1) onDecide("reject");
            }}
            className={buttonStyle("secondary", "sm")}
          >
            <CloseLineIcon />
            {t("proposal.reject")}
          </button>
        </div>
      )}
    </li>
  );
}
