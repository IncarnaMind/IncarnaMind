import { describe, expect, test } from "vitest";
import type { ChatProviderKind, ProviderErrorKind } from "../../src/core/api";
import { billingUrlOf, catalogProvider } from "../../src/core/providers/catalog/providers";
import { SIGN_IN_ROUTES } from "../../src/core/providers/signInRoutes";
import { readinessKey } from "../../src/renderer/src/components/providers/shared";
import {
  ANSWER_PROBLEMS,
  answerProblem,
  failedAnswerLine,
  providerById,
  serviceNameOf,
} from "../../src/renderer/src/problems";
import { settingsPages } from "../../src/renderer/src/settingsPages";
import { withoutScanBrackets } from "../../src/shared/blockJson";
import { type MessageKey, translate } from "../../src/shared/i18n";
import { en } from "../../src/shared/i18n/en";
import { saveFailureReason } from "../../src/shared/systemReasons";

const KINDS: ProviderErrorKind[] = [
  "auth",
  "api-key-unreadable",
  "model",
  "rate-limit",
  "network",
  "provider",
  "refused",
  "out-of-credit",
  "region",
  "consent-declined",
  "consent-revoked",
  "local-mode",
  "ollama-not-running",
  "data-retention",
  "not-signed-in",
  "plan-limit",
  "blocked",
  "too-long",
  "window-too-small",
  "cost-cap",
  "no-answer",
  "cut-short",
  "cut-short-small-window",
  "unknown",
];

describe("a failed Answer's problem line", () => {
  test("every kind of provider error has a line", () => {
    expect(Object.keys(ANSWER_PROBLEMS).sort()).toEqual([...KINDS].sort());
  });

  test("offers at most one action: a page of Settings, trying again, a provider's page, signing in, turning local mode off, Ollama, or nothing", () => {
    for (const kind of KINDS) {
      const { fix } = ANSWER_PROBLEMS[kind];
      if (fix.kind === "settings") expect(settingsPages).toContain(fix.page);
      if (fix.kind === "link") expect(fix.url).toMatch(/^https:\/\//);
      expect(["settings", "retry", "link", "sign-in", "local-mode", "ollama", "none"]).toContain(
        fix.kind,
      );
    }
  });

  test("none sends the User to Connectors or Skills, which are not listed while no model is set up (#3537)", () => {
    for (const kind of KINDS) {
      const { fix } = ANSWER_PROBLEMS[kind];
      if (fix.kind === "settings") expect(["connectors", "skills"], kind).not.toContain(fix.page);
    }
  });

  test("local mode stopping an Answer offers to allow cloud models, never a new model or a company's settings (#3767)", () => {
    expect(ANSWER_PROBLEMS["local-mode"].fix).toEqual({
      kind: "local-mode",
      label: "localMode.turnOff",
    });
  });

  test("local mode stopping an Answer says everything stays on this computer, in both languages", () => {
    const { line } = ANSWER_PROBLEMS["local-mode"];
    expect(translate("en", line)).toBe("Stopped: everything stays on this computer");
    expect(translate("zh-CN", line)).toBe("已停止：所有内容都留在这台电脑上");
  });

  test("turning off sending while an Answer is written says so, naming the service, in both languages, with nothing to press", () => {
    const { line, fix } = ANSWER_PROBLEMS["consent-revoked"];
    expect(fix).toEqual({ kind: "none" });
    expect(translate("en", line, { service: "OpenAI" })).toBe(
      "Stopped: you turned off sending to OpenAI",
    );
    expect(translate("zh-CN", line, { service: "OpenAI" })).toBe(
      "已停止：你关闭了向 OpenAI 发送内容",
    );
  });

  test("Ollama not running says so in both languages, and its fix is Ollama's own (open it or get it)", () => {
    expect(ANSWER_PROBLEMS["ollama-not-running"]).toEqual({
      line: "answer.error.ollama-not-running",
      fix: { kind: "ollama", label: "localModel.open" },
    });
    expect(translate("en", "answer.error.ollama-not-running")).toBe(
      "Ollama isn’t running on this computer",
    );
    expect(translate("zh-CN", "answer.error.ollama-not-running")).toBe(
      "Ollama 没有在这台电脑上运行",
    );
    expect(translate("en", "localModel.open")).toBe("Open Ollama");
    expect(translate("en", "providers.ollama.get")).toBe("Get Ollama");
    expect(translate("zh-CN", "localModel.open")).toBe("打开 Ollama");
    expect(translate("zh-CN", "providers.ollama.get")).toBe("下载 Ollama");
  });

  test("an ended ChatGPT sign-in offers to sign in again, right from the Answer", () => {
    expect(ANSWER_PROBLEMS["not-signed-in"].fix).toEqual({
      kind: "sign-in",
      label: "answer.error.signIn",
    });
  });

  test("a reached ChatGPT plan limit offers Manage usage, ChatGPT's own page for it", () => {
    expect(ANSWER_PROBLEMS["plan-limit"].fix).toEqual({
      kind: "link",
      url: "https://chatgpt.com/settings/usage",
      label: "answer.error.manageUsage",
    });
  });

  test("the monthly cap says the run stopped and could go over the cap, in both languages", () => {
    expect(ANSWER_PROBLEMS["cost-cap"]).toEqual({
      line: "answer.error.cost-cap",
      fix: { kind: "settings", page: "ai", at: "spending-cap", label: "answer.error.changeCap" },
    });
    expect(translate("en", "answer.error.cost-cap")).toBe(
      "Stopped: this could go over your monthly cap",
    );
    expect(translate("zh-CN", "answer.error.cost-cap")).toBe("已停止：这可能会超出你的每月上限");
    expect(translate("en", "run.stopped.cost-cap")).toBe(
      "Stopped: this could go over your monthly cap",
    );
    expect(translate("zh-CN", "run.stopped.cost-cap")).toBe("已停止：这可能会超出你的每月上限");
    expect(translate("en", "claim.reason.cost-cap")).toBe(
      "Not checked: this could go over your monthly cap.",
    );
    expect(translate("zh-CN", "claim.reason.cost-cap")).toBe("未核对：这可能会超出你的每月上限。");
    expect(translate("en", "answer.error.changeCap")).toBe("Change cap");
  });

  test("an unreachable local server blames the server or address, never the internet", () => {
    const local = answerProblem("network", "openai-compatible", false, { local: true });
    expect(local).toEqual({
      line: "answer.error.network.local",
      fix: { kind: "retry", label: "answer.error.retry" },
    });
    expect(translate("en", local.line, { service: "Local server" })).toBe(
      "Couldn’t reach Local server. The server isn’t running or the address is wrong",
    );
    expect(translate("zh-CN", local.line, { service: "本地服务器" })).toBe(
      "无法连接 本地服务器，服务器未运行或地址有误",
    );
    const hosted = answerProblem("network", "openai", false, { local: false });
    expect(hosted.line).toBe("answer.error.network");
  });

  test("a reply with no text says so, and offers Try again, in both languages", () => {
    expect(ANSWER_PROBLEMS["no-answer"]).toEqual({
      line: "answer.error.no-answer",
      fix: { kind: "retry", label: "answer.error.retry" },
    });
    expect(translate("en", "answer.error.no-answer")).toBe("The model sent no Answer");
    expect(translate("zh-CN", "answer.error.no-answer")).toBe("模型没有给出回答");
  });

  test("a sign-in route's plain line never names ChatGPT, nor offers its sign-in or usage page", () => {
    for (const route of ["claude-account", "copilot"] as const) {
      for (const kind of KINDS) {
        const { line, fix } = answerProblem(kind, route);
        expect(["sign-in", "link"]).not.toContain(fix.kind);
        for (const language of ["en", "zh-CN"] as const) {
          expect(translate(language, line)).not.toMatch(/ChatGPT|OpenAI/);
        }
      }
    }
  });

  test("a sign-in route's Answer gets the route's own line only where this build signs in with it", () => {
    expect(failedAnswerLine("blocked", "copilot", "policy-blocked", true)).toEqual({
      kind: "route",
      route: "copilot",
      words: SIGN_IN_ROUTES.copilot.problems["policy-blocked"],
    });
    const notOffered = failedAnswerLine("blocked", "copilot", "policy-blocked", false);
    expect(notOffered.kind).toBe("plain");
  });

  test("a route's Answer whose provider is gone or not loaded yet never gets ChatGPT's line or sign-in", () => {
    for (const kind of ["not-signed-in", "plan-limit", "blocked"] as const) {
      const shown = failedAnswerLine(kind, undefined, "signed-out", true);
      if (shown.kind !== "plain") throw new Error("A route's line with no route known.");
      expect(translate("en", shown.problem.line)).not.toMatch(/ChatGPT|OpenAI/);
      expect(["sign-in", "link"]).not.toContain(shown.problem.fix.kind);
    }
    expect(failedAnswerLine("not-signed-in", "chatgpt", null, false)).toEqual({
      kind: "plain",
      problem: ANSWER_PROBLEMS["not-signed-in"],
    });
  });

  test("an Ollama Cloud allowance used up is managed on Ollama's own page", () => {
    expect(answerProblem("plan-limit", "ollama")).toEqual({
      line: "answer.error.plan-limit.ollama",
      fix: { kind: "link", url: "https://ollama.com/settings", label: "answer.error.manageUsage" },
    });
    expect(answerProblem("plan-limit", "chatgpt")).toBe(ANSWER_PROBLEMS["plan-limit"]);
    expect(answerProblem("plan-limit", undefined)).toBe(ANSWER_PROBLEMS["plan-limit"]);
  });

  test("an account out of credit is sent to the provider's own billing page, when the catalog has one, in both languages", () => {
    const billing = (id: string, endpoint?: string) => {
      const provider = catalogProvider(id);
      return provider && billingUrlOf(provider, endpoint);
    };
    expect(billing("anthropic")).toBe("https://platform.claude.com/settings/billing");
    expect(billing("kimi", "cn")).toBe("https://platform.kimi.com/console");
    expect(billing("kimi", "intl")).toBe("https://platform.kimi.ai/console");
    const url = billing("openai");
    if (!url) throw new Error("OpenAI has a billing page.");
    const problem = answerProblem("out-of-credit", "openai", false, { billingUrl: url });
    expect(problem.fix).toEqual({ kind: "link", url, label: "answer.error.addCredit" });
    expect(translate("en", "answer.error.addCredit")).toBe("Add credit");
    expect(translate("zh-CN", "answer.error.addCredit")).toBe("充值");
    // No page known: the only help is another model.
    expect(billing("google")).toBeUndefined();
    expect(answerProblem("out-of-credit", "google")).toBe(ANSWER_PROBLEMS["out-of-credit"]);
    expect(
      failedAnswerLine("out-of-credit", "anthropic", null, false, { billingUrl: url }),
    ).toMatchObject({
      kind: "plain",
      problem: { fix: { kind: "link", url } },
    });
  });

  test("a model on this computer is never out of credit nor refused by a region; it is refused, and another model may take it", () => {
    for (const kind of ["out-of-credit", "region"] as const) {
      expect(answerProblem(kind, "ollama", false, { local: true })).toBe(ANSWER_PROBLEMS.refused);
      expect(
        answerProblem(kind, "openai-compatible", false, {
          local: true,
          billingUrl: "https://example.com/billing",
        }),
      ).toBe(ANSWER_PROBLEMS.refused);
      expect(answerProblem(kind, "openai", false, { local: false }).line).toBe(
        `answer.error.${kind}`,
      );
    }
  });

  test("a hosted model's too-long line doesn't blame the Question, and offers another model; a local one keeps Shorten it", () => {
    const hosted = answerProblem("too-long", "anthropic", false, { local: false });
    expect(hosted.fix).toEqual({
      kind: "settings",
      page: "ai",
      label: "answer.error.chooseModel",
    });
    expect(translate("en", hosted.line, { model: "Claude Haiku 5.5" })).toBe(
      "This is too long for Claude Haiku 5.5",
    );
    expect(translate("zh-CN", hosted.line, { model: "Claude Haiku 5.5" })).toBe(
      "内容太长，超出了 Claude Haiku 5.5 的上限",
    );
    expect(answerProblem("too-long", "ollama", false, { local: true })).toBe(
      ANSWER_PROBLEMS["too-long"],
    );
    expect(answerProblem("too-long", "ollama")).toBe(ANSWER_PROBLEMS["too-long"]);
  });

  // protects=a window too small says so where it was asked, local or hosted, in both languages, and offers another model, never a shorter Question: the assistant names the assistant, a Question names your Documents and the Question, anywhere else (a press, a check's run, the Models health line) the short-request sentence; fails_when=a line tells the User to shorten the Question, names the wrong place, or offers Retry; no_claim=which places reach it, which the core's tests show.
  test("a window too small: one line for each place it was asked, local and hosted (#3045)", () => {
    const words = (asked: "assistant" | "question" | "none", local: boolean) => {
      const { line, fix } = answerProblem(
        "window-too-small",
        local ? "ollama" : "openrouter",
        false,
        {
          local,
          asked,
        },
      );
      expect(fix).toEqual({ kind: "settings", page: "ai", label: "answer.error.chooseModel" });
      return (["en", "zh-CN"] as const).map((language) =>
        translate(language, line, { model: "Qwen 3.5 9B" }),
      );
    };
    expect(words("assistant", true)).toEqual([
      "Qwen 3.5 9B’s context window on this computer is too small for the assistant, however short the Question.",
      "在这台电脑上，Qwen 3.5 9B 的上下文窗口太小，助手用不了它，问题再短也不行。",
    ]);
    expect(words("assistant", false)).toEqual([
      "Qwen 3.5 9B’s context window is too small for the assistant, however short the Question.",
      "Qwen 3.5 9B 的上下文窗口太小，助手用不了它，问题再短也不行。",
    ]);
    expect(words("question", true)).toEqual([
      "Qwen 3.5 9B’s context window on this computer is too small to read your Documents, however short the Question.",
      "在这台电脑上，Qwen 3.5 9B 的上下文窗口太小，读不了你的文档，问题再短也不行。",
    ]);
    expect(words("question", false)).toEqual([
      "Qwen 3.5 9B’s context window is too small to read your Documents, however short the Question.",
      "Qwen 3.5 9B 的上下文窗口太小，读不了你的文档，问题再短也不行。",
    ]);
    expect(words("none", true)).toEqual([
      "Qwen 3.5 9B’s context window on this computer is too small for even a short request.",
      "在这台电脑上，Qwen 3.5 9B 的上下文窗口太小，连很短的请求都放不下。",
    ]);
    expect(words("none", false)).toEqual([
      "Qwen 3.5 9B’s context window is too small for even a short request.",
      "Qwen 3.5 9B 的上下文窗口太小，连很短的请求都放不下。",
    ]);
    // Where it was asked isn't known (the Models health line): the short-request sentence.
    expect(answerProblem("window-too-small", "ollama", false, { local: true }).line).toBe(
      "answer.error.window-too-small.none",
    );
  });

  // protects=a reply cut at the room the app lowered for a small window offers another model, local or hosted, in both languages, while a reply cut at the model's whole cap keeps today's line and Retry; fails_when=the lowered one offers Retry, or the whole-cap one changes; no_claim=when the cap is lowered, which the core's tests show.
  test("a reply cut at a lowered cap offers another model; one cut at the whole cap, Retry (#3045)", () => {
    const local = answerProblem("cut-short-small-window", "ollama", false, { local: true });
    const hosted = answerProblem("cut-short-small-window", "openrouter", false, { local: false });
    for (const { fix } of [local, hosted]) {
      expect(fix).toEqual({ kind: "settings", page: "ai", label: "answer.error.chooseModel" });
    }
    const say = (line: MessageKey) =>
      (["en", "zh-CN"] as const).map((language) =>
        translate(language, line, { model: "Qwen 3.5 9B" }),
      );
    expect(say(local.line)).toEqual([
      "Qwen 3.5 9B has little room to write on this computer, so its reply was cut short.",
      "在这台电脑上，Qwen 3.5 9B 能写的篇幅很小，回复被截断了。",
    ]);
    expect(say(hosted.line)).toEqual([
      "Qwen 3.5 9B has little room to write, so its reply was cut short.",
      "Qwen 3.5 9B 能写的篇幅很小，回复被截断了。",
    ]);
    expect(answerProblem("cut-short", "ollama", false, { local: true })).toBe(
      ANSWER_PROBLEMS["cut-short"],
    );
    expect(ANSWER_PROBLEMS["cut-short"].fix.kind).toBe("retry");
  });

  // protects=a selection too long to go with the Question at a small window says the selected text is too long and offers another model, local or hosted, in both languages, while a Question too long on its own keeps today's line; fails_when=it tells the User to shorten the Question, offers no action, or today's line changes; no_claim=when it is the selection, which the core's tests show.
  test("a selection too long: its own line and another model; a Question too long keeps today's (#3045)", () => {
    const local = answerProblem("too-long", "ollama", false, { local: true, tooLong: "selection" });
    const hosted = answerProblem("too-long", "openrouter", false, {
      local: false,
      tooLong: "selection",
    });
    for (const { fix } of [local, hosted]) {
      expect(fix).toEqual({ kind: "settings", page: "ai", label: "answer.error.chooseModel" });
    }
    expect([
      translate("en", "answer.error.chooseModel"),
      translate("zh-CN", "answer.error.chooseModel"),
    ]).toEqual(["Choose another model", "换一个模型"]);
    const say = (line: MessageKey) =>
      (["en", "zh-CN"] as const).map((language) =>
        translate(language, line, { model: "Qwen 3.5 9B" }),
      );
    expect(say(local.line)).toEqual([
      "The selected text is too long for Qwen 3.5 9B on this computer. Select less, or choose another model.",
      "选中的文字太长，在这台电脑上 Qwen 3.5 9B 放不下。请少选一些，或换一个模型。",
    ]);
    expect(say(hosted.line)).toEqual([
      "The selected text is too long for Qwen 3.5 9B. Select less, or choose another model.",
      "选中的文字太长，Qwen 3.5 9B 放不下。请少选一些，或换一个模型。",
    ]);
    expect(answerProblem("too-long", "ollama", false, { local: true })).toBe(
      ANSWER_PROBLEMS["too-long"],
    );
    expect(answerProblem("too-long", "openrouter", false, { local: false }).line).toBe(
      "answer.error.too-long.hosted",
    );
  });

  test("what the User can fix in Settings opens the page that fixes it", () => {
    expect(ANSWER_PROBLEMS.auth.fix).toMatchObject({ kind: "settings", page: "ai" });
    expect(ANSWER_PROBLEMS.model.fix).toMatchObject({ kind: "settings", page: "ai" });
    // A declined data flow is allowed again on the Privacy page.
    expect(ANSWER_PROBLEMS["consent-declined"].fix).toMatchObject({
      kind: "settings",
      page: "privacy",
    });
  });

  test("a limit or a lost connection is tried again; a Question too long for the model is not", () => {
    for (const kind of ["rate-limit", "network", "provider", "unknown"] as const) {
      expect(ANSWER_PROBLEMS[kind].fix.kind).toBe("retry");
    }
    expect(ANSWER_PROBLEMS["too-long"].fix.kind).toBe("none");
  });

  test("each way an Answer fails says why, with the action that fits, in both languages (#1487)", () => {
    const service = { model: "claude-haiku-5-5", service: "Anthropic" };
    const shown = (kind: ProviderErrorKind, language: "en" | "zh-CN") => {
      const { line, fix } = ANSWER_PROBLEMS[kind];
      return [
        translate(language, line, service),
        fix.kind === "none" ? "" : translate(language, fix.label),
      ];
    };
    expect(shown("network", "en")).toEqual([
      "Couldn’t reach Anthropic. Check your internet connection",
      "Try again",
    ]);
    expect(shown("rate-limit", "en")).toEqual([
      "Anthropic is limiting requests right now",
      "Try again",
    ]);
    expect(shown("auth", "en")).toEqual([
      "The key for claude-haiku-5-5 was refused",
      "Check the key",
    ]);
    expect(shown("api-key-unreadable", "en")).toEqual([
      "The saved key for claude-haiku-5-5 can’t be read",
      "Check the key",
    ]);
    expect(shown("refused", "en")).toEqual([
      "Anthropic refused this request",
      "Choose another model",
    ]);
    expect(shown("out-of-credit", "en")).toEqual(["No credit on this key", "Choose another model"]);
    expect(shown("region", "en")).toEqual([
      "Anthropic doesn’t accept requests from your region",
      "Choose another model",
    ]);
    expect(shown("no-answer", "en")).toEqual(["The model sent no Answer", "Try again"]);
    expect(shown("provider", "en")).toEqual(["Anthropic ran into a problem", "Try again"]);
    expect(shown("unknown", "en")).toEqual(["Something went wrong with Anthropic", "Try again"]);

    expect(shown("network", "zh-CN")).toEqual(["无法连接 Anthropic，请检查网络连接", "重试"]);
    expect(shown("rate-limit", "zh-CN")).toEqual(["Anthropic 暂时限制了请求", "重试"]);
    expect(shown("auth", "zh-CN")).toEqual(["claude-haiku-5-5 的密钥被拒绝了", "检查密钥"]);
    expect(shown("api-key-unreadable", "zh-CN")).toEqual([
      "无法读取已保存的 claude-haiku-5-5 密钥",
      "检查密钥",
    ]);
    expect(shown("refused", "zh-CN")).toEqual(["Anthropic 拒绝了这个请求", "换一个模型"]);
    expect(shown("out-of-credit", "zh-CN")).toEqual(["这个密钥没有额度", "换一个模型"]);
    expect(shown("region", "zh-CN")).toEqual([
      "Anthropic 不接受来自你所在地区的请求",
      "换一个模型",
    ]);
    expect(shown("no-answer", "zh-CN")).toEqual(["模型没有给出回答", "重试"]);
    expect(shown("provider", "zh-CN")).toEqual(["Anthropic 出错了", "重试"]);
    expect(shown("unknown", "zh-CN")).toEqual(["Anthropic 出了问题，原因不明", "重试"]);
    expect(ANSWER_PROBLEMS.refused.fix).toEqual({
      kind: "settings",
      page: "ai",
      label: "answer.error.chooseModel",
    });
  });

  test("the line is one short sentence in both languages, naming the model where it can", () => {
    const labels = (language: "en" | "zh-CN") =>
      KINDS.map((kind) => {
        const { line, fix } = ANSWER_PROBLEMS[kind];
        const words = translate(language, line, { model: "claude-sonnet-5.5", service: "OpenAI" });
        const label = fix.kind === "none" ? "" : translate(language, fix.label);
        return { kind, words, label };
      });
    for (const language of ["en", "zh-CN"] as const) {
      for (const { kind, words, label } of labels(language)) {
        expect(words, `${language} ${kind}`).not.toMatch(/\{/);
        // No full stop, so the action follows on the same line; but data retention and too long are
        // two sentences, the second what to do, and a small window's lines are full sentences (#3045).
        if (
          kind !== "data-retention" &&
          kind !== "too-long" &&
          kind !== "window-too-small" &&
          kind !== "cut-short-small-window"
        ) {
          expect(words, `${language} ${kind}`).not.toMatch(/[.。]$/);
        }
        if (ANSWER_PROBLEMS[kind].fix.kind !== "none") expect(label).not.toBe("");
      }
    }
    expect(translate("en", ANSWER_PROBLEMS.auth.line, { model: "claude-sonnet-5.5" })).toBe(
      "The key for claude-sonnet-5.5 was refused",
    );
    expect(translate("en", ANSWER_PROBLEMS.network.line, { model: "m", service: "OpenAI" })).toBe(
      "Couldn’t reach OpenAI. Check your internet connection",
    );
    expect(
      translate("zh-CN", ANSWER_PROBLEMS.network.line, { model: "m", service: "OpenAI" }),
    ).toBe("无法连接 OpenAI，请检查网络连接");
    expect(translate("zh-CN", ANSWER_PROBLEMS.auth.line, { model: "claude-sonnet-5.5" })).toContain(
      "claude-sonnet-5.5",
    );
  });
});

describe("why a file couldn't be saved", () => {
  const key = (message: string): MessageKey | null => saveFailureReason(message)?.key ?? null;

  test.each([
    ["EACCES: permission denied, open '/Library/x.docx'", "export.failed.readOnly"],
    ["EROFS: read-only file system, open '/Volumes/x/a.docx'", "export.failed.readOnly"],
    ["EPERM: operation not permitted, open '/x/a.docx'", "export.failed.readOnly"],
    ["attempt to write a readonly database", "export.failed.dataNotWritable"],
    ["ENOSPC: no space left on device, write", "export.failed.full"],
    ["EDQUOT: disk quota exceeded", "export.failed.full"],
    ["database or disk is full", "export.failed.full"],
    ["EIO: i/o error, write", "export.failed.diskError"],
    ["disk I/O error", "export.failed.diskError"],
    ["database is locked", "export.failed.busy"],
    ["database is busy", "export.failed.busy"],
    ["EBUSY: resource busy or locked, open '/x/EACCES.docx'", "export.failed.fileBusy"],
    ["EBUSY: resource busy or locked, open '/x/EIO.docx'", "export.failed.fileBusy"],
    ["EBUSY: resource busy or locked, open '/x/database is locked.docx'", "export.failed.fileBusy"],
    ["ENOENT: no such file or directory, open '/gone/a.docx'", "export.failed.gone"],
    ["ENOTDIR: not a directory, open '/Tides.docx/a'", "export.failed.gone"],
    ["ENAMETOOLONG: name too long, open '/x/a.docx'", "export.failed.nameTooLong"],
    ["EEXIST: file already exists, open '/x/a.docx'", "export.failed.exists"],
    ["EISDIR: illegal operation on a directory, open '/x/a.docx'", "export.failed.isFolder"],
    ["EMFILE: too many open files, open '/x/a.docx'", "export.failed.tooManyFiles"],
    ["ENFILE: file table overflow, open '/x/a.docx'", "export.failed.tooManyFiles"],
    ["EXDEV: cross-device link not permitted, rename '/a/b.docx'", "export.failed.otherDevice"],
    ["EFBIG: file too large, write", "export.failed.tooBig"],
    ["SQLITE_CANTOPEN: unable to open database file", "export.failed.dataFolder"],
    ["database disk image is malformed", "export.failed.corrupt"],
  ] as const)("%s says why in plain words", (message, reason) => {
    expect(key(message)).toBe(reason);
    expect(translate("zh-CN", reason), reason).toMatch(/[\p{Script=Han}]/u);
  });

  test("a file another program holds open is named, so the User knows which one to close", () => {
    const named = (message: string) => saveFailureReason(message)?.values?.file;
    expect(named("EBUSY: resource busy or locked, open 'C:\\Users\\x\\Tides.docx'")).toBe(
      "Tides.docx",
    );
    expect(named("EBUSY: resource busy or locked, open '/Users/x/Tides.docx'")).toBe("Tides.docx");
    expect(named("EBUSY: resource busy or locked, open '/Users/x/My Notes/Tides 2.docx'")).toBe(
      "Tides 2.docx",
    );
    expect(named("EBUSY: resource busy or locked, open '/导出/潮汐.docx'")).toBe("潮汐.docx");
    expect(named("EBUSY: resource busy or locked, open '/x/EACCES.docx'")).toBe("EACCES.docx");
    expect(named("EBUSY: resource busy or locked, open '/Users/x/My\\Notes.docx'")).toBe(
      "My\\Notes.docx",
    );
    expect(named("EBUSY: resource busy or locked, open '/exports/Sam's draft.docx'")).toBe(
      "Sam's draft.docx",
    );
    expect(named("EBUSY: resource busy or locked, open 'C:\\Exports\\O'Brien.docx'")).toBe(
      "O'Brien.docx",
    );
    expect(
      named(
        "EBUSY: resource busy or locked, rename '/Users/x/.4f1a.partial' -> '/Users/x/Tides.docx'",
      ),
    ).toBe("Tides.docx");
    expect(
      named(
        "EBUSY: resource busy or locked, rename '/Users/x/.4f1a.partial' -> '/Users/x/Sam's draft.docx'",
      ),
    ).toBe("Sam's draft.docx");
    expect(named("EBUSY: resource busy or locked, open '/x/database is locked.docx'")).toBe(
      "database is locked.docx",
    );
    expect(named("EBUSY: resource busy or locked, open '/x/Plan -> \"v2\".docx'")).toBe(
      'Plan -> "v2".docx',
    );
    expect(
      named(
        "EBUSY: resource busy or locked, rename '/Users/x/.4f1a.partial' -> '/Users/x/Plan -> \"v2\".docx'",
      ),
    ).toBe('Plan -> "v2".docx');
    expect(saveFailureReason("EBUSY: resource busy or locked")).toEqual({
      key: "export.failed.fileBusyUnnamed",
    });
  });

  test("anything else is left to the system's own words", () => {
    expect(key("Something else happened.")).toBeNull();
  });

  test("the reasons each say why in Chinese too", () => {
    const reasons = (Object.keys(en) as MessageKey[]).filter((name) =>
      name.startsWith("export.failed."),
    );
    for (const reason of reasons) {
      expect(translate("zh-CN", reason), reason).toMatch(/[\p{Script=Han}]/u);
    }
  });

  test("the sentences a notice says read in Chinese too", () => {
    const sentences = (Object.keys(en) as MessageKey[]).filter((name) =>
      name.startsWith("error.system."),
    );
    for (const sentence of sentences) {
      expect(translate("zh-CN", sentence), sentence).toMatch(/[\p{Script=Han}]/u);
    }
  });

  test('the reasons read after "Couldn\'t save:" in both languages', () => {
    expect(
      translate("en", "export.failed.save", { reason: translate("en", "export.failed.readOnly") }),
    ).toBe("Couldn’t save: the folder is read-only");
    expect(
      translate("zh-CN", "export.failed.save", {
        reason: translate("zh-CN", "export.failed.readOnly"),
      }),
    ).toBe("无法保存：这个文件夹是只读的");
  });
});

describe("Questions waiting for a sign-in", () => {
  const signedOut = (kind: ChatProviderKind) =>
    readinessKey({
      ready: false,
      reason: "sign-in-required",
      provider: {
        id: "provider-1",
        kind,
        catalogId: null,
        endpoint: null,
        baseUrl: null,
        hasApiKey: false,
        service: null,
      },
      modelId: "model-1",
    });

  test("name the route's own provider, never ChatGPT, in both languages", () => {
    expect(translate("en", signedOut("chatgpt"))).toMatch(/ChatGPT/);
    for (const [kind, name] of [
      ["claude-account", /Claude/],
      ["copilot", /GitHub Copilot/],
    ] as const) {
      for (const language of ["en", "zh-CN"] as const) {
        const line = translate(language, signedOut(kind));
        expect(line).toMatch(name);
        expect(line).not.toMatch(/ChatGPT/);
      }
    }
  });

  test("names an unreachable service from readiness before the model list has loaded", () => {
    const provider = {
      id: "p-local",
      kind: "openai-compatible" as const,
      catalogId: null,
      endpoint: null,
      baseUrl: "http://127.0.0.1:11434/v1",
      hasApiKey: false,
      service: null,
    };
    const found = providerById("p-local", null, {
      ready: true,
      provider,
      modelId: "llama3",
      consent: "not-required",
    });
    expect(found).toEqual(provider);
    expect(serviceNameOf(found, (key) => translate("en", key))).toBe("OpenAI-compatible server");
    expect(serviceNameOf(found, (key) => translate("zh-CN", key))).toBe("OpenAI 兼容服务器");

    const hosted = {
      ...provider,
      id: "p-openai",
      kind: "openai" as const,
      baseUrl: null,
      service: { id: "https://api.openai.com", name: "OpenAI" },
    };
    const hostedFound = providerById("p-openai", null, {
      ready: false,
      reason: "consent-declined",
      provider: hosted,
      modelId: "gpt-5",
    });
    expect(serviceNameOf(hostedFound, (key) => translate("en", key))).toBe("OpenAI");
  });

  test("strips internal scan brackets from old stored Answers without leaving empty text nodes or touching code", () => {
    const cleaned = withoutScanBrackets([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Scan said ⟦July⟧ and " },
          { type: "text", text: "⟦" },
          { type: "text", text: "640", marks: [{ type: "bold" }] },
          { type: "text", text: "⟧" },
          { type: "text", text: " but keeps " },
          { type: "text", text: "⟦x⟧", marks: [{ type: "code" }] },
        ],
      },
      { type: "codeBlock", content: [{ type: "text", text: 'print("⟦x⟧")' }] },
    ]);
    expect(cleaned).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Scan said July and " },
          { type: "text", text: "640", marks: [{ type: "bold" }] },
          { type: "text", text: " but keeps " },
          { type: "text", text: "⟦x⟧", marks: [{ type: "code" }] },
        ],
      },
      { type: "codeBlock", content: [{ type: "text", text: 'print("⟦x⟧")' }] },
    ]);
  });
});
