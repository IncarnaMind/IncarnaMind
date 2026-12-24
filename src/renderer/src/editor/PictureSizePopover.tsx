import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  formatLength,
  formatLengthValue,
  type LengthUnit,
  parseLength,
} from "../../../shared/lengthUnits";
import { buttonStyle, fieldClass } from "../components/ui";
import { useT } from "../i18n";
import { Popover } from "./Popover";
import type { PictureSize } from "./pictureResize";

/**
 * Keyboard-accessible popover for typing a picture's exact width and height in the User's region
 * units (cm or in), keeping proportions locked by default and never exceeding the text width (#4045).
 */
export function PictureSizePopover({
  anchor,
  current,
  aspect,
  minWidth,
  maxWidth,
  unit,
  onApply,
  onClose,
}: {
  anchor: HTMLElement;
  current: PictureSize;
  aspect: number;
  minWidth: number;
  maxWidth: number;
  unit: LengthUnit;
  onApply(size: PictureSize): void;
  onClose(): void;
}) {
  const t = useT();
  const widthField = useRef<HTMLInputElement>(null);
  const ratio = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const [locked, setLocked] = useState(true);
  const [widthText, setWidthText] = useState(() => formatLengthValue(current.width, unit));
  const [heightText, setHeightText] = useState(() => formatLengthValue(current.height, unit));
  const [error, setError] = useState<string | null>(null);

  const maxHeightPx = Math.max(16, Math.round(maxWidth / ratio));
  const minHeightPx = 16;

  const heightFor = (raw: string) => {
    const px = parseLength(raw, unit);
    if (px !== null && px > 0) setHeightText(formatLengthValue(px / ratio, unit));
  };

  const onWidthChange = (raw: string) => {
    setWidthText(raw);
    setError(null);
    if (locked) heightFor(raw);
  };

  const onLockChange = (lock: boolean) => {
    setLocked(lock);
    setError(null);
    if (lock) heightFor(widthText);
  };

  const onHeightChange = (raw: string) => {
    setHeightText(raw);
    setError(null);
    if (!locked) return;
    const px = parseLength(raw, unit);
    if (px !== null && px > 0) {
      setWidthText(formatLengthValue(px * ratio, unit));
    }
  };

  const submit = () => {
    const parsedW = parseLength(widthText, unit);
    const parsedH = parseLength(heightText, unit);
    if (parsedW === null || parsedW < minWidth - 0.5 || parsedW > maxWidth + 0.5) {
      setError(
        t("editor.table.sizeInvalidRange", {
          min: formatLength(minWidth, unit),
          max: formatLength(maxWidth, unit),
        }),
      );
      widthField.current?.focus();
      return;
    }
    const width = Math.min(
      Math.round(maxWidth),
      Math.max(Math.round(minWidth), Math.round(parsedW)),
    );
    const rawH = locked ? Math.round(width / ratio) : parsedH === null ? null : Math.round(parsedH);
    if (rawH === null || rawH < minHeightPx) {
      setError(
        t("editor.table.sizeInvalidRange", {
          min: formatLength(minHeightPx, unit),
          max: formatLength(maxHeightPx, unit),
        }),
      );
      return;
    }
    onApply({ width, height: Math.max(1, rawH) });
  };

  return createPortal(
    <Popover
      anchor={anchor}
      placement="bottom-start"
      initialFocus={widthField}
      aria-label={t("editor.picture.sizeTitle")}
      data-testid="picture-size-popover"
      onDismiss={() => onClose()}
      className="editor-menu w-[232px] p-2.5"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className="flex flex-col gap-2"
      >
        <label className="text-small font-medium text-ink-secondary" htmlFor="picture-width-input">
          {t("editor.picture.widthLabel")}
        </label>
        <div className="flex items-center gap-1.5">
          <input
            id="picture-width-input"
            ref={widthField}
            data-testid="picture-size-width"
            inputMode="decimal"
            value={widthText}
            onChange={(event) => onWidthChange(event.target.value)}
            className={`${fieldClass} h-7 min-w-0 flex-1 tabular-nums`}
          />
          <span className="w-6 text-small text-ink-meta">{unit}</span>
        </div>

        <label className="text-small font-medium text-ink-secondary" htmlFor="picture-height-input">
          {t("editor.picture.heightLabel")}
        </label>
        <div className="flex items-center gap-1.5">
          <input
            id="picture-height-input"
            data-testid="picture-size-height"
            inputMode="decimal"
            value={heightText}
            onChange={(event) => onHeightChange(event.target.value)}
            className={`${fieldClass} h-7 min-w-0 flex-1 tabular-nums`}
          />
          <span className="w-6 text-small text-ink-meta">{unit}</span>
        </div>

        <label className="flex cursor-pointer items-center gap-1.5 text-small text-ink-secondary">
          <input
            type="checkbox"
            data-testid="picture-size-lock"
            checked={locked}
            onChange={(event) => onLockChange(event.target.checked)}
          />
          <span>{t("editor.picture.keepProportions")}</span>
        </label>

        {error && (
          <p data-testid="picture-size-error" className="text-small leading-4 text-warning">
            {error}
          </p>
        )}

        <div className="mt-1 flex items-center justify-end gap-1.5">
          <button type="button" onClick={onClose} className={buttonStyle("ghost", "sm")}>
            {t("editor.table.sizeCancel")}
          </button>
          <button
            type="submit"
            data-testid="picture-size-apply"
            className={buttonStyle("secondary", "sm")}
          >
            {t("format.lineSpacing.apply")}
          </button>
        </div>
      </form>
    </Popover>,
    document.body,
  );
}
