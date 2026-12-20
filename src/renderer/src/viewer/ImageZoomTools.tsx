import { FitWidthIcon, ZoomInIcon, ZoomOutIcon } from "../components/icons";
import { useT } from "../i18n";
import { HeaderDivider } from "./ViewerHeader";
import { MAX_ZOOM, MIN_ZOOM } from "./zoom";

/** A picture's zoom in its toolbar: out, the level, in, and fit width. */
export function ImageZoomTools({
  current,
  fit,
  onStep,
  onFit,
}: {
  current: number;
  fit: boolean;
  onStep(direction: 1 | -1): void;
  onFit(): void;
}) {
  const t = useT();
  return (
    <>
      <HeaderDivider />
      <button
        type="button"
        data-testid="image-zoom-out"
        aria-label={t("viewer.zoom.out")}
        title={t("viewer.zoom.out")}
        disabled={current <= MIN_ZOOM}
        onClick={() => onStep(-1)}
        className="viewer-icon-button"
      >
        <ZoomOutIcon />
      </button>
      <span
        data-testid="image-zoom-level"
        title={t("viewer.zoom.level", { percent: Math.round(current * 100) })}
        className="viewer-zoom-level"
      >
        {Math.round(current * 100)}%
      </span>
      <button
        type="button"
        data-testid="image-zoom-in"
        aria-label={t("viewer.zoom.in")}
        title={t("viewer.zoom.in")}
        disabled={current >= MAX_ZOOM}
        onClick={() => onStep(1)}
        className="viewer-icon-button"
      >
        <ZoomInIcon />
      </button>
      <button
        type="button"
        data-testid="image-fit-width"
        aria-label={t("viewer.zoom.fitWidth")}
        title={t("viewer.zoom.fitWidth")}
        aria-pressed={fit}
        onClick={onFit}
        className="viewer-icon-button"
      >
        <FitWidthIcon />
      </button>
    </>
  );
}
