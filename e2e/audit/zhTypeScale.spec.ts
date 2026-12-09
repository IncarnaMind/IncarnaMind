import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { arch, platform, release } from "node:os";
import { join } from "node:path";
import { type CDPSession, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { migrate, openDatabase } from "../../src/core/storage";
import { openAll, showAllAs } from "../all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  markShownFor,
  motionSettled,
  newMind,
  noteCheck,
  openExportOptions,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "../app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "../ownAiStandIn";

/*
 * Simplified Chinese typography and scrolling audit (#3766):
 * captures full-window stills across the five sizes of the type scale (Note H1–H3/body, Library,
 * Settings, ClaimCheck cards, first-run setup) plus every major scrolling pane on Windows/Linux
 * (Settings, Note page, Library list & Sidebar, Conversation column, Transcript sheet, Export &
 * Tags dialogs, Slash menu & Tags popover, and First-run setup panel), alongside computed CSS,
 * scrollbar geometry, and Chromium's rendered platform fonts (CDP CSS.getPlatformFontsForNode).
 *
 * Excluded from local `npm run test:smoke` via `playwright.config.ts` unless explicitly named;
 * dispatch on Windows, macOS or Linux through `.github/workflows/specs.yml`.
 */

const OUT_DIR =
  process.env.INCARNAMIND_ZH_TYPE_OUT ?? join(process.cwd(), "test-results", "zh-type-scale");

const SUPPORTED_SENTENCE = "项目清单记录了示例市第一医院发热门诊小程序于2026年上线运行。";
const UNSUPPORTED_SENTENCE = "东区港口新建冷链仓库计划在明年春季竣工验收。";

const EXTRA_CHINESE_TAGS = [
  "合规审查",
  "年度预算",
  "供应链",
  "基础设施",
  "法务复核",
  "招投标",
  "运营指标",
  "风控评估",
  "客户访谈",
  "产品规划",
  "安全审计",
  "会议纪要",
] as const;

const MEETING_LINES_MINE = [
  "我们先核对一下本季度各项重点工程的里程碑节点。",
  "第一医院发热门诊二期接口联调预计下周三完成。",
  "冷链干线温控监测模块的告警阈值已经统一到两度。",
  "财务部这边需要确认第三季度资本开支的结算口径。",
  "请法务团队在周五前把框架协议的补充条款发给大家。",
  "华东仓和华北仓的盘点差异说明今天下午汇总。",
  "移动端离线缓存优化上线后平均响应缩短了三成。",
  "客户验收清单里的十二项必测用例全部通过了吗？",
  "如果数据看板本周冻结字段，培训材料就能同步定稿。",
  "供应链那边备品备件的安全库存还够支撑两个月吗？",
  "请各组长在散会后把风险项和责任人补进共享笔记。",
  "好的，没有其他议题的话我们今天就先到这里。",
] as const;

const MEETING_LINES_THEIRS = [
  "收到，工程组已经把最新的甘特图同步到共享文件夹。",
  "接口联调目前没有阻塞项，压力测试报告明天中午出。",
  "温控传感器在三个试点冷库已经连续稳定运行十四天。",
  "资本开支的折旧年限和预算版本完全一致，没有调整。",
  "补充条款已经完成初审，只剩违约金比例需要双方确认。",
  "华东仓差异已核销，华北仓还有两笔在途单据待签收。",
  "线上监控显示弱网环境下的重连成功率提升到九成九。",
  "十二项用例里有十一项已签字，最后一项等权限审批。",
  "字段冻结没问题，设计组已经准备好新版界面截图。",
  "核心耗材已经提前锁价，两个月内供应都比较充裕。",
  "明白，我们下午五点前把风险清单更新完毕并通知全员。",
  "谢谢大家，下周二同一时间我们再做一次进度复盘。",
] as const;

const ASSISTANT_QUESTIONS = [
  "请简要总结第三季度财务报告的关键数据。",
  "重点项目清单里提到了哪些系统上线计划？",
  "冷链物流框架协议覆盖哪些区域和服务标准？",
  "结合现有文档，列出接下来需要优先跟进的事项。",
  "财务与预算文件夹中有哪些核心风险点需要关注？",
  "请对比各区域材料复核的进展情况并给出建议。",
] as const;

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

interface ScrollProbeRecord {
  screen: string;
  label: string;
  scrollHeight: number;
  clientHeight: number;
  offsetWidth: number;
  clientWidth: number;
  scrollbarWidth: number;
  computedScrollbarWidth: string;
  computedScrollbarColor: string;
  overflowY: string;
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

/** Asserts that a scroller genuinely overflows vertically, scrolls it into view, and records scrollbar metrics. */
async function probeScroller(
  locator: Locator,
  screen: string,
  label: string,
  scrollTop = 160,
): Promise<ScrollProbeRecord> {
  await expect(locator, `${screen}: ${label} visible`).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(() => locator.evaluate((el) => el.scrollHeight > el.clientHeight + 4), {
      message: `${screen}: ${label} should overflow vertically`,
      timeout: 15_000,
    })
    .toBe(true);
  const metrics = await locator.evaluate((el, targetTop) => {
    const html = el as HTMLElement;
    const maxScroll = Math.max(0, html.scrollHeight - html.clientHeight);
    html.scrollTop = Math.min(targetTop, maxScroll);
    const style = html.ownerDocument.defaultView?.getComputedStyle(html);
    return {
      scrollHeight: html.scrollHeight,
      clientHeight: html.clientHeight,
      offsetWidth: html.offsetWidth,
      clientWidth: html.clientWidth,
      scrollbarWidth: html.offsetWidth - html.clientWidth,
      computedScrollbarWidth: style?.scrollbarWidth ?? "",
      computedScrollbarColor: style?.scrollbarColor ?? "",
      overflowY: style?.overflowY ?? "",
    };
  }, scrollTop);
  return { screen, label, ...metrics };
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
let binDir: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  firstRunDataDir = await createDataFolder();
  sourcesDir = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(firstRunDataDir);
  await removeDataFolder(sourcesDir);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

test("Chinese typography and scrolling panes on Note, Library, Settings, Conversation, Transcript, Dialogs, Popovers and first-run setup", async () => {
  test.setTimeout(300_000);
  await mkdir(OUT_DIR, { recursive: true });

  // Core Chinese documents for typography + ClaimCheck, plus enough extra Chinese documents so
  // both the Library list and the Sidebar genuinely overflow and scroll.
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

  const extraDocPaths: string[] = [];
  for (let i = 1; i <= 21; i++) {
    const label = String(i).padStart(2, "0");
    const filePath = join(sourcesDir, `运营周报第${label}期.txt`);
    await writeFile(
      filePath,
      `运营周报第${label}期：各区域仓储周转率与配送准点率保持稳定，客服工单响应时间达标。\n`,
    );
    extraDocPaths.push(filePath);
  }

  const probes: ProbeRecord[] = [];
  const scrollProbes: ScrollProbeRecord[] = [];

  // Seed 24 Chinese conversations in the DB before launch so Sidebar Conversations overflows cleanly.
  {
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      migrate(db);
      const now = new Date().toISOString();
      const pairingId = randomUUID();
      const seedMindId = randomUUID();
      db.run(
        `INSERT INTO agent_pairings (id, name, folder_ids, client, propose, share_tag_names, created_at, updated_at)
         VALUES (?, 'Codex', '["all"]', 'codex', 1, 1, ?, ?)`,
        [pairingId, now, now],
      );
      db.run(
        `INSERT INTO minds (id, title, kind, folder_id, created_at, updated_at)
         VALUES (?, '季度运营复盘汇总', 'mind', NULL, ?, ?)`,
        [seedMindId, now, now],
      );
      for (let i = 1; i <= 40; i++) {
        const convId = randomUUID();
        const title = `第${String(i).padStart(2, "0")}期业务复盘与重点项目核查`;
        db.run(
          `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, title, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [convId, seedMindId, pairingId, `seed-sess-${i}`, title, now, now],
        );
        db.run(
          `INSERT INTO own_ai_turns (id, conversation_id, request, reply, outcome, mind_id, mind_title, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'answered', ?, ?, ?, ?)`,
          [randomUUID(), convId, title, "已完成要点核查。", seedMindId, title, now, now],
        );
        db.run(
          `INSERT INTO own_ai_conversation_notes (id, conversation_id, mind_id, mind_title, touched_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [randomUUID(), convId, seedMindId, title, now, now, now],
        );
      }
    } finally {
      db.close();
    }
  }

  // Part 1: Note, ClaimCheck, Library, Settings, Conversation, Transcript, Dialogs, Menus/Popovers.
  const shim = await installOwnAiDriverShim(binDir);
  const launched = await launchApp(dataDir, {
    home: sourcesDir,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    transcriber: {
      lines: MEETING_LINES_MINE,
      theirLines: MEETING_LINES_THEIRS,
      maxSpeechMs: 400,
    },
  });
  let runtimeMeta: {
    platform: string;
    arch: string;
    osRelease: string;
    devicePixelRatio: number;
    lang: string;
    titleBar: string;
    userAgent: string;
  };

  try {
    const { app, window } = launched;
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, "zh-CN");
    await setWindowSize(app, window, 1440, 900);
    await expect(window.locator("html")).toHaveAttribute("lang", "zh-CN");

    await addDocuments(window, [projectDoc, financeDoc, contractDoc, ...extraDocPaths]);
    await expectReadyDocuments(window, 24);

    // Seed Chinese Folders and Tags so Library, Sidebar, Tags popover and Tags dialog all overflow.
    await window.evaluate(async (extraTags) => {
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
      const opsFolder = await api.createLibraryGroup({
        name: "运营与周报",
        description: "各周运营复盘与指标汇总",
      });
      const reportTag = await api.createTag({ name: "季度报告", description: "" });
      const projectTag = await api.createTag({ name: "重点项目", description: "" });
      for (const name of extraTags) {
        await api.createTag({ name, description: "" });
      }
      const financeIds = docs.filter((doc) => doc.name.includes("财务")).map((doc) => doc.id);
      const projectIds = docs
        .filter((doc) => doc.name.includes("项目") || doc.name.includes("冷链"))
        .map((doc) => doc.id);
      const opsDocs = docs.filter((doc) => doc.name.includes("运营周报"));
      // Keep some weekly reports loose (outside folders) so Sidebar shows document rows and overflows.
      const opsFolderIds = opsDocs.slice(0, 14).map((doc) => doc.id);
      if (financeIds.length > 0) {
        await api.moveToFolder({ documentIds: financeIds, folderId: financeFolder.id });
        await api.addTagToDocuments(financeIds, reportTag.id);
      }
      if (projectIds.length > 0) {
        await api.moveToFolder({ documentIds: projectIds, folderId: projectFolder.id });
        await api.addTagToDocuments(projectIds, projectTag.id);
      }
      if (opsFolderIds.length > 0) {
        await api.moveToFolder({ documentIds: opsFolderIds, folderId: opsFolder.id });
        await api.addTagToDocuments(opsFolderIds.slice(0, 4), reportTag.id);
      }
    }, EXTRA_CHINESE_TAGS);

    const cdp = await openCdp(window);
    try {
      runtimeMeta = await window.evaluate(
        (info) => ({
          ...info,
          devicePixelRatio: globalThis.devicePixelRatio,
          lang: document.documentElement.lang,
          titleBar: document.documentElement.dataset.titleBar ?? "",
          userAgent: navigator.userAgent,
        }),
        { platform: platform(), arch: arch(), osRelease: release() },
      );

      // Screen 1: Note with H1, H2, H3, body, mixed Latin/digits, and list + scrolling Sidebar.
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
      await window.keyboard.press("Escape");
      await waitForFonts(window);

      scrollProbes.push(
        await probeScroller(
          window.getByTestId("sidebar-conversations-scroller"),
          "01-note-headings-body",
          "Sidebar conversations",
          80,
        ),
      );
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
          label: "Sidebar All button",
          scaleToken: "ui",
          locator: window.getByTestId("sidebar-all"),
        },
        {
          label: "Sidebar conversation row",
          scaleToken: "ui",
          locator: window.getByTestId("sidebar-conversation-open").first(),
        },
      ] satisfies ProbeSpec[]) {
        probes.push(await probeElement(cdp, "01-note-headings-body", spec));
      }

      // Screen 4a & 4b: Run Note check via the User's own AI stand-in, then capture supported & not-found ClaimCheck cards.
      await writeOwnAiCheckConfig(scenarioDir, {
        truth: [
          {
            match: "项目清单记录",
            verdict: "supported",
            sourceQuote: SUPPORTED_SENTENCE,
          },
          {
            match: "东区港口新建冷链仓库",
            verdict: "not found",
            explanation: "当前文档中未提及东区港口新建冷链仓库的竣工验收计划。",
          },
        ],
      });
      const checkBtn = noteCheck(window);
      await expect(checkBtn).toHaveAttribute("data-state", "check", { timeout: 15_000 });
      await pointAndClick(window, checkBtn);
      const supportedMark = window
        .locator('[data-testid="claim-mark"][data-check="supported"]')
        .first();
      const unsupportedMark = window
        .locator('[data-testid="claim-mark"][data-check="unsupported"]')
        .first();
      await expect(supportedMark).toBeAttached({ timeout: 30_000 });
      await expect(unsupportedMark).toBeVisible({ timeout: 30_000 });

      const card = window.getByTestId("claim-card");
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

      // Screen 6: Long Note page scrolling (.mind-scroller).
      await editor.locator("li p").last().click();
      await window.keyboard.press("End");
      await window.keyboard.press("Enter");
      await window.keyboard.press("Enter");
      for (let i = 1; i <= 26; i++) {
        await window.keyboard.insertText(
          `第${i}节进度说明：华东与华北区域已完成第${i}轮数据校验与台账复核，冷链温控记录、仓储盘点结果及财务对账明细均已归档留存，待季度结项会议统一评审确认。`,
        );
        await window.keyboard.press("Enter");
      }
      await window.keyboard.press("Escape");
      await waitForFonts(window);
      scrollProbes.push(
        await probeScroller(
          window.getByTestId("mind-scroller"),
          "06-note-scrolled",
          "Note page",
          320,
        ),
      );
      await window.screenshot({ path: join(OUT_DIR, "06-note-scrolled.png") });

      // Screen 11a: Scrolling Slash menu popover inside the Note.
      await editor.locator("p").last().click();
      await window.keyboard.press("End");
      await window.keyboard.press("Enter");
      await window.keyboard.type("/");
      const slashMenu = window.getByTestId("slash-menu");
      await expect(slashMenu).toBeVisible({ timeout: 10_000 });
      await waitForFonts(window);
      scrollProbes.push(
        await probeScroller(slashMenu, "11a-menu-slash-scrolled", "Slash menu popover", 60),
      );
      await window.screenshot({ path: join(OUT_DIR, "11a-menu-slash-scrolled.png") });
      await window.keyboard.press("Escape");
      await expect(slashMenu).toHaveCount(0);
      await window.keyboard.press("Backspace");

      // Screen 10a: Export options dialog scrolling (short viewport so export-options-body overflows).
      await setWindowSize(app, window, 1440, 620);
      await openExportOptions(window);
      const exportDialog = window.getByTestId("export-dialog");
      await expect(exportDialog).toBeVisible();
      await waitForFonts(window);
      scrollProbes.push(
        await probeScroller(
          window.getByTestId("export-options-body"),
          "10a-dialog-export-scrolled",
          "Export options dialog",
          120,
        ),
      );
      await window.screenshot({ path: join(OUT_DIR, "10a-dialog-export-scrolled.png") });
      await pointAndClick(window, window.getByTestId("export-options-close"));
      await expect(exportDialog).toBeHidden();
      await setWindowSize(app, window, 1440, 900);

      // Screen 8: Long own-AI Note conversation panel scrolling (.note-ask-panel-body).
      await writeOwnAiScenario(scenarioDir, {
        mode: "plain",
        reply:
          "根据已归档的季度财务报告与项目清单：2026年第三季度营业收入达到3.48亿元，同比增长14.2%，经营性现金流保持稳健；华东与华北区域已完成首轮材料复核，冷链温控监测模块运行稳定。",
      });
      for (const question of ASSISTANT_QUESTIONS) {
        await askNoteOwnAi(window, question);
      }
      await pointAndClick(window, window.getByTestId("note-ask-handle-toggle"));
      await waitForFonts(window);
      scrollProbes.push(
        await probeScroller(
          window.getByTestId("note-ask-panel").locator(".note-ask-panel-body"),
          "08-conversation-scrolled",
          "Note conversation panel",
          240,
        ),
      );
      await window.screenshot({ path: join(OUT_DIR, "08-conversation-scrolled.png") });

      // Screen 9: Long Meeting Transcript sheet scrolling (meeting-sheet).
      await recordMeeting(window);
      await expect
        .poll(
          async () =>
            window.evaluate(async () => {
              const api = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              const meetings = await api.listMeetings();
              return meetings[0]?.transcript?.lines ?? 0;
            }),
          { message: "Waiting for meeting transcript lines", timeout: 60_000 },
        )
        .toBeGreaterThanOrEqual(18);
      await stopMeeting(window);
      const sheet = await openMeetingSheet(window);
      await waitForFonts(window);
      scrollProbes.push(
        await probeScroller(
          sheet.locator(".viewer-backdrop").first(),
          "09-transcript-sheet-scrolled",
          "Meeting transcript sheet",
          200,
        ),
      );
      await window.screenshot({ path: join(OUT_DIR, "09-transcript-sheet-scrolled.png") });
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));

      // Screen 2 & 7: All, listed, scrolling (many Documents).
      await openAll(window);
      await showAllAs(window, "list");
      await waitForFonts(window);
      await window.screenshot({ path: join(OUT_DIR, "02-library.png") });
      for (const spec of [
        {
          label: "All heading",
          scaleToken: "heading",
          locator: window.getByTestId("all-heading"),
        },
        {
          label: "All item name",
          scaleToken: "ui",
          locator: window.getByTestId("all-open").first(),
        },
        {
          label: "All item's Folder",
          scaleToken: "small",
          locator: window.getByTestId("all-folder").filter({ hasText: /\S/ }).first(),
        },
      ] satisfies ProbeSpec[]) {
        probes.push(await probeElement(cdp, "02-library", spec));
      }
      scrollProbes.push(
        await probeScroller(
          window.getByTestId("all-scroller"),
          "07-library-scrolled",
          "All's list",
          220,
        ),
      );
      await window.screenshot({ path: join(OUT_DIR, "07-library-scrolled.png") });

      // Screen 3a & 3b: Settings (General + AI) scrolling.
      await pointAndClick(
        window,
        window.getByTestId("sidebar-footer").getByRole("button", { name: "设置", exact: true }),
      );
      const settings = window.getByTestId("settings");
      await expect(settings).toBeVisible();
      await expect(settings).toHaveAttribute("data-page", "general");
      await waitForFonts(window);
      scrollProbes.push(
        await probeScroller(
          settings.getByTestId("settings-page-general"),
          "03-settings-general",
          "Settings General page",
          120,
        ),
      );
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
      scrollProbes.push(
        await probeScroller(
          settings.getByTestId("settings-page-ai"),
          "03b-settings-ai",
          "Settings AI page",
          140,
        ),
      );
      await window.screenshot({ path: join(OUT_DIR, "03b-settings-ai.png") });

      await pointAndClick(
        window,
        settings.getByTestId("settings-nav").getByTestId("settings-nav-privacy"),
      );
      await expect(settings).toHaveAttribute("data-page", "privacy");
      await waitForFonts(window);
      scrollProbes.push(
        await probeScroller(
          settings.getByTestId("settings-page-privacy"),
          "03c-settings-privacy",
          "Settings Privacy page",
          140,
        ),
      );
      await window.screenshot({ path: join(OUT_DIR, "03c-settings-privacy.png") });
    } finally {
      await cdp.detach();
    }
  } finally {
    await launched.app.close();
  }

  // Part 2: First-run setup step in Simplified Chinese (standard 1440×900 + scrolled compact viewport).
  const firstRun = await launchApp(firstRunDataDir, {
    ollama: "http://127.0.0.1:9",
    decisions: "http://127.0.0.1:9",
    firstRunSetup: true,
  });
  try {
    const { app, window } = firstRun;
    await assertNoBuiltInChatModel(window);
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

      // Screen 12: First-run setup panel scrolling at a shorter viewport.
      await setWindowSize(app, window, 900, 520);
      await waitForFonts(window);
      scrollProbes.push(
        await probeScroller(
          window.getByTestId("first-run-setup"),
          "12-first-run-scrolled",
          "First-run setup panel",
          120,
        ),
      );
      await window.screenshot({ path: join(OUT_DIR, "12-first-run-scrolled.png") });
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
    scrollProbes,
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
  expect(scrollProbes.length).toBeGreaterThanOrEqual(11);
});
