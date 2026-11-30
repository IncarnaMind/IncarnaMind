/**
 * The words of the lasting answer on the card for a question of the User's own AI (#3653): one
 * thing it grants is the button's words; several are a short button and every one of them, whole,
 * under it; the AI a file on it steers. And the plain words the line above the input says while it
 * acts (#3762).
 */
import { describe, expect, test } from "vitest";
import { AGENT_TOOLS, type NoteAction, type NoteSuggested } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import {
  AGENT_DID,
  AGENT_DOING,
  AGENT_STARTED,
  ASKS_NOTHING,
  backgroundWords,
  doingOf,
  failedCallText,
  lastingWords,
  ownDoingWords,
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
    expect(said(language, [EDITS])).toEqual({ label, grants: null });
  });

  // protects=two or three grants make a short button saying the widest place they are kept, and every grant, whole and in Claude Code's order, in the line under it; fails_when=a grant is dropped, cut, or only in a tooltip, or the button claims a narrower place than one of its grants
  test.each([
    [
      "en",
      [EDITS, COMMANDS],
      "Don’t ask again in this conversation",
      "Don’t ask again for python3 late_crossings.py commands in this conversation; allow all edits for this request",
    ],
    [
      "en",
      [FOLDER, EDITS, COMMANDS],
      "Don’t ask again in this conversation",
      "Don’t ask again for python3 late_crossings.py commands in this conversation; allow all edits for this request; allow access to this conversation’s folder for this request",
    ],
    [
      "en",
      [EDITS, FOLDER],
      "Don’t ask again for this request",
      "Allow all edits for this request; allow access to this conversation’s folder for this request",
    ],
    [
      "en",
      [EDITS, { ...COMMANDS, kept: "everywhere" }],
      "Don’t ask again anywhere",
      "Don’t ask again for python3 late_crossings.py commands anywhere; allow all edits for this request",
    ],
    [
      "zh-CN",
      [FOLDER, EDITS, COMMANDS],
      "本对话内不再询问",
      "本对话内不再询问：python3 late_crossings.py 命令；本次请求内允许所有修改；本次请求内允许访问：这个对话的文件夹",
    ],
  ] as const)("several grants, %s", (language, suggested, label, grants) => {
    expect(said(language, [...suggested])).toEqual({ label, grants });
  });
  // protects=Codex's answer for this request on one file names it as a file, not as a folder whose edits it allows (#3653); fails_when=a file reads as "edits in" a folder
  test.each([
    ["en", "Don’t ask again for edits to the file notes.md for this request"],
    ["zh-CN", "本次请求内不再询问：修改文件 notes.md"],
  ] as const)("a file's answer for this request, %s", (language, label) => {
    const file: NoteSuggested = {
      kind: "rules",
      kept: "request",
      rules: [{ kind: "file", path: "notes.md" }],
    };
    expect(said(language, [file])).toEqual({ label, grants: null });
  });
});

/** One step of each kind, as Claude Code's own tools name what they act on. */
const STEPS: NoteAction[] = [
  { kind: "command", value: "python3 late_crossings.py --crossing 07:40 > late.md" },
  { kind: "write", value: "/Users/dana/Kestrel Bay/drafts/late-crossings.md" },
  { kind: "change", value: "/Users/dana/Documents/board/ferry-review.md" },
  { kind: "read", value: "/Users/dana/Documents/timetable-2026.csv" },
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
            "正在打开网页",
            "正在联网搜索",
            "正在调用工具",
            "正在使用技能",
            "处理中",
          ],
    );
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
