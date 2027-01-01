import { type KeyboardEvent, useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useFindHandle, ViewerTabContext } from "../commands/handles";
import { ChevronDownLineIcon, ChevronUpLineIcon, CloseLineIcon } from "../components/icons";
import { ProblemMark } from "../components/ProblemLine";
import { focusPageFallback, useFocusReturn } from "../components/useFocusReturn";
import { useT } from "../i18n";

export function PdfFindBar({
  query,
  count,
  current,
  searching,
  focusRequest,
  tabId: tabIdProp,
  testIdPrefix = "pdf-find",
  onQueryChange,
  onStep,
  onClose,
}: {
  query: string;
  count: number;
  current: number;
  searching: boolean;
  focusRequest: number;
  tabId?: string | null;
  testIdPrefix?: string;
  onQueryChange(query: string): void;
  onStep(delta: 1 | -1): void;
  onClose(): void;
}) {
  const t = useT();
  const tabIdFromContext = useContext(ViewerTabContext);
  const tabId = tabIdProp ?? tabIdFromContext;
  const bar = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const focusBack = useFocusReturn();

  useLayoutEffect(() => {
    focusBack.remember();
  }, [focusBack]);

  const closeBar = () => {
    const element = bar.current;
    onClose();
    if (!focusBack.giveBack(element)) focusPageFallback(element);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `focusRequest` asks to focus the field.
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [focusRequest]);

  const handle = useMemo(
    () => ({
      next: () => onStep(1),
      previous: () => onStep(-1),
      contains: (element: Element | null) =>
        element !== null && (bar.current?.contains(element) ?? false),
    }),
    [onStep],
  );
  useFindHandle(tabId, handle);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.key === "Process") return;
    if (event.key === "Enter") {
      event.preventDefault();
      onStep(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeBar();
    }
  };

  const onBarKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeBar();
  };

  const hasQuery = query.trim() !== "";
  const noMatches = hasQuery && !searching && count === 0;
  const status =
    !hasQuery || searching
      ? ""
      : count > 0
        ? t("editor.find.count", { current: current + 1, total: count })
        : t("editor.find.none");

  return (
    <search
      ref={bar}
      data-testid={`${testIdPrefix}-bar`}
      aria-label={t("viewer.find.label")}
      className="find-bar pdf-find-bar"
      onKeyDown={onBarKeyDown}
    >
      <div className="find-row">
        <input
          ref={field}
          type="text"
          data-testid={`${testIdPrefix}-field`}
          aria-label={t("viewer.find.label")}
          placeholder={t("editor.find.placeholder")}
          value={query}
          spellCheck={false}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <span
          data-testid={`${testIdPrefix}-count`}
          aria-live="polite"
          className={`find-count ${noMatches ? "find-count--none" : ""}`}
        >
          {noMatches && <ProblemMark />}
          {status}
        </span>
        <button
          type="button"
          data-testid={`${testIdPrefix}-previous`}
          title={t("editor.find.previous")}
          aria-label={t("editor.find.previous")}
          disabled={!hasQuery || (!searching && count === 0)}
          onClick={() => onStep(-1)}
        >
          <ChevronUpLineIcon />
        </button>
        <button
          type="button"
          data-testid={`${testIdPrefix}-next`}
          title={t("editor.find.next")}
          aria-label={t("editor.find.next")}
          disabled={!hasQuery || (!searching && count === 0)}
          onClick={() => onStep(1)}
        >
          <ChevronDownLineIcon />
        </button>
        <button
          type="button"
          data-testid={`${testIdPrefix}-close`}
          title={t("editor.find.close")}
          aria-label={t("editor.find.close")}
          onClick={closeBar}
        >
          <CloseLineIcon />
        </button>
      </div>
    </search>
  );
}
