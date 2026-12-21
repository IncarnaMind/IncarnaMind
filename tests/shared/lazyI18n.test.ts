import { describe, expect, it } from "vitest";
import {
  andList,
  ensureLanguage,
  gap,
  hasLanguage,
  isMessageKey,
  translate,
} from "../../src/shared/i18n/renderer";

describe("renderer lazy i18n dictionary loader", () => {
  it("loads only the requested language and switches to the other on demand", async () => {
    expect(hasLanguage("en")).toBe(false);
    expect(hasLanguage("zh-CN")).toBe(false);

    await ensureLanguage("en");
    expect(hasLanguage("en")).toBe(true);
    expect(hasLanguage("zh-CN")).toBe(false);
    expect(isMessageKey("settings.title")).toBe(true);
    expect(isMessageKey("not.a.real.key")).toBe(false);
    expect(translate("en", "settings.title")).toBe("Settings");
    expect(andList("en", ["Alice", "Bob"])).toBe("Alice and Bob");
    expect(gap("en", "Hello", "world")).toBe(" ");

    await ensureLanguage("zh-CN");
    expect(hasLanguage("zh-CN")).toBe(true);
    expect(translate("zh-CN", "settings.title")).toBe("设置");
    expect(andList("zh-CN", ["甲", "乙"])).toBe("甲 和 乙");
  });
});
