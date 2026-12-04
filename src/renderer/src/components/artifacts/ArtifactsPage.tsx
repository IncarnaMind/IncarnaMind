// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { AiOutput } from "../../../../core/api";
import { core } from "../../core";
import { useLanguage, useT } from "../../i18n";
import { formatCount } from "../../linkedFolders";
import { useAppStore } from "../../store";
import { ProblemLine } from "../ProblemLine";
import { ArtifactCollection } from "./ArtifactCollection";
import { ArtifactDetailDrawer } from "./ArtifactDetailDrawer";

function focusIfDropped(
  filterButtonRef: React.RefObject<HTMLButtonElement | null>,
  pageId: string,
) {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const filterButton = filterButtonRef.current;
    const target = filterButton?.isConnected ? filterButton : document.getElementById(pageId);
    target?.focus({ preventScroll: true });
  });
}

export function ArtifactsPage() {
  const t = useT();
  const language = useLanguage();
  const report = useAppStore((state) => state.reportError);
  const [items, setItems] = useState<readonly AiOutput[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const pageId = useId();

  const restoreFocus = useCallback(() => focusIfDropped(filterButtonRef, pageId), [pageId]);

  const load = useCallback(async () => {
    try {
      const next = await core.listAiOutputs();
      setItems(next);
      setFailed(false);
      setLoaded(true);
    } catch (error) {
      setFailed(true);
      report(error);
    }
  }, [report]);

  useEffect(() => {
    void load();
    const refresh = () => {
      void load();
    };
    const unsub = [
      core.on("aiOutputs.changed", refresh),
      core.on("canvases.changed", refresh),
      core.on("minds.changed", refresh),
      core.on("agents.noteConversationsChanged", refresh),
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") refresh();
      }),
      core.on("document.status", refresh),
      core.on("documents.renamed", refresh),
      core.on("documents.removed", refresh),
    ];
    return () => {
      for (const stop of unsub) stop();
    };
  }, [load]);

  const selectedItem =
    selectedId === null ? null : (items.find((each) => each.id === selectedId) ?? null);
  if (selectedId !== null && selectedItem === null && loaded) {
    setSelectedId(null);
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (target.dataset.escapeClearsValue === "true") return;
        if (
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          target.isContentEditable
        ) {
          event.preventDefault();
          target.blur();
          return;
        }
      }
      if (selectedId !== null) {
        event.preventDefault();
        setSelectedId(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedId]);

  return (
    <main
      id={pageId}
      tabIndex={-1}
      data-testid="artifacts-page"
      className="@container/artifacts-page relative flex min-h-0 min-w-0 flex-1 flex-col bg-sheet outline-none"
    >
      <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-rule px-6 @max-[48rem]/artifacts-page:px-4">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1
            data-testid="artifacts-heading"
            className="truncate font-sans text-heading font-semibold text-ink"
          >
            {t("artifacts.title")}
          </h1>
          {loaded && !failed && items.length > 0 && (
            <span
              data-testid="artifacts-count"
              className="shrink-0 text-ui tabular-nums text-ink-meta"
            >
              {formatCount(items.length, language)}
            </span>
          )}
        </div>
      </header>

      {failed && (
        <div className="shrink-0 border-b border-rule px-6 py-2 @max-[48rem]/artifacts-page:px-4">
          <ProblemLine
            testId="artifacts-load-error"
            action={{ label: t("artifacts.retry"), onClick: () => void load() }}
          >
            {t("artifacts.loadFailed")}
          </ProblemLine>
        </div>
      )}

      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!loaded ? (
            <div className="min-h-0 flex-1" />
          ) : items.length === 0 ? (
            <div
              data-testid="artifacts-empty"
              className="flex min-h-0 flex-1 items-center justify-center px-6 py-12 text-center"
            >
              <p className="text-ui text-ink-meta">{t("artifacts.empty")}</p>
            </div>
          ) : (
            <ArtifactCollection
              items={items}
              filterButtonRef={filterButtonRef}
              restoreFocus={restoreFocus}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          )}
        </div>

        <ArtifactDetailDrawer
          item={selectedItem}
          onClose={() => setSelectedId(null)}
          onClosed={restoreFocus}
        />
      </div>
    </main>
  );
}
