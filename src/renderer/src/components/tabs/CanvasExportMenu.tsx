import { useEffect } from "react";
import type { DocumentKind } from "../../../../core/api";
import { useAskedAgent } from "../../askedAgent";
import {
  CANVAS_FORMAT_LABELS,
  type CanvasExportFormat,
  exportCanvas,
  useCanvasExports,
} from "../../canvasExports";
import { drawnCanvasHost, useCanvases } from "../../canvases";
import { takeCanvasExportMenuRequest, useCanvasExportMenuRequests } from "../../exportMenuRequest";
import { useCanvasCheck } from "../../fileCheck";
import { useItemTarget } from "../../fileCheckStore";
import { useLanguage, useT } from "../../i18n";
import { openCardOf, pressCheckFrom } from "../../itemCard";
import { itemKey, useItemChecks } from "../../itemCheck";
import { exportStateLine } from "../../noteState";
import { useAppStore } from "../../store";
import { readCanvasPage } from "../canvases/CanvasCheckHeader";
import { ClaimMarkIcon, DocumentLineIcon, ExportLineIcon } from "../icons";
import { menuClass, menuItemClass } from "../ui";
import { openMenuFromRightClick, usePopoverMenu } from "../usePopoverMenu";
import { useVersionView } from "../versions/useVersions";

const CANVAS_FORMAT_ICONS: Readonly<Record<CanvasExportFormat, DocumentKind>> = {
  html: "web",
  pdf: "pdf",
  png: "image",
};

/**
 * Tab-strip Export button and 3-row menu for a Canvas (including read-only older versions):
 * Web page (.html), PDF (.pdf), and Picture (.png), with the version's check line under Web page.
 */
export function CanvasExportMenu({
  canvasId,
  tabId,
  groupId,
}: {
  canvasId: string;
  tabId: string;
  groupId?: string;
}) {
  const t = useT();
  const language = useLanguage();
  const menu = usePopoverMenu({ focus: "first", align: "end" });
  const canvas = useCanvases(
    (state) => state.canvases.find((each) => each.id === canvasId) ?? null,
  );
  const viewing = useVersionView((state) => state.byTab[tabId] ?? null);
  const viewingThis =
    viewing !== null && viewing.target.kind === "canvas" && viewing.target.id === canvasId;
  const shownVersion = (viewingThis ? viewing.version.number : null) ?? canvas?.version ?? 1;
  const saving = useCanvasExports(
    (state) => state.result?.canvasId === canvasId && state.result.state === "saving",
  );

  const checkItem = { kind: "canvas", canvasId, version: shownVersion } as const;
  const checkKey = itemKey(checkItem);
  const file = useCanvasCheck(canvasId, shownVersion, canvas?.folderId ?? null);
  const knownTargetId = useItemTarget(checkItem);
  const targetId = file?.checkDoc.targetId ?? knownTargetId;
  const appRunning = useItemChecks((state) => state.running[checkKey] === true);
  const asked = useAskedAgent(targetId ? { kind: "check", mindId: targetId } : null, {
    item: true,
  });
  const running =
    appRunning || (asked?.asked.background === true && asked.asked.state === "working");
  const checkState = file?.evaluation.state ?? null;
  const toCheck = file?.evaluation.health.toCheck.length ?? 0;
  const said =
    file === null
      ? { label: t("canvas.export.checkFirst"), action: "check" as const }
      : exportStateLine(checkState, toCheck, t, language);
  const startCheck = () => {
    void (async () => {
      let page: Awaited<ReturnType<typeof readCanvasPage>> | undefined;
      if (file === null) {
        const showing = drawnCanvasHost(canvasId, tabId);
        page = showing ? await readCanvasPage(showing.host) : null;
        if (page === null) {
          useAppStore.getState().reportError(new Error(t("canvas.check.unread")));
          return;
        }
      }
      await pressCheckFrom(checkItem, page ?? undefined);
    })();
  };
  const stateLine = running
    ? {
        label: `${t("export.running")} · ${t("export.show")}`,
        run: () => openCardOf(checkItem, "results"),
      }
    : said === null
      ? null
      : {
          label: said.label,
          run: said.action === "show" ? () => openCardOf(checkItem, "results") : startCheck,
        };

  const askedMenu = useCanvasExportMenuRequests((state) => state.request);
  const button = menu.buttonProps.ref;
  useEffect(() => {
    const shown = button.current;
    if (
      askedMenu?.canvasId !== canvasId ||
      (askedMenu.groupId !== undefined && askedMenu.groupId !== groupId) ||
      !takeCanvasExportMenuRequest(canvasId, groupId) ||
      !shown
    ) {
      return;
    }
    const more = shown.checkVisibility()
      ? null
      : shown.closest(".tab-strip")?.querySelector('[data-testid="group-menu"]');
    const box = more?.getBoundingClientRect();
    if (box) openMenuFromRightClick(shown, 0, { x: box.left, y: box.bottom, above: box.top });
    else shown.click();
  }, [askedMenu, canvasId, groupId, button]);

  const pick = (format: CanvasExportFormat) => {
    menu.close();
    void exportCanvas(canvasId, format, { tabId, version: shownVersion });
  };

  const formatRow = (format: CanvasExportFormat) => (
    <button
      key={format}
      type="button"
      role="menuitem"
      data-testid={`canvas-export-as-${format}`}
      onClick={() => pick(format)}
      className={`${menuItemClass} pl-2`}
    >
      <DocumentLineIcon kind={CANVAS_FORMAT_ICONS[format]} className="shrink-0" />
      <span className="min-w-0 flex-1 whitespace-nowrap">{t(CANVAS_FORMAT_LABELS[format])}</span>
    </button>
  );

  return (
    <>
      <button
        {...menu.buttonProps}
        type="button"
        aria-label={t("export.action")}
        title={t("export.action")}
        data-testid="export-canvas"
        aria-busy={saving || undefined}
        className="tab-export"
      >
        <ExportLineIcon className="tab-export-icon" />
        <span className="tab-export-word">{t("export.action")}</span>
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t("export.action")}
        data-testid="canvas-export-menu"
        className={menuClass}
      >
        {menu.open && (
          <>
            {formatRow("html")}
            {stateLine !== null && (
              <button
                type="button"
                role="menuitem"
                data-testid="export-canvas-state"
                data-state={running ? "running" : (checkState?.kind ?? "not-checked")}
                className={`${menuItemClass} pl-2 text-ui leading-5 text-ink-secondary`}
                onClick={() => {
                  menu.close();
                  stateLine.run();
                }}
              >
                <ClaimMarkIcon state="not-checked" className="size-4 shrink-0" />
                <span className="flex-1">{stateLine.label}</span>
              </button>
            )}
            {formatRow("pdf")}
            {formatRow("png")}
          </>
        )}
      </div>
    </>
  );
}
