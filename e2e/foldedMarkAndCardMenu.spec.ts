import { expect, type Page, test } from "@playwright/test";
import type { Editor, JSONContent } from "@tiptap/core";
import {
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  FOOTNOTE_NODE,
} from "../src/core/api";
import { FORMULA_VERSION } from "../src/shared/formula";
import { auditAccessibilityTree } from "./a11yAudit";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";

/*
 * Protects two check-mark and check-card behaviours:
 * 1. Folded-margin check marks always sit at the end of their sentence (never covering mid-sentence
 *    Citations, footnotes, number chips, or bold text), across all 8 inline shapes, on both a full
 *    folded pass (> 8 claims) and after editing a block or table cell in place.
 * 2. Stepping through an open check card with Previous/Next keeps one `More for this check` button
 *    in Chromium's accessibility tree (no stale duplicate button), closes an open `⋯` menu when the
 *    check changes, and runs subsequent `⋯` actions on the newly shown sentence.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const makeCheck = (
  id: string,
  text: string,
  kind: "contradicted" | "unsupported" = "contradicted",
): ClaimCheckAttributes => ({
  id,
  request: "req-1",
  action: "check-against-documents",
  state: kind,
  text,
  evidence: null,
  says: kind === "contradicted" ? "Source differs." : null,
  unsupported:
    kind === "unsupported"
      ? { word: "not-found", reason: "No source.", covered: null, uncovered: null }
      : null,
  calculation: null,
  reason: null,
  detail: null,
  providerId: null,
  modelId: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [],
  excluded: [],
  checkedAt: "2027-01-01T00:00:00.000Z",
});

const checkedText = (
  text: string,
  check: ClaimCheckAttributes,
  extraMarks: { type: string }[] = [],
): JSONContent => ({
  type: "text",
  text,
  marks: [{ type: CLAIM_CHECK_MARK, attrs: check }, ...extraMarks],
});

const citationNode = (quote: string): JSONContent => ({
  type: CITATION_NODE,
  attrs: {
    documentId: "doc-1",
    documentName: "Harbour report",
    contentHash: "hash-1",
    quote,
    check: "found",
    checkReason: null,
  },
});

const figureNode = (n: string): JSONContent => ({
  type: CALCULATED_FIGURE_NODE,
  attrs: {
    id: `fig-${n}`,
    analysisId: null,
    figure: {
      label: `Growth ${n}`,
      formula: "q1",
      inputs: [
        {
          name: "q1",
          label: "Q1 revenue",
          citation: {
            passageId: "p-1",
            documentId: "doc-1",
            documentName: "Harbour report",
            contentHash: "hash-1",
            pageFrom: 1,
            pageTo: 1,
            location: { kind: "rows", sheet: "Q1", from: 2, to: 2 },
            quote: `West\t${n}`,
            check: "found",
            checkReason: null,
          },
          number: {
            chars: n,
            at: 5,
            value: Number(n),
            scale: 1,
            scaleWord: null,
            unit: { kind: "plain" },
            decimals: 0,
            approximate: false,
            reading: null,
          },
          cell: { sheet: "Q1", ref: "B2", stored: null },
          unitStatement: null,
        },
      ],
      value: Number(n),
      unit: { kind: "plain" },
      approximate: false,
      shown: `${n}%`,
      show: { language: "en", as: null, decimals: null, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
    },
  },
});

const footnoteNode = (id: string, text: string): JSONContent => ({
  type: FOOTNOTE_NODE,
  attrs: { id },
  content: [{ type: "text", text }],
});

function buildEightCaseNote(): JSONContent {
  const c1 = makeCheck("e2e-1-mid-cite", "The river rose in winter.");
  const c2 = makeCheck("e2e-2-two-cites", "Ships called at berth one and berth two.");
  const c3a = makeCheck("e2e-3a-cite-before-stop", "Tides peaked in March.");
  const c3b = makeCheck("e2e-3b-cite-at-end", "Tides peaked in April");
  const c4a = makeCheck("e2e-4a-footnote-mid", "Depths were measured at noon.");
  const c4b = makeCheck("e2e-4b-footnote-end", "Depths held steady");
  const c5a = makeCheck("e2e-5a-figure-mid", "Growth hit 18% this quarter.");
  const c5b = makeCheck("e2e-5b-figure-end", "Growth hit 24%");
  const c6 = makeCheck("e2e-6-bold-mid", "The western quay opened on Monday.");
  const c7 = makeCheck(
    "e2e-7-three-lines",
    "The harbour master logged every vessel arriving through the eastern channel across the entire winter season without missing a single morning tide or evening watch.",
  );
  const c8 = makeCheck("e2e-8-table-cell", "Berth four handled cargo on Tuesday.");

  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          checkedText("The river rose ", c1),
          citationNode("River rose"),
          checkedText(" in winter.", c1),
        ],
      },
      {
        type: "paragraph",
        content: [
          checkedText("Ships called at ", c2),
          citationNode("Berth one"),
          checkedText(" berth one and ", c2),
          citationNode("Berth two"),
          checkedText(" berth two.", c2),
        ],
      },
      {
        type: "paragraph",
        content: [
          checkedText("Tides peaked in March", c3a),
          citationNode("March tides"),
          checkedText(".", c3a),
        ],
      },
      {
        type: "paragraph",
        content: [checkedText("Tides peaked in April ", c3b), citationNode("April tides")],
      },
      {
        type: "paragraph",
        content: [
          checkedText("Depths were measured", c4a),
          footnoteNode("fn-e2e-1", "Measured by lead line."),
          checkedText(" at noon.", c4a),
        ],
      },
      {
        type: "paragraph",
        content: [
          checkedText("Depths held steady", c4b),
          footnoteNode("fn-e2e-2", "No change recorded."),
        ],
      },
      {
        type: "paragraph",
        content: [
          checkedText("Growth hit ", c5a),
          figureNode("18"),
          checkedText(" this quarter.", c5a),
        ],
      },
      {
        type: "paragraph",
        content: [checkedText("Growth hit ", c5b), figureNode("24")],
      },
      {
        type: "paragraph",
        content: [
          checkedText("The ", c6),
          checkedText("western quay", c6, [{ type: "bold" }]),
          checkedText(" opened on Monday.", c6),
        ],
      },
      {
        type: "paragraph",
        content: [
          checkedText("The ", c7),
          checkedText("harbour master", c7, [{ type: "bold" }]),
          checkedText(
            " logged every vessel arriving through the eastern channel across the entire winter season without missing a single morning tide or evening watch.",
            c7,
          ),
        ],
      },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1 },
                content: [
                  {
                    type: "paragraph",
                    content: [
                      checkedText("Berth ", c8),
                      citationNode("Berth four"),
                      checkedText(" four ", c8, [{ type: "bold" }]),
                      checkedText("handled cargo on Tuesday.", c8),
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

interface FoldedAudit {
  overlaps: string[];
  misplaced: string[];
  threeLineDeltaY: number;
  markCount: number;
}

/** Checks that every folded inline mark stands clear of all chips/footnotes and at its sentence's end. */
async function auditFoldedMarks(window: Page): Promise<FoldedAudit> {
  return frontMind(window).evaluate((pane) => {
    const editorEl = pane.querySelector<HTMLElement>('[data-testid="mind-editor"]');
    const tiptap = (editorEl as unknown as { editor?: Editor })?.editor;
    if (!editorEl || !tiptap) throw new Error("Missing Note editor.");

    const marks = [...pane.querySelectorAll<HTMLElement>('[data-testid="claim-mark"]')];
    const chips = [
      ...editorEl.querySelectorAll<HTMLElement>(
        '[data-testid="citation-chip"], [data-testid="calculated-figure"], .footnote',
      ),
    ];

    const overlaps: string[] = [];
    const misplaced: string[] = [];

    const boxesOverlap = (a: DOMRect, b: DOMRect) =>
      a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;

    for (const mark of marks) {
      const id = mark.dataset.claim ?? "?";
      const mb = mark.getBoundingClientRect();
      for (const chip of chips) {
        const cb = chip.getBoundingClientRect();
        if (cb.width > 0 && cb.height > 0 && boxesOverlap(mb, cb)) {
          overlaps.push(`${id} overlaps ${chip.dataset.testid ?? chip.className}`);
        }
      }
      // Measure the end of this check's block/sentence content in DOM order.
      const spans = [...editorEl.querySelectorAll<HTMLElement>(`[data-claim-check="${id}"]`)];
      const lastSpan = spans.at(-1);
      if (!lastSpan) continue;
      const range = document.createRange();
      const walker = document.createTreeWalker(lastSpan, NodeFilter.SHOW_TEXT);
      let lastText: Text | null = null;
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if ((node.textContent?.length ?? 0) > 0) lastText = node;
      }
      if (!lastText) continue;
      range.setStart(lastText, lastText.length - 1);
      range.setEnd(lastText, lastText.length);
      const lastCharRect = [...range.getClientRects()].at(-1);
      if (!lastCharRect) continue;
      // The mark must not sit left of the last checked character on the same line, nor on an earlier line.
      if (mb.bottom < lastCharRect.top + 2) {
        misplaced.push(
          `${id} is above its last line (mark bottom ${mb.bottom} < char top ${lastCharRect.top})`,
        );
      } else if (mb.top < lastCharRect.bottom && mb.left < lastCharRect.right - 2) {
        misplaced.push(
          `${id} sits left of its sentence end (mark left ${mb.left} < char right ${lastCharRect.right})`,
        );
      }
      // For sentences ending in an inline atom (Citation, footnote, number chip), the mark must sit after it.
      const trailingAtom = lastSpan.nextElementSibling;
      if (
        trailingAtom instanceof HTMLElement &&
        trailingAtom.matches(
          '[data-testid="citation-chip"], [data-testid="calculated-figure"], .footnote, [data-citation], [data-type="calculatedFigure"], [data-footnote-id]',
        )
      ) {
        const ab = trailingAtom.getBoundingClientRect();
        if (ab.width > 0 && mb.left < ab.right - 2) {
          misplaced.push(
            `${id} sits left of trailing atom (mark left ${mb.left} < atom right ${ab.right})`,
          );
        }
      }
    }

    // Measure vertical drop from first to last line of the 3-line sentence.
    const threeSpans = [
      ...editorEl.querySelectorAll<HTMLElement>('[data-claim-check="e2e-7-three-lines"]'),
    ];
    const firstRect = threeSpans[0]?.getClientRects()[0];
    const threeMark = pane
      .querySelector<HTMLElement>('[data-testid="claim-mark"][data-claim="e2e-7-three-lines"]')
      ?.getBoundingClientRect();
    const threeLineDeltaY = firstRect && threeMark ? Math.round(threeMark.top - firstRect.top) : 0;

    return { overlaps, misplaced, threeLineDeltaY, markCount: marks.length };
  });
}

test("folded-margin check marks clear Citations, footnotes, figures, bold, 3-line wraps and table cells", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 760);
    await newMind(window);

    await frontMind(window)
      .getByTestId("mind-editor")
      .evaluate((dom, doc) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent(doc);
      }, buildEightCaseNote());

    // Split into two panes so the Note column folds margins inline (< 760px).
    await window.keyboard.press("ControlOrMeta+Alt+\\");
    await expect(window.getByTestId("tab-group")).toHaveCount(2);
    await expect(frontMind(window).locator(".claim-mark--inline")).toHaveCount(11);
    await motionSettled(window);

    // 1. Whole-Note folded pass (> 8 claims, exercises `!keepBoxes` span map)
    const whole = await auditFoldedMarks(window);
    expect(whole.markCount).toBe(11);
    expect(whole.overlaps).toEqual([]);
    expect(whole.misplaced).toEqual([]);
    expect(whole.threeLineDeltaY).toBeGreaterThanOrEqual(30);

    // 2. Edit a paragraph with a mid-sentence Citation AND the table cell in place (`keepBoxes`)
    for (const targetId of ["e2e-1-mid-cite", "e2e-8-table-cell"]) {
      await frontMind(window)
        .getByTestId("mind-editor")
        .evaluate((dom, id) => {
          const { editor } = dom as unknown as { editor: Editor };
          let at = -1;
          editor.state.doc.descendants((node, pos) => {
            if (
              at < 0 &&
              node.isText &&
              node.marks.some((m) => m.type.name === "claimCheck" && m.attrs.id === id)
            ) {
              at = pos + 1;
            }
            return at < 0;
          });
          if (at < 0) throw new Error(`Missing claim ${id}`);
          editor.view.dispatch(editor.state.tr.insertText("x", at));
        }, targetId);
      await motionSettled(window);
      const afterEdit = await auditFoldedMarks(window);
      expect(afterEdit.overlaps, `after editing ${targetId}`).toEqual([]);
      expect(afterEdit.misplaced, `after editing ${targetId}`).toEqual([]);
    }

    // 3. Unfold (close the second pane): marks return to the right margin on line 1.
    await window.keyboard.press("ControlOrMeta+w");
    await expect(window.getByTestId("tab-group")).toHaveCount(1);
    await expect(frontMind(window).locator(".claim-mark--inline")).toHaveCount(0);
    await expect(frontMind(window).getByTestId("claim-mark")).toHaveCount(11);
  } finally {
    await app.close();
  }
});

test("Previous and Next on an open check card leave one More for this check button in the AX tree and run ⋯ actions on the new sentence", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 760);
    await newMind(window);

    const c1 = makeCheck("menu-chk-1", "First harbour sentence.", "unsupported");
    const c2 = makeCheck("menu-chk-2", "Second harbour sentence.", "unsupported");
    const c3 = makeCheck("menu-chk-3", "Third harbour sentence.", "unsupported");
    await frontMind(window)
      .getByTestId("mind-editor")
      .evaluate(
        (dom, doc) => {
          (dom as unknown as { editor: Editor }).editor.commands.setContent(doc);
        },
        {
          type: "doc",
          content: [
            { type: "paragraph", content: [checkedText("First harbour sentence.", c1)] },
            { type: "paragraph", content: [checkedText("Second harbour sentence.", c2)] },
            { type: "paragraph", content: [checkedText("Third harbour sentence.", c3)] },
          ],
        } satisfies JSONContent,
      );

    await expect(frontMind(window).getByTestId("claim-mark")).toHaveCount(3);
    await pointAndClick(
      window,
      frontMind(window).locator('[data-testid="claim-mark"][data-claim="menu-chk-1"]'),
    );
    const card = window.getByTestId("claim-card");
    await expect(card).toBeVisible();
    await expect(card.getByTestId("claim-at")).toHaveText("1 of 3");

    // Open ⋯ on check 1, then step with Next / Previous while the card stays open.
    await pointAndClick(window, card.getByTestId("check-menu"));
    await expect(card.getByTestId("check-actions")).toBeVisible();

    // Press Next (triggering check change directly while ⋯ is open, then step back and forth).
    await card.getByTestId("claim-next").evaluate((btn) => (btn as HTMLButtonElement).click());
    await expect(card.getByTestId("claim-at")).toHaveText("2 of 3");
    await expect(card.getByTestId("check-actions")).not.toBeVisible();

    await pointAndClick(window, card.getByTestId("claim-next"));
    await expect(card.getByTestId("claim-at")).toHaveText("3 of 3");
    await pointAndClick(window, card.getByTestId("claim-previous"));
    await expect(card.getByTestId("claim-at")).toHaveText("2 of 3");
    await motionSettled(window);

    // Chromium's real AX tree must have zero duplicate "More for this check" buttons.
    const axFaults = await auditAccessibilityTree(window);
    const dupMenuFaults = axFaults.filter(
      (f) => f.kind === "duplicate sibling control name" && /More for this check/i.test(f.text),
    );
    expect(dupMenuFaults).toEqual([]);

    // Open ⋯ on check 2 and press Remove mark: must remove ONLY check 2, leaving 1 and 3 intact.
    await pointAndClick(window, card.getByTestId("check-menu"));
    const menu = card.getByTestId("check-actions");
    await expect(menu).toBeVisible();
    await pointAndClick(window, menu.getByTestId("claim-remove"));

    await expect(
      frontMind(window).locator('[data-testid="claim-mark"][data-claim="menu-chk-2"]'),
    ).toHaveCount(0);
    await expect(
      frontMind(window).locator('[data-testid="claim-mark"][data-claim="menu-chk-1"]'),
    ).toHaveCount(1);
    await expect(
      frontMind(window).locator('[data-testid="claim-mark"][data-claim="menu-chk-3"]'),
    ).toHaveCount(1);
  } finally {
    await app.close();
  }
});
