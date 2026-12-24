import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { at, FACTS, type Lang, reportLine } from "../tests/helpers/zzOtherLanguage";
import { openDocumentFromAll } from "./all";
import { addDocuments, createDataFolder, dismissChatSetup, launchApp, motionSettled, pointAndClick, setLanguage, setWindowSize } from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";
const SHOTS = "/tmp/olw/shots";
const shot = async (w: Page, name: string) => { await motionSettled(w); await w.screenshot({ path: `${SHOTS}/${name}.png` }); };
const NAMES = { en: ["Harwick annual report 2026.pdf", "Segment figures.xlsx", "Supply agreement.docx"], zh: ["哈威克2026年年度报告.pdf", "分部数据.xlsx", "供货协议.docx"] };
const REPORT = { en: "Report on Harwick", zh: "哈威克分析报告" };
for (const [src, rep] of [["en", "zh"], ["zh", "en"]] as [Lang, Lang][]) test(`walk ${src} ${rep}`, async () => {
  test.setTimeout(240_000);
  const [dataDir, files, bin, scenario] = await Promise.all([createDataFolder(), createDataFolder(), createDataFolder(), createDataFolder()]);
  const paths: string[] = [];
  for (const n of NAMES[src]) { await copyFile(`/tmp/olw/files/${src}/${n}`, join(files, n)); paths.push(join(files, n)); }
  await copyFile(`/tmp/olw/files/${rep}/${REPORT[rep]}.docx`, join(files, `${REPORT[rep]}.docx`)); paths.push(join(files, `${REPORT[rep]}.docx`));
  await writeOwnAiCheckConfig(scenario, { truth: [...FACTS.map((f) => ({
    match: reportLine(f, rep), verdict: f.doc === "none" ? "not found" : f.bad ? "contradicted" : "supported",
    sourceQuote: at(f.key, src),
    ...(f.bad && { explanation: rep === "zh" ? `来源写的数字与本句不同。` : `The source states another figure.`, change: { replace: reportLine(f, rep), with: at(f.rep, rep) } }),
    ...(f.doc === "none" && { explanation: rep === "zh" ? "这些文档都没有提到这件事。" : "None of the Documents says this." }),
  })), { match: "", verdict: "own view" }] });
  const { app, window } = await launchApp(dataDir, { ownAi: await installOwnAiDriverShim(bin), extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario } });
  try {
    await dismissChatSetup(window); await setWindowSize(app, window, 1440, 900); await setLanguage(window, rep === "zh" ? "zh-CN" : "en");
    await connectOwnAiStandIn(window);
    await addDocuments(window, paths);
    await openDocumentFromAll(window, REPORT[rep]);
    const check = window.getByTestId("file-check").getByTestId("note-check");
    await expect(check).toHaveAttribute("data-state", "check", { timeout: 60_000 });
    await pointAndClick(window, check);
    await expect(check).toHaveAttribute("data-state", "look", { timeout: 90_000 });
    await shot(window, `${src}-${rep}-1-card`);
    await window.keyboard.press("Escape");
    const washes = window.locator("mark.claim-wash");
    await writeFile(`${SHOTS}/${src}-${rep}.txt`, (await washes.allTextContents()).join("\n"));
    const card = window.getByTestId("claim-card");
    const marks = window.getByTestId("file-check-marks").getByTestId("claim-mark");
    const open = async (mark: Locator, name: string) => { await mark.scrollIntoViewIfNeeded(); await pointAndClick(window, mark); await expect(card).toBeVisible(); await shot(window, name); };
    await open(marks.and(window.locator('[data-check="contradicted"]')).first(), `${src}-${rep}-2-contradicted`);
    await writeFile(`${SHOTS}/${src}-${rep}-ids.txt`, (await card.locator("[data-testid]").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-testid")}: ${(e.textContent ?? "").slice(0, 120)}`))).join("\n"));
    await window.keyboard.press("Escape");
    await pointAndClick(window, check);
    await pointAndClick(window, window.getByTestId("file-check-card").getByRole("switch"));
    await window.keyboard.press("Escape");
    await shot(window, `${src}-${rep}-3-every`);
    const supported = marks.and(window.locator('[data-check="supported"]'));
    await open(supported.first(), `${src}-${rep}-4-supported`);
    await window.keyboard.press("Escape");
    const mark = supported.nth((await supported.count()) - 4);
    await open(mark, `${src}-${rep}-6-marine-card`);
    await writeFile(`${SHOTS}/${src}-${rep}-marine.txt`, (await card.textContent()) ?? "");
    await pointAndClick(window, card.getByTestId("claim-open-quote").first());
    await window.waitForTimeout(3000);
    await shot(window, `${src}-${rep}-6-marine-source`);
  } finally { await app.close(); }
});
