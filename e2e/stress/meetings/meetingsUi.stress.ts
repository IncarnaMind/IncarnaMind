import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { SystemCalendarEvent } from "../../../src/core/adapters";
import type { CoreBridge } from "../../../src/core/api";
import { translate } from "../../../src/shared/i18n";
import {
  acceptPlainTextKeys,
  coreOf,
  dismissChatSetup,
  firstTranscriptLine,
  launchApp,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showSettingsPage,
  stopMeeting,
} from "../../app";
import { createStressFolder, REPO_ROOT, removeStressFolder } from "./harness";

const REVIEW_ROOT = join(REPO_ROOT, "eval/results/meetings-ui-review");
const STILLS_DIR = join(REVIEW_ROOT, "stills");

interface CapturedStill {
  id: string;
  screen: string;
  state: string;
  width: number;
  language: "en" | "zh-CN";
  theme: "light" | "dark";
  file: string;
  note: string;
}

const LONG_TITLE = {
  en: "Q4 Global Cold-Chain Logistics & Warehouse Capacity Expansion Review — Rotterdam, Seattle & Singapore",
  "zh-CN": "2026 年第四季度全球冷链物流与鹿特丹、西雅图、新加坡仓储扩容联合评审会议",
} as const;

const LONG_TRANSCRIPT_LINES = {
  en: [
    "Thanks everyone for joining the Q4 cold-chain capacity review across Rotterdam, Seattle, and Singapore.",
    "Third quarter revenue reached forty-eight point two million dollars, up eleven point five percent year over year.",
    "Rotterdam solar roof commissioning finished on August fourteenth and reduced warehouse electricity use by twenty-two percent.",
    "Can we confirm whether overflow pallet storage in Seattle is locked before October peak season begins?",
    "Yes, carrier contracts and overflow racks are reserved through December thirty-first at the fixed quarterly tariff.",
    "Fleet on-time delivery stood at ninety-six point seven percent across all three regional hubs during Q3.",
    "Let us double-check the customs clearance lead time for temperature-controlled containers arriving in Hamburg.",
    "Customs clearance averaged fourteen hours last month with zero spoilage incidents reported across four hundred shipments.",
    "We will send the signed compliance certificate and updated year-end forecast before Friday afternoon.",
    "Great, I will bring the renewal memo to the credit committee on Monday morning.",
  ],
  "zh-CN": [
    "感谢各位参加第四季度鹿特丹、西雅图和新加坡冷链仓储扩容联合评审会议。",
    "第三季度总营收达到 4,820 万美元，同比增长 11.5%，营业利润率达到 18.4%。",
    "鹿特丹中心于 8 月 14 日完成屋顶光伏改造，仓储用电量同比下降 22%。",
    "请确认西雅图旺季备用托盘仓储空间是否在十月前完成锁定？",
    "已经确认，承运商合同和备用货架均已按季度固定费率锁定至 12 月 31 日。",
    "第三季度三个区域中心的车队准时交付率保持在 96.7%。",
    "再核对一下发往汉堡的温控集装箱清关平均时长以及损耗情况。",
    "上个月平均清关时长为 14 小时，全部 400 票货物零损耗。",
    "我们会在周五下午之前发送签署后的合规证明与更新后的年底预测。",
    "好的，我下周一上午把续贷与扩容方案提交信贷委员会。",
  ],
} as const;

async function setTheme(window: Page, theme: "light" | "dark"): Promise<void> {
  await window.evaluate(async (appearance) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.updateSettings({ device: { appearance } });
  }, theme);
  await window.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await new Promise((r) => setTimeout(r, 200));
}

async function capture(
  stills: CapturedStill[],
  window: Page,
  entry: Omit<CapturedStill, "file">,
): Promise<void> {
  await mkdir(STILLS_DIR, { recursive: true });
  const filename = `${entry.id}.png`;
  await window.screenshot({
    path: join(STILLS_DIR, filename),
    animations: "disabled",
  });
  stills.push({ ...entry, file: `stills/${filename}` });
}

test.describe.configure({ mode: "serial" });

test("Capture Meetings UI/UX matrix (1100 & 1600 wide, en & zh-CN, light & dark, all states)", async () => {
  test.setTimeout(12 * 60_000);
  const stills: CapturedStill[] = [];

  for (const language of ["en", "zh-CN"] as const) {
    for (const theme of ["light", "dark"] as const) {
      for (const width of [1100, 1600] as const) {
        const height = width === 1100 ? 760 : 900;
        const suffix = `${language}-${theme}-${width}`;

        // Pass 1: First-record setup sheet (notice not yet accepted)
        if (theme === "light" || width === 1100) {
          const dir = await createStressFolder(`ui-first-${suffix}`);
          const { app, window } = await launchApp(dir, {
            transcriber: { live: true, lines: LONG_TRANSCRIPT_LINES[language] },
          });
          try {
            await setWindowSize(app, window, width, height);
            await dismissChatSetup(window);
            await setLanguage(window, language);
            await setTheme(window, theme);
            await pointAndClick(window, window.getByTestId("plus-menu"));
            await pointAndClick(window, window.getByTestId("plus-record-meeting"));
            await new Promise((r) => setTimeout(r, 400));
            await capture(stills, window, {
              id: `01-first-record-${suffix}`,
              screen: "First record / permissions",
              state: "first-time sheet",
              width,
              language,
              theme,
              note: "First click on Record a meeting before notice accepted.",
            });
          } finally {
            await app.close().catch(() => undefined);
            await removeDataFolder(dir);
          }
        }

        // Pass 2: Live recording states, long transcript, mic paused, stopped + Write notes, asking, filled + My notes, Settings
        {
          const dir = await createStressFolder(`ui-main-${suffix}`);
          const home = await realpath(await createStressFolder(`ui-home-${suffix}`));
          const bin = await realpath(await createStressFolder(`ui-bin-${suffix}`));
          const fakeGoose = join(bin, "goose");
          await writeFile(
            fakeGoose,
            `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "largeScaleFakeAcp.mjs")}" "$@"\n`,
          );
          await chmod(fakeGoose, 0o755);

          const { app, window } = await launchApp(dir, {
            home,
            transcriber: { live: true, lines: LONG_TRANSCRIPT_LINES[language] },
            extraEnv: {
              INCARNAMIND_TEST_OWN_GOOSE: fakeGoose,
              STRESS_TARGET_CITATIONS: "12",
            },
          });
          try {
            await setWindowSize(app, window, width, height);
            await acceptPlainTextKeys(window);
            await dismissChatSetup(window);
            await setLanguage(window, language);
            await setTheme(window, theme);

            const folderId = await window.evaluate(async () => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              await core.updateSettings({
                device: {
                  meetingNoticeAccepted: true,
                  transcriptionRoute: "local",
                  meetingPanel: false,
                },
              });
              const folder = await core.createLibraryGroup({
                name: "Q4 Logistics & Operations Reviews",
                description: "",
              });
              await core.setAgentsEnabled(true);
              await core.setOwnAiProgram("goose", true);
              const pairings = await core.listAgentsToAsk(folder.id);
              const goose = pairings.find((p) => p.client === "goose") ?? pairings[0];
              if (goose) {
                await core.updateSettings({ device: { meetingNotesAgentId: goose.id } });
              }
              return folder.id;
            });

            // Start recording -> blank Note with pill & ask input
            await recordMeeting(window);
            const { id: meetingId, mindId } = await window.evaluate(async () => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              const m = (await core.listMeetings()).find((each) => each.status === "recording");
              return { id: m?.id ?? "", mindId: m?.mindId ?? "" };
            });
            await window.evaluate(
              async ({ mId, fId, title }) => {
                const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
                await core.moveToFolder({ mindIds: [mId], folderId: fId });
                await core.renameMind(mId, title);
              },
              { mId: mindId, fId: folderId, title: LONG_TITLE[language] },
            );
            await new Promise((r) => setTimeout(r, 300));
            await capture(stills, window, {
              id: `02-recording-blank-${suffix}`,
              screen: "Recording Note",
              state: "recording (long title, sheet folded)",
              width,
              language,
              theme,
              note: "Recording active, long meeting title, pill beside Note ask box.",
            });

            // Open Transcript sheet once multiple lines arrive
            await firstTranscriptLine(window);
            const sheet = await openMeetingSheet(window);
            await expect
              .poll(() => sheet.getByTestId("transcript-line").count(), { timeout: 30_000 })
              .toBeGreaterThanOrEqual(4);
            await pointAndClick(window, sheet.getByTestId("meeting-sheet-mark"));
            await new Promise((r) => setTimeout(r, 300));
            await capture(stills, window, {
              id: `03-recording-sheet-live-${suffix}`,
              screen: "Live Transcript sheet",
              state: "recording (long list + Mark)",
              width,
              language,
              theme,
              note: "Transcript sheet raised over Note while recording with both sides and a Mark.",
            });

            // Pause my mic state
            await pointAndClick(window, sheet.getByTestId("meeting-sheet-mic"));
            await expect(sheet.getByTestId("meeting-sheet-mic")).toHaveAttribute(
              "aria-pressed",
              "true",
            );
            await new Promise((r) => setTimeout(r, 250));
            await capture(stills, window, {
              id: `04-recording-mic-paused-${suffix}`,
              screen: "Live Transcript sheet",
              state: "mic paused",
              width,
              language,
              theme,
              note: "Microphone paused while recording; muted banner and pressed mic toggle.",
            });
            await pointAndClick(window, sheet.getByTestId("meeting-sheet-mic"));

            // Stop -> Write notes offered
            await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
            await stopMeeting(window);
            await expect(window.getByTestId("meeting-write-notes")).toBeVisible({
              timeout: 30_000,
            });
            await new Promise((r) => setTimeout(r, 300));
            await capture(stills, window, {
              id: `05-stopped-write-notes-${suffix}`,
              screen: "Stopped Meeting Note",
              state: "ready to write notes",
              width,
              language,
              theme,
              note: "Stopped meeting with Write notes action, stopped pill, and Note input.",
            });

            // Trigger own-AI fill via Note input -> capture filled state with citations
            const docId = await window.evaluate(async (id) => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              return (
                (await core.listMeetings()).find((m) => m.id === id)?.transcript?.documentId ?? ""
              );
            }, meetingId);
            const input = window.getByTestId("note-ask-input");
            await pointAndClick(window, input);
            await window.keyboard.insertText(
              language === "zh-CN"
                ? `根据转写稿（documentId: ${docId}）补全这篇会议笔记（mindId: ${mindId}）。`
                : `Fill this meeting Note (mindId: ${mindId}) from Transcript (documentId: ${docId}).`,
            );
            await window.keyboard.press("Enter");
            await expect(window.getByTestId("note-ask-pill")).toHaveAttribute(
              "data-state",
              "landed",
              { timeout: 60_000 },
            );
            await new Promise((r) => setTimeout(r, 300));
            await capture(stills, window, {
              id: `06-filled-notes-${suffix}`,
              screen: "Filled Meeting Note",
              state: "filled with Citations + AI reply pill",
              width,
              language,
              theme,
              note: "Meeting Note filled by User's own AI with cited points and reply pill.",
            });

            // Settings › Meetings (capture on light & dark for both widths)
            await window
              .getByTestId("sidebar-footer")
              .getByRole("button", {
                name: language === "zh-CN" ? "设置" : "Settings",
                exact: true,
              })
              .click();
            await showSettingsPage(window, "meetings");
            await new Promise((r) => setTimeout(r, 250));
            await capture(stills, window, {
              id: `07-settings-meetings-${suffix}`,
              screen: "Settings › Meetings",
              state: "populated settings",
              width,
              language,
              theme,
              note: "Settings › Meetings dialog at full window.",
            });
          } finally {
            await app.close().catch(() => undefined);
            try {
              await removeDataFolder(dir);
            } finally {
              await removeStressFolder(home);
              await removeStressFolder(bin);
            }
          }
        }

        // Pass 3: Failed transcription state (empty + error line)
        if (width === 1100 || theme === "light") {
          const dir = await createStressFolder(`ui-fail-${suffix}`);
          const { app, window } = await launchApp(dir, {
            transcriber: { failToLoad: "Speech engine failed to initialize on this device." },
          });
          try {
            await setWindowSize(app, window, width, height);
            await dismissChatSetup(window);
            await setLanguage(window, language);
            await setTheme(window, theme);
            await window.evaluate(async () => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              await core.updateSettings({
                device: {
                  meetingNoticeAccepted: true,
                  transcriptionRoute: "local",
                  meetingPanel: false,
                },
              });
            });
            await recordMeeting(window);
            const sheet = await openMeetingSheet(window);
            await expect(sheet.getByTestId("meeting-transcript-line")).toBeVisible({
              timeout: 20_000,
            });
            await new Promise((r) => setTimeout(r, 300));
            await capture(stills, window, {
              id: `08-failed-transcript-${suffix}`,
              screen: "Live Transcript sheet",
              state: "failed / empty",
              width,
              language,
              theme,
              note: "Transcription engine failure shown in sheet with empty waiting copy.",
            });
          } finally {
            await app.close().catch(() => undefined);
            await removeDataFolder(dir);
          }
        }

        // Pass 4: Upcoming Meeting Brief (light & dark at 1100 & 1600)
        if (theme === "light" || width === 1600) {
          const dir = await createStressFolder(`ui-brief-${suffix}`);
          const zh = language === "zh-CN";
          const title = zh ? "北桥季度评审" : "Northbridge quarterly review";
          const tomorrow = Date.now() + 180_000;
          const mkEvt = (id: string, name: string, at: number): SystemCalendarEvent => ({
            calendarId: "ui-cal",
            id,
            externalId: id,
            occurrence: null,
            title: name,
            start: new Date(at).toISOString(),
            end: new Date(at + 60_000).toISOString(),
            allDay: false,
            status: "confirmed",
            organizer: null,
            attendees: [
              { name: "Lee", email: "lee@northbridge.test", self: false, status: "accepted" },
            ],
            url: null,
            notes: "",
            location: null,
          });
          const past = mkEvt("past", zh ? "上次会议" : "Initial terms", tomorrow - 600_000);
          const next = mkEvt("next", title, tomorrow);
          const speech = zh ? "我周五带样品过来。" : "I will bring the samples on Friday.";
          const docFile = join(dir, `${title}.txt`);
          await writeFile(
            docFile,
            zh
              ? "年费为五百四十元。\n付款期限为三十天。"
              : "The annual rate is $540.\nPayment is due within 30 days.",
          );
          const { app, window } = await launchApp(dir, {
            fakeChat: true,
            computerSound: "silent",
            transcriber: { live: true, lines: [speech] },
            systemCalendar: {
              access: "allowed",
              calendars: [{ id: "ui-cal", title: "Work", source: "local", kind: "local" }],
              events: [past, next],
            },
          });
          try {
            await setWindowSize(app, window, width, height);
            await dismissChatSetup(window);
            await setLanguage(window, language);
            await setTheme(window, theme);
            const bridge = await coreOf(window);
            const callId = await bridge.evaluate(
              async (c, { file, start, end, priorTitle }) => {
                await c.updateSettings({
                  device: { meetingNoticeAccepted: true, meetingPanel: false },
                });
                await c.saveChatProvider({ kind: "ollama", modelId: "local-model" });
                await c.addDocuments([file]);
                await c.connectCalendar("mac");
                const evs = await c.listCalendarEvents({ from: start, to: end });
                const prev = evs.find((e) => e.title === priorTitle);
                if (!prev) throw new Error("Missing prior event");
                const note = await c.takeEventNotes(prev.id);
                const call = await c.createMeeting({ mindId: note.mindId });
                await c.startMeeting({ meetingId: call.id, systemAudio: false });
                return call.id;
              },
              { file: docFile, start: past.start, end: next.end, priorTitle: past.title },
            );
            await expect
              .poll(
                () =>
                  bridge.evaluate(
                    async (c, id) =>
                      (await c.listMeetings()).find((m) => m.id === id)?.transcript?.lines ?? 0,
                    callId,
                  ),
                { timeout: 30_000 },
              )
              .toBeGreaterThan(0);
            await bridge.evaluate((c, id) => c.stopMeeting(id), callId);
            await expect
              .poll(
                () =>
                  bridge.evaluate(
                    async (c) =>
                      (await c.listDocuments()).filter((d) => d.status === "ready").length,
                  ),
                { timeout: 30_000 },
              )
              .toBeGreaterThanOrEqual(2);
            await window.getByTestId("sidebar-home").click();
            await window
              .getByTestId("home-meeting")
              .filter({ hasText: title })
              .getByTestId("home-take-notes")
              .click();
            await bridge.evaluate(async (c, name) => {
              const mind = (await c.listMinds()).find((m) => m.title === name);
              const doc = (await c.listDocuments()).find((d) => d.name === name);
              if (!mind || !doc) return;
              const group = await c.createLibraryGroup({ name: "Brief Folder", description: "" });
              await c.moveToFolder({
                mindIds: [mind.id],
                documentIds: [doc.id],
                folderId: group.id,
              });
            }, title);
            const eventBar = window.getByTestId("event-bar");
            await eventBar
              .getByRole("button", {
                name: translate(language, "meetings.brief.title"),
                exact: true,
              })
              .click();
            await eventBar.getByRole("button", { name: zh ? /准备简报/ : /Prepare with/ }).click();
            await expect(
              window.getByTestId("meeting-brief-questions").getByRole("listitem"),
            ).toHaveCount(3, {
              timeout: 30_000,
            });
            await new Promise((r) => setTimeout(r, 300));
            await capture(stills, window, {
              id: `09-meeting-brief-${suffix}`,
              screen: "Upcoming Meeting Brief",
              state: "prepared with prior meeting + docs",
              width,
              language,
              theme,
              note: "Calendar meeting Note with prepared brief citing prior Transcript and Folder doc.",
            });
          } finally {
            await app.close().catch(() => undefined);
            await removeDataFolder(dir);
          }
        }
      }
    }
  }

  await mkdir(REVIEW_ROOT, { recursive: true });
  await writeFile(join(REVIEW_ROOT, "stills.json"), `${JSON.stringify(stills, null, 2)}\n`);
  await writeFile(join(REVIEW_ROOT, "index.html"), renderReviewHtml(stills));
});

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const SCREEN_AUDIT_NOTES: Readonly<Record<string, { ref: string; notes: string }>> = {
  "First record / permissions": {
    ref: "Reference starts directly from a compact meeting window with permissions handled cleanly; no cluttered multi-step modal.",
    notes:
      "Clean centered sheet at 1100 and 1600px in light & dark. Fixed zh-CN inconsistency: unified '录音' -> '录制' so the consent line matches '录制你的第一场会议' and '开始录制'.",
  },
  "Recording Note": {
    ref: "Reference keeps a blank notes canvas with a compact bottom control bar (audio meter, transcript toggle, stop) beside the ask bar.",
    notes:
      "Matches reference layout closely: bottom-left pill sits cleanly beside the Note ask box at both 1100 and 1600px; long title truncates with ellipsis without pushing controls off-row. Motion fix: LevelBars switched from inline height layout mutation to compositor scaleY and stops updating when document.hidden.",
  },
  "Live Transcript sheet": {
    ref: "Reference live Transcript sheet has find, copy, minimise in top bar; left-aligned speaker turns (Me / Them) with timestamps and auto-follow.",
    notes:
      "Defect fixed: added in-Transcript Find (⌘F + top-bar Find icon button + match count/stepping + auto-follow pause) so ⌘F no longer opens Note Find behind the sheet. Fixed zh-CN consent wording ('正在录制'). Design choices sent to coordinator: (1) whether to add a one-click Copy icon in sheet header; (2) mic-paused notice currently shows both in sticky banner and inline gap row (with 0:06 vs 00:06 time formats); (3) popover menu fade (200ms) vs instant (0ms).",
  },
  "Stopped Meeting Note": {
    ref: "Reference switches cleanly from live recording controls to post-call Generate/Write notes + Transcript access.",
    notes:
      "Primary 'Write notes' / '整理笔记' button sits directly above the 'Transcript ^' pill beside the Note ask box. Clean alignment in en & zh-CN, light & dark, 1100 & 1600px.",
  },
  "Filled Meeting Note": {
    ref: "Reference shows structured notes with inline citations/evidence and post-call Q&A input at the bottom.",
    notes:
      "Citations render inline with 'Check N' pill in top-right header; AI reply pill and 'Undo' stay crisp in light and dark modes. Note: if a user writes notes via the ask box instead of clicking 'Write notes', the 'Write notes' button stays shown (noted for review).",
  },
  "Settings › Meetings": {
    ref: "Reference state not seen in facts file (requested from coordinator if needed).",
    notes:
      "Clear grouped controls at 1100 and 1600px, light and dark. AI for meeting notes queries the core for what it would actually use (or 'Depends on the note' when per-Note); transcription route stays a single-line status with Change opening Settings › AI.",
  },
  "Upcoming Meeting Brief": {
    ref: "Reference state not seen in facts file (requested from coordinator if needed).",
    notes:
      "Pre-call calendar bar shows time, attendee, countdown, and Record button on one clean line; brief card lists cited answers from prior Transcript and Folder docs with 'Keep in notes' / 'Dismiss'. Defect fixed: smoothed double '以及…，以及…' translationese in zh-CN 'meetings.brief.clientDisclosure'.",
  },
};

function renderReviewHtml(stills: readonly CapturedStill[]): string {
  const cards = stills
    .map((s) => {
      const audit = SCREEN_AUDIT_NOTES[s.screen];
      return `
    <article class="card" data-screen="${escapeHtml(s.screen)}" data-lang="${s.language}" data-theme="${s.theme}" data-width="${s.width}">
      <div class="shot">
        <a href="${escapeHtml(s.file)}" target="_blank"><img src="${escapeHtml(s.file)}" alt="${escapeHtml(s.id)}" loading="lazy" /></a>
      </div>
      <div class="meta">
        <h2>${escapeHtml(s.screen)} — ${escapeHtml(s.state)}</h2>
        <div class="badges">
          <span>${s.width}px</span>
          <span>${s.language}</span>
          <span>${s.theme}</span>
          <code>${escapeHtml(s.id)}</code>
        </div>
        <p>${escapeHtml(s.note)}</p>
        ${
          audit
            ? `<div class="audit">
          <p><strong>Reference:</strong> ${escapeHtml(audit.ref)}</p>
          <p><strong>Audit &amp; Fixes:</strong> ${escapeHtml(audit.notes)}</p>
        </div>`
            : ""
        }
      </div>
    </article>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Meetings UI/UX Review — #4226</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif; margin: 0; padding: 24px; background: #f6f6f7; color: #17191c; }
    header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 16px; margin-bottom: 16px; }
    h1 { margin: 0; font-size: 22px; font-weight: 600; }
    .summary { background: #fff; border: 1px solid #e2e5ea; border-radius: 10px; padding: 14px 18px; margin-bottom: 18px; font-size: 14px; line-height: 1.55; }
    .summary h2 { margin: 0 0 8px; font-size: 15px; }
    .summary ul { margin: 4px 0 0; padding-left: 20px; }
    .filters { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 20px; }
    select { padding: 6px 10px; border-radius: 6px; border: 1px solid #d0d4da; background: #fff; font-size: 14px; }
    .grid { display: flex; flex-direction: column; gap: 20px; }
    .card { display: grid; grid-template-columns: minmax(0, 2fr) minmax(280px, 1fr); gap: 16px; background: #fff; border: 1px solid #e2e5ea; border-radius: 10px; padding: 16px; }
    .shot img { width: 100%; height: auto; border: 1px solid #e2e5ea; border-radius: 6px; display: block; }
    .meta h2 { margin: 0 0 8px; font-size: 16px; font-weight: 600; }
    .badges { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; font-size: 12px; color: #555c66; }
    .badges span, .badges code { background: #f0f2f5; padding: 2px 8px; border-radius: 4px; }
    .meta p { margin: 0 0 8px; font-size: 14px; line-height: 1.5; color: #333840; }
    .audit { margin-top: 10px; padding-top: 10px; border-top: 1px solid #eceff3; font-size: 13px; color: #2b3038; }
  </style>
</head>
<body>
  <header>
    <h1>Meetings UI/UX Stills Review (#4226)</h1>
    <span id="count">${stills.length} captures</span>
  </header>
  <section class="summary">
    <h2>Summary of UI/UX &amp; Motion Findings</h2>
    <ul>
      <li><strong>UI/UX defects fixed (4):</strong> (1) Added in-Transcript Find (⌘F + Find icon button in sheet header and viewer header; prevents Note Find opening behind the sheet); (2) Unified zh-CN recording term (录音 → 录制 in meetings.foot.tell); (3) Tightened zh-CN Settings › Meetings notes-agent detail to eliminate orphan single-character wrap; (4) Smoothed zh-CN double-以及 translationese in meetings.brief.clientDisclosure.</li>
      <li><strong>Motion defects fixed (2):</strong> (1) Switched LevelBars from inline layout height mutation to compositor-only transform: scaleY(...); (2) Ignored level meter updates when document.hidden is true to keep hidden windows at ~0% CPU.</li>
      <li><strong>Design choices sent to coordinator (3):</strong> (1) One-click Copy transcript icon in live sheet header (matching reference top bar); (2) Deduplicating mic-paused notice between sticky header and inline gap row (and aligning 0:06 vs 00:06 formatting); (3) Popover menu 200ms opacity transition / meeting-button 80ms hover transition vs instant (0ms) per DESIGN.md &amp; reference.</li>
    </ul>
  </section>
  <div class="filters">
    <select id="f-lang"><option value="">All languages</option><option value="en">en</option><option value="zh-CN">zh-CN</option></select>
    <select id="f-theme"><option value="">All themes</option><option value="light">light</option><option value="dark">dark</option></select>
    <select id="f-width"><option value="">All widths</option><option value="1100">1100px</option><option value="1600">1600px</option></select>
  </div>
  <main class="grid">${cards}</main>
  <script>
    const cards = [...document.querySelectorAll('.card')];
    const ids = ['f-lang', 'f-theme', 'f-width'];
    function apply() {
      const lang = document.getElementById('f-lang').value;
      const theme = document.getElementById('f-theme').value;
      const width = document.getElementById('f-width').value;
      let shown = 0;
      for (const c of cards) {
        const ok = (!lang || c.dataset.lang === lang) && (!theme || c.dataset.theme === theme) && (!width || c.dataset.width === width);
        c.style.display = ok ? '' : 'none';
        if (ok) shown++;
      }
      document.getElementById('count').textContent = shown + ' / ' + cards.length + ' captures';
    }
    for (const id of ids) document.getElementById(id).addEventListener('change', apply);
  </script>
</body>
</html>`;
}
