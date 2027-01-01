import { randomUUID } from "node:crypto";
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  type CoreBridge,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  IMAGE_NODE,
  MIND_COMMENTS_FIELD,
  MIND_CONTENT_FIELD,
  PAGE_BREAK_NODE,
  WORD_ATOM_NODE,
} from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { readCalculatedFigureAttributes } from "../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../src/shared/formula";
import { markKeyOf } from "../src/shared/markKeys";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

type Lang = "en" | "zh-CN";

interface ToolAnswer {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

interface EditorSnap {
  text: string;
  canonical: string;
  claimChecks: { text: string; state: string; checkedText: string }[];
  comments: string[];
  citations: { documentId: string; quote: string }[];
  footnotes: string[];
  chips: string[];
  figures: string[];
  wordAtoms: { kind: string; text: string }[];
  pageBreaks: number;
  inlineImages: number;
  headings: number;
  pendingCount: number;
}

const ANCHORS: Record<Lang, readonly [string, string, string]> = {
  en: [
    "Harbour authority annual briefing covers tides, channel depths, maintenance dredging, and freight berth schedules across the entire northern bay.",
    "Vessel operators submit arrival manifests two days ahead so pilots and customs officers allocate deep berths without causing congestion.",
    "Weather stations record barometric pressure, offshore gusts, and swell height every hour throughout the autumn shipping season.",
  ],
  "zh-CN": [
    "港务局年度简报涵盖整个北湾的潮汐变化、航道水深、维护疏浚以及货运泊位排班安排。",
    "船舶运营方需提前两天提交抵港舱单，以便引航员与海关人员合理分配深水泊位并避免拥堵。",
    "气象站将在整个秋季航运期间每小时记录气压、离岸阵风以及涌浪高度等关键数据。",
  ],
};

function makeParagraph(text: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, text);
  p.insert(0, [t]);
  return p;
}

function wrapAnchors(lang: Lang, withAnchors: boolean, inner: Y.XmlElement[]): Y.XmlElement[] {
  if (!withAnchors) return inner;
  const [a0, a1, a2] = ANCHORS[lang];
  return [makeParagraph(a0), ...inner, makeParagraph(a1), makeParagraph(a2)];
}

function encodeNote(build: (doc: Y.Doc, blocks: Y.XmlFragment) => void): number[] {
  const doc = new Y.Doc();
  try {
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    build(doc, blocks);
    return Array.from(Y.encodeStateAsUpdate(doc));
  } finally {
    doc.destroy();
  }
}

async function seedNote(
  window: Page,
  mindId: string,
  build: (doc: Y.Doc, blocks: Y.XmlFragment) => void,
): Promise<void> {
  const bytes = encodeNote(build);
  await window.evaluate(
    async ({ id, state }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.applyMindUpdate(id, new Uint8Array(state));
      await bridge.closeMind(id);
    },
    { id: mindId, state: bytes },
  );
}

async function openNote(window: Page, mindId: string): Promise<Locator> {
  await openFromAllByKey(window, `mind:${mindId}`);
  const editor = frontMind(window).getByTestId("mind-editor");
  await expect(editor).toBeVisible();
  return editor;
}

async function closeTab(window: Page): Promise<void> {
  await window.keyboard.press("ControlOrMeta+w");
  await expect(window.locator('[data-testid="mind-editor"]')).toHaveCount(0);
}

async function readSnap(editor: Locator): Promise<EditorSnap> {
  return editor.evaluate((el) => {
    const pm = (el as unknown as { editor?: Editor }).editor;
    if (!pm) throw new Error("Editor instance missing on mind-editor");
    const json = pm.getJSON();
    const claimChecks: { text: string; state: string; checkedText: string }[] = [];
    const comments: string[] = [];
    const citations: { documentId: string; quote: string }[] = [];
    const footnotes: string[] = [];
    const chips: string[] = [];
    const figures: string[] = [];
    const wordAtoms: { kind: string; text: string }[] = [];
    let pageBreaks = 0;
    let inlineImages = 0;
    let headings = 0;
    let pendingCount = 0;

    pm.state.doc.descendants((node) => {
      if (node.type.name === "heading") headings += 1;
      if (
        node.attrs &&
        typeof node.attrs === "object" &&
        "proposal" in node.attrs &&
        node.attrs.proposal
      ) {
        pendingCount += 1;
      }
      if (node.type.name === "citation") {
        citations.push({
          documentId: String(node.attrs.documentId ?? ""),
          quote: String(node.attrs.quote ?? ""),
        });
      } else if (node.type.name === "footnote") {
        footnotes.push(node.textContent);
      } else if (node.type.name === "documentChip") {
        chips.push(String(node.attrs.documentId ?? ""));
      } else if (node.type.name === "calculatedFigure") {
        const fig = node.attrs.figure as { shown?: string } | undefined;
        figures.push(String(fig?.shown ?? ""));
      } else if (node.type.name === "wordAtom") {
        wordAtoms.push({
          kind: String(node.attrs.kind ?? ""),
          text: String(node.attrs.text ?? ""),
        });
      } else if (node.type.name === "pageBreak") {
        pageBreaks += 1;
      } else if (node.type.name === "image") {
        inlineImages += 1;
      }
      if (node.isText && node.text) {
        for (const m of node.marks) {
          if (m.type.name === "claimCheck") {
            claimChecks.push({
              text: node.text,
              state: String(m.attrs.state ?? ""),
              checkedText: String(m.attrs.text ?? ""),
            });
          } else if (m.type.name === "comment") {
            comments.push(node.text);
          } else if (m.type.name === "proposalInsert" || m.type.name === "proposalDelete") {
            pendingCount += 1;
          }
        }
      }
    });

    return {
      text: pm.state.doc.textBetween(0, pm.state.doc.content.size, "\n", ""),
      canonical: JSON.stringify(json),
      claimChecks,
      comments,
      citations,
      footnotes,
      chips,
      figures,
      wordAtoms,
      pageBreaks,
      inlineImages,
      headings,
      pendingCount,
    };
  });
}

async function readNamed(
  agent: Client,
  mindId: string,
): Promise<{ markdown: string; version: string }> {
  const res = (await agent.callTool({
    name: "read_mind",
    arguments: { mindId, named: true },
  })) as ToolAnswer;
  if (res.isError) {
    throw new Error(`read_mind failed: ${res.content?.[0]?.text ?? "unknown"}`);
  }
  const sc = res.structuredContent ?? {};
  return { markdown: String(sc.markdown ?? ""), version: String(sc.version ?? "") };
}

async function propose(
  agent: Client,
  mindId: string,
  version: string,
  changes: Record<string, unknown>[],
): Promise<ToolAnswer> {
  return (await agent.callTool({
    name: "propose_changes",
    arguments: { mindId, version, changes },
  })) as ToolAnswer;
}

function findLine(markdown: string, needle: RegExp): { para: string; line: string } {
  for (const block of markdown.split(/\n\n+/)) {
    const first = block.split("\n")[0] ?? "";
    const m = first.match(/^(¶\d+(?:\.\d+\.\d+)?)[✓✗ ]*(?:\([^)]*\)\s*)?(.*)$/);
    if (m?.[1] && m[2] !== undefined && needle.test(block)) {
      return { para: m[1], line: m[2].trim() };
    }
  }
  throw new Error(`Could not find line matching ${needle} in:\n${markdown}`);
}

async function connectMcpAgent(window: Page, name: string, folderId: string): Promise<Client> {
  const launch = await window.evaluate(
    async ({ agentName, folder }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const connected = await bridge.connectAgent({
        name: agentName,
        folderIds: [folder],
        propose: true,
      });
      return connected.launch;
    },
    { agentName: name, folder: folderId },
  );
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: launch.command,
      args: launch.args,
      env: launch.env,
      stderr: "pipe",
    }),
  );
  return client;
}

async function runLanguageMatrix(
  lang: Lang,
  dataDir: string,
  sources: string,
  home: string,
): Promise<void> {
  const running = await launchWithOwnAi(dataDir, { home });
  let app = running.app;
  let window = running.window;
  let agentA: Client | null = null;
  let agentB: Client | null = null;
  const docName = lang === "en" ? "Tides.md" : "潮汐记录.md";
  const docQuote =
    lang === "en"
      ? "Spring tides rise sharply at new moon and reach 2400 tonnes capacity."
      : "春潮在新月时急剧上涨，港口吞吐量达2400吨。";

  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await setLanguage(window, lang);

    const srcPath = join(sources, docName);
    await writeFile(srcPath, `# ${docName}\n\n${docQuote}\n`);

    const setup = await window.evaluate(
      async ({ path, folderName }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({
          name: folderName,
          description: "Matrix test folder",
        });
        await bridge.addDocuments([path], { groupId: folder.id });
        return { folderId: folder.id };
      },
      { path: srcPath, folderName: lang === "en" ? "Coast" : "海岸" },
    );
    await expectReadyDocuments(window, 1);

    const doc = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const docs = await bridge.listDocuments();
      const first = docs[0];
      if (!first) throw new Error("No document imported");
      return { id: first.id, name: first.name, contentHash: first.contentHash };
    });

    await connectOwnAiStandIn(window, [setup.folderId]);
    agentA = await connectMcpAgent(window, "AgentA", setup.folderId);
    agentB = await connectMcpAgent(window, "AgentB", setup.folderId);

    const searchAns = (await agentA.callTool({
      name: "search",
      arguments: { query: "2400" },
    })) as ToolAnswer;
    const passages = (
      searchAns.structuredContent as { passages?: { passageId: string }[] } | undefined
    )?.passages;
    const passageId = passages?.[0]?.passageId ?? "passage-1";

    const createFreshNote = async (
      title: string,
      build: (y: Y.Doc, b: Y.XmlFragment) => void,
    ): Promise<{ mindId: string; editor: Locator }> => {
      const mindId = await window.evaluate(
        async ({ t, folder }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const m = await bridge.createMind({ title: t, folderId: folder });
          return m.id;
        },
        { t: title, folder: setup.folderId },
      );
      await seedNote(window, mindId, build);
      const editor = await openNote(window, mindId);
      return { mindId, editor };
    };

    const monday = lang === "en" ? "Monday" : "周一";
    const tuesday = lang === "en" ? "Tuesday" : "周二";

    // Cell 1: Check mark — append second sentence after checked sentence (Fault 1 fix) + Undo + Redo
    {
      const checkedSentence =
        lang === "en" ? "Spring tides rise sharply at new moon." : "春潮在新月时急剧上涨。";
      const appendedSentence = lang === "en" ? "Neap tides are calmer." : "小潮期间水流较为平缓。";
      const { mindId, editor } = await createFreshNote("Cell-1-CheckAppend", (_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, checkedSentence, {
          [CLAIM_CHECK_MARK]: {
            id: randomUUID(),
            state: "supported",
            text: checkedSentence,
            explanation: "Verified",
            checkedAt: "2026-12-08T12:00:00.000Z",
            sources: [{ documentId: doc.id, contentHash: doc.contentHash }],
            scope: { kind: "folder", folderId: setup.folderId },
          },
        });
        p.insert(0, [t]);
        b.push(wrapAnchors(lang, true, [p]));
      });
      const before = await readSnap(editor);
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, new RegExp(checkedSentence.slice(0, 6)));
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: `${checkedSentence} ${appendedSentence}` },
      ]);
      expect(ans.isError ?? false).toBe(false);
      expect(ans.structuredContent?.status).toBe("applied");

      await expect.poll(async () => (await readSnap(editor)).text).toContain(appendedSentence);
      const after = await readSnap(editor);
      expect(after.claimChecks.map((c) => c.text).join("")).toBe(checkedSentence);
      expect(after.claimChecks.every((c) => c.state === "supported")).toBe(true);

      await editor.focus();
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await readSnap(editor)).text).toBe(before.text);
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(async () => (await readSnap(editor)).text).toBe(after.text);
      await closeTab(window);
    }

    // Cell 2: Check mark — edit word inside checked sentence -> shows edited (not supported), Undo restores
    {
      const checkedSentence =
        lang === "en" ? "Spring tides rise sharply at new moon." : "春潮在新月时急剧上涨。";
      const editedSentence =
        lang === "en" ? "Spring tides rise slowly at new moon." : "春潮在新月时缓慢上涨。";
      const { mindId, editor } = await createFreshNote("Cell-2-CheckInside", (_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, checkedSentence, {
          [CLAIM_CHECK_MARK]: {
            id: randomUUID(),
            state: "supported",
            text: checkedSentence,
            explanation: "Verified",
            checkedAt: "2026-12-08T12:00:00.000Z",
            sources: [{ documentId: doc.id, contentHash: doc.contentHash }],
            scope: { kind: "folder", folderId: setup.folderId },
          },
        });
        p.insert(0, [t]);
        b.push(wrapAnchors(lang, true, [p]));
      });
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, new RegExp(checkedSentence.slice(0, 6)));
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: editedSentence },
      ]);
      expect(ans.isError ?? false).toBe(false);
      await expect.poll(async () => (await readSnap(editor)).text).toContain(editedSentence);
      const after = await readSnap(editor);
      expect(after.claimChecks[0]?.checkedText).toBe(checkedSentence);
      expect(after.claimChecks.map((c) => c.text).join("")).not.toBe(checkedSentence);

      await editor.focus();
      await window.keyboard.press("ControlOrMeta+z");
      await expect
        .poll(async () => (await readSnap(editor)).claimChecks.map((c) => c.text).join(""))
        .toBe(checkedSentence);
      await closeTab(window);
    }

    // Cell 3: Comment — append sentence after commented closing word (Fault 1 fix)
    {
      const commentId = randomUUID();
      const baseText = lang === "en" ? "Harbour berth." : "深水泊位。";
      const commentedPart = lang === "en" ? "berth." : "泊位。";
      const extraText = lang === "en" ? "Closed Tuesday." : "周二暂停开放。";
      const { mindId, editor } = await createFreshNote("Cell-3-CommentAppend", (y, b) => {
        y.getMap(MIND_COMMENTS_FIELD).set(commentId, {
          id: commentId,
          author: "Reviewer",
          createdAt: "2026-12-08T12:00:00.000Z",
          text: "Check closing word",
          resolvedAt: null,
          replies: [],
        });
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, baseText);
        t.format(baseText.indexOf(commentedPart), commentedPart.length, {
          [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId },
        });
        p.insert(0, [t]);
        b.push(wrapAnchors(lang, true, [p]));
      });
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, new RegExp(baseText.slice(0, 4)));
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: `${baseText} ${extraText}` },
      ]);
      expect(ans.isError ?? false).toBe(false);
      await expect.poll(async () => (await readSnap(editor)).text).toContain(extraText);
      const after = await readSnap(editor);
      expect(after.comments.join("")).toBe(commentedPart);
      await closeTab(window);
    }

    // Cell 4: Word atoms (visible field + invisible bookmark) — edit beside them (Fault 2 fix)
    {
      const lead = lang === "en" ? "Section " : "章节 ";
      const tail = lang === "en" ? ` opens ${monday}.` : ` ${monday}开放。`;
      const { mindId, editor } = await createFreshNote("Cell-4-WordAtoms", (_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, lead);
        const field = new Y.XmlElement(WORD_ATOM_NODE);
        field.setAttribute("kind", "field");
        field.setAttribute("label", "Field");
        field.setAttribute("text", "REF-SECTION-4");
        field.setAttribute("source", "word-field-1");
        const bm = new Y.XmlElement(WORD_ATOM_NODE);
        bm.setAttribute("kind", "bookmark");
        bm.setAttribute("label", "");
        bm.setAttribute("text", "");
        bm.setAttribute("source", "word-bm-1");
        const t2 = new Y.XmlText();
        t2.insert(0, tail);
        p.insert(0, [t1, field, bm, t2]);
        b.push(wrapAnchors(lang, true, [p]));
      });
      const named = await readNamed(agentA, mindId);
      expect(named.markdown).toContain("REF-SECTION-4");
      const target = findLine(named.markdown, /REF-SECTION-4/);
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace(monday, tuesday) },
      ]);
      expect(ans.isError ?? false).toBe(false);
      await expect.poll(async () => (await readSnap(editor)).text).toContain(tuesday);
      const after = await readSnap(editor);
      expect(after.wordAtoms.map((a) => a.kind)).toEqual(["field", "bookmark"]);
      await closeTab(window);
    }

    // Cell 5: Inline PAGE_BREAK_NODE — edit beside it (Fault 2 fix)
    {
      const lead = lang === "en" ? "Chapter ends " : "本章结束于";
      const tail = lang === "en" ? ` on ${monday}.` : `${monday}。`;
      const { mindId, editor } = await createFreshNote("Cell-5-PageBreak", (_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, lead);
        const brk = new Y.XmlElement(PAGE_BREAK_NODE);
        const t2 = new Y.XmlText();
        t2.insert(0, tail);
        p.insert(0, [t1, brk, t2]);
        b.push(wrapAnchors(lang, true, [p]));
      });
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, new RegExp(lead.trim().slice(0, 4)));
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace(monday, tuesday) },
      ]);
      expect(ans.isError ?? false).toBe(false);
      await expect.poll(async () => (await readSnap(editor)).text).toContain(tuesday);
      expect((await readSnap(editor)).pageBreaks).toBe(1);
      await closeTab(window);
    }

    // Cell 6: Turn paragraph into heading (`## ...`) preserving comment, doc chip, inline image, and Word atom (Fault 3 fix)
    {
      const commentId = randomUUID();
      const word = lang === "en" ? "berth" : "泊位";
      const prefix = lang === "en" ? `Harbour ${word} ` : `港口${word} `;
      const suffix = lang === "en" ? ` opens ${monday}.` : ` ${monday}开放。`;
      const { mindId, editor } = await createFreshNote("Cell-6-TurnIntoHeading", (y, b) => {
        y.getMap(MIND_COMMENTS_FIELD).set(commentId, {
          id: commentId,
          author: "Reviewer",
          createdAt: "2026-12-08T12:00:00.000Z",
          text: "Keep comment on heading",
          resolvedAt: null,
          replies: [],
        });
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, prefix);
        t1.format(prefix.indexOf(word), word.length, {
          [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId },
        });
        const chip = new Y.XmlElement(DOCUMENT_CHIP_NODE);
        chip.setAttribute("documentId", doc.id);
        chip.setAttribute("name", doc.name);
        const sp1 = new Y.XmlText();
        sp1.insert(0, " ");
        const img = new Y.XmlElement(IMAGE_NODE);
        img.setAttribute("src", TINY_PNG);
        img.setAttribute("alt", "Pier badge");
        img.setAttribute("source", "word-img-1");
        const sp2 = new Y.XmlText();
        sp2.insert(0, " ");
        const atom = new Y.XmlElement(WORD_ATOM_NODE);
        atom.setAttribute("kind", "field");
        atom.setAttribute("label", "Field");
        atom.setAttribute("text", "REF-HEADING");
        atom.setAttribute("source", "word-field-h");
        const t2 = new Y.XmlText();
        t2.insert(0, suffix);
        p.insert(0, [t1, chip, sp1, img, sp2, atom, t2]);
        b.push(wrapAnchors(lang, true, [p]));
      });
      const before = await readSnap(editor);
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, /REF-HEADING/);
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: `## ${target.line.replace(monday, tuesday)}` },
      ]);
      expect(ans.isError ?? false).toBe(false);
      await expect.poll(async () => (await readSnap(editor)).headings).toBe(1);
      const after = await readSnap(editor);
      expect(after.comments.join("")).toBe(word);
      expect(after.chips).toEqual([doc.id]);
      expect(after.inlineImages).toBe(1);
      expect(after.wordAtoms.map((a) => a.kind)).toEqual(["field"]);

      await editor.focus();
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await readSnap(editor)).headings).toBe(0);
      expect((await readSnap(editor)).canonical).toBe(before.canonical);
      await closeTab(window);
    }

    // Cell 7: Citation — edit beside it + waiting rewrite omitting it -> Discard restores exact Citation, Apply lands
    {
      const lineBefore =
        lang === "en" ? `Spring tides reach peak on ${monday}` : `春潮在${monday}达到峰值`;
      const replacement =
        lang === "en"
          ? "Autumn timetable shifts harbour arrivals to the southern channel."
          : "秋季时刻表将港口抵港船只调整至南侧航道。";
      const { mindId, editor } = await createFreshNote("Cell-7-Citation", (_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, lineBefore);
        const cite = new Y.XmlElement(CITATION_NODE);
        cite.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        cite.setAttribute("documentId", doc.id);
        cite.setAttribute("documentName", doc.name);
        cite.setAttribute("contentHash", doc.contentHash);
        cite.setAttribute("passageId", passageId);
        cite.setAttribute("quote", docQuote);
        const t2 = new Y.XmlText();
        t2.insert(0, lang === "en" ? "." : "。");
        p.insert(0, [t1, cite, t2]);
        b.push([p]);
      });
      const before = await readSnap(editor);
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, new RegExp(lineBefore.slice(0, 6)));
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: replacement },
      ]);
      expect(ans.isError ?? false).toBe(false);
      expect(ans.structuredContent?.status).toBe("waiting");

      await expect(window.getByTestId("change-reject").first()).toBeVisible();
      await pointAndClick(window, window.getByTestId("change-reject").first());
      await expect.poll(async () => (await readSnap(editor)).pendingCount).toBe(0);
      expect((await readSnap(editor)).citations).toEqual(before.citations);
      expect((await readSnap(editor)).text).toBe(before.text);

      // Now propose again and click Accept in UI
      const named2 = await readNamed(agentA, mindId);
      const target2 = findLine(named2.markdown, new RegExp(lineBefore.slice(0, 6)));
      const ans2 = await propose(agentA, mindId, named2.version, [
        { paragraph: target2.para, text: replacement },
      ]);
      expect(ans2.structuredContent?.status).toBe("waiting");
      await expect(window.getByTestId("change-accept").first()).toBeVisible();
      await pointAndClick(window, window.getByTestId("change-accept").first());
      await expect.poll(async () => (await readSnap(editor)).text).toBe(replacement);
      await closeTab(window);
    }

    // Cell 8: Footnote — edit beside it preserves footnote body & place
    {
      const fnBody = lang === "en" ? "Measured at gauge 3." : "于三号水尺测得。";
      const lineBefore = lang === "en" ? `Harbour note opens ${monday}` : `港口说明${monday}生效`;
      const { mindId, editor } = await createFreshNote("Cell-8-Footnote", (_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, lineBefore);
        const fn = new Y.XmlElement(FOOTNOTE_NODE);
        fn.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const ft = new Y.XmlText();
        ft.insert(0, fnBody);
        fn.insert(0, [ft]);
        const t2 = new Y.XmlText();
        t2.insert(0, lang === "en" ? "." : "。");
        p.insert(0, [t1, fn, t2]);
        b.push(wrapAnchors(lang, true, [p]));
      });
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, new RegExp(monday));
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace(monday, tuesday) },
      ]);
      expect(ans.isError ?? false).toBe(false);
      await expect.poll(async () => (await readSnap(editor)).text).toContain(tuesday);
      expect((await readSnap(editor)).footnotes).toEqual([fnBody]);
      await closeTab(window);
    }

    // Cell 9: Calculated figure — edit beside it preserves figure & attributes
    {
      const lead = lang === "en" ? "Total tonnage " : "总吨位为";
      const tail = lang === "en" ? ` tonnes on ${monday}.` : `吨，${monday}统计。`;
      const { mindId, editor } = await createFreshNote("Cell-9-CalcFigure", (_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, lead);
        const fig = new Y.XmlElement(CALCULATED_FIGURE_NODE);
        const figId = randomUUID();
        const numAt = docQuote.indexOf("2400");
        const figure = {
          label: "Tide total",
          formula: "a * 2",
          inputs: [
            {
              name: "a",
              label: "Base",
              citation: {
                passageId,
                documentId: doc.id,
                documentName: doc.name,
                contentHash: doc.contentHash,
                pageFrom: null,
                pageTo: null,
                location: null,
                quote: docQuote,
                check: "found",
                checkReason: null,
              },
              number: {
                chars: "2400",
                at: numAt >= 0 ? numAt : 0,
                value: 2400,
                scale: 1,
                scaleWord: null,
                unit: { kind: "plain" },
                decimals: 0,
                approximate: false,
                reading: null,
              },
              cell: null,
              unitStatement: null,
            },
          ],
          value: 4800,
          unit: { kind: "plain" },
          approximate: false,
          shown: "4,800",
          show: { language: lang, as: "number", decimals: 0, scale: null },
          literals: [{ text: "2", value: 2, at: 4 }],
          engine: FORMULA_VERSION,
          written: null,
        };
        if (!readCalculatedFigureAttributes({ id: figId, figure, analysisId: null })) {
          throw new Error("Invalid calculated figure fixture");
        }
        fig.setAttribute("id", figId);
        fig.setAttribute("figure", figure as unknown as string);
        const t2 = new Y.XmlText();
        t2.insert(0, tail);
        p.insert(0, [t1, fig, t2]);
        b.push(wrapAnchors(lang, true, [p]));
      });
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, /4,800|\[figure:/);
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace(monday, tuesday) },
      ]);
      expect(ans.isError ?? false).toBe(false);
      await expect.poll(async () => (await readSnap(editor)).text).toContain(tuesday);
      expect((await readSnap(editor)).figures).toEqual(["4,800"]);
      await closeTab(window);
    }

    // Cell 10: Document chip — edit beside it preserves chip link
    {
      const lead = lang === "en" ? "Review " : "查阅 ";
      const tail = lang === "en" ? ` on ${monday}.` : `，${monday}归档。`;
      const { mindId, editor } = await createFreshNote("Cell-10-DocChip", (_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, lead);
        const chip = new Y.XmlElement(DOCUMENT_CHIP_NODE);
        chip.setAttribute("documentId", doc.id);
        chip.setAttribute("name", doc.name);
        const t2 = new Y.XmlText();
        t2.insert(0, tail);
        p.insert(0, [t1, chip, t2]);
        b.push(wrapAnchors(lang, true, [p]));
      });
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, new RegExp(monday));
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace(monday, tuesday) },
      ]);
      expect(ans.isError ?? false).toBe(false);
      await expect.poll(async () => (await readSnap(editor)).text).toContain(tuesday);
      expect((await readSnap(editor)).chips).toEqual([doc.id]);
      await closeTab(window);
    }

    // Cell 11: Waiting collapsed rewrite — second edit on same paragraph refused truthfully, add after lands cleanly
    {
      const orig =
        lang === "en"
          ? "Original old harbour schedule draft text."
          : "原始旧版港口排班草稿全文内容。";
      const rw =
        lang === "en"
          ? "Fresh autumn ferry timetable published today."
          : "全新秋季渡轮时刻表今日正式发布。";
      const addedLine =
        lang === "en"
          ? "Added follow-up note after waiting block."
          : "在待确认段落后新增跟进说明。";
      const { mindId, editor } = await createFreshNote("Cell-11-WaitingSecondAndAdd", (_y, b) => {
        b.push([makeParagraph(orig)]);
      });
      const named1 = await readNamed(agentA, mindId);
      const t1 = findLine(named1.markdown, new RegExp(orig.slice(0, 6)));
      const w1 = await propose(agentA, mindId, named1.version, [{ paragraph: t1.para, text: rw }]);
      expect(w1.structuredContent?.status).toBe("waiting");
      await expect.poll(async () => (await readSnap(editor)).pendingCount).toBeGreaterThan(0);

      // Col e: second edit on same waiting paragraph MUST be refused
      const named2 = await readNamed(agentA, mindId);
      const t2 = findLine(named2.markdown, new RegExp(`${orig.slice(0, 4)}|${rw.slice(0, 4)}`));
      const second = await propose(agentA, mindId, named2.version, [
        { paragraph: t2.para, text: "Third competing rewrite." },
      ]);
      expect(second.isError).toBe(true);

      // Col d: add paragraph after waiting block succeeds cleanly
      const addRes = await propose(agentA, mindId, named2.version, [
        { paragraph: `${t2.para}+`, text: addedLine },
      ]);
      expect(addRes.isError ?? false).toBe(false);
      await expect.poll(async () => (await readSnap(editor)).text).toContain(addedLine);
      await closeTab(window);
    }

    // Cell 12: User types in same Block between AI read and write (Col f) -> refused truthfully, User words safe
    {
      const base = lang === "en" ? "Berth gate opens early." : "泊位闸门提前开启。";
      const typed = lang === "en" ? " Verified!" : " 已核实！";
      const { mindId, editor } = await createFreshNote("Cell-12-UserTypesMidFlight", (_y, b) => {
        b.push(wrapAnchors(lang, true, [makeParagraph(base)]));
      });
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, new RegExp(base.slice(0, 5)));
      const pLoc = editor.locator(":scope > p").filter({ hasText: base });
      await pointAndClick(window, pLoc);
      await window.keyboard.press("End");
      await window.keyboard.type(typed);
      await expect(pLoc).toContainText(typed.trim());

      const stale = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: "AI stale overwrite." },
      ]);
      expect(stale.isError).toBe(true);
      await expect(pLoc).toContainText(typed.trim());
      await closeTab(window);
    }

    // Cell 13: Two conversations change same Block (Col g) -> second refused truthfully, first kept
    {
      const base = lang === "en" ? `Cargo dock opens ${monday}.` : `货运码头${monday}开放。`;
      const { mindId, editor } = await createFreshNote("Cell-13-TwoConversations", (_y, b) => {
        b.push(wrapAnchors(lang, true, [makeParagraph(base)]));
      });
      const readA = await readNamed(agentA, mindId);
      const readB = await readNamed(agentB, mindId);
      const tA = findLine(readA.markdown, new RegExp(base.slice(0, 5)));
      const tB = findLine(readB.markdown, new RegExp(base.slice(0, 5)));

      const ansA = await propose(agentA, mindId, readA.version, [
        { paragraph: tA.para, text: tA.line.replace(monday, tuesday) },
      ]);
      expect(ansA.isError ?? false).toBe(false);
      await expect.poll(async () => (await readSnap(editor)).text).toContain(tuesday);

      const ansB = await propose(agentB, mindId, readB.version, [
        { paragraph: tB.para, text: "Agent B stale overwrite." },
      ]);
      expect(ansB.isError).toBe(true);
      expect((await readSnap(editor)).text).toContain(tuesday);
      expect((await readSnap(editor)).text).not.toContain("Agent B stale overwrite");
      await closeTab(window);
    }

    // Cell 14: Nested list — waiting rewrite of parent keeps child intact; Discard restores exact list
    {
      const parentText =
        lang === "en"
          ? "Long parent berth item describing the entire autumn harbour operating schedule in detail."
          : "详细说明整个秋季港口运营排班计划与靠泊安排的父级列表条目内容。";
      const childText = lang === "en" ? "Tiny child item." : "子项保留内容。";
      const rewrittenParent =
        lang === "en" ? "Short revised parent heading." : "简短修订父级条目。";
      const { mindId, editor } = await createFreshNote("Cell-14-NestedList", (_y, b) => {
        const outer = new Y.XmlElement("bulletList");
        outer.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const item = new Y.XmlElement("listItem");
        const inner = new Y.XmlElement("bulletList");
        inner.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const subItem = new Y.XmlElement("listItem");
        subItem.insert(0, [makeParagraph(childText)]);
        inner.insert(0, [subItem]);
        item.insert(0, [makeParagraph(parentText), inner]);
        outer.insert(0, [item]);
        b.push([outer]);
      });
      const before = await readSnap(editor);
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, new RegExp(parentText.slice(0, 8)));
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: rewrittenParent },
      ]);
      expect(ans.structuredContent?.status).toBe("waiting");
      await expect.poll(async () => (await readSnap(editor)).text).toContain(childText);

      await pointAndClick(window, window.getByTestId("change-reject").first());
      await expect.poll(async () => (await readSnap(editor)).pendingCount).toBe(0);
      expect((await readSnap(editor)).canonical).toBe(before.canonical);
      await closeTab(window);
    }

    // Cell 15: Rule 5 (one Undo takes back one thing; User typing never lost) + Restart persistence
    {
      const aiLine = lang === "en" ? `Pier ledger opens ${monday}.` : `码头账簿${monday}开放。`;
      const userLine = lang === "en" ? "User own line." : "用户自写内容。";
      const userAdd = lang === "en" ? " Kept." : " 保留。";
      const { mindId, editor } = await createFreshNote("Cell-15-UndoAndRestart", (_y, b) => {
        b.push(wrapAnchors(lang, true, [makeParagraph(aiLine), makeParagraph(userLine)]));
      });
      const named = await readNamed(agentA, mindId);
      const target = findLine(named.markdown, new RegExp(aiLine.slice(0, 5)));
      const ans = await propose(agentA, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace(monday, tuesday) },
      ]);
      expect(ans.structuredContent?.status).toBe("applied");
      await expect.poll(async () => (await readSnap(editor)).text).toContain(tuesday);

      // User types in their own paragraph
      const userP = editor.locator(":scope > p").filter({ hasText: userLine });
      await pointAndClick(window, userP);
      await window.keyboard.press("End");
      await window.keyboard.type(userAdd);
      await expect(userP).toContainText(userAdd.trim());

      // One Undo takes back ONLY User's typing, leaving AI's edit intact
      await window.keyboard.press("ControlOrMeta+z");
      await expect(userP).not.toContainText(userAdd.trim());
      expect((await readSnap(editor)).text).toContain(tuesday);

      // Redo brings User's typing back, then close and restart app to verify persistence!
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(userP).toContainText(userAdd.trim());
      const persistedText = (await readSnap(editor)).text;

      await agentA.close();
      agentA = null;
      await agentB.close();
      agentB = null;
      await app.close();

      const restarted = await launchWithOwnAi(dataDir, { home });
      app = restarted.app;
      window = restarted.window;
      await dismissChatSetup(window);
      const reopened = await openNote(window, mindId);
      await expect.poll(async () => (await readSnap(reopened)).text).toBe(persistedText);
    }
  } finally {
    await agentA?.close().catch(() => undefined);
    await agentB?.close().catch(() => undefined);
    await app.close();
  }
}

test.describe("Connected AI Note writes high-risk window matrix (EN and ZH)", () => {
  test.setTimeout(300_000);

  let dataDir: string;
  let sources: string;
  let home: string;

  test.beforeEach(async () => {
    dataDir = await createDataFolder();
    sources = await realpath(await createDataFolder());
    home = await realpath(await createDataFolder());
  });

  test.afterEach(async () => {
    await removeDataFolder(dataDir);
    await removeDataFolder(sources);
    await removeDataFolder(home);
  });

  for (const lang of ["en", "zh-CN"] as const) {
    test(`runs 15 high-risk connected AI write cells in ${lang}`, async () => {
      await runLanguageMatrix(lang, dataDir, sources, home);
    });
  }
});
