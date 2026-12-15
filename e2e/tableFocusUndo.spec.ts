import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import {
  afterEditorFocus,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Typing, IME composition, and Undo pressed in the very same task after a table action (before any
 * animation frame) must reach the Note directly without ever dropping focus to document.body
 * (#1741). Covers English and zh-CN across grid picker, slash menu, selection Turn-into menu,
 * paste, the table's own menu actions (add row, delete column), and Note insert commands.
 */

const COPY = {
  en: {
    insertTable: "Insert table",
    insertToc: "Insert table of contents",
    insertPageBreak: "Insert Page Break",
    makeChart: "Chart from table",
    slashTable: "/table",
    grid4x2: "4 rows × 2 columns",
    latin: "Q",
    zh: "港",
    addRowBelow: "table.rowBelow",
    deleteColumn: "table.deleteColumn",
  },
  "zh-CN": {
    insertTable: "插入表格",
    insertToc: "插入目录",
    insertPageBreak: "插入分页符",
    makeChart: "用表格生成图表",
    slashTable: "/表格",
    grid4x2: "4 行 × 2 列",
    latin: "Q",
    zh: "港",
    addRowBelow: "table.rowBelow",
    deleteColumn: "table.deleteColumn",
  },
} as const;

let dataDir: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
});

/** Runs `triggerSelector.click()` and an immediate follow-up action in the very same JS task before any rAF. */
async function clickAndActBeforeRaf(
  window: Page,
  triggerSelector: string,
  action: "undo" | "latin" | "compose",
  char = "Q",
) {
  return window.evaluate(
    async ({ selector, kind, text }) => {
      const trigger = document.querySelector<HTMLElement>(selector);
      if (!trigger) throw new Error(`Missing trigger: ${selector}`);
      const editor = document.querySelector<HTMLElement>('[data-testid="mind-editor"]');
      if (!editor) throw new Error("Missing mind-editor");

      let sawBodyFocus = false;
      let sawNullFocusout = false;
      const checkActive = () => {
        if (document.activeElement === document.body || document.activeElement === null) {
          sawBodyFocus = true;
        }
      };
      const onFocusOut = (event: FocusEvent) => {
        if (event.relatedTarget === null) sawNullFocusout = true;
      };
      const onFocusIn = (event: FocusEvent) => {
        if (event.target === document.body) sawBodyFocus = true;
      };
      document.addEventListener("focusout", onFocusOut, true);
      document.addEventListener("focusin", onFocusIn, true);

      try {
        trigger.click();
        checkActive();

        const activeTagAfterClick = document.activeElement?.tagName ?? null;
        const inEditorAfterClick = Boolean(
          document.activeElement?.closest?.('[data-testid="mind-editor"]'),
        );
        const selNodeBefore = globalThis.getSelection()?.anchorNode;
        const selElBefore =
          selNodeBefore?.nodeType === Node.TEXT_NODE
            ? selNodeBefore.parentElement
            : (selNodeBefore as Element | null);
        const cellBefore = selElBefore?.closest("table th, table td");
        const inTableCellBefore = Boolean(cellBefore);
        const firstCell = editor.querySelector("table th, table td");
        const inFirstCellBefore = Boolean(cellBefore && firstCell && cellBefore === firstCell);

        const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
        const target = (document.activeElement ?? document.body) as HTMLElement;
        let compositionStartedInEditor = false;
        const onCompStart = () => {
          compositionStartedInEditor = true;
        };
        editor.addEventListener("compositionstart", onCompStart, { once: true });

        if (kind === "undo") {
          target.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "z",
              code: "KeyZ",
              metaKey: isMac,
              ctrlKey: !isMac,
              bubbles: true,
              cancelable: true,
            }),
          );
        } else if (kind === "latin") {
          document.execCommand("insertText", false, text);
        } else if (kind === "compose") {
          target.dispatchEvent(
            new CompositionEvent("compositionstart", { bubbles: true, data: "" }),
          );
          target.dispatchEvent(
            new CompositionEvent("compositionupdate", { bubbles: true, data: "gang" }),
          );
          document.execCommand("insertText", false, text);
          target.dispatchEvent(
            new CompositionEvent("compositionend", { bubbles: true, data: text }),
          );
        }
        editor.removeEventListener("compositionstart", onCompStart);
        checkActive();
        // Also verify React's microtask unmount of the closed overlay never drops focus to body.
        await Promise.resolve();
        checkActive();

        const tablesAfter = editor.querySelectorAll("table").length;
        const firstTableRows = editor.querySelector("table")?.querySelectorAll("tr").length ?? 0;
        const firstTableCols =
          editor.querySelector("table tr")?.querySelectorAll("th, td").length ?? 0;
        const firstCellText = editor.querySelector("table th, table td")?.textContent?.trim() ?? "";

        return {
          sawBodyFocus,
          sawNullFocusout,
          activeTagAfterClick,
          inEditorAfterClick,
          inTableCellBefore,
          inFirstCellBefore,
          compositionStartedInEditor,
          tablesAfter,
          firstTableRows,
          firstTableCols,
          firstCellText,
        };
      } finally {
        document.removeEventListener("focusout", onFocusOut, true);
        document.removeEventListener("focusin", onFocusIn, true);
      }
    },
    { selector: triggerSelector, kind: action, text: char },
  );
}

/** Opens the grid picker via ⌘K Insert table… and hovers cell 4×2. */
async function openGridPickerTo4x2(window: Page, insertTable: string, grid4x2: string) {
  await runCommand(window, "table.insert", insertTable);
  const picker = window.getByTestId("table-grid-picker");
  await expect(picker).toBeVisible();
  const cell42 = window.getByTestId("table-grid-cell-4-2");
  const box = await cell42.boundingBox();
  if (!box) throw new Error("Missing grid cell 4x2");
  await window.mouse.move(box.x + 1, box.y + 1);
  await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(window.getByTestId("table-grid-size")).toHaveText(grid4x2);
}

/** Opens the Selection menu's Turn into submenu by keyboard so focus is on the menu item itself. */
async function openTurnIntoTableByKeyboard(window: Page) {
  const editor = window.getByTestId("mind-editor");
  await pointAndClick(window, editor);
  await afterEditorFocus(window);
  await window.keyboard.type("Alpha");
  for (let i = 0; i < 5; i++) await window.keyboard.press("Shift+ArrowLeft");
  await expect(window.getByTestId("selection-turn-into")).toBeVisible();
  await window.keyboard.press("ControlOrMeta+/");
  await expect(window.getByTestId("selection-turn-into")).toBeFocused();
  await window.keyboard.press("ArrowRight");
  await expect(window.getByTestId("turn-into-table")).toBeVisible();
  await window.getByTestId("turn-into-table").focus();
  await expect(window.getByTestId("turn-into-table")).toBeFocused();
}

for (const language of ["en", "zh-CN"] as const) {
  test(`table insert and table menu actions focus synchronously before any animation frame (${language})`, async () => {
    test.setTimeout(120_000);
    const copy = COPY[language];
    const launched = await launchApp(dataDir);
    app = launched.app;
    const window = launched.window;
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await setWindowSize(launched.app, window, 1300, 820);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await pointAndClick(window, editor);
    await afterEditorFocus(window);

    // 1. Grid picker (⌘K Insert table…): confirm 4×2 + immediate Undo before rAF, then Redo.
    await openGridPickerTo4x2(window, copy.insertTable, copy.grid4x2);
    const gridUndo = await clickAndActBeforeRaf(
      window,
      '[data-testid="table-grid-cell-4-2"]',
      "undo",
    );
    expect(gridUndo.sawBodyFocus, "grid picker undo dropped focus to body").toBe(false);
    expect(gridUndo.sawNullFocusout, "grid picker undo fired null focusout").toBe(false);
    expect(gridUndo.inEditorAfterClick).toBe(true);
    expect(gridUndo.inFirstCellBefore).toBe(true);
    expect(gridUndo.tablesAfter).toBe(0);
    await expect(editor.locator("table")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor.locator("table")).toHaveCount(1);
    await expect(editor.locator("table tr")).toHaveCount(4);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("table")).toHaveCount(0);

    // 1b. Grid picker: confirm 4×2 + immediate typed Latin character before rAF.
    await openGridPickerTo4x2(window, copy.insertTable, copy.grid4x2);
    const gridLatin = await clickAndActBeforeRaf(
      window,
      '[data-testid="table-grid-cell-4-2"]',
      "latin",
      copy.latin,
    );
    expect(gridLatin.sawBodyFocus).toBe(false);
    expect(gridLatin.sawNullFocusout).toBe(false);
    expect(gridLatin.inEditorAfterClick).toBe(true);
    expect(gridLatin.inFirstCellBefore).toBe(true);
    expect(gridLatin.firstCellText).toBe(copy.latin);
    await window.keyboard.press("ControlOrMeta+z");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("table")).toHaveCount(0);

    // 1c. Grid picker: confirm 4×2 + immediate Chinese IME composition before rAF.
    await openGridPickerTo4x2(window, copy.insertTable, copy.grid4x2);
    const gridCompose = await clickAndActBeforeRaf(
      window,
      '[data-testid="table-grid-cell-4-2"]',
      "compose",
      copy.zh,
    );
    expect(gridCompose.sawBodyFocus).toBe(false);
    expect(gridCompose.sawNullFocusout).toBe(false);
    expect(gridCompose.inEditorAfterClick).toBe(true);
    expect(gridCompose.inFirstCellBefore).toBe(true);
    expect(gridCompose.compositionStartedInEditor).toBe(true);
    expect(gridCompose.firstCellText).toBe(copy.zh);
    await window.keyboard.press("ControlOrMeta+z");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("table")).toHaveCount(0);

    // 2. Slash menu (/table -> grid picker): immediate Undo, Redo, Latin, Chinese composition.
    // Focus stays in the empty Note after undoing 1c; do not click p's center where Linux's wider
    // "Ctrl+J" end-hint-ask button sits when armed.
    await expect(editor).toBeFocused();
    await window.keyboard.type(copy.slashTable);
    await expect(window.getByTestId("slash-item-table")).toHaveAttribute("aria-selected", "true");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("table-grid-picker")).toBeVisible();
    const slashUndo = await clickAndActBeforeRaf(
      window,
      '[data-testid="table-grid-cell-3-3"]',
      "undo",
    );
    expect(slashUndo.sawBodyFocus).toBe(false);
    expect(slashUndo.sawNullFocusout).toBe(false);
    expect(slashUndo.inEditorAfterClick).toBe(true);
    expect(slashUndo.inFirstCellBefore).toBe(true);
    expect(slashUndo.tablesAfter).toBe(0);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor.locator("table")).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("table")).toHaveCount(0);

    await window.keyboard.type(copy.slashTable);
    await expect(window.getByTestId("slash-item-table")).toHaveAttribute("aria-selected", "true");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("table-grid-picker")).toBeVisible();
    const slashCompose = await clickAndActBeforeRaf(
      window,
      '[data-testid="table-grid-cell-2-2"]',
      "compose",
      copy.zh,
    );
    expect(slashCompose.sawBodyFocus).toBe(false);
    expect(slashCompose.inFirstCellBefore).toBe(true);
    expect(slashCompose.compositionStartedInEditor).toBe(true);
    expect(slashCompose.firstCellText).toBe(copy.zh);
    await window.keyboard.press("ControlOrMeta+z");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("table")).toHaveCount(0);

    await window.keyboard.type(copy.slashTable);
    await expect(window.getByTestId("slash-item-table")).toHaveAttribute("aria-selected", "true");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("table-grid-picker")).toBeVisible();
    const slashLatin = await clickAndActBeforeRaf(
      window,
      '[data-testid="table-grid-cell-2-2"]',
      "latin",
      copy.latin,
    );
    expect(slashLatin.sawBodyFocus).toBe(false);
    expect(slashLatin.inFirstCellBefore).toBe(true);
    expect(slashLatin.firstCellText).toBe(copy.latin);

    // 3. Table's own menu actions (add row below, delete column) + immediate Undo before rAF, then Redo.
    await expect(editor.locator("table tr")).toHaveCount(2);
    await expect(editor.locator("table tr").first().locator("th")).toHaveCount(2);
    await pointAndClick(window, window.getByTestId("table-menu"));
    await expect(window.getByTestId(copy.addRowBelow)).toBeVisible();
    const rowUndo = await clickAndActBeforeRaf(
      window,
      `[data-testid="${copy.addRowBelow}"]`,
      "undo",
    );
    expect(rowUndo.sawBodyFocus, "table menu addRow dropped focus to body").toBe(false);
    expect(rowUndo.sawNullFocusout, "table menu addRow fired null focusout").toBe(false);
    expect(rowUndo.inEditorAfterClick).toBe(true);
    expect(rowUndo.inTableCellBefore).toBe(true);
    expect(rowUndo.firstTableRows).toBe(2);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor.locator("table tr")).toHaveCount(3);

    await pointAndClick(window, window.getByTestId("table-menu"));
    await expect(window.getByTestId(copy.deleteColumn)).toBeVisible();
    const colUndo = await clickAndActBeforeRaf(
      window,
      `[data-testid="${copy.deleteColumn}"]`,
      "undo",
    );
    expect(colUndo.sawBodyFocus, "table menu deleteColumn dropped focus to body").toBe(false);
    expect(colUndo.sawNullFocusout, "table menu deleteColumn fired null focusout").toBe(false);
    expect(colUndo.inEditorAfterClick).toBe(true);
    expect(colUndo.inTableCellBefore).toBe(true);
    expect(colUndo.firstTableCols).toBe(2);

    // 4. Insert by menu (Selection menu -> Turn into -> Table, keyboard focused): Undo, Redo, Latin, Chinese.
    await newMind(window);
    await openTurnIntoTableByKeyboard(window);
    const menuUndo = await clickAndActBeforeRaf(window, '[data-testid="turn-into-table"]', "undo");
    expect(menuUndo.sawBodyFocus).toBe(false);
    expect(menuUndo.sawNullFocusout).toBe(false);
    expect(menuUndo.inEditorAfterClick).toBe(true);
    expect(menuUndo.inFirstCellBefore).toBe(true);
    expect(menuUndo.tablesAfter).toBe(0);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor.locator("table")).toHaveCount(1);

    await newMind(window);
    await openTurnIntoTableByKeyboard(window);
    const menuLatin = await clickAndActBeforeRaf(
      window,
      '[data-testid="turn-into-table"]',
      "latin",
      copy.latin,
    );
    expect(menuLatin.sawBodyFocus).toBe(false);
    expect(menuLatin.sawNullFocusout).toBe(false);
    expect(menuLatin.inFirstCellBefore).toBe(true);
    expect(menuLatin.firstCellText).toContain(copy.latin);

    await newMind(window);
    await openTurnIntoTableByKeyboard(window);
    const menuCompose = await clickAndActBeforeRaf(
      window,
      '[data-testid="turn-into-table"]',
      "compose",
      copy.zh,
    );
    expect(menuCompose.sawBodyFocus).toBe(false);
    expect(menuCompose.sawNullFocusout).toBe(false);
    expect(menuCompose.inFirstCellBefore).toBe(true);
    expect(menuCompose.compositionStartedInEditor).toBe(true);
    expect(menuCompose.firstCellText).toContain(copy.zh);

    // 5. Insert by paste (HTML table): immediate Undo, Redo, Latin, Chinese composition before rAF.
    await newMind(window);
    await pointAndClick(window, editor);
    await afterEditorFocus(window);
    const pasteResult = await window.evaluate(
      ({ latin, zh }) => {
        const editorEl = document.querySelector<HTMLElement>('[data-testid="mind-editor"]');
        if (!editorEl) throw new Error("Missing mind-editor");
        let sawBody = false;
        const onFocusIn = (e: FocusEvent) => {
          if (e.target === document.body) sawBody = true;
        };
        document.addEventListener("focusin", onFocusIn, true);
        const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
        const pasteHtml = (html: string) => {
          const dt = new DataTransfer();
          dt.setData("text/html", html);
          dt.setData("text/plain", "H1\tH2\nC1\tC2");
          editorEl.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
          );
        };
        const sendKey = (shiftKey: boolean) =>
          (document.activeElement ?? document.body).dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "z",
              code: "KeyZ",
              metaKey: isMac,
              ctrlKey: !isMac,
              shiftKey,
              bubbles: true,
              cancelable: true,
            }),
          );
        try {
          pasteHtml(
            "<table><tr><th>H1</th><th>H2</th></tr><tr><td>C1</td><td>C2</td></tr></table>",
          );
          const tablesAfterPaste = editorEl.querySelectorAll("table").length;
          sendKey(false);
          const tablesAfterUndo = editorEl.querySelectorAll("table").length;
          sendKey(true);
          const tablesAfterRedo = editorEl.querySelectorAll("table").length;
          sendKey(false);

          pasteHtml("<table><tr><th>H1</th><th>H2</th></tr><tr><td>C1</td><td></td></tr></table>");
          const inEditor = Boolean(
            document.activeElement?.closest?.('[data-testid="mind-editor"]'),
          );
          const selNode = globalThis.getSelection()?.anchorNode;
          const selEl =
            selNode?.nodeType === Node.TEXT_NODE
              ? selNode.parentElement
              : (selNode as Element | null);
          const inCell = Boolean(selEl?.closest("table th, table td"));
          document.execCommand("insertText", false, latin);
          const target = (document.activeElement ?? document.body) as HTMLElement;
          let compStarted = false;
          editorEl.addEventListener(
            "compositionstart",
            () => {
              compStarted = true;
            },
            { once: true },
          );
          target.dispatchEvent(
            new CompositionEvent("compositionstart", { bubbles: true, data: "" }),
          );
          document.execCommand("insertText", false, zh);
          target.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: zh }));
          const lastCellText =
            Array.from(editorEl.querySelectorAll("table td")).at(-1)?.textContent?.trim() ?? "";
          return {
            sawBody,
            tablesAfterPaste,
            tablesAfterUndo,
            tablesAfterRedo,
            inEditor,
            inCell,
            compStarted,
            lastCellText,
          };
        } finally {
          document.removeEventListener("focusin", onFocusIn, true);
        }
      },
      { latin: copy.latin, zh: copy.zh },
    );
    expect(pasteResult.sawBody).toBe(false);
    expect(pasteResult.tablesAfterPaste).toBe(1);
    expect(pasteResult.tablesAfterUndo).toBe(0);
    expect(pasteResult.tablesAfterRedo).toBe(1);
    expect(pasteResult.inEditor).toBe(true);
    expect(pasteResult.inCell).toBe(true);
    expect(pasteResult.compStarted).toBe(true);
    expect(pasteResult.lastCellText).toBe(`${copy.latin}${copy.zh}`);

    // 6. Other Note insert commands (table of contents, page break, chart from table): focus synchronously before any rAF.
    const paletteInsertAndUndoBeforeRaf = async (
      id: string,
      label: string,
      insertedSelector: string,
    ) => {
      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.type(label);
      const item = window.getByTestId("palette").locator(`[data-key="command:${id}"]`);
      await expect(item).toContainText(label);
      return window.evaluate(
        ({ commandId, nodeSelector }) => {
          const row = document.querySelector<HTMLElement>(
            `[data-testid="palette"] [data-key="command:${commandId}"]`,
          );
          if (!row) throw new Error(`Missing palette item: ${commandId}`);
          const editorEl = document.querySelector<HTMLElement>('[data-testid="mind-editor"]');
          if (!editorEl) throw new Error("Missing mind-editor");
          row.click();
          const inEditor = Boolean(
            document.activeElement?.closest?.('[data-testid="mind-editor"]'),
          );
          const countBeforeUndo = editorEl.querySelectorAll(nodeSelector).length;
          const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
          (document.activeElement ?? document.body).dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "z",
              code: "KeyZ",
              metaKey: isMac,
              ctrlKey: !isMac,
              bubbles: true,
              cancelable: true,
            }),
          );
          const countAfterUndo = editorEl.querySelectorAll(nodeSelector).length;
          return { inEditor, countBeforeUndo, countAfterUndo };
        },
        { commandId: id, nodeSelector: insertedSelector },
      );
    };

    await newMind(window);
    await pointAndClick(window, editor);
    await afterEditorFocus(window);
    await window.keyboard.type("Heading");
    await window.getByTestId("page-menu").focus();
    const tocUndo = await paletteInsertAndUndoBeforeRaf(
      "mind.tableOfContents",
      copy.insertToc,
      ".node-tableOfContents",
    );
    expect(tocUndo.inEditor).toBe(true);
    expect(tocUndo.countBeforeUndo).toBe(1);
    expect(tocUndo.countAfterUndo).toBe(0);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor.getByTestId("table-of-contents")).toBeVisible();
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.getByTestId("table-of-contents")).toHaveCount(0);

    await window.getByTestId("page-menu").focus();
    const breakUndo = await paletteInsertAndUndoBeforeRaf(
      "pageBreak.insert",
      copy.insertPageBreak,
      '[data-testid="page-break"]',
    );
    expect(breakUndo.inEditor).toBe(true);
    expect(breakUndo.countBeforeUndo).toBe(1);
    expect(breakUndo.countAfterUndo).toBe(0);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor.getByTestId("page-break")).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.getByTestId("page-break")).toHaveCount(0);

    await pointAndClick(window, editor);
    await afterEditorFocus(window);
    await window.evaluate(() => {
      const editorEl = document.querySelector<HTMLElement>('[data-testid="mind-editor"]');
      if (!editorEl) throw new Error("Missing mind-editor");
      const dt = new DataTransfer();
      dt.setData(
        "text/html",
        "<table><tr><th>Item</th><th>Value</th></tr><tr><td>A</td><td>10</td></tr><tr><td>B</td><td>20</td></tr></table>",
      );
      editorEl.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    });
    await expect(editor.locator("table")).toHaveCount(1);
    await editor.locator("table td").first().click({ button: "right" });
    await expect(window.getByTestId("chart.fromTable")).toBeVisible();
    const chartUndo = await window.evaluate(async () => {
      const trigger = document.querySelector<HTMLElement>('[data-testid="chart.fromTable"]');
      if (!trigger) throw new Error("Missing chart.fromTable menu item");
      const editorEl = document.querySelector<HTMLElement>('[data-testid="mind-editor"]');
      if (!editorEl) throw new Error("Missing mind-editor");
      let sawBodyFocus = false;
      let sawNullFocusout = false;
      const checkActive = () => {
        if (document.activeElement === document.body || document.activeElement === null) {
          sawBodyFocus = true;
        }
      };
      const onFocusOut = (event: FocusEvent) => {
        if (event.relatedTarget === null) sawNullFocusout = true;
      };
      const onFocusIn = (event: FocusEvent) => {
        if (event.target === document.body) sawBodyFocus = true;
      };
      document.addEventListener("focusout", onFocusOut, true);
      document.addEventListener("focusin", onFocusIn, true);
      try {
        trigger.click();
        checkActive();
        const inEditor = Boolean(document.activeElement?.closest?.('[data-testid="mind-editor"]'));
        const countBeforeUndo = editorEl.querySelectorAll(".node-chart").length;
        const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "z",
            code: "KeyZ",
            metaKey: isMac,
            ctrlKey: !isMac,
            bubbles: true,
            cancelable: true,
          }),
        );
        checkActive();
        await Promise.resolve();
        checkActive();
        const countAfterUndo = editorEl.querySelectorAll(".node-chart").length;
        return { sawBodyFocus, sawNullFocusout, inEditor, countBeforeUndo, countAfterUndo };
      } finally {
        document.removeEventListener("focusout", onFocusOut, true);
        document.removeEventListener("focusin", onFocusIn, true);
      }
    });
    expect(chartUndo.sawBodyFocus).toBe(false);
    expect(chartUndo.sawNullFocusout).toBe(false);
    expect(chartUndo.inEditor).toBe(true);
    expect(chartUndo.countBeforeUndo).toBe(1);
    expect(chartUndo.countAfterUndo).toBe(0);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor.getByTestId("chart")).toBeVisible();
  });
}
