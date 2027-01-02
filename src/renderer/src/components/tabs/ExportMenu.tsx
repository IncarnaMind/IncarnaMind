import { Fragment, type ReactNode, useEffect } from "react";
import type { ExportFormat } from "../../../../core/api";
import type { CommandId } from "../../../../shared/commands";
import { useAskedAgent } from "../../askedAgent";
import { useChecks } from "../../checks";
import { useMindFormatting } from "../../citationFormatting";
import { useCitationStylePicker, useStyleLabel } from "../../citationStylePicker";
import { shortcutLabel } from "../../commands/keymap";
import { commands } from "../../commands/registry";
import { takeExportMenuRequest, useExportMenuRequests } from "../../exportMenuRequest";
import { EXPORT_OPTIONS_FORMATS, exportFormatNow, FORMAT_LABELS, useExports } from "../../exports";
import { useMindNoteStates } from "../../home";
import { useLanguage, useT } from "../../i18n";
import { showCheckCard, startCheckAsking } from "../../mindCheck";
import { exportStateLine } from "../../noteState";
import { useAppStore } from "../../store";
import { FormatIcon } from "../ExportSheet";
import {
  ChevronRightLineIcon,
  ClaimMarkIcon,
  ExportLineIcon,
  LinkLineIcon,
  MoreLineIcon,
  QuoteIcon,
  SettingsLineIcon,
  SparkLineIcon,
  VerifyLineIcon,
} from "../icons";
import { menuClass, menuItemClass, menuRuleClass } from "../ui";
import { openMenuFromRightClick, usePopoverMenu, useSubmenu } from "../usePopoverMenu";

const MAIN_FORMATS: readonly ExportFormat[] = ["docx", "pdf"];

function exportChoices(last: ExportFormat): { shown: ExportFormat[]; more: ExportFormat[] } {
  const shown = [last, ...MAIN_FORMATS.filter((format) => format !== last)];
  return { shown, more: EXPORT_OPTIONS_FORMATS.filter((format) => !shown.includes(format)) };
}

function Item({
  testId,
  icon,
  label,
  hint,
  detail,
  onClick,
}: {
  testId: string;
  icon: ReactNode;
  label: string;
  hint?: string;
  detail?: string | null;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      onClick={onClick}
      // A long hint (a style's name) wraps under itself rather than being cut short.
      className={`${menuItemClass} pl-2`}
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block whitespace-nowrap">{label}</span>
        {detail && <span className="block text-small leading-4 text-ink-secondary">{detail}</span>}
      </span>
      {hint && (
        <span className="max-w-56 min-w-0 pl-4 text-right text-small break-keep text-ink-meta">
          {hint}
        </span>
      )}
    </button>
  );
}

export function ExportMenu({ mindId, groupId }: { mindId: string; groupId?: string }) {
  const t = useT();
  const language = useLanguage();
  const menu = usePopoverMenu({ focus: "first", align: "end" });
  const submenu = useSubmenu();
  const stored = useAppStore((state) => state.settings?.user.exportOptions.format ?? "docx");
  const last = exportFormatNow(stored);
  const saving = useExports(
    (state) => state.result?.mindId === mindId && state.result.state === "saving",
  );
  // The style the export is written in, as the Mind's editor last formatted it.
  const formatting = useMindFormatting(mindId);
  const styleName = useStyleLabel(formatting?.style, formatting?.formatted?.unavailable === true);
  const { shown, more } = exportChoices(last);
  // Where the note stands, read only while its menu is open.
  const mind = useAppStore((state) => state.minds.find((each) => each.id === mindId) ?? null);
  const states = useMindNoteStates(menu.open && mind ? [mind] : []);
  const reading = states.get(mindId);
  const noteState = reading?.state ?? null;
  const comments = useAppStore(
    (state) => state.settings?.user.exportOptions.docx?.commentFailedChecks ?? true,
  );
  const health = reading?.health;
  const issues =
    health && (health.contradicted.length || health.unsupported.length || health.recheck.length);
  const detailFor = (format: ExportFormat) => {
    if (!issues || format === "source-pack") return null;
    return format === "docx" && (reading?.checkComments ?? comments)
      ? t("export.checkComments.included")
      : t("export.checkComments.unmarked");
  };
  // The count the badge's card shows, so a note edited since its check says how many are still to check.
  const toCheck = health?.toCheck.length ?? 0;
  const askedCheck = useAskedAgent({ kind: "check", mindId });
  const running =
    useChecks((state) => state.running[mindId] !== undefined) ||
    (askedCheck?.asked.background === true && askedCheck.asked.state === "working");
  // The state's own line, never a block on the export: a run in flight opens the card at
  // its progress, not checked starts a Check, and needs a look or not yet cited opens the card at
  // its rows.
  const said = exportStateLine(noteState, toCheck, t, language);
  const stateLine = running
    ? {
        label: `${t("export.running")} · ${t("export.show")}`,
        run: () => showCheckCard(mindId),
      }
    : said === null
      ? null
      : {
          label: said.label,
          run:
            said.action === "show"
              ? () => showCheckCard(mindId)
              : () => {
                  startCheckAsking(mindId).catch(useAppStore.getState().reportError);
                },
        };

  // "Export…" in a Mind's menus: this Mind's button opens its menu, as if it had been clicked.
  const asked = useExportMenuRequests((state) => state.request);
  const button = menu.buttonProps.ref;
  useEffect(() => {
    const shown = button.current;
    if (
      asked?.mindId !== mindId ||
      (asked.groupId !== undefined && asked.groupId !== groupId) ||
      !takeExportMenuRequest(mindId, groupId) ||
      !shown
    )
      return;
    // A strip too tight for Export keeps it in the Note's ⋯ (#3765): its menu opens under the ⋯.
    const more = shown.checkVisibility()
      ? null
      : shown.closest(".tab-strip")?.querySelector('[data-testid="page-menu"]');
    const box = more?.getBoundingClientRect();
    if (box) openMenuFromRightClick(shown, 0, { x: box.left, y: box.bottom, above: box.top });
    else shown.click();
  }, [asked, mindId, groupId, button]);

  const run = (id: CommandId) => {
    menu.close();
    commands
      .run(id, { focus: { kind: "mind", id: mindId }, surface: "mind" })
      .catch(useAppStore.getState().reportError);
  };
  // The last format is "mind.export", with its keys; "mind.exportAs" isn't offered for it.
  const exportAs = (format: ExportFormat) =>
    run(format === last ? "mind.export" : `mind.exportAs.${format}`);
  const formatItem = (format: ExportFormat, hint?: string) => (
    <Item
      key={format}
      testId={`export-as-${format}`}
      icon={<FormatIcon format={format} />}
      label={t(FORMAT_LABELS[format])}
      detail={detailFor(format)}
      {...(hint && { hint })}
      onClick={() => exportAs(format)}
    />
  );
  // Not for someone else's file: it goes back with its changes showing.
  const cleanCopy = reading && !reading.othersFile && (
    <Item
      testId="export-as-clean"
      icon={<FormatIcon format="docx" />}
      label={t("export.clean.menu")}
      detail={t("export.clean.detail")}
      onClick={() => run("mind.exportCleanCopy")}
    />
  );
  // The web page is not a format (#1258): its own sheet shares it, next to HTML.
  const shareWebPage = (
    <Item
      testId="export-share-web-page"
      icon={<LinkLineIcon className="shrink-0" />}
      label={t("export.share.menu")}
      onClick={() => run("mind.shareWebPage")}
    />
  );

  return (
    <>
      <button
        {...menu.buttonProps}
        type="button"
        aria-label={t("export.action")}
        title={t("export.action")}
        data-testid="export-mind"
        data-format={last}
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
        data-testid="export-menu"
        className={menuClass}
      >
        {menu.open && (
          <>
            {shown.map((format, index) => (
              <Fragment key={format}>
                {formatItem(format, index === 0 ? shortcutLabel("mind.export") : undefined)}
                {format === "docx" && stateLine !== null && (
                  // Under Word, one entry for the note's state; it never blocks the export.
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-note-state"
                    data-state={running ? "running" : noteState?.kind}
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
                {format === "docx" && cleanCopy}
              </Fragment>
            ))}
            <button
              {...submenu.itemProps}
              type="button"
              data-testid="export-more"
              className={`${menuItemClass} pl-2 aria-expanded:bg-hover`}
            >
              <MoreLineIcon className="shrink-0" />
              <span className="flex-1">{t("export.more")}</span>
              <ChevronRightLineIcon className="shrink-0 text-ink-meta" />
            </button>
            <div className={menuRuleClass} />
            <Item
              testId="export-citation-style-menu"
              icon={<QuoteIcon className="shrink-0" />}
              label={t("export.citationStyle")}
              {...(styleName && { detail: styleName })}
              onClick={() => {
                const button = menu.buttonProps.ref.current;
                menu.close();
                useCitationStylePicker.getState().show(mindId, button);
              }}
            />
            <Item
              testId="export-options"
              icon={<SettingsLineIcon className="shrink-0" />}
              label={t("export.options")}
              onClick={() => run("mind.exportOptions")}
            />
          </>
        )}
      </div>
      <div
        {...submenu.menuProps}
        role="menu"
        aria-label={t("export.more")}
        data-testid="export-more-menu"
        className={menuClass}
      >
        {more.map((format) => (
          <Fragment key={format}>
            {formatItem(format)}
            {format === "html" && shareWebPage}
          </Fragment>
        ))}
        {!more.includes("html") && shareWebPage}
        <div className={menuRuleClass} />
        <Item
          testId="export-ai-use-statement"
          icon={<SparkLineIcon className="shrink-0" />}
          label={t("aiStatement.command")}
          onClick={() => run("mind.aiUseStatement")}
        />
        <Item
          testId="export-check-record"
          icon={<VerifyLineIcon className="shrink-0" />}
          label={t("checkRecord.command")}
          onClick={() => run("mind.checkRecord")}
        />
      </div>
    </>
  );
}
