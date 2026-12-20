import type { CloudTranscriptionRoute } from "../../core/api";
import type { SignInRoute } from "../../core/providers/signInRoutes";
import type { MessageKey } from "../../shared/i18n";

/** The pages of the Settings dialog, in the order its list shows them. */
export const settingsPages = ["general", "ai", "meetings", "privacy"] as const;

export type SettingsPage = (typeof settingsPages)[number];

export type SettingsTarget =
  /** Where a model in IncarnaMind is set up or changed, for every way that asks for one (#3645). */
  | "model"
  | "transcription"
  | "speech-model"
  | `transcription-key:${CloudTranscriptionRoute}`
  | "output-location"
  | "author-name"
  | "local-mode"
  | "spending-cap"
  | "web-search"
  | "chat-model"
  | "add-provider"
  | "meeting-templates"
  | "meeting-words"
  | "call-help-model"
  | "calendars"
  | "background"
  | "call-offers"
  | "check-decision"
  | "repair-all-agents"
  | "disconnect-all-agents"
  | SignInRoute;

/** Each page's name: in the dialog's list, as its title, and in ⌘K. */
export const settingsPageLabels: Record<SettingsPage, MessageKey> = {
  general: "privacy.tabs.general",
  ai: "settings.pages.ai",
  meetings: "settings.pages.meetings",
  privacy: "privacy.tabs.privacy",
};

/** Pages that were renamed or folded into another; a link to one opens where its settings went. */
const movedPages: Record<string, SettingsPage> = {
  tools: "privacy",
  notifications: "general",
  models: "ai",
  search: "ai",
  // The User's own AI leads Settings › AI, so a link to the Agents page lands on it.
  agents: "ai",
};

export const resolveSettingsPage = (page: unknown): SettingsPage =>
  isSettingsPage(page)
    ? page
    : typeof page === "string"
      ? (movedPages[page] ?? "general")
      : "general";

export const isSettingsPage = (page: unknown): page is SettingsPage =>
  settingsPages.some((each) => each === page);
