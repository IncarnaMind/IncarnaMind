import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { paragraph, run, wordFile } from "../tests/helpers/word";
import {
  createDataFolder,
  dismissChatSetup,
  importWordFile,
  launchApp,
  motionSettled,
  removeDataFolder,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
let home: string;
let files: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  files = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(files);
});

async function setTheme(window: Page, appearance: "light" | "dark") {
  await window.evaluate(async (mode) => {
    const bridge = (
      globalThis as unknown as {
        incarnamind: {
          updateSettings(input: { device: { appearance: "light" | "dark" } }): Promise<unknown>;
        };
      }
    ).incarnamind;
    await bridge.updateSettings({ device: { appearance: mode } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

const r = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const frac = (num: string, den: string) => `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
const sup = (base: string, exp: string) =>
  `<m:sSup><m:e>${base}</m:e><m:sup>${exp}</m:sup></m:sSup>`;
const sub = (base: string, idx: string) =>
  `<m:sSub><m:e>${base}</m:e><m:sub>${idx}</m:sub></m:sSub>`;
const rad = (body: string) =>
  `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${body}</m:e></m:rad>`;
const nary = (chr: string, lower: string, upper: string, body: string) =>
  `<m:nary><m:naryPr><m:chr m:val="${chr}"/></m:naryPr><m:sub>${lower}</m:sub><m:sup>${upper}</m:sup><m:e>${body}</m:e></m:nary>`;

function equationsDocxBytes(): Buffer {
  const inlineEq = `<m:oMath>${r("E=")}${r("m")}${sup(r("c"), r("2"))}</m:oMath>`;
  const quadratic = `<m:oMathPara><m:oMath>${r("x=")}${frac(
    `${r("-b±")}${rad(`${sup(r("b"), r("2"))}${r("-4ac")}`)}`,
    r("2a"),
  )}</m:oMath></m:oMathPara>`;
  const sum = `<m:oMathPara><m:oMath>${nary("∑", r("i=1"), r("n"), sub(r("x"), r("i")))}${r("=S")}</m:oMath></m:oMathPara>`;
  const integral = `<m:oMathPara><m:oMath>${nary("∫", r("0"), r("∞"), `${sup(r("e"), r("-x"))}${r("dx")}`)}${r("=1")}</m:oMath></m:oMathPara>`;
  const unsupported =
    `<m:oMath><m:borderBox><m:borderBoxPr><m:strikeH m:val="1"/></m:borderBoxPr>` +
    `<m:e>${r("x+1")}</m:e></m:borderBox></m:oMath>`;

  const body = [
    paragraph("Valuation Model Equations", { style: "Title" }),
    paragraph(
      `${run("The closed-form energy relation ")}${inlineEq}${run(" introduces the three primary equations below.")}`,
    ),
    paragraph("1. Roots of the characteristic polynomial:"),
    `<w:p>${quadratic}</w:p>`,
    paragraph("2. Aggregate series over all periods:"),
    `<w:p>${sum}</w:p>`,
    paragraph("3. Continuous-time normalisation integral:"),
    `<w:p>${integral}</w:p>`,
    paragraph(`${run("Unsupported struck box stays an atom: ")}${unsupported}`),
  ].join("");

  return wordFile({ body });
}

test("Word equations render with KaTeX, are editable, and unsupported equations stay atoms (#1037)", async () => {
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);

    await importWordFile(app, window, files, "Valuation Equations.docx", equationsDocxBytes());

    const editor = window.getByTestId("mind-editor");
    const inlineMath = editor.locator('[data-type="inline-math"]');
    const blockMaths = editor.locator('[data-type="block-math"]');
    await expect(inlineMath).toHaveCount(1);
    await expect(blockMaths).toHaveCount(3);
    await expect(inlineMath.locator(".katex")).toBeVisible();
    for (let i = 0; i < 3; i++) {
      await expect(blockMaths.nth(i).locator(".katex")).toBeVisible();
    }

    // Unsupported struck-box equation stays as a kept Word atom (never dropped).
    await expect(editor.locator('[data-testid="word-atom"][data-kind="equation"]')).toHaveCount(1);

    // Capture stills of the page with the three display equations + inline equation before editing.
    if (SCREENSHOTS) {
      await mkdir(SCREENSHOTS, { recursive: true });
      for (const theme of ["light", "dark"] as const) {
        await setTheme(window, theme);
        for (const width of [1100, 1600] as const) {
          await setWindowSize(app, window, width, 900);
          await motionSettled(window);
          await window.screenshot({
            path: join(SCREENSHOTS, `word-equations-${width}-${theme}.png`),
          });
        }
      }
      await setTheme(window, "light");
    }

    // Clicking an imported equation opens the LaTeX editor and editing it updates KaTeX.
    await inlineMath.click();
    const latexField = window.getByTestId("math-editor");
    await expect(latexField).toBeVisible();
    await latexField.fill("a^2 + b^2 = c^2");
    await window.keyboard.press("Enter");
    await expect(latexField).toHaveCount(0);
    await expect(inlineMath).toHaveAttribute("data-latex", "a^2 + b^2 = c^2");
    await expect(inlineMath.locator(".katex")).toBeVisible();
  } finally {
    await app.close();
  }
});
