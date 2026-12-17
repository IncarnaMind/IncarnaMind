/**
 * OpenCode hosted-model picker description, connect/consent disclosure copy, and model
 * classification helper (#3653, ADR-0022).
 */
import { describe, expect, test } from "vitest";
import type { Language } from "../../src/core/language";
import { sendsAgain } from "../../src/renderer/src/components/noteAsk/sendsAgain";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { consentPurposeKey, modelDescriptionOf } from "../../src/renderer/src/opencodeHosted";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { isOpenCodeHostedModel } from "../../src/shared/opencodeModel";

const translatorFor = (language: Language) => (key: MessageKey, params?: MessageParams) =>
  translate(language, key, params);

describe("OpenCode hosted-model detection", () => {
  // protects=isOpenCodeHostedModel detects opencode/* (case-insensitive) and returns false for user providers or malformed names; fails_when=an opencode/* model is missed or a user provider is misclassified
  test("classifies opencode/* and user-provider models accurately", () => {
    expect(isOpenCodeHostedModel("opencode/big-pickle")).toBe(true);
    expect(isOpenCodeHostedModel("OpenCode/glm-4.7-free")).toBe(true);
    expect(isOpenCodeHostedModel("  opencode/gpt-5-nano  ")).toBe(true);
    expect(isOpenCodeHostedModel("opencode/")).toBe(false);
    expect(isOpenCodeHostedModel("/big-pickle")).toBe(false);
    expect(isOpenCodeHostedModel("mystery-model")).toBe(false);
    expect(isOpenCodeHostedModel("")).toBe(false);
    expect(isOpenCodeHostedModel("anthropic/claude-haiku-5-5")).toBe(false);
    expect(isOpenCodeHostedModel("openai/gpt-5")).toBe(false);
    expect(isOpenCodeHostedModel("ollama/llama3")).toBe(false);
  });
});

describe("OpenCode connect/consent disclosure and NoteModelChoice copy", () => {
  test.each([
    {
      language: "en" as const,
      passages:
        "Passages or the full text read in parts from Documents in shared Folders, with each Document’s name and internal id, each Passage’s location and internal id, nearby Passage ids, search result pages and whether more follow; and the numbers, tables and printed text code works out on this computer from a sheet or CSV file in those Folders",
      minds:
        "The note’s title and internal id, its sentences and their context, and the Document names, locations and quotes already in its Citations; and the numbers code works out on this computer from shared Documents, Folders and notes, never the lists themselves",
    },
    {
      language: "zh-CN" as const,
      passages:
        "共享文件夹中文档的段落或分段读取的全文，每段连同文档名称、内部 ID、位置和段落内部 ID；相邻段落的内部 ID，搜索结果的页码和是否还有更多；代码在这台电脑上处理这些文件夹中的表格或 CSV 文件后给出的数字、表格和打印文字",
      minds:
        "笔记的标题、内部 ID、句子及其上下文，以及已有引用中的文档名称、位置和引文；代码在这台电脑上根据共享文档、文件夹和笔记算出的数字，不含列表本身",
    },
  ])(
    "uses Check disclosure only in the hosted dialog ($language)",
    ({ language, passages, minds }) => {
      expect(translate(language, dataKindKey("hosted-agents", "scoped-passages"))).toBe(passages);
      expect(translate(language, dataKindKey("hosted-agents", "scoped-minds"))).toBe(minds);
      for (const kind of ["scoped-passages", "scoped-minds"] as const) {
        const unchanged = translate(language, `consent.data.${kind}`);
        expect(translate(language, dataKindKey("agents", kind))).toBe(unchanged);
        expect(translate(language, dataKindKey(null, kind))).toBe(unchanged);
      }
    },
  );
  // protects=a tools/list timeout offers Try again while a path OpenCode can't take does not, since sending again can't mend it (#3966); fails_when=unusable-path shows a dead Try again or tools-unavailable loses it
  test("offers Try again for a tools timeout but not for an unusable path", () => {
    expect(sendsAgain("tools-unavailable")).toBe(true);
    expect(sendsAgain("background-stopped")).toBe(true);
    expect(sendsAgain("unusable-path")).toBe(false);
    expect(sendsAgain("bad-config")).toBe(false);
    expect(sendsAgain(null)).toBe(true);
  });

  // protects=where OpenCode is chosen or consented, plain EN/ZH copy states that with no model set up in OpenCode what is sent and read goes to opencode.ai, purpose uses OpenCode's note-only line, bad-config explains invalid JSON, and data kinds resolve to OpenCode wording; fails_when=disclosure omits opencode.ai or falls back to Claude Code wording
  test.each(["en", "zh-CN"] as const)(
    "OpenCode disclosure, purpose, data kinds, and bad-config copy in %s",
    (language) => {
      const t = translatorFor(language);
      expect(t("agents.connect.opencodeServers")).toBe(
        language === "en"
          ? "With no model set up in OpenCode, what you send and what it reads go to OpenCode’s own servers (opencode.ai)."
          : "未在 OpenCode 中设置 AI 模型时，你发送的内容和它读取的内容会发往 OpenCode 自己的服务器（opencode.ai）。",
      );
      expect(t("noteAsk.problem.bad-config")).toBe(
        language === "en"
          ? "OpenCode couldn’t start because OPENCODE_CONFIG_CONTENT isn’t valid JSON."
          : "OpenCode 无法启动：OPENCODE_CONFIG_CONTENT 不是有效的 JSON。",
      );
      expect(t("noteAsk.problem.tools-unavailable", { agent: "OpenCode" })).toBe(
        language === "en"
          ? "OpenCode couldn’t connect to IncarnaMind’s tools, so nothing was sent."
          : "OpenCode 无法连接 IncarnaMind 的工具，没有发送任何内容。",
      );
      expect(t("noteAsk.problem.unusable-path", { agent: "OpenCode" })).toBe(
        language === "en"
          ? "OpenCode can’t run here: a path on this computer has characters it can’t use."
          : "OpenCode 无法在这里运行：这台电脑上的某个路径含有它无法使用的字符。",
      );
      expect(
        t(
          consentPurposeKey({
            id: "hosted-agents",
            service: { id: "agent:oc1", name: "OpenCode", agentClient: "opencode" },
            sends: [],
          }),
        ),
      ).toBe(
        language === "en"
          ? "start OpenCode on this computer when you ask in a note"
          : "在你于笔记底部提问时，在这台电脑上启动 OpenCode",
      );
      expect(
        consentPurposeKey({
          id: "hosted-agents",
          service: { id: "agent:cc1", name: "Claude Code", agentClient: "claude-code" },
          sends: [],
        }),
      ).toBe("consent.flow.hosted-agents.purpose");
      expect(dataKindKey(null, "note-requests", "opencode")).toBe(
        "consent.data.note-requests.opencode",
      );
      expect(dataKindKey(null, "own-ai-context", "opencode")).toBe(
        "consent.data.own-ai-context.opencode",
      );
    },
  );

  // protects=NoteModelChoice shows the localized opencode.ai description for opencode/* models and keeps each user provider's own description; fails_when=an opencode/* model hides its opencode.ai host
  test.each(["en", "zh-CN"] as const)(
    "NoteModelChoice labels opencode/* models as OpenCode's servers in %s",
    (language) => {
      const t = translatorFor(language);
      expect(
        modelDescriptionOf({ value: "opencode/big-pickle", description: "Free model" }, t),
      ).toBe(
        language === "en"
          ? "Runs on OpenCode’s servers (opencode.ai)"
          : "运行在 OpenCode 的服务器（opencode.ai）",
      );
      expect(
        modelDescriptionOf(
          { value: "anthropic/claude-haiku-5-5", description: "Your Anthropic key" },
          t,
        ),
      ).toBe("Your Anthropic key");
    },
  );
});
