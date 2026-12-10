import { describe, expect, test } from "vitest";
import {
  askedRunOf,
  checkCardOpensItself,
  inConversationOf,
  toldThereOf,
  workingKey,
} from "../../src/renderer/src/askedInConversation";
import { showConversation } from "../../src/renderer/src/conversationsOnScreen";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { translate } from "../../src/shared/i18n";

/*
 * A Check asked in a Note's conversation, on a program with no background Check (#4343), as the
 * window shows it: Queued… while its request waits behind another, Checking… once it runs, and a
 * failed end that opens the Check's card by itself only when the conversation is not on screen.
 */

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: Parameters<typeof translate>[1], values?: Record<string, string | number>) =>
    translate(language, key, values);
  const words = {
    en: {
      queued: "Queued…",
      queuedLine: "The check starts when Antigravity finishes its current request.",
      checking: "Checking…",
    },
    "zh-CN": {
      queued: "排队中…",
      queuedLine: "Antigravity 完成当前请求后开始核对。",
      checking: "正在核对…",
    },
  }[language];

  describe(`a Check waiting in the conversation (${language})`, () => {
    const button = (queued: boolean) => {
      const asked = inConversationOf({ conversationId: "c", ...(queued && { queued: true }) });
      const line = t(workingKey("check", false, asked.queued === true), { agent: "Antigravity" });
      return checkButtonOf(
        {
          state: null,
          running: askedRunOf({ asked }, line, t),
          asked: null,
          waiting: false,
          justChecked: false,
          wholeCheck: false,
        },
        t,
        language,
      );
    };

    // protects=#4343: while the Check's request waits behind a running request the button says Queued… and its line says the check starts when the program finishes; once the request runs they say Checking as before; fails_when=the button says Checking… while nothing checks yet, or stays Queued… once it runs
    test("says Queued… while the request waits, and Checking… once it runs", () => {
      expect(button(true)).toMatchObject({ words: words.queued, title: words.queuedLine });
      const running = button(false);
      expect(running?.words).toBe(words.checking);
      expect(running?.title).not.toBe(words.queuedLine);
    });
  });
}

describe("a failed Check asked in the conversation", () => {
  const failed = { conversationId: "c" };

  // protects=#4343: a failed Check whose conversation is on screen, where its request already says why, leaves the card shut until the button is pressed; when the conversation is collapsed, another is shown or its tab is not, the card opens by itself as for a background Check; fails_when=the problem shows twice on one screen, or the User never sees it
  test("opens the card by itself only when the conversation is not on screen", () => {
    const opens = () =>
      checkCardOpensItself({ asking: false, problem: false, failed: toldThereOf(failed) });
    expect(opens()).toBe(true);

    const hide = showConversation("c");
    const hideAgain = showConversation("c");
    expect(opens()).toBe(false);
    hide();
    expect(opens()).toBe(false);
    hideAgain();
    expect(opens()).toBe(true);

    const other = showConversation("another");
    expect(opens()).toBe(true);
    other();
  });

  // protects=#4343: a question before a run and a problem still open the card whatever is on screen; a Check that has not failed does not; fails_when=the conversation rule hides a question or a problem
  test("still opens for a question or a problem", () => {
    const hide = showConversation("c");
    const told = toldThereOf(failed);
    expect(checkCardOpensItself({ asking: true, problem: false, failed: told })).toBe(true);
    expect(checkCardOpensItself({ asking: false, problem: true, failed: null })).toBe(true);
    expect(checkCardOpensItself({ asking: false, problem: false, failed: null })).toBe(false);
    hide();
  });
});
