import { describe, expect, test } from "vitest";
import { buildLanguageMatchers, findLanguageFault } from "../../e2e/interfaceLanguageDetector";

const matchers = buildLanguageMatchers();

describe("Interface language leak detector", () => {
  test("catches English technical reader/core/Python messages inside Chinese UI strings", () => {
    for (const leaked of [
      "失败：文件太大，无法打开（上限 500 MB）\nToo large to open (limit 500 MB).",
      "失败：无法读取此文件\nNot a ZIP package: no end record.",
      "失败：此文件需要密码\nThe file is encrypted with a password.",
      "无法显示：Invalid PDF structure",
      "无法编辑：Too many requests",
      "下载失败\nThe connection was lost.",
      "出错：ENOENT: no such file or directory",
      "Traceback (most recent call last):\nValueError: bad column",
      "Error invoking remote method 'core:renameDocument': SQLITE_BUSY",
    ]) {
      expect(findLanguageFault(leaked, "zh-CN", matchers), leaked).not.toBeNull();
    }
  });

  test("catches 3+ word English interface strings embedded in Chinese UI text", () => {
    expect(findLanguageFault("说明：Check against Documents", "zh-CN", matchers)?.kind).toBe(
      "in the other language",
    );
    expect(
      findLanguageFault(
        "状态：The key was refused. Check that it is correct and still active.",
        "zh-CN",
        matchers,
      ),
    ).not.toBeNull();
    expect(findLanguageFault("Open in default app", "zh-CN", matchers)).not.toBeNull();
    expect(
      findLanguageFault("提示：Drop files to add them, or a folder to link it", "zh-CN", matchers),
    ).not.toBeNull();
  });

  test("allows clean Chinese interface text with product/model/file terms", () => {
    for (const ok of [
      "失败：文件太大，无法打开（上限 500 MB）",
      "失败：文件是空的",
      "失败：此文件需要密码",
      "Claude Code 无法连接它的 AI 服务。请检查网络连接，或先登录当前网络。",
      "导出为 Word（.docx）",
      "在 Finder 中显示",
      "简体中文",
      "English",
    ]) {
      expect(findLanguageFault(ok, "zh-CN", matchers), ok).toBeNull();
    }
  });

  test("catches Chinese interface strings leaked into an English UI without flagging Chinese User titles", () => {
    expect(findLanguageFault("无法读取此文件", "en", matchers)?.kind).toBe("in the other language");
    expect(findLanguageFault("侧边栏已隐藏", "en", matchers)?.kind).toBe("in the other language");
    expect(findLanguageFault("Status: 文件太大，无法打开", "en", matchers)?.kind).toBe(
      "in the other language",
    );
    expect(findLanguageFault("Check · 1 sentence not checked yet", "zh-CN", matchers)?.kind).toBe(
      "in the other language",
    );
    for (const ok of [
      "Failed: the file is too large to open (limit 500 MB)",
      "Close 会议，4月3日",
      "Remove 转写稿 · 会议，4月3日 from the Search scope",
      "Add “本篇更新 1：泊位检查已排入周二日程。”",
      "Replace “港口更新 1” with “建议修订 1-2：根据最新潮汐表调整了靠泊顺序。”",
      "Deleted tab “标签页 1”",
      "简体中文",
    ]) {
      expect(findLanguageFault(ok, "en", matchers), ok).toBeNull();
    }
  });
});
