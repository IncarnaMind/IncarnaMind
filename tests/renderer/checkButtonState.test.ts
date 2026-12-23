import { describe, expect, test } from "vitest";
import { ownCheckProblemKey } from "../../src/renderer/src/components/agents/agentWords";
import {
  type CheckButtonInput,
  checkButtonOf,
  nextHeldWidth,
} from "../../src/renderer/src/editor/checkButtonState";
import type { FileCheckOutcome } from "../../src/renderer/src/itemCheck";
import type { NoteState } from "../../src/renderer/src/noteState";
import {
  fileCheckProblem,
  itemCheckButtonView,
} from "../../src/renderer/src/viewer/fileCheckProblem";
import { translate } from "../../src/shared/i18n";

/*
 * The Note's Check button (#3794): the word Check and the sentences not checked yet while any
 * wait for the Note's first whole check, one press checking; how far a run has got; then what the
 * check found, which sentences added or edited after a whole check never take away (#3840). Its
 * words come from the interface's own strings, in English and Chinese alike.
 */

const NOT_CHECKED: NoteState = {
  kind: "not-checked",
  look: 0,
  tone: "neutral",
  mark: "notChecked",
  checkedAt: null,
  unread: 0,
  unreadMatters: false,
  checkable: 2,
  cantCheck: 0,
  notRecalculated: 0,
  needsCheck: 0,
  notYetCited: 0,
  canBeCited: 0,
  toCheck: 2,
  notChecked: 2,
};

const input = (over: Partial<CheckButtonInput> = {}): CheckButtonInput => ({
  state: NOT_CHECKED,
  running: null,
  asked: null,
  waiting: false,
  justChecked: false,
  wholeCheck: false,
  ...over,
});

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);
  const words = {
    en: {
      check: "Check",
      checkAgain: "Check again",
      failed: "Check failed",
      failedShort: "Failed",
      look: "2 need a look",
      checked: "Checked",
      running: "Checking… 1 of 2",
    },
    "zh-CN": {
      check: "核对",
      checkAgain: "重新核对",
      failed: "核对失败",
      failedShort: "失败",
      look: "需要留意 2 处",
      checked: "已核对",
      running: "正在核对 1/2…",
    },
  }[language];

  describe(`the Note's Check button (${language})`, () => {
    // protects=#3794: a Note with sentences not checked yet shows Check with no count, so a number on Check always means what needs a look
    test("sentences not checked yet: Check without a sentence count", () => {
      const view = checkButtonOf(input(), t, language);
      expect(view).toMatchObject({
        kind: "check",
        words: words.check,
        count: null,
        tone: "neutral",
      });
      expect(view?.title).toContain(translate(language, "health.toCheck", { count: "2" }));
    });

    // protects=#3794: while a check runs it says how far it has got, "Checking… 1 of 2"; fails_when=the count is missing once known, or the run reads as Check
    test("a run says how far it has got", () => {
      const view = checkButtonOf(input({ running: { words: "", done: 1, total: 2 } }), t, language);
      expect(view).toMatchObject({ kind: "checking", words: words.running, fresh: true });
      expect(
        checkButtonOf(input({ running: { words: "", done: 0, total: 0 } }), t, language)?.words,
      ).toBe(language === "en" ? "Checking…" : "正在核对…");
    });

    // protects=#3906: a Check waiting for its Documents to be read says so in its own words, with the full line as its title, and holds its widest running room so nothing moves; fails_when=it reads as an ordinary run, the line is lost, or its room changes
    test("a Check waiting for its Documents to be read says Reading, with the line as its title", () => {
      const line = t("checks.running.reading");
      const view = checkButtonOf(
        input({ running: { words: line, done: 0, total: 0, short: t("checkButton.reading") } }),
        t,
        language,
      );
      expect(view).toMatchObject({
        kind: "checking",
        words: language === "en" ? "Reading…" : "正在读取…",
        title: line,
        mark: "running",
        widest: language === "en" ? "Checking… 2 of 2" : "正在核对 2/2…",
      });
      expect(line).toBe(
        language === "en" ? "Waiting for the Documents to be read…" : "正在等待文档读取完成…",
      );
    });

    // protects=#3765: the button carries the words a run would say at their widest, from the sentences a run could cover, so the tab strip counts its room before a press; fails_when=the widest words are missing, or count fewer sentences than the Note has
    test("carries its running words at their widest, whatever it shows now", () => {
      const widest = language === "en" ? "Checking… 2 of 2" : "正在核对 2/2…";
      expect(checkButtonOf(input(), t, language)?.widest).toBe(widest);
      const checked = { ...NOT_CHECKED, kind: "checked" as const, toCheck: 0, notChecked: 0 };
      expect(checkButtonOf(input({ state: checked }), t, language)?.widest).toBe(widest);
      const many = { ...NOT_CHECKED, checkable: 120 };
      expect(checkButtonOf(input({ state: many }), t, language)?.widest).toBe(
        language === "en" ? "Checking… 120 of 120" : "正在核对 120/120…",
      );
      // A run that counts more than the Note shows still reserves its own count; none counted, the plain words.
      const longer = checkButtonOf(
        input({ running: { words: "", done: 1, total: 150 } }),
        t,
        language,
      );
      expect(longer?.widest).toBe(language === "en" ? "Checking… 150 of 150" : "正在核对 150/150…");
      expect(
        checkButtonOf(
          input({ state: null, running: { words: "", done: 0, total: 0 } }),
          t,
          language,
        )?.widest,
      ).toBe(language === "en" ? "Checking…" : "正在核对…");
    });

    // protects=#3794: what needs a look is said in words with its count, preserves the worst finding's mark (e.g. contradicted ≠), and opens the card
    test("what needs a look, with its count and worst finding's mark kept", () => {
      const view = checkButtonOf(
        input({
          state: {
            ...NOT_CHECKED,
            kind: "needs-look",
            look: 2,
            tone: "warning",
            mark: "contradicted",
            toCheck: 0,
            notChecked: 0,
          },
        }),
        t,
        language,
      );
      expect(view).toMatchObject({
        kind: "look",
        words: words.look,
        short: "2",
        tone: "warning",
        mark: "contradicted",
      });
    });

    // protects=#3794: a Note whose every sentence is checked reads Checked with the green check
    test("every sentence checked: Checked, green check", () => {
      const view = checkButtonOf(
        input({
          state: {
            ...NOT_CHECKED,
            kind: "checked",
            tone: "success",
            mark: "checked",
            toCheck: 0,
            notChecked: 0,
          },
        }),
        t,
        language,
      );
      expect(view).toMatchObject({
        kind: "checked",
        words: words.checked,
        count: null,
        mark: "checked",
        tone: "success",
      });
    });

    // protects=#2313: a checked Note with a sentence a check can't settle never rests on the ✓, and its tooltip names what is left; fails_when=the button shows the ✓ beside an unsettled sentence
    test("checked with a sentence a check can't settle: no ✓", () => {
      const view = checkButtonOf(
        input({
          state: {
            ...NOT_CHECKED,
            kind: "checked",
            tone: "neutral",
            mark: "notChecked",
            checkedAt: "2026-10-22T09:00:00.000Z",
            cantCheck: 1,
            toCheck: 1,
            notChecked: 0,
          },
        }),
        t,
        language,
      );
      expect(view).toMatchObject({ kind: "checked", mark: "notChecked", tone: "neutral" });
      expect(view?.title).toContain(
        translate(language, "health.state.cantCheck.one", { count: "1" }),
      );
    });

    // protects=#3794: before any whole check, sentences waiting keep the button the one-press Check, never showing a number, while what needs a look stays in its tooltip
    test("before a whole check, sentences waiting beside what needs a look: still Check", () => {
      const view = checkButtonOf(
        input({
          state: {
            ...NOT_CHECKED,
            kind: "needs-look",
            look: 2,
            tone: "warning",
            mark: "unsupported",
            toCheck: 1,
            notChecked: 1,
          },
        }),
        t,
        language,
      );
      expect(view).toMatchObject({ kind: "check", words: words.check, count: null });
      expect(view?.title).toBe(
        `${translate(language, "health.toCheck.one", { count: "1" })} · ${words.look}`,
      );
    });

    // protects=#4956: a check that ran to its end with sentences the AI left unreported shows what needs a look, as a file's button does, and one stopped halfway stays Check; fails_when=the button reads Check while the card holds findings of a finished check
    test("a check that ended with sentences unreported: what needs a look", () => {
      const state = {
        ...NOT_CHECKED,
        kind: "needs-look" as const,
        look: 2,
        tone: "warning" as const,
        mark: "unsupported" as const,
        toCheck: 1,
        notChecked: 1,
      };
      expect(checkButtonOf(input({ ranToEnd: true, state }), t, language)).toMatchObject({
        kind: "look",
        words: words.look,
      });
      const partly = translate(language, "checks.head.partly");
      const cut = { kind: "partly-checked", at: null, edited: 0, sentences: 1 } as const;
      const view = checkButtonOf(input({ ranToEnd: true, state, stage: cut }), t, language);
      expect(view).toMatchObject({ kind: "look", words: partly });
      expect(view?.title).toContain(`${partly} · ${words.look}`);
      const edited = { ...cut, edited: 1 };
      expect(
        checkButtonOf(input({ ranToEnd: true, state, stage: edited }), t, language)?.words,
      ).toBe(words.look);
      expect(checkButtonOf(input({ ranToEnd: false, state }), t, language)).toMatchObject({
        kind: "check",
        words: words.check,
      });
      expect(checkButtonOf(input({ ranToEnd: true }), t, language)).toMatchObject({
        kind: "check",
      });
    });

    // protects=#3840: once a whole check has run, a sentence edited or added since leaves what needs a look on the button; the tooltip names what waits
    test("after a whole check, sentences edited or added keep what needs a look", () => {
      const view = checkButtonOf(
        input({
          wholeCheck: true,
          state: {
            ...NOT_CHECKED,
            kind: "needs-look",
            look: 2,
            tone: "warning",
            mark: "unsupported",
            toCheck: 1,
            notChecked: 1,
          },
        }),
        t,
        language,
      );
      expect(view).toMatchObject({ kind: "look", words: words.look, count: null, tone: "warning" });
      expect(view?.title).toContain(
        translate(language, "checks.row.notChecked.one", { count: "1" }),
      );
    });

    // Out of date after an edit when all prior sentences passed: primary Check again in one press, no count
    test("after a whole check, a sentence added or edited when nothing needs a look: Check again", () => {
      for (const state of [
        { ...NOT_CHECKED, toCheck: 1, notChecked: 1 },
        { ...NOT_CHECKED, mark: "recheck" as const, toCheck: 1, notChecked: 1 },
        {
          ...NOT_CHECKED,
          kind: "checked" as const,
          tone: "success" as const,
          mark: "checked" as const,
          needsCheck: 1,
          toCheck: 1,
          notChecked: 1,
        },
      ]) {
        const view = checkButtonOf(input({ wholeCheck: true, state }), t, language);
        expect(view).toMatchObject({
          kind: "check",
          outdated: true,
          words: words.checkAgain,
          count: null,
          tone: "neutral",
          mark: "check",
        });
      }
    });

    // Failed run shows quiet framed neutral pill with alert mark and Check failed
    test("failed check: quiet framed neutral pill with alert mark and Check failed", () => {
      const view = checkButtonOf(input({ failed: "The model stopped halfway." }), t, language);
      expect(view).toMatchObject({
        kind: "failed",
        words: words.failed,
        short: words.failedShort,
        tone: "neutral",
        mark: "unsupported",
        title: "The model stopped halfway.",
      });
    });

    // Cannot be checked (every sentence cantCheck): muted not-pressable unavailable state
    test("only uncheckable sentences: disabled unavailable state", () => {
      const view = checkButtonOf(
        input({
          state: {
            ...NOT_CHECKED,
            kind: "checked",
            checkable: 1,
            cantCheck: 1,
            toCheck: 0,
            notChecked: 0,
          },
        }),
        t,
        language,
      );
      expect(view).toMatchObject({
        kind: "unavailable",
        words: words.check,
        tone: "neutral",
        disabled: true,
      });
    });

    // protects=#3840: the button and its tooltip never say the check's time or the sentences that can be cited, which the card says once; a Note left only with sentences to cite reads Checked with the margin's ring and "+"
    test("no time and no can-be-cited count on the button or its tooltip", () => {
      const canBeCited = translate(language, "health.state.canBeCited", { count: "2" });
      const clean = checkButtonOf(
        input({
          state: {
            ...NOT_CHECKED,
            kind: "checked",
            tone: "success",
            mark: "checked",
            checkedAt: "2026-10-22T09:00:00.000Z",
            canBeCited: 2,
            toCheck: 0,
            notChecked: 0,
          },
        }),
        t,
        language,
      );
      expect(clean).toMatchObject({ kind: "checked", title: words.checked, tone: "success" });

      const toCite = checkButtonOf(
        input({
          wholeCheck: true,
          state: {
            ...NOT_CHECKED,
            kind: "not-yet-cited",
            mark: "notYetCited",
            checkedAt: "2026-10-22T09:00:00.000Z",
            notYetCited: 2,
            canBeCited: 2,
            toCheck: 0,
            notChecked: 0,
          },
        }),
        t,
        language,
      );
      expect(toCite).toMatchObject({
        kind: "checked",
        words: words.checked,
        title: words.checked,
        tone: "neutral",
        mark: "notYetCited",
      });

      const look = checkButtonOf(
        input({
          state: {
            ...NOT_CHECKED,
            kind: "needs-look",
            look: 2,
            tone: "warning",
            mark: "unsupported",
            checkedAt: "2026-10-22T09:00:00.000Z",
            canBeCited: 2,
            toCheck: 0,
            notChecked: 0,
          },
        }),
        t,
        language,
      );
      expect(look?.title).toBe(words.look);
      expect(look?.title).not.toContain(canBeCited);
    });

    // protects=#3794: a Note with no sentence a check is for shows no button; fails_when=a Note with nothing to check reads Check
    test("nothing to check: no button", () => {
      expect(checkButtonOf(input({ state: null }), t, language)).toBeNull();
    });

    test("file Check button: non-failure outcomes stay Check; only real failure is Failed; empty file is unavailable", () => {
      const base = {
        state: null,
        wholeCheck: false,
        hasCheckDoc: false,
        referenceCount: 0,
        referencesLeftOut: 0,
        running: null,
        asked: null,
        appRunning: false,
      };
      const nonFailures: FileCheckOutcome[] = [
        { kind: "no-documents", folderId: null },
        { kind: "no-folder" },
        { kind: "only-cited", folderId: "folder-1" },
        { kind: "busy", mindId: "mind-1" },
        { kind: "local-mode" },
        { kind: "not-ready", readiness: { ready: false, reason: "no-provider" } },
        { kind: "not-asked", reason: "no-documents" },
        { kind: "not-asked", reason: "not-ready" },
        {
          kind: "not-asked",
          reason: "conversation-only",
          agent: "Antigravity",
          can: ["Claude Code"],
          installed: true,
        },
      ];
      for (const outcome of nonFailures) {
        const view = itemCheckButtonView({ ...base, outcome }, t, language);
        expect(view).toMatchObject({ kind: "check", words: words.check });
        expect(view.disabled).not.toBe(true);
      }

      const failed = itemCheckButtonView(
        {
          ...base,
          outcome: { kind: "failed", error: { kind: "network", message: "offline" } },
        },
        t,
        language,
      );
      expect(failed).toMatchObject({ kind: "failed", words: words.failed, tone: "neutral" });

      const nothing = itemCheckButtonView({ ...base, outcome: { kind: "nothing" } }, t, language);
      expect(nothing).toMatchObject({
        kind: "unavailable",
        words: words.check,
        title: translate(language, "checkButton.nothingToCheck"),
        disabled: true,
      });

      const emptyFile = itemCheckButtonView(
        { ...base, hasCheckDoc: true, outcome: undefined },
        t,
        language,
      );
      expect(emptyFile).toMatchObject({
        kind: "unavailable",
        words: words.check,
        title: translate(language, "checkButton.nothingToCheck"),
        disabled: true,
      });
    });

    // protects=#4972: a checked file with a line changed since shows what still needs a look; fails_when=its button goes back to Check while its card and its page show the findings
    test("file Check button: what needs a look stays when a line changed since", () => {
      const file = {
        state: {
          ...NOT_CHECKED,
          kind: "needs-look" as const,
          look: 2,
          tone: "warning" as const,
          mark: "unsupported" as const,
          toCheck: 1,
          notChecked: 1,
        },
        wholeCheck: false,
        hasCheckDoc: true,
        referenceCount: 0,
        running: null,
        asked: null,
        outcome: undefined,
        appRunning: false,
      };
      const look = { kind: "look", words: words.look };
      expect(itemCheckButtonView({ ...file, ranToEnd: true }, t, language)).toMatchObject(look);
      expect(itemCheckButtonView(file, t, language)).toMatchObject({ kind: "check" });
    });

    // protects=#4244: a file that is its reference list alone, its entries left out by its check, says it has nothing to check and opens its card on a press; fails_when=it shows Check, whose press checks it again, or a button that can't open the card counting the entries
    test("file Check button: a file whose check left out its whole reference list", () => {
      const base = {
        state: null,
        wholeCheck: false,
        hasCheckDoc: true,
        referenceCount: 3,
        running: null,
        asked: null,
        appRunning: false,
        outcome: undefined,
      };
      expect(itemCheckButtonView({ ...base, referencesLeftOut: 3 }, t, language)).toMatchObject({
        kind: "unavailable",
        title: translate(language, "checkButton.nothingToCheck"),
        disabled: false,
      });
      expect(itemCheckButtonView({ ...base, referencesLeftOut: 0 }, t, language)).toMatchObject({
        kind: "check",
      });
    });

    // protects=#4343: a file's Check on a program that checks only in a Note's conversation says so in one line and leads to Settings: when a program that checks files is on this computer it says to choose it there, and only when none is does it say to install one; fails_when=the line tells the User to install a program they already have, names no program, or the card offers Check again
    test("a file's Check where only a conversation checks says to choose an installed program, or install one", () => {
      const line = (can: string[], installed: boolean) =>
        fileCheckProblem(
          { kind: "not-asked", reason: "conversation-only", agent: "Antigravity", can, installed },
          t,
          language,
        );
      const expected = {
        en: [
          "Antigravity can’t check files. Choose Claude Code or Codex in Settings › AI to check them.",
          "Antigravity can’t check files. Choose Claude Code in Settings › AI to check them.",
          "Antigravity can’t check files. Install Claude Code, Codex, OpenCode, or Qwen Code to check them.",
        ],
        "zh-CN": [
          "Antigravity 无法核对文件。在“设置 › AI”中选择 Claude Code 或 Codex 即可核对。",
          "Antigravity 无法核对文件。在“设置 › AI”中选择 Claude Code 即可核对。",
          "Antigravity 无法核对文件。安装 Claude Code、Codex、OpenCode 或 Qwen Code 后即可核对。",
        ],
      }[language];
      expect(line(["Claude Code", "Codex"], true)).toEqual({
        words: expected[0],
        next: "settings",
      });
      expect(line(["Claude Code"], true)).toEqual({ words: expected[1], next: "settings" });
      expect(line(["Claude Code", "Codex", "OpenCode", "Qwen Code"], false)).toEqual({
        words: expected[2],
        next: "settings",
      });
    });

    // protects=a check refused as its file was saved again and is held says so, and offers Try again; fails_when=it names no file or no way on; no_claim=when the core refuses.
    test("a file saved again that another app is using says what to do, and offers Try again", () => {
      expect(
        fileCheckProblem({ kind: "saved-again", name: "Harbour report", why: "held" }, t, language),
      ).toEqual({
        words: {
          en: "“Harbour report” has changed, but another app is using it. Close it there or wait a moment, then try again.",
          "zh-CN":
            "“Harbour report”已重新保存，但另一个应用正在使用它。请在那里关闭它或稍等片刻，然后重试。",
        }[language],
        next: "again",
      });
    });

    // protects=#4343: a Check that hits its program's limit names that program's plan; only Claude Code's names the Claude plan; fails_when=Antigravity's or Codex's limit says "your Claude plan"
    test("a Check that hits its limit names the program's own plan", () => {
      const line = (client: string, agent: string) =>
        t(ownCheckProblemKey("plan-limit", client), { agent });
      const expected = {
        en: [
          "Antigravity stopped: your Antigravity plan or API key has reached its limit. Try again later.",
          "Codex stopped: your Codex plan or API key has reached its limit. Try again later.",
          "Claude Code stopped: your Claude plan or API key has reached its limit. Try again later.",
        ],
        "zh-CN": [
          "Antigravity 已停止：你的 Antigravity 订阅或 API 密钥已达用量上限。稍后再试。",
          "Codex 已停止：你的 Codex 订阅或 API 密钥已达用量上限。稍后再试。",
          "Claude Code 已停止：你的 Claude 订阅或 API 密钥已达用量上限。稍后再试。",
        ],
      }[language];
      expect(line("antigravity", "Antigravity")).toBe(expected[0]);
      expect(line("codex", "Codex")).toBe(expected[1]);
      expect(line("claude-code", "Claude Code")).toBe(expected[2]);
    });
  });
}

describe("nextHeldWidth", () => {
  test("holds fractional content widths without ratcheting on subpixel layout drift", () => {
    expect(nextHeldWidth(null, 144.4)).toBe(145);
    expect(nextHeldWidth(192, 192.0001220703125)).toBe(192);
    expect(nextHeldWidth(192, 192.015625)).toBe(192);
    expect(nextHeldWidth(192, 192.4)).toBe(193);
    expect(nextHeldWidth(192, 120)).toBe(192);
    expect(nextHeldWidth(null, 0)).toBeNull();
  });
});
