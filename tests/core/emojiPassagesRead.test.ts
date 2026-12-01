/**
 * Reading emoji-heavy Documents whole through `read_passages`, and opening Citations into their
 * last Passage: no repeated lines, no missing lines, no torn grapheme sequences, in Markdown and
 * .docx.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { findQuote } from "../../src/shared/quoteMatch";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { replyingModel } from "../helpers/models";
import { docxOf } from "../helpers/office";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface Part {
  part: number;
  parts: number;
  plan: string;
  documents: {
    documentId: string;
    document: string;
    passages?: { passageId: string; text: string }[];
    text?: string;
    next?: string;
    state: string;
  }[];
}

interface Read {
  passages: { passageId: string; text: string }[];
  next: string | null;
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

const withoutHandles = (text: string) => text.replace(/\[cite:[a-z0-9]+\.\d+\]\s*/g, "");

/**
 * Multi-line Document whose Passage 0 ends with emoji-heavy lines so the last Passage overlaps ~10
 * lines inside the run. Each line is numbered so any repeat or gap fails character-for-character.
 */
function multiLineEmojiLines(tag: string, glyphs: string, count = 42): string[] {
  return Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(2, "0");
    return `${tag} line ${n}: ${glyphs} harbour gauge reading ${100 + i} metres recorded clearly.`;
  });
}

/** Single-line >500-token run of grapheme clusters with no spaces, forcing pushWords cuts inside the run. */
function longSingleRunLine(prefix: string, cluster: string, repeats: number): string {
  return `${prefix} ${cluster.repeat(repeats)} closing marker 9021.`;
}

/** Middle paragraph >500 tokens (split into words) followed by a short closing line. */
function longMiddleLineDoc(): string[] {
  const lead = Array.from(
    { length: 6 },
    (_, i) => `Intro line ${i + 1}: routine harbour log entry ${200 + i}.`,
  );
  const bigParagraph = Array.from(
    { length: 55 },
    (_, i) => `Segment ${String(i + 1).padStart(2, "0")} 🌊🚢 noted ${300 + i} sailings on route.`,
  ).join(" ");
  const closing = [
    "Short closing line A: 🌊⚓ berth five remained open.",
    "Short closing line B: 🚢🔔 final tide check 4.2 metres.",
  ];
  return [...lead, bigParagraph, ...closing];
}

/** Reads a Document whole through `read_passages` folder parts and checks `"All of it is here"`. */
async function readWholeInParts(
  agent: Agent,
  folderId: string,
  documentId: string,
  cited: boolean,
): Promise<{ joined: string; states: string[]; handles: string[] }> {
  const first = structured<Part>(
    await agent.callTool({
      name: "read_passages",
      arguments: { folderId, ...(cited && { cited: true }) },
    }),
  );
  const parts: Part[] = [first];
  for (let p = 2; p <= first.parts; p++) {
    parts.push(
      structured<Part>(
        await agent.callTool({
          name: "read_passages",
          arguments: { plan: first.plan, part: p, ...(cited && { cited: true }) },
        }),
      ),
    );
  }
  const chunks: string[] = [];
  const states: string[] = [];
  const handles: string[] = [];
  for (const part of parts) {
    const doc = part.documents.find((each) => each.documentId === documentId);
    if (!doc) continue;
    states.push(doc.state);
    const raw =
      typeof doc.text === "string"
        ? doc.text
        : (doc.passages ?? []).map((each) => each.text).join("\n\n");
    if (cited) {
      handles.push(...(raw.match(/\[cite:[a-z0-9]+\.\d+\]/g) ?? []));
    }
    chunks.push(cited ? withoutHandles(raw) : raw);
  }
  return { joined: chunks.join("\n"), states, handles };
}

/** Reads a Document whole via `read_passages({ documentId })` + `from: next`. */
async function readWholeByDocument(agent: Agent, documentId: string): Promise<string> {
  const chunks: string[] = [];
  let page = structured<Read>(
    await agent.callTool({ name: "read_passages", arguments: { documentId } }),
  );
  chunks.push(...page.passages.map((each) => each.text));
  while (page.next) {
    page = structured<Read>(
      await agent.callTool({ name: "read_passages", arguments: { from: page.next } }),
    );
    chunks.push(...page.passages.map((each) => each.text));
  }
  return chunks.join("\n");
}

const normalizeLineBreaks = (text: string) =>
  text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join("\n");

const hasBrokenSurrogate = (text: string) => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
};

describe("Reading emoji-heavy Documents whole without repeating the last Passage", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  const CASES: readonly [string, string[], string, boolean][] = [
    [
      "astral emoji run across the last Passage boundary",
      multiLineEmojiLines("EMJ", "🌊🚢⚓🧭🔔📦🛠️🌦️🌊🚢⚓🧭🔔📦🛠️🌦️🌊🚢⚓🧭🔔📦🛠️🌦️🌊🚢⚓🧭", 36),
      "EMJ line 36",
      false,
    ],
    [
      "combining marks and astral symbols",
      multiLineEmojiLines(
        "CMB",
        "cafe\u0301 re\u0301sume\u0301 🌊🚢⚓🧭🔔📦🛠️🌦️ nai\u0308ve 🌊🚢⚓🧭🔔📦🛠️🌦️ e\u0301\u0302 o\u0308 a\u030a 🌊🚢⚓🧭🔔📦",
        36,
      ),
      "CMB line 36",
      false,
    ],
    [
      "regional-indicator flag sequences",
      multiLineEmojiLines("FLG", "🇬🇧🇯🇵🇫🇷🇺🇸🇧🇷🇨🇦🇩🇪🇰🇷🇦🇺🇮🇹🇬🇧🇯🇵🇫🇷🇺🇸🇧🇷🇨🇦🇩🇪🇰🇷🇦🇺🇮🇹", 36),
      "FLG line 36",
      false,
    ],
    [
      "skin-tone modifiers and ZWJ family/profession sequences",
      multiLineEmojiLines("SKN", "👋🏽👩🏽‍🚀👨‍👩‍👧‍👦🧑🏿‍🚒👍🏻🤝🏾👩🏽‍🚀👨‍👩‍👧‍👦👋🏽", 42),
      "SKN line 42",
      false,
    ],
    [
      "long middle paragraph (>500 tokens) with emoji before short closing lines",
      longMiddleLineDoc(),
      "Short closing line B",
      true,
    ],
  ];

  // protects=read_passages (both folder parts and single-Document reads) never repeats lines of the previous Passage or drops lines on emoji-heavy, combining-mark, flag, and skin-tone Documents in Markdown and .docx, and Citations into the last Passage still verify and open the exact words; fails_when=earliestTail double-counts surrogate pairs or bails early on >maxTokens middle lines so repeatedStart returns 0 and repeats ~10 lines while saying "All of it is here".
  it.each(CASES)(
    "reads %s character-for-character once in Markdown and .docx, and opens a Citation in the last Passage",
    async (label, lines, lastLinePrefix, splitsParagraph) => {
      const { core } = await startAgentsCore(replyingModel("ok"));
      const sources = await createSourceFolder();
      const expectedText = lines.join("\n");
      const mdPath = await writeSourceFile(sources, "emoji.md", `${expectedText}\n`);
      const docxPath = join(sources, "emoji.docx");
      await writeFile(docxPath, docxOf(lines.map((text) => ({ text }))));
      const [mdDoc, docxDoc] = await addAndProcess(core, [mdPath, docxPath]);
      if (!mdDoc || !docxDoc) throw new Error(`Failed to process ${label}`);

      const folder = await core.createLibraryGroup({ name: "Signals", description: "" });
      await core.assignDocumentGroup(mdDoc.id, folder.id);
      await core.assignDocumentGroup(docxDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      // When a single paragraph exceeds one Passage (500 tokens), read_passages separates the
      // two halves with a newline; collapsing whitespace checks every character appears once in order.
      const compare = (actual: string) =>
        splitsParagraph ? actual.replace(/\s+/g, " ").trim() : normalizeLineBreaks(actual);
      const expected = splitsParagraph
        ? expectedText.replace(/\s+/g, " ").trim()
        : normalizeLineBreaks(expectedText);

      for (const doc of [mdDoc, docxDoc]) {
        const plainParts = await readWholeInParts(agent, folder.id, doc.id, false);
        expect(plainParts.states.at(-1)).toBe("All of it is here.");
        expect(hasBrokenSurrogate(plainParts.joined)).toBe(false);
        expect(compare(plainParts.joined)).toBe(expected);

        const citedParts = await readWholeInParts(agent, folder.id, doc.id, true);
        expect(citedParts.states.at(-1)).toBe("All of it is here.");
        expect(hasBrokenSurrogate(citedParts.joined)).toBe(false);
        expect(compare(citedParts.joined)).toBe(expected);

        const singleRead = await readWholeByDocument(agent, doc.id);
        expect(hasBrokenSurrogate(singleRead)).toBe(false);
        expect(compare(singleRead)).toBe(expected);

        // Cite the last line from the last Passage via both the read handle and explicit `cite`,
        // then confirm MCP attachment and viewer `findQuote` against the stored Document text.
        const lastLine = lines.at(-1) ?? "";
        expect(lastLine.startsWith(lastLinePrefix)).toBe(true);
        const lastHandle = citedParts.handles.at(-1);
        expect(lastHandle).toBeDefined();

        let lastPage = structured<Read>(
          await agent.callTool({ name: "read_passages", arguments: { documentId: doc.id } }),
        );
        while (lastPage.next) {
          lastPage = structured<Read>(
            await agent.callTool({ name: "read_passages", arguments: { from: lastPage.next } }),
          );
        }
        const lastPassageId = lastPage.passages.at(-1)?.passageId;
        expect(lastPassageId).toBeDefined();
        const minted = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: { citations: [{ passageId: lastPassageId, quote: lastLine }] },
          }),
        );
        const exactCite = minted.citations[0]?.cite;
        expect(exactCite).toBeTruthy();

        const created = structured<{
          mindId: string;
          unconfirmed?: unknown[];
          uncited?: unknown[];
        }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: `Cite ${doc.name}`,
              folderId: folder.id,
              markdown: `Final reading confirmed. ${lastHandle} ${exactCite}`,
            },
          }),
        );
        expect(created.unconfirmed ?? []).toEqual([]);
        expect(created.uncited ?? []).toEqual([]);

        const docText = await core.readDocumentText(doc.id);
        const storedText = docText.pages.map((each) => each.text).join("\n\n");
        const found = findQuote(storedText, lastLine);
        expect(found, `findQuote failed for ${label} (${doc.name})`).not.toBeNull();
        const firstRange = found?.[0];
        expect(firstRange).toBeDefined();
        if (firstRange) {
          expect(storedText.slice(firstRange.start, firstRange.end)).toBe(lastLine);
        }
      }

      await agent.close();
    },
    30_000,
  );

  it("cuts a >500-token run of flags, skin-tone sequences, ZWJ emoji, or combining marks without tearing clusters or repeating text", async () => {
    const { core } = await startAgentsCore(replyingModel("ok"));
    const sources = await createSourceFolder();
    const variants: [string, string][] = [
      ["flags.md", longSingleRunLine("AB", "🇬🇧", 1_400)],
      ["skintone.md", longSingleRunLine("AB", "👋🏽", 1_400)],
      ["zwj.md", longSingleRunLine("A", "👨‍👩‍👧‍👦", 500)],
      ["combining.md", longSingleRunLine("A", "e\u0301", 1_400)],
    ];
    const paths = await Promise.all(
      variants.map(([name, body]) => writeSourceFile(sources, name, body)),
    );
    const docs = await addAndProcess(core, paths);
    const folder = await core.createLibraryGroup({ name: "Runs", description: "" });
    for (const doc of docs) await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
    });
    const agent = await connectLegacyAgent(launch);

    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i];
      const expected = variants[i]?.[1] ?? "";
      if (!doc) throw new Error("Missing doc");
      // Check raw Passages have no torn clusters (lone regional indicators, skin-tone modifiers, ZWJ, or leading combining marks).
      const rawPages: string[] = [];
      let page = structured<Read>(
        await agent.callTool({ name: "read_passages", arguments: { documentId: doc.id } }),
      );
      rawPages.push(...page.passages.map((each) => each.text));
      while (page.next) {
        page = structured<Read>(
          await agent.callTool({ name: "read_passages", arguments: { from: page.next } }),
        );
        rawPages.push(...page.passages.map((each) => each.text));
      }
      for (const passageText of rawPages) {
        expect(hasBrokenSurrogate(passageText)).toBe(false);
        expect(/^(?:\p{M}|\u200D|[\u{1F3FB}-\u{1F3FF}])/u.test(passageText)).toBe(false);
        expect(passageText.endsWith("\u200D")).toBe(false);
        const regionalIndicators = [...passageText.matchAll(/[\u{1F1E6}-\u{1F1FF}]/gu)];
        expect(regionalIndicators.length % 2).toBe(0);
      }
      const byDoc = rawPages.join("\n");
      // Every character of the original run appears once, in order, with no duplicated overlap.
      expect(byDoc.replace(/\s+/g, "")).toBe(expected.replace(/\s+/g, ""));
    }

    await agent.close();
  }, 30_000);
});
