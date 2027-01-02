import { memo, useLayoutEffect, useRef, useState } from "react";
import type { AllItem } from "../../allItems";
import { useDayAmongAlike, useFolderAmongAlike } from "../../documentPlaces";
import { useLanguage, useT } from "../../i18n";
import { onMiddleClick } from "../../middleClick";
import { openItem } from "../../openItem";
import { NotCitedLabel, YourNoteLabel } from "../DocumentLabels";
import { InlineName } from "../InlineName";
import { ObjectMenu } from "../ObjectMenu";
import { draggedRowClass } from "../sidebarRows";
import { AllCiteAs } from "./AllCiteAs";
import {
  AllKindMark,
  CheckChip,
  DocumentState,
  documentHasStatus,
  RecordingDot,
  useIsRecording,
  useItemDocument,
} from "./AllParts";
import { AllPreview } from "./AllPreview";
import type { CardMetaLayout, CheckWords } from "./itemWords";
import { fitCardMeta, metaParts, renameLabel } from "./itemWords";
import { useAllRow } from "./useAllRow";

export interface ItemShown {
  item: AllItem;
  check: CheckWords | null;
  /** When it was last opened here, else changed (ISO 8601). */
  at: string;
  now: Date;
  snippet: string | undefined;
}

const META_GAP = 8;

/** Picks full, no-time, or two-line chip layout from the card's actual width so kind and maker are never cut (#4169). */
function useCardMetaFit(textKey: string, allowWrap: boolean) {
  const boxRef = useRef<HTMLDivElement>(null);
  const identityRef = useRef<HTMLSpanElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const badgeRef = useRef<HTMLSpanElement>(null);
  const measured = useRef<{ key: string; identity: number; time: number; badge: number } | null>(
    null,
  );
  const [state, setState] = useState<{ key: string; mode: CardMetaLayout }>({
    key: "",
    mode: "full",
  });
  const measuring = state.key !== textKey || measured.current?.key !== textKey;
  const mode: CardMetaLayout = measuring ? "full" : state.mode;

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const apply = (available: number) => {
      const m = measured.current;
      if (!m || m.key !== textKey) return;
      const next = fitCardMeta({
        available,
        identity: m.identity,
        time: m.time,
        badge: m.badge,
        gap: META_GAP,
        allowWrap,
      });
      setState((prev) =>
        prev.key === textKey && prev.mode === next ? prev : { key: textKey, mode: next },
      );
    };
    const identity = identityRef.current?.getBoundingClientRect().width ?? 0;
    const time = timeRef.current?.getBoundingClientRect().width ?? 0;
    const badge = badgeRef.current?.getBoundingClientRect().width ?? 0;
    measured.current = { key: textKey, identity, time, badge };
    apply(box.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => apply(box.clientWidth));
    observer.observe(box);
    return () => observer.disconnect();
  }, [textKey, allowWrap]);

  return { boxRef, identityRef, timeRef, badgeRef, mode, measuring };
}

/** One item of the grid: its preview, its name, and its kind, maker, time and Check state. */
export const AllCard = memo(function AllCard({
  item,
  check,
  at,
  now,
  snippet,
  scroller = null,
}: ItemShown & { scroller?: HTMLElement | null }) {
  const t = useT();
  const language = useLanguage();
  const card = useRef<HTMLDivElement>(null);
  const row = useAllRow(item, () => card.current);
  const document = useItemDocument(item);
  const recording = useIsRecording(item);
  const name = item.name || t("mind.untitled");
  const folder = useFolderAmongAlike(document?.id ?? null);
  const gotAt = useDayAmongAlike(document);
  const { identity, time } = metaParts(item, at, now, language, t, folder, gotAt);
  const hasBadge = check !== null || documentHasStatus(document) || recording;
  // While its scanned pages are read, the status has the line to itself: the kind and the date
  // come back once they are, and the Info panel has them meanwhile (#3289).
  const reading = document?.stillReading !== undefined;
  const textKey = [
    language,
    identity,
    time,
    document?.notCited ? "nc" : "",
    document?.yourNote ? "yn" : "",
    check?.text ?? "",
    document?.status ?? "",
    document?.fileStatus ?? "",
    document?.progress ?? "",
    recording ? "rec" : "",
    reading ? "reading" : "",
  ].join("|");
  const fit = useCardMetaFit(textKey, check !== null);
  const showTime = fit.mode === "full" && time.length > 0;
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a cell of a grid that selects as a list does, not a table cell. */}
      {/* biome-ignore lint/a11y/useFocusableInteractive: its button takes the focus. */}
      <div
        ref={card}
        role="gridcell"
        data-testid="all-card"
        data-item={item.key}
        data-kind={item.kind}
        data-status={item.status ?? undefined}
        data-dragging={row.dragged || undefined}
        data-example={row.example || undefined}
        {...row.select.rowProps}
        {...(row.rename.renaming ? {} : row.peek)}
        {...(row.rename.renaming ? {} : row.objectMenu.rowProps)}
        {...(row.rename.renaming ? {} : row.dragSource)}
        className={`group relative flex h-[224px] min-w-0 flex-col overflow-hidden rounded-xl border ${
          row.select.selected
            ? "border-accent bg-accent-wash"
            : "border-rule bg-sheet hover:border-rule-strong"
        } ${row.dragged ? draggedRowClass : ""}`}
      >
        <AllPreview item={item} snippet={snippet} scroller={scroller} />
        <div className="flex min-w-0 shrink-0 flex-col px-3.5 pt-2.5 pb-3">
          <div className="flex min-w-0 items-start gap-2">
            <AllKindMark kind={item.kind} size="card" />
            <div className="h-[40px] min-w-0 flex-1">
              {row.rename.renaming ? (
                <InlineName
                  value={item.name}
                  label={renameLabel(item, name, t)}
                  testId="all-rename"
                  {...row.rename.field(row.commitName)}
                />
              ) : (
                <button
                  type="button"
                  ref={row.rename.nameProps.ref}
                  data-row-main
                  data-all-open
                  data-testid="all-open"
                  title={name}
                  onClick={row.select.onClick}
                  {...onMiddleClick(() => openItem(item.ref))}
                  onKeyDown={row.rename.nameProps.onKeyDown}
                  className="line-clamp-2 w-full min-w-0 rounded-sm text-left text-ui leading-[20px] font-medium text-ink after:absolute after:inset-0 after:content-['']"
                >
                  {name}
                </button>
              )}
            </div>
          </div>
          <div
            ref={fit.boxRef}
            data-meta-layout={fit.mode}
            className={`mt-1 ml-[30px] text-small text-ink-meta ${
              fit.mode === "wrap"
                ? "flex flex-col items-start gap-1"
                : "flex min-w-0 items-center justify-between gap-2"
            }`}
          >
            {!reading && (
              <span
                data-testid="all-meta"
                className={`leading-[18px] ${
                  fit.measuring ? "shrink-0 whitespace-nowrap" : "min-w-0 truncate"
                }`}
              >
                <span ref={fit.identityRef} className="whitespace-nowrap">
                  {identity}
                  {document?.notCited && (
                    <>
                      {" · "}
                      <NotCitedLabel item={document} />
                    </>
                  )}
                  {document?.yourNote && (
                    <>
                      {" · "}
                      <YourNoteLabel item={document} />
                    </>
                  )}
                </span>
                {showTime && (
                  <span ref={fit.timeRef} className="whitespace-nowrap">
                    {` · ${time}`}
                  </span>
                )}
              </span>
            )}
            {hasBadge && (
              <span ref={fit.badgeRef} className="flex shrink-0 items-center gap-1.5">
                <CheckChip check={check} />
                <DocumentState item={item} />
                <RecordingDot item={item} />
              </span>
            )}
          </div>
        </div>
        {!row.rename.renaming && (
          <div className="absolute top-2 right-2 z-10 rounded-md border border-rule bg-sheet opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 has-[[aria-expanded=true]]:opacity-100">
            <ObjectMenu
              target={row.object}
              label={t("all.more", { name })}
              tabIndex={-1}
              here={row.here}
            />
          </div>
        )}
      </div>
      {row.citing && item.ref.kind === "document" && (
        <AllCiteAs documentId={item.ref.id} anchor={card.current} onClose={row.closeCiting} />
      )}
    </>
  );
});
