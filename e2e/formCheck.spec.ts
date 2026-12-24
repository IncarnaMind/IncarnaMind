import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { paragraph, run, table, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  motionSettled,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * A questionnaire checked before it is sent (#5137). The scripted stand-in for Claude Code checks; no
 * model, no key.
 */

const CASES = [
  {
    language: "en",
    fact: "Staff may not work alone on client sites.",
    head: ["No.", "Question", "Answer"],
    alone: "Is lone working permitted on client sites?",
    yes: "Yes",
    no: "No",
    rows: [
      ["Do you hold ISO 27001?", "Yes"],
      ["How many people do you employ?", "146"],
      ["Do you use subcontractors?", "No"],
      ["In which year was the company founded?", "2009"],
    ],
    filler: "Answer every question in full.",
    blank: ["Do you hold a waste carrier licence?", "If no, say why"],
    prompt: "Click or tap here to enter text.",
    line: "2 questions have no answer",
    choose: "This answer is a drop-down. Choose it in Word.",
  },
  {
    language: "zh-CN",
    fact: "员工不得在客户现场单独作业。",
    head: ["序号", "问题", "回答"],
    alone: "是否允许员工在客户现场单独作业？",
    yes: "是",
    no: "否",
    rows: [
      ["是否持有 ISO 27001 证书？", "是"],
      ["贵公司有多少名员工？", "146"],
      ["是否使用分包商？", "否"],
      ["公司成立于哪一年？", "2009"],
    ],
    filler: "请完整回答每个问题。",
    blank: ["是否持有废物运输许可证？", "如否，请说明原因"],
    prompt: "单击或点击此处输入文字。",
    line: "2 个问题还没有回答",
    choose: "这个回答是下拉选项，请在 Word 里选择。",
  },
] as const;

const folders: string[] = [];
const folder = async () => {
  folders.push(await createDataFolder());
  return folders.at(-1) ?? "";
};
test.afterEach(async () => {
  for (const each of folders.splice(0)) await removeDataFolder(each);
});

const control = (properties: string, words: string) =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${run(words)}</w:sdtContent></w:sdt>`;

for (const words of CASES) {
  // protects=a form with two questions unanswered says so on its card, in the file and in the Note made from it, each press shows the next, and a wrong answer in a drop-down is shown with the right one and where to choose it; fails_when=the form is sent with "Click or tap here to enter text." for an answer and no word of it, or the card offers to write over the drop-down
  test(`a form's unanswered questions and its wrong drop-down (${words.language})`, async () => {
    test.setTimeout(120_000);
    const { language, alone, yes, no } = words;
    const [dataDir, files, bin, scenario] = [
      await folder(),
      await folder(),
      await folder(),
      await folder(),
    ];
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        {
          match: alone,
          verdict: "contradicted",
          sourceQuote: words.fact,
          change: { replace: yes, with: no },
        },
        { match: "", verdict: "nothing to check" },
      ],
    });
    const dropDown = control(
      `<w:dropDownList><w:listItem w:displayText="${yes}" w:value="1"/><w:listItem w:displayText="${no}" w:value="0"/></w:dropDownList>`,
      yes,
    );
    const [licence, why] = words.blank;
    const rows = [
      [alone, dropDown],
      ...words.rows,
      [licence, control("<w:showingPlcHdr/><w:text/>", words.prompt)],
      [why, ""],
    ];
    await writeFile(join(files, "Company policies.md"), words.fact);
    await writeFile(
      join(files, "Supplier form.docx"),
      wordFile({
        body: [
          ...Array.from({ length: 45 }, () => paragraph(words.filler)),
          table([[...words.head], ...rows.map((row, at) => [String(at + 1), ...row])]),
        ].join(""),
      }),
    );
    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    const still = async (name: string) => {
      await motionSettled(window);
      await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
    };
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [
        join(files, "Company policies.md"),
        join(files, "Supplier form.docx"),
      ]);
      await openDocumentFromAll(window, "Supplier form");
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, button);
      const blanks = window.getByTestId("file-check-card").getByTestId("file-blank-answers");
      await expect(blanks).toHaveText(words.line, { timeout: 30_000 });
      await still("file-card");
      const viewer = window.getByTestId("viewer");
      for (const question of [licence, why, licence]) {
        await pointAndClick(window, blanks);
        await expect(blanks).toHaveCount(0);
        await expect(viewer.getByText(question).first()).toBeInViewport();
        await pointAndClick(window, button);
      }

      await pointAndClick(window, window.getByTestId("file-check-edit-as-note"));
      const editor = frontMind(window).getByTestId("mind-editor");
      await expect(editor.getByText(licence)).toHaveCount(1);
      await pointAndClick(window, noteCheck(window));
      const line = window.getByTestId("health-blank-answers");
      await expect(line).toHaveText(words.line);
      for (const question of [licence, why]) {
        await pointAndClick(window, line);
        await expect(line).toHaveCount(0);
        // The words typed next go in the answer's own cell.
        await expect
          .poll(() =>
            window.evaluate(
              () => getSelection()?.anchorNode?.parentElement?.closest("tr")?.textContent ?? "",
            ),
          )
          .toContain(question);
        await pointAndClick(window, noteCheck(window));
      }

      await pointAndClick(window, window.getByTestId("health-look"));
      const card = window.getByTestId("claim-card");
      await expect(card.getByTestId("claim-change")).toContainText(no);
      await expect(card.getByTestId("claim-change-choice")).toHaveText(words.choose);
      await expect(card.getByTestId("claim-accept-change")).toHaveCount(0);
      await still("drop-down");
    } finally {
      await app.close();
    }
  });
}
