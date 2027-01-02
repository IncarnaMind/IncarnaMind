import { expect, type Locator, type Page } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";

/*
 * All (#4169): every Document, Note, meeting and page in one list. These are the ways a spec
 * reaches an item there, as a User does: All from the sidebar, the item by its name, its ⋯.
 */

export const allPage = (window: Page): Locator => window.getByTestId("all-page");

/** Opens All from the sidebar's row, or shows it where it is open. */
export async function openAll(window: Page): Promise<Locator> {
  const page = allPage(window);
  if (await page.isVisible()) return page;
  const row = window.getByTestId("sidebar-all");
  // The quiet first open hides the sidebar: show it, as the User would to reach All.
  const hidden = window.locator('[data-testid="sidebar-panel"][data-hidden="true"]');
  if ((await hidden.count()) > 0) {
    await window.getByTestId("sidebar-toggle").click();
    await expect(hidden).toHaveCount(0);
  }
  await row.click();
  await expect(page).toBeVisible();
  return page;
}

/** An item in All, its card or its row, by its name (exact, or a part of it with `exact: false`). */
export const allItem = (window: Page, name: string | RegExp, exact = true): Locator =>
  allPage(window)
    .locator('[data-testid="all-card"], [data-testid="all-row"]')
    .filter({
      has: window
        .getByTestId("all-open")
        .getByText(name, { exact: typeof name === "string" && exact }),
    });

/**
 * Makes a Folder from `row` with a name the core refuses as too long (through Move to… › New
 * folder): making one has no problem line of its own, so the refusal is a notice in the corner.
 */
export async function createFolderTooLong(
  window: Page,
  row: Locator,
  length = 101,
  letter = "x",
): Promise<void> {
  await row.getByTestId("all-open").focus();
  await window.keyboard.press("Shift+ControlOrMeta+m");
  const picker = window.getByTestId("move-to-picker");
  await expect(picker).toBeVisible();
  await picker.getByTestId("move-to-search").fill(letter.repeat(length));
  await window.keyboard.press("Enter");
}

/** Every item All shows now (only those drawn: a long list draws what is in sight). */
export const allItems = (window: Page): Locator =>
  allPage(window).locator('[data-testid="all-card"], [data-testid="all-row"]');

/** An item's id in All, as the core knows it (`mind:…`, `document:…`, `canvas:…`). */
export const allItemByKey = (window: Page, key: string): Locator =>
  allPage(window).locator(`[data-item="${key}"]`);

/** Brings an item into All's virtualized viewport, clearing a folder filter and scrolling if needed. */
async function revealInAll(window: Page, item: Locator): Promise<void> {
  const line = window.locator('[data-testid="all-folder-line"], [data-testid="all-linked-line"]');
  if ((await item.count()) === 0 && (await line.isVisible())) {
    await line.getByTestId("all-folder-clear").click();
  }
  if ((await item.count()) > 0) return;
  const scroller = allPage(window).getByTestId("all-scroller");
  if ((await scroller.count()) === 0) return;
  const bounds = await scroller.evaluate((el) => ({
    height: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }));
  const step = Math.max(200, Math.floor(bounds.height * 0.75));
  for (let top = 0; top <= bounds.scrollHeight; top += step) {
    await scroller.evaluate(
      (el, next) =>
        new Promise<void>((resolve) => {
          el.scrollTop = next;
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
      top,
    );
    if ((await item.count()) > 0) return;
    if (top + bounds.height >= bounds.scrollHeight) break;
  }
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
}

/** Opens an item from All by its name, as a click on it does: in its tab. */
export async function openFromAll(
  window: Page,
  name: string | RegExp,
  exact = true,
): Promise<void> {
  await openAll(window);
  const item = allItem(window, name, exact).first();
  await revealInAll(window, item);
  await expect(item).toBeVisible();
  await item.getByTestId("all-open").click();
}

/** Opens an item's ⋯ menu in All; the item's kind names its menu (`mind`, `document-file`, `canvas`). */
export async function openAllItemMenu(window: Page, item: Locator): Promise<Locator> {
  await item.hover();
  const button = item.locator('[data-testid$="-menu"]').first();
  await button.click();
  const menu = window.locator('[role="menu"][data-testid$="-actions"]:visible').first();
  await expect(menu).toBeVisible();
  return menu;
}

/** The rows of a menu whose words run out of them, over the row above or below. */
export function wordsPastTheirRow(menu: Locator): Promise<string[]> {
  return menu.locator('[role^="menuitem"]').evaluateAll((rows) =>
    rows.flatMap((row) => {
      const words = document.createRange();
      words.selectNodeContents(row);
      const said = words.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return said.top < box.top - 1 || said.bottom > box.bottom + 1 ? [row.textContent ?? ""] : [];
    }),
  );
}

/** Runs a command from an item's ⋯ in All, by its id (`mind.rename`, `document.moveTo`…). */
export async function fromAllItemMenu(window: Page, item: Locator, command: string): Promise<void> {
  const menu = await openAllItemMenu(window, item);
  await menu.getByTestId(command).click();
}

/** A Folder's row in the sidebar's Folders, by its name: an own Folder or a Linked folder. */
export const sidebarFolder = (window: Page, name: string | RegExp): Locator =>
  window.getByTestId("sidebar-folder").filter({
    has: window
      .getByTestId("sidebar-folder-open")
      .getByText(name, { exact: typeof name === "string" }),
  });

/**
 * Shows All filtered to one Folder or Linked folder, by its name, and returns its line: from its
 * row in the sidebar's Folders, or, for a Folder inside another, from Filter and sort.
 */
export async function openFolderInAll(window: Page, name: string): Promise<Locator> {
  await openAll(window);
  const shown = window.locator('[data-testid="all-folder-line"], [data-testid="all-linked-line"]');
  const row = sidebarFolder(window, name);
  if ((await row.count()) > 0) {
    await row.getByTestId("sidebar-folder-open").click();
    await expect(shown).toContainText(name);
    return shown;
  }
  if (await shown.isVisible()) await shown.getByTestId("all-folder-clear").click();
  await window.getByTestId("all-filter-button").click();
  const menu = window.getByTestId("all-filter-menu");
  await expect(menu).toBeVisible();
  await menu.getByTestId("all-filter-folder").filter({ hasText: name }).first().click();
  await window.keyboard.press("Escape");
  await expect(shown).toContainText(name);
  return shown;
}

/** Runs a command from the ⋯ of the Folder All is filtered to. */
export async function fromFolderMenu(window: Page, command: string): Promise<void> {
  const line = window.getByTestId("all-folder-line");
  await line.getByTestId("folder-menu").click();
  await window.getByTestId("folder-actions").filter({ visible: true }).getByTestId(command).click();
}

/** Searches All by name, from its Search; `""` clears it. */
export async function searchAll(window: Page, words: string): Promise<void> {
  await openAll(window);
  const field = window.getByTestId("all-search");
  if (!(await field.isVisible())) await window.getByTestId("all-search-button").click();
  await field.fill(words);
}

/** Shows All as a list (rows with each one's Folder and Check state) or a grid of previews. */
export async function showAllAs(window: Page, shown: "grid" | "list"): Promise<void> {
  const items = window.getByTestId("all-items");
  const toggle = window.getByTestId("all-view-toggle");
  if ((await toggle.getAttribute("data-shown")) !== shown) await toggle.click();
  await expect(items).toHaveAttribute("data-shown", shown);
}

/** Opens an item from All by its id (`mind:…`, `document:…`, `canvas:…`), as a click on it does. */
export async function openFromAllByKey(window: Page, key: string): Promise<void> {
  await openAll(window);
  const item = allItemByKey(window, key);
  await revealInAll(window, item);
  await expect(item).toBeVisible();
  await item.getByTestId("all-open").click();
}

/** The Notes and meetings All shows now, once All is in front. */
export async function notesInAll(window: Page): Promise<Locator> {
  await openAll(window);
  return allPage(window).locator(
    '[data-testid="all-card"][data-kind="note"], [data-testid="all-card"][data-kind="meeting"], [data-testid="all-row"][data-kind="note"], [data-testid="all-row"][data-kind="meeting"]',
  );
}

/** Opens the Note All lists first (the one last opened or changed), as a click on it does. */
export async function openFirstNote(window: Page): Promise<void> {
  const notes = await notesInAll(window);
  await notes.first().getByTestId("all-open").click();
}

/** Waits until the app has this many Notes, without changing what the window shows. */
export async function expectNoteCount(window: Page, count: number): Promise<void> {
  await expect
    .poll(() =>
      window.evaluate(
        async () =>
          (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds())
            .length,
      ),
    )
    .toBe(count);
}

const DOCUMENT_ITEMS =
  '[data-testid="all-card"][data-item^="document:"], [data-testid="all-row"][data-item^="document:"]';

/** The Documents All shows now, once All is in front; each item's `data-status` is its reading. */
export const documentsInAll = (window: Page): Locator => allPage(window).locator(DOCUMENT_ITEMS);

/** A Document in All by a part of its name, once All is in front. */
export const documentInAll = (window: Page, name: string | RegExp): Locator =>
  documentsInAll(window).filter({ has: window.getByTestId("all-open").getByText(name) });

/** Opens a Document from All by a part of its name, as a click on it does: in its tab. */
export async function openDocumentFromAll(window: Page, name: string | RegExp): Promise<void> {
  await openAll(window);
  const item = documentInAll(window, name).first();
  await revealInAll(window, item);
  await expect(item).toBeVisible();
  await item.getByTestId("all-open").click();
}

/** Opens a Document beside the active Note as a preview tab (for viewer-beside-Note tests). */
export async function openDocumentBeside(window: Page, name: string | RegExp): Promise<void> {
  const id = await window.evaluate(
    async (wanted) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const docs = await bridge.listDocuments();
      const match =
        typeof wanted === "string"
          ? docs.find((each) => `${each.name} ${each.title ?? ""}`.includes(wanted))
          : docs.find((each) =>
              new RegExp(wanted.source, wanted.flags).test(`${each.name} ${each.title ?? ""}`),
            );
      if (!match) throw new Error(`Document not found: ${JSON.stringify(wanted)}`);
      return match.id;
    },
    typeof name === "string" ? name : { source: name.source, flags: name.flags },
  );
  await window.evaluate(async (documentId) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.changeLayout("main", {
      type: "open",
      item: { kind: "document", documentId },
      preview: true,
      where: { in: "beside" },
      focus: true,
    });
  }, id);
}

interface DocumentRead {
  name: string;
  title?: string | null;
  status: string;
  notCited?: boolean;
  fileStatus?: string | null;
  meetingMindId?: string | null;
}

async function listedDocuments(window: Page): Promise<DocumentRead[]> {
  const documents = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  // A meeting's Transcript is its Note's, never an item of its own (#2528).
  return documents.filter((each) => (each.meetingMindId ?? null) === null);
}

async function expectEachDocument(
  window: Page,
  name: string | undefined,
  holds: (document: DocumentRead) => boolean,
  options: { timeout?: number },
): Promise<void> {
  await expect
    .poll(async () => {
      const found = (await listedDocuments(window)).filter(
        (each) => name === undefined || `${each.name} ${each.title ?? ""}`.includes(name),
      );
      return found.length > 0 && found.every(holds);
    }, options)
    .toBe(true);
}

/**
 * Waits, without changing what the window shows, until each Document whose name or title holds
 * `name` (every Document, with none) has this reading status, and there is at least one.
 */
export async function expectDocumentStatus(
  window: Page,
  name?: string,
  status = "ready",
  options: { timeout?: number } = {},
): Promise<void> {
  await expectEachDocument(window, name, (each) => each.status === status, options);
}

/** Waits, without changing what the window shows, until a Document whose name or title holds `name` is added. */
export async function expectDocumentAdded(
  window: Page,
  name: string,
  options: { timeout?: number } = {},
): Promise<void> {
  await expectEachDocument(window, name, () => true, options);
}

/** As `expectDocumentStatus`, for where its file is (`available`, `missing`…). */
export async function expectDocumentFileStatus(
  window: Page,
  name: string,
  fileStatus: string,
  options: { timeout?: number } = {},
): Promise<void> {
  await expectEachDocument(window, name, (each) => each.fileStatus === fileStatus, options);
}

/** Waits, without changing what the window shows, until no Document's name or title holds `name`. */
export async function expectNoDocument(window: Page, name: string): Promise<void> {
  await expect
    .poll(async () =>
      (await listedDocuments(window)).some((each) =>
        `${each.name} ${each.title ?? ""}`.includes(name),
      ),
    )
    .toBe(false);
}

/** Waits, without changing what the window shows, until the app lists this many Documents. */
export async function expectDocumentCount(
  window: Page,
  count: number,
  options: { timeout?: number } = {},
): Promise<void> {
  await expect.poll(async () => (await listedDocuments(window)).length, options).toBe(count);
}

/** Opens Recently deleted at All's foot, unfolded; returns its section. */
export async function openRecentlyDeleted(window: Page): Promise<Locator> {
  await openAll(window);
  const heading = window.getByTestId("deleted-heading");
  await expect(heading).toBeVisible();
  if ((await heading.getAttribute("aria-expanded")) !== "true") await heading.click();
  await expect(heading).toHaveAttribute("aria-expanded", "true");
  return window.getByTestId("recently-deleted");
}

/**
 * Watches bridge events in the window so a spec can assert that every Document added into a
 * Folder had its `"library.assignments"` event delivered before its first `"document.status"` (#1741).
 */
export async function watchFolderAnnouncements(window: Page): Promise<{
  assertFolderFirst(folderName: string, expectedDocuments?: number): Promise<void>;
}> {
  await window.evaluate(() => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const seen: { kind: "folder" | "status"; documentId: string; groupId?: string | null }[] = [];
    const holder = globalThis as unknown as {
      __folderAnnouncements?: typeof seen;
      __stopFolderAnnouncements?: () => void;
    };
    holder.__stopFolderAnnouncements?.();
    holder.__folderAnnouncements = seen;
    const stopAssignments = bridge.on("library.assignments", (list) => {
      for (const each of list) {
        seen.push({ kind: "folder", documentId: each.documentId, groupId: each.groupId });
      }
    });
    const stopStatus = bridge.on("document.status", (document) => {
      seen.push({ kind: "status", documentId: document.id });
    });
    holder.__stopFolderAnnouncements = () => {
      stopAssignments();
      stopStatus();
    };
  });
  return {
    async assertFolderFirst(folderName: string, expectedDocuments = 1) {
      const result = await window.evaluate(async (name) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const library = await bridge.getLibrary();
        const folder = library.groups.find((group) => group.name === name);
        const holder = globalThis as unknown as {
          __folderAnnouncements?: {
            kind: "folder" | "status";
            documentId: string;
            groupId?: string | null;
          }[];
        };
        const seen = holder.__folderAnnouncements ?? [];
        const assignedIds = [
          ...new Set(
            seen
              .filter((each) => each.kind === "folder" && each.groupId === folder?.id)
              .map((each) => each.documentId),
          ),
        ];
        return {
          folderId: folder?.id ?? null,
          firstByDocument: assignedIds.map((documentId) => ({
            documentId,
            first: seen.find((each) => each.documentId === documentId) ?? null,
          })),
        };
      }, folderName);
      expect(result.folderId).toBeTruthy();
      expect(result.firstByDocument.length).toBeGreaterThanOrEqual(expectedDocuments);
      for (const each of result.firstByDocument) {
        expect(each.first).toEqual({
          kind: "folder",
          documentId: each.documentId,
          groupId: result.folderId,
        });
      }
    },
  };
}
