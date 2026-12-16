import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { ALL_SHARED_ID, type CoreBridge, type SearchScope } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { setMindScope } from "../src/shared/mindScope";
import { openFromAllByKey } from "./all";
import {
  capture,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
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
    extraEnv: { INCARNAMIND_CONVERSATION_FILES: "1" },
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
    await writeFile(docAPath, "# Alpha Spec\n\nAlpha requirements for the harbour crossing.\n");
    await writeFile(docBPath, "# Beta Spec\n\nBeta timetable and vessel maintenance notes.\n");
    await writeFile(docWallPath, "# Client Wall\n\nConfidential client terms kept inside.\n");
    await writeFile(
      docLongPath,
      "# Annual Maritime Operations\n\nPort expansion review for 2026.\n",
    );

    const setup = await window.evaluate(
      async ({ docAPath: a, docBPath: b, docWallPath: w, docLongPath: longDoc }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.updateSettings({ device: { meetingNoticeAccepted: true } });
        const folderA = await core.createLibraryGroup({ name: "Project A", description: "" });
        const folderB = await core.createLibraryGroup({ name: "Project B", description: "" });
        const longFolder = await core.createLibraryGroup({
          name: "Maritime Logistics and Port Operations Review 2026",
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
        await core.addDocuments([w], { groupId: wall.id });

        const meeting = await core.createMeeting({ folderId: null });
        await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
        return {
          folderAId: folderA.id,
          folderBId: folderB.id,
          longFolderId: longFolder.id,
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
      { docAPath, docBPath, docWallPath, docLongPath },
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
    await expectReadyDocuments(window, 5);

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

    interface CaseSpec {
      slug: string;
      mindId: string;
      kind: string;
      walled: boolean;
      removable: boolean;
      label: (lang: "en" | "zh-CN") => string;
    }

    const cases: CaseSpec[] = [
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
            const layout = await chip.evaluate((el) => {
              const under = el.closest<HTMLElement>('[data-testid="note-ask-under"]');
              const box = el.closest('[data-testid="note-ask-box"]');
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
              const suffix = el.querySelector<HTMLElement>(".note-ask-scope-suffix");
              const tail = el.querySelector<HTMLElement>(".note-ask-scope-tail");
              const name =
                el.querySelector<HTMLElement>(".note-ask-scope-name") ??
                el.querySelector<HTMLElement>(".truncate");
              const boxRect = box?.getBoundingClientRect();
              const noteRect = note?.getBoundingClientRect();
              const midY = (rect: DOMRect) => (rect.top + rect.bottom) / 2;
              const rowEls = [el, agent, model, mode].filter((node): node is HTMLElement =>
                Boolean(node),
              );
              const rowRects = rowEls.map((node) => node.getBoundingClientRect());
              const agentNameW = agentText ? agentText.getBoundingClientRect().width : 0;
              const agentMarkOnly = Boolean(agentText && agentNameW <= 1);
              const agentClipped = Boolean(
                agentText && !agentMarkOnly && agentText.scrollWidth > agentText.clientWidth + 1,
              );
              const modelClipped = Boolean(
                modelText && modelText.scrollWidth > modelText.clientWidth + 1,
              );
              const modelAtMin = Boolean(
                model &&
                  (model.tagName === "BUTTON"
                    ? (modelText?.getBoundingClientRect().width ?? 0) <= 1
                    : model.getBoundingClientRect().width <= 49),
              );
              const scopeFixed = el.hasAttribute("data-scope-fixed");
              const nameClipped = Boolean(name && name.scrollWidth > name.clientWidth + 1);
              const scopeMinVar = under
                ? Number.parseFloat(under.style.getPropertyValue("--note-ask-scope-min"))
                : Number.NaN;
              const scopeAtMin =
                scopeFixed ||
                !nameClipped ||
                (!Number.isNaN(scopeMinVar) && el.getBoundingClientRect().width <= scopeMinVar + 2);
              const noteClipped = Boolean(
                noteText && noteText.scrollWidth > noteText.clientWidth + 1,
              );
              return {
                fit: under?.dataset.fit ?? "",
                widths: {
                  box: Math.round(boxRect?.width ?? 0),
                  note: Math.round(noteRect?.width ?? 0),
                  scope: Math.round(el.getBoundingClientRect().width),
                  agent: Math.round(agent?.getBoundingClientRect().width ?? 0),
                  model: Math.round(model?.getBoundingClientRect().width ?? 0),
                  mode: Math.round(mode?.getBoundingClientRect().width ?? 0),
                },
                hasAgent: Boolean(agent),
                hasModelAndMode: Boolean(model && mode),
                sameLine: Boolean(
                  noteRect && rowRects.every((rect) => Math.abs(midY(rect) - midY(noteRect)) <= 3),
                ),
                overflowsBox: Boolean(
                  boxRect && rowRects.some((rect) => rect.right > boxRect.right + 1),
                ),
                agentMarkOnly,
                agentClipped,
                modelClipped,
                modelAtMin,
                scopeFixed,
                suffixClipped: Boolean(suffix && suffix.scrollWidth > suffix.clientWidth + 1),
                tailClipped: Boolean(tail && tail.scrollWidth > tail.clientWidth + 1),
                nameClipped,
                scopeAtMin,
                noteClipped,
              };
            });
            if (theme === "light") {
              console.log(
                `[row-widths] ${item.slug} ${language} ${width}px fit=${layout.fit} ` +
                  `box=${layout.widths.box} note=${layout.widths.note} scope=${layout.widths.scope} ` +
                  `agent=${layout.widths.agent} model=${layout.widths.model} mode=${layout.widths.mode}`,
              );
            }
            expect(layout.hasAgent, `${item.slug} ${language} ${width} shows AI program`).toBe(
              true,
            );
            if (!item.walled) {
              expect(
                layout.hasModelAndMode,
                `${item.slug} ${language} ${width} shows model and mode`,
              ).toBe(true);
            }
            expect(layout.sameLine, `${item.slug} ${language} ${width} same line`).toBe(true);
            expect(layout.overflowsBox, `${item.slug} ${language} ${width} no overflow`).toBe(
              false,
            );
            // Step a: AI program is never a cut stub ("Cl…"); whole name or mark alone.
            expect(
              layout.agentClipped,
              `${item.slug} ${language} ${width} program never a cut stub`,
            ).toBe(false);
            // Fixed words ("All Documents", "1 Folder left out", zh-CN) and endings are never cut.
            expect(
              layout.suffixClipped,
              `${item.slug} ${language} ${width} left-out suffix intact`,
            ).toBe(false);
            expect(layout.tailClipped, `${item.slug} ${language} ${width} ending intact`).toBe(
              false,
            );
            if (layout.scopeFixed) {
              expect(
                layout.nameClipped,
                `${item.slug} ${language} ${width} fixed scope words never cut`,
              ).toBe(false);
            }
            // Strict give-way order: a later step stays whole while an earlier step has room to give.
            if (layout.modelClipped) {
              expect(
                layout.agentMarkOnly,
                `${item.slug} ${language} ${width} agent at mark before model cuts`,
              ).toBe(true);
            }
            if (layout.nameClipped && !layout.scopeFixed) {
              expect(
                layout.agentMarkOnly,
                `${item.slug} ${language} ${width} agent at mark before scope cuts`,
              ).toBe(true);
              if (!item.walled) {
                expect(
                  layout.modelAtMin,
                  `${item.slug} ${language} ${width} model at min before scope cuts`,
                ).toBe(true);
              }
            }
            if (layout.noteClipped) {
              expect(
                layout.agentMarkOnly,
                `${item.slug} ${language} ${width} agent at mark before note cuts`,
              ).toBe(true);
              if (!item.walled) {
                expect(
                  layout.modelAtMin,
                  `${item.slug} ${language} ${width} model at min before note cuts`,
                ).toBe(true);
              }
              expect(
                layout.scopeAtMin,
                `${item.slug} ${language} ${width} scope at min before note cuts`,
              ).toBe(true);
            }
            if (
              width >= 1440 &&
              (item.slug === "02-empty-folder" || item.slug === "03-top-level")
            ) {
              expect(
                layout.noteClipped,
                `${item.slug} ${language} ${width} everyday note whole`,
              ).toBe(false);
              expect(
                layout.nameClipped,
                `${item.slug} ${language} ${width} everyday scope whole`,
              ).toBe(false);
              expect(
                layout.modelClipped,
                `${item.slug} ${language} ${width} everyday model whole`,
              ).toBe(false);
            }
            if (CAPTURING) {
              await capture(window, `scope-${item.slug}-${language}-${theme}-${width}`);
            }
          }
        }
      }
    }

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

test("Note box shows no default scope chip when conversation-files switch is off (#4392)", async () => {
  test.setTimeout(120_000);
  const dataDir = await createDataFolder();
  const sources = await createDataFolder();
  const { app, window } = await launchWithOwnAi(dataDir);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window, [ALL_SHARED_ID]);

    const docPath = join(sources, "AlphaSpec.md");
    await writeFile(docPath, "# Alpha Spec\n\nAlpha requirements.\n");
    const folderId = await window.evaluate(async (file) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await core.createLibraryGroup({ name: "Project A", description: "" });
      await core.addDocuments([file], { groupId: folder.id });
      return folder.id;
    }, docPath);
    await expectReadyDocuments(window, 1);

    const noteFolder = await writeNote(
      window,
      "Switch off folder note",
      [{ text: "Default Folder note with switch off." }],
      { folderId },
    );
    await openNote(window, noteFolder);
    await expect(
      window.locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask"]'),
    ).toBeVisible();
    await expect(focusedScopeChip(window)).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(sources);
  }
});
