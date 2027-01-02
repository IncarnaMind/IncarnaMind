import { type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import type { Language, LanguagePreference } from "../../../core/language";
import type { MessageKey } from "../../../shared/i18n";
import { settingsPageIcons } from "../commands/commandIcons";
import { core, files } from "../core";
import { dismissPopoversOutside } from "../editor/Popover";
import { useLanguage, useT } from "../i18n";
import { allNotes, useNotesExport } from "../notesExport";
import { type SettingsPage, settingsPageLabels, settingsPages } from "../settingsPages";
import { recordUsage, useAppStore } from "../store";
import { AppearanceRow } from "./AppearanceSettings";
import { AuthorNameSettings } from "./AuthorNameSettings";
import { AiSettings } from "./ai/AiSettings";
import { BackgroundSettings } from "./BackgroundSettings";
import { EvidenceSettings } from "./EvidenceSettings";
import { CloseLineIcon } from "./icons";
import { MeetingsSettings } from "./MeetingsSettings";
import { MotionRow } from "./MotionSettings";
import { NotificationSettings } from "./NotificationSettings";
import { OutputLocationSettings } from "./OutputLocationSettings";
import { PanelBoundary } from "./PanelBoundary";
import { PrivacySettings } from "./PrivacySettings";
import { SavedWebPagesSettings } from "./SavedWebPagesSettings";
import { useSpendingCapShown } from "./SpendingCapSettings";
import { SuggestionSettings } from "./SuggestionSettings";
import { MovedToAi } from "./settings/MovedToAi";
import { SettingsPopUpRow } from "./settings/PopUpButton";
import {
  SettingsGroup,
  SettingsRow,
  SettingsRowAction,
  SettingsSection,
} from "./settings/SettingsGroup";
import { SettingSaveProblem, useSettingSave } from "./settings/useSettingSave";
import { dialogFrameClass, navRowClass } from "./ui";
import { useBackdropClose, useModal } from "./useModal";

const languageOptions: readonly { value: LanguagePreference; label: MessageKey }[] = [
  { value: "system", label: "settings.language.system" },
  { value: "en", label: "settings.language.en" },
  { value: "zh-CN", label: "settings.language.zh-CN" },
];

const REPOSITORY_URL = "https://github.com/IncarnaMind/IncarnaMind";

/**
 * Settings, in a native modal <dialog>: a list of pages on the frame on the
 * left (General, AI, Meetings, Privacy), and the chosen page on the right under its title.
 */
export function SettingsDialog() {
  const t = useT();
  const open = useAppStore((state) => state.settingsOpen);
  const page = useAppStore((state) => state.settingsPage);
  const showPage = useAppStore((state) => state.showSettingsPage);
  const close = useAppStore((state) => state.closeSettings);
  const dialog = useModal(open);
  useBackdropClose(dialog, close);
  useLayoutEffect(() => {
    if (open && dialog.current) dismissPopoversOutside(dialog.current);
  }, [open, dialog]);
  /** The pages shown since Settings opened. Closing forgets them. */
  const [visited, setVisited] = useState<readonly SettingsPage[]>([]);
  if (open && !visited.includes(page)) setVisited([...visited, page]);
  if (!open && visited.length > 0) setVisited([]);

  // Usage data: which pages people open (sent only while the User agrees).
  useEffect(() => {
    if (open) recordUsage({ event: "settings_page_viewed", fields: { page } });
  }, [open, page]);

  return (
    <dialog
      ref={dialog}
      onClose={close}
      data-testid="settings"
      data-page={page}
      aria-labelledby="settings-title"
      className={`${dialogFrameClass} h-[min(740px,calc(100vh-48px))] max-h-none w-[min(880px,calc(100vw-48px))] max-w-none overflow-hidden`}
    >
      <div className="flex h-full min-h-0">
        <nav
          aria-labelledby="settings-title"
          data-testid="settings-nav"
          className="flex w-[200px] shrink-0 flex-col overflow-y-auto border-r border-rule bg-frame p-2"
        >
          <div className="flex h-11 shrink-0 items-center px-2">
            <h2 id="settings-title" className="text-ui text-ink">
              {t("settings.title")}
            </h2>
          </div>
          {settingsPages.map((each) => {
            const Icon = settingsPageIcons[each];
            return (
              <button
                key={each}
                type="button"
                data-testid={`settings-nav-${each}`}
                aria-current={page === each ? "page" : undefined}
                onClick={() => {
                  if (each !== page) showPage(each);
                }}
                className={navRowClass(page === each)}
              >
                <Icon aria-hidden="true" className="shrink-0" />
                {t(settingsPageLabels[each])}
              </button>
            );
          })}
        </nav>
        <section
          aria-labelledby="settings-page-title"
          className="flex min-w-0 flex-1 flex-col bg-frame"
        >
          {/* The title starts where its page's words do: the sections' labels and the rows' text, 16px in from the cards (#3767). */}
          <header className="flex h-[60px] shrink-0 items-center justify-between gap-3 pt-2 pr-4 pl-12">
            <h3
              id="settings-page-title"
              data-testid="settings-page-title"
              className="font-sans text-heading font-semibold text-ink"
            >
              {t(settingsPageLabels[page])}
            </h3>
            <button
              type="button"
              data-testid="settings-close"
              aria-label={t("settings.close")}
              title={t("settings.close")}
              onClick={close}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-ink-secondary hover:bg-chip hover:text-ink focus-visible:outline-offset-0"
            >
              <CloseLineIcon />
            </button>
          </header>
          {/*
           * Rendered only while open, so each opening loads fresh data. A page
           * stays rendered (hidden) once shown, so a form half filled in is still
           * there after a look at another page.
           */}
          <div className="relative min-h-0 flex-1">
            {visited.map((each) => (
              <div
                key={each}
                data-testid={`settings-page-${each}`}
                hidden={each !== page}
                className="absolute inset-0 overflow-y-auto px-8 pt-1 pb-8"
              >
                {/* A page that fails says so under its title and close button; the rest of the window keeps working (#1732). */}
                <PanelBoundary name="settings">
                  <PageContent page={each} />
                </PanelBoundary>
              </div>
            ))}
          </div>
        </section>
      </div>
    </dialog>
  );
}

function PageContent({ page }: { page: SettingsPage }) {
  switch (page) {
    case "general":
      return (
        <Page>
          <InterfaceSettings />
          <SpendingCapMoved />
          <BackgroundSettings />
          <NotificationSettings />
          <SuggestionSettings />
          <SavedWebPagesSettings />
          <EvidenceSettings />
          <OutputLocationSettings />
          <AuthorNameSettings />
          <DataFolderSettings />
          <AboutSettings />
        </Page>
      );
    case "ai":
      return <AiSettings />;
    case "meetings":
      return (
        <Page>
          <MeetingsSettings />
        </Page>
      );
    case "privacy":
      return (
        <Page>
          <PrivacySettings />
        </Page>
      );
  }
}

/** Where the cap used to be, while Settings › AI shows it. */
function SpendingCapMoved() {
  const shown = useSpendingCapShown();
  return shown ? (
    <MovedToAi testId="spending-cap-moved" title="cost.cap.title" at="spending-cap" />
  ) : null;
}

/** A page's sections, 24px apart. */
function Page({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-6">{children}</div>;
}

/**
 * Settings → General → Interface: the choices that set how the app reads and moves, each a pop-up
 * button at its row's end.
 */
function InterfaceSettings() {
  const t = useT();
  return (
    <SettingsSection title={t("settings.interface")} testId="interface-settings">
      <SettingsGroup>
        <LanguageRow />
        <AppearanceRow />
        <MotionRow />
      </SettingsGroup>
    </SettingsSection>
  );
}

function LanguageRow() {
  const t = useT();
  const language = useAppStore((state) => state.settings?.user.language);
  const { failed, save } = useSettingSave();
  if (language === undefined) return null;
  return (
    <SettingsPopUpRow
      testId="language-settings"
      buttonTestId="language-choice"
      label={t("settings.language")}
      value={language}
      options={languageOptions.map((option) => ({ value: option.value, label: t(option.label) }))}
      onChange={(value) => {
        if (value !== language) void save({ user: { language: value } });
      }}
    >
      <SettingSaveProblem failed={failed} setting={t("settings.language")} />
    </SettingsPopUpRow>
  );
}

const newComputerUrl = (language: Language) =>
  `https://github.com/IncarnaMind/IncarnaMind/blob/main/docs/${
    language === "zh-CN" ? "new-computer.zh-CN.md" : "new-computer.md"
  }`;

/**
 * Settings → General → Data folder: where everything is kept, opened in the
 * file manager for a backup, its logs folder, e.g. for a bug report, and every Note exported.
 */
function DataFolderSettings() {
  const t = useT();
  const language = useLanguage();
  const hasNotes = useAppStore((state) => allNotes(state).length > 0);
  const open = (folder: Promise<void>) =>
    folder.catch((failure: unknown) => {
      useAppStore.getState().reportError(failure);
    });
  return (
    <SettingsSection
      title={t("export.dataFolder.title")}
      testId="data-folder-settings"
      help={
        <>
          {t("export.dataFolder.body")}
          <br />
          {t("export.dataFolder.ownAi")}
          <br />
          {t("export.dataFolder.backup")}
        </>
      }
    >
      <SettingsGroup>
        <SettingsRowAction
          testId="open-data-folder"
          label={t("export.dataFolder.open")}
          onClick={() => void open(files.openDataFolder())}
        />
        <SettingsRowAction
          testId="new-computer-help"
          label={t("export.dataFolder.newComputer")}
          href={newComputerUrl(language)}
        />
        {hasNotes && (
          <SettingsRowAction
            testId="export-all-notes"
            label={t("export.notes.all")}
            onClick={() => useNotesExport.getState().open(allNotes())}
          />
        )}
        <SettingsRowAction
          testId="open-logs-folder"
          label={t("export.dataFolder.openLogs")}
          title={t("export.dataFolder.logs.tip")}
          onClick={() => void open(files.openLogsFolder())}
        />
      </SettingsGroup>
    </SettingsSection>
  );
}

/** Settings → General → About: where IncarnaMind's source lives. */
function AboutSettings() {
  const t = useT();
  return (
    <SettingsSection
      title={t("settings.about.title")}
      testId="about-settings"
      help={t("settings.about.body")}
    >
      <SettingsGroup>
        <SettingsRow
          data-testid="about-version"
          label={t("settings.about.version")}
          control={
            <span className="select-text text-ui text-ink-secondary">{__APP_VERSION__}</span>
          }
        />
        <SettingsRowAction href={REPOSITORY_URL} label={t("settings.about.repository")} />
        <SettingsRowAction
          testId="about-citation-licences"
          label={t("settings.about.citationLicences")}
          onClick={() => core.openCitationStyleLicences().catch(useAppStore.getState().reportError)}
        />
      </SettingsGroup>
    </SettingsSection>
  );
}
