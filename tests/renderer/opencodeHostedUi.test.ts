/**
 * OpenCode hosted-model picker description, connect/consent disclosure copy, and model
 * classification helper (#3653, ADR-0022).
 */
import { describe, expect, test } from "vitest";
import { CHECK_RUN_TOOLS, CONVERSATION_TOOLS } from "../../src/core/agents/askedChecks";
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
        "The names, kinds and opening text of waiting Documents, their version and the names and ids of available Folders and Tags. Passages from Documents in the chosen Folders, each with its Document’s name and internal id, its location and its own internal id; when it reads around a passage, the internal ids of the passages next to it; for a search, which page of results it is and whether more follow; and what IncarnaMind works out for it on this computer from numbers it quotes, or with code over a sheet or CSV file in those Folders (the figures, tables and printed text the code gives)",
    },
    {
      language: "zh-CN" as const,
      passages:
        "待处理文档的名称、类型、开头的文字和版本，以及可选文件夹和标签的名称和内部 ID。所选文件夹中文档的段落，每段连同文档名称和内部 ID、位置及该段的内部 ID；读取某段前后内容时，还会发送相邻段落的内部 ID；搜索时还会发送结果的页码和是否还有更多；以及 IncarnaMind 在这台电脑上为它推算的结果：根据它引用的数字推算，或用代码处理这些文件夹中的表格或 CSV 文件（代码给出的数字、表格和打印的文字）",
    },
  ])(
    "discloses both Check and conversation data in the hosted dialog ($language)",
    ({ language, passages }) => {
      expect(CHECK_RUN_TOOLS).toEqual([
        "check_mind_yourself",
        "search",
        "read_passages",
        "cite",
        "run_analysis",
        "report_check",
      ]);
      expect(CONVERSATION_TOOLS).toContain("list_sorting");
      expect(CHECK_RUN_TOOLS).not.toContain("list_sorting");
      expect(translate(language, dataKindKey("hosted-agents", "scoped-passages"))).toBe(passages);
      for (const kind of ["scoped-passages", "scoped-minds"] as const) {
        const unchanged = translate(language, `consent.data.${kind}`);
        expect(translate(language, dataKindKey("agents", kind))).toBe(unchanged);
        expect(translate(language, dataKindKey(null, kind))).toBe(unchanged);
      }
      expect(dataKindKey("hosted-agents", "scoped-minds")).toBe("consent.data.scoped-minds");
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
