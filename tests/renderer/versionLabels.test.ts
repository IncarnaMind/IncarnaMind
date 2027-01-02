import { describe, expect, test } from "vitest";
import type { ComparisonRow, ItemVersion, ItemVersionList } from "../../src/core/api";
import {
  mergeRowParts,
  versionActorLabel,
  versionCheckBadge,
  versionChipLabel,
  versionDayHeading,
  versionMoment,
  versionRowMetaParts,
  versionTitle,
} from "../../src/renderer/src/components/versions/versionLabels";
import { formatDateTime } from "../../src/shared/dates";
import { translate } from "../../src/shared/i18n";

const en = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);
const zh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("zh-CN", key, params);

const NOW = new Date(2026, 11, 6, 15, 0);

const makeVersion = (over: Partial<ItemVersion> = {}): ItemVersion => ({
  id: "v-1",
  number: 5,
  name: null,
  createdAt: new Date(2026, 11, 6, 14, 15).toISOString(),
  current: true,
  autosave: false,
  canPutBack: false,
  canCompare: false,
  canRename: true,
  actor: { kind: "user" },
  check: null,
  ...over,
});

const makeList = (over: Partial<ItemVersionList> = {}): ItemVersionList => ({
  target: { kind: "mind", id: "m-1" },
  storeKind: "mind",
  numbered: true,
  readOnlyHistory: false,
  versions: [makeVersion()],
  ...over,
});

describe("One version list labels (EN & zh-CN)", () => {
  test("a restored autosave uses its time and includes the day when it differs", () => {
    const at = new Date(2026, 11, 6, 14, 15).toISOString();
    const version = makeVersion({
      actor: { kind: "restore", fromNumber: null, fromName: null, fromAutosaveAt: at },
    });
    for (const [language, t] of [
      ["en", en],
      ["zh-CN", zh],
    ] as const) {
      const time = versionMoment(at, language, "time", t, NOW);
      expect(versionActorLabel(version, 2, language, t)).toBe(
        language === "en" ? `Put back from ${time}` : `从${time}的版本恢复`,
      );
      const earlier = new Date(2026, 11, 5, 14, 15).toISOString();
      const previousDay = makeVersion({
        actor: { kind: "restore", fromNumber: null, fromName: null, fromAutosaveAt: earlier },
      });
      const earlierTime = formatDateTime(earlier, language, {
        now: new Date(previousDay.createdAt),
      });
      expect(versionActorLabel(previousDay, 2, language, t)).toBe(
        language === "en" ? `Put back from ${earlierTime}` : `从${earlierTime}的版本恢复`,
      );
      const missing = makeVersion({
        actor: { kind: "restore", fromNumber: null, fromName: null, fromAutosaveAt: null },
      });
      expect(versionActorLabel(missing, 2, language, t)).toBe(t("versions.actor.restore.plain"));
    }
  });

  test("chip label shows numbered version or dated version for unnumbered items", () => {
    const noteList = makeList();
    expect(versionChipLabel(noteList, null, "en", en, NOW)).toBe("Version 5");
    expect(versionChipLabel(noteList, null, "zh-CN", zh, NOW)).toBe("第 5 版");

    const pdfDate = new Date(2026, 11, 3, 10, 0).toISOString();
    const pdfList = makeList({
      storeKind: "document",
      numbered: false,
      readOnlyHistory: true,
      versions: [
        makeVersion({ number: null, createdAt: pdfDate, actor: { kind: "disk", citedCount: 0 } }),
      ],
    });
    expect(versionChipLabel(pdfList, null, "en", en, NOW)).toBe("3 Dec version");
    expect(versionChipLabel(pdfList, null, "zh-CN", zh, NOW)).toBe("12月3日的版本");
  });

  test("day headings and viewing-bar moments use Today, Yesterday, and short dates", () => {
    const today = new Date(2026, 11, 6, 10, 30).toISOString();
    const yesterday = new Date(2026, 11, 5, 16, 45).toISOString();
    const earlier = new Date(2026, 11, 3, 9, 15).toISOString();

    expect(versionDayHeading(today, "en", en, NOW)).toBe("Today");
    expect(versionDayHeading(yesterday, "en", en, NOW)).toBe("Yesterday");
    expect(versionDayHeading(earlier, "en", en, NOW)).toBe("3 Dec");
    expect(versionDayHeading(today, "zh-CN", zh, NOW)).toBe("今天");
    expect(versionDayHeading(yesterday, "zh-CN", zh, NOW)).toBe("昨天");
    expect(versionDayHeading(earlier, "zh-CN", zh, NOW)).toBe("12月3日");

    expect(versionMoment(today, "en", "bar", en, NOW)).toMatch(/^Today, /);
    expect(versionMoment(yesterday, "zh-CN", "bar", zh, NOW)).toMatch(/^昨天 /);
  });

  test("version titles include number, optional user name, and Current marker", () => {
    const named = makeVersion({ number: 3, name: "Before CFO", current: false });
    expect(versionTitle(named, true, "en", en, NOW)).toBe("Version 3 · Before CFO");
    expect(versionTitle(named, true, "zh-CN", zh, NOW)).toBe("第 3 版 · Before CFO");

    const current = makeVersion({ number: 5, name: null, current: true });
    expect(versionTitle(current, true, "en", en, NOW)).toBe("Version 5 · Current");
    expect(versionTitle(current, true, "zh-CN", zh, NOW)).toBe("第 5 版 · 当前");

    const autosave = makeVersion({ number: null, autosave: true, current: false });
    expect(versionTitle(autosave, true, "en", en, NOW)).toBe("Autosave");
    expect(versionTitle(autosave, true, "zh-CN", zh, NOW)).toBe("自动保存");
  });

  test("actor labels cover every provenance kind in English and Chinese", () => {
    const ai = makeVersion({
      actor: {
        kind: "ai",
        agent: "Claude Code",
        pairingId: "p-1",
        conversationId: null,
        request: "Add covenants",
      },
    });
    expect(versionActorLabel(ai, 3, "en", en)).toBe("Claude Code · “Add covenants”");
    expect(versionActorLabel(ai, 3, "zh-CN", zh)).toBe("Claude Code · “Add covenants”");

    const exportWord = makeVersion({ actor: { kind: "export", file: "Memo.docx" } });
    expect(versionActorLabel(exportWord, 3, "en", en)).toBe("Saved on export to Word");
    expect(versionActorLabel(exportWord, 3, "zh-CN", zh)).toBe("导出为 Word 时保存");

    const restored = makeVersion({
      actor: { kind: "restore", fromNumber: 2, fromName: null },
    });
    expect(versionActorLabel(restored, 3, "en", en)).toBe("Put back from Version 2");
    expect(versionActorLabel(restored, 3, "zh-CN", zh)).toBe("从第 2 版恢复");

    const pdfCited = makeVersion({
      current: false,
      actor: { kind: "disk", citedCount: 3 },
    });
    expect(versionActorLabel(pdfCited, 2, "en", en)).toBe("Cited in 3 places");
    expect(versionActorLabel(pdfCited, 2, "zh-CN", zh)).toBe("被 3 处引用");

    // An AI's file is kept whole at each version, so an older one says no "Kept text" (#5002).
    const savedInWord = makeVersion({
      current: false,
      number: 2,
      actor: { kind: "disk", citedCount: 0 },
    });
    expect(versionActorLabel(savedInWord, 3, "en", en)).toBe("Changed on this computer");
    expect(versionActorLabel({ ...savedInWord, number: null }, 3, "en", en)).toBe("Kept text");

    const webRefetched = makeVersion({
      current: true,
      actor: { kind: "web", fetchedAgain: true, citedCount: 0 },
    });
    expect(versionActorLabel(webRefetched, 2, "en", en)).toBe("Fetched again");
    expect(versionActorLabel(webRefetched, 2, "zh-CN", zh)).toBe("重新抓取");

    const pdfList = makeList({ storeKind: "document", numbered: false, readOnlyHistory: true });
    expect(versionRowMetaParts(pdfCited, pdfList, "en", en, NOW)).toEqual({
      actor: "Cited in 3 places",
      time: "",
    });
  });

  test("check badges map Checked, N need a look, and Not checked with semantic tones", () => {
    expect(versionCheckBadge({ status: "checked" }, "en", en)).toEqual({
      label: "Checked",
      tone: "ok",
    });
    expect(versionCheckBadge({ status: "issues", count: 1 }, "en", en)).toEqual({
      label: "1 needs a look",
      tone: "warn",
    });
    expect(versionCheckBadge({ status: "issues", count: 1 }, "zh-CN", zh)).toEqual({
      label: "1 处需要留意",
      tone: "warn",
    });
    expect(versionCheckBadge({ status: "issues", count: 2 }, "en", en)).toEqual({
      label: "2 need a look",
      tone: "warn",
    });
    expect(versionCheckBadge({ status: "issues", count: 2 }, "zh-CN", zh)).toEqual({
      label: "2 处需要留意",
      tone: "warn",
    });
    expect(versionCheckBadge({ status: "unchecked" }, "zh-CN", zh)).toEqual({
      label: "未核对",
      tone: "neutral",
    });
    expect(versionCheckBadge(null, "en", en)).toBeNull();
  });

  test("mergeRowParts produces inline removed-then-added diff order", () => {
    const row: ComparisonRow = {
      changed: true,
      left: {
        kind: "paragraph",
        level: 0,
        marker: "",
        parts: [
          { kind: "text", text: "Revenue was ", change: "same" },
          { kind: "text", text: "410m", change: "removed" },
          { kind: "text", text: " in Q3.", change: "same" },
        ],
      },
      right: {
        kind: "paragraph",
        level: 0,
        marker: "",
        parts: [
          { kind: "text", text: "Revenue was ", change: "same" },
          { kind: "text", text: "440m", change: "added" },
          { kind: "text", text: " in Q3.", change: "same" },
        ],
      },
    };
    expect(mergeRowParts(row)).toEqual([
      { kind: "text", text: "Revenue was ", change: "same" },
      { kind: "text", text: "410m", change: "removed" },
      { kind: "text", text: "440m", change: "added" },
      { kind: "text", text: " in Q3.", change: "same" },
    ]);
  });

  test("mergeRowParts aligns unchanged spans across an insertion followed by a replacement", () => {
    const row: ComparisonRow = {
      changed: true,
      left: {
        kind: "paragraph",
        level: 0,
        marker: "",
        parts: [
          { kind: "text", text: "Revenue rose in Q3. Costs were ", change: "same" },
          { kind: "text", text: "10", change: "removed" },
          { kind: "text", text: " million.", change: "same" },
        ],
      },
      right: {
        kind: "paragraph",
        level: 0,
        marker: "",
        parts: [
          { kind: "text", text: "Revenue ", change: "same" },
          { kind: "text", text: "sharply ", change: "added" },
          { kind: "text", text: "rose in Q3. Costs were ", change: "same" },
          { kind: "text", text: "20", change: "added" },
          { kind: "text", text: " million.", change: "same" },
        ],
      },
    };
    expect(mergeRowParts(row)).toEqual([
      { kind: "text", text: "Revenue ", change: "same" },
      { kind: "text", text: "sharply ", change: "added" },
      { kind: "text", text: "rose in Q3. Costs were ", change: "same" },
      { kind: "text", text: "10", change: "removed" },
      { kind: "text", text: "20", change: "added" },
      { kind: "text", text: " million.", change: "same" },
    ]);
  });
});
