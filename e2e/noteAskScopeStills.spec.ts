import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { ALL_SHARED_ID, type CoreBridge, type SearchScope } from "../src/core/api";
import { COLUMN_DEFAULT, COLUMN_MIN } from "../src/renderer/src/components/tabs/windowColumn";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { setMindScope } from "../src/shared/mindScope";
import { openFromAllByKey } from "./all";
import {
  capture,
  createDataFolder,
  dismissChatSetup,
  dragBy,
  expectInputRows,
  expectReadyDocuments,
  fromConversationMenu,
  frontMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
  widthOf,
  writeNote,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

const CAPTURING =
  process.env.INCARNAMIND_KEEP_ARTIFACTS === "1" || Boolean(process.env.INCARNAMIND_SCREENSHOTS);

async function openNote(window: Page, mindId: string): Promise<void> {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

async function saveNoteScope(
  window: Page,
  mindId: string,
  scope: SearchScope | null,
): Promise<void> {
  const state = await window.evaluate(
    async (id) =>
      Array.from(
        (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.openMind(id))
          .state,
      ),
    mindId,
  );
  const current = new Y.Doc();
  Y.applyUpdate(current, new Uint8Array(state));
  const vector = Y.encodeStateVector(current);
  setMindScope(current, scope);
  const update = Array.from(Y.encodeStateAsUpdate(current, vector));
  await window.evaluate(
    async ({ id, bytes }) => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.applyMindUpdate(
        id,
        new Uint8Array(bytes),
      );
    },
    { id: mindId, bytes: update },
  );
}

async function setAppearance(window: Page, theme: "light" | "dark"): Promise<void> {
  await window.evaluate(async (appearance) => {
    document.documentElement.dataset.theme = appearance;
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance } });
  }, theme);
  const expectedBg = theme === "dark" ? "rgb(30, 32, 36)" : "rgb(255, 255, 255)";
  await expect
    .poll(() => window.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe(expectedBg);
}

function focusedScopeChip(window: Page) {
  return window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask"]')
    .getByTestId("note-ask-scope-chip");
}

function focusedScopeRemove(window: Page) {
  return window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask"]')
    .getByTestId("note-ask-scope-remove");
}

interface ScopeRowCase {
  slug: string;
  mindId: string;
  kind: string;
  walled: boolean;
  removable: boolean;
  label: (lang: "en" | "zh-CN") => string;
}

async function assertRowOrderAndFloors(
  chip: ReturnType<Page["locator"]>,
  item: ScopeRowCase,
  language: "en" | "zh-CN",
  theme: "light" | "dark",
  width: number,
  options: { everydayWholeAt1440?: boolean; expectedFit?: string; expectedRows?: 1 | 2 } = {},
): Promise<void> {
  const layout = await chip.evaluate((el) => {
    const countLetters = (text: string) => {
      let n = 0;
      for (const ch of text) if (!/\s/.test(ch)) n += 1;
      return n;
    };
    const prefixWithLetters = (text: string, min: number) => {
      let n = 0;
      let out = "";
      for (const ch of text) {
        out += ch;
        if (!/\s/.test(ch)) {
          n += 1;
          if (n >= min) break;
        }
      }
      return out;
    };
    const modelFloor = (text: string): string | null => {
      const words = text.trim().split(/\s+/).filter(Boolean);
      const first = words[0];
      if (!first) return null;
      if (words.length === 1) {
        return countLetters(first) <= 6 ? null : prefixWithLetters(first, 6);
      }
      return countLetters(first) <= 8 ? first : prefixWithLetters(first, 6);
    };
    const pen = document.createElement("canvas").getContext("2d");
    const prefixFitsBeforeEllipsis = (target: HTMLElement | null, prefix: string): boolean => {
      if (!target || !pen) return true;
      const textNode = target.firstChild;
      if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return true;
      const said = textNode.textContent ?? "";
      if (prefix.length > said.length) return true;
      const look = getComputedStyle(target);
      pen.font = `${look.fontStyle} ${look.fontWeight} ${look.fontSize} ${look.fontFamily}`;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, prefix.length);
      const room = target.getBoundingClientRect().right - pen.measureText("…").width;
      return range.getBoundingClientRect().right <= room + 1.5;
    };

    const under = el.closest<HTMLElement>('[data-testid="note-ask-under"]');
    const box = el.closest('[data-testid="note-ask-box"]');
    const send = box?.querySelector<HTMLElement>(
      '[data-testid="note-ask-send"], [data-testid="note-ask-stop"]',
    );
    const note = box?.querySelector<HTMLElement>('[data-testid="note-ask-note-chip"]');
    const noteText = note?.querySelector<HTMLElement>(".truncate");
    const agent = box?.querySelector<HTMLElement>(
      '[data-testid="note-ask-agent-only"], [data-testid="note-ask-agent"]',
    );
    const agentText = agent?.querySelector<HTMLElement>(".note-ask-model-name");
    const model = box?.querySelector<HTMLElement>(
      '[data-testid="note-ask-model"], [data-testid="note-ask-model-only"]',
    );
    const modelText = model?.querySelector<HTMLElement>(".note-ask-model-name");
    const mode = box?.querySelector<HTMLElement>('[data-testid="note-ask-mode-choice"]');
    const suffixes = Array.from(el.querySelectorAll<HTMLElement>(".note-ask-scope-suffix"));
    const noun = el.querySelector<HTMLElement>(".note-ask-scope-noun");
    const tail = el.querySelector<HTMLElement>(".note-ask-scope-tail");
    const name =
      el.querySelector<HTMLElement>(".note-ask-scope-name") ??
      el.querySelector<HTMLElement>(".truncate");
    const boxRect = box?.getBoundingClientRect();
    const sendRect = send?.getBoundingClientRect();
    const noteRect = note?.getBoundingClientRect();
    const scopeRect = el.getBoundingClientRect();
    const modeRect = mode?.getBoundingClientRect();
    const midY = (rect: DOMRect) => (rect.top + rect.bottom) / 2;
    const row1Els = [note, el].filter((node): node is HTMLElement => Boolean(node));
    const row2Els = [agent, model, mode].filter((node): node is HTMLElement => Boolean(node));
    const allRects = [...row1Els, ...row2Els].map((node) => node.getBoundingClientRect());
    const rows = under?.dataset.rows === "2" ? 2 : 1;

    const agentNameW = agentText ? agentText.getBoundingClientRect().width : 0;
    const agentMarkOnly = Boolean(agentText && agentNameW <= 1);
    const agentClipped = Boolean(
      agentText && !agentMarkOnly && agentText.scrollWidth > agentText.clientWidth + 1,
    );

    const noteTitle = noteText?.textContent ?? "";
    const noteTextW = noteText ? noteText.getBoundingClientRect().width : 0;
    const noteIconOnly = Boolean(noteText && noteTextW <= 1);
    const noteClipped = Boolean(
      noteText && !noteIconOnly && noteText.scrollWidth > noteText.clientWidth + 1,
    );
    const noteMinVar = under
      ? Number.parseFloat(under.style.getPropertyValue("--note-ask-note-min"))
      : Number.NaN;
    const noteLetters = countLetters(noteTitle);
    const noteFloorPrefix = noteLetters > 8 ? prefixWithLetters(noteTitle, 8) : null;
    const noteFloorOk =
      noteIconOnly ||
      !noteClipped ||
      (noteFloorPrefix !== null && prefixFitsBeforeEllipsis(noteText ?? null, noteFloorPrefix));
    const noteAtFloorOrIcon =
      noteIconOnly ||
      noteLetters <= 8 ||
      (!Number.isNaN(noteMinVar) && (noteRect?.width ?? 0) <= noteMinVar + 2);

    const scopeFixed = el.hasAttribute("data-scope-fixed");
    const nounHidden = Boolean(noun && noun.getBoundingClientRect().width <= 1);
    const tailHidden = Boolean(tail && getComputedStyle(tail).display === "none");
    const scopeHeadText = name?.textContent ?? "";
    const scopeFullText = scopeHeadText + (tail?.textContent ?? "");
    const scopeLetters = countLetters(scopeFullText);
    const nameClipped = Boolean(name && name.scrollWidth > name.clientWidth + 1);
    const scopeMinVar = under
      ? Number.parseFloat(under.style.getPropertyValue("--note-ask-scope-min"))
      : Number.NaN;
    const scopeFloorPrefix =
      !scopeFixed && scopeLetters > 12 && countLetters(scopeHeadText) > 6
        ? prefixWithLetters(scopeHeadText, 6)
        : null;
    const scopeFloorOk =
      !nameClipped ||
      (scopeFloorPrefix !== null && prefixFitsBeforeEllipsis(name ?? null, scopeFloorPrefix));
    const scopeAtFloor =
      scopeFixed ||
      scopeLetters <= 12 ||
      (!Number.isNaN(scopeMinVar) && scopeRect.width <= scopeMinVar + 2);

    const modelLabel = modelText?.textContent ?? "";
    const modelNameW = modelText ? modelText.getBoundingClientRect().width : 0;
    const modelArrowOnly = Boolean(modelText && modelNameW <= 1);
    const modelClipped = Boolean(
      modelText && !modelArrowOnly && modelText.scrollWidth > modelText.clientWidth + 1,
    );
    const modelPrefix = modelFloor(modelLabel);
    const modelFloorOk =
      modelArrowOnly ||
      !modelClipped ||
      (modelPrefix !== null && prefixFitsBeforeEllipsis(modelText ?? null, modelPrefix));

    const row1Rects = row1Els.map((node) => node.getBoundingClientRect());
    const row2Rects = row2Els.map((node) => node.getBoundingClientRect());
    const row1Aligned = Boolean(
      noteRect && row1Rects.every((rect) => Math.abs(midY(rect) - midY(noteRect)) <= 3),
    );
    const row2Anchor = row2Rects[0];
    const row2Aligned = Boolean(
      !row2Anchor || row2Rects.every((rect) => Math.abs(midY(rect) - midY(row2Anchor)) <= 3),
    );
    const twoRowStacked = Boolean(
      row1Aligned &&
        row2Aligned &&
        (!row2Anchor || !noteRect || row2Anchor.top >= noteRect.bottom - 1),
    );
    const sameLine = Boolean(
      noteRect && allRects.every((rect) => Math.abs(midY(rect) - midY(noteRect)) <= 3),
    );

    return {
      rows,
      fit: under?.dataset.fit ?? "",
      trim: under?.dataset.fitTrim ?? "",
      fitR1: under?.dataset.fitR1 ?? "",
      fitR2: under?.dataset.fitR2 ?? "",
      rowOverflowsScroll: Boolean(under && under.scrollWidth > under.clientWidth + 1),
      modeEndDiff: modeRect && sendRect ? Math.abs(modeRect.right - sendRect.right) : 0,
      widths: {
        box: Math.round(boxRect?.width ?? 0),
        note: Math.round(noteRect?.width ?? 0),
        scope: Math.round(scopeRect.width),
        agent: Math.round(agent?.getBoundingClientRect().width ?? 0),
        model: Math.round(model?.getBoundingClientRect().width ?? 0),
        mode: Math.round(modeRect?.width ?? 0),
      },
      hasAgent: Boolean(agent),
      hasModelAndMode: Boolean(model && mode),
      sameLine,
      twoRowStacked,
      overflowsBox: Boolean(boxRect && allRects.some((rect) => rect.right > boxRect.right + 1)),
      agentMarkOnly,
      agentClipped,
      noteIconOnly,
      noteTooltip: note?.getAttribute("title") ?? "",
      noteTitle,
      noteClipped,
      noteFloorOk,
      noteAtFloorOrIcon,
      scopeFixed,
      scopeLetters,
      scopeTooltip: el.getAttribute("title") ?? "",
      scopeAriaLabel: el.getAttribute("aria-label") ?? "",
      nounHidden,
      tailHidden,
      suffixClipped: suffixes.some((s) => s.scrollWidth > s.clientWidth + 1),
      tailClipped: Boolean(tail && tail.scrollWidth > tail.clientWidth + 1),
      nameClipped,
      scopeFloorOk,
      scopeAtFloor,
      modelArrowOnly,
      modelTooltip: model?.getAttribute("title") ?? "",
      modelAriaLabel: model?.getAttribute("aria-label") ?? "",
      modelClipped,
      modelFloorOk,
    };
  });

  if (theme === "light") {
    const desc =
      layout.rows === 2
        ? `rows=2 r1=${layout.fitR1} r2=${layout.fitR2}`
        : `fit=${layout.fit}${layout.trim ? `:${layout.trim}` : ""}`;
    console.log(
      `[row-widths] ${item.slug} ${language} ${width}px ${desc} ` +
        `box=${layout.widths.box} note=${layout.widths.note} scope=${layout.widths.scope} ` +
        `agent=${layout.widths.agent} model=${layout.widths.model} mode=${layout.widths.mode} ` +
        `cut=[n:${layout.noteIconOnly ? "icon" : layout.noteClipped ? "1" : "0"},s:${layout.nounHidden ? "short" : layout.nameClipped ? "1" : "0"},m:${layout.modelArrowOnly ? "arrow" : layout.modelClipped ? "1" : "0"}]`,
    );
  }
  const tag = `${item.slug} ${language} ${width}`;
  expect(layout.hasAgent, `${tag} shows AI program`).toBe(true);
  if (!item.walled) {
    expect(layout.hasModelAndMode, `${tag} shows model and mode`).toBe(true);
  }
  if (layout.rows === 2) {
    expect(layout.twoRowStacked, `${tag} two cleanly stacked rows`).toBe(true);
  } else {
    expect(layout.sameLine, `${tag} same line`).toBe(true);
  }
  if (options.expectedRows !== undefined) {
    expect(layout.rows, `${tag} expected row count`).toBe(options.expectedRows);
  }
  if (layout.hasModelAndMode) {
    expect(layout.modeEndDiff, `${tag} mode ends where Send ends`).toBeLessThanOrEqual(1.5);
  }
  expect(layout.overflowsBox, `${tag} no overflow`).toBe(false);
  expect(layout.rowOverflowsScroll, `${tag} row scrollWidth <= clientWidth`).toBe(false);
  // The step a width reaches depends on how wide the system's font is: these are Linux's.
  if (options.expectedFit !== undefined && process.platform === "linux") {
    expect(layout.fit, `${tag} keeps expected data-fit`).toBe(options.expectedFit);
  }
  // Program is never a cut stub ("Cl…"); whole name or mark alone.
  expect(layout.agentClipped, `${tag} program never a cut stub`).toBe(false);
  // Kept endings are never hidden or cut; fixed words never cut.
  expect(layout.tailHidden, `${tag} ending stays visible`).toBe(false);
  expect(layout.suffixClipped, `${tag} left-out suffix intact`).toBe(false);
  expect(layout.tailClipped, `${tag} kept ending intact`).toBe(false);
  if (layout.nounHidden) {
    expect(layout.rows, `${tag} noun drops only in two-row mode`).toBe(2);
    expect(layout.scopeTooltip, `${tag} full left-out words in tooltip`).toContain(
      item.label(language),
    );
  }
  if (layout.scopeFixed) {
    expect(layout.nameClipped, `${tag} fixed scope words never cut`).toBe(false);
  }
  // Readable floors: no visible name is shorter than its character floor unless whole or icon/arrow-only.
  expect(layout.noteFloorOk, `${tag} Note keeps >=8-letter floor or icon alone`).toBe(true);
  expect(
    layout.scopeFloorOk,
    `${tag} Scope keeps >=6-letter start + ending (or whole if <=12)`,
  ).toBe(true);
  expect(layout.modelFloorOk, `${tag} Model keeps first-word / >=6-letter floor`).toBe(true);
  if (!layout.scopeFixed && layout.scopeLetters <= 12) {
    expect(layout.nameClipped, `${tag} <=12-letter Folder/Document stays whole`).toBe(false);
  }
  if (layout.nameClipped) {
    expect(layout.scopeTooltip, `${tag} scope tooltip holds full name`).toContain(
      item.label(language),
    );
  }
  if (layout.modelArrowOnly) {
    expect(layout.modelTooltip.length, `${tag} model tooltip holds full name`).toBeGreaterThan(0);
    expect(layout.modelAriaLabel.length, `${tag} model aria-label holds full name`).toBeGreaterThan(
      0,
    );
  }
  // Strict give-way order inside 1 row, or independently inside Row 1 and Row 2.
  if (layout.rows === 1) {
    if (layout.noteClipped) {
      expect(layout.agentMarkOnly, `${tag} agent at mark before Note cuts`).toBe(true);
    }
    if (layout.nameClipped && !layout.scopeFixed) {
      expect(layout.agentMarkOnly, `${tag} agent at mark before Scope cuts`).toBe(true);
      expect(layout.noteAtFloorOrIcon, `${tag} Note at floor or icon before Scope cuts`).toBe(true);
    }
    if (layout.modelClipped) {
      expect(layout.agentMarkOnly, `${tag} agent at mark before Model cuts`).toBe(true);
      expect(layout.noteAtFloorOrIcon, `${tag} Note at floor or icon before Model cuts`).toBe(true);
      expect(layout.scopeAtFloor, `${tag} Scope at floor before Model cuts`).toBe(true);
    }
    if (layout.noteIconOnly) {
      expect(layout.fit, `${tag} Note icon-only only in step 5`).toBe("note-icon");
      expect(layout.agentMarkOnly, `${tag} agent at mark when Note is icon-only`).toBe(true);
      expect(layout.noteTooltip, `${tag} full Note title stays in tooltip`).toBe(layout.noteTitle);
    }
  } else {
    if (layout.nameClipped && !layout.scopeFixed) {
      expect(
        layout.noteAtFloorOrIcon,
        `${tag} row 1: Note at floor or icon before Scope cuts`,
      ).toBe(true);
    }
    if (layout.modelClipped || layout.modelArrowOnly) {
      expect(layout.agentMarkOnly, `${tag} row 2: agent at mark before Model cuts`).toBe(true);
    }
    if (layout.noteIconOnly) {
      expect(layout.noteTooltip, `${tag} full Note title stays in tooltip`).toBe(layout.noteTitle);
    }
  }
  if (options.everydayWholeAt1440 && width >= 1440) {
    expect(layout.rows, `${tag} everyday stays 1 row at 1440`).toBe(1);
    expect(layout.noteClipped, `${tag} everyday note whole`).toBe(false);
    expect(layout.noteIconOnly, `${tag} everyday note not collapsed to icon`).toBe(false);
    expect(layout.nameClipped, `${tag} everyday scope whole`).toBe(false);
    expect(layout.modelClipped, `${tag} everyday model whole`).toBe(false);
  }
}

test("Note box scope chip matches effective scope across all 8 cases and captures stills (#4392)", async () => {
  test.setTimeout(CAPTURING ? 360_000 : 180_000);
  const dataDir = await createDataFolder();
  const sources = await createDataFolder();
  const { app, window } = await launchWithOwnAi(dataDir, {
    computerSound: "silent",
    transcriber: {
      live: true,
      lines: ["The harbour timetable moves up by fifteen minutes next Monday."],
    },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window, [ALL_SHARED_ID]);

    const docAPath = join(sources, "AlphaSpec.md");
    const docBPath = join(sources, "BetaSpec.md");
    const docWallPath = join(sources, "WallBrief.md");
    const docLongPath = join(
      sources,
      "Annual Maritime Operations and Port Expansion Report 2026.md",
    );
    const docZhPath = join(sources, "ZhPortReport.md");
    await writeFile(docAPath, "# Alpha Spec\n\nAlpha requirements for the harbour crossing.\n");
    await writeFile(docBPath, "# Beta Spec\n\nBeta timetable and vessel maintenance notes.\n");
    await writeFile(docWallPath, "# Client Wall\n\nConfidential client terms kept inside.\n");
    await writeFile(
      docLongPath,
      "# Annual Maritime Operations\n\nPort expansion review for 2026.\n",
    );
    await writeFile(docZhPath, "# 港口运营复盘\n\n海事物流与港口运营年度复盘摘要。\n");

    const setup = await window.evaluate(
      async ({ docAPath: a, docBPath: b, docWallPath: w, docLongPath: longDoc, docZhPath: zh }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.updateSettings({ device: { meetingNoticeAccepted: true } });
        const folderA = await core.createLibraryGroup({ name: "Project A", description: "" });
        const folderB = await core.createLibraryGroup({ name: "Project B", description: "" });
        const longFolder = await core.createLibraryGroup({
          name: "Maritime Logistics and Port Operations Review 2026",
          description: "",
        });
        const zhFolder = await core.createLibraryGroup({
          name: "海事物流与港口运营年度复盘报告",
          description: "",
        });
        const emptyFolder = await core.createLibraryGroup({
          name: "Empty Folder",
          description: "",
        });
        const wall = await core.createLibraryGroup({
          name: "Client Wall",
          description: "",
          keepInside: true,
        });
        const wallSub = await core.createLibraryGroup({
          name: "Wall Sub",
          description: "",
          parentId: wall.id,
        });
        await core.connectAgent({
          name: "Claude Wall",
          client: "claude-code",
          folderIds: [wall.id],
          propose: true,
        });
        const addedA = await core.addDocuments([a], { groupId: folderA.id });
        const addedB = await core.addDocuments([b], { groupId: folderB.id });
        const addedLong = await core.addDocuments([longDoc], { groupId: longFolder.id });
        await core.addDocuments([zh], { groupId: zhFolder.id });
        await core.addDocuments([w], { groupId: wall.id });

        const meeting = await core.createMeeting({ folderId: null });
        await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
        return {
          folderAId: folderA.id,
          folderBId: folderB.id,
          longFolderId: longFolder.id,
          zhFolderId: zhFolder.id,
          emptyFolderId: emptyFolder.id,
          wallId: wall.id,
          wallSubId: wallSub.id,
          docAId: addedA.documents[0]?.id ?? "",
          docBId: addedB.documents[0]?.id ?? "",
          docLongId: addedLong.documents[0]?.id ?? "",
          docLongName: addedLong.documents[0]?.name ?? "",
          meetingId: meeting.id,
          meetingMindId: meeting.mindId,
        };
      },
      { docAPath, docBPath, docWallPath, docLongPath, docZhPath },
    );

    await expect
      .poll(
        () =>
          window.evaluate(async (id) => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await core.listMeetings()).find((m) => m.id === id)?.transcript?.lines ?? 0;
          }, setup.meetingId),
        { timeout: 35_000 },
      )
      .toBeGreaterThan(0);

    const transcriptName = await window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const stopped = await core.stopMeeting(id);
      const doc = (await core.listDocuments()).find(
        (each) => each.id === stopped.transcript?.documentId,
      );
      return doc?.name ?? "";
    }, setup.meetingId);
    expect(transcriptName.length).toBeGreaterThan(0);
    await expectReadyDocuments(window, 6);

    const noteFolder = await writeNote(
      window,
      "Project A working note",
      [{ text: "Notes inside Project A." }],
      { folderId: setup.folderAId },
    );
    const noteEmpty = await writeNote(
      window,
      "Empty folder note",
      [{ text: "Notes inside Empty Folder." }],
      { folderId: setup.emptyFolderId },
    );
    const noteTop = await writeNote(window, "Top level note", [{ text: "Unfiled working note." }]);
    const noteWall = await writeNote(
      window,
      "Client wall note",
      [{ text: "Confidential client work." }],
      { folderId: setup.wallId },
    );
    const noteWallSub = await writeNote(
      window,
      "Wall sub-folder note",
      [{ text: "Sub-folder work inside Client Wall." }],
      { folderId: setup.wallSubId },
    );
    const noteChosenDocs = await writeNote(window, "Chosen documents note", [
      { text: "Summary drawn from two chosen Documents." },
    ]);
    await saveNoteScope(window, noteChosenDocs, {
      folderIds: [],
      tagIds: [],
      documentIds: [setup.docAId, setup.docBId],
    });
    const noteSavedFolder = await writeNote(
      window,
      "Saved folder note",
      [{ text: "Filed in Project A with Project B scope." }],
      { folderId: setup.folderAId },
    );
    await saveNoteScope(window, noteSavedFolder, {
      folderIds: [setup.folderBId],
      tagIds: [],
      documentIds: [],
    });
    const noteLongFolder = await writeNote(
      window,
      "Harbour quarterly summary",
      [{ text: "Notes inside a long Folder name." }],
      { folderId: setup.longFolderId },
    );
    const noteLongDoc = await writeNote(window, "Harbour quarterly summary", [
      { text: "Notes scoped to one long Document." },
    ]);
    await saveNoteScope(window, noteLongDoc, {
      folderIds: [],
      tagIds: [],
      documentIds: [setup.docLongId],
    });
    const noteLongTitle = await writeNote(
      window,
      "Quarterly Maritime Operations and Berth Allocation Review Notes for Harbour Terminal 2026",
      [{ text: "Long Note title to test final give-way step." }],
      { folderId: setup.folderAId },
    );
    const noteZh = await writeNote(
      window,
      "港口季度运营会议纪要与排班汇总",
      [{ text: "中文笔记与中文文件夹的底部行宽度测试。" }],
      { folderId: setup.zhFolderId },
    );

    // Run one request so Claude Code populates its model and mode pills on the combined row.
    const warmupNote = await writeNote(window, "Warmup note", [{ text: "Warmup." }]);
    await openNote(window, warmupNote);
    const focusedAsk = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask"]',
    );
    const focusedModel = focusedAsk.locator(
      '[data-testid="note-ask-model"], [data-testid="note-ask-model-only"]',
    );
    await focusedAsk.getByTestId("note-ask-input").fill("Warmup");
    await pointAndClick(window, focusedAsk.getByTestId("note-ask-send"));
    await expect(focusedModel).toBeVisible({ timeout: 30_000 });
    await expect(focusedAsk.getByTestId("note-ask-mode-choice")).toBeVisible({ timeout: 30_000 });
    await expect(focusedAsk.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 30_000 });

    const cases: ScopeRowCase[] = [
      {
        slug: "01-folder-with-docs",
        mindId: noteFolder,
        kind: "folder",
        walled: false,
        removable: true,
        label: () => "Project A",
      },
      {
        slug: "02-empty-folder",
        mindId: noteEmpty,
        kind: "all",
        walled: false,
        removable: false,
        label: (lang) =>
          lang === "zh-CN" ? "全部文档 · 已排除 1 个文件夹" : "All Documents · 1 Folder left out",
      },
      {
        slug: "03-top-level",
        mindId: noteTop,
        kind: "all",
        walled: false,
        removable: false,
        label: (lang) =>
          lang === "zh-CN" ? "全部文档 · 已排除 1 个文件夹" : "All Documents · 1 Folder left out",
      },
      {
        slug: "04-walled-folder",
        mindId: noteWall,
        kind: "folder",
        walled: true,
        removable: false,
        label: () => "Client Wall",
      },
      {
        slug: "05-walled-subfolder",
        mindId: noteWallSub,
        kind: "folder",
        walled: true,
        removable: false,
        label: () => "Client Wall",
      },
      {
        slug: "06-unfiled-meeting",
        mindId: setup.meetingMindId,
        kind: "document",
        walled: false,
        removable: true,
        label: () => transcriptName,
      },
      {
        slug: "07-chosen-docs",
        mindId: noteChosenDocs,
        kind: "documents",
        walled: false,
        removable: true,
        label: (lang) => (lang === "zh-CN" ? "2 个文档" : "2 Documents"),
      },
      {
        slug: "08-saved-folder",
        mindId: noteSavedFolder,
        kind: "folder",
        walled: false,
        removable: true,
        label: () => "Project B",
      },
      {
        slug: "09-long-folder",
        mindId: noteLongFolder,
        kind: "folder",
        walled: false,
        removable: true,
        label: () => "Maritime Logistics and Port Operations Review 2026",
      },
      {
        slug: "10-long-document",
        mindId: noteLongDoc,
        kind: "document",
        walled: false,
        removable: true,
        label: () => setup.docLongName,
      },
      {
        slug: "11-long-note",
        mindId: noteLongTitle,
        kind: "folder",
        walled: false,
        removable: true,
        label: () => "Project A",
      },
      {
        slug: "12-zh-note-and-folder",
        mindId: noteZh,
        kind: "folder",
        walled: false,
        removable: true,
        label: () => "海事物流与港口运营年度复盘报告",
      },
    ];

    const languages: ("en" | "zh-CN")[] = ["en", "zh-CN"];
    const themes: ("light" | "dark")[] = CAPTURING ? ["light", "dark"] : ["light"];
    const sizes: readonly [number, number][] = CAPTURING
      ? [
          [1440, 900],
          [900, 760],
        ]
      : [[1440, 900]];

    for (const language of languages) {
      await setLanguage(window, language);
      for (const theme of themes) {
        await setAppearance(window, theme);
        for (const [width, height] of sizes) {
          await setWindowSize(app, window, width, height);
          for (const item of cases) {
            await openNote(window, item.mindId);
            const chip = focusedScopeChip(window);
            await expect(chip).toBeVisible();
            await expect(chip).toHaveText(item.label(language));
            await expect(chip).toHaveAttribute("data-scope-kind", item.kind);
            if (item.walled) {
              await expect(chip).toHaveAttribute("data-walled", "");
            } else {
              await expect(chip).not.toHaveAttribute("data-walled");
            }
            if (item.removable) {
              await expect(focusedScopeRemove(window)).toBeVisible();
            } else {
              await expect(focusedScopeRemove(window)).toHaveCount(0);
            }
            if (!item.walled) {
              await expect(focusedModel).toBeVisible();
              await expect(focusedAsk.getByTestId("note-ask-mode-choice")).toBeVisible();
            }
            const expectedFitByCase: Record<string, string> = {
              "01-folder-with-docs:en:1440": "full",
              "02-empty-folder:en:1440": "agent-mark",
              "03-top-level:en:1440": "agent-mark",
              "04-walled-folder:en:1440": "full",
              "05-walled-subfolder:en:1440": "full",
              "07-chosen-docs:en:1440": "full",
              "08-saved-folder:en:1440": "full",
              "09-long-folder:en:1440": "cut-scope",
              "10-long-document:en:1440": "cut-scope",
              "11-long-note:en:1440": "cut-note",
              "12-zh-note-and-folder:en:1440": "cut-scope",
              "01-folder-with-docs:en:900": "agent-mark",
              "02-empty-folder:en:900": "note-icon",
              "03-top-level:en:900": "note-icon",
              "04-walled-folder:en:900": "full",
              "05-walled-subfolder:en:900": "full",
            };
            const isMeetingAt900 = item.slug === "06-unfiled-meeting" && width === 900;
            await assertRowOrderAndFloors(chip, item, language, theme, width, {
              everydayWholeAt1440: item.slug === "02-empty-folder" || item.slug === "03-top-level",
              expectedFit: expectedFitByCase[`${item.slug}:${language}:${width}`],
              expectedRows: isMeetingAt900 && process.platform !== "win32" ? 2 : undefined,
            });
            if (CAPTURING) {
              await capture(window, `scope-${item.slug}-${language}-${theme}-${width}`);
            }
          }
        }
      }
    }

    // Meeting Note at 900 px with a short (<=12-letter) scope name ("Project A"): fits on 1 row
    // in the narrow 416 px meeting box without splitting and keeps "Project A" whole.
    await saveNoteScope(window, setup.meetingMindId, {
      folderIds: [setup.folderAId],
      tagIds: [],
      documentIds: [],
    });
    const shortMeetingCase: ScopeRowCase = {
      slug: "06b-meeting-short-scope",
      mindId: setup.meetingMindId,
      kind: "folder",
      walled: false,
      removable: true,
      label: () => "Project A",
    };
    await setWindowSize(app, window, 900, 760);
    for (const language of languages) {
      await setLanguage(window, language);
      for (const theme of themes) {
        await setAppearance(window, theme);
        await openNote(window, setup.meetingMindId);
        const chip = focusedScopeChip(window);
        await expect(chip).toBeVisible();
        await expect(chip).toHaveText("Project A");
        const boxWidth = await chip.evaluate((el) =>
          Math.round(
            el.closest('[data-testid="note-ask-box"]')?.getBoundingClientRect().width ?? 0,
          ),
        );
        expect(
          boxWidth,
          `06b-meeting-short-scope ${language} 900 narrow meeting box`,
        ).toBeLessThanOrEqual(440);
        await assertRowOrderAndFloors(chip, shortMeetingCase, language, theme, 900);
        if (CAPTURING) {
          await capture(window, `scope-06b-meeting-short-scope-${language}-${theme}-900`);
        }
      }
    }
    await saveNoteScope(window, setup.meetingMindId, null);

    // Space before a middle-cut boundary ("Harbour Standup" and "Harbour Operations Meeting Q4")
    // stays visible when uncut (not collapsed to "HarbourStandup") and cuts cleanly when constrained.
    const spaceFolders = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const standup = await core.createLibraryGroup({ name: "Harbour Standup", description: "" });
      const longSpace = await core.createLibraryGroup({
        name: "Harbour Operations Meeting Q4",
        description: "",
      });
      return { standupId: standup.id, longSpaceId: longSpace.id };
    });
    const measureSpaceAtCut = async (chip: ReturnType<Page["locator"]>) =>
      chip.evaluate((el) => {
        const nameEl = el.querySelector<HTMLElement>(".note-ask-scope-name");
        const tailEl = el.querySelector<HTMLElement>(".note-ask-scope-tail");
        const headText = nameEl?.firstChild;
        const tailText = tailEl?.firstChild;
        if (
          !nameEl ||
          !tailEl ||
          !headText ||
          !tailText ||
          headText.nodeType !== Node.TEXT_NODE ||
          tailText.nodeType !== Node.TEXT_NODE
        ) {
          return { head: "", tail: "", gapPx: 0, clipped: false };
        }
        const head = headText.textContent ?? "";
        const tail = tailText.textContent ?? "";
        const lastNonSpace = head.trimEnd().length - 1;
        const rHead = document.createRange();
        rHead.setStart(headText, Math.max(0, lastNonSpace));
        rHead.setEnd(headText, Math.max(1, lastNonSpace + 1));
        const rTail = document.createRange();
        rTail.setStart(tailText, 0);
        rTail.setEnd(tailText, 1);
        const gapPx = rTail.getBoundingClientRect().left - rHead.getBoundingClientRect().right;
        const clipped = nameEl.scrollWidth > nameEl.clientWidth + 1;
        return { head, tail, gapPx, clipped };
      });

    await setLanguage(window, "en");
    await setAppearance(window, "light");
    await setWindowSize(app, window, 1440, 900);
    await saveNoteScope(window, noteSavedFolder, {
      folderIds: [spaceFolders.standupId],
      tagIds: [],
      documentIds: [],
    });
    await openNote(window, noteSavedFolder);
    const standupChip = focusedScopeChip(window);
    await expect(standupChip).toHaveText("Harbour Standup");
    const standupGap = await measureSpaceAtCut(standupChip);
    expect(standupGap.head).toBe("Harbour ");
    expect(standupGap.tail).toBe("Standup");
    expect(standupGap.clipped).toBe(false);
    expect(
      standupGap.gapPx,
      "space between Harbour and Standup stays visible",
    ).toBeGreaterThanOrEqual(2);
    if (CAPTURING) {
      await capture(window, "scope-13-space-at-cut-standup-en-light-1440");
    }

    await saveNoteScope(window, noteSavedFolder, {
      folderIds: [spaceFolders.longSpaceId],
      tagIds: [],
      documentIds: [],
    });
    await expect(standupChip).toHaveText("Harbour Operations Meeting Q4");
    const longSpaceUncut = await measureSpaceAtCut(standupChip);
    expect(longSpaceUncut.head).toBe("Harbour Operations ");
    expect(longSpaceUncut.tail).toBe("Meeting Q4");
    expect(
      longSpaceUncut.gapPx,
      "space before cut stays visible when uncut",
    ).toBeGreaterThanOrEqual(2);

    await saveNoteScope(window, setup.meetingMindId, {
      folderIds: [spaceFolders.longSpaceId],
      tagIds: [],
      documentIds: [],
    });
    await setWindowSize(app, window, 900, 760);
    await openNote(window, setup.meetingMindId);
    const cutSpaceChip = focusedScopeChip(window);
    await expect(cutSpaceChip).toHaveText("Harbour Operations Meeting Q4");
    const longSpaceCut = await measureSpaceAtCut(cutSpaceChip);
    if (longSpaceCut.clipped) {
      expect(longSpaceCut.head).toBe("Harbour Operations ");
      expect(longSpaceCut.tail).toBe("Meeting Q4");
    } else {
      expect(longSpaceCut.gapPx, "space stays visible on 2-row layout").toBeGreaterThanOrEqual(2);
    }
    if (CAPTURING) {
      await capture(window, "scope-13-space-at-cut-en-light-900");
    }
    await saveNoteScope(window, setup.meetingMindId, null);
    await saveNoteScope(window, noteSavedFolder, {
      folderIds: [setup.folderBId],
      tagIds: [],
      documentIds: [],
    });

    // Verify clicking × widens both a Folder Note and an unfiled meeting Note to All Documents.
    await setLanguage(window, "en");
    await setAppearance(window, "light");
    await setWindowSize(app, window, 1440, 900);

    await openNote(window, noteFolder);
    await pointAndClick(window, focusedScopeRemove(window));
    await expect(focusedScopeChip(window)).toHaveAttribute("data-scope-kind", "all");
    await expect(focusedScopeChip(window)).toHaveText("All Documents · 1 Folder left out");
    await expect(focusedScopeRemove(window)).toHaveCount(0);
    if (CAPTURING) {
      await capture(window, "scope-09-after-remove-en-light-1440");
    }

    await openNote(window, setup.meetingMindId);
    await pointAndClick(window, focusedScopeRemove(window));
    await expect(focusedScopeChip(window)).toHaveAttribute("data-scope-kind", "all");
    await expect(focusedScopeChip(window)).toHaveText("All Documents · 1 Folder left out");
    await expect(focusedScopeRemove(window)).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(sources);
  }
});

test("Note box keeps readable floors for a single-word model (gemini-4-neon) and zh-CN names (#4392, #4442)", async () => {
  test.setTimeout(CAPTURING ? 240_000 : 120_000);
  const dataDir = await createDataFolder();
  const sources = await createDataFolder();
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: {
      INCARNAMIND_DRIVER_MODEL: "gemini-4-neon",
    },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window, [ALL_SHARED_ID]);

    const docPath = join(sources, "HarbourMemo.md");
    const docZhPath = join(sources, "ZhPortMemo.md");
    const wallPath = join(sources, "WallMemo.md");
    await writeFile(docPath, "# Harbour Memo\n\nOperational schedule.\n");
    await writeFile(docZhPath, "# 港口运营备忘\n\n年度复盘摘要。\n");
    await writeFile(wallPath, "# Wall Memo\n\nConfidential terms.\n");

    const setup = await window.evaluate(
      async ({ docPath: d, docZhPath: zh, wallPath: w }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const longFolder = await core.createLibraryGroup({
          name: "Maritime Logistics and Port Operations Review 2026",
          description: "",
        });
        const zhFolder = await core.createLibraryGroup({
          name: "海事物流与港口运营年度复盘报告",
          description: "",
        });
        const wall = await core.createLibraryGroup({
          name: "Client Wall",
          description: "",
          keepInside: true,
        });
        await core.addDocuments([d], { groupId: longFolder.id });
        await core.addDocuments([zh], { groupId: zhFolder.id });
        await core.addDocuments([w], { groupId: wall.id });
        return { longFolderId: longFolder.id, zhFolderId: zhFolder.id };
      },
      { docPath, docZhPath, wallPath },
    );
    await expectReadyDocuments(window, 3);

    const noteTop = await writeNote(window, "Top level note", [{ text: "Unfiled note." }]);
    const noteLongFolder = await writeNote(
      window,
      "Harbour quarterly summary",
      [{ text: "Long folder with single-word model." }],
      { folderId: setup.longFolderId },
    );
    const noteZh = await writeNote(
      window,
      "港口季度运营会议纪要与排班汇总",
      [{ text: "中文笔记与长单词模型测试。" }],
      { folderId: setup.zhFolderId },
    );

    const warmupNote = await writeNote(window, "Warmup note", [{ text: "Warmup." }]);
    await openNote(window, warmupNote);
    const focusedAsk = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask"]',
    );
    const focusedModel = focusedAsk.locator(
      '[data-testid="note-ask-model"], [data-testid="note-ask-model-only"]',
    );
    await focusedAsk.getByTestId("note-ask-input").fill("Warmup");
    await pointAndClick(window, focusedAsk.getByTestId("note-ask-send"));
    await expect(focusedModel).toHaveText("gemini-4-neon", { timeout: 30_000 });
    await expect(focusedAsk.getByTestId("note-ask-mode-choice")).toBeVisible({ timeout: 30_000 });
    await expect(focusedAsk.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 30_000 });

    const cases: ScopeRowCase[] = [
      {
        slug: "13-gemini-top-level",
        mindId: noteTop,
        kind: "all",
        walled: false,
        removable: false,
        label: (lang) =>
          lang === "zh-CN" ? "全部文档 · 已排除 1 个文件夹" : "All Documents · 1 Folder left out",
      },
      {
        slug: "14-gemini-long-folder",
        mindId: noteLongFolder,
        kind: "folder",
        walled: false,
        removable: true,
        label: () => "Maritime Logistics and Port Operations Review 2026",
      },
      {
        slug: "15-gemini-zh-names",
        mindId: noteZh,
        kind: "folder",
        walled: false,
        removable: true,
        label: () => "海事物流与港口运营年度复盘报告",
      },
    ];

    const languages: ("en" | "zh-CN")[] = ["en", "zh-CN"];
    const themes: ("light" | "dark")[] = CAPTURING ? ["light", "dark"] : ["light"];
    const sizes: readonly [number, number][] = CAPTURING
      ? [
          [1440, 900],
          [900, 760],
        ]
      : [
          [1440, 900],
          [900, 760],
        ];

    for (const language of languages) {
      await setLanguage(window, language);
      for (const theme of themes) {
        await setAppearance(window, theme);
        for (const [width, height] of sizes) {
          await setWindowSize(app, window, width, height);
          for (const item of cases) {
            await openNote(window, item.mindId);
            const chip = focusedScopeChip(window);
            await expect(chip).toBeVisible();
            await expect(chip).toHaveText(item.label(language));
            await expect(focusedModel).toHaveText("gemini-4-neon");
            const expectedGeminiFit: Record<string, string> = {
              "13-gemini-top-level:en:1440": "agent-mark",
              "14-gemini-long-folder:en:1440": "cut-scope",
              "15-gemini-zh-names:en:1440": "cut-scope",
              "13-gemini-top-level:en:900": "note-icon",
              "14-gemini-long-folder:en:900": "cut-model",
              "15-gemini-zh-names:en:900": "note-icon",
              "13-gemini-top-level:zh-CN:1440": "agent-mark",
              "14-gemini-long-folder:zh-CN:1440": "cut-scope",
              "15-gemini-zh-names:zh-CN:1440": "cut-scope",
              "13-gemini-top-level:zh-CN:900": "note-icon",
              "14-gemini-long-folder:zh-CN:900": "cut-model",
              "15-gemini-zh-names:zh-CN:900": "note-icon",
            };
            await assertRowOrderAndFloors(chip, item, language, theme, width, {
              expectedFit: expectedGeminiFit[`${item.slug}:${language}:${width}`],
            });
            if (CAPTURING) {
              await capture(window, `scope-${item.slug}-${language}-${theme}-${width}`);
            }
          }
        }
      }
    }
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(sources);
  }
});

// protects=conversation column at 328 px and 360 px plus full-width box split cleanly into two 28px rows with All Documents and 2 Folders left out in EN and zh-CN, dropping only the left-out noun at 328 px while keeping full words in tooltip and aria-label (#4392, #4442); fails_when=the row overflows the 328 px or 360 px column, fails to drop the left-out noun at 328 px, or clips mode past Send
test("Note column at 328 and 360 px and full width fits All Documents and 2 Folders left out in EN and zh-CN (#4392)", async () => {
  test.setTimeout(CAPTURING ? 300_000 : 240_000);
  const dataDir = await createDataFolder();
  const sources = await createDataFolder();
  const { app, window } = await launchWithOwnAi(dataDir);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window, [ALL_SHARED_ID]);

    const docPath = join(sources, "HarbourGuide.md");
    await writeFile(docPath, "# Harbour Guide\n\nBerth schedules and tide notes.\n");
    await window.evaluate(async (file) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.addDocuments([file]);
    }, docPath);
    await expectReadyDocuments(window, 1);

    const noteTop = await writeNote(window, "Top level note", [
      { text: "Column width and scope chip verification." },
    ]);
    await openNote(window, noteTop);

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const footAsk = group.getByTestId("note-ask");
    const footModel = footAsk.locator(
      '[data-testid="note-ask-model"], [data-testid="note-ask-model-only"]',
    );
    await footAsk.getByTestId("note-ask-input").fill("Warmup");
    await pointAndClick(window, footAsk.getByTestId("note-ask-send"));
    await expect(footModel).toBeVisible({ timeout: 30_000 });
    await expect(footAsk.getByTestId("note-ask-mode-choice")).toBeVisible({ timeout: 30_000 });
    await expect(footAsk.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 30_000 });

    const verifyVariant = async (variant: "all-docs" | "two-left-out") => {
      const scopeItem: ScopeRowCase = {
        slug: `col-${variant}`,
        mindId: noteTop,
        kind: "all",
        walled: false,
        removable: false,
        label: (lang) =>
          variant === "all-docs"
            ? lang === "zh-CN"
              ? "全部文档"
              : "All Documents"
            : lang === "zh-CN"
              ? "全部文档 · 已排除 2 个文件夹"
              : "All Documents · 2 Folders left out",
      };

      const column = window.getByTestId("note-column");
      // Full-width box at 1440 (conversation back in foot when open in column).
      if ((await column.count()) > 0 && (await column.isVisible())) {
        await fromConversationMenu(window, column, "conversation-move-down");
      }
      await expect(footAsk).toBeVisible();
      for (const language of ["en", "zh-CN"] as const) {
        await setLanguage(window, language);
        const box = footAsk.getByTestId("note-ask-box");
        const chip = footAsk.getByTestId("note-ask-scope-chip");
        await expect(chip).toHaveText(scopeItem.label(language));
        await expectInputRows(box);
        await assertRowOrderAndFloors(chip, scopeItem, language, "light", 1440);
        if (CAPTURING) await capture(window, `scope-full-${variant}-${language}-light-1440`);
      }

      // Open conversation in the left column and check 328 px and 360 px.
      if ((await group.getByTestId("note-ask-panel").count()) === 0) {
        await pointAndClick(window, group.getByTestId("note-ask-pill-open"));
      }
      await expect(column.or(group.getByTestId("note-ask-panel"))).toBeVisible();
      if ((await group.getByTestId("note-ask-panel").count()) > 0) {
        await fromConversationMenu(
          window,
          group.getByTestId("note-ask-panel"),
          "conversation-move-left",
        );
      }
      await expect(column).toBeVisible();
      const rod = window.getByTestId("note-column-resize");

      for (const language of ["en", "zh-CN"] as const) {
        await setLanguage(window, language);
        for (const target of [COLUMN_MIN, COLUMN_DEFAULT] as const) {
          const current = Math.round(await widthOf(column));
          if (current !== target) {
            await dragBy(window, rod, target - current);
            await expect.poll(async () => Math.round(await widthOf(column))).toBe(target);
          }
          const box = column.getByTestId("note-ask-box");
          const chip = column.getByTestId("note-ask-scope-chip");
          await expect(chip).toHaveText(scopeItem.label(language));
          await expectInputRows(box);
          await assertRowOrderAndFloors(chip, scopeItem, language, "light", target, {
            expectedRows: 2,
          });
          if (
            variant === "two-left-out" &&
            target === COLUMN_MIN &&
            language === "en" &&
            process.platform === "darwin"
          ) {
            await expect
              .poll(() =>
                chip.evaluate((el) => {
                  const noun = el.querySelector<HTMLElement>(".note-ask-scope-noun");
                  return Boolean(noun && noun.getBoundingClientRect().width <= 1);
                }),
              )
              .toBe(true);
          }
          if (CAPTURING) {
            await capture(window, `scope-column-${variant}-${language}-light-${target}`);
          }
        }
      }
    };

    await verifyVariant("all-docs");

    // Add two walled Folders so the chip reads "All Documents · 2 Folders left out".
    const longDocPath = join(
      sources,
      "Annual Maritime Operations and Port Expansion Report 2026.md",
    );
    await writeFile(longDocPath, "# Annual Maritime Operations\n\nPort expansion review 2026.\n");
    const longDocId = await window.evaluate(async (file) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.createLibraryGroup({ name: "Wall Alpha", description: "", keepInside: true });
      await core.createLibraryGroup({ name: "Wall Beta", description: "", keepInside: true });
      const added = await core.addDocuments([file]);
      return added.documents[0]?.id ?? "";
    }, longDocPath);
    await expectReadyDocuments(window, 2);

    await verifyVariant("two-left-out");

    // Move back to the full-width foot box and sweep every integer box width from 196 px, the box of
    // the narrowest group with its outline open (#5175), to 900 px in steps of 1, down and up, for both
    // a fixed left-out scope and a long flex Document scope: one answer per width, zero flips on
    // settle, and zero overflow (#4392).
    const column = window.getByTestId("note-column");
    if ((await column.count()) > 0 && (await column.isVisible())) {
      await fromConversationMenu(window, column, "conversation-move-down");
    }
    await expect(footAsk).toBeVisible();
    await setLanguage(window, "en");

    const NARROWEST = 196;
    const sweepTo = async (label: string, widest = 900) => {
      const result = await footAsk.evaluate(
        async (askEl, [narrowest, widest]) => {
          const box = askEl.querySelector<HTMLElement>('[data-testid="note-ask-box"]');
          const under = askEl.querySelector<HTMLElement>('[data-testid="note-ask-under"]');
          if (!box || !under) throw new Error("Missing note-ask-box or note-ask-under");
          const prevW = box.style.width;
          const prevMax = box.style.maxWidth;
          const prevMin = box.style.minWidth;
          const nextFrame = () =>
            new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          const stateOf = () =>
            [
              under.dataset.rows ?? "1",
              under.dataset.fit ?? "",
              under.dataset.fitTrim ?? "",
              under.dataset.fitR1 ?? "",
              under.dataset.fitR1Trim ?? "",
              under.dataset.fitR2 ?? "",
            ].join("|");
          const setBoxWidth = async (w: number) => {
            box.style.width = `${w}px`;
            box.style.maxWidth = `${w}px`;
            box.style.minWidth = `${w}px`;
            await nextFrame();
            await nextFrame();
          };
          const down = new Map<number, string>();
          const amiss: string[] = [];
          const lookAt = (w: number) => {
            const said = under.querySelector<HTMLElement>(".note-ask-scope-text");
            if (under.clientHeight > 72) {
              const parts = [...under.children].map(
                (part) =>
                  `${part.getAttribute("data-testid")} ${part.getBoundingClientRect().width}`,
              );
              amiss.push(`${w}: ${under.clientHeight} high, ${stateOf()}, ${parts.join(", ")}`);
            }
            const [chip, words] = [
              said?.closest(".note-ask-scope-chip"),
              said?.getBoundingClientRect(),
            ];
            if (
              said &&
              chip &&
              words &&
              (said.scrollWidth > said.clientWidth + 1 ||
                words.right > chip.getBoundingClientRect().right + 1)
            )
              amiss.push(`${w}: scope cut off`);
          };
          const flips: string[] = [];
          const overflows: string[] = [];
          const mismatches: string[] = [];
          try {
            let prev = "";
            for (let w = widest; w >= narrowest; w -= 1) {
              await setBoxWidth(w);
              const s1 = stateOf();
              if (s1 !== prev) {
                await nextFrame();
                const s2 = stateOf();
                await nextFrame();
                const s3 = stateOf();
                if (s1 !== s2 || s2 !== s3) {
                  flips.push(`down@${w}: ${s1} -> ${s2} -> ${s3}`);
                }
                prev = s3;
              }
              down.set(w, prev);
              lookAt(w);
              if (under.scrollWidth > under.clientWidth + 1) {
                overflows.push(
                  `down@${w}: scroll=${under.scrollWidth} client=${under.clientWidth}`,
                );
              }
            }
            for (let w = narrowest; w <= widest; w += 1) {
              await setBoxWidth(w);
              const s = stateOf();
              const expected = down.get(w);
              if (s !== expected) {
                await nextFrame();
                const s2 = stateOf();
                if (s2 !== expected) {
                  mismatches.push(`w=${w}: down=${expected} up=${s2}`);
                }
              }
              if (under.scrollWidth > under.clientWidth + 1) {
                overflows.push(`up@${w}: scroll=${under.scrollWidth} client=${under.clientWidth}`);
              }
            }
            return { count: down.size, flips, overflows, mismatches, amiss };
          } finally {
            box.style.width = prevW;
            box.style.maxWidth = prevMax;
            box.style.minWidth = prevMin;
          }
        },
        [NARROWEST, widest] as const,
      );
      expect(result.count, `${label} tested every width`).toBe(widest + 1 - NARROWEST);
      expect(result.amiss, `${label} two lines at most, the scope whole or ending in …`).toEqual(
        [],
      );
      expect(result.flips, `${label} zero flips across the widths`).toEqual([]);
      expect(result.mismatches, `${label} identical state up vs down across the widths`).toEqual(
        [],
      );
      expect(result.overflows, `${label} zero overflow across the widths`).toEqual([]);
    };

    await sweepTo("two-left-out-en");
    await setLanguage(window, "zh-CN");
    await sweepTo("two-left-out-zh", 360);
    await setLanguage(window, "en");

    await saveNoteScope(window, noteTop, {
      folderIds: [],
      tagIds: [],
      documentIds: [longDocId],
    });
    await expect(footAsk.getByTestId("note-ask-scope-chip")).toContainText("Annual Maritime");
    await sweepTo("long-doc-en");

    // A selection quote alongside a scope chip in a narrow column: both chips stay whole (wrapping
    // the second chip to the next line when shortening both isn't enough), and pressing the quote's
    // remove button works in English and Chinese down to the narrowest column (196 px).
    const checkNarrowQuoteRemove = async (label: string, widthPx: number) => {
      const paragraph = frontMind(window)
        .locator("p", { hasText: "Column width and scope chip" })
        .first();
      // Collapse any prior selection first so clicking × on the previous pass doesn't hold whole=true.
      await paragraph.click();
      await slideSelect(window, paragraph, "Column width and scope chip");
      const quoteChip = footAsk.getByTestId("note-ask-quote");
      const removeBtn = footAsk.getByTestId("note-ask-quote-remove");
      const scopeChip = footAsk.getByTestId("note-ask-scope-chip");
      await expect(quoteChip).toBeVisible();
      await expect(scopeChip).toBeVisible();

      try {
        await footAsk.evaluate((askEl, w) => {
          const box = askEl.querySelector<HTMLElement>('[data-testid="note-ask-box"]');
          if (!box) throw new Error("Missing note-ask-box");
          box.style.width = `${w}px`;
          box.style.maxWidth = `${w}px`;
          box.style.minWidth = `${w}px`;
        }, widthPx);

        await expect
          .poll(async () => {
            return await footAsk.evaluate(() => {
              const box = document.querySelector<HTMLElement>('[data-testid="note-ask-box"]');
              const quote = document.querySelector<HTMLElement>('[data-testid="note-ask-quote"]');
              const remove = document.querySelector<HTMLElement>(
                '[data-testid="note-ask-quote-remove"]',
              );
              const scope = document.querySelector<HTMLElement>(
                '[data-testid="note-ask-scope-chip"]',
              );
              if (!box || !quote || !remove || !scope) return { ok: false, reason: "missing" };
              const br = box.getBoundingClientRect();
              const qr = quote.getBoundingClientRect();
              const rr = remove.getBoundingClientRect();
              const sr = scope.getBoundingClientRect();
              const sameLine = Math.abs(qr.top - sr.top) < 8;
              const overlaps = sameLine
                ? qr.right > sr.left + 1 && sr.right > qr.left + 1
                : qr.bottom > sr.top + 1 && sr.bottom > qr.top + 1;
              const hit = document.elementFromPoint(rr.left + rr.width / 2, rr.top + rr.height / 2);
              const removeHit = hit !== null && (hit === remove || remove.contains(hit));
              const inside =
                qr.right <= br.right + 1 &&
                sr.right <= br.right + 1 &&
                rr.left >= qr.left - 1 &&
                rr.right <= qr.right + 1;
              return {
                ok: !overlaps && removeHit && inside && qr.width >= 48 && sr.width >= 48,
                overlaps,
                removeHit,
                inside,
                sameLine,
                quoteW: Math.round(qr.width),
                scopeW: Math.round(sr.width),
              };
            });
          })
          .toMatchObject({ ok: true });

        // Press the actual remove button: the quote chip clears back to the whole Note.
        await pointAndClick(window, removeBtn);
        await expect(quoteChip, `${label} @ ${widthPx}px`).toHaveCount(0);
      } finally {
        await footAsk.evaluate((askEl) => {
          const box = askEl.querySelector<HTMLElement>('[data-testid="note-ask-box"]');
          if (!box) return;
          box.style.width = "";
          box.style.maxWidth = "";
          box.style.minWidth = "";
        });
      }
    };

    try {
      // Test both with the long flex Document scope and with the fixed two-left-out scope, in EN and zh-CN.
      for (const language of ["en", "zh-CN"] as const) {
        await setLanguage(window, language);
        await checkNarrowQuoteRemove(`long-doc-${language}`, NARROWEST);
      }
      await setLanguage(window, "en");
      await saveNoteScope(window, noteTop, null);
      for (const language of ["en", "zh-CN"] as const) {
        await setLanguage(window, language);
        await checkNarrowQuoteRemove(`two-left-out-${language}-320`, 320);
        await checkNarrowQuoteRemove(`two-left-out-${language}-narrowest`, NARROWEST);
      }
    } finally {
      await footAsk.evaluate((askEl) => {
        const box = askEl.querySelector<HTMLElement>('[data-testid="note-ask-box"]');
        if (!box) return;
        box.style.width = "";
        box.style.maxWidth = "";
        box.style.minWidth = "";
      });
    }
    await setLanguage(window, "en");
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(sources);
  }
});
