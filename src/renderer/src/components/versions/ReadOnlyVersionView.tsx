import { Suspense, useEffect, useState } from "react";
import type {
  Document,
  ItemVersion,
  MindComparison,
  VersionContent,
  VersionTarget,
} from "../../../../core/api";
import { formatLocation, unitLocation } from "../../../../shared/locations";
import { core } from "../../core";
import { errorMessage } from "../../errors";
import { useT } from "../../i18n";
import type { ViewerTarget } from "../../store";
import { DocumentView } from "../../viewer/DocumentView";
import { VersionBytesContext } from "../../viewer/useDocumentFile";
import { CanvasSandbox } from "../canvases/CanvasSandbox";
import { ProblemLine } from "../ProblemLine";
import { useTabPlace } from "../tabs/tabItems";
import { ReadOnlyNoteBody } from "./ReadOnlyNoteBody";
import { VersionCompareBody } from "./VersionCompareBody";
import { VersionTopBar } from "./VersionTopBar";

/**
 * Shows an earlier version of any item (Note, Canvas, deck, workbook, Word file, handed file,
 * PDF, or saved web page) read-only inside its own tab, with its top line and optional
 * word-by-word comparison against the current version.
 */
export function ReadOnlyVersionView({
  target,
  version,
  numbered,
  totalVersions,
  comparing,
  document,
  viewerTarget,
  onToggleCompare,
  onBack,
}: {
  target: VersionTarget;
  version: ItemVersion;
  numbered: boolean;
  totalVersions: number;
  comparing: boolean;
  /** Provided when the open tab is a Document tab, so file bytes render through DocumentView. */
  document?: Document;
  viewerTarget?: ViewerTarget;
  onToggleCompare(): void;
  onBack(): void;
}) {
  const t = useT();
  const place = useTabPlace();
  const [content, setContent] = useState<VersionContent | null>(null);
  const [comparison, setComparison] = useState<MindComparison | null>(null);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(null);
    if (comparing && version.canCompare) {
      core
        .compareVersionWithCurrent(target, version.id)
        .then(
          (loaded) => {
            if (active) setComparison(loaded);
          },
          (err: unknown) => {
            if (active) setFailed({ error: err });
          },
        )
        .finally(() => {
          if (active) setLoading(false);
        });
    } else {
      setComparison(null);
      core
        .readVersionContent(target, version.id)
        .then(
          (loaded) => {
            if (active) setContent(loaded);
          },
          (err: unknown) => {
            if (active) setFailed({ error: err });
          },
        )
        .finally(() => {
          if (active) setLoading(false);
        });
    }
    return () => {
      active = false;
    };
  }, [target, version.id, version.canCompare, comparing]);

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-sheet"
      data-testid="version-readonly-view"
    >
      <VersionTopBar
        target={target}
        version={version}
        numbered={numbered}
        totalVersions={totalVersions}
        comparing={comparing}
        onToggleCompare={onToggleCompare}
        onBack={onBack}
      />
      {failed ? (
        <div className="p-6">
          <ProblemLine role="status" testId="version-readonly-error">
            {errorMessage(failed.error, t)}
          </ProblemLine>
        </div>
      ) : loading ? (
        <div className="p-6 text-ui text-ink-meta" data-testid="version-readonly-loading">
          {t("versions.loading")}
        </div>
      ) : comparing && comparison ? (
        <VersionCompareBody
          mindId={target.kind === "mind" ? target.id : undefined}
          comparison={comparison}
        />
      ) : content?.kind === "mind" ? (
        <ReadOnlyNoteBody
          mindId={content.mindId}
          snapshot={content.snapshot}
          label={version.name ?? t("versions.list.label")}
        />
      ) : content?.kind === "canvas" ? (
        <CanvasSandbox
          key={`${content.canvasId}:${content.version}`}
          canvasId={content.canvasId}
          version={content.version}
          groupId={place?.groupId}
          tabId={place?.tabId}
          trackDrawn
          hideHeader
          testId="version-canvas-readonly"
        />
      ) : content?.kind === "file" && document && viewerTarget ? (
        <VersionBytesContext.Provider
          value={{
            key: `${version.id}:${content.fileKind}`,
            contentHash: content.contentHash,
            bytes: content.bytes,
          }}
        >
          <Suspense
            fallback={<div className="p-6 text-ui text-ink-meta">{t("versions.loading")}</div>}
          >
            <DocumentView document={document} target={viewerTarget} />
          </Suspense>
        </VersionBytesContext.Provider>
      ) : content?.kind === "text" ? (
        <article className="version-readonly-text" data-testid="version-text-readonly">
          <div className="version-readonly-text-inner">
            {content.text.pages.map((page, index) => {
              const unitLoc = unitLocation(page);
              const pageLabel = unitLoc ? formatLocation(unitLoc, t) : null;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: extracted pages in order.
                <section key={index}>
                  {pageLabel && <div className="version-readonly-page-label">{pageLabel}</div>}
                  <div className="version-readonly-page-body">{page.text}</div>
                </section>
              );
            })}
          </div>
        </article>
      ) : null}
    </div>
  );
}
