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
});
