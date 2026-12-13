import type { ReactNode } from "react";
import {
  AreaIcon,
  FitWidthIcon,
  PinLineIcon,
  SearchLineIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "../components/icons";
import { MenuItemParts } from "../components/MenuItemParts";
import { menuItemClass } from "../components/ui";
import { useT } from "../i18n";

/** Viewer widths (matching `viewer.css` `@container viewer`) where tools fold into the `⋯` menu. */
export const TOOLS_FOLD_WIDTH = { check: 500, plain: 460 } as const;
export const ZOOM_FOLD_WIDTH = { check: 410, plain: 325 } as const;
export const KEEP_FOLD_WIDTH = { check: 355, plain: 300 } as const;

export function hasNarrowHeaderTools(
  width: number,
  hasCheck: boolean,
  preview: boolean,
  hasArea: boolean,
): boolean {
  return (
    (preview && width < (hasCheck ? KEEP_FOLD_WIDTH.check : KEEP_FOLD_WIDTH.plain)) ||
    (hasArea && width < (hasCheck ? TOOLS_FOLD_WIDTH.check : TOOLS_FOLD_WIDTH.plain))
  );
}

export function hasPdfNarrowTools(width: number, hasCheck: boolean): boolean {
  return width < (hasCheck ? TOOLS_FOLD_WIDTH.check : TOOLS_FOLD_WIDTH.plain);
}

export function narrowMenuTools({
  width,
  hasCheck,
  preview,
  keep,
  areaActive,
  onToggleArea,
  extra,
  close,
}: {
  width: number;
  hasCheck: boolean;
  preview: boolean;
  keep(): void;
  areaActive?: boolean;
  onToggleArea?: () => void;
  extra: ReactNode;
  close(): void;
}): ReactNode {
  const shared = hasNarrowHeaderTools(width, hasCheck, preview, onToggleArea !== undefined);
  if (!shared && extra === null) return null;
  return (
    <>
      {shared && (
        <NarrowHeaderTools
          width={width}
          hasCheck={hasCheck}
          preview={preview}
          keep={keep}
          areaActive={areaActive}
          onToggleArea={onToggleArea}
          close={close}
        />
      )}
      {extra}
    </>
  );
}

/** Shared viewer header tools (`Keep open`, `Select area`) offered in `⋯` when narrow hides them. */
export function NarrowHeaderTools({
  width,
  hasCheck,
  preview,
  keep,
  areaActive,
  onToggleArea,
  close,
}: {
  width: number;
  hasCheck: boolean;
  preview: boolean;
  keep(): void;
  areaActive?: boolean;
  onToggleArea?: () => void;
  close(): void;
}) {
  const t = useT();
  const keepFolded = preview && width < (hasCheck ? KEEP_FOLD_WIDTH.check : KEEP_FOLD_WIDTH.plain);
  const areaFolded =
    onToggleArea !== undefined &&
    width < (hasCheck ? TOOLS_FOLD_WIDTH.check : TOOLS_FOLD_WIDTH.plain);
  if (!keepFolded && !areaFolded) return null;
  return (
    <>
      {keepFolded && (
        <button
          type="button"
          role="menuitem"
          data-testid="viewer-menu-keep"
          onClick={() => {
            close();
            keep();
          }}
          className={`${menuItemClass} pl-2`}
        >
          <MenuItemParts icon={PinLineIcon} label={t("viewer.keep")} />
        </button>
      )}
      {areaFolded && (
        <button
          type="button"
          role="menuitem"
          data-testid="viewer-menu-area-select"
          onClick={() => {
            close();
            onToggleArea();
          }}
          className={`${menuItemClass} pl-2`}
        >
          <MenuItemParts
            icon={AreaIcon}
            label={t(areaActive ? "viewer.area.selected" : "viewer.area.select")}
          />
        </button>
      )}
    </>
  );
}

/** PDF toolbar zoom buttons (out, level readout, in, fit width); buttons fold into `⋯` when narrow. */
export function PdfZoomControls({
  percent,
  fitWidth,
  minPercent,
  maxPercent,
  onZoomIn,
  onZoomOut,
  onFitWidth,
}: {
  percent: number;
  fitWidth: boolean;
  minPercent: number;
  maxPercent: number;
  onZoomIn(): void;
  onZoomOut(): void;
  onFitWidth(): void;
}) {
  const t = useT();
  return (
    <>
      <button
        type="button"
        data-testid="pdf-zoom-out"
        aria-label={t("viewer.zoom.out")}
        title={t("viewer.zoom.out")}
        disabled={percent <= minPercent}
        onClick={onZoomOut}
        className="viewer-icon-button viewer-zoom-tool"
      >
        <ZoomOutIcon />
      </button>
      <span
        data-testid="pdf-zoom-level"
        title={t("viewer.zoom.level", { percent })}
        className="viewer-zoom-level viewer-zoom-tool"
      >
        {percent}%
      </span>
      <button
        type="button"
        data-testid="pdf-zoom-in"
        aria-label={t("viewer.zoom.in")}
        title={t("viewer.zoom.in")}
        disabled={percent >= maxPercent}
        onClick={onZoomIn}
        className="viewer-icon-button viewer-zoom-tool"
      >
        <ZoomInIcon />
      </button>
      <button
        type="button"
        data-testid="pdf-fit-width"
        aria-label={t("viewer.zoom.fitWidth")}
        aria-pressed={fitWidth}
        title={t("viewer.zoom.fitWidth")}
        onClick={onFitWidth}
        className="viewer-icon-button viewer-zoom-tool"
      >
        <FitWidthIcon />
      </button>
    </>
  );
}

/** PDF toolbar tools (`Find`, and `Zoom`/`Fit width` when narrower still) offered in `⋯`. */
export function PdfNarrowTools({
  width,
  hasCheck,
  onFind,
  onZoomIn,
  onZoomOut,
  onFitWidth,
  canZoomIn,
  canZoomOut,
  close,
}: {
  width: number;
  hasCheck: boolean;
  onFind(): void;
  onZoomIn(): void;
  onZoomOut(): void;
  onFitWidth(): void;
  canZoomIn: boolean;
  canZoomOut: boolean;
  close(): void;
}) {
  const t = useT();
  const findFolded = width < (hasCheck ? TOOLS_FOLD_WIDTH.check : TOOLS_FOLD_WIDTH.plain);
  const zoomFolded = width < (hasCheck ? ZOOM_FOLD_WIDTH.check : ZOOM_FOLD_WIDTH.plain);
  if (!findFolded && !zoomFolded) return null;
  const run = (action: () => void) => () => {
    close();
    action();
  };
  return (
    <>
      {findFolded && (
        <button
          type="button"
          role="menuitem"
          data-testid="pdf-menu-find"
          onClick={run(onFind)}
          className={`${menuItemClass} pl-2`}
        >
          <MenuItemParts icon={SearchLineIcon} label={t("viewer.find.label")} />
        </button>
      )}
      {zoomFolded && (
        <>
          <button
            type="button"
            role="menuitem"
            data-testid="pdf-menu-zoom-in"
            disabled={!canZoomIn}
            onClick={run(onZoomIn)}
            className={`${menuItemClass} pl-2`}
          >
            <MenuItemParts icon={ZoomInIcon} label={t("viewer.zoom.in")} />
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="pdf-menu-zoom-out"
            disabled={!canZoomOut}
            onClick={run(onZoomOut)}
            className={`${menuItemClass} pl-2`}
          >
            <MenuItemParts icon={ZoomOutIcon} label={t("viewer.zoom.out")} />
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="pdf-menu-fit-width"
            onClick={run(onFitWidth)}
            className={`${menuItemClass} pl-2`}
          >
            <MenuItemParts icon={FitWidthIcon} label={t("viewer.zoom.fitWidth")} />
          </button>
        </>
      )}
    </>
  );
}
