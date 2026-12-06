// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import { type RefObject, useEffect } from "react";
import { useT } from "../../i18n";
import { typesText } from "../../undo";
import { CloseLineIcon, SearchLineIcon } from "../icons";

export function ArtifactListSearchField({
  inputRef,
  query,
  onQueryChange,
  onClear,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (query: string) => void;
  onClear: () => void;
}) {
  const t = useT();
  const hasText = query !== "";

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.defaultPrevented || typesText(event.target) || !inputRef.current) return;
      if (document.querySelector("dialog[open], :popover-open")) return;
      event.preventDefault();
      inputRef.current.focus();
      inputRef.current.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inputRef]);

  return (
    <label
      title={t("library.search.hint")}
      className="relative flex h-8 w-full max-w-64 min-w-0 cursor-text items-center gap-2 rounded-md border border-rule-strong bg-sheet px-2.5 focus-within:border-accent"
    >
      <SearchLineIcon className="shrink-0 text-ink-meta" />
      <input
        ref={inputRef}
        type="search"
        data-testid="artifacts-search"
        value={query}
        aria-label={t("artifacts.search.label")}
        placeholder={t("artifacts.search.placeholder")}
        data-escape-clears-value={hasText ? "true" : undefined}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || !hasText) return;
          event.preventDefault();
          event.stopPropagation();
          onClear();
        }}
        className="min-w-0 flex-1 bg-transparent text-ui text-ink outline-0 placeholder:text-ink-placeholder [&::-webkit-search-cancel-button]:hidden"
      />
      {hasText ? (
        <button
          type="button"
          data-testid="artifacts-search-clear"
          aria-label={t("artifacts.search.clear")}
          title={t("artifacts.search.clear")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onClear();
            inputRef.current?.focus();
          }}
          className="-mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-ink-meta hover:bg-hover hover:text-ink"
        >
          <CloseLineIcon />
        </button>
      ) : (
        <kbd className="shrink-0 rounded-sm bg-chip px-1.5 font-sans text-small leading-4 text-ink-meta @max-[34rem]/artifacts-list:hidden">
          /
        </kbd>
      )}
    </label>
  );
}
