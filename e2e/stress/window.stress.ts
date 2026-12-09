import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import type { SystemCalendarFixture } from "../../src/core/calendars/fakeSystem";
import { installAgent } from "../../tests/helpers/agentInstalls";
import { createFakeCalendars } from "../../tests/helpers/fakeCalendars";
import { buildPdf } from "../../tests/helpers/pdf";
import { startSourceServices } from "../../tests/helpers/sourceServices";
import { openAll } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  closeSettings,
  coreOf,
  dismissChatSetup,
  dragBy,
  dragTabTo,
  flushUsageData,
  forceQuit,
  frontMind,
  interceptOpenExternal,
  interceptOpenPath,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  openPrivacySettings,
  openSettings,
  pointAndClick,
  runCommand,
  setLanguage,
  setSidebarWidth,
  setWindowSize,
  showSettingsPage,
} from "../app";
import {
  devToolsPort,
  freePort,
  killCopies,
  mainExecutable,
  prepareLifecycleApps,
  startLifecycleCopy,
  waitForHelpersToEnd,
  windowsOf,
} from "../lifecycle";
import { startAnotherCopy } from "../secondCopy";
import {
  type CaseMetric,
  captureStill,
  checkNoHorizontalOverflow,
  createWorktreeTempDir,
  type MotionRecord,
  measureMotionMedian,
  recordQueryLatencySummary,
  removeWorktreeTempDir,
  STRESS_ROOT,
  type StillRecord,
  savePart,
  seedDatabase,
  totalAppMemoryMb,
  writeWindowIndexHtml,
} from "./windowHarness";

async function setTheme(window: Page, theme: "light" | "dark" | "system"): Promise<void> {
  await window.evaluate(async (appearance) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance } });
  }, theme);
  if (theme === "system") {
    await expect(window.locator("html")).not.toHaveAttribute("data-theme");
  } else {
    await expect(window.locator("html")).toHaveAttribute("data-theme", theme);
  }
}

test.afterAll(async () => {
  const indexPath = await writeWindowIndexHtml();
  console.log(`\nWindow stress report written to: ${indexPath}`);
});

// ============================================================================
// W1a–W1c: Tabs and groups (50 open tabs, 3 groups, drags, dividers, restore, deleted/missing)
// ============================================================================
test("W1a-W1c: 50 mixed tabs, switching, closing/reopening, dragging, 3 groups, dividers, restore & deleted/missing items", async () => {
  const t0 = Date.now();
  const stills: StillRecord[] = [];
  const metrics: CaseMetric[] = [];
  const motions: MotionRecord[] = [];
  const defects: string[] = [];
  const dataDir = await createWorktreeTempDir("w1-data");
  const filesDir = await createWorktreeTempDir("w1-files");
  let app: ElectronApplication | null = null;
  let memoryMb = 0;

  try {
    // Seed 29 Notes + 18 real Documents + All + Meeting + 2 long notes so we can open exactly 50 tabs.
    const seeded = await seedDatabase(dataDir, {
      folderCount: 4,
      noteCount: 29,
      documentCount: 0,
      longNames: true,
    });
    const launched = await launchApp(dataDir);
    app = launched.app;
    const { window } = launched;
    await setWindowSize(app, window, 1600, 900);
    await dismissChatSetup(window);

    // Add 18 real files (PDF, MD, TXT) with long names so Document tabs render real content.
    const pdfBytes = buildPdf([{ lines: ["Urban Heat Stress Test", "Page 1 content."] }]);
    const filePaths: string[] = [];
    for (let i = 0; i < 18; i++) {
      const ext = i % 3 === 0 ? "pdf" : i % 3 === 1 ? "md" : "txt";
      const filePath = join(
        filesDir,
        `LongDocumentTitle_${String(i + 1).padStart(2, "0")}_Annual_Infrastructure_Assessment_Report_2026.${ext}`,
      );
      if (ext === "pdf") {
        await writeFile(filePath, pdfBytes);
      } else {
        await writeFile(filePath, `# Document ${i + 1}\n\nReal content for tab ${i + 1}.\n`);
      }
      filePaths.push(filePath);
    }
    await addDocuments(window, filePaths);
    const docs = await (await coreOf(window)).evaluate((api) => api.listDocuments());
    expect(docs.length).toBe(18);

    // Create 1 real Meeting + open All + 28 Notes + 18 Docs + 1 Meeting + 2 extra notes = 50 tabs total.
    const meetingId = await (await coreOf(window)).evaluate(async (api) => {
      const meeting = await api.createMeeting();
      await api.renameMind(meeting.mindId, "Q3 Harbour Steering Committee Meeting");
      const n1 = await api.createMind({
        title:
          "Extra Long Note Title — Multi-Departmental Comparative Analysis of Urban Microclimates",
      });
      const n2 = await api.createMind({
        title: "超长中文笔记标题——2026年长三角港口绿色转型与防洪韧性联合调研纪要",
      });
      await api.changeLayout("main", {
        type: "open",
        item: { kind: "library" },
        where: { in: "place" },
      });
      await api.changeLayout("main", {
        type: "open",
        item: { kind: "mind", mindId: meeting.mindId },
        where: { in: "place" },
      });
      await api.changeLayout("main", {
        type: "open",
        item: { kind: "mind", mindId: n1.id },
        where: { in: "place" },
      });
      await api.changeLayout("main", {
        type: "open",
        item: { kind: "mind", mindId: n2.id },
        where: { in: "place" },
      });
      return meeting.mindId;
    });
    const meetingsList = await (await coreOf(window)).evaluate((api) => api.listMeetings());
    expect(meetingsList.some((m) => m.mindId === meetingId)).toBe(true);

    await window.evaluate(
      async ({ noteIds, docIds }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const totalTabs = async () =>
          (await bridge.getLayout("main")).groups.reduce((s, g) => s + g.tabs.length, 0);
        for (const documentId of docIds) {
          if ((await totalTabs()) >= 50) break;
          await bridge.changeLayout("main", {
            type: "open",
            item: { kind: "document", documentId },
            where: { in: "place" },
          });
        }
        for (const mindId of noteIds) {
          if ((await totalTabs()) >= 50) break;
          await bridge.changeLayout("main", {
            type: "open",
            item: { kind: "mind", mindId },
            where: { in: "place" },
          });
        }
      },
      { noteIds: seeded.noteIds, docIds: docs.map((d) => d.id) },
    );

    const allStripTabs = window.getByTestId("tab-list").getByRole("tab");
    const tabCount = await allStripTabs.count();
    expect(tabCount).toBe(50);

    // Verify Ctrl+Tab and Ctrl+Shift+Tab actually switch active tabs, then measure motion cleanly (median of 3 runs)
    const activeTabIdOf = () =>
      window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.getLayout("main")).groups[0]?.activeTabId ?? null;
      });
    const tab0 = await activeTabIdOf();
    await window.keyboard.press("Control+Tab");
    await expect.poll(activeTabIdOf).not.toBe(tab0);
    const tab1 = await activeTabIdOf();
    await window.keyboard.press("Control+Tab");
    await expect.poll(activeTabIdOf).not.toBe(tab1);
    await window.keyboard.press("Control+Shift+Tab");
    await expect.poll(activeTabIdOf).toBe(tab1);

    const switchMotion = await measureMotionMedian(
      window,
      "tab-switch-50-tabs",
      "stress",
      async () => {
        await window.keyboard.press("Control+Tab");
        await window.keyboard.press("Control+Tab");
        await window.keyboard.press("Control+Shift+Tab");
      },
    );
    motions.push(switchMotion);

    // Close a tab (⌘W) and reopen it (⇧⌘T)
    await window.keyboard.press("ControlOrMeta+w");
    await expect(allStripTabs).toHaveCount(49);
    await window.keyboard.press("ControlOrMeta+Shift+t");
    await expect(allStripTabs).toHaveCount(50);

    // Measure tab context menu motion under 50-tab stress (median of 3 runs; missing box must fail)
    const activeTab = window.getByTestId("tab-list").getByRole("tab", { selected: true }).first();
    const tabMenuMotion = await measureMotionMedian(
      window,
      "tab-context-menu-open-close",
      "stress",
      async () => {
        await activeTab.scrollIntoViewIfNeeded();
        const box = await activeTab.boundingBox();
        expect(box).not.toBeNull();
        if (!box) throw new Error("Active tab bounding box missing");
        await window.mouse.click(box.x + box.width / 2, box.y + box.height / 2, {
          button: "right",
        });
        await expect(activeTab.getByTestId("tab-actions")).toBeVisible();
        await window.keyboard.press("Escape");
        await expect(activeTab.getByTestId("tab-actions")).toBeHidden();
      },
    );
    motions.push(tabMenuMotion);
    if (tabMenuMotion.layoutProps.length > 0) {
      defects.push(
        `Tab context menu animated layout props: ${tabMenuMotion.layoutProps.join(",")}`,
      );
    }

    // Drag a visible tab within the 50-tab strip (scroll active tab into view and drag it left)
    const beforeDragIds = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getLayout("main")).groups[0]?.tabs.map((t) => t.id) ?? [];
    });
    const dragSrc = window.getByTestId("tab-list").getByRole("tab", { selected: true }).first();
    await dragSrc.scrollIntoViewIfNeeded();
    const dragIdx = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const g = (await bridge.getLayout("main")).groups[0];
      return g ? g.tabs.findIndex((t) => t.id === g.activeTabId) : -1;
    });
    const targetIdx = dragIdx >= 2 ? dragIdx - 2 : dragIdx + 2;
    const dragDst = allStripTabs.nth(targetIdx);
    await dragDst.scrollIntoViewIfNeeded();
    const dstBox = await dragDst.boundingBox();
    expect(dstBox).not.toBeNull();
    if (!dstBox) throw new Error("Drag target tab bounding box missing");
    await dragTabTo(window, dragSrc, {
      x: dstBox.x + 8,
      y: dstBox.y + dstBox.height / 2,
    });
    const afterDragIds = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getLayout("main")).groups[0]?.tabs.map((t) => t.id) ?? [];
    });
    if (afterDragIds[dragIdx] === beforeDragIds[dragIdx]) {
      defects.push("Drag within 50-tab strip did not reorder tab");
    }

    // Split into 3 groups side by side using Alt+Cmd+\ (focus group 1 before second split since group 2 has 1 tab)
    await window.keyboard.press("ControlOrMeta+Alt+\\");
    await expect(window.getByTestId("tab-group")).toHaveCount(2);
    await window.keyboard.press("ControlOrMeta+1");
    await window.keyboard.press("ControlOrMeta+Alt+\\");
    await expect(window.getByTestId("tab-group")).toHaveCount(3);

    // Drag a visible wide document tab from group 0 to group 2 (avoid narrow "All" tab whose center hits close button)
    await window.keyboard.press("ControlOrMeta+1");
    await motionSettled(window);
    const group0Tab = window
      .getByTestId("tab-group")
      .nth(0)
      .getByTestId("tab-list")
      .getByTestId("document-tab")
      .first();
    await group0Tab.scrollIntoViewIfNeeded();
    const group2Strip = window.getByTestId("tab-group").nth(2).getByTestId("tab-list");
    const g2Box = await group2Strip.boundingBox();
    expect(g2Box).not.toBeNull();
    if (!g2Box) throw new Error("Group 2 tab strip bounding box missing");
    await dragTabTo(window, group0Tab, {
      x: g2Box.x + g2Box.width - 8,
      y: g2Box.y + g2Box.height / 2,
    });
    await expect(group2Strip.getByRole("tab")).toHaveCount(2);

    // Move divider between groups and assert group widths actually changed
    const divider = window.getByTestId("group-divider").first();
    await expect(divider).toBeVisible();
    const widthsBeforeDivider = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getLayout("main")).groups.map((g) => g.width);
    });
    await dragBy(window, divider, 80);
    const widthsAfterDivider = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getLayout("main")).groups.map((g) => g.width);
    });
    expect(Math.abs((widthsAfterDivider[0] ?? 0) - (widthsBeforeDivider[0] ?? 0))).toBeGreaterThan(
      0.01,
    );

    // Capture stills at 900, 1100, 1600 px in EN & zh-CN, light & dark
    for (const width of [900, 1100, 1600] as const) {
      await captureStill(app, window, stills, {
        id: `w1-tabs-3groups-en-light-${width}`,
        caseId: "W1a-W1c",
        screen: "Tabs (50 tabs, 3 groups)",
        state: "stress",
        width,
        height: 820,
        language: "en",
        theme: "light",
        notes: `50 mixed tabs across 3 groups at ${width}px, EN light`,
      });
      const overflow = await checkNoHorizontalOverflow(window, ['[data-testid="tab-group"]']);
      if (overflow.length > 0)
        defects.push(`W1 ${width}px EN light overflow: ${overflow.join("; ")}`);
    }
    await setTheme(window, "dark");
    await captureStill(app, window, stills, {
      id: "w1-tabs-3groups-en-dark-1600",
      caseId: "W1a-W1c",
      screen: "Tabs (50 tabs, 3 groups)",
      state: "stress",
      width: 1600,
      height: 820,
      language: "en",
      theme: "dark",
      notes: "50 mixed tabs across 3 groups at 1600px, EN dark",
    });
    await setLanguage(window, "zh-CN");
    await setTheme(window, "light");
    await captureStill(app, window, stills, {
      id: "w1-tabs-3groups-zh-light-1100",
      caseId: "W1a-W1c",
      screen: "Tabs (50 tabs, 3 groups)",
      state: "stress",
      width: 1100,
      height: 820,
      language: "zh-CN",
      theme: "light",
      notes: "50 mixed tabs across 3 groups at 1100px, zh-CN light",
    });
    await setLanguage(window, "en");

    // Record exact layout before restart
    const layoutBefore = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return bridge.getLayout("main");
    });
    memoryMb = await totalAppMemoryMb(app);
    await app.close();
    app = null;

    // Restart and verify full layout restoration (every tab, group, size, active tab)
    const restarted = await launchApp(dataDir);
    app = restarted.app;
    await setWindowSize(app, restarted.window, 1600, 900);
    await expect(restarted.window.getByTestId("tab-group")).toHaveCount(layoutBefore.groups.length);
    const layoutAfter = await restarted.window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return bridge.getLayout("main");
    });
    expect(layoutAfter.groups.length).toBe(layoutBefore.groups.length);
    expect(layoutAfter.focusedGroupId).toBe(layoutBefore.focusedGroupId);
    for (let g = 0; g < layoutBefore.groups.length; g++) {
      const beforeGroup = layoutBefore.groups[g];
      const afterGroup = layoutAfter.groups[g];
      expect(beforeGroup).toBeDefined();
      expect(afterGroup).toBeDefined();
      if (!beforeGroup || !afterGroup) continue;
      // Compare exact ordered tab ids and which item each tab holds across every group.
      expect(afterGroup.tabs.map((t) => ({ id: t.id, item: t.item }))).toEqual(
        beforeGroup.tabs.map((t) => ({ id: t.id, item: t.item })),
      );
      expect(afterGroup.activeTabId).toBe(beforeGroup.activeTabId);
      expect(Math.abs(afterGroup.width - beforeGroup.width)).toBeLessThan(0.02);
    }

    // Delete a Note whose tab is open + unlink a Document's file on disk
    await (await coreOf(restarted.window)).evaluate(async (api, id) => {
      await api.deleteMind(id);
    }, meetingId);
    // The deleted Note's tab should close cleanly rather than crashing.
    await expect
      .poll(async () => {
        const l = await restarted.window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return bridge.getLayout("main");
        });
        return l.groups
          .flatMap((g) => g.tabs)
          .some((t) => t.item.kind === "mind" && t.item.mindId === meetingId);
      })
      .toBe(false);

    // Delete the underlying file of the first document and focus its tab
    const pageErrors: string[] = [];
    restarted.window.on("pageerror", (err) => pageErrors.push(err.message));
    const firstFile = filePaths[0];
    const firstDoc = docs[0];
    if (!firstFile || !firstDoc) {
      throw new Error("Expected seeded firstFile and firstDoc to exist before missing-file check");
    }
    await unlink(firstFile);
    await restarted.window.evaluate(async (documentId) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.changeLayout("main", {
        type: "open",
        item: { kind: "document", documentId },
        where: { in: "place" },
      });
    }, firstDoc.id);
    await restarted.window.waitForTimeout(300);
    // App must remain responsive and throw zero uncaught page errors
    await expect(restarted.window.getByTestId("sidebar")).toBeVisible();
    expect(pageErrors).toEqual([]);
    expect(tabMenuMotion.layoutProps).toEqual([]);
    expect(switchMotion.layoutProps).toEqual([]);
    expect(defects, defects.join("\n")).toEqual([]);

    metrics.push({
      id: "W1a-W1c",
      name: "Tabs & groups (50 mixed tabs, 3 groups, drags, restore, deleted/missing)",
      status: defects.length > 0 ? "defect" : "pass",
      elapsedMs: Date.now() - t0,
      memoryMb,
      summary: `50 tabs across 3 groups restored identically; switch maxDelta=${switchMotion.maxDeltaMs}ms, dropped=${switchMotion.droppedFrames}`,
      defects,
    });
  } finally {
    await savePart("01-w1-tabs", { stills, metrics, motions });
    await app?.close();
    await removeWorktreeTempDir(dataDir);
    await removeWorktreeTempDir(filesDir);
  }
});

// ============================================================================
// W2a & W3a: Home (empty & full with Coming Up) + Sidebar (40 Folders, 60 Conversations, resize, keyboard)
// ============================================================================
test("W2a & W3a: Home empty/full with Coming Up + Sidebar 40 Folders, 60 Conversations, hide/show, resize & keyboard reach", async () => {
  const t0 = Date.now();
  const stills: StillRecord[] = [];
  const metrics: CaseMetric[] = [];
  const motions: MotionRecord[] = [];
  const defects: string[] = [];
  const dataDirEmpty = await createWorktreeTempDir("w3-empty");
  const dataDirFull = await createWorktreeTempDir("w2-w3-full");
  let app: ElectronApplication | null = null;
  let memoryMb = 0;

  const calendarNow = new Date();
  const minutesFromNow = (m: number) => new Date(calendarNow.getTime() + m * 60_000).toISOString();
  const fakeCal = await createFakeCalendars({
    google: {
      email: "alex@example.com",
      name: "Alex Chen",
      calendars: [
        {
          id: "work",
          name: "Work",
          primary: true,
          events: [
            {
              id: "m1",
              title: "Quarterly Portfolio Review & Risk Assessment Sync with External Partners",
              start: minutesFromNow(15),
              end: minutesFromNow(60),
              joinUrl: "https://meet.google.com/abc-defg-hij",
              attendees: [
                { email: "alex@example.com", name: "Alex Chen", response: "accepted" },
                { email: "priya@example.com", name: "Priya Raman", response: "accepted" },
                { email: "wei@example.com", name: "张伟" },
                { email: "dana@example.com", name: "Dana Kim" },
              ],
            },
          ],
        },
      ],
    },
  });
  const sysCal: SystemCalendarFixture = {
    access: "allowed",
    answer: "allowed",
    calendars: [{ id: "work-mac", title: "Work", source: "iCloud", kind: "caldav" }],
    events: [
      {
        calendarId: "work-mac",
        id: "sys-1",
        externalId: "sys-1@icloud",
        occurrence: null,
        title: "城市气候韧性项目周例会 — 2026 Q2 进度汇报",
        start: minutesFromNow(45),
        end: minutesFromNow(90),
        allDay: false,
        status: "confirmed",
        attendees: [],
        organizer: null,
        url: null,
        location: null,
        notes: null,
      },
    ],
  };

  try {
    // --- Part A: Empty Home stills (1100 & 1600, EN & zh-CN, light & dark) ---
    const emptyLaunched = await launchApp(dataDirEmpty);
    app = emptyLaunched.app;
    await dismissChatSetup(emptyLaunched.window);
    await emptyLaunched.window.getByTestId("sidebar-home").click();
    await expect(emptyLaunched.window.getByTestId("home")).toBeVisible();
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(emptyLaunched.window, language);
      for (const theme of ["light", "dark"] as const) {
        await setTheme(emptyLaunched.window, theme);
        for (const width of [1100, 1600] as const) {
          await captureStill(app, emptyLaunched.window, stills, {
            id: `w3-home-empty-${language}-${theme}-${width}`,
            caseId: "W3a",
            screen: "Home (empty)",
            state: "empty",
            width,
            height: 780,
            language,
            theme,
            notes: `Empty profile Home at ${width}px, ${language} ${theme}`,
          });
          const ov = await checkNoHorizontalOverflow(emptyLaunched.window, [
            '[data-testid="sidebar"]',
            '[data-testid="home"]',
          ]);
          if (ov.length > 0)
            defects.push(`Empty Home ${width} ${language} ${theme}: ${ov.join("; ")}`);
        }
      }
    }
    await app.close();
    app = null;

    // --- Part B: Full Home + Heavy Sidebar (40 long Folders, 60 Conversations) ---
    await seedDatabase(dataDirFull, {
      folderCount: 40,
      noteCount: 15,
      documentCount: 40,
      conversationCount: 60,
      longNames: true,
    });
    const full = await launchApp(dataDirFull, {
      calendars: fakeCal.origin,
      systemCalendar: sysCal,
    });
    app = full.app;
    const { window } = full;
    await interceptOpenExternal(app);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1600, 900);

    // Connect Mac system calendar in Settings › Meetings so Coming Up displays real upcoming meetings
    const meetingsPage = await openSettings(window, "meetings");
    const macRow = meetingsPage.locator('[data-testid="calendar-connect-row"][data-service="mac"]');
    await expect(macRow).toBeVisible();
    await macRow.getByTestId("calendar-connect").click();
    await expect(meetingsPage.getByTestId("calendar-account")).toBeVisible({ timeout: 10_000 });
    await closeSettings(window);

    // Ensure Home is visible and Coming Up shows upcoming meetings from the Mac calendar
    await window.getByTestId("sidebar-home").click();
    await expect(window.getByTestId("home")).toBeVisible();
    await expect(window.getByTestId("home-coming-up")).toContainText("城市气候韧性项目周例会", {
      timeout: 10_000,
    });

    // Capture full Home + 40 Folders + 60 Conversations stills
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const theme of ["light", "dark"] as const) {
        await setTheme(window, theme);
        for (const width of [1100, 1600] as const) {
          await captureStill(app, window, stills, {
            id: `w2-w3-home-sidebar-full-${language}-${theme}-${width}`,
            caseId: "W2a/W3a",
            screen: "Home + Heavy Sidebar (40 Folders, 60 Conversations)",
            state: "full",
            width,
            height: 820,
            language,
            theme,
            notes: `Full Home & Sidebar at ${width}px, ${language} ${theme}`,
          });
          const ov = await checkNoHorizontalOverflow(window, [
            '[data-testid="sidebar"]',
            '[data-testid="home"]',
          ]);
          if (ov.length > 0)
            defects.push(`Full Home/Sidebar ${width} ${language} ${theme}: ${ov.join("; ")}`);
        }
      }
    }
    await setLanguage(window, "en");
    await setTheme(window, "light");
    await setWindowSize(app, window, 1400, 860);

    // Test every link on Home: "See all" recent, click a Recent Note, return Home, click a Folder card
    const seeAllBtn = window.getByTestId("home-recent-all");
    await expect(seeAllBtn).toBeVisible();
    await seeAllBtn.click();
    expect(await window.getByTestId("home-recent-row").count()).toBeGreaterThan(6);
    await seeAllBtn.click();
    await window.getByTestId("home-recent-row").first().locator("button").first().click();
    await expect(window.getByTestId("mind-editor")).toBeVisible();
    await window.getByTestId("sidebar-home").click();
    await expect(window.getByTestId("home")).toBeVisible();

    const folderCards = window.locator(
      '[data-testid="home-folder-card"], [data-testid="folder-card"]',
    );
    await expect(folderCards.first()).toBeVisible();
    await folderCards.first().click();
    await expect(window.getByTestId("all-page")).toBeVisible();
    await window.getByTestId("sidebar-home").click();

    // Verify Coming up "Take notes" link opens a real Meeting Note bound to the calendar event
    const takeNotes = window.getByTestId("home-coming-up").getByTestId("home-take-notes").first();
    await expect(takeNotes).toBeVisible();
    await takeNotes.click();
    await expect(window.locator('[data-testid="event-bar"]:visible')).toBeVisible();
    await expect(window.locator('[data-testid="mind-tab"][aria-selected="true"]')).toContainText(
      "城市气候韧性项目周例会",
    );
    await window.getByTestId("sidebar-home").click();
    await expect(window.getByTestId("home")).toBeVisible();

    // Sidebar hide/show motion probe under 40 folders + 60 conversations stress (median of 3 runs)
    const sidebarMotion = await measureMotionMedian(
      window,
      "sidebar-hide-show-stress",
      "stress",
      async () => {
        await window.keyboard.press("ControlOrMeta+\\");
        await expect(window.getByTestId("sidebar-panel")).toHaveAttribute("data-hidden", "true");
        await window.keyboard.press("ControlOrMeta+\\");
        await expect(window.getByTestId("sidebar-panel")).not.toHaveAttribute(
          "data-hidden",
          "true",
        );
      },
      500,
    );
    motions.push(sidebarMotion);
    if (sidebarMotion.layoutProps.length > 0) {
      defects.push(
        `Sidebar hide/show animated layout props: ${sidebarMotion.layoutProps.join(",")}`,
      );
    }

    // Sidebar resize width
    await setSidebarWidth(window, 310);
    const widthAfter = (await window.getByTestId("sidebar").boundingBox())?.width ?? 0;
    expect(Math.abs(widthAfter - 310)).toBeLessThanOrEqual(4);

    // Verify 40 Folders rendered
    const folderRows = await window.getByTestId("sidebar-folder").count();
    expect(folderRows).toBe(40);

    // Keyboard reach test: start at sidebar-home, press End, assert BOTH scroll AND focused row = 60th conversation (index 59)!
    const homeRow = window.locator('[data-testid="sidebar-rows"] [data-tree-row]').first();
    await homeRow.focus();
    await window.keyboard.press("End");
    const endInfo = await window.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      const scroller = document.querySelector('[data-testid="sidebar-conversations-scroller"]');
      return {
        testId: active?.dataset.testid ?? null,
        conversationIndex: active?.dataset.conversationIndex ?? null,
        text: active?.textContent?.trim() ?? "",
        scrollTop: scroller?.scrollTop ?? 0,
        scrollHeight: scroller?.scrollHeight ?? 0,
        clientHeight: scroller?.clientHeight ?? 0,
      };
    });
    expect(endInfo.testId).toBe("sidebar-conversation-open");
    expect(endInfo.conversationIndex).toBe("59");
    expect(endInfo.text.length).toBeGreaterThan(0);
    expect(endInfo.scrollTop + endInfo.clientHeight).toBeGreaterThanOrEqual(
      endInfo.scrollHeight - 40,
    );

    // Also test ArrowDown stepping through all 40 folders + 60 conversations
    await homeRow.focus();
    const visitedTexts = new Set<string>();
    for (let step = 0; step < 115; step++) {
      const txt = await window.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
      visitedTexts.add(txt);
      await window.keyboard.press("ArrowDown");
    }
    if (visitedTexts.size < 104) {
      defects.push(
        `Sidebar ArrowDown only reached ${visitedTexts.size} unique rows out of 104 (Home+Search+All+40 Folders+New Folder+60 Conversations)`,
      );
    }

    // Regression check: scrolled halfway down conversations, ArrowDown from New Folder must land on index 0 (not mid-list)
    const scrollerScrolled = await window.evaluate(() => {
      const scroller = document.querySelector('[data-testid="sidebar-conversations-scroller"]');
      if (!scroller) return false;
      scroller.scrollTop = 700;
      return true;
    });
    expect(scrollerScrolled, "sidebar-conversations-scroller must exist").toBe(true);
    await window.waitForTimeout(100);
    await window.getByTestId("sidebar-folder-new").focus();
    await window.keyboard.press("ArrowDown");
    const landedIndex = await window.evaluate(
      () => (document.activeElement as HTMLElement | null)?.dataset.conversationIndex ?? null,
    );
    expect(landedIndex).toBe("0");
    expect(sidebarMotion.layoutProps).toEqual([]);
    expect(defects, defects.join("\n")).toEqual([]);
    memoryMb = await totalAppMemoryMb(app);
    metrics.push({
      id: "W2a/W3a",
      name: "Home (empty & full) + Sidebar (40 Folders, 60 Conversations, resize, keyboard)",
      status: defects.length > 0 ? "defect" : "pass",
      elapsedMs: Date.now() - t0,
      memoryMb,
      summary: `40 folders, 60 conversations; visited=${visitedTexts.size}/104 rows via ArrowDown; sidebar hide/show maxDelta=${sidebarMotion.maxDeltaMs}ms`,
      defects,
    });
  } finally {
    await savePart("02-w2-w3-home-sidebar", { stills, metrics, motions });
    await app?.close();
    await fakeCal.close();
    await removeWorktreeTempDir(dataDirEmpty);
    await removeWorktreeTempDir(dataDirFull);
  }
});

// ============================================================================
// W4a: Search and ⌘K palette on a 2,000-item Library
// ============================================================================
test("W4a: Search and ⌘K palette on 2,000-item Library (EN, zh-CN, commands, jumps, no-result, 200-char query)", async () => {
  const t0 = Date.now();
  const stills: StillRecord[] = [];
  const metrics: CaseMetric[] = [];
  const motions: MotionRecord[] = [];
  const defects: string[] = [];
  const dataDir = await createWorktreeTempDir("w4-2000");
  let app: ElectronApplication | null = null;
  let memoryMb = 0;

  try {
    await seedDatabase(dataDir, {
      folderCount: 20,
      noteCount: 300,
      documentCount: 1700,
      longNames: true,
    });

    const launched = await launchApp(dataDir);
    app = launched.app;
    const { window } = launched;
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1600, 900);

    // Measure ⌘K open & close motion on 2,000-item Library (median of 3 runs)
    const paletteMotion = await measureMotionMedian(
      window,
      "palette-open-close-2000",
      "stress",
      async () => {
        await window.keyboard.press("ControlOrMeta+k");
        await expect(window.getByTestId("palette")).toBeVisible();
        await window.keyboard.press("Escape");
        await expect(window.getByTestId("palette")).toBeHidden();
      },
    );
    motions.push(paletteMotion);
    if (paletteMotion.layoutProps.length > 0) {
      defects.push(`Palette animated layout props: ${paletteMotion.layoutProps.join(",")}`);
    }

    // Open ⌘K and measure typing speed + first result time (EN)
    await window.keyboard.press("ControlOrMeta+k");
    const input = window.getByTestId("palette-search");
    await expect(input).toBeFocused();
    const queryLatenciesMs: Record<string, number> = {};
    await input.type("ALPHA-1500", { delay: 10 });
    const enLastKeyAt = Date.now();
    await expect(
      window.getByTestId("palette").getByRole("option", { name: /Document_1500/ }),
    ).toBeVisible({ timeout: 5_000 });
    const enFirstResultMs = Date.now() - enLastKeyAt;
    queryLatenciesMs["ALPHA-1500 (en)"] = enFirstResultMs;

    await captureStill(app, window, stills, {
      id: "w4-palette-en-light-1600",
      caseId: "W4a",
      screen: "⌘K Palette (2,000-item Library)",
      state: "results-en",
      width: 1600,
      height: 820,
      language: "en",
      theme: "light",
      notes: `EN query ALPHA-1500 on 2,000 items (${enFirstResultMs}ms from last key)`,
    });

    // Chinese query: sample every frame after the input event fires — stale ALPHA-1500 row must leave in < 80ms!
    const staleProbeAttached = await window.evaluate(() => {
      const palette = document.querySelector('[data-testid="palette"]');
      const searchInput = document.querySelector('[data-testid="palette-search"]');
      if (!palette || !searchInput) return false;
      const g = globalThis as unknown as {
        __staleProbe?: {
          inputChangedAt: number | null;
          lastSeenAt: number | null;
          running: boolean;
        };
      };
      const state = {
        inputChangedAt: null as number | null,
        lastSeenAt: null as number | null,
        running: true,
      };
      g.__staleProbe = state;
      const onInput = () => {
        if (state.inputChangedAt === null) {
          state.inputChangedAt = performance.now();
        }
      };
      searchInput.addEventListener("input", onInput, { once: true });
      const tick = () => {
        if (!state.running) return;
        if (state.inputChangedAt !== null) {
          const txt = palette.textContent ?? "";
          if (txt.includes("Document_1500_Coastal_Hydrology_Dataset.pptx")) {
            state.lastSeenAt = performance.now();
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return true;
    });
    expect(staleProbeAttached, "palette must exist before stale-hit probe").toBe(true);
    await input.fill("长三角绿色能源");
    const zhLastKeyAt = Date.now();
    // Immediate zero-retry check right after fill: stale hit must already be gone.
    const immediateAfterFill = await window.getByTestId("palette").innerText();
    expect(immediateAfterFill).not.toContain("Document_1500_Coastal_Hydrology_Dataset.pptx");
    await expect(window.getByTestId("palette").getByRole("option").first()).toBeVisible({
      timeout: 5_000,
    });
    const zhFirstResultMs = Date.now() - zhLastKeyAt;
    queryLatenciesMs["长三角绿色能源 (zh-CN)"] = zhFirstResultMs;
    const staleDurationMs = await window.evaluate(() => {
      const g = globalThis as unknown as {
        __staleProbe?: {
          inputChangedAt: number | null;
          lastSeenAt: number | null;
          running: boolean;
        };
      };
      const probe = g.__staleProbe;
      if (!probe || probe.inputChangedAt === null) return -1;
      probe.running = false;
      return probe.lastSeenAt === null ? 0 : Math.round(probe.lastSeenAt - probe.inputChangedAt);
    });
    expect(staleDurationMs).toBeGreaterThanOrEqual(0);
    expect(staleDurationMs).toBeLessThan(80);

    // Front-trimming a multi-word query ("coastal hydrology" -> "hydrology") must NOT drop the Passage group.
    await input.fill("coastal hydrology");
    const coastalLastKeyAt = Date.now();
    const docTextGroup = window.locator('[data-testid="palette-group"][data-group="documentText"]');
    await expect(docTextGroup).toBeVisible({ timeout: 5_000 });
    queryLatenciesMs["coastal hydrology (en)"] = Date.now() - coastalLastKeyAt;
    const frontTrimAttached = await window.evaluate(() => {
      const results = document.querySelector('[data-testid="palette-results"]');
      if (!results) return false;
      const g = globalThis as unknown as {
        __frontTrimProbe?: { dropped: boolean; observer: MutationObserver };
      };
      const state = {
        dropped: false,
        observer: new MutationObserver(() => {
          if (!document.querySelector('[data-testid="palette-group"][data-group="documentText"]')) {
            state.dropped = true;
          }
        }),
      };
      state.observer.observe(results, { childList: true, subtree: true });
      g.__frontTrimProbe = state;
      return true;
    });
    expect(frontTrimAttached, "palette-results must exist before front-trim probe").toBe(true);
    await input.fill("hydrology");
    await window.waitForTimeout(300);
    const frontTrimDropped = await window.evaluate(() => {
      const g = globalThis as unknown as {
        __frontTrimProbe?: { dropped: boolean; observer: MutationObserver };
      };
      g.__frontTrimProbe?.observer.disconnect();
      return g.__frontTrimProbe?.dropped ?? true;
    });
    expect(frontTrimDropped).toBe(false);
    await expect(docTextGroup).toBeVisible();

    // Refining ALPHA-15 -> 0 -> immediate Enter must NOT open a stale Document from ALPHA-15 while ALPHA-150 loads!
    await input.fill("ALPHA-15");
    const alpha15LastKeyAt = Date.now();
    await expect(docTextGroup.getByRole("option").first()).toBeVisible({ timeout: 5_000 });
    queryLatenciesMs["ALPHA-15 (en)"] = Date.now() - alpha15LastKeyAt;
    const tabsBeforeRefine = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getLayout("main")).groups.flatMap((g) => g.tabs.map((t) => t.item));
    });
    await input.type("0", { delay: 0 });
    const alpha150LastKeyAt = Date.now();
    await window.keyboard.press("Enter");
    // Palette stays open and no stale Document outside ALPHA-150 opened.
    await expect(window.getByTestId("palette")).toBeVisible();
    const tabsAfterImmediateEnter = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getLayout("main")).groups.flatMap((g) => g.tabs.map((t) => t.item));
    });
    expect(tabsAfterImmediateEnter).toEqual(tabsBeforeRefine);
    // Once ALPHA-150 results settle, Enter opens a real ALPHA-150 Document in the focused group!
    const alpha150Option = docTextGroup.locator('[role="option"][aria-selected="true"]');
    await expect(alpha150Option).toBeVisible({ timeout: 5_000 });
    await expect(alpha150Option).toContainText(/ALPHA-150/);
    queryLatenciesMs["ALPHA-150 refine (en)"] = Date.now() - alpha150LastKeyAt;
    const alpha150OptionTexts = await docTextGroup.getByRole("option").allInnerTexts();
    expect(alpha150OptionTexts.length).toBeGreaterThan(0);
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("palette")).toBeHidden();
    await expect
      .poll(
        async () => {
          return window.evaluate(async (optionTexts) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const layout = await bridge.getLayout("main");
            const focusedGroup =
              layout.groups.find((g) => g.id === layout.focusedGroupId) ?? layout.groups[0];
            const activeTab = focusedGroup?.tabs.find((t) => t.id === focusedGroup.activeTabId);
            const item = activeTab?.item;
            if (item?.kind !== "document") return null;
            const docs = await bridge.listDocuments();
            const opened = docs.find((d) => d.id === item.documentId);
            if (!opened) return null;
            const matchesAlpha150 = optionTexts.some((text) => text.includes(opened.name));
            return matchesAlpha150 ? opened.name : null;
          }, alpha150OptionTexts);
        },
        { timeout: 5_000 },
      )
      .toMatch(/Document_(?:0150|150\d)/);
    // Reopen palette for remaining checks & stills
    await window.keyboard.press("ControlOrMeta+k");
    await expect(input).toBeFocused();
    await input.fill("长三角绿色能源");
    const zhReopenLastKeyAt = Date.now();
    await expect(window.getByTestId("palette").getByRole("option").first()).toBeVisible({
      timeout: 5_000,
    });
    queryLatenciesMs["长三角绿色能源 reopen (zh-CN)"] = Date.now() - zhReopenLastKeyAt;

    await setLanguage(window, "zh-CN");
    await captureStill(app, window, stills, {
      id: "w4-palette-zh-light-1100",
      caseId: "W4a",
      screen: "⌘K Palette (2,000-item Library)",
      state: "results-zh",
      width: 1100,
      height: 820,
      language: "zh-CN",
      theme: "light",
      notes: `zh-CN query 长三角绿色能源 on 2,000 items (${zhFirstResultMs}ms from last key)`,
    });
    await setLanguage(window, "en");

    // No-result query
    await input.fill("zzzz-absolutely-no-matching-item-9999");
    const noResultLastKeyAt = Date.now();
    await expect(window.getByTestId("palette")).toContainText("No matches");
    queryLatenciesMs["no-result (en)"] = Date.now() - noResultLastKeyAt;
    await captureStill(app, window, stills, {
      id: "w4-palette-no-result-1100",
      caseId: "W4a",
      screen: "⌘K Palette (no result)",
      state: "empty",
      width: 1100,
      height: 820,
      language: "en",
      theme: "light",
      notes: "No-result state on 2,000-item Library",
    });

    // 200-character query
    const longQuery = "a".repeat(200);
    await input.fill(longQuery);
    await window.waitForTimeout(300);
    const ovLong = await checkNoHorizontalOverflow(window, ['[data-testid="palette"]']);
    expect(ovLong, `⌘K 200-char query overflow: ${ovLong.join("; ")}`).toEqual([]);
    await setTheme(window, "dark");
    await captureStill(app, window, stills, {
      id: "w4-palette-200char-dark-1100",
      caseId: "W4a",
      screen: "⌘K Palette (200-char query)",
      state: "long-query",
      width: 1100,
      height: 820,
      language: "en",
      theme: "dark",
      notes: "200-character query in dark theme at 1100px",
    });
    await setTheme(window, "light");

    // Commands (`>`) & jump to a Setting
    await input.fill(">Settings");
    const settingsOpt = window
      .getByTestId("palette")
      .getByRole("option")
      .filter({ hasText: /Settings/i })
      .first();
    await expect(settingsOpt).toBeVisible();
    await settingsOpt.click();
    await expect(window.getByTestId("settings")).toBeVisible();
    await closeSettings(window);

    // Jump to a Folder via ⌘K
    await window.keyboard.press("ControlOrMeta+k");
    await window.getByTestId("palette-search").fill("Folder 01");
    const folderLastKeyAt = Date.now();
    const folderOpt = window
      .getByTestId("palette")
      .getByRole("option")
      .filter({ hasText: /Folder 01/ })
      .first();
    await expect(folderOpt).toBeVisible();
    queryLatenciesMs["Folder 01 jump (en)"] = Date.now() - folderLastKeyAt;
    await folderOpt.click();
    await expect(window.getByTestId("all-page")).toBeVisible();

    // Jump to a Note via ⌘K
    await window.keyboard.press("ControlOrMeta+k");
    await window.getByTestId("palette-search").fill("Note 001");
    const noteLastKeyAt = Date.now();
    const noteOpt = window
      .getByTestId("palette")
      .getByRole("option")
      .filter({ hasText: /Note 001/ })
      .first();
    await expect(noteOpt).toBeVisible();
    queryLatenciesMs["Note 001 jump (en)"] = Date.now() - noteLastKeyAt;
    await noteOpt.click();
    await expect(window.getByTestId("mind-editor")).toBeVisible();

    expect(paletteMotion.layoutProps).toEqual([]);
    expect(defects, defects.join("\n")).toEqual([]);
    memoryMb = await totalAppMemoryMb(app);
    recordQueryLatencySummary("Palette query latency (stress:window W4a)", queryLatenciesMs);
    metrics.push({
      id: "W4a",
      name: "Search & ⌘K palette (2,000-item Library)",
      status: defects.length > 0 ? "defect" : "pass",
      elapsedMs: Date.now() - t0,
      memoryMb,
      summary: `EN ${enFirstResultMs}ms, zh-CN ${zhFirstResultMs}ms, no-result ${queryLatenciesMs["no-result (en)"]}ms (from last key); 200-char, commands & jumps verified`,
      defects,
      queryLatenciesMs,
    });
  } finally {
    await savePart("03-w4-palette", { stills, metrics, motions });
    await app?.close();
    await removeWorktreeTempDir(dataDir);
  }
});

// ============================================================================
// W5a, W5b, W6a: Settings every page + Copy audit + Privacy network proof + Connecting an AI
// ============================================================================
test("W5a-W5b & W6a: Settings every page, persistence, copy dump, Privacy network proof, and Connecting an AI (6 programs & all states)", async () => {
  const t0 = Date.now();
  const stills: StillRecord[] = [];
  const metrics: CaseMetric[] = [];
  const motions: MotionRecord[] = [];
  const defects: string[] = [];
  const dataDir = await createWorktreeTempDir("w5-settings");
  const spyDir = await createWorktreeTempDir("w5-spy");
  const aiDataDir = await createWorktreeTempDir("w6-ai");
  const home = await realpath(await createWorktreeTempDir("w6-home"));
  const appsDir = await realpath(await createWorktreeTempDir("w6-apps"));
  const emptyAppsDir = await realpath(await createWorktreeTempDir("w6-empty-apps"));
  const modeFile = join(home, "own-ai-mode");
  const netLogPath = join(spyDir, "net.jsonl");
  const updateConfigPath = join(spyDir, "app-update.yml");
  const sources = await startSourceServices();
  const usageHits: string[] = [];
  const usageServer = createServer((req, res) => {
    usageHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"status":1}');
  });
  await new Promise<void>((r) => usageServer.listen(0, "127.0.0.1", r));
  const usageOrigin = `http://127.0.0.1:${(usageServer.address() as AddressInfo).port}`;

  const sentryEvents: string[] = [];
  const sentryServer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const text = (req.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body).toString();
    const lines = text.split("\n");
    for (let i = 1; i + 1 < lines.length; i += 2) {
      if (JSON.parse(lines[i] ?? "{}").type === "event") sentryEvents.push(lines[i + 1] ?? "");
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((r) => sentryServer.listen(0, "127.0.0.1", r));
  const sentryPort = (sentryServer.address() as AddressInfo).port;
  const sentryOrigin = `http://127.0.0.1:${sentryPort}`;
  const sentryDsn = `http://public@127.0.0.1:${sentryPort}/1`;

  const updateHits: string[] = [];
  const updateServer = createServer((req, res) => {
    updateHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "text/yaml" });
    res.end(
      "version: 0.0.1\nfiles: []\npath: dummy\nsha512: AAAA\nreleaseDate: '2026-01-01T00:00:00.000Z'\n",
    );
  });
  await new Promise<void>((r) => updateServer.listen(0, "127.0.0.1", r));
  const updateOrigin = `http://127.0.0.1:${(updateServer.address() as AddressInfo).port}`;
  await writeFile(updateConfigPath, `provider: generic\nurl: ${updateOrigin}\n`, "utf8");

  const ollamaServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"models":[]}');
  });
  await new Promise<void>((r) => ollamaServer.listen(0, "127.0.0.1", r));
  const ollamaOrigin = `http://127.0.0.1:${(ollamaServer.address() as AddressInfo).port}`;

  const allowedOrigins = new Set([
    new URL(sources.url).origin,
    new URL(usageOrigin).origin,
    new URL(sentryOrigin).origin,
    new URL(updateOrigin).origin,
    new URL(ollamaOrigin).origin,
  ]);
  interface NetLogEntry {
    at: number;
    via: string;
    method: string;
    url: string;
  }
  const readNetLog = async (): Promise<NetLogEntry[]> => {
    if (!existsSync(netLogPath)) return [];
    const raw = (await readFile(netLogPath, "utf8")).trim();
    if (!raw) return [];
    const entries = raw
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as NetLogEntry);
    const disallowed = entries.filter((e) => !allowedOrigins.has(new URL(e.url).origin));
    expect(
      disallowed,
      `Unexpected outbound request(s) outside fake servers: ${JSON.stringify(disallowed)}`,
    ).toEqual([]);
    return entries;
  };
  const readExternalNetLog = async (): Promise<NetLogEntry[]> =>
    (await readNetLog()).filter((e) => new URL(e.url).origin !== ollamaOrigin);
  const spyArgs = ["-r", resolve(__dirname, "networkSpy.cjs")];
  const spyEnv = {
    INCARNAMIND_TEST_NET_LOG: netLogPath,
    INCARNAMIND_TEST_UPDATE_CONFIG: updateConfigPath,
    INCARNAMIND_TEST_UPDATE_URL: updateOrigin,
    INCARNAMIND_TEST_APP_ROOT: resolve(__dirname, "../.."),
  };

  let app: ElectronApplication | null = null;
  let memoryMb = 0;

  try {
    // --- W5a & W5b: Settings every page + Copy assertions + Full Privacy network proof ---
    // Switch 1 ON (automatic update checks, on by default): launch with INCARNAMIND_TEST_HOOKS=0 so
    // the real production startup auto-update path runs and hits our fake update server.
    const updOnLaunch = await launchApp(dataDir, {
      sources: sources.url,
      usageData: { host: usageOrigin },
      sentryDsn,
      ollama: ollamaOrigin,
      fakeChat: true,
      switches: spyArgs,
      extraEnv: { ...spyEnv, INCARNAMIND_TEST_HOOKS: "0" },
    });
    app = updOnLaunch.app;
    await expect.poll(() => updateHits.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    const startupLog = await readExternalNetLog();
    expect(startupLog.some((e) => new URL(e.url).origin === updateOrigin)).toBe(true);
    await app.close();
    app = null;

    // Now launch with test hooks (for flushUsageData) + full network spy across every other switch
    await writeFile(netLogPath, "", "utf8");
    const launched = await launchApp(dataDir, {
      sources: sources.url,
      usageData: { host: usageOrigin },
      sentryDsn,
      ollama: ollamaOrigin,
      fakeChat: true,
      switches: spyArgs,
      extraEnv: spyEnv,
    });
    app = launched.app;
    const { window } = launched;
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1600, 900);

    // Enable a local model & add one Connector so all 6 Settings pages are offered in Settings nav.
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.saveChatProvider({ kind: "ollama", modelId: "test-model" });
      await bridge.addConnector({ name: "Demo Connector", command: "echo", args: ["ok"] });
    });

    const settingsCopy: Record<"en" | "zh-CN", Record<string, string[]>> = { en: {}, "zh-CN": {} };
    const pages = ["general", "ai", "meetings", "connectors", "skills", "privacy"] as const;
    const rawKeyPattern =
      /\b(?:settings|privacy|error|palette|home|all|usageData)\.[a-z][a-zA-Z0-9._-]+/;
    const placeholderPattern = /\{\{[^}]+\}\}/;

    const settings = await openSettings(window, "general");
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const page of pages) {
        const navBtn = settings.getByTestId(`settings-nav-${page}`);
        await expect(navBtn).toBeVisible();
        await showSettingsPage(window, page);
        await motionSettled(window);
        // Extract every visible paragraph/description/sentence once the page's async data loads.
        const readPageLines = () =>
          settings.getByTestId(`settings-page-${page}`).evaluate((root) => {
            const out: string[] = [];
            for (const el of root.querySelectorAll("h2, h3, h4, p, label, legend, li, span")) {
              const htmlEl = el as HTMLElement;
              if (htmlEl.getClientRects().length === 0) continue;
              if (htmlEl.children.length > 0 && htmlEl.tagName !== "P") continue;
              const txt = htmlEl.innerText.replace(/\s+/g, " ").trim();
              if (txt.length >= 2 && !out.includes(txt)) out.push(txt);
            }
            return out;
          });
        let lines: string[] = [];
        await expect
          .poll(
            async () => {
              lines = await readPageLines();
              return lines.length;
            },
            {
              timeout: 5_000,
              message: `Settings › ${page} (${language}) had too few copy lines`,
            },
          )
          .toBeGreaterThanOrEqual(3);
        settingsCopy[language][page] = lines;
        for (const line of lines) {
          expect(
            line,
            `Raw i18n key leaked on Settings › ${page} (${language}): ${line}`,
          ).not.toMatch(rawKeyPattern);
          expect(
            line,
            `Uninterpolated placeholder on Settings › ${page} (${language}): ${line}`,
          ).not.toMatch(placeholderPattern);
        }

        const settingsOverflow = await checkNoHorizontalOverflow(window, [
          '[data-testid="settings"]',
        ]);
        expect(
          settingsOverflow,
          `Settings › ${page} (${language}) dialog overflow: ${settingsOverflow.join("; ")}`,
        ).toEqual([]);
        const fits = await settings
          .getByTestId(`settings-page-${page}`)
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 2);
        if (!fits) defects.push(`Settings › ${page} (${language}) overflows horizontally`);

        if (language === "en") {
          await captureStill(app, window, stills, {
            id: `w5-settings-${page}-en-light-1100`,
            caseId: "W5a",
            screen: `Settings › ${page}`,
            state: "default",
            width: 1100,
            height: 820,
            language: "en",
            theme: "light",
            notes: `Settings › ${page} at 1100px EN light`,
          });
        } else if (page === "general" || page === "ai" || page === "privacy") {
          await captureStill(app, window, stills, {
            id: `w5-settings-${page}-zh-light-1100`,
            caseId: "W5a",
            screen: `Settings › ${page}`,
            state: "default",
            width: 1100,
            height: 820,
            language: "zh-CN",
            theme: "light",
            notes: `Settings › ${page} at 1100px zh-CN light`,
          });
        }
      }
    }
    await mkdir(STRESS_ROOT, { recursive: true });
    await writeFile(
      join(STRESS_ROOT, "settings-copy.json"),
      JSON.stringify(settingsCopy, null, 2),
      "utf8",
    );

    // W5b: Privacy network proof for EVERY switch on the page (ON -> request seen; OFF -> 0 requests anywhere)
    await setLanguage(window, "en");
    await showSettingsPage(window, "privacy");

    // Switch 2 (Usage data): starts OFF -> zero requests anywhere; ON -> request seen; OFF -> zero new requests anywhere
    const usageSwitch = settings.getByTestId("usage-data-switch");
    await expect(usageSwitch).not.toBeChecked();
    const netBeforeUsageOff = (await readExternalNetLog()).length;
    await showSettingsPage(window, "ai");
    await showSettingsPage(window, "privacy");
    await flushUsageData(app);
    expect(usageHits.length).toBe(0);
    expect((await readExternalNetLog()).length).toBe(netBeforeUsageOff);

    await usageSwitch.check();
    await expect(usageSwitch).toBeChecked();
    await showSettingsPage(window, "ai");
    await expect.poll(() => usageHits.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    const logAfterUsageOn = await readExternalNetLog();
    expect(logAfterUsageOn.some((e) => new URL(e.url).origin === usageOrigin)).toBe(true);

    await showSettingsPage(window, "privacy");
    await usageSwitch.uncheck();
    await expect(usageSwitch).not.toBeChecked();
    await flushUsageData(app);
    const usageAfterOff = usageHits.length;
    const netAfterUsageOff = (await readExternalNetLog()).length;
    await showSettingsPage(window, "ai");
    await showSettingsPage(window, "privacy");
    await flushUsageData(app);
    expect(usageHits.length).toBe(usageAfterOff);
    expect((await readExternalNetLog()).length).toBe(netAfterUsageOff);

    // Switch 3 (Crash reports): starts OFF -> zero requests anywhere; ON -> event seen; OFF -> zero new requests anywhere
    const failInMain = (marker: string) =>
      app?.evaluate(({ app: electron }, label) => {
        const file = `${electron.getPath("userData")}/documents/Secret.pdf`;
        void Promise.reject(new Error(`${label}: failed on ${file}`));
      }, marker);
    const crashSwitch = settings.getByTestId("crash-reports-switch");
    await expect(crashSwitch).not.toBeChecked();
    const netBeforeCrashOff = (await readExternalNetLog()).length;
    await failInMain("before-opt-in");
    await window.waitForTimeout(400);
    expect(sentryEvents.length).toBe(0);
    expect((await readExternalNetLog()).length).toBe(netBeforeCrashOff);

    await crashSwitch.check();
    await expect(crashSwitch).toBeChecked();
    await expect
      .poll(
        async () => {
          await failInMain("after-opt-in");
          return sentryEvents.length;
        },
        { timeout: 15_000, intervals: [500] },
      )
      .toBeGreaterThanOrEqual(1);
    const logAfterCrashOn = await readExternalNetLog();
    expect(logAfterCrashOn.some((e) => new URL(e.url).origin === sentryOrigin)).toBe(true);
    expect(sentryEvents.join("\n")).not.toContain("before-opt-in");

    await crashSwitch.uncheck();
    await expect(crashSwitch).not.toBeChecked();
    await window.waitForTimeout(300);
    const sentryAfterOff = sentryEvents.length;
    const netAfterCrashOff = (await readExternalNetLog()).length;
    await failInMain("after-opt-out");
    await window.waitForTimeout(400);
    expect(sentryEvents.length).toBe(sentryAfterOff);
    expect((await readExternalNetLog()).length).toBe(netAfterCrashOff);

    // Switch 4 (Data services — arXiv): allow -> request seen; revoke & deny -> 0 requests anywhere
    await closeSettings(window);
    const searchArxiv = (q: string) =>
      window.evaluate(async (query) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.findSources({ query, providers: ["arxiv"] });
      }, q);
    const firstSearch = searchArxiv("coastal hydrology");
    await pointAndClick(window, window.getByTestId("consent-allow"));
    await firstSearch;
    const hitsAfterAllow = sources.requests.filter((r) => r.path.startsWith("/arxiv")).length;
    expect(hitsAfterAllow).toBeGreaterThanOrEqual(1);
    expect(
      (await readExternalNetLog()).some(
        (e) => new URL(e.url).origin === new URL(sources.url).origin,
      ),
    ).toBe(true);

    const priv = await openPrivacySettings(window);
    const arxivRow = priv.getByTestId("data-service").filter({ hasText: "arXiv" });
    await arxivRow.getByTestId("data-service-revoke").click();
    await closeSettings(window);

    const hitsBeforeDenied = sources.requests.filter((r) => r.path.startsWith("/arxiv")).length;
    const netBeforeDenied = (await readExternalNetLog()).length;
    const deniedSearch = searchArxiv("tidal surge");
    const declineBtn = window.getByTestId("consent-decline");
    await expect(declineBtn).toBeVisible({ timeout: 10_000 });
    await pointAndClick(window, declineBtn);
    await deniedSearch.catch(() => {});
    expect(sources.requests.filter((r) => r.path.startsWith("/arxiv")).length).toBe(
      hitsBeforeDenied,
    );
    expect((await readExternalNetLog()).length).toBe(netBeforeDenied);

    // Multi-setting restart persistence + long author name + update checks OFF network proof
    const settingsBeforeRestart = await openSettings(window, "general");
    const longAuthor =
      "Dr. Alexandra Bartholomew-Kensington-Weatherby III, Senior Research Fellow in Comparative Coastal Policy";
    const authorInput = settingsBeforeRestart.getByTestId("author-name");
    await expect(authorInput).toBeVisible();
    await authorInput.fill(longAuthor);
    await authorInput.blur();
    await setTheme(window, "dark");
    await setLanguage(window, "zh-CN");
    await showSettingsPage(window, "privacy");
    const autoUpdates = settingsBeforeRestart.getByTestId("automatic-update-checks");
    await expect(autoUpdates).toBeChecked();
    await autoUpdates.uncheck();
    await expect(autoUpdates).not.toBeChecked();

    await app.close();
    app = null;

    // Clear net log & update hits, then restart with INCARNAMIND_TEST_HOOKS=0 & ALL privacy switches OFF -> 0 outbound requests anywhere!
    await writeFile(netLogPath, "", "utf8");
    updateHits.length = 0;
    const w5Restart = await launchApp(dataDir, {
      sources: sources.url,
      usageData: { host: usageOrigin },
      sentryDsn,
      ollama: ollamaOrigin,
      fakeChat: true,
      switches: spyArgs,
      extraEnv: { ...spyEnv, INCARNAMIND_TEST_HOOKS: "0" },
    });
    app = w5Restart.app;
    await w5Restart.window.waitForTimeout(1000);
    // Switch 1 OFF (update checks) + usage OFF + crash reports OFF -> literally 0 outbound HTTP requests anywhere!
    expect(updateHits.length).toBe(0);
    expect(await readExternalNetLog()).toEqual([]);

    // Assert every changed setting persisted across restart (language, theme, long author name, all 3 privacy switches)
    await expect(w5Restart.window.locator("html")).toHaveAttribute("data-theme", "dark");
    const persistedLang = await w5Restart.window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getSettings()).language;
    });
    expect(persistedLang).toBe("zh-CN");
    await w5Restart.window.keyboard.press("ControlOrMeta+,");
    const generalReopened = await showSettingsPage(w5Restart.window, "general");
    await expect(generalReopened.getByTestId("author-name")).toHaveValue(longAuthor);
    await showSettingsPage(w5Restart.window, "privacy");
    await expect(generalReopened.getByTestId("automatic-update-checks")).not.toBeChecked();
    await expect(generalReopened.getByTestId("usage-data-switch")).not.toBeChecked();
    await expect(generalReopened.getByTestId("crash-reports-switch")).not.toBeChecked();
    await app.close();
    app = null;

    // --- W6a: Connecting an AI (6 programs at once, found, not found, too old, signed out, 1 fails while others connect, disconnect, reconnect) ---
    await mkdir(join(home, ".codex"), { recursive: true });
    await mkdir(join(home, ".copilot"), { recursive: true });
    await mkdir(join(home, ".cline", "data", "settings"), { recursive: true });
    await writeFile(join(home, ".codex", "config.toml"), 'model = "gpt-6-luna"\n');
    await writeFile(join(home, ".claude.json"), "{}\n");
    await writeFile(join(home, ".copilot", "mcp-config.json"), '{"mcpServers":{}}\n');
    await writeFile(
      join(home, ".cline", "data", "settings", "cline_mcp_settings.json"),
      '{"mcpServers":{}}\n',
    );
    await writeFile(modeFile, "check");

    // Install real fake CLI shims for claude-code & codex + 4 other programs = 6 programs at once!
    const fakeClaude = resolve(__dirname, "../fixtures/fakeClaudeCode.mjs");
    const fakeCodex = resolve(__dirname, "../fixtures/fakeCodex.mjs");
    await writeFile(
      join(appsDir, "claude"),
      `#!/bin/sh\nINCARNAMIND_TEST_OWN_AI_MODE_FILE="${modeFile}" exec "${process.execPath}" "${fakeClaude}" "$@"\n`,
    );
    await chmod(join(appsDir, "claude"), 0o755);
    await writeFile(
      join(appsDir, "codex"),
      `#!/bin/sh\nINCARNAMIND_TEST_OWN_AI_MODE_FILE="${modeFile}" exec "${process.execPath}" "${fakeCodex}" "$@"\n`,
    );
    await chmod(join(appsDir, "codex"), 0o755);
    const folders = { applications: appsDir, commands: appsDir, home };
    await installAgent("cursor", folders, "app");
    await installAgent("zed", folders, "app");
    await installAgent("vscode", folders, "app");
    await installAgent("cline", folders, "command");

    // 1. First Run Your AI step with 6 programs found
    const firstRun = await launchApp(aiDataDir, {
      fakeChat: true,
      firstRunSetup: true,
      home,
      agentApps: [appsDir],
    });
    app = firstRun.app;
    await interceptOpenPath(app);
    await interceptOpenExternal(app);
    await setWindowSize(app, firstRun.window, 1440, 860);
    await acceptPlainTextKeys(firstRun.window);
    const panel = firstRun.window.getByTestId("setup-panel");
    if ((await panel.getAttribute("data-step")) === "work") {
      await firstRun.window.getByTestId("setup-skip").click();
    }
    await expect(panel).toHaveAttribute("data-step", "ai");
    const moreBtn = panel.getByTestId("setup-apps-more");
    await expect(moreBtn).toBeVisible();
    await moreBtn.click();
    const setupAppsCount = await panel.getByTestId("setup-app").count();
    expect(setupAppsCount).toBe(6);

    await captureStill(app, firstRun.window, stills, {
      id: "w6-first-run-6-programs-en-1100",
      caseId: "W6a",
      screen: "First Run › Your AI (6 programs)",
      state: "found-6",
      width: 1100,
      height: 820,
      language: "en",
      theme: "light",
      notes: "First Run Your AI with 6 found programs, EN",
    });
    await setLanguage(firstRun.window, "zh-CN");
    await captureStill(app, firstRun.window, stills, {
      id: "w6-first-run-6-programs-zh-1100",
      caseId: "W6a",
      screen: "First Run › Your AI (6 programs)",
      state: "found-6",
      width: 1100,
      height: 820,
      language: "zh-CN",
      theme: "light",
      notes: "First Run Your AI with 6 found programs, zh-CN",
    });
    await setLanguage(firstRun.window, "en");
    await app.close();
    app = null;

    // 2. Settings › AI states: too-old, signed-out, one-fails-while-others-connect, disconnect, reconnect
    const aiSettingsData = await createWorktreeTempDir("w6-ai-settings");
    try {
      // State: too-old & signed-out — tick Claude Code ON, open a Note, send a question and assert BOTH real notices
      await writeFile(modeFile, "too-old");
      const claudeBin = join(appsDir, "claude");
      const problemLaunch = await launchApp(aiSettingsData, {
        home,
        agentApps: [appsDir],
        ownAi: claudeBin,
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
      });
      app = problemLaunch.app;
      await acceptPlainTextKeys(problemLaunch.window);
      await dismissChatSetup(problemLaunch.window);
      const aiProblemPage = await openSettings(problemLaunch.window, "ai");
      const claudeRow = aiProblemPage.locator(
        '[data-testid="agent-program"][data-client="claude-code"]',
      );
      await expect(claudeRow).toBeVisible();
      await claudeRow.getByRole("switch").click();
      await acceptPlainTextKeys(problemLaunch.window);
      await expect(claudeRow).toHaveAttribute("data-ticked", "true", { timeout: 10_000 });
      await closeSettings(problemLaunch.window);
      await newMind(problemLaunch.window);
      const activeGroup = problemLaunch.window.getByTestId("tab-group").first();
      const askInput = activeGroup.getByTestId("note-ask-input");
      await expect(askInput).toBeVisible({ timeout: 10_000 });
      await askInput.fill("Make it shorter");
      await askInput.press("Enter");
      await expect(activeGroup).toContainText("Claude Code 2.0.1 is older than IncarnaMind needs", {
        timeout: 15_000,
      });
      await captureStill(app, problemLaunch.window, stills, {
        id: "w6-settings-ai-too-old-en-1100",
        caseId: "W6a",
        screen: "AI connection (too old)",
        state: "too-old",
        width: 1100,
        height: 820,
        language: "en",
        theme: "light",
        notes: "Real too-old notice when Claude Code reports version 2.0.1",
      });

      // Switch to signed-out (touch claudeBin so version cache re-checks) -> send again -> assert real signed-out notice
      await writeFile(modeFile, "signed-out");
      await writeFile(claudeBin, await readFile(claudeBin, "utf8"));
      await askInput.fill("Make it shorter");
      await askInput.press("Enter");
      await expect(activeGroup).toContainText("isn’t signed in on this computer", {
        timeout: 15_000,
      });
      await captureStill(app, problemLaunch.window, stills, {
        id: "w6-settings-ai-signed-out-en-1100",
        caseId: "W6a",
        screen: "AI connection (signed out)",
        state: "signed-out",
        width: 1100,
        height: 820,
        language: "en",
        theme: "light",
        notes: "Real signed-out notice when Claude Code is not signed in",
      });
      // Untick Claude Code so later Connect-all sub-case starts clean
      const aiReset = await openSettings(problemLaunch.window, "ai");
      const resetClaude = aiReset.locator(
        '[data-testid="agent-program"][data-client="claude-code"]',
      );
      await expect(resetClaude).toHaveAttribute("data-ticked", "true");
      await resetClaude.getByRole("switch").click();
      await expect(resetClaude).toHaveAttribute("data-ticked", "false");
      await app.close();
      app = null;

      // State: not-found (empty appsDir) -> assert 0 detected programs
      const notFoundLaunch = await launchApp(aiSettingsData, {
        fakeChat: true,
        home,
        agentApps: [emptyAppsDir],
      });
      app = notFoundLaunch.app;
      await dismissChatSetup(notFoundLaunch.window);
      const notFoundPage = await openSettings(notFoundLaunch.window, "ai");
      await expect(notFoundPage.getByTestId("agent-program")).toHaveCount(0);
      await captureStill(app, notFoundLaunch.window, stills, {
        id: "w6-settings-ai-not-found-en-1100",
        caseId: "W6a",
        screen: "Settings › AI (none found)",
        state: "not-found",
        width: 1100,
        height: 820,
        language: "en",
        theme: "light",
        notes: "Settings › AI with no AI programs found on computer",
      });
      await app.close();
      app = null;

      // State: normal found -> Connect all -> 1 fails (directory at Cline's settings path) while others connect, retry, disconnect, reconnect
      await writeFile(modeFile, "check");
      const clineSettingsFile = join(home, ".cline", "data", "settings", "cline_mcp_settings.json");
      await rm(clineSettingsFile, { recursive: true, force: true });
      await mkdir(clineSettingsFile, { recursive: true });
      const normalLaunch = await launchApp(aiSettingsData, {
        fakeChat: true,
        home,
        agentApps: [appsDir],
      });
      app = normalLaunch.app;
      await interceptOpenPath(app);
      await interceptOpenExternal(app);
      await dismissChatSetup(normalLaunch.window);
      await acceptPlainTextKeys(normalLaunch.window);
      const aiPage = await openSettings(normalLaunch.window, "ai");
      const offer = aiPage.getByTestId("agents-connect-all");
      await expect(offer).toBeVisible();
      await offer.click();
      const dlg = normalLaunch.window.getByTestId("connect-many-dialog");
      await expect(dlg).toBeVisible();
      await acceptPlainTextKeys(normalLaunch.window, dlg);
      await dlg.getByTestId("connect-many-allow").click();
      await expect(dlg.getByTestId("connect-many-result")).toBeVisible();
      // Verify Cline failed while other apps connected cleanly
      const failedCline = dlg.locator('[data-testid="connect-many-outcome"][data-client="cline"]');
      await expect(failedCline).toHaveAttribute("data-outcome", "failed");
      await expect(
        dlg.locator('[data-testid="connect-many-outcome"][data-client="vscode"]'),
      ).toHaveAttribute("data-outcome", "connected");
      await captureStill(app, normalLaunch.window, stills, {
        id: "w6-connect-many-partial-fail-en-1100",
        caseId: "W6a",
        screen: "Connect all result (one fails, others connect)",
        state: "partial-failure",
        width: 1100,
        height: 820,
        language: "en",
        theme: "light",
        notes: "Connect all when Cline config fails: others connect, Cline fails with Try again",
      });
      await setWindowSize(app, normalLaunch.window, 1440, 900);
      // Fix Cline's file and click Try again so Cline connects without disturbing others
      await rm(clineSettingsFile, { recursive: true, force: true });
      await writeFile(clineSettingsFile, '{"mcpServers":{}}\n');
      await failedCline.getByTestId("connect-many-retry").click();
      await expect(failedCline).toHaveAttribute("data-outcome", "connected");
      await dlg.getByTestId("connect-many-done").click();
      // Disconnect all & reconnect
      const disconnectAll = aiPage.getByTestId("agents-disconnect-all-open");
      await expect(disconnectAll).toBeVisible();
      await disconnectAll.click();
      await aiPage.getByTestId("agents-disconnect-all-confirm").click();
      await expect(aiPage.getByTestId("agent-pairing")).toHaveCount(0);
      // Reconnect via Connect all again
      await expect(aiPage.getByTestId("agents-connect-all")).toBeVisible();
      await aiPage.getByTestId("agents-connect-all").click();
      await expect(dlg).toBeVisible();
      await dlg.getByTestId("connect-many-allow").click();
      await expect(dlg.getByTestId("connect-many-result")).toBeVisible();
      await dlg.getByTestId("connect-many-done").click();
      expect(await aiPage.getByTestId("agent-pairing").count()).toBeGreaterThanOrEqual(4);
      expect(defects, defects.join("\n")).toEqual([]);
      memoryMb = await totalAppMemoryMb(app);
      await app.close();
      app = null;
    } finally {
      await rm(join(home, ".cline", "data", "settings", "cline_mcp_settings.json"), {
        recursive: true,
        force: true,
      }).catch(() => {});
      await removeWorktreeTempDir(aiSettingsData);
    }

    metrics.push({
      id: "W5a-W5b/W6a",
      name: "Settings (all 6 pages + copy audit), Privacy network proof, AI connection states",
      status: defects.length > 0 ? "defect" : "pass",
      elapsedMs: Date.now() - t0,
      memoryMb,
      summary: `6 Settings pages audited in EN & zh-CN; Privacy off=0 HTTP hits (usage=0, arXiv denied=0); 6 AI programs & all states verified`,
      defects,
    });
  } finally {
    await savePart("04-w5-w6-settings-ai", { stills, metrics, motions });
    await app?.close();
    await sources.close();
    sentryServer.closeAllConnections();
    await new Promise<void>((r) => sentryServer.close(() => r()));
    updateServer.closeAllConnections();
    await new Promise<void>((r) => updateServer.close(() => r()));
    ollamaServer.closeAllConnections();
    await new Promise<void>((r) => ollamaServer.close(() => r()));
    await new Promise<void>((r) => usageServer.close(() => r()));
    await removeWorktreeTempDir(dataDir);
    await removeWorktreeTempDir(spyDir);
    await removeWorktreeTempDir(aiDataDir);
    await removeWorktreeTempDir(home);
    await removeWorktreeTempDir(appsDir);
    await removeWorktreeTempDir(emptyAppsDir);
  }
});

// ============================================================================
// W7a, W8a, W9a & Motion: Shortcuts, Focus, Escape, Sizes, Themes, Reduced Motion, Life & Durability
// ============================================================================
test("W7a, W8a, W9a & Motion: Menu shortcuts, focus retention, Escape layering, sizes/themes/motion, unsaved quit, SIGKILL & second start", async () => {
  const t0 = Date.now();
  const stills: StillRecord[] = [];
  const metrics: CaseMetric[] = [];
  const motions: MotionRecord[] = [];
  const defects: string[] = [];
  const dataDir = await createWorktreeTempDir("w7-w9");
  let app: ElectronApplication | null = null;
  let memoryMb = 0;

  try {
    const launched = await launchApp(dataDir);
    app = launched.app;
    const { window } = launched;
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1200, 800);

    // --- Motion on small content (plus menu, palette, settings, sidebar — median of 3 runs) ---
    const sidebarHeader = window.getByTestId("sidebar-header");
    const smallMenuMotion = await measureMotionMedian(
      window,
      "plus-menu-open-close",
      "small",
      async () => {
        await sidebarHeader.getByTestId("plus-menu").click();
        await expect(sidebarHeader.getByTestId("plus-menu-items")).toBeVisible();
        await window.keyboard.press("Escape");
        await expect(sidebarHeader.getByTestId("plus-menu-items")).toBeHidden();
      },
    );
    motions.push(smallMenuMotion);
    if (smallMenuMotion.layoutProps.length > 0) {
      defects.push(`Plus menu animated layout props: ${smallMenuMotion.layoutProps.join(",")}`);
    }

    const smallSettingsMotion = await measureMotionMedian(
      window,
      "settings-open-close",
      "small",
      async () => {
        await window.keyboard.press("ControlOrMeta+,");
        await expect(window.getByTestId("settings")).toBeVisible();
        await window.keyboard.press("Escape");
        await expect(window.getByTestId("settings")).toBeHidden();
      },
    );
    motions.push(smallSettingsMotion);
    if (smallSettingsMotion.layoutProps.length > 0) {
      defects.push(
        `Settings dialog animated layout props: ${smallSettingsMotion.layoutProps.join(",")}`,
      );
    }

    const smallPaletteMotion = await measureMotionMedian(
      window,
      "palette-open-close",
      "small",
      async () => {
        await window.keyboard.press("ControlOrMeta+k");
        await expect(window.getByTestId("palette")).toBeVisible();
        await window.keyboard.press("Escape");
        await expect(window.getByTestId("palette")).toBeHidden();
      },
    );
    motions.push(smallPaletteMotion);

    const smallSidebarMotion = await measureMotionMedian(
      window,
      "sidebar-toggle",
      "small",
      async () => {
        await window.keyboard.press("ControlOrMeta+\\");
        await expect(window.getByTestId("sidebar-panel")).toHaveAttribute("data-hidden", "true");
        await window.keyboard.press("ControlOrMeta+\\");
        await expect(window.getByTestId("sidebar-panel")).not.toHaveAttribute(
          "data-hidden",
          "true",
        );
      },
      500,
    );
    motions.push(smallSidebarMotion);
    if (smallSidebarMotion.layoutProps.length > 0) {
      defects.push(
        `Sidebar toggle animated layout props: ${smallSidebarMotion.layoutProps.join(",")}`,
      );
    }

    // Idle CPU at rest check (should have 0 running animations and low CPU)
    await motionSettled(window);
    await window.waitForTimeout(1500);
    const idleRunningAnims = await window.evaluate(
      () => document.getAnimations().filter((a) => a.playState === "running").length,
    );
    if (idleRunningAnims > 0) {
      defects.push(`Idle window has ${idleRunningAnims} running animations at rest`);
    }

    // --- W7a: Menu shortcuts, Focus retention, Escape layering ---
    // 1. ⌘T -> New Note
    await window.keyboard.press("ControlOrMeta+t");
    await expect(frontMind(window).getByTestId("mind-editor")).toBeFocused();
    await nameMind(window, "Shortcut Note 1");
    // 2. ⇧⌘N -> New Folder
    const foldersBefore = await window.getByTestId("sidebar-folder").count();
    await window.keyboard.press("ControlOrMeta+Shift+n");
    await expect(window.getByTestId("sidebar-folder")).toHaveCount(foldersBefore + 1);
    await window.keyboard.press("Escape"); // cancel inline folder rename
    // 3. ⌥⌘\ -> Split right
    await window.keyboard.press("ControlOrMeta+Alt+\\");
    await expect(window.getByTestId("tab-group")).toHaveCount(2);
    // 4. ⌘1 / ⌘2 -> Focus group 1 / 2
    await window.keyboard.press("ControlOrMeta+1");
    await expect(window.getByTestId("tab-group").nth(0)).toHaveAttribute("data-focused", "true");
    await window.keyboard.press("ControlOrMeta+2");
    await expect(window.getByTestId("tab-group").nth(1)).toHaveAttribute("data-focused", "true");
    // 5. ⌘W -> close tab in group 2 -> focus must NOT be lost to document.body
    await window.keyboard.press("ControlOrMeta+w");
    await expect(window.getByTestId("tab-group")).toHaveCount(1);
    const focusAfterCloseTab = await window.evaluate(
      () => document.activeElement?.tagName ?? "NONE",
    );
    if (focusAfterCloseTab === "BODY" || focusAfterCloseTab === "HTML") {
      defects.push(`Focus lost to ${focusAfterCloseTab} after closing tab with ⌘W`);
    }
    // 6. ⇧⌘T -> reopen closed tab
    await window.keyboard.press("ControlOrMeta+Shift+t");
    await expect(window.getByTestId("tab-group")).toHaveCount(2);
    await window.keyboard.press("ControlOrMeta+w");
    await expect(window.getByTestId("tab-group")).toHaveCount(1);

    // 7. Escape layering: Settings › General › Appearance pop-up menu -> 1st Esc closes menu only, 2nd Esc closes Settings
    await window.keyboard.press("ControlOrMeta+,");
    const settingsDlg = window.getByTestId("settings");
    await expect(settingsDlg).toBeVisible();
    await settingsDlg.getByTestId("appearance-choice").click();
    const appearMenu = settingsDlg.getByTestId("appearance-choice-menu");
    await expect(appearMenu).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(appearMenu).toBeHidden();
    await expect(settingsDlg).toBeVisible();
    await expect(settingsDlg.getByTestId("appearance-choice")).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(settingsDlg).toBeHidden();
    const focusAfterDialog = await window.evaluate(() => document.activeElement?.tagName ?? "NONE");
    if (focusAfterDialog === "BODY" || focusAfterDialog === "HTML") {
      defects.push(`Focus lost to ${focusAfterDialog} after closing Settings dialog`);
    }

    // 8. Menu focus return
    const plusBtn = sidebarHeader.getByTestId("plus-menu");
    await plusBtn.click();
    await expect(sidebarHeader.getByTestId("plus-menu-items")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(plusBtn).toBeFocused();

    // --- W8a: Window sizes (900, 1100, 1600, very tall, very short, second window), Themes & Reduced Motion ---
    for (const [w, h, label] of [
      [900, 700, "narrow-900"],
      [900, 1200, "very-tall"],
      [1100, 560, "very-short"],
      [1600, 960, "wide-1600"],
    ] as const) {
      await setWindowSize(app, window, w, h);
      await motionSettled(window);
      const ov = await checkNoHorizontalOverflow(window, ['[data-testid="sidebar"]']);
      if (ov.length > 0) defects.push(`Window ${label} (${w}x${h}) overflow: ${ov.join("; ")}`);
      if (label === "very-short" || label === "narrow-900") {
        await captureStill(app, window, stills, {
          id: `w8-window-${label}`,
          caseId: "W8a",
          screen: `Window (${label})`,
          state: `${w}x${h}`,
          width: w,
          height: h,
          language: "en",
          theme: "light",
          notes: `Extreme window size ${w}×${h}`,
        });
      }
    }

    // Mid-session follow-system theme change
    await setTheme(window, "system");
    await window.emulateMedia({ colorScheme: "dark" });
    await expect
      .poll(() => window.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe("rgb(30, 32, 36)");
    await window.emulateMedia({ colorScheme: "light" });
    await expect
      .poll(() => window.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe("rgb(255, 255, 255)");

    // Reduced motion check
    await window.emulateMedia({ reducedMotion: "reduce" });
    await expect(window.locator("html")).toHaveAttribute("data-motion", "reduced");
    await window.emulateMedia({ reducedMotion: "no-preference" });
    await expect(window.locator("html")).toHaveAttribute("data-motion", "on");

    // Second window
    const createdWin = app.waitForEvent("window");
    await runCommand(window, "window.new", "New Window");
    const win2 = await createdWin;
    await win2.waitForLoadState("domcontentloaded");
    await expect(win2.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
    await win2.close();

    // --- W9a: Life & Durability ---
    // 1. Second start while first is running
    const secondCopy = await startAnotherCopy(app);
    const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
      const timer = setTimeout(() => rejectExit(new Error("Second start did not exit")), 20_000);
      secondCopy.once("exit", (code) => {
        clearTimeout(timer);
        resolveExit(code);
      });
    });
    expect(exitCode).toBe(0);
    expect(app.windows().filter((p) => !p.isClosed() && p.url().includes("window=")).length).toBe(
      1,
    );

    // 2. Unsaved typing in 3 Notes -> immediate clean quit -> verify all 3 Notes kept their text!
    const notePayloads = [
      { title: "Unsaved Note Alpha", text: "Alpha unsaved typing right before quit 111" },
      { title: "Unsaved Note Beta", text: "Beta unsaved typing right before quit 222" },
      { title: "Unsaved Note Gamma", text: "Gamma unsaved typing right before quit 333" },
    ];
    for (const item of notePayloads) {
      await newMind(window);
      await nameMind(window, item.title);
      await pointAndClick(window, frontMind(window).getByTestId("mind-editor"));
      await window.keyboard.type(item.text);
    }
    // Quit immediately without artificial wait
    memoryMb = await totalAppMemoryMb(app);
    await app.close();
    app = null;

    const afterQuit = await launchApp(dataDir);
    app = afterQuit.app;
    await setWindowSize(app, afterQuit.window, 1200, 800);
    // Verify all 3 notes' text survived clean quit by opening each Note and checking the editor text
    const savedMinds = await (await coreOf(afterQuit.window)).evaluate((api) => api.listMinds());
    for (const item of notePayloads) {
      const found = savedMinds.find((m) => m.title === item.title);
      if (!found) {
        defects.push(`Clean quit lost Note "${item.title}"`);
        continue;
      }
      await afterQuit.window.evaluate(async (mindId) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.changeLayout("main", {
          type: "open",
          item: { kind: "mind", mindId },
          where: { in: "place" },
        });
      }, found.id);
      const editorText = await frontMind(afterQuit.window).getByTestId("mind-editor").innerText();
      if (!editorText.includes(item.text)) {
        defects.push(
          `Clean quit lost unsaved typing in "${item.title}" (got: ${JSON.stringify(editorText.slice(0, 80))})`,
        );
      }
    }

    // 3. SIGKILL main process -> relaunch -> "IncarnaMind closed unexpectedly" banner
    await forceQuit(app);
    app = null;
    const afterKill = await launchApp(dataDir);
    app = afterKill.app;
    await setWindowSize(app, afterKill.window, 1100, 760);
    const notice = afterKill.window.getByTestId("unexpected-end");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("IncarnaMind closed unexpectedly");
    await captureStill(app, afterKill.window, stills, {
      id: "w9-unexpected-end-en-1100",
      caseId: "W9a",
      screen: "Unexpected end notice",
      state: "after-sigkill",
      width: 1100,
      height: 760,
      language: "en",
      theme: "light",
      notes: "Recovery notice after SIGKILL of main process",
    });

    // Ensure All page still opens fine
    await openAll(afterKill.window);
    await expect(afterKill.window.getByTestId("all-page")).toBeVisible();

    // 4. Renderer process SIGKILL -> window reloads itself with "This window stopped unexpectedly and reopened."
    const rendererPid = await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find((each) =>
        each.webContents.getURL().includes("window=main"),
      );
      if (!main) throw new Error("Main window missing");
      const seen = globalThis as { stressPageReloaded?: boolean };
      seen.stressPageReloaded = false;
      main.webContents.once("render-process-gone", () =>
        main.webContents.once("did-finish-load", () => {
          seen.stressPageReloaded = true;
        }),
      );
      return main.webContents.getOSProcessId();
    });
    process.kill(rendererPid, "SIGKILL");
    const crashedApp = app;
    await expect
      .poll(
        () =>
          crashedApp.evaluate(
            () => (globalThis as { stressPageReloaded?: boolean }).stressPageReloaded,
          ),
        { timeout: 20_000 },
      )
      .toBe(true);
    await expect
      .poll(
        () =>
          crashedApp.evaluate(({ BrowserWindow }) => {
            const main = BrowserWindow.getAllWindows().find((each) =>
              each.webContents.getURL().includes("window=main"),
            );
            return main?.webContents.executeJavaScript(
              `document.querySelector('[data-testid="unexpected-end"] p')?.innerText ?? null`,
            );
          }),
        { timeout: 15_000 },
      )
      .toBe(
        "This window stopped unexpectedly and reopened. Your last changes may not have been saved.",
      );

    // 5. Update-ready states via scripted updater (updateFailure.cjs pending-install scenario)
    await app.close();
    app = null;
    const updData = await createWorktreeTempDir("w9-upd-data");
    const updHome = await createWorktreeTempDir("w9-upd-home");
    const updTag = `--incarnamind-stress-upd=${randomUUID()}`;
    try {
      const updApps = await prepareLifecycleApps(updHome);
      const nextPort = await freePort();
      const updCopy = startLifecycleCopy(
        updData,
        updHome,
        [updTag, "--remote-debugging-port=0", "-r", resolve(__dirname, "../updateFailure.cjs")],
        {
          ...updApps.env,
          INCARNAMIND_TEST_HOOKS: "0",
          INCARNAMIND_TEST_UPDATE_FOLDER: updHome,
          INCARNAMIND_TEST_UPDATE_APP: resolve(__dirname, "../.."),
          INCARNAMIND_TEST_UPDATE_FIRST: "1",
          INCARNAMIND_TEST_UPDATE_SCENARIO: "pending-install",
          INCARNAMIND_TEST_UPDATE_NEXT_PORT: String(nextPort),
          INCARNAMIND_TEST_UPDATE_LANGUAGE: "en",
          INCARNAMIND_TEST_UPDATE_REPAIR_ACTION: "quit",
          APPIMAGE: process.platform === "linux" ? mainExecutable() : "",
        },
      );
      const updPort = await devToolsPort(updCopy);
      await expect.poll(() => windowsOf(updPort), { timeout: 45_000 }).toBe(1);
      const readEvents = async () => {
        const eventsPath = join(updHome, "events.jsonl");
        if (!existsSync(eventsPath))
          return [] as Array<{ kind: string; options?: { message?: string; buttons?: string[] } }>;
        return (await readFile(eventsPath, "utf8"))
          .trim()
          .split("\n")
          .filter(Boolean)
          .map(
            (line) =>
              JSON.parse(line) as {
                kind: string;
                options?: { message?: string; buttons?: string[] };
              },
          );
      };
      await writeFile(join(updHome, "begin"), "");
      await expect
        .poll(async () => (await readEvents()).some((e) => e.kind === "wrapper-downloaded"), {
          timeout: 20_000,
        })
        .toBe(true);
      if (process.platform === "darwin") {
        await writeFile(join(updHome, "prepare-native"), "");
      }
      await expect
        .poll(async () => (await readEvents()).some((e) => e.kind === "ready-prompt"), {
          timeout: 20_000,
        })
        .toBe(true);
      const updEvents = await readEvents();
      const readyPrompt = updEvents.find((e) => e.kind === "ready-prompt");
      expect(readyPrompt?.options?.message).toContain("is ready to install");
      expect(readyPrompt?.options?.buttons).toContain("Restart now");
      await expect
        .poll(async () => (await readEvents()).some((e) => e.kind === "install-requested"), {
          timeout: 15_000,
        })
        .toBe(true);
    } finally {
      await expect.poll(() => killCopies(updTag), { timeout: 20_000 }).toEqual([]);
      await waitForHelpersToEnd(updData);
      await removeWorktreeTempDir(updData);
      await removeWorktreeTempDir(updHome);
    }

    for (const m of [
      smallMenuMotion,
      smallSettingsMotion,
      smallPaletteMotion,
      smallSidebarMotion,
    ]) {
      expect(m.layoutProps).toEqual([]);
    }
    expect(idleRunningAnims).toBe(0);
    expect(defects, defects.join("\n")).toEqual([]);

    metrics.push({
      id: "W7a/W8a/W9a",
      name: "Shortcuts, focus, Escape, sizes/themes/motion, unsaved quit (3 Notes), SIGKILL, renderer crash, update-ready & second start",
      status: defects.length > 0 ? "defect" : "pass",
      elapsedMs: Date.now() - t0,
      memoryMb,
      summary: `Shortcuts, focus, Escape layering, 4 sizes, mid-session theme, reduced motion, 3-Note quit flush, main & renderer SIGKILL notices, update-ready prompt & single-instance verified`,
      defects,
    });
  } finally {
    await savePart("05-w7-w9-life-motion", { stills, metrics, motions });
    await app?.close();
    await removeWorktreeTempDir(dataDir);
  }
});
