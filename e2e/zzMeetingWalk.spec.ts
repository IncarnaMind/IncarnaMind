import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { walkCall } from "../tests/helpers/meetingWalk";
import {
  acceptPlainTextKeys, addDocuments, checkCard, createDataFolder, dismissChatSetup, exportFromMenu,
  firstTranscriptLine, frontMind, launchApp, motionSettled, noteCheck, openMeetingSheet, pointAndClick,
  recordMeeting, removeDataFolder, setLanguage, setWindowSize, shotsFolder, stopMeeting, stubClipboard, transcriptSaved, useOutputLocation,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi, writeOwnAiCheckConfig, writeOwnAiControl, writeOwnAiScenario } from "./ownAiStandIn";

type L = "en" | "zh-CN";
const LANGS: L[] = ["en", "zh-CN"];
const dirs: string[] = [];
const folder = async () => { const d = await createDataFolder(); dirs.push(d); return d; };
test.afterEach(async () => { for (const d of dirs.splice(0)) await removeDataFolder(d).catch(() => undefined); });

const problems: string[] = [];
let n = 0;
let prefix = "";
const still = async (w: Page, name: string) => {
  const to = shotsFolder(); if (!to) return;
  await mkdir(to, { recursive: true });
  await motionSettled(w).catch(() => undefined);
  await w.screenshot({ path: join(to, `${prefix}-${String(++n).padStart(2, "0")}-${name}.png`) }).catch((e) => problems.push(`still ${name}: ${e}`));
};
const save = async (name: string, text: unknown) => {
  const to = shotsFolder(); if (!to) return;
  await mkdir(to, { recursive: true });
  await writeFile(join(to, `${prefix}-${name}`), typeof text === "string" ? text : JSON.stringify(text, null, 1));
};
const step = async (w: Page, name: string, run: () => Promise<unknown>) => {
  try { await run(); await still(w, name); } catch (e) {
    problems.push(`${prefix} ${name}: ${String(e).slice(0, 700)}`);
    await still(w, `${name}-FAILED`);
    await w.keyboard.press("Escape").catch(() => undefined);
  }
};
const begin = (p: string) => { prefix = p; n = 0; problems.length = 0; };
const end = async () => { await save("problems.txt", problems.join("\n\n")); console.log(problems.join("\n")); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const shorter = (l: L) => {
  const call = walkCall(l, 45);
  const said = [...call.lines.slice(0, 12), ...call.lines.slice(-8)];
  return { call, lines: said.filter((s) => s.voice === 0).map((s) => s.text), theirLines: said.filter((s) => s.voice > 0).map((s) => s.text) };
};
const NOTES = {
  en: "## Decisions\n\n- Halden Freight starts with twelve depots, not all thirty.\n- RouteDesk costs 24 euros per vehicle per month.\n- The setup fee is six thousand euros, paid once.\n\n## Actions\n\n- Pria Raman sends the list of depot managers by Wednesday.\n- Tom Becker has the contract checked by their lawyer before the end of the month.\n- {{me}} sends the training plan by Friday and the cost sheet by Tuesday.\n\n## Open\n\n- It is not known yet who pays for the lost tablets.\n- Halden Freight signs on 15 January.",
  "zh-CN": "## 决定\n\n- 海登货运先从十二个站点开始,不是全部三十个。\n- RouteDesk 每辆车每月 24 欧元。\n- 安装费是六千欧元,只付一次。\n\n## 待办\n\n- 林若西周三之前发站长名单。\n- 周承安月底之前请律师看合同。\n- {{me}}周五之前发培训计划,周二之前发费用表。\n\n## 未定\n\n- 平板电脑丢了由谁付钱还没有定。\n- 海登货运 1 月 15 日签约。",
};
const TRUTH = {
  en: [
    { match: "twelve depots, not all thirty", verdict: "supported", sourceQuote: "We want to start with twelve depots, not all thirty." },
    { match: "24 euros per vehicle", verdict: "contradicted", sourceQuote: "forty-two euros per vehicle per month", explanation: "On the call it was forty-two euros." },
    { match: "42 euros per vehicle", verdict: "contradicted", sourceQuote: "RouteDesk costs 48 euros per vehicle per month.", explanation: "The price list says 48 euros." },
    { match: "setup fee is six thousand", verdict: "supported", sourceQuote: "And the setup fee is six thousand euros, paid once." },
    { match: "list of depot managers", verdict: "supported", sourceQuote: "I'll send the list of depot managers to you by Wednesday." },
    { match: "contract checked by their lawyer", verdict: "supported", sourceQuote: "I'll have the contract checked by our lawyer before the end of the month." },
    { match: "training plan by Friday", verdict: "supported", sourceQuote: "Then I'll send the training plan by Friday and the cost sheet by Tuesday." },
    { match: "who pays for the lost tablets", verdict: "supported", sourceQuote: "We don't know yet who pays for the lost tablets." },
    { match: "signs on 15 January", verdict: "not found" },
    { match: "12 depots first", verdict: "supported", sourceQuote: "We want to start with twelve depots, not all thirty." },
    { match: "ask Jonas", verdict: "nothing to check" },
  ],
  "zh-CN": [
    { match: "十二个站点开始", verdict: "supported", sourceQuote: "我们想先从十二个站点开始,不是全部三十个。" },
    { match: "每月 24 欧元", verdict: "contradicted", sourceQuote: "我记的是每辆车每月四十二欧元。", explanation: "会上说的是四十二欧元。" },
    { match: "每月 42 欧元", verdict: "contradicted", sourceQuote: "RouteDesk 每辆车每月 48 欧元。", explanation: "价目表写的是 48 欧元。" },
    { match: "安装费是六千欧元", verdict: "supported", sourceQuote: "另外安装费是六千欧元,只付一次。" },
    { match: "站长名单", verdict: "supported", sourceQuote: "站长名单我周三之前发给你。" },
    { match: "请律师看合同", verdict: "supported", sourceQuote: "合同我月底之前请我们的律师看一遍。" },
    { match: "周五之前发培训计划", verdict: "supported", sourceQuote: "那我周五之前发培训计划,周二之前发费用表。" },
    { match: "丢了由谁付钱", verdict: "supported", sourceQuote: "平板电脑丢了由谁来付钱。" },
    { match: "1 月 15 日签约", verdict: "not found" },
    { match: "先 12 个站点", verdict: "supported", sourceQuote: "我们想先从十二个站点开始,不是全部三十个。" },
    { match: "小顾", verdict: "nothing to check" },
  ],
};
const FIX = { en: [["24", "42"], ["Pria Raman", "Marta Olsen"]], "zh-CN": [["24", "42"], ["林若西", "何思远"]] } as const;

const core = <T>(w: Page, run: (c: CoreBridge, a: any) => Promise<T>, arg?: unknown): Promise<T> =>
  w.evaluate(({ src, a }) => {
    const c = (globalThis as any).incarnamind;
    return new Function("c", "a", `return (${src})(c,a)`)(c, a);
  }, { src: run.toString(), a: arg }) as Promise<T>;

async function files(l: L) {
  const at = await folder();
  const { call } = shorter(l);
  const paths: string[] = [];
  for (const d of call.documents) { const p = join(at, d.name); await writeFile(p, d.text); paths.push(p); }
  return { at, paths };
}

async function open(l: L, more: Parameters<typeof launchWithOwnAi>[1] = {}, width = 1440) {
  const scenario = await folder();
  const { lines, theirLines } = shorter(l);
  const { app, window } = await launchWithOwnAi(await folder(), {
    transcriber: { lines, theirLines },
    ...more,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await setWindowSize(app, window, width, 900);
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  await setLanguage(window, l);
  return { app, window, scenario };
}

for (const l of LANGS) {
  test(`new user ${l}`, async () => {
    test.setTimeout(240_000);
    begin(`A-${l}`);
    const { app, window: w } = await launchApp(await folder(), { firstRunSetup: true, examples: true, keepWindow: true });
    try {
      await setWindowSize(app, w, 1440, 900);
      await setLanguage(w, l);
      await wait(800);
      await still(w, "opens");
      for (let i = 0; i < 6; i++) {
        const panel = w.getByTestId("setup-panel");
        if (!(await panel.isVisible().catch(() => false))) break;
        const was = await panel.getAttribute("data-step").catch(() => null);
        await still(w, `setup-${was}`);
        await step(w, `after-${was}`, async () => {
          const skip = w.getByTestId("setup-skip");
          const next = w.getByTestId("setup-next");
          await ((await skip.count()) ? skip : next).first().click({ timeout: 5000 });
          await wait(700);
        });
      }
      await acceptPlainTextKeys(w).catch(() => undefined);
      await still(w, "home");
      await step(w, "plus-menu", async () => { await pointAndClick(w, w.getByTestId("plus-menu")); });
      await step(w, "first-record-sheet", async () => { await pointAndClick(w, w.getByTestId("plus-record-meeting")); await w.getByTestId("first-recording").waitFor({ timeout: 8000 }); });
      await step(w, "recording-1s", async () => { await pointAndClick(w, w.getByTestId("first-recording-start")); await wait(1000); });
      await wait(6000);
      await still(w, "recording-7s");
      await step(w, "sheet", async () => { await openMeetingSheet(w); });
      await step(w, "stopped", async () => { await stopMeeting(w); await transcriptSaved(w); await wait(1500); });
      await step(w, "stopped-page", async () => { await w.keyboard.press("Escape"); await wait(600); });
    } finally { await end(); await app.close(); }
  });

  test(`choices ${l}`, async () => {
    test.setTimeout(300_000);
    begin(`C-${l}`);
    const { app, window: w, scenario } = await open(l);
    const out = await folder();
    const editor = () => frontMind(w).getByTestId("mind-editor");
    const say = l === "en"
      ? { lead: "- Speaker 2 sends the list of depot managers by Wednesday.", named: "Marta Olsen", find: "15 January" }
      : { lead: "- 发言人 2 周三之前发站长名单。", named: "何思远", find: "1 月 15 日" };
    try {
      const { paths, at } = await files(l);
      await addDocuments(w, paths);
      await core(w, async (c) => { await c.updateSettings({ user: { authorName: "Dana Whitfield" } }); });
      await connectOwnAiStandIn(w);
      await useOutputLocation(w, out);
      await recordMeeting(w);
      await firstTranscriptLine(w); await wait(9000);
      await stopMeeting(w); await transcriptSaved(w); await wait(1200);
      const notes = NOTES[l].replace(/^- (Pria|林若西).*$/m, say.lead);
      await writeOwnAiScenario(scenario, { mode: "propose-existing", changes: [{ paragraph: "¶end+", text: notes }], reply: "Done." });
      await writeOwnAiCheckConfig(scenario, { mode: "normal", truth: TRUTH[l] } as any);
      await step(w, "written", async () => { await pointAndClick(w, w.getByTestId("meeting-write-notes")); await editor().getByText(say.lead.slice(2, 10)).first().waitFor({ timeout: 40_000 }); });
      await step(w, "checked", async () => { await noteCheck(w).and(w.locator('[data-state="look"],[data-state="checked"]')).waitFor({ timeout: 60_000 }); await wait(800); });
      const marks = frontMind(w).getByTestId("claim-mark");
      await step(w, "not-found-card", async () => {
        const box = await editor().getByText(say.find).first().boundingBox();
        let best = 0; let off = 1e9;
        for (let i = 0; i < (await marks.count()); i++) { const m = await marks.nth(i).boundingBox(); if (m && box && Math.abs(m.y - box.y) < off) { off = Math.abs(m.y - box.y); best = i; } }
        await pointAndClick(w, marks.nth(best)); await w.getByTestId("claim-card").waitFor({ timeout: 5000 }); await wait(600);
        await save("not-found.txt", await w.getByTestId("claim-card").innerText());
      });
      await w.keyboard.press("Escape"); await wait(300);
      await step(w, "named", async () => {
        await core(w, async (c, name) => {
          const id = (await c.listMeetings())[0]?.transcript?.documentId ?? "";
          await c.setTranscriptSpeakers({ documentId: id, speakers: { labels: { "Speaker 2": name }, lines: {} } });
        }, say.named);
        await save("after-name.json", await core(w, async (c) => ({ meetings: await c.listMeetings(), documents: (await c.listDocuments()).filter((d: any) => d.kind === "transcript") })));
        await save("after-name.html", await editor().innerHTML());
        await editor().getByText(say.named).first().waitFor({ timeout: 8000 }); await wait(3000);
      });
      await step(w, "check-after-name", async () => { await checkCard(w); });
      await w.keyboard.press("Escape"); await wait(300);
      const clip = await stubClipboard(w);
      await step(w, "copy-all", async () => {
        await editor().click(); await w.keyboard.press("ControlOrMeta+a"); await wait(200);
        const got = await w.evaluate(() => { const d = new DataTransfer(); document.activeElement?.dispatchEvent(new ClipboardEvent("copy", { clipboardData: d, bubbles: true, cancelable: true })); return Object.fromEntries([...d.types].map((t) => [t, d.getData(t)])); });
        await save("copied.json", { got, clip: await clip() });
      });
      await w.keyboard.press("ArrowRight");
      for (const f of ["docx", "pdf", "markdown"] as const) await step(w, `exported-${f}`, async () => {
        await exportFromMenu(w, f as any);
        const done = w.getByTestId("export-result").getByTestId("export-done");
        await done.waitFor({ timeout: 30_000 }); await wait(500);
        const file = await done.getAttribute("title");
        if (file) await copyFile(file, join(shotsFolder() ?? out, `${prefix}-notes.${f === "markdown" ? "md" : f}`));
      });
      await step(w, "recording-skipped", async () => {
        const sound = join(at, l === "en" ? "Halden call.m4a" : "海登通话.m4a");
        await writeFile(sound, "not sound");
        await w.getByTestId("add-documents-input").first().setInputFiles([sound]);
        const skipped = w.getByTestId("sidebar").getByTestId("skipped-files");
        await skipped.waitFor({ timeout: 8000 });
        await still(w, "skipped-line");
        const show = skipped.getByTestId("skipped-files-show");
        if (await show.count()) await show.click();
        await wait(500);
        await save("skipped.txt", await skipped.innerText());
      });
    } finally {
      await end(); await app.close();
      const { readdir, readFile } = await import("node:fs/promises");
      for (const d of dirs) for (const f of await readdir(d, { recursive: true }).catch(() => [])) {
        if (/\.(log|jsonl)$/.test(f)) await save(`log-${f.replace(/\W+/g, "_")}.txt`, await readFile(join(d, f), "utf8").catch(String));
        if (/\.(db|sqlite3?)$/.test(f)) try {
          const { DatabaseSync } = await import("node:sqlite" as string);
          const db = new DatabaseSync(join(d, f), { readOnly: true });
          await save(`db-${f.replace(/\W+/g, "_")}.json`, db.prepare("SELECT * FROM meetings").all());
          db.close();
        } catch (e) { await save(`db-${f.replace(/\W+/g, "_")}.error`, String(e)); }
      }
    }
  });

  test(`main ${l}`, async () => {
    test.setTimeout(420_000);
    begin(`B-${l}`);
    const { app, window: w, scenario } = await open(l);
    const out = await folder();
    const editor = () => frontMind(w).getByTestId("mind-editor");
    try {
      const { paths } = await files(l);
      await addDocuments(w, paths);
      await core(w, async (c) => { await c.updateSettings({ user: { authorName: "Dana Whitfield" } }); });
      await connectOwnAiStandIn(w);
      await useOutputLocation(w, out);
      await step(w, "recording", async () => { await recordMeeting(w); });
      const typed = shorter(l).call.typed;
      await step(w, "typed", async () => {
        await editor().click();
        await w.keyboard.type(typed[0]?.text ?? ""); await w.keyboard.press("Enter");
        await w.keyboard.type(typed[2]?.text ?? "");
        await firstTranscriptLine(w);
      });
      await step(w, "sheet-live", async () => { await openMeetingSheet(w); await wait(9000); });
      await step(w, "sheet-down", async () => { await w.keyboard.press("Escape"); await wait(7000); });
      await step(w, "stopped", async () => { await stopMeeting(w); await transcriptSaved(w); await wait(1500); });
      await step(w, "sheet-saved", async () => { await openMeetingSheet(w); });
      await step(w, "speaker-menu", async () => { await pointAndClick(w, w.getByTestId("meeting-sheet").getByTestId("transcript-speaker").nth(1)); await w.locator('[data-testid="speaker-menu"]:popover-open').waitFor({ timeout: 5000 }); });
      const menu = w.locator('[data-testid="speaker-menu"]:popover-open');
      await step(w, "speaker-named", async () => {
        await pointAndClick(w, menu.getByTestId("speaker-new")); await menu.getByTestId("speaker-name").fill(l === "en" ? "Priya Raman" : "林若溪"); await w.keyboard.press("Enter"); await wait(900);
      });
      await w.keyboard.press("Escape"); await wait(300);
      await step(w, "sheet-closed", async () => { const h = w.getByTestId("meeting-sheet-hide"); if (await h.isVisible()) await pointAndClick(w, h); await wait(400); });
      await writeOwnAiScenario(scenario, { mode: "propose-existing", holdBeforeStart: 1, key: "w", changes: [{ paragraph: "¶end+", text: NOTES[l] }], reply: l === "en" ? "The notes are written." : "笔记写好了。" });
      await writeOwnAiCheckConfig(scenario, { mode: "normal", truth: TRUTH[l], batchDelayMs: 400 } as any);
      await step(w, "writing", async () => { await pointAndClick(w, w.getByTestId("meeting-write-notes")); await wait(2500); });
      await writeFile(join(scenario, "step.w"), "1");
      await step(w, "written", async () => { await editor().getByText(l === "en" ? "Pria" : "林若西").first().waitFor({ timeout: 30_000 }); await wait(500); });
      await step(w, "checked", async () => { await noteCheck(w).and(w.locator('[data-state="look"],[data-state="checked"]')).waitFor({ timeout: 60_000 }); await wait(800); });
      await save("claims.json", await w.evaluate(() => [...document.querySelectorAll('[data-testid="mind-editor"] *')].filter((e) => [...e.attributes].some((a) => /claim|check/i.test(a.name + a.value))).map((e) => e.outerHTML.slice(0, 400))));
      const marks = frontMind(w).getByTestId("claim-mark");
      await save("marks.json", await marks.evaluateAll((all) => all.map((e) => [e.getAttribute("data-verdict") ?? e.outerHTML.slice(0, 200), e.getAttribute("aria-label")])));
      const openAt = async (words: string) => {
        const text = editor().getByText(words).first();
        const box = await text.boundingBox();
        let best = 0; let off = 1e9;
        for (let i = 0; i < (await marks.count()); i++) { const m = await marks.nth(i).boundingBox(); if (m && box && Math.abs(m.y - box.y) < off) { off = Math.abs(m.y - box.y); best = i; } }
        if (off > 30) throw new Error(`no mark beside ${words}: ${off}`);
        await pointAndClick(w, marks.nth(best)); await w.getByTestId("claim-card").waitFor({ timeout: 5000 }); await wait(600);
        await save(`card-${words.slice(0, 8)}.txt`, await w.getByTestId("claim-card").innerText());
      };
      await step(w, "check-card", async () => { await checkCard(w); });
      await step(w, "found-added", async () => { const add = w.getByTestId("found-passages-add"); await pointAndClick(w, add); await wait(1200); });
      await w.keyboard.press("Escape"); await wait(400);
      await still(w, "note-after-add");
      await step(w, "citation-card", async () => { await pointAndClick(w, editor().getByTestId("citation").first()); await wait(900); });
      await step(w, "citation-opened", async () => { const o = w.getByTestId("citation-card").getByRole("button").first(); await pointAndClick(w, o); await wait(1200); });
      await w.keyboard.press("Escape"); await wait(300);
      await step(w, "price-card", async () => { await openAt(l === "en" ? "24 euros" : "24 欧元"); });
      await step(w, "quote-opened", async () => { await pointAndClick(w, w.getByTestId("claim-card").getByTestId("claim-open-quote").first()); await wait(1500); });
      await step(w, "quote-closed", async () => { await w.keyboard.press("Escape"); await wait(500); });
      await step(w, "not-found-card", async () => { await openAt(l === "en" ? "15 January" : "1 月 15 日"); });
      await w.keyboard.press("Escape"); await wait(200);
      await step(w, "typed-card", async () => { await openAt(l === "en" ? "ask Jonas" : "小顾"); });
      await w.keyboard.press("Escape"); await wait(200);
      await w.keyboard.press("Escape");
      for (const [from, to] of FIX[l]) await step(w, `fix-${to}`, async () => {
        await w.evaluate((f) => {
          const root = [...document.querySelectorAll('[data-testid="mind-editor"]')].find((e) => (e as HTMLElement).offsetParent) as HTMLElement;
          const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let t = walk.nextNode(); t; t = walk.nextNode()) { const i = (t.textContent ?? "").indexOf(f); if (i >= 0) { root.focus(); const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + f.length); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r); return; } }
          throw new Error(`no ${f}`);
        }, from);
        await wait(300); await w.keyboard.type(to); await wait(500);
      });
      await step(w, "after-fixes", async () => { await wait(1500); });
      await step(w, "recheck-card", async () => { await checkCard(w); });
      await step(w, "rechecked", async () => { await pointAndClick(w, w.getByTestId("check-card-again")); await wait(6000); });
      await w.keyboard.press("Escape"); await wait(300);
      await step(w, "price-card-2", async () => { await openAt(l === "en" ? "42 euros" : "42 欧元"); });
      await w.keyboard.press("Escape");
      const clip = await stubClipboard(w);
      await step(w, "copy-all", async () => {
        await editor().click(); await w.keyboard.press("ControlOrMeta+a"); await wait(200);
        const got = await w.evaluate(() => { const d = new DataTransfer(); document.activeElement?.dispatchEvent(new ClipboardEvent("copy", { clipboardData: d, bubbles: true, cancelable: true })); return Object.fromEntries([...d.types].map((t) => [t, d.getData(t)])); });
        await save("copied.json", { got, clip: await clip() });
      });
      await w.keyboard.press("ArrowRight");
      await step(w, "export-menu", async () => { await pointAndClick(w, w.locator('[data-testid="export-mind"]:visible')); await wait(500); });
      await w.keyboard.press("Escape");
      for (const f of ["docx", "pdf", "markdown"] as const) await step(w, `exported-${f}`, async () => {
        await exportFromMenu(w, f as any);
        const done = w.getByTestId("export-result").getByTestId("export-done");
        await done.waitFor({ timeout: 30_000 }); await wait(800);
        const at = await done.getAttribute("title");
        if (at) await copyFile(at, join(shotsFolder() ?? out, `${prefix}-notes.${f === "markdown" ? "md" : f}`));
      });
      await writeOwnAiScenario(scenario, { mode: "propose-existing", changes: [{ paragraph: "¶end+", text: NOTES[l] }] });
      await step(w, "sheet-write-again", async () => { await openMeetingSheet(w); await wait(500); });
      await step(w, "sheet-more", async () => { await pointAndClick(w, w.getByTestId("meeting-sheet-more")); await wait(400); });
      await w.keyboard.press("Escape");
      await setWindowSize(app, w, 900, 700);
      await still(w, "narrow");
      await setWindowSize(app, w, 1440, 900);
      await step(w, "written-again", async () => { await pointAndClick(w, w.getByTestId("meeting-sheet-more")); await wait(300); await pointAndClick(w, w.getByRole("menuitem", { name: l === "en" ? "Fill in again" : /重新/ }).last()); await wait(9000); });
      await step(w, "written-again-page", async () => { const h = w.getByTestId("meeting-sheet-hide"); if (await h.isVisible()) await pointAndClick(w, h); await wait(500); });
    } finally { await end(); await app.close(); }
  });

  test(`troubles ${l}`, async () => {
    test.setTimeout(420_000);
    begin(`C-${l}`);
    const { app, window: w, scenario } = await open(l);
    try {
      await connectOwnAiStandIn(w);
      await recordMeeting(w); await firstTranscriptLine(w); await wait(3000);
      await step(w, "stopped-by-mistake", async () => { await stopMeeting(w); await wait(500); });
      await step(w, "resume", async () => { await openMeetingSheet(w); await pointAndClick(w, w.getByTestId("meeting-sheet-resume-meeting")); await wait(4500); });
      await step(w, "stopped-again", async () => { await stopMeeting(w); await transcriptSaved(w); await wait(1500); });
      await step(w, "sheet-after-resume", async () => { await openMeetingSheet(w); await wait(500); });
      await w.keyboard.press("Escape"); await wait(400);
      await writeOwnAiScenario(scenario, { mode: "signed-out" });
      await step(w, "write-signed-out", async () => { await pointAndClick(w, w.getByTestId("meeting-write-notes")); await wait(5000); });
      await writeOwnAiScenario(scenario, { mode: "service-error" });
      await step(w, "write-service-error", async () => { await pointAndClick(w, w.getByTestId("meeting-write-notes")); await wait(5000); });
      await writeOwnAiScenario(scenario, { mode: "propose-existing", changes: [{ paragraph: "¶0+", text: NOTES[l] }] });
      await writeOwnAiCheckConfig(scenario, { mode: "limit" });
      await step(w, "write-then-check-at-limit", async () => { await pointAndClick(w, w.getByTestId("meeting-write-notes")); await wait(9000); });
      await writeOwnAiControl(scenario, { signedOut: true });
      const at = await folder();
      const wav = Buffer.alloc(44 + 32000); wav.write("RIFF", 0); wav.writeUInt32LE(36 + 32000, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(32000, 40);
      for (const name of ["Call with Halden Freight.m4a", "Call.mp3", "Call.wav"]) await writeFile(join(at, name), wav);
      await step(w, "add-audio-m4a", async () => { await addDocuments(w, [join(at, "Call with Halden Freight.m4a")]).catch((e) => problems.push(`add m4a: ${String(e).slice(0, 300)}`)); await wait(1500); });
      await step(w, "add-audio-wav", async () => { await addDocuments(w, [join(at, "Call.wav")]).catch((e) => problems.push(`add wav: ${String(e).slice(0, 300)}`)); await wait(1500); });
      await save("documents.json", await core(w, async (c) => c.listDocuments()));
    } finally { await end(); await app.close(); }
  });

  test(`quiet ${l}`, async () => {
    test.setTimeout(300_000);
    begin(`D-${l}`);
    for (const [name, more] of [["nobody", { microphone: "silent", computerSound: "silent" }], ["mic-late", { microphone: "nothing" }], ["mic-denied", { microphone: "denied" }]] as const) {
      const { app, window: w, scenario } = await open(l, more as any);
      try {
        await connectOwnAiStandIn(w);
        await step(w, `${name}-start`, async () => { await recordMeeting(w); await wait(4000); });
        await wait(14_000); await still(w, `${name}-18s`);
        await step(w, `${name}-sheet`, async () => { await openMeetingSheet(w); });
        await step(w, `${name}-stopped`, async () => { await stopMeeting(w); await wait(3000); });
        await w.keyboard.press("Escape"); await wait(500);
        await still(w, `${name}-page`);
        await writeOwnAiScenario(scenario, { mode: "propose-existing", changes: [{ paragraph: "¶0+", text: "x" }] });
      } finally { await app.close(); }
    }
    await end();
  });

  test(`unshared ${l}`, async () => {
    test.setTimeout(240_000);
    begin(`F-${l}`);
    const { app, window: w, scenario } = await open(l);
    try {
      const { paths } = await files(l);
      await addDocuments(w, paths);
      const id = await core(w, async (c, a) => {
        const f = await c.createLibraryGroup({ name: a, description: "" });
        for (const d of await c.listDocuments()) await c.assignDocumentGroup(d.id, f.id);
        return f.id;
      }, l === "en" ? "Halden Freight" : "海登货运");
      await connectOwnAiStandIn(w, [id]);
      await writeOwnAiScenario(scenario, { mode: "propose-existing", changes: [{ paragraph: "¶end+", text: NOTES[l].replace(/\{\{me\}\}/g, "Dana") }] });
      await recordMeeting(w); await firstTranscriptLine(w); await wait(9000);
      await step(w, "stopped", async () => { await stopMeeting(w); await transcriptSaved(w); await wait(1500); });
      await step(w, "move-menu", async () => { await w.getByRole("button", { name: l === "en" ? "Move to…" : "移动到…" }).first().click(); await wait(700); });
      await step(w, "moved", async () => { await w.keyboard.type(l === "en" ? "Halden" : "海登"); await wait(400); await w.keyboard.press("Enter"); await wait(2500); });
      await step(w, "after-again", async () => { const b = w.getByTestId("meeting-write-notes").or(w.getByTestId("meeting-fill-again")).first(); await pointAndClick(w, b); await wait(6000); });
      const at = await folder();
      await writeFile(join(at, "Call with Halden Freight.m4a"), "x".repeat(4000));
      await writeFile(join(at, "Call.mp4"), "x".repeat(4000));
      await step(w, "add-audio", async () => { await addDocuments(w, [join(at, "Call with Halden Freight.m4a"), join(at, "Call.mp4")]).catch(() => undefined); await wait(600); });
      await step(w, "add-audio-show", async () => { await w.getByTestId("skipped-files-show").click(); await wait(700); });
    } finally { await end(); await app.close(); }
  });

  test(`closed ${l}`, async () => {
    test.setTimeout(240_000);
    begin(`E-${l}`);
    const data = await folder(); const { lines, theirLines } = shorter(l);
    const start = async () => launchWithOwnAi(data, { transcriber: { lines, theirLines } });
    let { app, window: w } = await start();
    try {
      await acceptPlainTextKeys(w); await dismissChatSetup(w); await setLanguage(w, l); await setWindowSize(app, w, 1440, 900);
      await connectOwnAiStandIn(w);
      await recordMeeting(w); await frontMind(w).getByTestId("mind-editor").click(); await w.keyboard.type(l === "en" ? "12 depots first" : "先 12 个站点");
      await firstTranscriptLine(w); await wait(8000);
      const pid = app.process().pid; await still(w, "before-kill");
      const gone = new Promise((r) => app.process().once("exit", r));
      if (pid) process.kill(pid, "SIGKILL"); await gone; await wait(1000);
      ({ app, window: w } = await start());
      await setWindowSize(app, w, 1440, 900); await wait(3000);
      await still(w, "reopened");
      await step(w, "sheet", async () => { await openMeetingSheet(w); });
    } finally { await end(); await (app as ElectronApplication).close().catch(() => undefined); }
  });
}
