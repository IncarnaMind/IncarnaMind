/**
 * OpenCode hosted-model consent UI, model-picker description, Settings › Privacy client mapping,
 * and model-classification helper (#3653, ADR-0022).
 */
import { describe, expect, test } from "vitest";
import type { Language } from "../../src/core/language";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import {
  consentPurposeKey,
  modelDescriptionOf,
  openCodeHostedConsentBody,
} from "../../src/renderer/src/opencodeHosted";
import { agentClientOf } from "../../src/renderer/src/privacyServices";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import {
  isOpenCodeHostedModel,
  needsOpenCodeHostedConsent,
  OPENCODE_HOSTED_SERVICE,
} from "../../src/shared/opencodeModel";

const translatorFor = (language: Language) => (key: MessageKey, params?: MessageParams) =>
  translate(language, key, params);

describe("OpenCode hosted-model detection", () => {
  // protects=only explicit non-opencode provider/model pairs bypass hosted-model consent; opencode/*, empty, and unnamed-provider models all fail closed and ask first; fails_when=an opencode/* model, blank string, or providerless name skips consent, or a user provider triggers it
  test("classifies hosted, missing, unknown-provider, and user-provider models accurately", () => {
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

    expect(needsOpenCodeHostedConsent("opencode/big-pickle")).toBe(true);
    expect(needsOpenCodeHostedConsent("OPENCODE/big-pickle")).toBe(true);
    expect(needsOpenCodeHostedConsent("")).toBe(true);
    expect(needsOpenCodeHostedConsent("   ")).toBe(true);
    expect(needsOpenCodeHostedConsent("mystery-model")).toBe(true);
    expect(needsOpenCodeHostedConsent("opencode/")).toBe(true);
    expect(needsOpenCodeHostedConsent("/big-pickle")).toBe(true);
    expect(needsOpenCodeHostedConsent("anthropic/ ")).toBe(true);
    expect(needsOpenCodeHostedConsent("anthropic/claude-haiku-5-5")).toBe(false);
    expect(needsOpenCodeHostedConsent("openai/gpt-5")).toBe(false);
    expect(needsOpenCodeHostedConsent("ollama/llama3")).toBe(false);
    expect(needsOpenCodeHostedConsent("test-provider/sol-2")).toBe(false);
  });
});

describe("OpenCode hosted-model ConsentDialog, NoteModelChoice, and PrivacyServices copy", () => {
  // protects=ConsentDialog shows the exact EN/ZH sentence for opencode/*, unknown-provider, and empty models, plus Don't send/Send buttons and provider-needed problem copy; fails_when=a model variant falls back to generic wording or omits opencode.ai
  test.each(["en", "zh-CN"] as const)(
    "ConsentDialog hosted-model copy branches cleanly in %s",
    (language) => {
      const t = translatorFor(language);
      expect(openCodeHostedConsentBody("opencode/big-pickle", t)).toBe(
        language === "en"
          ? "OpenCode will use opencode/big-pickle, which runs on OpenCode’s own servers (opencode.ai)."
          : "OpenCode 将使用 opencode/big-pickle，该模型运行在 OpenCode 自己的服务器（opencode.ai）上。",
      );
      expect(openCodeHostedConsentBody("mystery-model", t)).toBe(
        language === "en"
          ? "OpenCode will use mystery-model, which may run on OpenCode’s own servers (opencode.ai)."
          : "OpenCode 将使用 mystery-model，该模型可能运行在 OpenCode 自己的服务器（opencode.ai）上。",
      );
      expect(openCodeHostedConsentBody("", t)).toBe(
        language === "en"
          ? "OpenCode didn’t say which model it will use, so it may run on OpenCode’s own servers (opencode.ai)."
          : "OpenCode 未说明要使用哪个模型，请求可能会发往 OpenCode 自己的服务器（opencode.ai）。",
      );
      expect(openCodeHostedConsentBody(undefined, t)).toBe(openCodeHostedConsentBody("", t));
      expect(t("consent.dialog.opencodeHosted.title")).toBe(
        language === "en"
          ? "Send this request to OpenCode’s servers?"
          : "将此请求发送到 OpenCode 的服务器？",
      );
      expect(t("consent.dialog.opencodeHosted.sends")).toBe(
        language === "en"
          ? "Your request and what it reads from your Documents go there."
          : "你的请求以及它从你的文档中读取的内容会发往那里。",
      );
      expect(t("consent.dialog.opencodeHosted.decline")).toBe(
        language === "en" ? "Don’t send" : "不发送",
      );
      expect(t("consent.dialog.opencodeHosted.allow")).toBe(language === "en" ? "Send" : "发送");
      expect(t("noteAsk.problem.provider-needed")).toBe(
        language === "en"
          ? "Nothing was sent — set up your own provider in OpenCode with opencode auth login."
          : "未发送任何内容：请先在 OpenCode 中配置你自己的模型服务（opencode auth login）。",
      );
      expect(t("noteAsk.problem.bad-config")).toBe(
        language === "en"
          ? "OpenCode couldn’t start because OPENCODE_CONFIG_CONTENT isn’t valid JSON."
          : "OpenCode 无法启动：OPENCODE_CONFIG_CONTENT 不是有效的 JSON。",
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

  // protects=PrivacyServices resolves opencode-hosted rows loaded from SQL (without agentClient) to OpenCode's own data-kind wording; fails_when=Settings › Privacy falls back to Claude Code's wording for OpenCode (opencode.ai)
  test("PrivacyServices maps persisted opencode-hosted rows to OpenCode wording", () => {
    const fromSql = { id: OPENCODE_HOSTED_SERVICE.id };
    const client = agentClientOf(fromSql);
    expect(client).toBe("opencode");
    expect(dataKindKey(null, "note-requests", client)).toBe("consent.data.note-requests.opencode");
    expect(dataKindKey(null, "own-ai-context", client)).toBe(
      "consent.data.own-ai-context.opencode",
    );
    expect(agentClientOf({ id: "agent:1", agentClient: "codex" })).toBe("codex");
    expect(agentClientOf({ id: "https://api.openai.com" })).toBeUndefined();
  });
});
