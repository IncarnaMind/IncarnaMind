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
export const toolsFoldWidth = (hasCheck: boolean, preview: boolean): number =>
  hasCheck ? (preview ? 615 : 560) : preview ? 520 : 460;
export const zoomFoldWidth = (hasCheck: boolean, preview: boolean): number =>
  hasCheck ? (preview ? 545 : 410) : preview ? 450 : 325;
export const keepFoldWidth = (hasCheck: boolean, preview: boolean): number =>
  hasCheck ? (preview ? 370 : 355) : preview ? 320 : 300;

export function hasNarrowHeaderTools(
  width: number,
  hasCheck: boolean,
  preview: boolean,
  hasArea: boolean,
): boolean {
  return (
    (preview && width < keepFoldWidth(hasCheck, preview)) ||
    (hasArea && width < toolsFoldWidth(hasCheck, preview))
  );
}

export function hasPdfNarrowTools(width: number, hasCheck: boolean, preview: boolean): boolean {
  return width < toolsFoldWidth(hasCheck, preview);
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
  const keepFolded = preview && width < keepFoldWidth(hasCheck, preview);
  const areaFolded = onToggleArea !== undefined && width < toolsFoldWidth(hasCheck, preview);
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
  preview,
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
  preview: boolean;
  onFind(): void;
  onZoomIn(): void;
  onZoomOut(): void;
  onFitWidth(): void;
  canZoomIn: boolean;
  canZoomOut: boolean;
  close(): void;
}) {
  const t = useT();
  const findFolded = width < toolsFoldWidth(hasCheck, preview);
  const zoomFolded = width < zoomFoldWidth(hasCheck, preview);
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
