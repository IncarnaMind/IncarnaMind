/** What a card says of the User's own AI program that couldn't go on with a Check (#4995). */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OwnAiCheckProblem } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { formatShortDate, formatTime } from "../../src/shared/dates";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

vi.stubGlobal("window", { incarnamind: {}, incarnamindFiles: {} });
const { anotherCanCheck, ownCheckWords, saidLine } = await import(
  "../../src/renderer/src/ownCheckWords"
);

const say = (language: Language) => (key: MessageKey, params?: MessageParams) =>
  translate(language, key, params);
const CLAUDE = { agent: "Claude Code", client: "claude-code" };
const CODEX = { agent: "Codex", client: "codex" };
const local = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).toISOString();

describe("why a Check on the User's own AI ended (#4995)", () => {
  beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 11, 22, 10, 0) }));
  afterEach(() => void vi.useRealTimers());

  // protects=a limit says it is the plan's only when the program said so, with the time alone when it resets today and the day too on another, and no time once it has passed or none was given, in English and Chinese; fails_when=a User on an API key reads of a plan, a time days away reads as today's, or a time gone by is still said
  test.each([
    [
      "today",
      CLAUDE,
      { kind: "plan", resetsAt: local(22, 14) },
      "Your Claude plan has reached its limit. It resets at {time}.",
      "你的 Claude 订阅已达用量上限。重置时间：{time}。",
    ],
    [
      "another day",
      CODEX,
      { kind: "plan", resetsAt: local(26, 21, 51) },
      "Your Codex plan has reached its limit. It resets {day}, {time}.",
      "你的 Codex 订阅已达用量上限。重置时间：{day} {time}。",
    ],
    [
      "gone by",
      CODEX,
      { kind: "plan", resetsAt: local(22, 9) },
      "Your Codex plan has reached its limit.",
      "你的 Codex 订阅已达用量上限。",
    ],
    [
      "no time",
      CODEX,
      { kind: "plan" },
      "Your Codex plan has reached its limit.",
      "你的 Codex 订阅已达用量上限。",
    ],
    [
      "a key",
      CLAUDE,
      { resetsAt: local(22, 14) },
      "Claude Code stopped: your Claude plan or API key has reached its limit. Try again later. It resets at {time}.",
      "Claude Code 已停止：你的 Claude 订阅或 API 密钥已达用量上限。稍后再试。重置时间：{time}。",
    ],
    [
      "nothing told",
      CODEX,
      undefined,
      "Codex stopped: your Codex plan or API key has reached its limit. Try again later.",
      "Codex 已停止：你的 Codex 订阅或 API 密钥已达用量上限。稍后再试。",
    ],
  ] as const)("a limit: %s", (_name, program, limit, en, zh) => {
    const words = (language: Language) =>
      ownCheckWords(
        { problem: "plan-limit", ...(limit && { limit }) },
        program,
        { background: true, item: false },
        say(language),
        language,
      );
    // The clock is this computer's, 12 or 24 hours.
    const told = (expected: string, language: Language) =>
      limit && "resetsAt" in limit
        ? expected
            .replace("{day}", formatShortDate(limit.resetsAt, language))
            .replace("{time}", formatTime(limit.resetsAt, language))
        : expected;
    expect(words("en")).toBe(told(en, "en"));
    expect(words("zh-CN")).toBe(told(zh, "zh-CN"));
  });

  // protects=a plan the User's organization switched off says that, and what the User can do; fails_when=it reads as signed out or as a limit
  test("plans switched off by the organization", () => {
    const words = (language: Language) =>
      ownCheckWords(
        { problem: "org-plan-off" },
        CLAUDE,
        { background: true, item: true },
        say(language),
        language,
      );
    expect(words("en")).toBe(
      "Your organization has switched off Claude plans in Claude Code. Use an API key, or ask your admin.",
    );
    expect(words("zh-CN")).toBe(
      "你所在的组织已在 Claude Code 中停用 Claude 订阅。可在 Claude Code 中改用 API 密钥，或联系管理员。",
    );
  });

  // protects=the program's own sentence is named as its own; fails_when=it reads as the app's words, or an empty line shows
  test("the program's own sentence", () => {
    expect(saidLine("Out of tide tables.", "Codex", say("en"))).toBe(
      "Codex said: Out of tide tables.",
    );
    expect(saidLine("Out of tide tables.", "Codex", say("zh-CN"))).toBe(
      "Codex 说：Out of tide tables.",
    );
    expect(saidLine(undefined, "Codex", say("en"))).toBeNull();
  });

  // protects=another program is offered only where this one can't go on by itself; fails_when=a check that only needs another try sends the User to another plan
  test("when another program is offered", () => {
    const all: [OwnAiCheckProblem, boolean][] = [
      ["plan-limit", true],
      ["billing", true],
      ["org-plan-off", true],
      ["signed-out", true],
      ["missing", true],
      ["too-old", true],
      ["unreachable", true],
      ["service", true],
      ["failed", true],
      ["offline", false],
      ["changed", false],
      ["partly-checked", false],
      ["timeout", false],
    ];
    for (const [problem, offered] of all) expect(anotherCanCheck(problem), problem).toBe(offered);
    expect(anotherCanCheck(undefined)).toBe(false);
  });
});
