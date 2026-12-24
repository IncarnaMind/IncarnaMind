import { describe, expect, test } from "vitest";
import type { CommandDone } from "../../src/core/api";
import { commandCallText, doneText, runText, undoable } from "../../src/renderer/src/commandFacts";
import { commands } from "../../src/renderer/src/commands/registry";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

/*
 * The words of what the assistant's commands did (#1110, #1421), on their card and the undo line,
 * from what the calls returned, in English and Chinese.
 */

const en = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
const zh = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

const leases = { kind: "folder" as const, id: "f1", name: "Leases" };
const documents = [
  { kind: "document" as const, id: "d1", name: "Lease Harbour Street" },
  { kind: "document" as const, id: "d2", name: "Lease Mill Lane" },
];
const done = (more: Partial<CommandDone> & Pick<CommandDone, "command">): CommandDone => ({
  run: "run",
  items: [],
  ...more,
});

describe("What the assistant's commands did, in words (#1421)", () => {
  // protects=a Folder made, then the leases moved into it, reads as one request, as a move that makes its Folder does; fails_when=it reads as two steps; no_claim=the card's layout.
  test("a new Folder and a move into it read as one line", () => {
    const run = [
      done({ command: "folder.new", items: [leases], into: { ...leases, made: true } }),
      done({ command: "document.moveTo", items: documents, into: { ...leases, made: false } }),
    ];
    expect(runText(en, run)).toBe("Made “Leases” and moved 2 Documents into it");
    expect(runText(zh, run)).toBe("已新建“Leases”，并把 2 个文档移了进去");
    expect(undoable(run)).toBe(true);
  });

  // protects=a command that only showed something says so in one line, and offers no Undo; fails_when=it offers Undo or names nothing; no_claim=other commands' words.
  test("one that opened beside says which, and has nothing to undo", () => {
    const opened = done({
      command: "document.openBeside",
      items: [{ kind: "document", id: "d2", name: "Lease Mill Lane" }],
      window: { changed: false },
    });
    expect(doneText(en, opened)).toBe("Opened “Lease Mill Lane” beside this one");
    expect(doneText(zh, opened)).toBe("已在旁边打开“Lease Mill Lane”");
    expect(undoable([opened])).toBe(false);
  });

  // protects=what only the User changes reads as theirs, with where it is, in both languages; fails_when=it says something changed; no_claim=the button, which the card holds.
  test("what is the User's alone says where they change it", () => {
    const privacy = done({ command: "settings.change", yours: "privacy" });
    expect(doneText(en, privacy)).toContain("Settings › Privacy");
    expect(doneText(zh, privacy)).toContain("“设置 › 隐私”");
    expect(undoable([privacy])).toBe(false);
  });

  // protects="Checked by me" and "Mark as mine" are the User's own word, said as decided, in both languages; fails_when=the words drift from the menu's; no_claim=the line's layout.
  test("Checked by me and Mark as mine say where the User does them", () => {
    const signOff = done({ command: "citation.signOff", yours: "signOff" });
    const mine = done({ command: "edit.markAsMine", yours: "authorship" });
    expect(doneText(en, signOff)).toBe(
      "“Checked by me” is yours to give, not mine. It’s on each Citation’s card.",
    );
    expect(doneText(zh, signOff)).toBe("“我已核对”只能由你来标，我不能标。在每个引用的卡片上。");
    expect(doneText(en, mine)).toBe(
      "Only you can mark text as yours. Select it and choose “Mark as mine”.",
    );
    expect(doneText(zh, mine)).toBe("只有你能把文字标为你写的。选中文字后选择“标为我写的”。");
    expect(doneText(en, mine)).toContain(`“${en("editor.ai.markAsMine")}”`);
    expect(doneText(zh, mine)).toContain(`“${zh("editor.ai.markAsMine")}”`);
    expect(doneText(en, signOff)).toContain(`“${en("signOff.action")}”`);
    expect(doneText(zh, signOff)).toContain(`“${zh("signOff.action")}”`);
  });

  // protects=a window command the window never answered says so as a whole line, naming the command as the interface does; fails_when=it reads as "Didn't run:" with the raw id; no_claim=when the window is gone.
  test("a window command not answered says it wasn't done, by its name", () => {
    const remove = commands.register({
      id: "test.unanswered",
      label: "mind.open",
      group: "main",
      reversible: true,
      run: () => undefined,
    });
    const call = {
      id: "call",
      tool: "run_command",
      source: "commands",
      input: { command: "test.unanswered" },
      status: "failed",
      commandProblem: {
        command: "test.unanswered",
        message: "The window didn't answer in time, so test.unanswered wasn't done.",
        wording: { key: "commands.window.unanswered", values: { command: "test.unanswered" } },
      },
    } as unknown as Parameters<typeof commandCallText>[1];
    try {
      expect(commandCallText(en, call)).toBe(
        `The window didn’t answer: “${en("mind.open")}” wasn’t done.`,
      );
      expect(commandCallText(zh, call)).toBe(`窗口没有回应：“${zh("mind.open")}”没有完成。`);
    } finally {
      remove();
    }
  });

  // protects=a window command that didn't finish before a quit, or that found a Check already running, says so as its whole line; fails_when=it reads "Didn't run:" with a raw id; no_claim=when it happens.
  test("didn't finish, and already checking, each say so as the whole line", () => {
    const failed = (wording: { key: string; values: Record<string, string> }) =>
      ({
        id: "call",
        tool: "run_command",
        source: "commands",
        input: {},
        status: "failed",
        commandProblem: { command: "mind.check", message: "", wording },
      }) as unknown as Parameters<typeof commandCallText>[1];
    const unfinished = failed({
      key: "commands.window.unfinished",
      values: { command: "test.unanswered" },
    });
    const checking = failed({
      key: "commands.window.alreadyChecking",
      values: { name: "Deal notes" },
    });
    expect(commandCallText(en, checking)).toBe("Already checking “Deal notes”");
    expect(commandCallText(zh, checking)).toBe("正在核对“Deal notes”");
    expect(commandCallText(en, unfinished)).toMatch(
      /^Didn’t finish: IncarnaMind closed while “.+” was going on$/,
    );
    expect(commandCallText(zh, unfinished)).toMatch(/^未完成：“.+”进行时 IncarnaMind 已关闭$/);
  });

  // protects=a Check that stopped, found nothing, was not allowed, or could not run says so as its whole line; fails_when=it reads "Didn't run:" before a sentence; no_claim=the Check.
  test("a Check that stopped, found nothing, or was not allowed says so plainly", () => {
    const ended = (wording: { key: string; values: Record<string, string> }) =>
      ({
        id: "call",
        tool: "run_command",
        source: "commands",
        input: {},
        status: "failed",
        commandProblem: { command: "mind.check", message: "", wording },
      }) as unknown as Parameters<typeof commandCallText>[1];
    expect(commandCallText(en, ended({ key: "run.stopped.cancelled", values: {} }))).toBe(
      "Stopped",
    );
    expect(commandCallText(zh, ended({ key: "run.stopped.cancelled", values: {} }))).toBe("已停止");
    expect(commandCallText(en, ended({ key: "mindCheck.nothingToCheck", values: {} }))).toBe(
      "Nothing to check",
    );
    expect(commandCallText(zh, ended({ key: "mindCheck.nothingToCheck", values: {} }))).toBe(
      "没有需要核对的内容",
    );
    expect(commandCallText(en, ended({ key: "commands.denied", values: {} }))).toBe(
      "Not allowed, so nothing changed",
    );
    expect(commandCallText(zh, ended({ key: "commands.denied", values: {} }))).toBe(
      "未允许，没有改动",
    );
    expect(commandCallText(en, ended({ key: "error.commands.exportDenied", values: {} }))).toBe(
      "Nothing was saved: you didn’t allow the new file list.",
    );
    expect(commandCallText(zh, ended({ key: "error.commands.exportDenied", values: {} }))).toBe(
      "未保存任何文件：你没有允许新的文件列表。",
    );
    expect(commandCallText(en, ended({ key: "checks.problem.no-claims", values: {} }))).toBe(
      "This note has no sentences to check.",
    );
    expect(commandCallText(zh, ended({ key: "checks.problem.local-mode", values: {} }))).toBe(
      "未核对：已开启“所有内容都留在这台电脑上”。",
    );
  });

  // protects=a Check that asks, one declined on the note and one whose question closed each say so as its whole line, in English and Chinese (#2252); fails_when=it reads "Didn't run:" before the app's sentence; no_claim=when each happens.
  test("a Check that asks, is declined or is closed says its line whole", () => {
    const ended = (key: string) =>
      ({
        id: "call",
        tool: "run_command",
        source: "commands",
        input: {},
        status: "failed",
        commandProblem: { command: "mind.check", message: "", wording: { key, values: {} } },
      }) as unknown as Parameters<typeof commandCallText>[1];
    expect(commandCallText(en, ended("mindCheck.waitingForOk"))).toBe(
      "The check starts when you confirm it on the note.",
    );
    expect(commandCallText(zh, ended("mindCheck.waitingForOk"))).toBe(
      "在笔记里确认后，核对才会开始。",
    );
    expect(commandCallText(en, ended("mindCheck.declined"))).toBe(
      "The check didn’t run: you chose Not now on the note.",
    );
    expect(commandCallText(zh, ended("mindCheck.declined"))).toBe(
      "核对未开始：你在笔记里选择了“暂不”。",
    );
    expect(commandCallText(en, ended("mindCheck.closed"))).toBe(
      "The check didn’t run: the question on the note was closed.",
    );
    expect(commandCallText(zh, ended("mindCheck.closed"))).toBe("核对未开始：笔记里的提问已关闭。");
  });

  // protects=what came back from Recently deleted says so, in both languages, and Undo can take it back; fails_when=it reads as a delete or offers no Undo; no_claim=which items.
  test("what came back from Recently deleted says so", () => {
    const restored = done({
      command: "deleted.restore",
      items: [{ kind: "deleted", id: "d3", name: "Q3 memo" }],
    });
    expect(runText(en, [restored])).toBe("Restored 1 item from Recently deleted");
    expect(runText(zh, [restored])).toBe("已从回收站恢复 1 项");
    expect(undoable([restored])).toBe(true);
    expect(doneText(zh, done({ command: "deleted.deletePermanently", yours: "permanent" }))).toBe(
      "彻底删除只能由你来做，我不能做。在“回收站”里。",
    );
    expect(doneText(en, done({ command: "deleted.deletePermanently", yours: "permanent" }))).toBe(
      "Deleting for good is yours to do, not mine. It’s in Recently deleted.",
    );
  });

  // protects=a setting changed names the setting and its value as Settings shows them; fails_when=it shows the raw names; no_claim=every setting.
  test("a setting changed names it as Settings does", () => {
    const motion = done({
      command: "settings.change",
      setting: { name: "motion", from: "system", to: "reduced" },
    });
    expect(doneText(en, motion)).toBe("Changed “Motion” to “Reduced”");
    expect(undoable([motion])).toBe(true);
  });
});
