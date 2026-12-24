import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { at, FACTS, type Lang, reportLine } from "../tests/helpers/zzOtherLanguage";
import { addDocuments, createDataFolder, dismissChatSetup, documentIdOf, launchApp, motionSettled, newMind, noteCheck, pointAndClick, setLanguage, setWindowSize } from "./app";
import { askNoteOwnAi, connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig, writeOwnAiScenario } from "./ownAiStandIn";
const SHOTS = "/tmp/olw/shots";
const NAMES = { en: ["Harwick annual report 2026.pdf", "Segment figures.xlsx", "Supply agreement.docx"], zh: ["哈威克2026年年度报告.pdf", "分部数据.xlsx", "供货协议.docx"] };
const IDS = ["revenue", "units", "apac", "ceo", "start", "exclusive", "vietnam"];
for (const [src, rep] of [["en", "zh"], ["zh", "en"]] as [Lang, Lang][]) test(`note ${src} ${rep}`, async () => {
  test.setTimeout(240_000);
  const [dataDir, files, bin, scenario] = await Promise.all([createDataFolder(), createDataFolder(), createDataFolder(), createDataFolder()]);
  const paths: string[] = [];
  for (const n of NAMES[src]) { await copyFile(`/tmp/olw/files/${src}/${n}`, join(files, n)); paths.push(join(files, n)); }
  const facts = FACTS.filter((f) => IDS.includes(f.id));
  await writeOwnAiCheckConfig(scenario, { truth: [...facts.map((f) => ({
    match: reportLine(f, rep), verdict: f.doc === "none" ? "not found" : f.bad ? "contradicted" : "supported",
    sourceQuote: at(f.key, src),
    ...(f.bad && { explanation: rep === "zh" ? `来源写的是“${at(f.key, src)}”。` : `The source says “${at(f.key, src)}”.`, change: { replace: reportLine(f, rep), with: at(f.rep, rep) } }),
    ...(f.doc === "none" && { explanation: rep === "zh" ? "这些文档都没有提到这件事。" : "None of the Documents says this." }),
  })), { match: "", verdict: "own view" }] });
  const { app, window } = await launchApp(dataDir, { ownAi: await installOwnAiDriverShim(bin), extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario } });
  const shot = async (name: string) => { await motionSettled(window); await window.screenshot({ path: `${SHOTS}/note-${src}-${rep}-${name}.png` }); };
  try {
    await dismissChatSetup(window); await setWindowSize(app, window, 1440, 900); await setLanguage(window, rep === "zh" ? "zh-CN" : "en");
    await connectOwnAiStandIn(window);
    await addDocuments(window, paths);
    await newMind(window);
    await writeOwnAiScenario(scenario, { mode: "cite-script", entries: facts.map((f) => ({ text: reportLine(f, rep) })), reply: rep === "zh" ? "已写好摘要。" : "The summary is written." });
    await askNoteOwnAi(window, rep === "zh" ? "用中文总结这些英文报告" : "Summarise these Chinese reports in English");
    await shot("1-written");
    const check = noteCheck(window);
    await pointAndClick(window, check);
    await expect(check).toHaveAttribute("data-state", "look", { timeout: 90_000 });
    await shot("2-checked");
    await window.keyboard.press("Escape");
    const marks = window.getByTestId("claim-mark").and(window.locator('[data-check="contradicted"]'));
    await pointAndClick(window, marks.last());
    await expect(window.getByTestId("claim-card")).toBeVisible();
    await shot("3-contradicted");
    await window.keyboard.press("Escape");
    const docId = await documentIdOf(window, NAMES[src][0].replace(/\.pdf$/, ""));
    const contractId = await documentIdOf(window, NAMES[src][2].replace(/\.docx$/, ""));
    await writeOwnAiScenario(scenario, { mode: "cite-script", entries: facts.filter((f) => f.doc !== "none").map((f) => ({ docId: f.doc === "contract" ? contractId : docId, quoteMatch: at(f.key, src), citeQuote: at(f.src, src), text: reportLine(f, rep).replace(/([.。])$/, "{{H}}$1") })) });
    await newMind(window);
    await askNoteOwnAi(window, rep === "zh" ? "用中文总结这些英文报告，并注明出处" : "Summarise these Chinese reports in English, with Citations");
    const editor = window.locator('[data-testid="mind-editor"]:visible').first();
    await expect(editor.getByTestId("citation").first()).toBeVisible({ timeout: 30_000 });
    await shot("4-cited");
    await editor.getByTestId("citation").first().hover();
    await window.waitForTimeout(1500);
    await shot("5-citation");
    await editor.getByTestId("citation").nth(1).click();
    await window.waitForTimeout(3000);
    await shot("6-source");
    await writeFile(`${SHOTS}/note-${src}-${rep}.html`, await editor.innerHTML());
    const mindId = await window.evaluate(() => [...document.querySelectorAll("[data-mind-id]")].map((e) => e.getAttribute("data-mind-id")).at(-1));
    const word = await window.evaluate(async (id) => { const core = (globalThis as never as { incarnamind: { exportMind(id: string, o: unknown): Promise<{ data: Uint8Array }> } }).incarnamind; try { const out = await core.exportMind(id as string, { format: "docx" }); return [...new Uint8Array(out.data)]; } catch (e) { return String(e); } }, mindId);
    await writeFile(`/tmp/olw/note-${src}-${rep}.docx`, typeof word === "string" ? word : Buffer.from(word));
  } finally { await app.close(); }
});
