/**
 * The ⋯ menu in a checked Word file's result card (#4170): exports the original Word file with
 * each sentence that needs a look commented. Shown only for Word files.
 */
import { useRef, useState } from "react";
import { ExportLineIcon, MoreLineIcon } from "../components/icons";
import { menuClass, tallMenuItemClass } from "../components/ui";
import { Popover } from "../editor/Popover";
import { exportMind } from "../exports";
import { useT } from "../i18n";

export function FileCheckMenu({ targetId, onExported }: { targetId: string; onExported(): void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);

  return (
    <>
      <button
        ref={button}
        type="button"
        data-testid="file-check-more"
        aria-label={t("checks.file.more")}
        aria-haspopup="menu"
        aria-expanded={open}
        className="check-card-more"
        onClick={() => setOpen((was) => !was)}
      >
        <MoreLineIcon className="size-3.5" />
      </button>
      {open && button.current && (
        <Popover
          anchor={button.current}
          placement="bottom-end"
          role="menu"
          aria-label={t("checks.file.more")}
          data-testid="file-check-more-menu"
          className={menuClass}
          initialFocus={firstItem}
          returnFocus
          onDismiss={() => setOpen(false)}
        >
          <button
            ref={firstItem}
            type="button"
            role="menuitem"
            data-testid="file-check-export-word"
            className={`${tallMenuItemClass} pl-2`}
            onClick={() => {
              setOpen(false);
              onExported();
              void exportMind(targetId, "docx", undefined, "checked");
            }}
          >
            <ExportLineIcon className="shrink-0" />
            <span>
              {t("checks.file.exportWord")}
              <span className="block text-small leading-4 text-ink-secondary">
                {t("export.commentFailedChecks.hint.others")}
              </span>
            </span>
          </button>
        </Popover>
      )}
    </>
  );
}
