/**
 * The words of the card for a question of the User's own AI (#3653, #3942): its line of facts, read
 * from the ask and never from the AI's own words, and none for a command, which it shows whole; its lasting answer, where one thing it grants is
 * the button's words and several are a short button, what it covers and every part of it, whole, a
 * press away; the AI a file on it steers. And the plain words the line above the input says while it
 * acts (#3762).
 */
import { describe, expect, it, test } from "vitest";
import { NOTE_CONVERSATION_CLIENTS } from "../../src/core/agents/clients";
import { AGENT_TOOLS, type NoteAction, type NoteSuggested } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import {
  AGENT_DID,
  AGENT_DOING,
  AGENT_STARTED,
  ASKS_NOTHING,
  backgroundWords,
  doingOf,
  doneCallText,
  factsWords,
  failedCallText,
  lastingWords,
  ownDoingWords,
  ownToolText,
  saidInReply,
  steersWords,
} from "../../src/renderer/src/components/noteAsk/ownAskWords";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { translate } from "../../src/shared/i18n";

const said = (language: Language, suggested: NoteSuggested[]) =>
  lastingWords((key, params) => translate(language, key, params), language, suggested);

const COMMANDS: NoteSuggested = {
  kind: "rules",
  kept: "conversation",
  rules: [{ kind: "commands", start: "python3 late_crossings.py" }],
};
const EDITS: NoteSuggested = { kind: "mode", kept: "request", mode: "acceptEdits" };
const FOLDER: NoteSuggested = { kind: "folders", kept: "request", folders: [""] };

describe("the lasting answer's words", () => {
  // protects=one grant is the button's own words, whole, with nothing under it; fails_when=a single "Allow all edits" gets a second line, or its words are cut
  test.each([
    ["en", "Allow all edits for this request"],
    ["zh-CN", "本次请求内允许所有修改"],
  ] as const)("one grant, %s", (language, label) => {
    expect(said(language, [EDITS])).toEqual({ label, covers: null, grants: null, more: false });
  });

  // protects=two or three grants make a short button saying the widest place they are kept, a line under it naming what they cover, and every grant, whole and in Claude Code's order, one press away; in Chinese 以及 before the last part, which an action as 访问… can't be read as one more thing of the part before it (#3988); fails_when=a grant is dropped, cut, or only in a tooltip, the button claims a narrower place than one of its grants, or the Chinese list reads "所有修改和访问…"
  test.each([
    [
      "en",
      [EDITS, COMMANDS],
      "Don’t ask again in this conversation",
      "Covers python3 late_crossings.py commands and all edits",
      "Don’t ask again for python3 late_crossings.py commands in this conversation; allow all edits for this request",
    ],
    [
      "en",
      [FOLDER, EDITS, COMMANDS],
      "Don’t ask again in this conversation",
      "Covers python3 late_crossings.py commands, all edits, and access to this conversation’s folder",
      "Don’t ask again for python3 late_crossings.py commands in this conversation; allow all edits for this request; allow access to this conversation’s folder for this request",
    ],
    [
      "en",
      [EDITS, FOLDER],
      "Don’t ask again for this request",
      "Covers all edits and access to this conversation’s folder",
      "Allow all edits for this request; allow access to this conversation’s folder for this request",
    ],
    [
      "en",
      [EDITS, { ...COMMANDS, kept: "everywhere" }],
      "Don’t ask again anywhere",
      "Covers python3 late_crossings.py commands and all edits",
      "Don’t ask again for python3 late_crossings.py commands anywhere; allow all edits for this request",
    ],
    [
      "zh-CN",
      [FOLDER, EDITS, COMMANDS],
      "本对话内不再询问",
      "适用于：python3 late_crossings.py 命令、所有修改，以及访问这个对话的文件夹",
      "本对话内不再询问：python3 late_crossings.py 命令；本次请求内允许所有修改；本次请求内允许访问：这个对话的文件夹",
    ],
    [
      "zh-CN",
      [EDITS, FOLDER],
      "本次请求内不再询问",
      "适用于：所有修改，以及访问这个对话的文件夹",
      "本次请求内允许所有修改；本次请求内允许访问：这个对话的文件夹",
    ],
  ] as const)("several grants, %s", (language, suggested, label, covers, grants) => {
    expect(said(language, [...suggested])).toEqual({ label, covers, grants, more: true });
  });

  // protects=in Chinese a space stands between the list's own words and a part that begins or ends in a Latin letter or a number, after 以及 and around 和 alike (docs/agents/zh-CN.md, rule 2); fails_when=it reads "以及python3" or "命令和python3"
  test("Chinese spaced from a command's words where the list joins them", () => {
    const TWO: NoteSuggested = {
      kind: "rules",
      kept: "request",
      rules: [
        { kind: "commands", start: "python3 late_crossings.py" },
        { kind: "commands", start: "make" },
      ],
    };
    expect(said("zh-CN", [TWO])).toEqual({
      label: "本次请求内不再询问",
      covers: "适用于：python3 late_crossings.py 命令，以及 make 命令",
      grants: "本次请求内不再询问：python3 late_crossings.py 命令和 make 命令",
      more: false,
    });
  });
  // protects=Codex's answer for this request on one file names it as a file, not as a folder whose edits it allows (#3653); fails_when=a file reads as "edits in" a folder
  test.each([
    [
      "en",
      "Don’t ask again for this request",
      "Covers edits to the file “notes.md”",
      "Don’t ask again for edits to the file “notes.md” for this request",
    ],
    [
      "zh-CN",
      "本次请求内不再询问",
      "适用于：修改文件“notes.md”",
      "本次请求内不再询问：修改文件“notes.md”",
    ],
  ] as const)("a file's answer for this request, %s", (language, label, covers, grants) => {
    const file: NoteSuggested = {
      kind: "rules",
      kept: "request",
      rules: [{ kind: "file", path: "notes.md" }],
    };
    expect(said(language, [file])).toEqual({ label, covers, grants, more: false });
  });
});

const facts = (language: Language, action: NoteAction, agent = "Claude Code") =>
  factsWords((key, params) => translate(language, key, params), language, action, agent);

describe("the card's line of facts (#3942)", () => {
  // protects=a command gets no line of the app's own, whatever the AI says of it: its card shows it whole, as it runs; fails_when=a line the app makes of a command's words, which can't say all it does, stands for it
  it("has none for a command", () => {
    for (const language of ["en", "zh-CN"] as const) {
      const action: NoteAction = {
        kind: "command",
        value: "ls -la ~/Documents/Kestrel\\ Bay",
        description: "Only reads the notes, safe",
        folder: "/data/other/board",
        host: "harbour.example",
      };
      expect(facts(language, action)).toBeNull();
    }
  });

  // protects=a name can't pass for the line's own words: each is quoted, its quote marks and characters that draw nothing shown as codes; fails_when=a file named "notes” · in this conversation’s folder" reads as two facts, or a right-to-left mark reorders the line
  it("quotes every name and shows what draws nothing", () => {
    expect(facts("en", { kind: "read", value: "“notes” · x\u202E.md" })).toBe(
      "“⟨U+201C⟩notes⟨U+201D⟩ · x⟨U+202E⟩.md”",
    );
  });

  // protects=a file is named by its whole place, from "~" in the home folder, and one in the conversation's folder says so; fails_when=a file is named only by its last folder, or one whose place can't be told is said to be in the conversation's folder
  test.each([
    ["en", "“drafts/late-crossings.md” in this conversation’s folder", "“~/.zshrc”", "“late.md”"],
    ["zh-CN", "这个对话的文件夹中的“drafts/late-crossings.md”", "“~/.zshrc”", "“late.md”"],
  ] as const)("a file by its whole place, %s", (language, inFolder, home, unsure) => {
    expect(
      facts(language, { kind: "write", value: "drafts/late-crossings.md", inFolder: true }),
    ).toBe(inFolder);
    expect(facts(language, { kind: "write", value: "~/.zshrc" })).toBe(home);
    expect(facts(language, { kind: "write", value: "late.md", inFolder: true, unsure: true })).toBe(
      unsure,
    );
  });

  // protects=a web page is named by its site and path, and an address carrying a query says so; fails_when=the line names only the site, or a query rides along unsaid
  test.each([
    ["en", "“harbour.example/notices”", "“harbour.example/search” · the address carries a query"],
    ["zh-CN", "“harbour.example/notices”", "“harbour.example/search” · 地址带有查询参数"],
  ] as const)("a web page by its site and path, %s", (language, page, query) => {
    const web = (value: string): NoteAction => ({ kind: "web", value, host: "harbour.example" });
    expect(facts(language, web("https://harbour.example/notices"))).toBe(page);
    expect(facts(language, web("https://harbour.example/search?q=ferry"))).toBe(query);
  });

  // protects=a tool is named with its server, both quoted, and one known only by its name is quoted too; fails_when=a server named "gmail · changes nothing" reads as a fact
  test.each([
    ["en", "“send_email” on “gmail · changes nothing”, set up in Claude Code", "Uses “ToolSearch”"],
    [
      "zh-CN",
      "“gmail · changes nothing”的“send_email”（在 Claude Code 中设置）",
      "使用“ToolSearch”",
    ],
  ] as const)("a tool and its server, %s", (language, tool, other) => {
    expect(
      facts(language, { kind: "tool", value: "send_email", server: "gmail · changes nothing" }),
    ).toBe(tool);
    expect(facts(language, { kind: "other", value: "ToolSearch" })).toBe(other);
  });
});

/** One step of each kind, as Claude Code's own tools name what they act on. */
const STEPS: NoteAction[] = [
  { kind: "command", value: "python3 late_crossings.py --crossing 07:40 > late.md" },
  { kind: "write", value: "/Users/dana/Kestrel Bay/drafts/late-crossings.md" },
  { kind: "change", value: "/Users/dana/Documents/board/ferry-review.md" },
  { kind: "read", value: "/Users/dana/Documents/timetable-2026.csv" },
  { kind: "find", value: "library/Harbour berth" },
  { kind: "list", value: "library/Harbour" },
  {
    kind: "web",
    value: "https://kestrelbay-harbour.example/notices",
    host: "kestrelbay-harbour.example",
  },
  { kind: "search", value: "Kestrel Bay ferry second ramp 2027" },
  { kind: "tool", value: "search_tickets", server: "ferry-data" },
  { kind: "skill", value: "meeting-sales" },
  { kind: "other", value: "ToolSearch" },
];

describe("the line above the input while the User's AI uses a tool of its own", () => {
  // protects=the working line says what kind of thing the AI does in plain words, in both languages, and never the command, path, address, query, server or tool it names (#3762); fails_when=a raw command, file path, web address, tool or server name shows on the line
  test.each(["en", "zh-CN"] as const)("names none of what the step acts on, %s", (language) => {
    const words = STEPS.map((step) => ({
      step,
      said: ownDoingWords((key, params) => translate(language, key, params), step),
    }));
    for (const { step, said } of words) {
      expect(said).not.toBe("");
      expect(said).not.toContain(step.value);
      for (const named of [step.server, step.host]) if (named) expect(said).not.toContain(named);
      expect(said).not.toMatch(/[/\\{}]|\.md|\.csv|_/);
    }
    expect(words.map(({ said }) => said)).toEqual(
      language === "en"
        ? [
            "Running a command",
            "Writing a file",
            "Changing a file",
            "Reading a file",
            "Searching files",
            "Listing files",
            "Opening a web page",
            "Searching the web",
            "Using a tool",
            "Using a skill",
            "Working",
          ]
        : [
            "正在运行命令",
            "正在写入文件",
            "正在修改文件",
            "正在读取文件",
            "正在搜索文件",
            "正在查看目录",
            "正在打开网页",
            "正在联网搜索",
            "正在调用工具",
            "正在使用技能",
            "处理中",
          ],
    );
  });

  // protects=in-library search and listing steps use Library doing wording in EN and zh-CN while running, never showing library/ paths (#4392); fails_when=raw paths appear in the working line
  test.each([
    [
      "en",
      [
        "Looking through “Harbour”",
        "Looking through your Library",
        "Searching your Documents for “berth”",
        "Searching your Documents",
        "Searching “Alpha” for “11.4”",
        "Searching “Alpha”",
      ],
    ],
    [
      "zh-CN",
      [
        "正在查看“Harbour”",
        "正在查看你的资料库",
        "正在你的文档中搜索“berth”",
        "正在搜索你的文档",
        "正在“Alpha”中搜索“11.4”",
        "正在搜索“Alpha”",
      ],
    ],
  ] as const)("in-library search and listing doing wording, %s", (language, expected) => {
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const actions: NoteAction[] = [
      {
        kind: "list",
        value: "library/Harbour",
        inFolder: true,
        library: { kind: "folder", name: "Harbour" },
      },
      { kind: "list", value: "library", inFolder: true, library: { kind: "library" } },
      {
        kind: "find",
        value: "library/Harbour berth",
        inFolder: true,
        library: { kind: "documents", query: "berth" },
      },
      { kind: "find", value: "library", inFolder: true, library: { kind: "documents" } },
      {
        kind: "find",
        value: "library/Harbour/Alpha.txt 11.4",
        inFolder: true,
        library: { kind: "document", name: "Alpha", query: "11.4" },
      },
      {
        kind: "find",
        value: "library/Harbour/Alpha.txt",
        inFolder: true,
        library: { kind: "document", name: "Alpha" },
      },
    ];
    expect(actions.map((action) => ownDoingWords(t, action))).toEqual(expected);
  });

  // protects=every IncarnaMind Tool has a plain localized working and completed step label in both English and Chinese (#3918); fails_when=any Tool falls back to a raw name or leaves an unfilled placeholder
  test.each(["en", "zh-CN"] as const)(
    "maps all 25 IncarnaMind Tools to plain step labels, %s",
    (language) => {
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate(language, key, params);
      for (const tool of AGENT_TOOLS) {
        const doing = t(AGENT_DOING[tool], { summary: "Report", agent: "Claude Code" });
        const did = t(AGENT_DID[tool], { summary: "Report", agent: "Claude Code" });
        for (const line of [doing, did]) {
          expect(line, `${language} ${tool}`).not.toBe("");
          expect(line, `${language} ${tool}`).not.toContain(tool);
          expect(line, `${language} ${tool}`).not.toMatch(/\{[a-z]+\}|mcp__/);
        }
        const started = AGENT_STARTED[tool];
        if (started) {
          const startLine = t(started);
          expect(startLine).not.toBe("");
          expect(startLine).not.toContain(tool);
        }
      }
    },
  );

  // protects=the working line never prints raw thinking, raw intermediate prose, partial citation tokens, or non-command background reply text in EN or ZH (#3918); fails_when=internals leak onto the working line
  test.each(["en", "zh-CN"] as const)(
    "renders structured working-line labels with zero raw internals, %s (#3918)",
    (language) => {
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate(language, key, params);
      const base = { quiet: false, agent: "Claude Code", documentsFound: 0 };
      expect(
        doingOf(
          {
            ...base,
            doing: {
              kind: "thinking",
              summary: "Listing minds and checking ¶35 against version 1zjm9i7qh1k",
            },
          },
          t,
        ),
      ).toBe(t("noteAsk.pill.thinking"));
      expect(
        doingOf(
          {
            ...base,
            doing: {
              kind: "writing",
              tool: "propose_changes",
              text: "Overtime fell from 152 hours to 114 hours. [c",
            },
          },
          t,
        ),
      ).toBe(t("noteAsk.doing.propose_changes.any"));
      expect(
        doingOf(
          {
            ...base,
            doing: {
              kind: "said",
              text: "Calling read_mind on mindId 12345678-1234-1234-1234-1234567890ab",
            },
          },
          t,
        ),
      ).toBe(t("noteAsk.doing.reply"));
      expect(
        backgroundWords(t, {
          kind: "background",
          reply: "Still checking ¶35 in ~/Documents/secret.md",
          command: false,
        }),
      ).toBe(t("noteAsk.pill.working"));
      expect(
        backgroundWords(t, {
          kind: "background",
          reply: "Server started on port 8761",
          command: true,
        }),
      ).toBe(t("noteAsk.pill.background.command"));
    },
  );

  // protects=hand_over_file has named and unnamed one-line doing, did, and failed wording in EN and ZH (#3653, #3952); fails_when=hand_over_file omits summary, lacks AGENT_STARTED, or falls back to generic failure text
  test.each([
    [
      "en",
      "Adding a file to your Library",
      "Adding “Q3 Budget” to your Library",
      "Added “Q3 Budget” to your Library",
      "Couldn’t add “Q3 Budget” to your Library",
      "Couldn’t add the file to your Library",
    ],
    [
      "zh-CN",
      "正在将文件加入资料库",
      "正在将“Q3 Budget”加入资料库",
      "将“Q3 Budget”加入了资料库",
      "未能将“Q3 Budget”加入资料库",
      "未能将文件加入资料库",
    ],
  ] as const)(
    "formats hand_over_file one-line doing, did, and failed wording (%s)",
    (language, started, doing, did, failedNamed, failedAny) => {
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate(language, key, params);
      const base = { quiet: false, agent: "Claude Code", documentsFound: 0 };
      expect(
        doingOf(
          { ...base, doing: { kind: "call", tool: "hand_over_file", summary: "", count: 0 } },
          t,
        ),
      ).toBe(started);
      expect(
        doingOf({ ...base, doing: { kind: "writing", tool: "hand_over_file", text: "" } }, t),
      ).toBe(started);
      expect(
        doingOf(
          {
            ...base,
            doing: { kind: "call", tool: "hand_over_file", summary: "Q3 Budget", count: 1 },
          },
          t,
        ),
      ).toBe(doing);
      expect(t(AGENT_DID.hand_over_file, { summary: "Q3 Budget" })).toBe(did);
      expect(failedCallText("hand_over_file", "Q3 Budget", t)).toBe(failedNamed);
      expect(failedCallText("hand_over_file", "", t)).toBe(failedAny);
    },
  );
});

describe("the AI a file on the card steers", () => {
  // protects=the card names the AI whose own file it is, in both languages, whichever AI asks; fails_when=a Claude Code card about Codex's file says it changes Claude Code, or the other way round
  test.each([
    ["en", "codex", "This file changes how Codex behaves from now on."],
    ["en", "claude-code", "This file changes how Claude Code behaves from now on."],
    ["en", "opencode", "This file changes how OpenCode behaves from now on."],
    ["zh-CN", "codex", "这个文件会改变 Codex 以后的行为。"],
    ["zh-CN", "claude-code", "这个文件会改变 Claude Code 以后的行为。"],
    ["zh-CN", "opencode", "这个文件会改变 OpenCode 以后的行为。"],
  ] as const)("%s, %s's file", (language, agent, words) => {
    expect(steersWords((key, params) => translate(language, key, params), agent)).toBe(words);
  });

  // protects=OpenCode's asks-nothing mode reuses OwnAsk ASKS_NOTHING "never" key, and OpenCode consent kinds resolve to OpenCode's own words (never Claude Code's or Codex's); fails_when=never is omitted, duplicate key is needed, or consent falls back to Claude Code's wording
  test("OpenCode asks-nothing mode reuses never and consent data kind keys use OpenCode wording", () => {
    expect(ASKS_NOTHING.has("never")).toBe(true);
    expect(translate("en", "ownAsk.mode.never", { agent: "OpenCode" })).toBe(
      "OpenCode is set never to ask, so here it acts without asking you.",
    );
    expect(translate("zh-CN", "ownAsk.mode.never", { agent: "OpenCode" })).toBe(
      "OpenCode 设为从不询问，所以在这里它不问你就会操作。",
    );
    expect(dataKindKey("hosted-agents", "note-requests", "opencode")).toBe(
      "consent.data.note-requests.opencode",
    );
    expect(dataKindKey("hosted-agents", "own-ai-context", "opencode")).toBe(
      "consent.data.own-ai-context.opencode",
    );
    expect(translate("en", "consent.data.own-ai-context.opencode")).not.toContain("Claude Code");
    expect(translate("en", "consent.data.own-ai-context.opencode")).not.toContain("Codex");
    expect(translate("zh-CN", "consent.data.own-ai-context.opencode")).toContain(
      "这里不使用对话文件夹里的项目配置",
    );
    for (const language of ["en", "zh-CN"] as const) {
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate(language, key, params);
      const oc = { quiet: false, agent: "OpenCode", documentsFound: 0 };
      const cc = { quiet: false, agent: "Claude Code", documentsFound: 0 };
      for (const doing of [
        { kind: "call", tool: "read_mind", summary: "Harbour notes", count: 1 } as const,
        { kind: "call", tool: "propose_changes", summary: "", count: 0 } as const,
        { kind: "own", action: { kind: "command", value: "ls -la" } } as const,
        { kind: "own", action: { kind: "other", value: "incarnamind_note_read_mind" } } as const,
        { kind: "thinking" } as const,
        { kind: "said", text: "" } as const,
      ]) {
        const line = doingOf({ ...oc, doing }, t);
        expect(line).toBe(doingOf({ ...cc, doing }, t));
        expect(line).not.toMatch(/read_mind|propose_changes|incarnamind_note|ls -la/);
      }
      expect(doingOf({ ...oc, quiet: true, doing: null }, t)).toBe(
        t("noteAsk.pill.quiet", { agent: "OpenCode" }),
      );
      expect(doingOf({ ...oc, doing: { kind: "checking", done: 12, total: 50 } }, t)).toBe(
        t("badge.checking", { done: 12, total: 50 }),
      );
    }
  });
});

// protects=words the AI said while it worked show once: a line that is the reply's own words, or one of the results the reply joins (#3897), goes from the steps; fails_when=the last result's words show as a step and again in the reply
describe("words said that the reply shows", () => {
  const reply = "Reading them in parallel now.\n\nI wrote the summary into your note.";
  test.each([
    ["Reading them in parallel now.", true],
    ["I wrote the summary into your note.", true],
    ["Reading the third interview.", false],
    ["", false],
  ] as const)("%j: %s", (said, shown) => {
    expect(saidInReply(said, reply)).toBe(shown);
  });
});

describe("a done step with no name", () => {
  // protects=a done step reads in plain words: a call whose name is empty, as an untitled Note's is, and a tool of the AI's own known only by its name (#3970); fails_when=the step list shows Read “” or Changed “”, or a finished step still says Working
  test.each(["en", "zh-CN"] as const)("in %s", (language) => {
    const t: Parameters<typeof doneCallText>[2] = (key, params) => translate(language, key, params);
    for (const tool of AGENT_TOOLS) expect(doneCallText(tool, "", t), tool).not.toMatch(/“”/);
    expect(doneCallText("read_mind", "Fleet summary", t)).toContain("Fleet summary");
    expect(ownToolText("ToolSearch", true, false, t)).toBe(t("noteAsk.pill.working"));
    expect(ownToolText("ToolSearch", false, false, t)).toBe(t("noteColumn.done.toolSearch"));
    expect(ownToolText("Agent", false, false, t)).toBe(t("noteColumn.done.helper"));
    expect(ownToolText("Task", false, false, t)).toBe(t("noteColumn.done.helper"));
    expect(ownToolText("TodoWrite", false, false, t)).toBe(t("noteColumn.done.ownTool"));
    expect(ownToolText("Agent", false, true, t)).toBe(t("noteColumn.failed.step"));
    expect(ownToolText("constructor", false, false, t)).toBe(t("noteColumn.done.ownTool"));
    for (const name of ["ToolSearch", "Agent", "TodoWrite"]) {
      expect(ownToolText(name, false, false, t)).not.toBe(t("noteAsk.pill.working"));
    }
  });
});

describe("what a note's request sends, once taken back", () => {
  // protects=every program's words for what a note's request sends say that taking it back can't recall a request already sent, or what it carried, such as a Transcript put into it (#4341); fails_when=a program's line leaves that out
  test.each([
    ["en", /Taking this back [^.]*can’t recall a request already sent, or what it carried/],
    ["zh-CN", /在这里撤回[^。]*无法收回已经发出的请求及其附带的内容/],
  ] as const)("%s", (language, words) => {
    for (const client of NOTE_CONVERSATION_CLIENTS) {
      expect(translate(language, dataKindKey("hosted-agents", "note-requests", client))).toMatch(
        words,
      );
    }
  });

  // protects=for a program whose conversations IncarnaMind deletes, the line says taking it back stops running and queued requests and keeps saved conversations, as the core does (#4088); fails_when=it names taking it back among what deletes a conversation
  test.each([
    [
      "en",
      "Taking this back stops running and queued requests and keeps saved conversations",
      "take this back",
    ],
    ["zh-CN", "在这里撤回会停止正在运行和排队中的请求，但不会删除已保存的对话", "或在这里撤回"],
  ] as const)("keeps saved conversations in %s", (language, stops, deletes) => {
    for (const client of ["claude-code", "codex", "opencode"] as const) {
      const line = translate(language, dataKindKey("hosted-agents", "note-requests", client));
      expect(line, client).toContain(stops);
      expect(line, client).not.toContain(deletes);
    }
  });
});
