import { expect, type Page, test } from "@playwright/test";
import { openAll, showAllAs } from "./all";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "./app";

/*
 * Accessibility invariants for the tab strip and the Notes/Folders/Deleted grids (#3600):
 *  - aria-required-children / aria-required-parent on tablist -> tab and grid -> row -> gridcell;
 *  - nested-interactive: no interactive controls inside role="tab" (close, unpin, menu, rename);
 *  - label-content-name-mismatch: a recording tab's accessible name matches its visible title,
 *    while elapsed time stays discoverable via role="timer" (aria-live="off") + aria-describedby;
 *  - keyboard walk preserves tab switching, menu (Shift+F10), rename (F2), pin/unpin, close, and
 *    Notes row menu access in English and Simplified Chinese.
 */

interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  description?: { value?: string };
  childIds?: string[];
  parentId?: string;
}

const INTERACTIVE_AX_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "menu",
  "tab",
]);

/** Audits the live DOM and Chromium's real accessibility tree for the three #3600 axe rules. */
async function expectValidA11yTree(window: Page, label: string): Promise<void> {
  // 1. DOM invariants matching axe-core's nested-interactive, aria-required-children, label-content-name-mismatch.
  const domIssues = await window.evaluate(() => {
    const issues: string[] = [];
    const interactiveSelector =
      'button, a[href], input, select, textarea, [tabindex], [role="button"], [role="link"], [role="textbox"], [role="menu"], [role="menuitem"]';

    // Tab strip: no interactive descendants inside any role="tab", and tablist owns only role="tab".
    for (const tab of document.querySelectorAll<HTMLElement>('[role="tab"]')) {
      const nested = tab.querySelector(interactiveSelector);
      if (nested) {
        issues.push(`nested-interactive inside #${tab.id}: <${nested.tagName.toLowerCase()}>`);
      }
      const visibleText = (tab.innerText || "").replace(/\s+/g, " ").trim().toLowerCase();
      const ariaLabel = (tab.getAttribute("aria-label") || "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      if (visibleText && ariaLabel && !ariaLabel.includes(visibleText)) {
        issues.push(
          `label-content-name-mismatch on #${tab.id}: label="${ariaLabel}" visible="${visibleText}"`,
        );
      }
      if (tab.querySelector('[data-testid="mind-tab-time"]')) {
        issues.push(`timer nested inside role="tab" #${tab.id}`);
      }
    }

    for (const list of document.querySelectorAll<HTMLElement>('[role="tablist"]')) {
      const ownedIds = (list.getAttribute("aria-owns") || "").split(/\s+/).filter(Boolean);
      for (const id of ownedIds) {
        const owned = document.getElementById(id);
        if (owned?.getAttribute("role") !== "tab") {
          issues.push(`tablist aria-owns non-tab id="${id}"`);
        }
      }
      for (const child of list.querySelectorAll<HTMLElement>("*")) {
        const role = child.getAttribute("role");
        const isInteractive = child.matches(interactiveSelector);
        if (
          (role && role !== "tab" && !child.closest('[role="tab"]')) ||
          (isInteractive && !child.closest('[role="tab"]'))
        ) {
          issues.push(
            `unallowed descendant inside tablist: <${child.tagName.toLowerCase()} role="${role ?? ""}">`,
          );
        }
      }
    }

    // Grids: every visible child of role="grid" is role="row" (walking through transparent wrappers),
    // and every visible child of role="row" is role="gridcell" / "columnheader" / "rowheader".
    const directRolesOf = (root: Element, passThrough: ReadonlySet<string>): string[] => {
      const roles: string[] = [];
      const walk = (node: Element) => {
        for (const child of node.children) {
          if (child.getAttribute("aria-hidden") === "true") continue;
          const style = getComputedStyle(child);
          if (style.display === "none" || style.visibility === "hidden") continue;
          const explicit = child.getAttribute("role");
          if (explicit && !passThrough.has(explicit)) {
            roles.push(explicit);
            continue;
          }
          if (!explicit && child.matches("button, input, a[href], select, textarea")) {
            roles.push(child.tagName.toLowerCase());
            continue;
          }
          walk(child);
        }
      };
      walk(root);
      return roles;
    };

    for (const grid of document.querySelectorAll<HTMLElement>('[role="grid"]')) {
      for (const role of directRolesOf(grid, new Set(["rowgroup"]))) {
        if (role !== "row") {
          issues.push(
            `aria-required-children on grid "${grid.getAttribute("aria-label") ?? ""}": found ${role}`,
          );
        }
      }
    }
    for (const row of document.querySelectorAll<HTMLElement>('[role="row"]')) {
      for (const role of directRolesOf(row, new Set())) {
        if (role !== "gridcell" && role !== "columnheader" && role !== "rowheader") {
          issues.push(`aria-required-children on row (${row.dataset.testid ?? ""}): found ${role}`);
        }
      }
    }
    return issues;
  });
  expect(domIssues, `DOM ARIA issues at ${label}`).toEqual([]);

  // 2. Chromium AXTree invariants (exact tree exposed to VoiceOver, NVDA and Orca).
  const cdp = await window.context().newCDPSession(window);
  try {
    const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: AxNode[] };
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const visibleChildren = (node: AxNode): AxNode[] => {
      const out: AxNode[] = [];
      const visit = (ids: readonly string[] | undefined) => {
        for (const id of ids ?? []) {
          const child = byId.get(id);
          if (!child) continue;
          const role = child.role?.value ?? "";
          if (child.ignored || role === "none" || role === "generic" || role === "LayoutTable") {
            visit(child.childIds);
          } else {
            out.push(child);
          }
        }
      };
      visit(node.childIds);
      return out;
    };

    const axIssues: string[] = [];
    for (const node of nodes) {
      if (node.ignored) continue;
      const role = node.role?.value;
      if (role === "tabList") {
        for (const child of visibleChildren(node)) {
          if (child.role?.value !== "tab") {
            axIssues.push(
              `AX tabList "${node.name?.value ?? ""}" has non-tab child ${child.role?.value}`,
            );
          }
        }
      } else if (role === "tab") {
        const stack = [...(node.childIds ?? [])];
        while (stack.length > 0) {
          const id = stack.pop();
          const desc = id ? byId.get(id) : undefined;
          if (!desc) continue;
          const descRole = desc.role?.value ?? "";
          if (!desc.ignored && INTERACTIVE_AX_ROLES.has(descRole)) {
            axIssues.push(
              `AX tab "${node.name?.value ?? ""}" has interactive descendant ${descRole}`,
            );
          }
          if (desc.childIds) stack.push(...desc.childIds);
        }
      } else if (role === "grid") {
        for (const child of visibleChildren(node)) {
          const childRole = child.role?.value;
          if (childRole !== "row" && childRole !== "rowgroup") {
            axIssues.push(`AX grid "${node.name?.value ?? ""}" has non-row child ${childRole}`);
          }
        }
      } else if (role === "row") {
        for (const child of visibleChildren(node)) {
          const childRole = child.role?.value;
          if (
            childRole !== "gridcell" &&
            childRole !== "cell" &&
            childRole !== "columnheader" &&
            childRole !== "rowheader"
          ) {
            axIssues.push(`AX row has non-cell child ${childRole}`);
          }
        }
      }
    }
    expect(axIssues, `AXTree issues at ${label}`).toEqual([]);
  } finally {
    await cdp.detach();
  }
}

/** Reads a node's accessible description from Chromium's AXTree by element id. */
async function axDescriptionOf(window: Page, elementId: string): Promise<string> {
  const cdp = await window.context().newCDPSession(window);
  try {
    const doc = (await cdp.send("DOM.getDocument")) as { root: { nodeId: number } };
    const found = (await cdp.send("DOM.querySelector", {
      nodeId: doc.root.nodeId,
      selector: `[id=${JSON.stringify(elementId)}]`,
    })) as { nodeId: number };
    const { nodes } = (await cdp.send("Accessibility.getPartialAXTree", {
      nodeId: found.nodeId,
      fetchRelatives: false,
    })) as { nodes: AxNode[] };
    return nodes[0]?.description?.value ?? "";
  } finally {
    await cdp.detach();
  }
}

for (const language of ["en", "zh-CN"] as const) {
  test(`tab strip and Notes/Folders grids keep valid ARIA semantics and keyboard access (${language})`, async () => {
    const dataDir = await createDataFolder();
    const homeDir = await createDataFolder();
    const { app, window } = await launchApp(dataDir, {
      home: homeDir,
      computerSound: "silent",
      transcriber: { live: true, lines: ["Check the harbour figures."] },
    });
    const names =
      language === "en"
        ? {
            folder: "Harbour",
            a: "Alpha notes",
            b: "Beta draft",
            bRenamed: "Beta revised",
            c: "Gamma",
            group: "Group 1",
            recordingWord: "Recording",
          }
        : {
            folder: "港口研究",
            a: "甲号笔记",
            b: "乙稿初版",
            bRenamed: "乙稿修订",
            c: "丙号备忘",
            group: "第 1 栏",
            recordingWord: "正在录制",
          };
    try {
      await setWindowSize(app, window, 1280, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);

      const core = await coreOf(window);
      await core.evaluate(async (bridge, folderName) => {
        await bridge.createLibraryGroup({ name: folderName, description: "" });
      }, names.folder);

      await newMind(window);
      await nameMind(window, names.a);
      await newMind(window);
      await nameMind(window, names.b);
      await newMind(window);
      await nameMind(window, names.c);

      const groupStrip = window
        .locator('[data-testid="tab-strip"]')
        .filter({ has: window.getByRole("tablist", { name: names.group }) });
      await expect(groupStrip).toBeVisible();

      // Pin tab A via right-click menu.
      const tabA = groupStrip.getByRole("tab", { name: names.a, exact: true });
      await pointAndClick(window, tabA, { button: "right" });
      await pointAndClick(window, window.getByTestId("tab.pin"));
      await expect(tabA).toHaveAttribute("data-pinned", "true");
      await expect(tabA.locator("..").getByTestId("tab-unpin")).toBeVisible();

      // Keyboard walk on tabs: roving tabindex, ArrowLeft/ArrowRight/Home/End, Shift+F10 menu, F2 rename.
      const activeTab = groupStrip.locator('[role="tab"][aria-selected="true"]');
      await activeTab.focus();
      await expect(groupStrip.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
      await window.keyboard.press("End");
      await expect(activeTab).toHaveAccessibleName(names.c);
      await expect(activeTab).toBeFocused();
      await window.keyboard.press("Home");
      await expect(activeTab).toHaveAccessibleName(names.a);
      await expect(activeTab).toBeFocused();
      await window.keyboard.press("ArrowRight");
      await expect(activeTab).toHaveAccessibleName(names.b);
      await expect(activeTab).toBeFocused();

      // Shift+F10 opens the tab menu; Escape closes it and returns focus to the role="tab" element.
      await window.keyboard.press("Shift+F10");
      const openMenu = activeTab.locator("..").getByTestId("tab-actions");
      await expect(openMenu).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(openMenu).toBeHidden();
      await expect(activeTab).toBeFocused();

      // F2 renames tab B in place: rename input sits outside role="tab" (no nested-interactive).
      await window.keyboard.press("F2");
      const renameField = groupStrip.getByTestId("tab-rename");
      await expect(renameField).toBeFocused();
      await expectValidA11yTree(window, `${language}:tab-renaming`);
      await renameField.fill(names.bRenamed);
      await renameField.press("Enter");
      await expect(activeTab).toHaveAccessibleName(names.bRenamed);
      await expect(activeTab).toBeFocused();

      // Start live recording: timer sits outside role="tab", aria-live="off", discoverable via aria-describedby.
      await recordMeeting(window);
      const recSlot = groupStrip.locator('[data-tab-slot]:has([data-testid="mind-tab-recording"])');
      const recTab = recSlot.locator('[data-testid="mind-tab"]');
      const timer = recSlot.getByTestId("mind-tab-time");
      await expect(timer).toBeVisible({ timeout: 10_000 });
      await expect(timer).toHaveAttribute("role", "timer");
      await expect(timer).toHaveAttribute("aria-live", "off");
      await expect(timer).toHaveAttribute(
        "aria-label",
        new RegExp(`^${names.recordingWord} \\d+:\\d\\d$`),
      );
      const recTabId = (await recTab.getAttribute("id")) ?? "";
      const timerId = (await timer.getAttribute("id")) ?? "";
      expect(timerId).not.toBe("");
      await expect(recTab).toHaveAttribute("aria-describedby", timerId);
      const activeDesc = await axDescriptionOf(window, recTabId);
      expect(activeDesc).toMatch(new RegExp(`${names.recordingWord} \\d+:\\d\\d`));
      await expectValidA11yTree(window, `${language}:tabs-active-recording`);

      // Switch to another tab so the recording tab is inactive while still ticking.
      await pointAndClick(
        window,
        groupStrip.getByRole("tab", { name: names.bRenamed, exact: true }),
      );
      await expect(recTab).toHaveAttribute("aria-selected", "false");
      const inactiveDesc = await axDescriptionOf(window, recTabId);
      expect(inactiveDesc).toMatch(new RegExp(`${names.recordingWord} \\d+:\\d\\d`));
      await expectValidA11yTree(window, `${language}:tabs-inactive-recording`);

      // All grid and list views (including live recording row and keyboard Shift+F10 on a Note row).
      await openAll(window);
      await showAllAs(window, "grid");
      await motionSettled(window);
      await expectValidA11yTree(window, `${language}:all-grid`);

      await showAllAs(window, "list");
      await motionSettled(window);
      await expectValidA11yTree(window, `${language}:all-list`);

      const gammaRow = window.getByTestId("all-row").filter({ hasText: names.c }).first();
      const gammaOpen = gammaRow.getByTestId("all-open");
      await gammaOpen.focus();
      await window.keyboard.press("Shift+F10");
      const noteMenu = gammaRow.getByTestId("mind-actions");
      await expect(noteMenu).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(noteMenu).toBeHidden();
      await expect(gammaOpen).toBeFocused();

      // Home Recent notes + Folders grid (with New Folder button wrapped in row/gridcell).
      await pointAndClick(window, window.getByTestId("sidebar-home"));
      await expect(window.getByTestId("home-recent")).toBeVisible();
      await expect(window.getByTestId("home-folders")).toBeVisible();
      await motionSettled(window);
      await expectValidA11yTree(window, `${language}:home`);

      // Delete a Note and expand Recently deleted in All.
      await openAll(window);
      await showAllAs(window, "list");
      await pointAndClick(window, gammaRow, { button: "right" });
      await pointAndClick(window, window.getByTestId("mind.delete"));
      const deletedHeading = window.getByTestId("deleted-heading");
      await expect(deletedHeading).toBeVisible();
      await pointAndClick(window, deletedHeading);
      await expect(window.getByTestId("deleted-item")).toBeVisible();
      await motionSettled(window);
      await expectValidA11yTree(window, `${language}:all-deleted`);

      // Stop recording cleanly and unpin + close tab A.
      await pointAndClick(window, recTab);
      await stopMeeting(window);
      await tabA.locator("..").getByTestId("tab-unpin").click();
      await expect(tabA).not.toHaveAttribute("data-pinned");
      await tabA.locator("..").getByTestId("tab-close").click();
      await expect(groupStrip.getByRole("tab", { name: names.a, exact: true })).toHaveCount(0);
    } finally {
      await app.close();
      await removeDataFolder(dataDir);
      await removeDataFolder(homeDir);
    }
  });
}
