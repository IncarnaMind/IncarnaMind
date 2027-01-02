import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type CDPSession, expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { CoreBridge } from "../src/core/api";
import {
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../src/core/api";
import { blockProposal } from "../src/core/proposals/write";
import { markKeyOf } from "../src/shared/markKeys";
import { recordedTarget } from "../src/shared/proposals";
import { wordFile, paragraph as wordParagraph } from "../tests/helpers/word";
import { openFromAllByKey } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  focusSettled,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
  setLanguage,
  slideSelect,
} from "./app";
import { makeNote, PICTURE } from "./stress/walkEngine";

type Kind =
  | "chip-click"
  | "chip-shift"
  | "chip-arrow"
  | "picture"
  | "chart"
  | "equation"
  | "contents"
  | "word"
  | "list"
  | "table"
  | "multiple"
  | "all";
const kinds: readonly Kind[] = [
  "chip-click",
  "chip-shift",
  "chip-arrow",
  "picture",
  "chart",
  "equation",
  "contents",
  "word",
  "list",
  "table",
  "multiple",
  "all",
];

for (const language of ["en", "zh-CN"] as const)
  for (const punctuation of [true, false])
    test(`a writing key without composition closes its Undo step (${language}, ${punctuation ? "punctuation" : "no input"})`, async () => {
      const data = await createDataFolder();
      const home = await realpath(await createDataFolder());
      const { app, window } = await launchApp(data, { home });
      try {
        await dismissChatSetup(window);
        await setLanguage(window, language);
        const id = await makeNote(window, "Input steps", [
          mindNode("paragraph", { id: "before" }, ["Before words."]),
          mindNode("picture", { id: "target", src: PICTURE, alt: "Picture" }),
          mindNode("paragraph", { id: "after" }, ["After words."]),
        ]);
        await openFromAllByKey(window, `mind:${id}`);
        const editor = frontMind(window).getByTestId("mind-editor");
        await editor.getByTestId("mind-picture").click();
        const before = await savedAsShown(window, id);
        const cdp = await window.context().newCDPSession(window);
        try {
          await cdp.send("Input.dispatchKeyEvent", {
            type: "rawKeyDown",
            key: "Process",
            code: "KeyC",
            windowsVirtualKeyCode: 229,
            nativeVirtualKeyCode: 229,
          });
          if (punctuation) await cdp.send("Input.insertText", { text: "，" });
          await cdp.send("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: "Process",
            code: "KeyC",
            windowsVirtualKeyCode: 229,
            nativeVirtualKeyCode: 229,
          });
          await editor.locator('p[data-id="after"]').click();
          const afterKey = await savedAsShown(window, id);
          if (!punctuation) expect(afterKey).toEqual(before);
          await cdp.send("Input.imeSetComposition", {
            text: "chao",
            selectionStart: 4,
            selectionEnd: 4,
          });
          if (punctuation) await cdp.send("Input.insertText", { text: "潮汐" });
          else {
            await window.keyboard.press("Escape");
            await cdp.send("Input.imeSetComposition", {
              text: "",
              selectionStart: 0,
              selectionEnd: 0,
            });
          }
          if (punctuation) await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => savedAsShown(window, id)).toEqual(afterKey);
          if (punctuation) await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => savedAsShown(window, id)).toEqual(before);
        } finally {
          await cdp.detach();
        }
      } finally {
        await app.close();
        await removeDataFolder(data);
        await removeDataFolder(home);
      }
    });

for (const language of ["en", "zh-CN"] as const)
  test(`direct input beside the only Block finishes (${language})`, async () => {
    const data = await createDataFolder();
    const home = await realpath(await createDataFolder());
    const { app, window } = await launchApp(data, { home });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const id = await makeNote(window, "Only picture", [
        mindNode("picture", { id: "target", src: PICTURE, alt: "Picture" }),
      ]);
      await openFromAllByKey(window, `mind:${id}`);
      const editor = frontMind(window).getByTestId("mind-editor");
      await editor.getByTestId("mind-picture").click();
      const before = await savedAsShown(window, id);
      const screenBefore = await editor.innerText();
      expect((before as { content: { type: string }[] }).content.map((node) => node.type)).toEqual([
        "picture",
      ]);
      await compose(window, "潮汐");
      const after = await savedAsShown(window, id);
      expect(after).toEqual(before);
      expect(await editor.innerText()).toBe(screenBefore);
      await editor.getByTestId("mind-picture").click();
      await window.keyboard.press("ArrowRight");
      await compose(window, "海", "hai");
      await expect(editor).toContainText("海");
      await savedAsShown(window, id);
    } finally {
      await app.close();
      await removeDataFolder(data);
      await removeDataFolder(home);
    }
  });

for (const language of ["en", "zh-CN"] as const)
  test(`input beside a chip and waiting words stays outside the change (${language})`, async () => {
    test.setTimeout(240_000);
    const data = await createDataFolder();
    const home = await realpath(await createDataFolder());
    const sources = await realpath(await createDataFolder());
    const { app, window } = await launchApp(data, { home });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const path = join(sources, "Tides.md");
      await writeFile(path, "# Tides\n\nA made-up tide.\n");
      await addDocuments(window, [path]);
      await expectReadyDocuments(window, 1);
      const documentId = await window.evaluate(async () => {
        const docs = await (
          globalThis as unknown as { incarnamind: CoreBridge }
        ).incarnamind.listDocuments();
        if (!docs[0]) throw new Error("The Document is missing.");
        return docs[0].id;
      });
      const waiting = (text: string, changeId: string) => {
        const run = new Y.XmlText();
        run.insert(0, text, {
          [markKeyOf(PROPOSAL_DELETE_MARK, changeId)]: {
            id: changeId,
            request: "request",
            target: recordedTarget(text),
          },
        });
        return run;
      };
      for (const side of ["before", "after", "both"] as const)
        for (const withKey of [true, false]) {
          const id = await makeNote(window, `Waiting ${side}`, [
            mindNode("paragraph", { id: "line" }, [
              side === "after" ? "Before." : waiting("Old left.", "left"),
              mindNode("documentChip", { documentId, name: "Tides" }),
              side === "before" ? "After." : waiting("Old right.", "right"),
            ]),
            mindNode("paragraph", { id: "after" }, ["Following."]),
          ]);
          await openFromAllByKey(window, `mind:${id}`);
          const editor = frontMind(window).getByTestId("mind-editor");
          await editor.getByTestId("document-chip").click();
          const before = await savedAsShown(window, id);
          await compose(window, "潮汐", "chao", withKey);
          const placement = await editor.evaluate((dom) => {
            const note = (dom as unknown as { editor: Editor }).editor;
            const found: { parent: string; marks: string[]; pos: number }[] = [];
            const chips: number[] = [];
            note.state.doc.descendants((node, pos, parent) => {
              if (node.type.name === "documentChip") chips.push(pos);
              if (node.isText && node.text?.includes("潮汐"))
                found.push({
                  parent: String(parent?.attrs.id ?? ""),
                  marks: node.marks.map((mark) => mark.type.name),
                  pos: pos + node.text.indexOf("潮汐"),
                });
            });
            return { written: found[0] ?? null, chip: chips[0] ?? -1 };
          });
          expect(placement.written?.parent).toBe(!withKey || side === "both" ? "after" : "line");
          expect(placement.written?.marks).not.toContain(PROPOSAL_DELETE_MARK);
          expect(placement.written?.marks).not.toContain(PROPOSAL_INSERT_MARK);
          if (withKey && side === "before")
            expect(placement.written?.pos).toBeGreaterThan(placement.chip);
          if (withKey && side === "after")
            expect(placement.written?.pos).toBeLessThan(placement.chip);
          const after = await savedAsShown(window, id);
          expect(JSON.stringify(after)).toContain('"type":"documentChip"');
          expect(JSON.stringify(after).split("潮汐")).toHaveLength(2);
          await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => saved(window, id)).toEqual(before);
        }
    } finally {
      await app.close();
      for (const folder of [data, home, sources]) await removeDataFolder(folder);
    }
  });

async function saved(window: Page, id: string) {
  const state = await window.evaluate(async (mindId) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const opened = await core.openMind(mindId);
    await core.closeMind(mindId);
    return Array.from(opened.state);
  }, id);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, new Uint8Array(state));
    return yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(MIND_CONTENT_FIELD));
  } finally {
    doc.destroy();
  }
}

async function savedAsShown(window: Page, id: string) {
  const editor = frontMind(window).getByTestId("mind-editor");
  await expect
    .poll(async () => {
      const content = await saved(window, id);
      return editor.evaluate((dom, json) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        return note.schema.nodeFromJSON(json).eq(note.state.doc);
      }, content);
    })
    .toBe(true);
  return saved(window, id);
}

function comparable(value: unknown, replaceLetter = false, ignoreIds = false): unknown {
  if (Array.isArray(value)) return value.map((item) => comparable(item, replaceLetter, ignoreIds));
  if (!value || typeof value !== "object") return value;
  const object = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(object)) {
    if (key === "attrs" && entry && typeof entry === "object") {
      const attrs = { ...(entry as Record<string, unknown>) };
      if (
        typeof attrs.id === "string" &&
        (ignoreIds || !["before", "after", "first", "second", "line", "target"].includes(attrs.id))
      )
        delete attrs.id;
      result[key] = comparable(attrs, replaceLetter, ignoreIds);
    } else if (key === "text" && typeof entry === "string" && replaceLetter)
      result[key] = entry.replaceAll("Z", "潮汐");
    else result[key] = comparable(entry, replaceLetter, ignoreIds);
  }
  return result;
}

async function compose(window: Page, text: string, candidate = "chao", withKey = false) {
  const cdp = await window.context().newCDPSession(window);
  try {
    if (withKey)
      await cdp.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key: "Process",
        code: "KeyC",
        windowsVirtualKeyCode: 229,
        nativeVirtualKeyCode: 229,
      });
    await cdp.send("Input.imeSetComposition", {
      text: candidate,
      selectionStart: candidate.length,
      selectionEnd: candidate.length,
    });
    await cdp.send("Input.insertText", { text });
    if (withKey)
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Process",
        code: "KeyC",
        windowsVirtualKeyCode: 229,
        nativeVirtualKeyCode: 229,
      });
  } finally {
    await cdp.detach();
  }
  await expect
    .poll(
      () =>
        frontMind(window)
          .getByTestId("mind-editor")
          .evaluate((dom) => (dom as unknown as { editor: Editor }).editor.view.composing),
      { timeout: 3000 },
    )
    .toBe(false);
}

async function keptWordBlock(window: Page, sources: string): Promise<Y.XmlElement> {
  const path = join(sources, "Kept.docx");
  await writeFile(
    path,
    wordFile({
      body: `<w:sdt><w:sdtPr><w:alias w:val="Kept"/><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent>${wordParagraph("Kept words.")}</w:sdtContent></w:sdt>`,
    }),
  );
  const bytes = await window.evaluate(async (file) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const imported = await core.importWordFile({ path: file, origin: "own" });
    if (!imported.ok) throw new Error(imported.refusal);
    const opened = await core.openMind(imported.mind.id);
    await core.closeMind(imported.mind.id);
    return Array.from(opened.state);
  }, path);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, new Uint8Array(bytes));
    const found = doc
      .getXmlFragment(MIND_CONTENT_FIELD)
      .toArray()
      .find((node) => node instanceof Y.XmlElement && node.nodeName === "wordBlock");
    if (!(found instanceof Y.XmlElement)) throw new Error("The Word Block was not imported.");
    return found.clone();
  } finally {
    doc.destroy();
  }
}

function pictureChange(): Y.XmlElement[] {
  return (["delete", "insert"] as const).map((kind) =>
    mindNode("picture", {
      id: kind === "delete" ? "old-picture" : "new-picture",
      src: PICTURE,
      alt: kind === "delete" ? "Old picture" : "New picture",
      width: 240,
      height: 120,
      [PROPOSAL_ATTRIBUTE]: blockProposal({ id: "change", request: "request" }, kind, ""),
    }),
  );
}

async function select(window: Page, kind: Kind) {
  const editor = frontMind(window).getByTestId("mind-editor");
  if (kind.startsWith("chip-")) {
    const chip = editor.getByTestId("document-chip");
    if (kind === "chip-click") await chip.click();
    else {
      const point = await chip.locator("xpath=ancestor::p[1]").evaluate((el) => {
        const text = [...el.childNodes].find(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.includes("Document "),
        );
        if (!text) throw new Error("The chip prefix is missing.");
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        const box = range.getBoundingClientRect();
        return { x: box.left + 1, y: box.top + box.height / 2 };
      });
      await window.mouse.click(point.x, point.y);
      await window.keyboard.press("Home");
      for (let i = 0; i < "Document ".length; i++) await window.keyboard.press("ArrowRight");
      await window.keyboard.press(kind === "chip-shift" ? "Shift+ArrowRight" : "ArrowRight");
    }
  } else if (kind === "all") {
    await editor.getByText("Before words.", { exact: true }).click();
    await window.keyboard.press("ControlOrMeta+a");
  } else {
    await editor.evaluate((dom, wanted) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      let target = -1;
      let first = -1;
      let last = -1;
      let lastSize = 0;
      const cells: number[] = [];
      note.state.doc.descendants((node, at) => {
        if (node.attrs.id === "target") target = at;
        if (node.attrs.id === "first") first = at + 1;
        if (node.attrs.id === "second") {
          last = at + 1;
          lastSize = node.content.size;
        }
        if (node.type.name === "tableCell") cells.push(at);
      });
      if (wanted === "multiple") {
        if (first < 0 || last < 0) throw new Error("The selected paragraphs are missing.");
        note.commands.setTextSelection({ from: first, to: last + lastSize });
      } else if (wanted === "table") {
        const a = cells[0];
        const b = cells.at(-1);
        if (a === undefined || b === undefined) throw new Error("The table cells are missing.");
        note.commands.setCellSelection({ anchorCell: a, headCell: b });
      } else {
        if (target < 0) throw new Error("The selected Block is missing.");
        note.commands.setNodeSelection(target);
      }
      note.commands.focus();
    }, kind);
  }
  await focusSettled(window, editor);
  expect(
    await editor.evaluate(
      (dom) => (dom as unknown as { editor: Editor }).editor.state.selection.empty,
    ),
  ).toBe(false);
}

function target(kind: Kind, documentId: string, word?: Y.XmlElement): Y.XmlElement[] {
  const para = (id: string, text: string) => mindNode("paragraph", { id }, [text]);
  if (kind.startsWith("chip-"))
    return [
      mindNode("paragraph", { id: "line" }, [
        "Document ",
        mindNode("documentChip", { documentId, name: "Tides" }),
        " end.",
      ]),
    ];
  if (kind === "picture")
    return [
      mindNode("picture", { id: "target", src: PICTURE, alt: "Picture", width: 240, height: 120 }),
    ];
  if (kind === "chart")
    return [
      mindNode("chart", {
        id: "target",
        kind: "bar",
        title: "Chart",
        source: { kind: "figures" },
        data: { labelHeading: "Month", series: ["2026"], rows: [], cutFrom: null, cutRows: [] },
      }),
    ];
  if (kind === "equation") return [mindNode("blockMath", { id: "target", latex: "a+b" })];
  if (kind === "contents") return [mindNode("tableOfContents", { id: "target" })];
  if (kind === "word") {
    if (!word) throw new Error("The Word Block is missing.");
    const copy = word.clone();
    copy.setAttribute("id", "target");
    return [copy];
  }
  if (kind === "list")
    return [
      mindNode("bulletList", { id: "target" }, [
        mindNode("listItem", {}, [para("first", "List words.")]),
        mindNode("listItem", {}, [para("second", "More words.")]),
      ]),
    ];
  if (kind === "table")
    return [
      mindNode("table", { id: "target" }, [
        mindNode("tableRow", {}, [
          mindNode("tableCell", {}, [para("first", "Cell one.")]),
          mindNode("tableCell", {}, [para("second", "Cell two.")]),
        ]),
      ]),
    ];
  if (kind === "multiple")
    return [
      para("first", "First selected words."),
      mindNode("picture", { id: "target", src: PICTURE, alt: "Picture", width: 240, height: 120 }),
      para("second", "Second selected words."),
    ];
  return [para("first", "First selected words."), para("second", "Second selected words.")];
}

for (const language of ["en", "zh-CN"] as const)
  for (const kind of kinds)
    test(`input replaces ${kind} and survives reopening (${language})`, async () => {
      test.fixme(kind === "table", "Cell selections use the editor's existing handling.");
      test.setTimeout(150_000);
      const data = await createDataFolder();
      const home = await realpath(await createDataFolder());
      const sources = await realpath(await createDataFolder());
      let running = await launchApp(data, { home });
      try {
        let { window } = running;
        await dismissChatSetup(window);
        await setLanguage(window, language);
        let documentId = "";
        let word: Y.XmlElement | undefined;
        if (kind.startsWith("chip-")) {
          const path = join(sources, "Tides.md");
          await writeFile(path, "# Tides\n\nA made-up tide.\n");
          await addDocuments(window, [path]);
          await expectReadyDocuments(window, 1);
          documentId = await window.evaluate(async () => {
            const docs = await (
              globalThis as unknown as { incarnamind: CoreBridge }
            ).incarnamind.listDocuments();
            if (!docs[0]) throw new Error("The Document is missing.");
            return docs[0].id;
          });
        }
        if (kind === "word") word = await keptWordBlock(window, sources);
        const make = () =>
          makeNote(window, `Input ${kind}`, [
            mindNode("paragraph", { id: "before" }, ["Before words."]),
            ...target(kind, documentId, word),
            mindNode("paragraph", { id: "after" }, ["After words."]),
          ]);
        const id = await make();
        await openFromAllByKey(window, `mind:${id}`);
        await select(window, kind);
        const before = await savedAsShown(window, id);
        await window.keyboard.type("Z");
        await expect(frontMind(window).getByTestId("mind-editor")).toContainText("Z");
        const letter = await savedAsShown(window, id);
        await window.keyboard.press("ControlOrMeta+z");
        await expect.poll(() => saved(window, id)).toEqual(before);
        await select(window, kind);
        const wholeBlock = ["picture", "chart", "equation", "contents", "word", "list"].includes(
          kind,
        );
        await compose(window, "潮汐", "chao", wholeBlock);
        const committed = await savedAsShown(window, id);
        expect(comparable(committed, false, kind === "all")).toEqual(
          comparable(letter, true, kind === "all"),
        );
        await window.keyboard.press("ControlOrMeta+z");
        await expect.poll(() => saved(window, id)).toEqual(before);
        await window.keyboard.press("ArrowRight");
        await compose(window, "海", "hai");
        await expect(frontMind(window).getByTestId("mind-editor")).toContainText("海");
        const second = await savedAsShown(window, id);
        await window.keyboard.type("x");
        await window.keyboard.press("Backspace");
        await expect.poll(() => saved(window, id)).toEqual(second);
        const cancelId = await make();
        await openFromAllByKey(window, `mind:${cancelId}`);
        await select(window, kind);
        const beforeCancel = await savedAsShown(window, cancelId);
        const cdp = await window.context().newCDPSession(window);
        await cdp.send("Input.imeSetComposition", {
          text: "chao",
          selectionStart: 4,
          selectionEnd: 4,
        });
        await window.keyboard.press("Escape");
        await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
        await cdp.detach();
        await expect
          .poll(() =>
            frontMind(window)
              .getByTestId("mind-editor")
              .evaluate((dom) => (dom as unknown as { editor: Editor }).editor.view.composing),
          )
          .toBe(false);
        await expect.poll(() => saved(window, cancelId)).toEqual(beforeCancel);
        await window.keyboard.type("x");
        await window.keyboard.press("ControlOrMeta+z");
        await expect.poll(() => saved(window, cancelId)).toEqual(beforeCancel);
        await window.keyboard.press("ArrowRight");
        await compose(window, "海", "hai");
        await expect(frontMind(window).getByTestId("mind-editor")).toContainText("海");
        const finalCancel = await savedAsShown(window, cancelId);
        await running.app.close();
        running = await launchApp(data, { home });
        window = running.window;
        await dismissChatSetup(window);
        await openFromAllByKey(window, `mind:${id}`);
        await expect.poll(() => savedAsShown(window, id)).toEqual(second);
        await openFromAllByKey(window, `mind:${cancelId}`);
        await expect.poll(() => savedAsShown(window, cancelId)).toEqual(finalCancel);
        if (wholeBlock) {
          const directId = await make();
          await openFromAllByKey(window, `mind:${directId}`);
          await select(window, kind);
          const directBefore = await savedAsShown(window, directId);
          await compose(window, "潮汐");
          const directAfter = await savedAsShown(window, directId);
          expect(JSON.stringify(directAfter)).toContain('"id":"target"');
          expect(JSON.stringify(directAfter).split("潮汐")).toHaveLength(2);
          await expect(
            frontMind(window).getByTestId("mind-editor").locator('p[data-id="after"]'),
          ).toHaveText("潮汐After words.");
          await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => saved(window, directId)).toEqual(directBefore);
        }
      } finally {
        await running.app.close();
        for (const folder of [data, home, sources]) await removeDataFolder(folder);
      }
    });

for (const language of ["en", "zh-CN"] as const)
  for (const kind of ["old-picture", "new-picture", "first-word", "checklist"] as const)
    test(`input after clicking ${kind} finishes and undoes (${language})`, async () => {
      const data = await createDataFolder();
      const home = await realpath(await createDataFolder());
      const sources = await createDataFolder();
      const { app, window } = await launchApp(data, { home });
      try {
        await dismissChatSetup(window);
        await setLanguage(window, language);
        const paragraph = (id: string, text: string) => mindNode("paragraph", { id }, [text]);
        const blocks =
          kind === "first-word"
            ? [await keptWordBlock(window, sources)]
            : kind === "checklist"
              ? [
                  mindNode("taskList", { id: "tasks" }, [
                    mindNode("taskItem", { checked: true }, [paragraph("item", "Todo checked.")]),
                  ]),
                ]
              : [paragraph("before", "Before."), ...pictureChange()];
        const id = await makeNote(window, `Input ${kind}`, [
          ...blocks,
          paragraph("after", "After."),
        ]);
        await openFromAllByKey(window, `mind:${id}`);
        const editor = frontMind(window).getByTestId("mind-editor");
        if (kind === "first-word") await editor.getByTestId("word-block").click();
        else if (kind === "checklist") await editor.locator('p[data-id="item"]').click();
        else
          await editor
            .getByTestId("mind-picture")
            .nth(kind === "old-picture" ? 0 : 1)
            .click();
        const before = await savedAsShown(window, id);
        await compose(window, "潮汐");
        await window.keyboard.type("x");
        const text = await editor.evaluate(
          (dom) => (dom as unknown as { editor: Editor }).editor.state.doc.textContent,
        );
        expect(text.match(/潮汐/g)).toHaveLength(1);
        expect(text).not.toContain("chao");
        expect(text).toContain("x");
        await savedAsShown(window, id);
        await window.keyboard.press("ControlOrMeta+z");
        await expect.poll(() => saved(window, id)).toEqual(before);
      } finally {
        await app.close();
        for (const folder of [data, home, sources]) await removeDataFolder(folder);
      }
    });

for (const language of ["en", "zh-CN"] as const)
  for (const ending of ["commit", "cancel"] as const)
    test(`Select all with waiting changes ${ending}s input safely (${language})`, async () => {
      const data = await createDataFolder();
      const home = await realpath(await createDataFolder());
      const { app, window } = await launchApp(data, { home });
      try {
        await dismissChatSetup(window);
        await setLanguage(window, language);
        const ref = { id: "rewrite", request: "request", target: recordedTarget("Old words.") };
        const text = new Y.XmlText();
        text.insert(0, "Old words.", { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
        text.insert("Old words.".length, "New words.", {
          [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
          [GENERATED_MARK]: {},
        });
        const id = await makeNote(window, "Changes", [
          mindNode("paragraph", { id: "rewrite" }, [text]),
          ...pictureChange(),
          mindNode("paragraph", { id: "after" }, ["After."]),
        ]);
        await openFromAllByKey(window, `mind:${id}`);
        const editor = frontMind(window).getByTestId("mind-editor");
        await editor.locator('p[data-id="rewrite"]').click();
        await window.keyboard.press("ControlOrMeta+a");
        const before = await savedAsShown(window, id);
        const cdp = await window.context().newCDPSession(window);
        try {
          await cdp.send("Input.imeSetComposition", {
            text: "chao",
            selectionStart: 4,
            selectionEnd: 4,
          });
          if (ending === "commit") {
            await cdp.send("Input.insertText", { text: "潮汐" });
            await window.keyboard.type("x");
            const visible = await editor.evaluate(
              (dom) => (dom as unknown as { editor: Editor }).editor.state.doc.textContent,
            );
            expect(visible.match(/潮汐/g)).toHaveLength(1);
            expect(visible).toContain("x");
            expect(visible).not.toContain("chao");
            const committedMarks = await editor.evaluate((dom) => {
              const marks: string[] = [];
              (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
                if (node.isText) marks.push(...node.marks.map((m) => m.type.name));
              });
              return [...new Set(marks)];
            });
            expect(committedMarks).not.toContain("underline");
            expect(committedMarks).not.toContain("strike");
            expect(committedMarks).not.toContain("textColor");
            for (let attempt = 0; attempt < 3; attempt += 1) {
              await window.keyboard.press("ControlOrMeta+z");
              const now = await saved(window, id);
              if (JSON.stringify(now) === JSON.stringify(before)) break;
            }
          } else {
            await window.keyboard.press("Escape");
            await cdp.send("Input.imeSetComposition", {
              text: "",
              selectionStart: 0,
              selectionEnd: 0,
            });
          }
        } finally {
          await cdp.detach();
        }
        await expect
          .poll(() =>
            editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.view.composing),
          )
          .toBe(false);
        await expect.poll(() => saved(window, id)).toEqual(before);
      } finally {
        await app.close();
        await removeDataFolder(data);
        await removeDataFolder(home);
      }
    });

for (const language of ["en", "zh-CN"] as const)
  for (const kind of ["word", "picture", "chart"] as const)
    for (const direction of ["ArrowLeft", "ArrowRight"] as const)
      test(`composing after ${direction} leaves the formerly selected ${kind} intact (${language})`, async () => {
        const data = await createDataFolder();
        const home = await realpath(await createDataFolder());
        const { app, window } = await launchApp(data, { home });
        let cdp: CDPSession | undefined;
        try {
          await dismissChatSetup(window);
          await setLanguage(window, language);
          const words = new Y.XmlText();
          words.insert(0, "This is a scripted Answer to the question.", { [GENERATED_MARK]: {} });
          const blocks =
            kind === "word"
              ? [mindNode("paragraph", { id: "line" }, [words])]
              : [
                  mindNode("paragraph", { id: "before" }, ["Before words."]),
                  ...target(kind, ""),
                  mindNode("paragraph", { id: "after" }, ["After words."]),
                ];
          const id = await makeNote(window, "Arrow input", blocks);
          await openFromAllByKey(window, `mind:${id}`);
          const editor = frontMind(window).getByTestId("mind-editor");
          cdp = await window.context().newCDPSession(window);
          const selectTarget = async () => {
            if (kind === "word")
              await slideSelect(window, editor.locator('p[data-id="line"]'), "Answer");
            else if (kind === "picture") {
              await editor.getByTestId("mind-picture").click();
              await expect
                .poll(() =>
                  editor.evaluate((dom) => {
                    const selection = (dom as unknown as { editor: Editor }).editor.state.selection;
                    return "node" in selection
                      ? (selection.node as { type: { name: string } }).type.name
                      : null;
                  }),
                )
                .toBe("picture");
            } else await select(window, "chart");
          };
          const before = await savedAsShown(window, id);
          await selectTarget();
          await window.keyboard.press(direction);
          await window.keyboard.type("Z");
          const letter = await savedAsShown(window, id);
          await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => saved(window, id)).toEqual(before);
          await selectTarget();
          await window.keyboard.press(direction);
          await cdp.send("Input.imeSetComposition", {
            text: "chao",
            selectionStart: 4,
            selectionEnd: 4,
          });
          await cdp.send("Input.insertText", { text: "潮汐" });
          await expect
            .poll(() =>
              editor.evaluate(
                (dom) => (dom as unknown as { editor: Editor }).editor.view.composing,
              ),
            )
            .toBe(false);
          const composed = await savedAsShown(window, id);
          expect(comparable(composed)).toEqual(comparable(letter, true));
          await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => saved(window, id)).toEqual(before);
          await selectTarget();
          await window.keyboard.press(direction);
          await cdp.send("Input.imeSetComposition", {
            text: "chao",
            selectionStart: 4,
            selectionEnd: 4,
          });
          await expect
            .poll(() =>
              editor.evaluate(
                (dom) => (dom as unknown as { editor: Editor }).editor.view.composing,
              ),
            )
            .toBe(true);
          await window.keyboard.press("Escape");
          await cdp.send("Input.imeSetComposition", {
            text: "",
            selectionStart: 0,
            selectionEnd: 0,
          });
          await expect
            .poll(() =>
              editor.evaluate(
                (dom) => (dom as unknown as { editor: Editor }).editor.view.composing,
              ),
            )
            .toBe(false);
          await expect.poll(() => saved(window, id)).toEqual(before);
          await cdp.send("Input.imeSetComposition", {
            text: "chao",
            selectionStart: 4,
            selectionEnd: 4,
          });
          await cdp.send("Input.insertText", { text: "潮汐" });
          await expect
            .poll(() =>
              editor.evaluate(
                (dom) => (dom as unknown as { editor: Editor }).editor.view.composing,
              ),
            )
            .toBe(false);
          expect(comparable(await savedAsShown(window, id))).toEqual(comparable(letter, true));
        } finally {
          await cdp?.detach();
          await app.close();
          await removeDataFolder(data);
          await removeDataFolder(home);
        }
      });

for (const language of ["en", "zh-CN"] as const)
  for (const withKey of [false, true])
    test(`cancelling and composing again over a selected picture ${withKey ? "with" : "without"} a key (${language})`, async () => {
      const data = await createDataFolder();
      const home = await realpath(await createDataFolder());
      const { app, window } = await launchApp(data, { home });
      try {
        await dismissChatSetup(window);
        await setLanguage(window, language);
        const id = await makeNote(window, "Input again", [
          mindNode("paragraph", { id: "before" }, ["Before words."]),
          ...target("picture", ""),
          mindNode("paragraph", { id: "after" }, ["After words."]),
        ]);
        await openFromAllByKey(window, `mind:${id}`);
        const editor = frontMind(window).getByTestId("mind-editor");
        await editor.getByTestId("mind-picture").click();
        const before = await savedAsShown(window, id);
        const cdp = await window.context().newCDPSession(window);
        const press = () =>
          cdp.send("Input.dispatchKeyEvent", {
            type: "rawKeyDown",
            key: "Process",
            code: "KeyC",
            windowsVirtualKeyCode: 229,
            nativeVirtualKeyCode: 229,
          });
        if (withKey) await press();
        await cdp.send("Input.imeSetComposition", {
          text: "chao",
          selectionStart: 4,
          selectionEnd: 4,
        });
        await window.keyboard.press("Escape");
        await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
        if (withKey)
          await cdp.send("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: "Process",
            code: "KeyC",
            windowsVirtualKeyCode: 229,
            nativeVirtualKeyCode: 229,
          });
        await expect
          .poll(() =>
            editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.view.composing),
          )
          .toBe(false);
        await expect.poll(() => savedAsShown(window, id)).toEqual(before);
        expect(
          await editor.evaluate(
            (dom) => (dom as unknown as { editor: Editor }).editor.state.selection.toJSON().type,
          ),
        ).toBe(withKey ? "node" : "text");
        if (withKey) await press();
        await cdp.send("Input.imeSetComposition", {
          text: "hai",
          selectionStart: 3,
          selectionEnd: 3,
        });
        await cdp.send("Input.insertText", { text: "海" });
        await cdp.detach();
        await expect
          .poll(() =>
            editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.view.composing),
          )
          .toBe(false);
        const after = await savedAsShown(window, id);
        if (withKey) expect(JSON.stringify(after)).not.toContain('"type":"picture"');
        else expect(JSON.stringify(after)).toContain('"type":"picture"');
        await expect(editor).toContainText("海");
        await window.keyboard.press("ControlOrMeta+z");
        await expect.poll(() => savedAsShown(window, id)).toEqual(before);
      } finally {
        await app.close();
        await removeDataFolder(data);
        await removeDataFolder(home);
      }
    });

for (const language of ["en", "zh-CN"] as const)
  test(`composing over partial waiting-change selections strips proposal look and keeps real underline (${language})`, async () => {
    const data = await createDataFolder();
    const home = await realpath(await createDataFolder());
    const { app, window } = await launchApp(data, { home });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const ref1 = { id: "part-1", request: "req-1", target: recordedTarget("Old words.") };
      const p1 = new Y.XmlText();
      p1.insert(0, "Plain ");
      p1.insert(6, "Old words.", { [markKeyOf(PROPOSAL_DELETE_MARK, ref1.id)]: ref1 });
      p1.insert(16, "New words.", {
        [markKeyOf(PROPOSAL_INSERT_MARK, ref1.id)]: ref1,
        [GENERATED_MARK]: {},
      });
      p1.insert(26, " tail.");

      const ref2 = { id: "part-2", request: "req-2", target: recordedTarget("Remove me.") };
      const p2 = new Y.XmlText();
      p2.insert(0, "Keep under.", { underline: {} });
      p2.insert(11, "Remove me.", { [markKeyOf(PROPOSAL_DELETE_MARK, ref2.id)]: ref2 });
      p2.insert(21, "Add me.", {
        [markKeyOf(PROPOSAL_INSERT_MARK, ref2.id)]: ref2,
        [GENERATED_MARK]: {},
      });

      const id = await makeNote(window, "Partial look", [
        mindNode("paragraph", { id: "p1" }, [p1]),
        mindNode("paragraph", { id: "p2" }, [p2]),
      ]);
      await openFromAllByKey(window, `mind:${id}`);
      const editor = frontMind(window).getByTestId("mind-editor");
      const before = await saved(window, id);
      const cdp = await window.context().newCDPSession(window);

      const marksOf = (needle: string) =>
        editor.evaluate((dom, text) => {
          const found: string[] = [];
          (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
            if (node.isText && node.text?.includes(text)) {
              found.push(...node.marks.map((m) => m.type.name));
            }
          });
          return [...new Set(found)].sort();
        }, needle);

      const selectRangeIn = (blockId: string, startText: string, endText: string) =>
        editor.evaluate(
          (dom, args) => {
            const ed = (dom as unknown as { editor: Editor }).editor;
            let base = -1;
            let full = "";
            ed.state.doc.descendants((node, pos) => {
              if (node.type.name === "paragraph" && node.attrs.id === args.blockId) {
                base = pos + 1;
                full = node.textContent;
                return false;
              }
              return true;
            });
            const from = base + full.indexOf(args.startText);
            const to = base + full.indexOf(args.endText) + args.endText.length;
            ed.commands.focus();
            ed.commands.setTextSelection({ from, to });
          },
          { blockId, startText, endText },
        );

      const composeAndUndo = async (word: string, expectedMarks: string[]) => {
        await cdp.send("Input.imeSetComposition", {
          text: "hai",
          selectionStart: 3,
          selectionEnd: 3,
        });
        await cdp.send("Input.insertText", { text: word });
        await expect
          .poll(() =>
            editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.view.composing),
          )
          .toBe(false);
        await expect(editor).toContainText(word);
        expect(await marksOf(word)).toEqual(expectedMarks);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await window.keyboard.press("ControlOrMeta+z");
          const now = await saved(window, id);
          if (JSON.stringify(now) === JSON.stringify(before)) break;
        }
        await expect.poll(() => saved(window, id)).toEqual(before);
      };

      try {
        // 1. Selection starts in plain text and ends inside proposalInsert -> no underline/strike/colour
        await selectRangeIn("p1", "Plain ", "New");
        await composeAndUndo("海风", []);

        // 2. Selection starts inside proposalDelete (struck half) and ends in tail -> no strike/underline/colour
        await selectRangeIn("p1", "Old", " tail.");
        await composeAndUndo("海浪", []);

        // 3. Selection starts in User's real underlined text and crosses into proposalDelete -> keeps underline, no strike
        await selectRangeIn("p2", "Keep", "Remove");
        await composeAndUndo("潮汐", ["underline"]);
      } finally {
        await cdp.detach();
      }
    } finally {
      await app.close();
      await removeDataFolder(data);
      await removeDataFolder(home);
    }
  });
