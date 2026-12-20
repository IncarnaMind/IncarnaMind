import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "vitest";
import {
  isSettingsPage,
  resolveSettingsPage,
  settingsPages,
} from "../../src/renderer/src/settingsPages";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";

describe("Settings pages", () => {
  test("are General, AI, Meetings and Privacy, in that order", () => {
    expect(settingsPages).toEqual(["general", "ai", "meetings", "privacy"]);
  });

  test("a page name is recognised, and anything else, such as a click event, is not", () => {
    for (const page of settingsPages) expect(isSettingsPage(page)).toBe(true);
    for (const old of [
      "chat-model",
      "approvals",
      "organization",
      "models",
      "search",
      "agents",
      "connectors",
      "skills",
    ]) {
      expect(isSettingsPage(old)).toBe(false);
    }
    expect(isSettingsPage({ type: "click" })).toBe(false);
    expect(isSettingsPage(undefined)).toBe(false);
  });

  test("have a name in both languages", () => {
    expect(en["settings.pages.ai"]).toBe("AI");
    expect(zhCN["settings.pages.ai"]).toBe("AI");
    expect(en["settings.pages.meetings"]).toBe("Meetings");
    expect(zhCN["settings.pages.meetings"]).toBe("会议");
  });

  test("a link to a moved page opens where its settings went, and removed pages open General", () => {
    expect(resolveSettingsPage("tools")).toBe("privacy");
    expect(resolveSettingsPage("notifications")).toBe("general");
    expect(resolveSettingsPage("models")).toBe("ai");
    expect(resolveSettingsPage("search")).toBe("ai");
    // Your AI leads Settings › AI (#3645): a link to the Agents page lands there.
    expect(resolveSettingsPage("agents")).toBe("ai");
    expect(resolveSettingsPage("connectors")).toBe("general");
    expect(resolveSettingsPage("skills")).toBe("general");
    expect(resolveSettingsPage("ai")).toBe("ai");
    expect(resolveSettingsPage({ type: "click" })).toBe("general");
  });
});

describe("no renderer file opens the removed Connectors or Skills pages", () => {
  const source = join(__dirname, "../../src/renderer/src");
  const files = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? files(join(folder, entry.name))
        : /\.tsx?$/.test(entry.name)
          ? [join(folder, entry.name)]
          : [],
    );

  test("none call openSettings or showSettingsPage with connectors or skills", () => {
    const naming = files(source)
      .filter((file) =>
        /(openSettings|showSettingsPage)\(\s*["'](connectors|skills)["']/.test(
          readFileSync(file, "utf8"),
        ),
      )
      .map((file) => relative(source, file).split(sep).join("/"))
      .sort();
    expect(naming).toEqual([]);
  });
});
