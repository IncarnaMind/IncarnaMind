import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { unreadyReasonOf } from "../../src/core/agents/conversationFilesLayout";
import {
  lookupConversationFile,
  planConversationFiles,
} from "../../src/core/agents/conversationFilesPlan";
import { stripRawHandlesFromReply } from "../../src/core/agents/conversationFilesPrompt";
import { createConversationFilesSync } from "../../src/core/agents/conversationFilesSync";
import { createMirroredStepTracker } from "../../src/core/agents/conversationFilesTurn";
import { createRunReadTracker } from "../../src/core/agents/readCoverage";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import type { NodeJSON } from "../../src/shared/blockJson";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { NO_MODEL_FILES } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";

const SCAN_IMAGE = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close?(): Promise<void>;
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error("Expected started or sent turn");
  }
  const { turnId } = start;
  const done = () =>
    events.find(
      (each) =>
        each.turnId === turnId &&
        (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
    );
  const existing = done();
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Turn ${turnId} did not end in time`));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (
        event.turnId === turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped")
      ) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

async function setupConversationCore(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  options: {
    conversationFiles: boolean;
    scanScript?: FakeScanScript;
  },
) {
  const conversationsDir = await createSourceFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => true,
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        const dir = request.conversation
          ? await folderFor(request.conversation.key)
          : conversationsDir;
        return await act(agent, request, dir);
      } finally {
        await agent.close?.();
      }
    },
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  const { core } = await startAgentsCore(checkingModel({}), {
    ownAi,
    ...(options.conversationFiles && { conversationFiles: true, conversationFilesStore: store }),
    ...(options.scanScript && {
      textRecognizer: createFakeTextRecognizer({ script: options.scanScript }),
      textRecognitionModelSource: NO_MODEL_FILES,
    }),
  });
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  await core.setAgentsEnabled(true);
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  return { core, events, pairing };
}

function indexEntryFor(indexText: string, docName: string): { path: string; line: string } {
  const line = indexText
    .split("\n")
    .find(
      (each) =>
        each.startsWith(`- ${CONVERSATION_LIBRARY_DIR}/`) && each.includes(`| ${docName} |`),
    );
  expect(line, `Expected ${docName} under Documents in INDEX.txt:\n${indexText}`).toBeDefined();
  const path = line?.slice(2).split(" | ")[0]?.trim() ?? "";
  expect(path).not.toBe("");
  return { path, line: line ?? "" };
}

function emitMirroredFileRead(request: RunRequest, id: string, relPath: string): void {
  request.progress?.({
    kind: "own",
    id,
    state: "going",
    action: { kind: "read", value: relPath, inFolder: true },
  });
  request.progress?.({
    kind: "own",
    id,
    state: "done",
    action: { kind: "read", value: relPath, inFolder: true },
  });
}

describe("stripRawHandlesFromReply preserves Markdown byte-for-byte (#4392)", () => {
  it("preserves 4- and 8-space fenced code, nested lists, hard line breaks, inline code, fences, prose stripping, cut-off tails, and Chinese without spaces", () => {
    const fencedCode = [
      "```ts",
      "function check(items: string[]) {",
      "    for (const item of items) {",
      '        console.log("[cite:deadbeef] [:1.2ab]", item);',
      "    }",
      "}",
      "```",
    ].join("\n");
    expect(stripRawHandlesFromReply(fencedCode, true)).toBe(fencedCode);
    expect(stripRawHandlesFromReply(fencedCode, false)).toBe(fencedCode);

    const tildeFence = [
      "~~~txt",
      "    [cite:abcd1234]",
      "        [:1.2ab] [cite:p1: exact quote]",
      "~~~",
    ].join("\n");
    expect(stripRawHandlesFromReply(tildeFence, true)).toBe(tildeFence);

    const nestedList = ["- parent", "  - child", "    - grandchild"].join("\n");
    expect(stripRawHandlesFromReply(nestedList, true)).toBe(nestedList);

    const nestedListWithProseTags = [
      "- parent [:1.2ab]",
      "  - child [cite:deadbeef] detail",
      "    - grandchild [:2.1cd].",
    ].join("\n");
    expect(stripRawHandlesFromReply(nestedListWithProseTags, true)).toBe(
      ["- parent", "  - child detail", "    - grandchild."].join("\n"),
    );

    const hardBreak = "First line  \nSecond line";
    expect(stripRawHandlesFromReply(hardBreak, true)).toBe(hardBreak);
    expect(stripRawHandlesFromReply("First line  [:1.2ab]\nSecond line", true)).toBe(hardBreak);
    expect(stripRawHandlesFromReply("First line [:1.2ab]  \nSecond line", true)).toBe(hardBreak);

    const inlineCode =
      "Use `[cite:deadbeef]`, `[:1.2ab]`, ``[cite:abcde.1]`` and `[cite:p1: quote]` verbatim.";
    expect(stripRawHandlesFromReply(inlineCode, true)).toBe(inlineCode);

    const proseCases: readonly [string, string][] = [
      ["Revenue was $48.2M [:1.2ab] [cite:abcd1234].", "Revenue was $48.2M."],
      ["Word [:1.2ab] next", "Word next"],
      ["Word [cite:deadbeef] next", "Word next"],
      ["Word  [:1.2ab] next", "Word  next"],
      ["Word [:1.2ab][:2.3cd] next", "Word next"],
      ["[:1.2ab] Leading line", "Leading line"],
      ["  [:1.2ab] Indented line", "  Indented line"],
      ["Quoted [cite:p1: exact quote] and [cite:abcde.1] end.", "Quoted and end."],
      ["Short list [:1.2ab, .3cd] done.", "Short list done."],
      [
        "Keep `[cite:deadbeef]` in code but strip [cite:deadbeef] in prose.",
        "Keep `[cite:deadbeef]` in code but strip in prose.",
      ],
    ];
    for (const [input, expected] of proseCases) {
      expect(stripRawHandlesFromReply(input, true), input).toBe(expected);
    }

    const chineseCases: readonly [string, string][] = [
      ["第一句[:1.2ab]第二句。", "第一句第二句。"],
      ["第一句[cite:deadbeef]。", "第一句。"],
      ["青湾冷库[:1.2ab]记录27次[cite:abcd1234]。", "青湾冷库记录27次。"],
    ];
    for (const [input, expected] of chineseCases) {
      expect(stripRawHandlesFromReply(input, true), input).toBe(expected);
    }

    const streamingCutoffCases: readonly [string, string][] = [
      ["First sentence. [", "First sentence."],
      ["First sentence. [:", "First sentence."],
      ["First sentence. [:1", "First sentence."],
      ["First sentence. [:1.2a", "First sentence."],
      ["First sentence. [cite", "First sentence."],
      ["First sentence. [cite:abc", "First sentence."],
      ["第一句。[:1", "第一句。"],
      ["Line one  [:1.2a", "Line one  "],
      ["```ts\n    const x = [:1", "```ts\n    const x = [:1"],
    ];
    for (const [input, expected] of streamingCutoffCases) {
      expect(stripRawHandlesFromReply(input, false), input).toBe(expected);
    }

    expect(stripRawHandlesFromReply("Use `[cite:deadbeef]` then [", true)).toBe(
      "Use `[cite:deadbeef]` then [",
    );
    expect(stripRawHandlesFromReply("```txt\n[cite:deadbeef]\n```\nList [", true)).toBe(
      "```txt\n[cite:deadbeef]\n```\nList [",
    );
    expect(stripRawHandlesFromReply("First sentence. [cite", true)).toBe("First sentence.");
    expect(stripRawHandlesFromReply("First sentence. [:1", true)).toBe("First sentence.");
  });

  it("protects fences in nested lists and blockquotes identically to markdownToBlocks (final and streamed) and strips bare indented lines", () => {
    const collectCodeBlocks = (nodes: readonly NodeJSON[]): string[] => {
      const out: string[] = [];
      for (const node of nodes) {
        if (node.type === "codeBlock") {
          out.push((node.content ?? []).map((each) => each.text ?? "").join(""));
        } else if (node.content) {
          out.push(...collectCodeBlocks(node.content));
        }
      }
      return out;
    };

    const assertStreamMonotonic = (raw: string, expected: string) => {
      expect(stripRawHandlesFromReply(raw, true)).toBe(expected);
      let prev = "";
      for (let len = 1; len <= raw.length; len += 1) {
        const shown = stripRawHandlesFromReply(raw.slice(0, len), false);
        const committed = prev.trimEnd();
        expect(
          shown.startsWith(committed),
          `Streamed output shrank at len=${len}: prev=${JSON.stringify(prev)}, shown=${JSON.stringify(shown)}`,
        ).toBe(true);
        prev = shown;
      }
      expect(stripRawHandlesFromReply(raw, true).startsWith(prev.trimEnd())).toBe(true);
    };

    const listTwoDeepRaw = [
      "- Outer [cite:aaaa1111]",
      "  - Inner [cite:aaaa2222]",
      "    ```ts",
      '    const keep = "[cite:bbbb1111]";',
      "    ```",
      "    After [cite:aaaa3333]",
    ].join("\n");
    const listTwoDeepExpected = [
      "- Outer",
      "  - Inner",
      "    ```ts",
      '    const keep = "[cite:bbbb1111]";',
      "    ```",
      "    After",
    ].join("\n");
    assertStreamMonotonic(listTwoDeepRaw, listTwoDeepExpected);
    expect(collectCodeBlocks(markdownToBlocks(listTwoDeepExpected))).toEqual([
      'const keep = "[cite:bbbb1111]";',
    ]);

    const blockquoteRaw = [
      "> Before [cite:cccc1111]",
      "> ```",
      "> keep [cite:dddd1111]",
      "> ```",
      "> After [cite:cccc2222]",
    ].join("\n");
    const blockquoteExpected = [
      "> Before",
      "> ```",
      "> keep [cite:dddd1111]",
      "> ```",
      "> After",
    ].join("\n");
    assertStreamMonotonic(blockquoteRaw, blockquoteExpected);
    expect(collectCodeBlocks(markdownToBlocks(blockquoteExpected))).toEqual([
      "keep [cite:dddd1111]",
    ]);

    const listInQuoteRaw = [
      "> - Item [cite:eeee1111]",
      ">   ~~~py",
      '>   val = "[cite:ffff1111]"',
      ">   ~~~",
      ">   After [cite:eeee2222]",
    ].join("\n");
    const listInQuoteExpected = [
      "> - Item",
      ">   ~~~py",
      '>   val = "[cite:ffff1111]"',
      ">   ~~~",
      ">   After",
    ].join("\n");
    assertStreamMonotonic(listInQuoteRaw, listInQuoteExpected);
    expect(collectCodeBlocks(markdownToBlocks(listInQuoteExpected))).toEqual([
      'val = "[cite:ffff1111]"',
    ]);

    // Bare 4-space indented lines without a fence are paragraphs in markdownToBlocks, not code blocks,
    // so stray tags there are stripped while keeping indentation and surrounding spaces intact.
    const indented = "    indented code block [cite:abcd1234]  x";
    expect(collectCodeBlocks(markdownToBlocks(indented))).toEqual([]);
    expect(stripRawHandlesFromReply(indented, true)).toBe("    indented code block  x");
  });

  it("removes backslash-escaped tags and their backslash in running text while keeping them literal inside code", () => {
    const runningCases: readonly [string, string][] = [
      ["Revenue rose \\[cite:abcd1234].", "Revenue rose."],
      ["Revenue rose \\[cite:abcd1234] in 2025.", "Revenue rose in 2025."],
      ["Revenue rose \\[cite:abcd1234\\] in 2025.", "Revenue rose in 2025."],
      ["\\[cite:abcd1234] Leading text.", "Leading text."],
      ["Short handle \\[:1.2ab] and \\[:1.2ab\\].", "Short handle and."],
      ["Keep literal \\\\[cite:abcd1234].", "Keep literal \\\\."],
      ["Keep literal \\\\\\[cite:abcd1234].", "Keep literal \\\\."],
    ];
    for (const [input, expected] of runningCases) {
      expect(stripRawHandlesFromReply(input, true), input).toBe(expected);
    }

    // Streaming an escaped tag holds back the backslash and tag until settled so nothing shown is taken back.
    const streamedEscaped = "Revenue rose \\[cite:abcd1234] in 2025.";
    let prev = "";
    for (let len = 1; len <= streamedEscaped.length; len += 1) {
      const shown = stripRawHandlesFromReply(streamedEscaped.slice(0, len), false);
      expect(shown).not.toContain("\\");
      expect(shown).not.toContain("[cite:");
      expect(shown.startsWith(prev.trimEnd())).toBe(true);
      prev = shown;
    }
    expect(stripRawHandlesFromReply(streamedEscaped, true)).toBe("Revenue rose in 2025.");

    // Inside inline code and fenced code blocks (top-level and nested), escaped tags stay verbatim.
    const inInlineCode = "Literal `\\[cite:abcd1234]` and `\\[:1.2ab]` stay.";
    expect(stripRawHandlesFromReply(inInlineCode, true)).toBe(inInlineCode);

    const inFencedCode = [
      "Outside \\[cite:abcd1234].",
      "> ```",
      "> \\[cite:abcd1234]",
      "> ```",
    ].join("\n");
    expect(stripRawHandlesFromReply(inFencedCode, true)).toBe(
      ["Outside.", "> ```", "> \\[cite:abcd1234]", "> ```"].join("\n"),
    );

    // Closed escaped text that is not a well-formed tag stays verbatim.
    expect(stripRawHandlesFromReply("Keep \\[cite:not-a-tag] and \\[:3.5 of total].", true)).toBe(
      "Keep \\[cite:not-a-tag] and \\[:3.5 of total].",
    );
  });

  const escapedUnclosedCases: readonly [string, string][] = [
    ["escaped [cite: prose", "Write \\[cite: like this to cite. More words here."],
    ["escaped [: short prefix", "Short \\[:1.2ab and more words"],
    ["escaped [cite: tail", "End of reply \\[cite: tail words"],
    ["escaped [cite: with nested brackets", "Bracket \\[cite: a [b] c and the rest"],
  ];

  it.each(escapedUnclosedCases)(
    "keeps escaped unclosed tag intact final and streamed: %s",
    (_label, raw) => {
      expect(stripRawHandlesFromReply(raw, true)).toBe(raw);
      expect(stripRawHandlesFromReply(raw, false)).toBe(raw);
      expect(stripRawHandlesFromReply(`${raw}\nNext line.`, true)).toBe(`${raw}\nNext line.`);
      expect(stripRawHandlesFromReply(`${raw}\nNext line.`, false)).toBe(`${raw}\nNext line.`);
      let prev = "";
      for (let len = 1; len <= raw.length; len += 1) {
        const shown = stripRawHandlesFromReply(raw.slice(0, len), false);
        expect(shown.startsWith(prev.trimEnd())).toBe(true);
        prev = shown;
      }
      expect(prev).toBe(raw);
    },
  );

  const rendererSpanBoundaryCases: readonly [string, string, string][] = [
    ["escaped opening backtick", "Press \\`[cite:abcde.1]` now", "Press \\`` now"],
    ["list item ends code span", "Use `x\n- [:1.2ab] y`", "Use `x\n- y`"],
    [
      "```js line followed by tag on next line",
      "Use ```js\n[cite:abcde.1]\n```",
      "Use ```js\n\n```",
    ],
    [
      "paragraph unmatched backtick followed by table row",
      "Use `x\n| Col | Val |\n| --- | --- |\n| A | [:1.2ab] ` |",
      "Use `x\n| Col | Val |\n| --- | --- |\n| A | ` |",
    ],
  ];

  it.each(rendererSpanBoundaryCases)(
    "ends inline code spans where markdownToBlocks ends them: %s",
    (_label, raw, expected) => {
      expect(stripRawHandlesFromReply(raw, true)).toBe(expected);
      expect(stripRawHandlesFromReply(raw, false)).toBe(expected);
    },
  );

  it("agrees with markdownToBlocks on inline code vs prose across block boundaries and escaped backticks", () => {
    const collectProseAndCode = (
      nodes: readonly NodeJSON[],
      out = { prose: [] as string[], code: [] as string[] },
    ) => {
      for (const node of nodes) {
        if (node.type === "codeBlock") {
          out.code.push((node.content ?? []).map((each) => each.text ?? "").join(""));
        } else if (node.type === "text") {
          const isCode = node.marks?.some((mark) => mark.type === "code") ?? false;
          if (isCode) out.code.push(node.text ?? "");
          else out.prose.push(node.text ?? "");
        } else if (node.content) {
          collectProseAndCode(node.content, out);
        }
      }
      return out;
    };

    const matrix: readonly string[] = [
      "Press \\`[cite:abcde.1]` now",
      "Double \\``[cite:abcde.1]`` now",
      "Mix \\``[cite:abcde.1]` now",
      "Two slashes \\\\`[cite:abcde.1]` now",
      "Code with slash `a\\` and [cite:abcde.1] end",
      "Use `x\n- [:1.2ab] y`",
      "Use `x\n1. [:1.2ab] y`",
      "Use `x\n# Heading [:1.2ab] y`",
      "Use `x\n> Quote [:1.2ab] y`",
      "Use `x\n---\n[:1.2ab] y`",
      "Use `x\n   \n[:1.2ab] y`",
      "Use `x\r\n\r\n[:1.2ab] y`",
      "Use `x\n```js\ncode\n```\n[:1.2ab] y`",
      "Use ```js\n[cite:abcde.1]\n```",
      "```js`\n[cite:abcde.1]\n```",
      "    ```js\n[cite:abcde.1]\n```",
      "```js\n[cite:abcde.1]",
      "# Heading `x\n[:1.2ab] y`",
      "> Use `x\n> - [:1.2ab] y`",
      "> Use `x\n> [:1.2ab] y`",
      "> Use `x\n>\n> [:1.2ab] y`",
      "- Item `x\n- [:1.2ab] y`",
      "- Item `x\n  - [:1.2ab] y`",
      "- Item `x\n  [:1.2ab] y`",
      "Use `x\n| Col | Val |\n| --- | --- |\n| A | [:1.2ab] ` |",
      "| A | `x |\n| --- | --- |\n| [:1.2ab] | y` |",
      "| A | B | C |\n| --- | --- | --- |\n| ``x | [:1.2ab] | y`` |",
      "| A | B | C |\n| --- | --- | --- |\n| `x | [:1.2ab] | y` |",
      "Use `x\n$$\na = 1\n$$\n[:1.2ab] y`",
    ];

    for (const raw of matrix) {
      const before = collectProseAndCode(markdownToBlocks(raw));
      const stripped = stripRawHandlesFromReply(raw, true);
      const after = collectProseAndCode(markdownToBlocks(stripped));
      const proseText = after.prose.join("\n");
      expect(
        proseText,
        `raw prose tag leaked for ${JSON.stringify(raw)} -> ${JSON.stringify(stripped)}`,
      ).not.toMatch(/\[cite:|\[:1\.2ab\]/);
      const rawCodeTags = before.code.filter((each) => /\[cite:|\[:1\.2ab\]/.test(each));
      const keptCodeTags = after.code.filter((each) => /\[cite:|\[:1\.2ab\]/.test(each));
      expect(keptCodeTags, `code tag changed for ${JSON.stringify(raw)}`).toEqual(rawCodeTags);
    }
  });
});

describe("conversationFiles end-to-end reply preservation and partly read Documents (#4392)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("streams and lands a reply with code indentation, nested lists, hard breaks, inline code tags, prose tags, and Chinese byte-for-byte", async () => {
    const rawReply = [
      "Summary [:1.2ab] here [cite:abcd1234].",
      "",
      "```ts",
      "function run() {",
      "    if (ok) {",
      '        return "[cite:deadbeef] [:1.2ab]";',
      "    }",
      "}",
      "```",
      "",
      "- parent",
      "  - child",
      "    - grandchild",
      "",
      "Line one  ",
      "Line two with `[cite:deadbeef]` and `[:1.2ab]`.",
      "",
      "第一句[:1.2ab]第二句。",
    ].join("\n");

    const expectedReply = [
      "Summary here.",
      "",
      "```ts",
      "function run() {",
      "    if (ok) {",
      '        return "[cite:deadbeef] [:1.2ab]";',
      "    }",
      "}",
      "```",
      "",
      "- parent",
      "  - child",
      "    - grandchild",
      "",
      "Line one  ",
      "Line two with `[cite:deadbeef]` and `[:1.2ab]`.",
      "",
      "第一句第二句。",
    ].join("\n");

    const ticks = () => new Promise<void>((resolve) => setTimeout(resolve, 60));
    const { core, events, pairing } = await setupConversationCore(
      async (_agent, request) => {
        const partials = [
          "Summary [:1",
          "Summary [:1.2ab] here [cite:abcd",
          `${rawReply.slice(0, rawReply.indexOf("第一句"))}第一句[:1`,
          rawReply,
        ];
        for (const text of partials) {
          request.progress?.({ kind: "said", text });
          await ticks();
        }
        return { kind: "finished", reply: rawReply };
      },
      { conversationFiles: true },
    );

    try {
      const mind = await core.createMind({ title: "Code and list reply" });
      const start = await core.askInNote({
        mindId: mind.id,
        words: "Show example",
        pairingId: pairing.id,
      });
      const ended = await waitTurnEnded(core, start, events);
      expect(ended.state).toBe("landed");
      expect(ended.reply).toBe(expectedReply);

      const saidPreviews = events
        .filter((e) => e.turnId === ended.turnId && e.state === "working" && e.reply)
        .map((e) => e.reply ?? "");
      expect(saidPreviews.length).toBeGreaterThan(0);
      for (const preview of saidPreviews) {
        expect(preview).not.toContain("Summary [:1");
        expect(preview).not.toContain("here [cite:abcd");
        expect(preview).not.toContain("第一句[:1");
      }

      const stored = (await core.noteConversation(ended.conversationId)).find(
        (t) => t.id === ended.turnId,
      );
      expect(stored?.reply).toBe(expectedReply);
    } finally {
      await core.close();
    }
  });

  describe.each([false, true])(
    "undecoded text Document (conversationFiles=%s)",
    (conversationFiles) => {
      it("carries the exact notRead notice and never counts damaged text as read in full or earlier", async () => {
        const damagedBytes = new Uint8Array(
          new TextEncoder().encode("第一季度港口费用为一百二十万元。\nSpring tides happen.\n"),
        );
        damagedBytes[damagedBytes.findIndex((byte) => byte >= 0xe0)] = 0xff;
        const expectedNotRead =
          "Some characters may be misread: the file's text encoding couldn't be told for sure.";

        let cleanDocId = "";
        let damagedDocId = "";
        let noteMindId = "";
        let folderId = "";
        let seenIndex = "";
        let seenDamagedFile = "";
        let seenCleanFile = "";
        let seenOldNotRead: string | undefined;
        let seenProposeWarning: string | undefined;
        let seenTurn2CreateWarning: string | undefined;

        const { core, events, pairing } = await setupConversationCore(
          async (agent, request, folder) => {
            if (request.prompt.includes("Turn 2")) {
              const created = structured<{ unreadDocuments?: string }>(
                await agent.callTool({
                  name: "create_mind",
                  arguments: {
                    title: "Follow-up summary",
                    folderId,
                    markdown: "Follow-up line without re-reading.",
                  },
                }),
              );
              seenTurn2CreateWarning = created.unreadDocuments;
              return { kind: "finished", reply: "Follow-up without re-reading." };
            }
            if (conversationFiles) {
              seenIndex = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
              const cleanEntry = indexEntryFor(seenIndex, "clean");
              const damagedEntry = indexEntryFor(seenIndex, "damaged");
              seenCleanFile = await readFile(join(folder, cleanEntry.path), "utf8");
              seenDamagedFile = await readFile(join(folder, damagedEntry.path), "utf8");
              emitMirroredFileRead(request, "read-clean", cleanEntry.path);
              emitMirroredFileRead(request, "read-damaged", damagedEntry.path);
            } else {
              await agent.callTool({
                name: "read_passages",
                arguments: { documentId: cleanDocId },
              });
              const res = structured<{ next: string | null; notRead?: string }>(
                await agent.callTool({
                  name: "read_passages",
                  arguments: { documentId: damagedDocId },
                }),
              );
              expect(res.next).toBeNull();
              seenOldNotRead = res.notRead;
            }
            const proposed = structured<{ unreadDocuments?: string }>(
              await agent.callTool({
                name: "propose_changes",
                arguments: {
                  mindId: noteMindId,
                  changes: [{ paragraph: "¶0+", text: "Summary line." }],
                },
              }),
            );
            seenProposeWarning = proposed.unreadDocuments;
            return { kind: "finished", reply: "Checked both." };
          },
          { conversationFiles },
        );

        try {
          const sources = await createSourceFolder();
          const cleanPath = await writeSourceFile(
            sources,
            "clean.md",
            "Clean harbour schedule for Q1.",
          );
          const damagedPath = join(sources, "damaged.txt");
          await writeFile(damagedPath, Buffer.from(damagedBytes));
          const [cleanDoc, damagedDoc] = await addAndProcess(core, [cleanPath, damagedPath]);
          if (!cleanDoc || !damagedDoc) throw new Error("Expected both Documents to process");
          cleanDocId = cleanDoc.id;
          damagedDocId = damagedDoc.id;

          const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
          folderId = folder.id;
          await core.assignDocumentGroup(cleanDoc.id, folder.id);
          await core.assignDocumentGroup(damagedDoc.id, folder.id);
          const mind = await core.createMind({ title: "Harbour brief", folderId: folder.id });
          noteMindId = mind.id;

          const s1 = await core.askInNote({
            mindId: mind.id,
            words: "Turn 1 read all",
            pairingId: pairing.id,
          });
          const e1 = await waitTurnEnded(core, s1, events);
          expect(e1.state).toBe("landed");

          if (conversationFiles) {
            expect(seenIndex).toContain("Documents (2):");
            expect(seenIndex).not.toContain("Not ready yet");
            const cleanEntry = indexEntryFor(seenIndex, "clean");
            const damagedEntry = indexEntryFor(seenIndex, "damaged");
            expect(cleanEntry.line).not.toContain("read in part");
            expect(damagedEntry.line).toContain(`| read in part: ${expectedNotRead}`);
            expect(seenDamagedFile.startsWith(`[Not read: ${expectedNotRead}]\n\n`)).toBe(true);
            expect(seenCleanFile.startsWith("[Not read:")).toBe(false);
          } else {
            expect(seenOldNotRead).toBe(expectedNotRead);
          }

          expect(e1.reading).toMatchObject({
            kind: "scope",
            total: 2,
            read: 1,
            partial: 1,
            untouched: 0,
          });
          expect(e1.reading?.documents).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ name: "clean", state: "read" }),
              expect.objectContaining({ name: "damaged", state: "partial" }),
            ]),
          );
          expect(seenProposeWarning).toMatch(/1 of 2 Documents/);

          const s2 = await core.askInNote({
            mindId: mind.id,
            words: "Turn 2 follow-up",
            pairingId: pairing.id,
            conversationId: e1.conversationId,
          });
          const e2 = await waitTurnEnded(core, s2, events);
          expect(e2.state, JSON.stringify(e2)).toBe("landed");
          expect(e2.reading).toMatchObject({
            kind: "scope",
            total: 2,
            read: 1,
            readEarlier: 1,
            partial: 0,
            untouched: 1,
          });
          expect(e2.reading?.documents).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ name: "clean", state: "earlier" }),
              expect.objectContaining({ name: "damaged", state: "untouched" }),
            ]),
          );
          expect(seenTurn2CreateWarning).toMatch(/1 of 2 Documents/);
        } finally {
          await core.close();
        }
      });
    },
  );

  describe.each([false, true])(
    "pages-unread and forms-unread PDFs (conversationFiles=%s)",
    (conversationFiles) => {
      it("lists partly read PDFs under Documents with exact notRead headers, keeps 0-Passage PDFs in Not ready yet, never counts partial PDFs as read in full, and clears on clean retry", async () => {
        const expectedPagesNotRead = "Page 2 not read: scanned page the text reader couldn't read.";
        const expectedFormsNotRead = "Some form fields not read: PDF form fields couldn't be read.";

        const scanScript: { pages: Record<string, { lines?: string[]; fail?: string }> } = {
          pages: {
            "2": { fail: "The text reader could not read page 2." },
          },
        };

        let cleanDocId = "";
        let partialDocId = "";
        let formDocId = "";
        let seenIndex = "";
        let seenPartialFile = "";
        let seenFormFile = "";
        let seenCleanFile = "";
        let seenFolderFiles: string[] = [];
        let seenOldPagesNotRead: string | undefined;
        let seenOldFormsNotRead: string | undefined;

        const { core, events, pairing } = await setupConversationCore(
          async (agent, request, folder) => {
            if (conversationFiles) {
              seenIndex = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
              const cleanEntry = indexEntryFor(seenIndex, "CleanGuide");
              const partialEntry = indexEntryFor(seenIndex, "HarbourReport");
              const formEntry = indexEntryFor(seenIndex, "InspectionForm");
              seenCleanFile = await readFile(join(folder, cleanEntry.path), "utf8");
              seenPartialFile = await readFile(join(folder, partialEntry.path), "utf8");
              seenFormFile = await readFile(join(folder, formEntry.path), "utf8");
              seenFolderFiles = await readdir(join(folder, CONVERSATION_LIBRARY_DIR, "Reviews"));
              emitMirroredFileRead(request, "read-clean", cleanEntry.path);
              emitMirroredFileRead(request, "read-partial", partialEntry.path);
              emitMirroredFileRead(request, "read-form", formEntry.path);
            } else {
              await agent.callTool({
                name: "read_passages",
                arguments: { documentId: cleanDocId },
              });
              const pRes = structured<{ notRead?: string }>(
                await agent.callTool({
                  name: "read_passages",
                  arguments: { documentId: partialDocId },
                }),
              );
              const fRes = structured<{ notRead?: string }>(
                await agent.callTool({
                  name: "read_passages",
                  arguments: { documentId: formDocId },
                }),
              );
              seenOldPagesNotRead = pRes.notRead;
              seenOldFormsNotRead = fRes.notRead;
            }
            return { kind: "finished", reply: "Reviewed PDFs." };
          },
          { conversationFiles, scanScript },
        );

        try {
          const sources = await createSourceFolder();
          const cleanPath = join(sources, "CleanGuide.pdf");
          await writeFile(
            cleanPath,
            buildPdf([{ lines: ["Clean guide: every page is plain selectable text."] }]),
          );
          const partialPath = join(sources, "HarbourReport.pdf");
          await writeFile(
            partialPath,
            buildPdf([
              { lines: ["Page 1: harbour operations overview for the north basin."] },
              { scan: SCAN_IMAGE },
              { lines: ["Page 3: closing summary of berth capacity."] },
            ]),
          );
          const formPath = join(sources, "InspectionForm.pdf");
          await writeFile(
            formPath,
            buildPdf([{ lines: ["Inspection form: batch identifier BIRCH-42."] }], {
              xfa: '<?xml version="1.0"?><xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><record>unread-xfa</record></xfa:data></xfa:datasets></xdp:xdp>',
            }),
          );
          const blankScanPath = join(sources, "UnreadableScan.pdf");
          await writeFile(blankScanPath, buildPdf([{ image: true }]));

          const [cleanDoc, partialDoc, formDoc, blankDoc] = await addAndProcess(core, [
            cleanPath,
            partialPath,
            formPath,
            blankScanPath,
          ]);
          if (!cleanDoc || !partialDoc || !formDoc || !blankDoc) {
            throw new Error("Expected all PDFs to process");
          }
          cleanDocId = cleanDoc.id;
          partialDocId = partialDoc.id;
          formDocId = formDoc.id;

          const folder = await core.createLibraryGroup({ name: "Reviews", description: "" });
          for (const doc of [cleanDoc, partialDoc, formDoc, blankDoc]) {
            await core.assignDocumentGroup(doc.id, folder.id);
          }
          const mind = await core.createMind({ title: "PDF review", folderId: folder.id });

          const s1 = await core.askInNote({
            mindId: mind.id,
            words: "Review all PDFs",
            pairingId: pairing.id,
          });
          const e1 = await waitTurnEnded(core, s1, events);
          expect(e1.state).toBe("landed");

          if (conversationFiles) {
            expect(seenIndex).toContain("Documents (3):");
            expect(seenIndex).toContain("Not ready yet (1):");
            const notReadySection = seenIndex.slice(seenIndex.indexOf("Not ready yet (1):"));
            expect(notReadySection).toContain("UnreadableScan");
            expect(notReadySection).not.toContain("HarbourReport");
            expect(notReadySection).not.toContain("InspectionForm");
            expect(seenFolderFiles.some((f) => f.includes("UnreadableScan"))).toBe(false);

            const cleanEntry = indexEntryFor(seenIndex, "CleanGuide");
            const partialEntry = indexEntryFor(seenIndex, "HarbourReport");
            const formEntry = indexEntryFor(seenIndex, "InspectionForm");
            expect(cleanEntry.line).not.toContain("read in part");
            expect(partialEntry.line).toContain(`| read in part: ${expectedPagesNotRead}`);
            expect(formEntry.line).toContain(`| read in part: ${expectedFormsNotRead}`);

            expect(seenCleanFile.startsWith("[Not read:")).toBe(false);
            expect(seenPartialFile.startsWith(`[Not read: ${expectedPagesNotRead}]\n\n`)).toBe(
              true,
            );
            expect(seenFormFile.startsWith(`[Not read: ${expectedFormsNotRead}]\n\n`)).toBe(true);
          } else {
            expect(seenOldPagesNotRead).toBe(expectedPagesNotRead);
            expect(seenOldFormsNotRead).toBe(expectedFormsNotRead);
          }

          expect(e1.reading).toMatchObject({
            kind: "scope",
            total: 1,
            read: 1,
            partial: 0,
            untouched: 0,
          });
          expect(e1.reading?.documents).toEqual([
            expect.objectContaining({ name: "CleanGuide", state: "read" }),
          ]);
          expect(e1.reading?.documents.some((d) => d.name === "HarbourReport")).toBe(false);
          expect(e1.reading?.documents.some((d) => d.name === "InspectionForm")).toBe(false);

          // Once HarbourReport's scanned page is re-read cleanly, the notice clears and it counts as read in full.
          scanScript.pages["2"] = { lines: ["Page 2: tariff schedule now readable."] };
          await core.retryDocument(partialDoc.id);
          const deadline = Date.now() + 15_000;
          while (Date.now() < deadline) {
            const live = (await core.listDocuments()).find((d) => d.id === partialDoc.id);
            // Read whole: usable by its text pages while its scan is read is not yet (#3289).
            if (live?.status === "ready" && !live.stillReading) break;
            await new Promise<void>((resolve) => setTimeout(resolve, 40));
          }
          expect((await core.listDocuments()).find((d) => d.id === partialDoc.id)?.status).toBe(
            "ready",
          );

          const s2 = await core.askInNote({
            mindId: mind.id,
            words: "Review again after retry",
            pairingId: pairing.id,
            conversationId: null,
          });
          const e2 = await waitTurnEnded(core, s2, events);
          expect(e2.state).toBe("landed");

          if (conversationFiles) {
            const partialEntry = indexEntryFor(seenIndex, "HarbourReport");
            expect(partialEntry.line).not.toContain("read in part");
            expect(seenPartialFile.startsWith("[Not read:")).toBe(false);
            expect(seenPartialFile).toContain("Page 2: tariff schedule now readable.");
          }
          expect(e2.reading).toMatchObject({
            kind: "scope",
            total: 2,
            read: 2,
            partial: 0,
            untouched: 0,
          });
          expect(e2.reading?.documents).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ name: "CleanGuide", state: "read" }),
              expect.objectContaining({ name: "HarbourReport", state: "read" }),
            ]),
          );
        } finally {
          await core.close();
        }
      });
    },
  );

  it("records incomplete reads on mirrored targets with notRead so readCoverage never marks them read in full", () => {
    const plan = planConversationFiles({
      folders: [{ id: "f1", name: "Docs", parentId: null }],
      documents: [
        {
          id: "d-pages",
          name: "HarbourReport",
          kind: "pdf",
          folderId: "f1",
          contentHash: "h-pages",
          contentKey: "k-pages",
          size: 120,
          notRead: "Page 2 not read: scanned page the text reader couldn't read.",
        },
        {
          id: "d-forms",
          name: "InspectionForm",
          kind: "pdf",
          folderId: "f1",
          contentHash: "h-forms",
          contentKey: "k-forms",
          size: 90,
          notRead: "Some form fields not read: PDF form fields couldn't be read.",
        },
        {
          id: "d-clean",
          name: "CleanGuide",
          kind: "pdf",
          folderId: "f1",
          contentHash: "h-clean",
          contentKey: "k-clean",
          size: 80,
        },
      ],
      unreadyDocuments: [],
      notes: [],
      notSharedCount: 0,
      nothingShared: false,
    });

    const tracker = createRunReadTracker();
    const turn = {
      steps: [],
      doing: null,
      tracker,
      readDocIds: new Set<string>(),
      found: new Set<string>(),
      calledSince: false,
    };
    const mirrored = createMirroredStepTracker({
      files: {
        prepare: async () => ({ libraryDir: CONVERSATION_LIBRARY_DIR }),
        libraryDir: () => CONVERSATION_LIBRARY_DIR,
        lookup: (_cid, rawPath, opts) => lookupConversationFile(plan, rawPath, opts),
        scopeKey: () => "default:all",
        clear: async () => {},
        clearMany: async () => {},
        clearAll: async () => {},
        recordFileRead: () => {},
      },
      client: "claude-code",
      conversationId: "conv-1",
      pairingId: "pair-1",
      ownSteps: new Map(),
      noteRead: () => {},
      doingCall: () => {},
      keepsDoing: () => false,
      remainingDoing: () => null,
    });

    for (const entry of plan.entries) {
      mirrored.handleOwn(turn, {
        kind: "own",
        id: `read-${entry.relPath}`,
        state: "done",
        action: { kind: "read", value: entry.fullRelPath, inFolder: true },
      });
    }

    const finalized = tracker.finalize({
      appScope: ["d-pages", "d-forms", "d-clean"],
      resolveFolderDocuments: () => [],
      liveDocuments: () => ({
        readable: new Map([
          ["d-pages", { id: "d-pages", name: "HarbourReport", contentHash: "h-pages" }],
          ["d-forms", { id: "d-forms", name: "InspectionForm", contentHash: "h-forms" }],
          ["d-clean", { id: "d-clean", name: "CleanGuide", contentHash: "h-clean" }],
        ]),
        unreadable: new Map(),
      }),
    });

    expect(finalized.reading).toMatchObject({
      kind: "scope",
      total: 3,
      read: 1,
      partial: 2,
      untouched: 0,
    });
    expect(finalized.reading?.documents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ documentId: "d-clean", state: "read" }),
        expect.objectContaining({ documentId: "d-pages", state: "partial" }),
        expect.objectContaining({ documentId: "d-forms", state: "partial" }),
      ]),
    );
    expect(finalized.readVersions).toEqual([{ documentId: "d-clean", contentHash: "h-clean" }]);
  });

  it("treats a pages-unread Document with 0 Passages as failed (unready) and rewrites mirrored files when only notRead changes", async () => {
    expect(
      unreadyReasonOf({
        status: "failed",
        fileStatus: "available",
        failureReason: "pages-unread",
        kind: "pdf",
        notRead: null,
      }),
    ).toBe("failed");
    expect(
      unreadyReasonOf({
        status: "failed",
        fileStatus: "available",
        failureReason: "pages-unread",
        kind: "pdf",
        notRead: "Page 2 not read: scanned page the text reader couldn't read.",
      }),
    ).toBeNull();

    // End-to-end: a 1-page scanned PDF whose only page fails OCR has status="failed",
    // failureReason="pages-unread", and 0 Passages (notRead=null) -> stays in Not ready yet with no .txt file.
    const scanScript: FakeScanScript = {
      pages: { "1": { fail: "corrupt scan" } },
    };
    let seenIndex = "";
    let seenFolderFiles: string[] = [];
    const { core, events, pairing } = await setupConversationCore(
      async (_agent, _request, folder) => {
        seenIndex = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
        const reviewsDir = join(folder, CONVERSATION_LIBRARY_DIR, "Reviews");
        seenFolderFiles = await readdir(reviewsDir).catch(() => []);
        return { kind: "finished", reply: "Checked." };
      },
      { conversationFiles: true, scanScript },
    );
    try {
      const sources = await createSourceFolder();
      const zeroPassagePdf = join(sources, "ZeroPassageScan.pdf");
      await writeFile(zeroPassagePdf, buildPdf([{ scan: SCAN_IMAGE }]));
      const [doc] = await addAndProcess(core, [zeroPassagePdf]);
      expect(doc?.status).toBe("failed");
      expect(doc?.failure?.reason).toBe("pages-unread");
      const folder = await core.createLibraryGroup({ name: "Reviews", description: "" });
      if (doc) await core.assignDocumentGroup(doc.id, folder.id);
      const mind = await core.createMind({ title: "Zero-passage check", folderId: folder.id });
      const start = await core.askInNote({
        mindId: mind.id,
        words: "Check the scanned PDF",
        pairingId: pairing.id,
      });
      const end = await waitTurnEnded(core, start, events);
      expect(end.state).toBe("landed");
      expect(seenIndex).toContain("Not ready yet (1):");
      expect(seenIndex).toContain("ZeroPassageScan");
      expect(seenIndex).not.toMatch(/^Documents \(/m);
      expect(seenFolderFiles).toEqual([]);
    } finally {
      await core.close();
    }

    // Directly test conversationFilesSync contentKey: keeping contentHash, updatedAt, and status
    // constant while changing only notRead must rewrite the mirrored .txt file on disk.
    const root = await createSourceFolder();
    const folderOf = async (key: string) => {
      const dir = join(root, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const store = createConversationFilesStore({
      folderOf,
      conversationsRoot: () => root,
    });
    let currentNotRead: string | null = null;
    const sync = createConversationFilesSync({
      store,
      reach: () => ({
        documentIds: new Set(["doc-1"]),
        mindIds: new Set(),
        notSharedCount: 0,
        nothingShared: false,
      }),
      folders: () => [{ id: "f1", name: "Docs", parentId: null }],
      documents: () => [
        {
          id: "doc-1",
          name: "Harbour",
          kind: "pdf",
          folderId: "f1",
          contentHash: "same-hash",
          updatedAt: "2026-12-16T00:00:00.000Z",
          status: "ready",
          fileStatus: "available",
          failureReason: null,
          notRead: currentNotRead,
        },
      ],
      minds: () => [],
      readUnits: () => [{ page: 1, title: null, text: "Harbour berth depth is 11.4 metres." }],
      readFallbackPassages: () => [],
      readNoteText: () => "",
    });
    const filePath = join(root, "conv-sync", CONVERSATION_LIBRARY_DIR, "Docs", "Harbour.txt");

    await sync.prepare("conv-sync", "pair-1", "mind-1");
    expect(await readFile(filePath, "utf8")).not.toContain("[Not read:");

    currentNotRead = "Page 2 not read: scanned page the text reader couldn't read.";
    await sync.prepare("conv-sync", "pair-1", "mind-1");
    expect(await readFile(filePath, "utf8")).toContain(`[Not read: ${currentNotRead}]`);

    currentNotRead = null;
    await sync.prepare("conv-sync", "pair-1", "mind-1");
    expect(await readFile(filePath, "utf8")).not.toContain("[Not read:");
  });
});
