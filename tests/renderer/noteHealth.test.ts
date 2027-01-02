import { getSchema, type JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { everySentence } from "../../src/core/answers/checks/sentences";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  type ClaimCheckPart,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { appliedLineKey } from "../../src/renderer/src/editor/appliedEditLine";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import {
  type CheckRow,
  checkRows,
  healthSummary,
  type NoteHealth,
  noteHealth,
  sentencesToCheck,
} from "../../src/renderer/src/editor/healthCounts";
import {
  COUNT_HEALTH_NOW,
  shouldCountHealthNow,
} from "../../src/renderer/src/editor/noteHealthTiming";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import type { KeptMark } from "../../src/shared/claimChecks";
import { emptyHealth } from "../../src/shared/emptyHealth";
import { translate } from "../../src/shared/i18n";
import { sentenceKey } from "../../src/shared/mindCheck";
import { countSentence } from "../../src/shared/noteHealth";
import { leftOutKeys } from "../../src/shared/referenceEntries";
import type { Verification } from "../../src/shared/verification";
import {
  resolveWorkbookBasis,
  type WorkbookTableInput,
  workbookItemKey,
} from "../../src/shared/workbookTable";

/** The words each row of the check card goes by (src/renderer/src/editor/NoteHealth.tsx). */
const ROW_KEY = {
  look: "look",
  supported: "supported",
  ownNotes: "ownNotes",
  notYetCited: "canBeCited",
  ownViews: "ownViews",
  worksOut: "worksOut",
  checking: "checking",
  toCheck: "notChecked",
  cantCheck: "cantCheck",
} as const;

const schema = getSchema(noteExtensions());

const text = (value: string, ...marks: JSONContent["marks"][]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length > 0 && { marks: marks.flatMap((each) => each ?? []) }),
});
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const heading = (value: string): JSONContent => ({
  type: "heading",
  attrs: { level: 2 },
  content: [text(value)],
});
const citation = (check: CitationAttributes["check"]): JSONContent => ({
  type: CITATION_NODE,
  attrs: { documentId: "results", documentName: "Q3 results", quote: "38.6%", check },
});
const table = (...cells: JSONContent[]): JSONContent => ({
  type: "table",
  content: [
    {
      type: "tableRow",
      content: cells.map((cell) => ({ type: "tableCell", content: [cell] })),
    },
  ],
});

/** A sentence's check, as its mark holds it. */
function checked(
  sentence: string,
  state: ClaimCheckAttributes["state"],
  reason: ClaimCheckAttributes["reason"] = null,
  more: Partial<ClaimCheckAttributes> = {},
): JSONContent {
  const check: ClaimCheckAttributes = {
    id: `check-${sentence.length}-${state}`,
    request: "r1",
    action: "check-against-documents",
    state,
    reason,
    detail: null,
    providerId: null,
    modelId: null,
    text: sentence,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-10-12T09:00:00.000Z",
    ...more,
  };
  return text(sentence, [{ type: CLAIM_CHECK_MARK, attrs: check }]);
}

const docOf = (...blocks: JSONContent[]) => schema.nodeFromJSON({ type: "doc", content: blocks });

/** The Mind's health as its header counts it. */
function healthOf(
  doc: ProseMirrorNode,
  {
    skipped = [],
    unexamined = [],
    kept,
    wasChecked = false,
  }: {
    skipped?: readonly string[];
    unexamined?: readonly string[];
    kept?: readonly KeptMark[];
    wasChecked?: boolean;
  } = {},
): NoteHealth {
  const claims = claimsOf(doc, {
    footing: "not-yet-known",
    versions: null,
    folderId: null,
    scope: null,
  });
  return noteHealth(doc, {
    claims: claims.claims,
    citationCheck: (attributes) => attributes.check,
    skipped: new Set(skipped),
    unexamined: new Set(unexamined),
    kept: kept ?? claims.kept,
    wasChecked,
  });
}

const HEALTH_PARTS = [
  "found",
  "notFound",
  "unsupported",
  "contradicted",
  "toCheck",
  "noCitation",
] as const;
type HealthPart = (typeof HEALTH_PARTS)[number];

const parts = (health: NoteHealth): Record<HealthPart, number> =>
  Object.fromEntries(HEALTH_PARTS.map((part) => [part, health[part].length])) as Record<
    HealthPart,
    number
  >;

const NOTHING = {
  found: 0,
  notFound: 0,
  unsupported: 0,
  contradicted: 0,
  toCheck: 0,
  noCitation: 0,
};

const evidencing = (yourNoteAt?: string): CitationAttributes => ({
  passageId: "p1",
  documentId: "note",
  documentName: "Field visit",
  contentHash: "a".repeat(64),
  pageFrom: null,
  pageTo: null,
  location: null,
  quote: "Harbours publish the times of high water every week.",
  check: "found",
  checkReason: null,
  ...(yourNoteAt && { yourNoteAt }),
});

describe("A Mind's health", () => {
  test("counts the supported claims only the User's own notes back (#335)", () => {
    const doc = docOf(
      paragraph(
        checked("Harbours publish the times of high water every week.", "supported", null, {
          evidence: evidencing("2026-10-12T10:00:00.000Z"),
        }),
      ),
      paragraph(
        checked("Spring tides come at the new moon.", "supported", null, {
          evidence: evidencing(),
        }),
      ),
    );
    const health = healthOf(doc);
    expect(health.supported).toBe(2);
    expect(health.ownNotes).toHaveLength(1);
  });

  test("counts its Citations, and its claims: every one no check covers is to check, whatever its Citation (#1909)", () => {
    const doc = docOf(
      heading("Recommendation"),
      paragraph(
        text("Hold the facility at its current limit and ask Northwind for a margin report."),
      ),
      heading("Why"),
      paragraph(checked("Northwind's gross margin fell from 41.8% to 38.6% in Q3.", "supported")),
      paragraph(
        text("Net leverage was 3.1× at the end of the quarter, "),
        citation("found"),
        text(" inside the 3.5× limit in clause 7.1."),
      ),
      paragraph(
        checked("Online sales grew 12% in the quarter.", "unsupported"),
        text(" "),
        checked("The facilities end in 2027, so refinancing is the first risk.", "contradicted"),
      ),
      paragraph(text("Calder Grocers needed a covenant waiver in September.")),
    );

    expect(parts(healthOf(doc))).toEqual({
      ...NOTHING,
      found: 1,
      unsupported: 1,
      contradicted: 1,
      toCheck: 3,
      noCitation: 1,
    });
  });

  test("a Citation that can't be checked, as a scan's unsure word, counts with the can't-check Citations (#535)", () => {
    const doc = docOf(
      paragraph(
        text("Ferry passengers rose to 74,450 in June "),
        citation("cant-check"),
        text("."),
      ),
    );
    const health = healthOf(doc);
    // Neither found nor not found: the can't-check look never counts as the found check.
    expect(parts(health)).toEqual({ ...NOTHING, toCheck: 1 });
    expect(health.found).toEqual([]);
    expect(health.notFound).toEqual([]);
  });

  test("a check that failed or no longer holds is not checked yet (#1909)", () => {
    const doc = docOf(
      paragraph(text("The quote isn't on the page it cites "), citation("not-found"), text(".")),
      paragraph(
        checked("The rate limit stopped this sentence's check.", "not-checked", "rate-limit"),
      ),
      paragraph(
        // Edited since it was checked: its mark holds the text it was checked as.
        text("Edited: "),
        {
          ...checked("Online sales grew 12% in the quarter.", "supported"),
          text: "Online sales grew 15% in the quarter.",
        },
      ),
    );

    const health = healthOf(doc);
    expect(parts(health)).toEqual({ ...NOTHING, notFound: 1, toCheck: 3 });
    expect(health.checkable).toBe(3);
  });

  test("a failed check on a plain note is a claim to check, as a plain note with no check is (#1909)", () => {
    const failed = docOf(
      paragraph(
        checked("The rate limit stopped this sentence's check.", "not-checked", "rate-limit"),
      ),
    );
    expect(healthOf(failed).toCheck).toHaveLength(1);
    const plain = docOf(paragraph(text("Spring tides come at full moon.")));
    expect(healthOf(plain).toCheck).toHaveLength(1);
  });

  // protects=a Citation's state shows only on its marker, so every Citation is counted and reachable, in sentences with a verdict too; fails_when=a Citation in an unsupported, contradicted or unchecked sentence stops counting, or such a sentence also counts as having no Citation; no_claim=how the card sets it.
  test("counts every Citation, also those in a sentence with a verdict of its own", () => {
    const doc = docOf(
      paragraph(
        checked("Online sales grew 12% in the quarter.", "unsupported"),
        citation("not-found"),
        citation("not-found"),
        citation("found"),
        text(" "),
        checked("The facilities end in 2027, so refinancing is the first risk.", "contradicted"),
        citation("not-found"),
      ),
      paragraph(
        checked("The rate limit stopped this sentence's check.", "not-checked", "rate-limit"),
        citation("found"),
      ),
    );

    expect(parts(healthOf(doc))).toEqual({
      ...NOTHING,
      found: 2,
      notFound: 3,
      unsupported: 1,
      contradicted: 1,
      toCheck: 1,
    });
  });

  test("leaves out changes still waiting, Questions and headings, and offers short lines", () => {
    const change = { id: "c1", request: "r1", target: "x" };
    const doc = docOf(
      paragraph(text("The tides are strong at full moon."), {
        ...text(" A sentence the AI would add, with its Citation"),
        marks: [{ type: "proposalInsert", attrs: change }],
      }),
      {
        type: "paragraph",
        attrs: { proposal: { ...change, id: "c2", kind: "insert" } },
        content: [text("A whole paragraph the AI would add, still waiting.")],
      },
      { type: "question", content: [text("What makes the tides strong?")] },
      heading("A heading that claims a lot about tides"),
      paragraph(text("Thanks!")),
    );

    expect(parts(healthOf(doc))).toEqual({ ...NOTHING, toCheck: 2 });
  });

  test("a heading's sentence with no result is not counted beside one a check supported", () => {
    const doc = docOf({
      type: "heading",
      attrs: { level: 2 },
      content: [
        checked("Revenue rose 5% in March.", "supported"),
        text(" Costs fell 2% in March."),
      ],
    });

    const health = healthOf(doc);
    expect(health.supported).toBe(1);
    expect(parts(health)).toEqual(NOTHING);
  });

  test("a new Note of plain notes stays quiet, while a short amount counts", () => {
    const plain = docOf(paragraph(text("Thanks!")), paragraph(text("Next steps")));
    expect(healthOf(plain).toCheck).toHaveLength(0);
    expect(sentencesToCheck(EditorState.create({ doc: plain })).map((line) => line.text)).toEqual([
      "Thanks!",
      "Next steps",
    ]);
    const amount = docOf(paragraph(text("Rent: 900 a month")));
    expect(healthOf(amount).toCheck).toHaveLength(1);
    expect(healthOf(docOf(paragraph(text("Rent: 900")))).toCheck).toHaveLength(1);
    const cited = docOf(paragraph(text("Rent"), citation("found")));
    expect(healthOf(cited).toCheck).toHaveLength(1);
    const mixed = docOf(paragraph(text("Thanks! Spring tides come twice a month.")));
    expect(healthOf(mixed).toCheck).toHaveLength(2);
    expect(healthOf(plain, { wasChecked: true }).toCheck).toHaveLength(2);
    const withResult = docOf(
      paragraph(checked("Next steps", "supported")),
      paragraph(text("Thanks!")),
    );
    expect(healthOf(withResult).toCheck).toHaveLength(1);
    const chinese = docOf(paragraph(text("谢谢！")));
    expect(healthOf(chinese).toCheck).toHaveLength(0);
    expect(healthOf(docOf(paragraph(text("租金：900")))).toCheck).toHaveLength(1);
  });

  test("a plain line before a not-checked result is included in the card's walk", () => {
    const doc = docOf(
      paragraph(text("Rent")),
      paragraph(checked("The annual rent is $95,000.", "not-checked")),
    );
    const health = healthOf(doc);
    expect(health.toCheck.map((pos) => doc.resolve(pos).parent.textContent)).toEqual([
      "Rent",
      "The annual rent is $95,000.",
    ]);
  });

  test("agrees with core everySentence when a waiting insertion completes a sentence", () => {
    const change = { id: "c1", request: "r1", target: "x" };
    const doc = docOf(
      paragraph(text("The north quay holds 42 boats"), {
        ...text(" in winter."),
        marks: [{ type: PROPOSAL_INSERT_MARK, attrs: change }],
      }),
    );

    const ydoc = new Y.Doc();
    const blocks = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    const ytext = new Y.XmlText();
    p.insert(0, [ytext]);
    blocks.insert(0, [p]);
    p.setAttribute(BLOCK_ID_ATTRIBUTE, "p1");
    ytext.insert(0, "The north quay holds 42 boats");
    ytext.insert(ytext.length, " in winter.", { [PROPOSAL_INSERT_MARK]: change });

    expect(everySentence(blocks)).toHaveLength(0);
    expect(healthOf(doc).toCheck).toHaveLength(0);
  });

  test.each([
    ["en", "Harbour Ltd", "Paid", "North Line", "Due"],
    ["zh-CN", "临江", "已付", "北港", "待付"],
  ])(
    "the Note counts row values and not their short names (%s)",
    (_language, first, paid, second, due) => {
      const doc = docOf(
        table(paragraph(text(first)), paragraph(text(paid))),
        table(paragraph(text(second)), paragraph(text(due))),
      );
      const health = healthOf(doc, { wasChecked: true });
      expect(health.toCheck.map((pos) => doc.resolve(pos).parent.textContent)).toEqual([paid, due]);
      expect(checkRows(health).find(({ row }) => row === "toCheck")?.places).toHaveLength(2);
    },
  );

  test("a row's only cell, figures, Citations and standing checks are still counted", () => {
    const doc = docOf(
      table(paragraph(text("Paid"))),
      table(paragraph(text("Only")), paragraph()),
      table(paragraph(text("12 kilns")), paragraph(text("Paid"))),
      table(paragraph(text("Q3 2026")), paragraph(text("Paid"))),
      table(paragraph(text("12座窑炉")), paragraph(text("已付"))),
      table(paragraph(text("Harbour"), citation("found")), paragraph(text("Paid"))),
      table(paragraph(text("临江"), citation("found")), paragraph(text("已付"))),
      table(paragraph(checked("North", "unsupported")), paragraph(text("Paid"))),
      table(paragraph(checked("北港", "unsupported")), paragraph(text("已付"))),
      table(
        paragraph(checked("West", "unsupported", null, { kept: true })),
        paragraph(text("Due")),
      ),
      table(paragraph(text("第一季度")), paragraph(text("已付"))),
    );
    const health = healthOf(doc);
    const words = health.toCheck.map((pos) => doc.resolve(pos).parent.textContent);
    expect(words).toContain("Only");
    expect(words).toContain("12 kilns");
    expect(words).toContain("Q3 2026");
    expect(words).toContain("12座窑炉");
    expect(words).toContain("Harbour");
    expect(words).toContain("临江");
    expect(words).not.toContain("第一季度");
    expect(health.unsupported.map((pos) => doc.resolve(pos).parent.textContent)).toContain("North");
    expect(health.unsupported.map((pos) => doc.resolve(pos).parent.textContent)).toContain("北港");
    expect(health.kept.map((pos) => doc.resolve(pos).parent.textContent)).toContain("West");
  });

  // protects=a sentence the User keeps as their own view (#1111) counts as nothing to fix and isn't one to check, while its Citation still counts, until its words change; fails_when=it counts to check, or its Citation stops counting; no_claim=how the card sets it.
  test("leaves out a sentence kept as the User's own view, its Citation still counted, until it is edited", () => {
    const sentence = "Online sales grew 12% in the quarter.";
    const kept = checked(sentence, "unsupported", null, { kept: true });
    const doc = docOf(paragraph(kept, citation("found")));
    const edited = docOf(paragraph({ ...kept, text: "Online sales grew 15% in the quarter." }));

    expect(parts(healthOf(doc))).toEqual({ ...NOTHING, found: 1 });
    expect(healthOf(doc).toCheck).toHaveLength(0);
    expect(parts(healthOf(edited))).toEqual({ ...NOTHING, toCheck: 1 });
  });

  test("follows the User's edits: a Citation added to a sentence counts it found", () => {
    const before = docOf(paragraph(text("Spring tides come at full moon.")));
    const after = docOf(
      paragraph(text("Spring tides come at full moon "), citation("found"), text(".")),
    );

    expect(parts(healthOf(before))).toEqual({ ...NOTHING, toCheck: 1 });
    expect(parts(healthOf(after))).toEqual({ ...NOTHING, found: 1, toCheck: 1 });
  });

  test("a paragraph a change didn't reach counts where it is now, its Citation and its sentence moved with it (#3943)", () => {
    const before = docOf(
      paragraph(text("Spring tides come at full moon "), citation("found"), text(".")),
    );
    const counted = healthOf(before);
    const after = before.copy(
      before.content.addToStart(
        schema.nodeFromJSON(paragraph(text("Neap tides come at the quarter moons."))),
      ),
    );
    const shift = after.firstChild?.nodeSize ?? 0;

    const moved = healthOf(after);
    expect(after.child(1)).toBe(before.firstChild);
    expect(moved.found).toEqual(counted.found.map((pos) => pos + shift));
    expect(moved.toCheck).toEqual([1, ...counted.toCheck.map((pos) => pos + shift)]);
    expect(healthOf(before)).toEqual(counted);
  });

  test("counts the claims a check reads, and those the last whole-Mind check found make no claim (#737, #1909)", () => {
    const opinion = "We think the tides are lovely in spring.";
    const doc = docOf(
      paragraph(checked("Spring tides come at full moon.", "supported")),
      paragraph(text("Neap tides come at the quarter moons "), citation("found"), text(". ")),
      { type: "paragraph", attrs: { id: "answer" }, content: [text(opinion)] },
      paragraph(text("The harbour master thinks the tides are lovely in spring.")),
      paragraph(text("Thanks!")),
      heading("A heading that claims a lot about tides"),
    );

    expect(healthOf(doc).toCheck).toHaveLength(4);
    expect(healthOf(doc, { skipped: [sentenceKey(opinion)] }).toCheck).toHaveLength(3);
  });

  // protects=a line a check left out with its Block is left out there alone, and only while that Block is an entry of a reference list; a sentence still names the top-level Block it sits in, a table's for a cell (#4244); fails_when=the same words in another Block are left out too, a Block that is no entry stays left out by its key, or a cell's sentence names its cell, so a reply's table counts nothing left to check
  test("a line left out with its Block is left out there alone, and a cell's sentence names its table (#4244)", () => {
    const said = "Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.";
    const next = "Bhatia, B. (2004). Harbour Dredging Survey. Ocean Journal, 8(1), 10-22.";
    const block = (id: string, words: string) => ({
      type: "paragraph",
      attrs: { id },
      content: [text(words)],
    });
    const doc = docOf(
      block("body", said),
      { ...table(block("cell", said)), attrs: { id: "t1" } },
      { ...heading("References"), attrs: { level: 2, id: "references" } },
      block("e1", said),
      block("e2", next),
    );
    const state = EditorState.create({ doc });
    /**
     * The keys a check leaves `said` out by: in the Block `id`, as an answer about the reference
     * list writes them, or by its lines' words alone, as main's check does.
     */
    const keys = (id: string | null) => {
      const lines = sentencesToCheck(state)
        .filter(({ blockId }) => blockId === "body")
        .map(({ text: words }) => sentenceKey(words));
      return id === null ? lines : leftOutKeys(id, said, lines);
    };
    const places = (...skipped: string[]) => [
      ...new Set(sentencesToCheck(state, new Set(skipped)).map(({ blockId }) => blockId)),
    ];

    expect(places()).toEqual(["body", "t1", "e1", "e2"]);
    expect(places(...keys("e1"))).toEqual(["body", "t1", "e2"]);
    expect(places(...keys("cell"))).toEqual(["body", "t1", "e1", "e2"]);
    expect(places(...keys("body"))).toEqual(["body", "t1", "e1", "e2"]);
    // By its words alone a line is left out everywhere, but for a cell's figure.
    expect(places(...keys(null))).toEqual(["t1", "e2"]);
  });

  test("a sentence the last whole-Mind check didn't examine is still to check, and counted as not examined until a check marks it (#1682)", () => {
    const missed = "The harbour master keeps a log of every arrival.";
    const marked = "Spring tides come at full moon.";
    const doc = docOf(
      paragraph(checked(marked, "supported")),
      paragraph(text(missed)),
      paragraph(text("Neap tides come at the quarter moons.")),
    );
    const unexamined = [sentenceKey(missed), sentenceKey(marked)];

    const health = healthOf(doc, { unexamined });
    expect(health.toCheck).toHaveLength(2);
    expect(health.unexamined).toHaveLength(1);
    expect(health.toCheck).toContain(health.unexamined[0]);
    expect(healthOf(doc).unexamined).toHaveLength(0);
    const checkedSince = docOf(paragraph(checked(missed, "unsupported")));
    expect(healthOf(checkedSince, { unexamined }).unexamined).toHaveLength(0);
  });

  test("a sentence is in one part only: a claim with a Citation or no Citation is counted once", () => {
    const doc = docOf(
      paragraph(checked("Spring tides come at full moon.", "supported")),
      paragraph(text("Neap tides come at the quarter moons "), citation("found"), text(".")),
      {
        type: "paragraph",
        attrs: { id: "answer" },
        content: [text("The harbour master thinks the tides are lovely in spring.")],
      },
    );
    const health = healthOf(doc);

    expect(health.toCheck).toHaveLength(2);
    expect(health.noCitation).toHaveLength(1);
    for (const at of health.toCheck) expect(health.noCitation).not.toContain(at);
  });

  // protects=the summary counts sentences kept as written apart from charts kept as the User's view, so its line says what the button said (#3715); fails_when=a kept chart is counted as a sentence kept as written, or a kept sentence as a chart
  test("a kept sentence and a kept chart are counted apart", () => {
    const health = emptyHealth();
    const kept = { citations: [], claim: null, inTable: false, state: { kind: "kept" as const } };
    countSentence(health, { ...kept, from: 1, text: "Online sales grew 12% in the quarter." });
    countSentence(health, { ...kept, kind: "chart", from: 40, text: "Sales by month" });
    expect(health.kept).toEqual([1]);
    expect(health.keptCharts).toEqual([40]);
  });

  test("a kept sentence's same words elsewhere don't hide a contradicted mark (#1909)", () => {
    const sentence = "Online sales grew 12% in the quarter.";
    const doc = docOf(
      paragraph(checked(sentence, "unsupported", null, { kept: true })),
      paragraph(checked(sentence, "contradicted")),
    );
    const health = healthOf(doc);
    expect(parts(health)).toEqual({ ...NOTHING, contradicted: 1 });
    expect(health.toCheck).toHaveLength(0);
    expect(health.kept).toHaveLength(1);
    expect(healthSummary(health, { running: false, problem: false, unread: 0 })).toMatchObject({
      kind: "left",
    });
  });

  test("a shown verdict counts before isClaim: a contradicted figure in a table cell and a contradicted short line (#1909)", () => {
    const cell = docOf(table(paragraph(checked("100", "contradicted"))));
    expect(parts(healthOf(cell))).toEqual({ ...NOTHING, contradicted: 1 });
    expect(healthOf(cell).checkable).toBe(1);
    const short = docOf(paragraph(checked("Next steps", "contradicted")));
    expect(parts(healthOf(short))).toEqual({ ...NOTHING, contradicted: 1 });
    const figure = docOf(paragraph(checked("38.6%", "unsupported")));
    expect(parts(healthOf(figure))).toEqual({ ...NOTHING, unsupported: 1 });
  });

  test("a sentence the last whole-Mind check skipped and a later check marked still counts (#1909)", () => {
    const sentence = "Spring tides come at full moon.";
    const doc = docOf(paragraph(checked(sentence, "not-checked", "failed")));
    const health = healthOf(doc, { skipped: [sentenceKey(sentence)] });
    expect(parts(health)).toEqual({ ...NOTHING, toCheck: 1 });
    expect(health.failed).toHaveLength(1);
  });

  test("the card says everything is checked only with nothing left; a supported sentence with no Citation counts as done (#1909, #1941, #2831)", () => {
    const cited = healthOf(
      docOf(paragraph(checked("Spring tides come at full moon.", "supported"), citation("found"))),
    );
    expect(healthSummary(cited, { running: false, problem: false, unread: 0 })).toEqual({
      kind: "all",
    });
    expect(cited.checkedAt).toBe("2026-10-12T09:00:00.000Z");
    expect(healthSummary(cited, { running: true, problem: false, unread: 0 })).toBeNull();
    expect(healthSummary(cited, { running: false, problem: true, unread: 0 })).toBeNull();
    // A narrowed check that couldn't read a file keeps the note's state amber (D266).
    expect(healthSummary(cited, { running: false, problem: false, unread: 1 })).toBeNull();
    const uncited = healthOf(
      docOf(paragraph(checked("Spring tides come at full moon.", "supported"))),
    );
    expect(healthSummary(uncited, { running: false, problem: false, unread: 0 })).toEqual({
      kind: "all",
    });
  });

  // A note with one Citation and three supported sentences without one: all four are supported,
  // and nothing holds back "Everything checked" (#2831).
  test("a note with one Citation and three supported sentences without one is all checked (#2831)", () => {
    const health = healthOf(
      docOf(
        paragraph(checked("Spring tides come at full moon.", "supported"), citation("found")),
        paragraph(checked("Neap tides come at the quarter moons.", "supported")),
        paragraph(checked("The tides follow the moon's pull.", "supported")),
        paragraph(checked("The harbour master watches the tides.", "supported")),
      ),
    );

    expect(health.supported).toBe(4);
    expect(health.noCitation).toHaveLength(3);
    expect(checkRows(health).map(({ row, places }) => [row, places.length])).toEqual([
      ["supported", 4],
    ]);
    expect(healthSummary(health, { running: false, problem: false, unread: 0 })).toEqual({
      kind: "all",
    });
  });

  test("the card's summary counts what its rows show: supported, what needs a look by reason, and what is left (#1941, #2831)", () => {
    const health = healthOf(
      docOf(
        paragraph(checked("Spring tides come at full moon.", "supported"), citation("found")),
        paragraph(checked("Online sales grew 12% in the quarter.", "unsupported")),
        paragraph(
          checked("The facilities end in 2027, so refinancing is the first risk.", "contradicted"),
        ),
        paragraph(text("The quote isn't on the page it cites "), citation("not-found"), text(".")),
        paragraph(checked("Neap tides come at the quarter moons.", "supported")),
      ),
    );

    // The sentence not checked whose Citation isn't found needs a look, counted once (#2831).
    expect(healthSummary(health, { running: false, problem: false, unread: 0 })).toEqual({
      kind: "left",
      summary: {
        supported: 2,
        look: { claims: 3, contradicted: 1, unsupported: 1, notFound: 1 },
        toCheck: 1,
        noCitation: 1,
        notYetCited: 0,
      },
    });
    expect(checkRows(health).map(({ row, places }) => [row, places.length])).toEqual([
      ["look", 3],
      ["supported", 2],
    ]);
  });

  // A claim with two missing Citations, and a claim with a verdict problem and a missing
  // Citation: the headline counts claims, once each, and the reason counts the Citations.
  test("the Needs-a-look headline counts claims once and names the Citations in its reason (#1941)", () => {
    const twice = healthOf(
      docOf(
        paragraph(
          checked("Spring tides come at full moon.", "supported"),
          citation("not-found"),
          citation("not-found"),
        ),
      ),
    );
    expect(healthSummary(twice, { running: false, problem: false, unread: 0 })).toMatchObject({
      kind: "left",
      summary: {
        supported: 1,
        look: { claims: 1, contradicted: 0, unsupported: 0, notFound: 2 },
      },
    });

    const both = healthOf(
      docOf(
        paragraph(
          checked("Online sales grew 12% in the quarter.", "unsupported"),
          citation("not-found"),
        ),
      ),
    );
    expect(healthSummary(both, { running: false, problem: false, unread: 0 })).toMatchObject({
      kind: "left",
      summary: {
        supported: 0,
        look: { claims: 1, contradicted: 0, unsupported: 1, notFound: 1 },
      },
    });
  });

  test("says nothing about a check with nothing to read, or one that runs or shows a problem (#1915, #1941)", () => {
    const empty = healthOf(docOf(paragraph(text("Thanks!"))), {
      skipped: [sentenceKey("Thanks!")],
    });
    expect(healthSummary(empty, { running: false, problem: false, unread: 0 })).toBeNull();
    const checking = healthOf(
      docOf(paragraph(checked("Spring tides come at full moon.", "checking"))),
    );
    expect(parts(checking)).toEqual(NOTHING);
    expect(checking.checkable).toBe(1);
    expect(checking.checking).toHaveLength(1);
    expect(checking.toCheck).toHaveLength(0);
    expect(healthSummary(checking, { running: false, problem: false, unread: 0 })).toBeNull();
  });

  test("a table's value cell with a figure is still to check though the last whole-Note check left its words out, as the core still sends it; the paragraph with those words isn't (#2447)", () => {
    const doc = docOf(
      paragraph(text("540")),
      table(paragraph(text("Fuel")), paragraph(text("540"))),
      table(paragraph(text("540"))),
    );

    expect(healthOf(doc).toCheck).toHaveLength(3);
    const left = healthOf(doc, { skipped: [sentenceKey("540")] });
    expect(left.toCheck).toHaveLength(2);
    expect(left.tableCells).toEqual(left.toCheck);
  });

  test("counts a table cell's claim, on its own line (#1909)", () => {
    const doc = docOf(
      table(
        paragraph(text("Revenue, LTM, was strong")),
        paragraph(text("Net leverage was 2.4× at the end of the quarter")),
      ),
    );
    const health = healthOf(doc);

    expect(health.toCheck).toHaveLength(2);
    expect(health.tableCells).toEqual(health.toCheck);
  });
});

describe("The check card's rows (#2831)", () => {
  const say = (language: "en" | "zh-CN", row: CheckRow, count: number) =>
    translate(
      language,
      count === 1 ? `checks.row.${ROW_KEY[row]}.one` : `checks.row.${ROW_KEY[row]}`,
      { count: String(count) },
    );

  // protects=the card counts sentences, each once by its one state, in one row a state, and the rows add up to the sentences a check reads, in English and Chinese, with no row of Citations and no claim noun (#2831's acceptance); fails_when=a sentence counts in two rows, a Citation found is a row, a row says "claim", or the rows don't add up; no_claim=how the rows look.
  test("a Note with a sentence in each state shows one row a state, adding up to the sentences checked", () => {
    const doc = docOf(
      paragraph(checked("Neap tides are twice as strong.", "unsupported")),
      paragraph(checked("Revenue fell 5% in the quarter.", "contradicted")),
      paragraph(checked("Spring tides come at full moon.", "supported"), citation("not-found")),
      paragraph(checked("Spring tides come at new moon too.", "supported"), citation("found")),
      paragraph(checked("Sea levels rose by a metre in a century.", "supported")),
      paragraph(checked("The harbour floods every winter here.", "checking")),
      paragraph(checked("The ferry runs twice a day.", "not-checked", "failed")),
      paragraph(text("The harbour office posts the times each week.")),
      paragraph(checked("The lease is held in the locked folder.", "not-checked", "kept-inside")),
    );
    const health = healthOf(doc);
    const rows = checkRows(health);

    expect(rows.map(({ row, places }) => [row, places.length])).toEqual([
      ["look", 3],
      ["supported", 2],
      ["checking", 1],
      ["toCheck", 2],
      ["cantCheck", 1],
    ]);
    const counted = rows.filter(({ row }) => row !== "ownNotes");
    expect(counted.reduce((sum, { places }) => sum + places.length, 0)).toBe(health.checkable);
    expect(new Set(counted.flatMap(({ places }) => places)).size).toBe(health.checkable);

    expect(rows.map(({ row, places }) => say("en", row, places.length))).toEqual([
      "3 need a look",
      "2 supported",
      "1 being checked",
      "2 not checked yet",
      "1 can’t be checked",
    ]);
    expect(rows.map(({ row, places }) => say("zh-CN", row, places.length))).toEqual([
      "3 处需要留意",
      "2 句有依据",
      "1 句正在核对",
      "2 句未核对",
      "1 句无法核对",
    ]);
    for (const language of ["en", "zh-CN"] as const) {
      const words = rows.map(({ row, places }) => say(language, row, places.length)).join(" ");
      expect(words).not.toMatch(/claim|Citation|说法|引用/);
    }
    expect(say("en", "look", 1)).toBe("1 needs a look");
    expect(say("en", "toCheck", 1)).toBe("1 not checked yet");
    expect(say("en", "cantCheck", 2)).toBe("2 can’t be checked");
    expect(say("zh-CN", "cantCheck", 2)).toBe("2 句无法核对");
    expect(say("zh-CN", "ownNotes", 1)).toBe("1 句仅以你的笔记为依据");
  });

  // protects=rows with nothing don't show: a Note checked whole, all supported, has the supported row alone (#2831); fails_when=an empty row shows, or Citations found make a row; no_claim=none beyond protects.
  test("rows with nothing don't show", () => {
    const doc = docOf(
      paragraph(checked("Spring tides come at full moon.", "supported"), citation("found")),
    );
    expect(checkRows(healthOf(doc)).map(({ row }) => row)).toEqual(["supported"]);
  });

  /** Each row's count, and that the rows count every sentence a check reads once (own notes are of the supported). */
  const rowsOf = (health: NoteHealth) => {
    const rows = checkRows(health);
    const counted = rows.filter(({ row }) => row !== "ownNotes");
    expect(counted.reduce((sum, { places }) => sum + places.length, 0)).toBe(health.checkable);
    expect(new Set(counted.flatMap(({ places }) => places)).size).toBe(health.checkable);
    return rows.map(({ row, places }) => [row, places.length]);
  };
  const part = (
    start: number,
    end: number,
    verdict: ClaimCheckPart["verdict"],
  ): ClaimCheckPart => ({
    span: { start, end },
    kind: "fact",
    verdict,
    evidence: [],
    says: null,
    unsupported: null,
    calculation: null,
    reason: null,
    detail: null,
    versions: [],
    excluded: [],
    citedCaseUnchecked: false,
    citedCaseFound: false,
  });

  // protects=a sentence whose parts disagree counts once, by its worst part (#2831); fails_when=it counts in two rows, or as supported; no_claim=how the parts are judged.
  test("a sentence with mixed part verdicts counts once, under needs a look", () => {
    const sentence = "Spring tides come at full moon and neap tides are twice as strong.";
    const doc = docOf(
      paragraph(
        checked(sentence, "unsupported", null, {
          parts: [part(0, 32, "supported"), part(33, sentence.length, "unsupported")],
        }),
        citation("found"),
      ),
      paragraph(checked("Sea levels rose by a metre in a century.", "supported")),
    );
    expect(rowsOf(healthOf(doc))).toEqual([
      ["look", 1],
      ["supported", 1],
    ]);
  });

  // protects=a sentence the check found to be its writer's own view counts once, in a row of its own in English and Chinese, never under needs a look or supported, and leaves nothing to do (#3322); fails_when=it counts as a look, as supported or as not checked, or has no row; no_claim=the row's mark.
  test("the writer's own view has a row of its own, never a look", () => {
    const view = {
      word: "own-view" as const,
      reason: "The review says nothing of hiring.",
      covered: null,
      uncovered: null,
    };
    const doc = docOf(
      paragraph(
        checked("We should add two agents by May.", "unsupported", null, { unsupported: view }),
      ),
      paragraph(
        checked("In my view the team will cope next year.", "unsupported", null, {
          unsupported: view,
        }),
      ),
      paragraph(checked("Spring tides come at full moon.", "supported"), citation("found")),
    );
    const health = healthOf(doc);
    expect(rowsOf(health)).toEqual([
      ["supported", 1],
      ["ownViews", 2],
    ]);
    expect(health.lookClaims).toEqual([]);
    expect(health.unsupported).toEqual([]);
    expect(say("en", "ownViews", 2)).toBe("2 of the writer’s own views");
    expect(say("en", "ownViews", 1)).toBe("1 of the writer’s own views");
    expect(say("zh-CN", "ownViews", 2)).toBe("2 句作者的判断");
    expect(healthSummary(health, { running: false, problem: false, unread: 0 })).toEqual({
      kind: "all",
    });
  });

  // protects=a sentence kept as the User's view is no sentence a check reads and has no row, unless a Citation of it isn't found, which puts it under needs a look (#2831); fails_when=a kept sentence counts as not checked, or its missing quote hides; no_claim=how the card names kept sentences.
  test("a kept sentence has no row, unless its Citation isn't found", () => {
    const kept = (sentence: string) => checked(sentence, "unsupported", null, { kept: true });
    const quiet = healthOf(
      docOf(
        paragraph(kept("Online sales grew 12% in the quarter."), citation("found")),
        paragraph(checked("Sea levels rose by a metre in a century.", "supported")),
      ),
    );
    expect(rowsOf(quiet)).toEqual([["supported", 1]]);
    expect(quiet.kept).toHaveLength(1);
    const missing = healthOf(
      docOf(paragraph(kept("Online sales grew 12% in the quarter."), citation("not-found"))),
    );
    expect(rowsOf(missing)).toEqual([["look", 1]]);
    expect(missing.kept).toHaveLength(0);
  });

  // protects=a sentence edited since its check (↻) counts once, not checked (#2831); fails_when=it still counts as supported, or in two rows; no_claim=the re-check's words.
  test("a sentence edited since its check counts once, not checked", () => {
    const sentence = "Online sales grew 12% in the quarter.";
    const edited = {
      ...checked(sentence, "supported"),
      text: "Online sales grew 15% in the quarter.",
    };
    const doc = docOf(
      paragraph(edited, citation("found")),
      paragraph(checked("Sea levels rose by a metre in a century.", "supported")),
    );
    const health = healthOf(doc);
    expect(health.recheck).toHaveLength(1);
    expect(rowsOf(health)).toEqual([
      ["supported", 1],
      ["toCheck", 1],
    ]);
  });

  // protects=the supported sentences only the User's own notes back are named under supported, never counted twice (#335, #2831); fails_when=they add to the rows' total; no_claim=none beyond protects.
  test("the own-notes line is named under supported and adds nothing to the total", () => {
    const doc = docOf(
      paragraph(
        checked("Harbours publish the times of high water every week.", "supported", null, {
          evidence: evidencing("2026-10-12T10:00:00.000Z"),
        }),
      ),
      paragraph(
        checked("Spring tides come at the new moon.", "supported", null, {
          evidence: evidencing(),
        }),
      ),
    );
    expect(rowsOf(healthOf(doc))).toEqual([
      ["supported", 2],
      ["ownNotes", 1],
    ]);
  });

  // protects=a Citation not found on a sentence no check has read puts it under needs a look, counted once, and so does one on a sentence that isn't a claim (#2831); fails_when=it hides, leaving the badge green, or counts as not checked too; no_claim=the reason's words.
  test("a Citation not found on a sentence that isn't checked puts it under needs a look", () => {
    const doc = docOf(
      paragraph(text("The quote isn't on the page it cites "), citation("not-found"), text(".")),
      paragraph(text("I think this is right "), citation("not-found"), text(".")),
      paragraph(checked("Sea levels rose by a metre in a century.", "supported")),
    );
    const health = healthOf(doc);
    expect(rowsOf(health)).toEqual([
      ["look", 2],
      ["supported", 1],
    ]);
    expect(healthSummary(health, { running: false, problem: false, unread: 0 })).toMatchObject({
      kind: "left",
      summary: { look: { claims: 2, notFound: 2 } },
    });
  });

  // protects=a sentence the last whole check couldn't sort is under not checked, named on that check's line too (#2831); fails_when=it sits in no row, so the rows don't add up; no_claim=the line's words.
  test("a sentence the last check couldn't sort is under not checked", () => {
    const unsorted = "The harbour office posts the times each week.";
    const health = healthOf(
      docOf(
        paragraph(text(unsorted)),
        paragraph(checked("Sea levels rose by a metre in a century.", "supported")),
      ),
      { unexamined: [sentenceKey(unsorted)] },
    );
    expect(health.unexamined).toHaveLength(1);
    expect(rowsOf(health)).toEqual([
      ["supported", 1],
      ["toCheck", 1],
    ]);
  });

  test("workbook health enforces strict cells-map gating, basis-keyed skips, symbol cells, and formula-only text claims (#3920)", () => {
    const row = (
      cells: { type: "tableHeader" | "tableCell"; id?: string; content: JSONContent }[],
    ) => ({
      type: "tableRow",
      content: cells.map((cell) => ({
        type: cell.type,
        content: [
          {
            type: "paragraph",
            ...(cell.id ? { attrs: { [BLOCK_ID_ATTRIBUTE]: cell.id } } : {}),
            content: cell.content.content,
          },
        ],
      })),
    });
    const legacyWb = {
      sheet: "Vert",
      range: null,
      checked: 0,
      unsaved: 0,
      unchecked: 0,
      differs: [],
      formulaBlocks: [],
      typedBlocks: ["b3", "c3"],
    };
    const perCellWb = {
      ...legacyWb,
      cells: {
        a3: "Vert!A3",
        b3: "Vert!B3",
        c3: "Vert!C3",
        a4: "Vert!A4",
        b4: "Vert!B4",
        c4: "Vert!C4",
      },
    };
    const doc = docOf(heading("Annual revenue summary"), {
      type: "table",
      content: [
        row([
          { type: "tableHeader", content: paragraph(text("Item")) },
          { type: "tableHeader", content: paragraph(text("2026")) },
          { type: "tableHeader", content: paragraph(text("2027")) },
        ]),
        row([
          { type: "tableCell", id: "a3", content: paragraph() },
          {
            type: "tableCell",
            id: "b3",
            content: paragraph(
              checked("200", "supported", null, { id: "mark-b3", judgedWith: { file: "hash" } }),
            ),
          },
          { type: "tableCell", id: "c3", content: paragraph(text("300")) },
        ]),
        row([
          { type: "tableCell", id: "a4", content: paragraph(text("Overview")) },
          { type: "tableCell", id: "b4", content: paragraph(text("Annual revenue summary")) },
          { type: "tableCell", id: "c4", content: paragraph() },
        ]),
      ],
    });
    const claims = claimsOf(doc, {
      footing: "not-yet-known",
      versions: null,
      folderId: null,
      scope: null,
    }).claims;

    // Per-cell (#3920, cells present): mark on B3 does NOT hide C3, and skipping heading
    // "Annual revenue summary" does NOT hide table cell B4 ("Annual revenue summary"); A4
    // ("Overview") only labels its row (#3506).
    const perCell = noteHealth(doc, {
      claims,
      citationCheck: (attributes) => attributes.check,
      skipped: new Set([sentenceKey("Annual revenue summary")]),
      workbook: perCellWb,
    });
    expect(perCell.toCheck).toHaveLength(2);

    // Pre-#3920 legacy workbook (cells absent): keeps row-anchored behavior (mark-b3 covers c3;
    // row-claim skip covers b4).
    const legacy = noteHealth(doc, {
      claims,
      citationCheck: (attributes) => attributes.check,
      skipped: new Set([
        sentenceKey("Annual revenue summary"),
        sentenceKey("Overview — 2026: Annual revenue summary"),
      ]),
      workbook: legacyWb,
    });
    expect(legacy.toCheck).toHaveLength(0);

    // Per-cell workbook: formula-only row excludes formula C3 but keeps text claim "Approved by the board",
    // checklist symbol "✓" counts in toCheck, and Blocker 3 skip on "Prepared by | Finance team"
    // withdraws when "Prepared by" is edited to "Approved by".
    const richVerification: Verification = {
      documentId: "doc-1",
      documentName: "Audit.xlsx",
      pages: {
        h1: 1,
        h2: 1,
        h3: 1,
        a2: 1,
        b2: 1,
        c2: 1,
        a3: 1,
        b3: 1,
        c3: 1,
        a4: 1,
        b4: 1,
      },
      claims: null,
      comments: false,
      workbook: {
        sheet: "Audit",
        range: null,
        checked: 1,
        unsaved: 0,
        unchecked: 0,
        differs: [],
        formulaBlocks: ["b3"],
        typedBlocks: [],
        cells: {
          h1: "Audit!A1",
          h2: "Audit!B1",
          h3: "Audit!C1",
          a2: "Audit!A2",
          b2: "Audit!B2",
          c2: "Audit!C2",
          a3: "Audit!A3",
          b3: "Audit!B3",
          c3: "Audit!C3",
          a4: "Audit!A4",
          b4: "Audit!B4",
        },
      },
    };
    const buildRichDoc = (row4Label: string) =>
      docOf({
        type: "table",
        content: [
          row([
            { type: "tableHeader", id: "h1", content: paragraph(text("Item")) },
            { type: "tableHeader", id: "h2", content: paragraph(text("Held")) },
            { type: "tableHeader", id: "h3", content: paragraph(text("Notes")) },
          ]),
          row([
            { type: "tableCell", id: "a2", content: paragraph(text("ISO 27001")) },
            { type: "tableCell", id: "b2", content: paragraph(text("✓")) },
            { type: "tableCell", id: "c2", content: paragraph() },
          ]),
          row([
            { type: "tableCell", id: "a3", content: paragraph(text("Total")) },
            { type: "tableCell", id: "b3", content: paragraph(text("500")) },
            { type: "tableCell", id: "c3", content: paragraph(text("Approved by the board")) },
          ]),
          row([
            { type: "tableCell", id: "a4", content: paragraph(text(row4Label)) },
            { type: "tableCell", id: "b4", content: paragraph(text("Finance team")) },
            { type: "tableCell", content: paragraph() },
          ]),
        ],
      });
    const tableInput: WorkbookTableInput[] = [
      {
        caption: "",
        headings: ["Item", "Held", "Notes"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: true,
            cells: [
              { blockId: "h1", text: "Item", isFormula: false, isTyped: false, sentences: [] },
              { blockId: "h2", text: "Held", isFormula: false, isTyped: false, sentences: [] },
              { blockId: "h3", text: "Notes", isFormula: false, isTyped: false, sentences: [] },
            ],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: "a2",
                cellRef: "Audit!A2",
                text: "ISO 27001",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "a2", occurrence: 0, text: "ISO 27001" }],
              },
              {
                blockId: "b2",
                cellRef: "Audit!B2",
                text: "✓",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "b2", occurrence: 0, text: "✓" }],
              },
              {
                blockId: "c2",
                cellRef: "Audit!C2",
                text: "",
                isFormula: false,
                isTyped: false,
                sentences: [],
              },
            ],
          },
          {
            excelRow: 3,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: "a3",
                cellRef: "Audit!A3",
                text: "Total",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "a3", occurrence: 0, text: "Total" }],
              },
              {
                blockId: "b3",
                cellRef: "Audit!B3",
                text: "500",
                isFormula: true,
                isTyped: false,
                sentences: [{ blockId: "b3", occurrence: 0, text: "500" }],
              },
              {
                blockId: "c3",
                cellRef: "Audit!C3",
                text: "Approved by the board",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "c3", occurrence: 0, text: "Approved by the board" }],
              },
            ],
          },
          {
            excelRow: 4,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: "a4",
                cellRef: "Audit!A4",
                text: "Prepared by",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "a4", occurrence: 0, text: "Prepared by" }],
              },
              {
                blockId: "b4",
                cellRef: "Audit!B4",
                text: "Finance team",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "b4", occurrence: 0, text: "Finance team" }],
              },
              { blockId: "", text: "", isFormula: false, isTyped: false, sentences: [] },
            ],
          },
        ],
      },
    ];
    const resolved = resolveWorkbookBasis(tableInput, undefined, new Set());
    const b4Skip = resolved.items.get(workbookItemKey("b4", 0, "Finance team"))?.skipKey ?? "";

    // With row 4 ("Prepared by | Finance team") skipped: toCheck holds b2 ("✓") and c3
    // ("Approved by the board") = 2; formula b3 excluded, and the row labels a2 ("ISO 27001"),
    // a3 ("Total") and a4 only label their rows (#3506).
    const beforeEdit = noteHealth(buildRichDoc("Prepared by"), {
      claims: [],
      citationCheck: (attributes) => attributes.check,
      skipped: new Set([b4Skip]),
      verification: richVerification,
    });
    expect(beforeEdit.toCheck).toHaveLength(2);

    // Editing "Prepared by" -> "Approved by" withdraws row 4's skip, adding b4 to toCheck (+1 = 3).
    const afterEdit = noteHealth(buildRichDoc("Approved by"), {
      claims: [],
      citationCheck: (attributes) => attributes.check,
      skipped: new Set([b4Skip]),
      verification: richVerification,
    });
    expect(afterEdit.toCheck).toHaveLength(3);

    // P1-2: short-label symbol cells (HIPAA | ✓, HIPAA | —, SOC2 | ✗, GDPR | —) count in toCheck when unmarked!
    const shortVerification: Verification = {
      documentId: "doc-2",
      documentName: "ShortSymbols.xlsx",
      pages: { sh1: 1, sh2: 1, sa2: 1, sb2: 1, sa3: 1, sb3: 1, sa4: 1, sb4: 1, sa5: 1, sb5: 1 },
      claims: null,
      comments: false,
      workbook: {
        sheet: "Check",
        range: null,
        checked: 0,
        unsaved: 0,
        unchecked: 0,
        differs: [],
        formulaBlocks: [],
        typedBlocks: [],
        cells: {
          sh1: "Check!A1",
          sh2: "Check!B1",
          sa2: "Check!A2",
          sb2: "Check!B2",
          sa3: "Check!A3",
          sb3: "Check!B3",
          sa4: "Check!A4",
          sb4: "Check!B4",
          sa5: "Check!A5",
          sb5: "Check!B5",
        },
      },
    };
    const shortDoc = docOf({
      type: "table",
      content: [
        row([
          { type: "tableHeader", id: "sh1", content: paragraph(text("Std")) },
          { type: "tableHeader", id: "sh2", content: paragraph(text("Held")) },
        ]),
        row([
          { type: "tableCell", id: "sa2", content: paragraph(text("HIPAA")) },
          { type: "tableCell", id: "sb2", content: paragraph(text("✓")) },
        ]),
        row([
          { type: "tableCell", id: "sa3", content: paragraph(text("HIPAA")) },
          { type: "tableCell", id: "sb3", content: paragraph(text("—")) },
        ]),
        row([
          { type: "tableCell", id: "sa4", content: paragraph(text("SOC2")) },
          { type: "tableCell", id: "sb4", content: paragraph(text("✗")) },
        ]),
        row([
          { type: "tableCell", id: "sa5", content: paragraph(text("GDPR")) },
          { type: "tableCell", id: "sb5", content: paragraph(text("—")) },
        ]),
      ],
    });
    const shortHealth = noteHealth(shortDoc, {
      claims: [],
      citationCheck: (attributes) => attributes.check,
      verification: shortVerification,
    });
    // All 4 symbol cells (✓, —, ✗, —) are counted in toCheck; their row labels only label their rows (#3506).
    expect(shortHealth.toCheck).toHaveLength(4);
  });

  test("sentences inside waiting deletions or replacements are excluded from health counts", () => {
    const proposal = { id: "p1", request: "r1" };
    const doc = docOf(
      paragraph(
        {
          type: "text",
          text: "The north quay holds 42 boats.",
          marks: [{ type: PROPOSAL_DELETE_MARK, attrs: proposal }],
        },
        {
          type: "text",
          text: "The 07:40 crossing leaves at 07:55.",
          marks: [{ type: PROPOSAL_INSERT_MARK, attrs: proposal }],
        },
      ),
    );
    const waitingOnly = healthOf(doc);
    expect(waitingOnly.toCheck).toHaveLength(0);
    expect(waitingOnly.checkable).toBe(0);

    const mixed = docOf(
      paragraph(
        text("Accepted sentence with 12 boats. "),
        {
          type: "text",
          text: "Old draft with 42 boats.",
          marks: [{ type: PROPOSAL_DELETE_MARK, attrs: proposal }],
        },
        {
          type: "text",
          text: "New draft with 19 boats.",
          marks: [{ type: PROPOSAL_INSERT_MARK, attrs: proposal }],
        },
      ),
    );
    const mixedHealth = healthOf(mixed);
    expect(mixedHealth.toCheck).toHaveLength(1);
    expect(mixedHealth.checkable).toBe(1);
  });

  test("shouldCountHealthNow debounces local typing with uncheckable text and counts immediately only for first text, applied edits, and Yjs sync", () => {
    const nonEmptyUncheckable = EditorState.create({
      schema,
      doc: docOf(paragraph(text("North dock"))),
    });
    expect(healthOf(nonEmptyUncheckable.doc).checkable).toBe(0);
    const localTypingTr = nonEmptyUncheckable.tr.insertText("s");
    expect(shouldCountHealthNow(localTypingTr, { running: false, changed: true })).toBe(false);

    const emptyNote = EditorState.create({ schema, doc: docOf(paragraph()) });
    const whitespaceOnlyTr = emptyNote.tr.insertText("   ");
    expect(shouldCountHealthNow(whitespaceOnlyTr, { running: false, changed: true })).toBe(false);
    const firstTextTr = emptyNote.tr.insertText("Harbour report");
    expect(shouldCountHealthNow(firstTextTr, { running: false, changed: true })).toBe(true);

    const appliedTr = nonEmptyUncheckable.tr
      .insertText(" updated")
      .setMeta(appliedLineKey, { turn: 1 });
    expect(shouldCountHealthNow(appliedTr, { running: false, changed: true })).toBe(true);

    const yjsTr = nonEmptyUncheckable.tr.insertText(" synced").setMeta(ySyncPluginKey, {});
    expect(shouldCountHealthNow(yjsTr, { running: false, changed: true })).toBe(true);

    expect(shouldCountHealthNow(appliedTr, { running: true, changed: true })).toBe(false);

    const acceptedTr = nonEmptyUncheckable.tr.insertText("214,000").setMeta(COUNT_HEALTH_NOW, true);
    expect(shouldCountHealthNow(acceptedTr, { running: false, changed: true })).toBe(true);
    expect(shouldCountHealthNow(acceptedTr, { running: true, changed: true })).toBe(true);
  });
});
