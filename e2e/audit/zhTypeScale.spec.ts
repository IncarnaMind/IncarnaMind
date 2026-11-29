import { mkdir, writeFile } from "node:fs/promises";
import { arch, platform, release } from "node:os";
import { join } from "node:path";
import { type CDPSession, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import {
  addDocuments,
  useLocalChatModel as chooseScriptedModel,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  markShownFor,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "../app";

/*
 * Simplified Chinese typography audit across the five sizes of the type scale (#3766):
 * captures full-window 1440×900 stills of a Note (H1–H3 and body), the Library, Settings,
 * ClaimCheck cards and the first-run setup step, alongside computed CSS and Chromium's
 * actual rendered platform fonts (via CDP CSS.getPlatformFontsForNode) into JSON.
 *
 * Lives under e2e/audit/ so per-PR CI and nightly runs never execute it; dispatch on
 * Windows, macOS or Linux through `.github/workflows/specs.yml`.
 */

const OUT_DIR =
  process.env.INCARNAMIND_ZH_TYPE_OUT ?? join(process.cwd(), "test-results", "zh-type-scale");

const SUPPORTED_SENTENCE = "项目清单记录了示例市第一医院发热门诊小程序于2026年上线运行。";
const UNSUPPORTED_SENTENCE = "东区港口新建冷链仓库计划在明年春季竣工验收。";

interface PlatformFont {
  familyName: string;
  postScriptName: string;
  isCustomFont: boolean;
  glyphCount: number;
}

interface ProbeRecord {
  screen: string;
  label: string;
  scaleToken: "title" | "heading" | "body" | "body-semibold" | "ui" | "ui-medium" | "small";
  text: string;
  computed: {
    fontFamily: string;
    fontSize: string;
    fontWeight: string;
    lineHeight: string;
    letterSpacing: string;
  };
  platformFonts: PlatformFont[];
  box: {
    width: number;
    height: number;
    scrollWidth: number;
    clientWidth: number;
    scrollHeight: number;
    clientHeight: number;
    lineCount: number;
    lineHeightActual: number;
    overflowX: string;
    overflowY: string;
    textOverflow: string;
    clippedY: boolean;
    clippedX: boolean;
  };
}

interface ProbeSpec {
  label: string;
  scaleToken: ProbeRecord["scaleToken"];
  locator: Locator;
}

/** Collects computed font metrics, box metrics, and CDP platform font faces for a visible element. */
async function probeElement(
  cdp: CDPSession,
  screen: string,
  spec: ProbeSpec,
): Promise<ProbeRecord> {
  await expect(spec.locator, `${screen}: ${spec.label}`).toBeVisible({ timeout: 10_000 });
  const handle = await spec.locator.elementHandle();
  if (!handle) {
    throw new Error(`Could not obtain handle for ${screen}: ${spec.label}`);
  }
  try {
    // Pick the deepest visible element containing Chinese text when the locator is a wrapper,
    // so CSS.getPlatformFontsForNode reports the actual text run's platform font.
    const targetHandle = await handle.evaluateHandle((root) => {
      const hasCjk = (value: string | null) => Boolean(value && /[\u4e00-\u9fff]/.test(value));
      const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let firstNonEmpty: HTMLElement | null = null;
      let node = walker.nextNode();
      while (node) {
        const value = node.nodeValue?.trim() ?? "";
        const parent = node.parentElement;
        if (value && parent) {
          if (!firstNonEmpty) firstNonEmpty = parent;
          if (hasCjk(value)) return parent;
        }
        node = walker.nextNode();
      }
      return firstNonEmpty ?? (root as HTMLElement);
    });
    const target = targetHandle.asElement();
    const element = target ?? handle;

    const domData = await element.evaluate((el) => {
      const style = el.ownerDocument.defaultView?.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      const lineTops = new Set(
        Array.from(range.getClientRects())
          .filter((r) => r.width > 0 && r.height > 0)
          .map((r) => Math.round(r.top)),
      );
      const lineCount = Math.max(1, lineTops.size);
      const overflowX = style?.overflowX ?? "visible";
      const overflowY = style?.overflowY ?? "visible";
      const textOverflow = style?.textOverflow ?? "clip";
      const clippedY = overflowY !== "visible" && el.scrollHeight > el.clientHeight + 1;
      const clippedX =
        overflowX !== "visible" &&
        textOverflow !== "ellipsis" &&
        el.scrollWidth > el.clientWidth + 1;
      return {
        text: (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60),
        computed: {
          fontFamily: style?.fontFamily ?? "",
          fontSize: style?.fontSize ?? "",
          fontWeight: style?.fontWeight ?? "",
          lineHeight: style?.lineHeight ?? "",
          letterSpacing: style?.letterSpacing ?? "",
        },
        box: {
          width: Math.round(rect.width * 100) / 100,
          height: Math.round(rect.height * 100) / 100,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          lineCount,
          lineHeightActual: Math.round((rect.height / lineCount) * 100) / 100,
          overflowX,
          overflowY,
          textOverflow,
          clippedY,
          clippedX,
        },
      };
    });

    // Hold a temporary reference on globalThis rather than mutating DOM attributes (ProseMirror
    // strips unknown attributes via its MutationObserver).
    await element.evaluate((el) => {
      (globalThis as unknown as { __zhProbeTarget?: Element }).__zhProbeTarget = el;
    });

    let platformFonts: PlatformFont[] = [];
    try {
      const evalRes = await cdp.send("Runtime.evaluate", {
        expression: "globalThis.__zhProbeTarget",
        returnByValue: false,
      });
      if (evalRes.result.objectId) {
        const { nodeId } = await cdp.send("DOM.requestNode", {
          objectId: evalRes.result.objectId,
        });
        if (nodeId) {
          const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
          platformFonts = fonts.map((font) => ({
            familyName: font.familyName,
            postScriptName: font.postScriptName,
            isCustomFont: font.isCustomFont,
            glyphCount: font.glyphCount,
          }));
        }
        await cdp.send("Runtime.releaseObject", { objectId: evalRes.result.objectId });
      }
    } finally {
      await element.evaluate(() => {
        delete (globalThis as unknown as { __zhProbeTarget?: Element }).__zhProbeTarget;
      });
    }

    if (target) await targetHandle.dispose();

    return {
      screen,
      label: spec.label,
      scaleToken: spec.scaleToken,
      text: domData.text,
      computed: domData.computed,
      platformFonts,
      box: domData.box,
    };
  } finally {
    await handle.dispose();
  }
}

async function openCdp(window: Page): Promise<CDPSession> {
  const session = await window.context().newCDPSession(window);
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  await session.send("DOM.getDocument", { depth: 0 });
  return session;
}

async function waitForFonts(window: Page): Promise<void> {
  await window.evaluate(async () => {
    await document.fonts.ready;
  });
  await motionSettled(window);
}

let dataDir: string;
let firstRunDataDir: string;
let sourcesDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  firstRunDataDir = await createDataFolder();
  sourcesDir = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(firstRunDataDir);
  await removeDataFolder(sourcesDir);
});

test("Chinese typography across all five type scale sizes on Note, Library, Settings, ClaimCheck and first-run setup", async () => {
  test.setTimeout(180_000);
  await mkdir(OUT_DIR, { recursive: true });

  // Test documents in Simplified Chinese only.
  const projectDoc = join(sourcesDir, "示例市项目清单.txt");
  const financeDoc = join(sourcesDir, "2026年季度财务报告.txt");
  const contractDoc = join(sourcesDir, "冷链物流合同草案.md");
  await writeFile(
    projectDoc,
    `${SUPPORTED_SENTENCE}\n二期系统计划覆盖全市十二个区县并接入统一数据看板。\n`,
  );
  await writeFile(
    financeDoc,
    "2026年第三季度营业收入达到3.48亿元，同比增长14.2%，经营性现金流保持稳健。\n",
  );
  await writeFile(
    contractDoc,
    "# 冷链物流服务框架协议\n\n本协议约定华东区域冷链干线运输与温控仓储服务标准。\n",
  );

  const probes: ProbeRecord[] = [];

  // Part 1: Note (H1-H3 + body), Library, Settings, and ClaimCheck cards.
  const launched = await launchApp(dataDir, { fakeChat: true, home: sourcesDir });
  let runtimeMeta: {
    platform: string;
    arch: string;
    osRelease: string;
    devicePixelRatio: number;
    lang: string;
    userAgent: string;
  };

  try {
    const { app, window } = launched;
    await dismissChatSetup(window);
    await chooseScriptedModel(window);
    await setLanguage(window, "zh-CN");
    await setWindowSize(app, window, 1440, 900);
    await expect(window.locator("html")).toHaveAttribute("lang", "zh-CN");

    await addDocuments(window, [projectDoc, financeDoc, contractDoc]);

    // Seed two Chinese Folders and Tags through the bridge so the sidebar and Library show
    // realistic Chinese hierarchy, counts, tags and timestamps.
    await window.evaluate(async () => {
      const api = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const docs = await api.listDocuments();
      const financeFolder = await api.createLibraryGroup({
        name: "财务与预算",
        description: "季度报表、预算与资金测算",
      });
      const projectFolder = await api.createLibraryGroup({
        name: "重点项目资料",
        description: "项目清单与合同文件",
      });
      const reportTag = await api.createTag({ name: "季度报告", description: "" });
      const projectTag = await api.createTag({ name: "重点项目", description: "" });
      const financeIds = docs.filter((doc) => doc.name.includes("财务")).map((doc) => doc.id);
      const projectIds = docs.filter((doc) => !doc.name.includes("财务")).map((doc) => doc.id);
      if (financeIds.length > 0) {
        await api.moveToFolder({ documentIds: financeIds, folderId: financeFolder.id });
        await api.addTagToDocuments(financeIds, reportTag.id);
      }
      if (projectIds.length > 0) {
        await api.moveToFolder({ documentIds: projectIds, folderId: projectFolder.id });
        await api.addTagToDocuments(projectIds, projectTag.id);
      }
    });

    const cdp = await openCdp(window);
    try {
      runtimeMeta = await window.evaluate(
        (info) => ({
          ...info,
          devicePixelRatio: globalThis.devicePixelRatio,
          lang: document.documentElement.lang,
          userAgent: navigator.userAgent,
        }),
        { platform: platform(), arch: arch(), osRelease: release() },
      );

      // Screen 1: Note with H1, H2, H3, body, mixed Latin/digits, and list + sidebar.
      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await editor.click();
      await window.keyboard.type("# 季度业务复盘与重点项目推进报告");
      await window.keyboard.press("Enter");
      await window.keyboard.type("## 一、核心指标与文档核对进展");
      await window.keyboard.press("Enter");
      await window.keyboard.type("### 1.1 关键项目核查明细");
      await window.keyboard.press("Enter");
      await window.keyboard.type(SUPPORTED_SENTENCE);
      await window.keyboard.press("Enter");
      await window.keyboard.type(
        `${UNSUPPORTED_SENTENCE} 截至2026年11月，IncarnaMind 已完成核心文档归档与交叉核验。`,
      );
      await window.keyboard.press("Enter");
      await window.keyboard.type(
        "- 华东与华北区域已完成首轮材料复核，数据口径与财务底稿保持一致。",
      );
      await window.keyboard.press("Enter");
      await window.keyboard.type("后续将重点跟踪冷链节点温控记录与季度结项评审结论。");
      // Blur selection/caret neatly by clicking empty header area or pressing Escape.
      await window.keyboard.press("Escape");
      await waitForFonts(window);

      await window.screenshot({ path: join(OUT_DIR, "01-note-headings-body.png") });
      for (const spec of [
        { label: "Note H1 (title)", scaleToken: "title", locator: editor.locator("h1").first() },
        {
          label: "Note H2 (heading)",
          scaleToken: "heading",
          locator: editor.locator("h2").first(),
        },
        {
          label: "Note H3 (body semibold)",
          scaleToken: "body-semibold",
          locator: editor.locator("h3").first(),
        },
        { label: "Note body paragraph", scaleToken: "body", locator: editor.locator("p").first() },
        {
          label: "Note body paragraph (mixed Latin + CJK)",
          scaleToken: "body",
          locator: editor.locator("p").nth(1),
        },
        {
          label: "Note list item",
          scaleToken: "body",
          locator: editor.locator("li p").first(),
        },
        {
          label: "Sidebar Library button",
          scaleToken: "ui",
          locator: window.getByTestId("open-library"),
        },
        {
          label: "Sidebar folder row",
          scaleToken: "ui",
          locator: window.getByTestId("library-folder").first(),
        },
        {
          label: "Sidebar section heading",
          scaleToken: "small",
          locator: window.getByTestId("library-folders").locator("h2, span, button").first(),
        },
      ] satisfies ProbeSpec[]) {
        probes.push(await probeElement(cdp, "01-note-headings-body", spec));
      }

      // Screen 4a & 4b: Run sentence check across both paragraphs, then capture supported & not-found ClaimCheck cards.
      const paragraphs = editor.locator(":scope > p");
      await slideSelect(window, paragraphs.nth(0), "项目清单记录", {
        line: paragraphs.nth(1),
        words: "竣工验收。",
      });
      await pointAndClick(
        window,
        window
          .getByTestId("selection-menu")
          .getByTestId("selection-action-check-against-documents"),
      );
      const supportedMark = window
        .locator('[data-testid="claim-mark"][data-check="supported"]')
        .first();
      const unsupportedMark = window
        .locator('[data-testid="claim-mark"][data-check="unsupported"]')
        .first();
      await expect(supportedMark).toBeAttached({ timeout: 30_000 });
      await expect(unsupportedMark).toBeVisible({ timeout: 30_000 });

      const card = window.getByTestId("claim-card");
      // 4a: Supported ClaimCheck card (reveal quiet supported marks first via existing helper).
      await motionSettled(window);
      await markShownFor(window, supportedMark);
      await pointAndClick(window, supportedMark);
      await expect(card).toBeVisible();
      await waitForFonts(window);
      await window.screenshot({ path: join(OUT_DIR, "04-check-card-supported.png") });
      for (const spec of [
        {
          label: "Check card badge (supported)",
          scaleToken: "small",
          locator: card.getByTestId("claim-badge"),
        },
        {
          label: "Check card quote",
          scaleToken: "ui",
          locator: card.getByTestId("claim-quote").first(),
        },
        {
          label: "Check card note (supported)",
          scaleToken: "small",
          locator: card.locator("p").last(),
        },
      ] satisfies ProbeSpec[]) {
        probes.push(await probeElement(cdp, "04-check-card-supported", spec));
      }

      // 4b: Unsupported (Not found) ClaimCheck card
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await motionSettled(window);
      await pointAndClick(window, unsupportedMark);
      await expect(card).toBeVisible();
      await waitForFonts(window);
      await window.screenshot({ path: join(OUT_DIR, "04b-check-card-not-found.png") });
      for (const spec of [
        {
          label: "Check card badge (not found)",
          scaleToken: "small",
          locator: card.getByTestId("claim-badge"),
        },
        {
          label: "Check card action button (keep)",
          scaleToken: "ui",
          locator: card.getByTestId("claim-keep"),
        },
        {
          label: "Check card not-found message",
          scaleToken: "small",
          locator: card.getByTestId("claim-nothing"),
        },
      ] satisfies ProbeSpec[]) {
        probes.push(await probeElement(cdp, "04b-check-card-not-found", spec));
      }
      await window.keyboard.press("Escape");

      // Screen 2: Library
      await pointAndClick(window, window.getByTestId("open-library"));
      await expect(window.getByTestId("library-heading")).toBeVisible();
      await waitForFonts(window);
      await window.screenshot({ path: join(OUT_DIR, "02-library.png") });
      for (const spec of [
        {
          label: "Library heading",
          scaleToken: "heading",
          locator: window.getByTestId("library-heading").locator("span").first(),
        },
        {
          label: "Library folder section name",
          scaleToken: "ui",
          locator: window.getByTestId("library-section-name").first(),
        },
        {
          label: "Library document name",
          scaleToken: "ui",
          locator: window.getByTestId("library-document-name").first(),
        },
        {
          label: "Library tag chip",
          scaleToken: "small",
          locator: window.getByTestId("tag-chip").first(),
        },
      ] satisfies ProbeSpec[]) {
        probes.push(await probeElement(cdp, "02-library", spec));
      }

      // Screen 3a & 3b: Settings (General + AI)
      await pointAndClick(
        window,
        window.getByTestId("sidebar-footer").getByRole("button", { name: "设置", exact: true }),
      );
      const settings = window.getByTestId("settings");
      await expect(settings).toBeVisible();
      await expect(settings).toHaveAttribute("data-page", "general");
      await waitForFonts(window);
      await window.screenshot({ path: join(OUT_DIR, "03-settings-general.png") });
      for (const spec of [
        {
          label: "Settings page title (General)",
          scaleToken: "heading",
          locator: settings.getByTestId("settings-page-title"),
        },
        {
          label: "Settings nav item",
          scaleToken: "ui",
          locator: settings.getByTestId("settings-nav").getByRole("button").first(),
        },
        {
          label: "Settings control label",
          scaleToken: "ui",
          locator: settings.getByTestId("language-settings").locator("h2, p, label, span").first(),
        },
        {
          label: "Settings help text",
          scaleToken: "small",
          locator: settings.getByTestId("motion-settings").locator(".text-small").first(),
        },
      ] satisfies ProbeSpec[]) {
        probes.push(await probeElement(cdp, "03-settings-general", spec));
      }

      await pointAndClick(
        window,
        settings.getByTestId("settings-nav").getByRole("button", { name: "AI", exact: true }),
      );
      await expect(settings).toHaveAttribute("data-page", "ai");
      await waitForFonts(window);
      await window.screenshot({ path: join(OUT_DIR, "03b-settings-ai.png") });
    } finally {
      await cdp.detach();
    }
  } finally {
    await launched.app.close();
  }

  // Part 2: First-run setup step in Simplified Chinese.
  const firstRun = await launchApp(firstRunDataDir, {
    fakeChat: true,
    ollama: "http://127.0.0.1:9",
    decisions: "http://127.0.0.1:9",
    firstRunSetup: true,
  });
  try {
    const { app, window } = firstRun;
    await setWindowSize(app, window, 1440, 900);
    await expect(window.getByTestId("first-run-setup")).toBeVisible();
    await setLanguage(window, "zh-CN");
    await expect(window.locator("html")).toHaveAttribute("lang", "zh-CN");
    await waitForFonts(window);

    const cdp = await openCdp(window);
    try {
      const panel = window.getByTestId("setup-panel");
      await expect(panel).toHaveAttribute("data-step", "work");
      await window.screenshot({ path: join(OUT_DIR, "05-first-run-setup.png") });

      for (const spec of [
        {
          label: "Setup progress step",
          scaleToken: "small",
          locator: panel.getByTestId("setup-progress-step").first(),
        },
        {
          label: "Setup heading",
          scaleToken: "heading",
          locator: panel.locator("#setup-title"),
        },
        {
          label: "Setup lead description",
          scaleToken: "ui",
          locator: panel.locator("#setup-title + p"),
        },
        {
          label: "Setup work choice card",
          scaleToken: "ui",
          locator: panel.getByTestId("setup-work").first(),
        },
        {
          label: "Setup skip button",
          scaleToken: "ui",
          locator: panel.getByTestId("setup-skip"),
        },
      ] satisfies ProbeSpec[]) {
        probes.push(await probeElement(cdp, "05-first-run-setup", spec));
      }
    } finally {
      await cdp.detach();
    }
  } finally {
    await firstRun.app.close();
  }

  // Summarize actual platform font families observed per scale token.
  const byToken: Record<
    string,
    {
      fontSizes: string[];
      fontWeights: string[];
      lineHeights: string[];
      platformFamilies: string[];
      clippedCount: number;
    }
  > = {};
  for (const probe of probes) {
    const entry = byToken[probe.scaleToken] ?? {
      fontSizes: [],
      fontWeights: [],
      lineHeights: [],
      platformFamilies: [],
      clippedCount: 0,
    };
    if (!entry.fontSizes.includes(probe.computed.fontSize)) {
      entry.fontSizes.push(probe.computed.fontSize);
    }
    if (!entry.fontWeights.includes(probe.computed.fontWeight)) {
      entry.fontWeights.push(probe.computed.fontWeight);
    }
    if (!entry.lineHeights.includes(probe.computed.lineHeight)) {
      entry.lineHeights.push(probe.computed.lineHeight);
    }
    for (const font of probe.platformFonts) {
      if (!entry.platformFamilies.includes(font.familyName)) {
        entry.platformFamilies.push(font.familyName);
      }
    }
    if (probe.box.clippedY || probe.box.clippedX) {
      entry.clippedCount += 1;
    }
    byToken[probe.scaleToken] = entry;
  }

  const report = {
    meta: runtimeMeta,
    summaryByToken: byToken,
    probes,
  };
  await writeFile(
    join(OUT_DIR, `metrics-${platform()}.json`),
    `${JSON.stringify(report, null, 2)}\n`,
  );

  // Sanity assertions: every scale size (32, 22, 16, 14, 12) was observed with resolved platform fonts.
  const observedSizes = new Set(probes.map((p) => p.computed.fontSize));
  for (const size of ["32px", "22px", "16px", "14px", "12px"]) {
    expect(observedSizes.has(size), `Expected scale size ${size} in probes`).toBe(true);
  }
  for (const probe of probes) {
    expect(
      probe.platformFonts.length,
      `${probe.screen} / ${probe.label} platformFonts`,
    ).toBeGreaterThan(0);
    expect(probe.box.height, `${probe.screen} / ${probe.label} height`).toBeGreaterThan(0);
  }
});
