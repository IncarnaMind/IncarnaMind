import { DOMParser } from "linkedom";
import { describe, expect, test, vi } from "vitest";
import { translate } from "../../src/shared/i18n";

const en: typeof translate = translate;
const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const bridge = new Proxy(
  { on: () => () => undefined },
  {
    get: (target, prop) =>
      prop in target ? target[prop as keyof typeof target] : () => Promise.resolve([]),
  },
);
vi.stubGlobal("window", Object.assign(page.defaultView ?? {}, { incarnamind: bridge }));
vi.stubGlobal("document", page);

describe("Note write reasons", () => {
  test.each(["en", "zh-CN"] as const)(
    "a call about a deleted note has a name in %s",
    async (language) => {
      const { activityWords } = await import("../../src/renderer/src/components/agents/agentWords");
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate(language, key, params);
      const line = activityWords(
        {
          id: "a",
          pairingId: "p",
          tool: "read_mind",
          summary: "",
          outcome: "done",
          problem: null,
          count: null,
          request: null,
          documentIds: [],
          effects: [{ action: "read", scope: { kind: "mind", mindId: "gone" } }],
          durationMs: 0,
          at: "2026-01-01T00:00:00.000Z",
        },
        t,
      );
      expect(line).toContain(t("mind.deleted"));
      const noRequest = activityWords(
        {
          id: "b",
          pairingId: "p",
          tool: "read_request",
          summary: "",
          outcome: "done",
          problem: null,
          count: null,
          request: null,
          documentIds: [],
          effects: [],
          durationMs: 0,
          at: "2026-01-01T00:00:00.000Z",
        },
        t,
      );
      expect(noRequest).toBe(t("agents.activity.read_request.none"));
    },
  );
  test.each(["en", "zh-CN"] as const)(
    "unsuccessful Note creation never says it was written in %s",
    async (language) => {
      const { activityWords } = await import("../../src/renderer/src/components/agents/agentWords");
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate(language, key, params);
      const base = {
        id: "a",
        pairingId: "p",
        tool: "create_mind" as const,
        summary: "Harbour",
        problem: "invalid" as const,
        count: null,
        request: null,
        documentIds: [],
        effects: [],
        durationMs: 0,
        at: "2026-01-01T00:00:00.000Z",
      };
      for (const outcome of ["refused", "failed"] as const) {
        for (const writeProblem of [undefined, "no-folders"] as const) {
          const line = activityWords(
            { ...base, outcome, ...(writeProblem && { writeProblem }) },
            t,
          );
          expect(line).toContain(
            language === "en" ? "Didn’t write the note “Harbour”" : "没有新建笔记“Harbour”",
          );
          expect(line).not.toContain(language === "en" ? "Wrote the note" : "新建了笔记");
          if (!writeProblem && outcome === "refused")
            expect(line).toContain(language === "en" ? "Refused:" : "已拒绝：");
        }
      }
      expect(activityWords({ ...base, outcome: "done" }, t)).toContain(
        language === "en" ? "Wrote the note “Harbour”" : "新建了笔记“Harbour”",
      );
      expect(activityWords({ ...base, tool: "propose_changes", outcome: "refused" }, t)).toContain(
        language === "en" ? "Proposed changes to “Harbour”" : "对“Harbour”提出了修改",
      );
    },
  );
  test.each(["en", "zh-CN"] as const)(
    "each refused step and its activity retain their own reason in %s",
    async (language) => {
      const { activityWords } = await import("../../src/renderer/src/components/agents/agentWords");
      const { stepText } = await import("../../src/renderer/src/components/noteAsk/StepRows");
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        en(language, key, params);
      const reasons = ["table-align", "no-folders", "declined"] as const;
      const lines = reasons.map((reason) => t(`noteColumn.writeProblem.${reason}`));
      expect(new Set(lines).size).toBe(3);
      for (let i = 0; i < reasons.length; i++) {
        const reason = reasons[i];
        const step = {
          kind: "call" as const,
          tool: "create_mind" as const,
          summary: "",
          done: false,
          writeProblem: reason,
        };
        const activity = {
          id: "a",
          pairingId: "p",
          tool: "create_mind" as const,
          summary: "",
          outcome: "refused" as const,
          problem: "invalid" as const,
          writeProblem: reason,
          count: null,
          request: null,
          documentIds: [],
          effects: [],
          durationMs: 0,
          at: "2026-01-01T00:00:00.000Z",
        };
        expect(stepText(step, t, false)).toContain(lines[i]);
        expect(activityWords(activity, t)).toContain(lines[i]);
      }
    },
  );
  test("the figure reason says a calculated number", () => {
    expect(translate("en", "noteColumn.writeProblem.figure")).toContain("calculated number");
  });
  test.each([
    [
      "table",
      "The AI’s change to a table couldn’t be applied. Tell it which table and what to change.",
      "AI 对表格的修改未能写入。请告诉 AI 要改哪个表格、改什么。",
    ],
    [
      "citation",
      "The AI couldn’t place a Citation, footnote or number. Ask it to reread the text and try again.",
      "AI 未能放入引用、脚注或数字。请让 AI 重新读取文字后再试。",
    ],
    [
      "unavailable",
      "The AI couldn’t access the Folder, note or source it needs. Check what’s shared, then try again.",
      "AI 无法访问所需的文件夹、笔记或来源。检查共享范围后再试。",
    ],
    [
      "too-many",
      "This AI wrote too many notes in the last hour. Try again later.",
      "这个 AI 一小时内写的笔记太多。请稍后再试。",
    ],
  ] as const)("%s explains the problem and next step", (reason, english, chinese) => {
    expect(translate("en", `noteColumn.writeProblem.${reason}`)).toBe(english);
    expect(translate("zh-CN", `noteColumn.writeProblem.${reason}`)).toBe(chinese);
  });
});
