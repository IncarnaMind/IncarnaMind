/**
 * Seeded Note builders and checkers for Step 4 (copy out) and Step 5 (cut, paste and drag
 * of Blocks, table rows and table columns inside one Note and between two Notes).
 */
import type { JSONContent } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  CALCULATED_FIGURE_NODE,
  type CalculatedFigure,
  CITATION_NODE,
  type Citation,
  COMMENT_MARK,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type RetainedFigureAnalysis,
} from "../../src/core/api";
import { NOTE_HTML_TYPE } from "../../src/renderer/src/editor/noteClipboard";
import { FORMULA_VERSION } from "../../src/shared/formula";
import {
  countNodes,
  dispatchClipboard,
  docVisibleText,
  findTextPos,
  openWalkNote,
  placeCaretAt,
  stripIds,
  syntheticClipboard,
  tableDimensions,
  type WalkNote,
} from "./copyPasteEditor";
import { type PasteLanguage, SAMPLE_PNG_DATA_URL } from "./copyPasteFixtures";
import { random } from "./random";

export interface WalkStore {
  library: {
    groups: { id: string; name: string; parentId: string | null; keepInside: boolean }[];
    documentWalls: Record<string, { wallId: string; byUser: boolean }>;
  };
  documents: { id: string; contentHash: string; name: string }[];
  minds: { id: string; folderId: string | null }[];
  keptCitationTexts: unknown[];
  settings: { language: PasteLanguage; user: { authorName: string | null } };
}

function currencyNumber(quote: string, chars: string, value: number) {
  return {
    chars,
    at: Math.max(0, quote.indexOf(chars)),
    value,
    scale: 1,
    scaleWord: null,
    unit: { kind: "currency" as const, code: "USD" },
    decimals: 0,
    approximate: false,
    reading: null,
  };
}

function openFormulaFigure(citation: Citation, shown: string, inputVal: number): CalculatedFigure {
  return {
    label: "Doubled revenue",
    formula: "rev * 2",
    inputs: [
      {
        name: "rev",
        label: "Revenue",
        citation,
        number: currencyNumber(citation.quote, `$${inputVal.toLocaleString("en-US")}`, inputVal),
        cell: null,
        unitStatement: null,
      },
    ],
    value: inputVal * 2,
    unit: { kind: "currency", code: "USD" },
    approximate: false,
    shown,
    show: { language: "en", as: "number", decimals: 0, scale: null },
    literals: [{ text: "2", value: 2, at: 6 }],
    engine: FORMULA_VERSION,
    written: null,
  };
}

function analysisBundle(
  citation: Citation,
  runId: string,
  title: string,
  shown: string,
  val: number,
  cellLabel: string,
): { figure: CalculatedFigure; run: RetainedFigureAnalysis } {
  const figure: CalculatedFigure = {
    label: title,
    formula: "",
    inputs: [],
    value: val,
    unit: { kind: "currency", code: "USD" },
    approximate: false,
    shown,
    show: { language: "en", as: "number", decimals: 0, scale: null },
    literals: [],
    engine: FORMULA_VERSION,
    written: null,
    analysis: { analysis: 1, result: "total" },
  };
  const run: RetainedFigureAnalysis = {
    id: runId,
    title,
    language: "python",
    code: `result("total", ${val})`,
    inputs: [
      {
        kind: "range",
        name: "sheet",
        citation,
        range: "A1:B5",
        rows: 4,
        columns: 2,
        rowCount: 4,
        cut: false,
        sha256: "a".repeat(64),
      },
    ],
    versions: null,
    codeSha256: "b".repeat(64),
    ranAt: "2026-10-12T10:00:00.000Z",
    values: [{ kind: "figure", name: "total", label: title, unit: null, value: val }],
    tables: [
      {
        key: { result: "summary" },
        label: "Summary",
        table: {
          columns: ["Item", "Amount"],
          rows: [[cellLabel, val]],
          rowCount: 1,
          columnCount: 2,
        },
        columns: [],
      },
    ],
  };
  return { figure, run };
}

/**
 * Step 4: Copy out — whole Note and shaped selections, HTML & plain text, round-trip into
 * another Note, plus code rules for left-out blocks, waiting changes, comments and walls.
 */
export function runCopyOutSeed(seed: number, store: WalkStore): string[] {
  const findings: string[] = [];
  const rng = random(seed * 733 + 19);
  const lang: PasteLanguage = seed % 2 === 1 ? "en" : "zh-CN";
  const tag = `CO${1000 + Math.floor(rng.next() * 8999)}`;
  const openVal = 10000 + Math.floor(rng.next() * 80000);
  const openShown = `$${(openVal * 2).toLocaleString("en-US")}`;
  const analysisVal = 20000 + Math.floor(rng.next() * 70000);
  const analysisShown = `$${analysisVal.toLocaleString("en-US")}`;

  const openDoc = {
    id: `doc-open-${tag}`,
    contentHash: `hash-open-${tag}`,
    name: lang === "en" ? `Open Report ${tag}` : `公开报告${tag}`,
  };
  const secretDoc = {
    id: `doc-secret-${tag}`,
    contentHash: `hash-secret-${tag}`,
    name: lang === "en" ? `Vault Ledger ${tag}` : `机密台账${tag}`,
  };
  const openQuote =
    lang === "en"
      ? `Open revenue reached $${openVal.toLocaleString("en-US")} in ${tag}.`
      : `公开营收达到$${openVal.toLocaleString("en-US")}（${tag}）。`;
  const secretQuote = `SECRET_QUOTE_${tag}_914200`;
  const secretVerdict = `SECRET_VERDICT_${tag}`;
  const secretCellWord = `SECRET_TABLE_CELL_${tag}`;

  const openCitation: Citation = {
    passageId: `p-open-${tag}`,
    documentId: openDoc.id,
    documentName: openDoc.name,
    contentHash: openDoc.contentHash,
    pageFrom: 2,
    pageTo: 2,
    location: { kind: "page", from: 2, to: 2 },
    quote: openQuote,
    check: "found",
    checkReason: null,
  };
  const secretCitation: Citation = {
    passageId: `p-secret-${tag}`,
    documentId: secretDoc.id,
    documentName: secretDoc.name,
    contentHash: secretDoc.contentHash,
    pageFrom: 7,
    pageTo: 7,
    location: { kind: "page", from: 7, to: 7 },
    quote: secretQuote,
    check: "found",
    checkReason: null,
  };

  const openAnalysis = analysisBundle(
    openCitation,
    `run-open-${tag}`,
    `Open Sum ${tag}`,
    analysisShown,
    analysisVal,
    `OpenCell${tag}`,
  );
  const secretAnalysis = analysisBundle(
    secretCitation,
    `run-secret-${tag}`,
    `Vault Sum ${tag}`,
    "$914,200",
    914200,
    secretCellWord,
  );

  // Part A: Open library round-trip (whole Note + partial selections + left-out + pending + comment).
  store.settings = { language: lang, user: { authorName: null } };
  store.documents = [openDoc, secretDoc];
  store.library = { groups: [], documentWalls: {} };

  const headingWord = lang === "en" ? `Heading ${tag}` : `标题${tag}`;
  const bodyWord = lang === "en" ? `Verified figure ${tag}` : `核定数据${tag}`;
  const leftOutWord = lang === "en" ? `Scratchpad off context ${tag}` : `不送AI草稿${tag}`;
  const commentWord = lang === "en" ? `Annotated phrase ${tag}` : `带批注句子${tag}`;
  const keptOldWord = lang === "en" ? `Original clause ${tag}` : `原始条款${tag}`;
  const pendingInsWord = lang === "en" ? `UNACCEPTED_AI_${tag}` : `未接受修订_${tag}`;
  const taskDoneWord = lang === "en" ? `Done task ${tag}` : `已完成事项${tag}`;
  const taskOpenWord = lang === "en" ? `Open task ${tag}` : `待办事项${tag}`;
  const picAlt = lang === "en" ? `Chart snapshot ${tag}` : `图表快照${tag}`;

  const openContent: JSONContent = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: headingWord }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: `${bodyWord} ` },
          { type: CITATION_NODE, attrs: { id: `cite-open-${tag}`, ...openCitation } },
          { type: "text", text: " formula " },
          {
            type: CALCULATED_FIGURE_NODE,
            attrs: {
              id: `fig-formula-${tag}`,
              figure: openFormulaFigure(openCitation, openShown, openVal),
              analysisId: null,
            },
          },
          { type: "text", text: " analysis " },
          {
            type: CALCULATED_FIGURE_NODE,
            attrs: {
              id: `fig-analysis-${tag}`,
              figure: openAnalysis.figure,
              analysisId: openAnalysis.run.id,
            },
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
        content: [{ type: "text", text: leftOutWord }],
      },
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: commentWord,
            marks: [{ type: COMMENT_MARK, attrs: { id: `comment-${tag}` } }],
          },
          { type: "text", text: " " },
          {
            type: "text",
            text: keptOldWord,
            marks: [
              {
                type: PROPOSAL_DELETE_MARK,
                attrs: { id: `prop-${tag}`, request: `req-${tag}`, target: null },
              },
            ],
          },
          {
            type: "text",
            text: pendingInsWord,
            marks: [
              { type: GENERATED_MARK },
              {
                type: PROPOSAL_INSERT_MARK,
                attrs: { id: `prop-${tag}`, request: `req-${tag}`, target: null },
              },
            ],
          },
          {
            type: CITATION_NODE,
            attrs: {
              ...openCitation,
              id: `cite-pending-${tag}`,
              documentName: `PENDING_DOC_${tag}`,
              [PROPOSAL_ATTRIBUTE]: { id: `prop-${tag}`, request: `req-${tag}`, kind: "insert" },
            },
          },
        ],
      },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                content: [{ type: "paragraph", content: [{ type: "text", text: "ColA" }] }],
              },
              {
                type: "tableHeader",
                content: [{ type: "paragraph", content: [{ type: "text", text: "ColB" }] }],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: `R1A_${tag}` }] }],
              },
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: "0042" }] }],
              },
            ],
          },
        ],
      },
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: true },
            content: [{ type: "paragraph", content: [{ type: "text", text: taskDoneWord }] }],
          },
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [{ type: "paragraph", content: [{ type: "text", text: taskOpenWord }] }],
          },
        ],
      },
      {
        type: PICTURE_NODE,
        attrs: { src: SAMPLE_PNG_DATA_URL, alt: picAlt, width: 4, height: 4 },
      },
    ],
  };

  const from = openWalkNote({ content: openContent, runs: [openAnalysis.run] });
  const to = openWalkNote({
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  try {
    from.editor.commands.selectAll();
    const clip = syntheticClipboard();
    dispatchClipboard(from.editor, "copy", clip);
    const html = clip.getData("text/html");
    const noteHtml = clip.getData(NOTE_HTML_TYPE);
    const plain = clip.getData("text/plain");
    const label = `seed=${seed} lang=${lang} copy-out(open)`;

    // External HTML hides internal data-* & quotes & comments; pending changes copy what the screen shows.
    if (html.includes(openQuote)) findings.push(`${label}: text/html leaked raw citation quote`);
    if (html.includes(`comment-${tag}`)) findings.push(`${label}: text/html leaked comment id`);
    if (
      html.includes(keptOldWord) ||
      noteHtml.includes(keptOldWord) ||
      plain.includes(keptOldWord)
    ) {
      findings.push(`${label}: pending deletion leaked into copy`);
    }
    if (!plain.includes(pendingInsWord) || !html.includes(pendingInsWord)) {
      findings.push(`${label}: pending insertion missing from copy`);
    }
    if (!plain.includes(leftOutWord)) {
      findings.push(`${label}: context-off block missing from plain copy`);
    }
    if (!plain.includes(`[x] ${taskDoneWord}`) || !plain.includes(`[ ] ${taskOpenWord}`)) {
      findings.push(`${label}: task list markers wrong in plain copy`);
    }
    if (!plain.includes(`R1A_${tag}\t0042`)) {
      findings.push(`${label}: table row not tab-separated in plain copy`);
    }
    if (!plain.includes(openDoc.name)) {
      findings.push(`${label}: Sources list missing open Document name in plain copy`);
    }
    if (!plain.includes(openShown) || !plain.includes(analysisShown)) {
      findings.push(`${label}: calculated figure shown value missing in plain copy`);
    }

    // Paste into second Note and check equality of every feature.
    placeCaretAt(to.editor, 1);
    dispatchClipboard(to.editor, "paste", clip);
    to.editor.state.doc.check();
    const toText = docVisibleText(to.editor.state.doc);

    for (const must of [
      headingWord,
      bodyWord,
      leftOutWord,
      commentWord,
      pendingInsWord,
      `R1A_${tag}`,
      "0042",
      taskDoneWord,
      taskOpenWord,
    ]) {
      if (!toText.includes(must)) findings.push(`${label}: pasted Note missing "${must}"`);
    }
    if (toText.includes(keptOldWord)) {
      findings.push(`${label}: pasted Note received pending deletion`);
    }

    // Citations kept with marks (documentId, quote, check), including added Citations without Proposal attr.
    const citations: Record<string, unknown>[] = [];
    let hasCommentMark = false;
    let hasProposalMark = false;
    let hasProposalAttr = false;
    let leftOutPreserved = false;
    let calcCount = 0;
    to.editor.state.doc.descendants((node) => {
      if (node.type.name === CITATION_NODE) citations.push(node.attrs);
      if (node.type.name === CALCULATED_FIGURE_NODE) calcCount += 1;
      if (node.attrs[PROPOSAL_ATTRIBUTE] != null) hasProposalAttr = true;
      if (
        node.attrs[INCLUDE_IN_CONTEXT_ATTRIBUTE] === false &&
        node.textContent.includes(leftOutWord)
      ) {
        leftOutPreserved = true;
      }
      for (const m of node.marks) {
        if (m.type.name === COMMENT_MARK) hasCommentMark = true;
        if (m.type.name === PROPOSAL_INSERT_MARK || m.type.name === PROPOSAL_DELETE_MARK) {
          hasProposalMark = true;
        }
      }
    });
    if (
      citations.length !== 2 ||
      citations[0]?.documentId !== openDoc.id ||
      citations[0]?.quote !== openQuote ||
      citations[0]?.check !== "found" ||
      citations[1]?.documentId !== openDoc.id ||
      citations[1]?.quote !== openQuote ||
      hasProposalAttr
    ) {
      findings.push(`${label}: pasted Citations did not preserve attrs or carried proposal attr`);
    }
    if (calcCount !== 2) {
      findings.push(`${label}: expected 2 calculated figures in pasted Note, got ${calcCount}`);
    }
    if (countNodes(to.editor.state.doc, PICTURE_NODE) !== 1) {
      findings.push(`${label}: picture lost on cross-Note copy/paste`);
    }
    const tables = tableDimensions(to.editor.state.doc);
    if (tables.length !== 1 || tables[0]?.rows !== 2 || tables[0]?.cols !== 2) {
      findings.push(`${label}: table lost or altered on cross-Note copy/paste`);
    }
    if (hasCommentMark) findings.push(`${label}: comment mark carried into pasted Note`);
    if (hasProposalMark) findings.push(`${label}: proposal mark carried into pasted Note`);
    if (!leftOutPreserved)
      findings.push(`${label}: includeInContext=false not preserved between Notes`);
    if (html.includes("data-context"))
      findings.push(`${label}: external text/html leaked data-context`);

    // Partial selection copy (mid-paragraph slice containing text + citation).
    const hit = findTextPos(from.editor.state.doc, bodyWord);
    if (hit) {
      from.editor.commands.setTextSelection({ from: hit.from, to: hit.to + 3 });
      const partClip = syntheticClipboard();
      dispatchClipboard(from.editor, "copy", partClip);
      if (!partClip.getData("text/plain").includes(bodyWord)) {
        findings.push(`${label}: partial selection plain text missing selected words`);
      }
    }
  } finally {
    from.destroy();
    to.destroy();
  }

  // Part B: Copy out behind a kept-inside Folder wall -> ZERO walled leak anywhere.
  store.library = {
    groups: [{ id: "wall-1", name: `VaultFolder_${tag}`, parentId: null, keepInside: true }],
    documentWalls: { [secretDoc.id]: { wallId: "wall-1", byUser: true } },
  };
  const walledContent: JSONContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Claim " },
          {
            type: CITATION_NODE,
            attrs: {
              id: `cite-secret-${tag}`,
              ...secretCitation,
              check: "contradicted",
              verdict: secretVerdict,
              verdictDocuments: [secretDoc.id],
            },
          },
          { type: "text", text: " chip " },
          { type: DOCUMENT_CHIP_NODE, attrs: { documentId: secretDoc.id, name: secretDoc.name } },
          { type: "text", text: " fig " },
          {
            type: CALCULATED_FIGURE_NODE,
            attrs: {
              id: `fig-secret-${tag}`,
              figure: secretAnalysis.figure,
              analysisId: secretAnalysis.run.id,
            },
          },
          {
            type: FOOTNOTE_NODE,
            content: [
              { type: "text", text: `FOOTNOTE_BODY_${tag} ` },
              { type: CITATION_NODE, attrs: { id: `cite-fn-${tag}`, ...secretCitation } },
            ],
          },
          { type: "text", text: " open " },
          { type: CITATION_NODE, attrs: { id: `cite-open2-${tag}`, ...openCitation } },
        ],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: `SecretTableCaption_${tag}` },
          {
            type: ANALYSIS_TABLE_NODE,
            attrs: {
              id: `marker-secret-${tag}`,
              [ANALYSIS_TABLE_ATTRIBUTE]: {
                id: secretAnalysis.run.id,
                table: { result: "summary" },
              },
            },
          },
        ],
      },
      {
        type: "table",
        attrs: {
          [ANALYSIS_TABLE_ATTRIBUTE]: {
            id: secretAnalysis.run.id,
            table: { result: "summary" },
          },
        },
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: secretCellWord }] }],
              },
            ],
          },
        ],
      },
    ],
  };

  const walledNote = openWalkNote({
    content: walledContent,
    runs: [secretAnalysis.run],
    folderId: null,
    underWall: () => true,
  });
  const outsideNote = openWalkNote({
    content: { type: "doc", content: [{ type: "paragraph" }] },
    folderId: null,
    underWall: () => true,
  });
  try {
    walledNote.editor.commands.selectAll();
    const clip = syntheticClipboard();
    dispatchClipboard(walledNote.editor, "copy", clip);
    const allPayloads = [
      clip.getData("text/html"),
      clip.getData(NOTE_HTML_TYPE),
      clip.getData("text/plain"),
    ].join("\n");
    const label = `seed=${seed} lang=${lang} copy-out(walled)`;

    const mustNotLeak = [
      secretDoc.id,
      secretDoc.name,
      secretDoc.contentHash,
      secretQuote,
      secretVerdict,
      secretCellWord,
      secretAnalysis.run.id,
      `VaultFolder_${tag}`,
      `FOOTNOTE_BODY_${tag}`,
      `SecretTableCaption_${tag}`,
    ];
    for (const secret of mustNotLeak) {
      if (allPayloads.includes(secret)) {
        findings.push(`WALL LEAK ${label}: "${secret}" appeared in clipboard payload!`);
      }
    }
    const withheld = lang === "en" ? "Kept inside its Folder" : "仅在所在文件夹内使用";
    if (!clip.getData("text/plain").includes(withheld)) {
      findings.push(`${label}: withheld label "${withheld}" missing from plain text`);
    }
    if (!clip.getData("text/plain").includes(openDoc.name)) {
      findings.push(`${label}: open Document lost when copying beside walled Document`);
    }
    // Pasting into another Note also must never contain any walled secret.
    placeCaretAt(outsideNote.editor, 1);
    dispatchClipboard(outsideNote.editor, "paste", clip);
    const pastedAll = JSON.stringify(outsideNote.editor.state.doc.toJSON());
    for (const secret of mustNotLeak) {
      if (pastedAll.includes(secret)) {
        findings.push(`WALL LEAK ${label}: "${secret}" appeared in destination Note!`);
      }
    }
  } finally {
    walledNote.destroy();
    outsideNote.destroy();
    store.library = { groups: [], documentWalls: {} };
  }

  return findings;
}

/**
 * Step 5: Cut & paste and drag of Blocks, table rows, and table columns inside one Note
 * and between two Notes: nothing lost, nothing twice, one Undo in each Note.
 */
export function runCutDragSeed(seed: number, store: WalkStore): string[] {
  const findings: string[] = [];
  const rng = random(seed * 911 + 37);
  const lang: PasteLanguage = seed % 2 === 1 ? "en" : "zh-CN";
  store.settings = { language: lang, user: { authorName: null } };
  store.library = { groups: [], documentWalls: {} };
  store.documents = [];
  const tag = `CD${1000 + Math.floor(rng.next() * 8999)}`;

  const b1 = lang === "en" ? `Alpha_${tag}` : `甲段_${tag}`;
  const b2 = lang === "en" ? `Beta_${tag}` : `乙段_${tag}`;
  const b3 = lang === "en" ? `Gamma_${tag}` : `丙段_${tag}`;
  const labelBase = `seed=${seed} lang=${lang}`;

  // 5A. Cut & paste a Block inside one Note -> nothing lost, nothing twice, Undo restores.
  {
    const note = openWalkNote({
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: b1 }] },
          { type: "paragraph", content: [{ type: "text", text: b2 }] },
          { type: "paragraph", content: [{ type: "text", text: b3 }] },
        ],
      },
    });
    try {
      const before = stripIds(note.editor.state.doc.toJSON());
      const secondPos = note.editor.state.doc.child(0).nodeSize;
      note.editor.view.dispatch(
        note.editor.state.tr.setSelection(NodeSelection.create(note.editor.state.doc, secondPos)),
      );
      const clip = syntheticClipboard();
      dispatchClipboard(note.editor, "cut", clip);
      const afterCut = stripIds(note.editor.state.doc.toJSON());
      if (docVisibleText(note.editor.state.doc).includes(b2)) {
        findings.push(`${labelBase} cut-block-same: cut did not remove "${b2}"`);
      }
      // Paste at end of Note.
      const endPos = note.editor.state.doc.content.size - 1;
      placeCaretAt(note.editor, endPos);
      // Force separate undo step between cut and paste so each step is verified cleanly.
      note.history.stopCapturing();
      dispatchClipboard(note.editor, "paste", clip);
      const moved = docVisibleText(note.editor.state.doc);
      for (const word of [b1, b2, b3]) {
        const first = moved.indexOf(word);
        if (first < 0) findings.push(`${labelBase} cut-block-same: lost "${word}"`);
        else if (moved.indexOf(word, first + word.length) >= 0) {
          findings.push(`${labelBase} cut-block-same: duplicated "${word}"`);
        }
      }
      note.editor.commands.undo();
      if (JSON.stringify(stripIds(note.editor.state.doc.toJSON())) !== JSON.stringify(afterCut)) {
        findings.push(`${labelBase} cut-block-same: Undo paste did not restore cut state`);
      }
      note.editor.commands.undo();
      if (JSON.stringify(stripIds(note.editor.state.doc.toJSON())) !== JSON.stringify(before)) {
        findings.push(`${labelBase} cut-block-same: Undo cut did not restore original Note`);
      }
    } finally {
      note.destroy();
    }
  }

  // 5B. Cut & paste a Block between two Notes -> one Undo in each Note.
  {
    const a = openWalkNote({
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: b1 }] },
          { type: "paragraph", content: [{ type: "text", text: b2 }] },
        ],
      },
    });
    const b = openWalkNote({
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: b3 }] }],
      },
    });
    try {
      const beforeA = stripIds(a.editor.state.doc.toJSON());
      const beforeB = stripIds(b.editor.state.doc.toJSON());
      const pos2 = a.editor.state.doc.child(0).nodeSize;
      a.editor.view.dispatch(
        a.editor.state.tr.setSelection(NodeSelection.create(a.editor.state.doc, pos2)),
      );
      const clip = syntheticClipboard();
      dispatchClipboard(a.editor, "cut", clip);
      placeCaretAt(b.editor, b.editor.state.doc.content.size - 1);
      dispatchClipboard(b.editor, "paste", clip);

      const textA = docVisibleText(a.editor.state.doc);
      const textB = docVisibleText(b.editor.state.doc);
      if (textA.includes(b2) || !textA.includes(b1)) {
        findings.push(`${labelBase} cut-block-cross: Note A wrong ("${textA}")`);
      }
      if (!textB.includes(b3) || !textB.includes(b2)) {
        findings.push(`${labelBase} cut-block-cross: Note B wrong ("${textB}")`);
      }
      a.editor.commands.undo();
      b.editor.commands.undo();
      if (JSON.stringify(stripIds(a.editor.state.doc.toJSON())) !== JSON.stringify(beforeA)) {
        findings.push(`${labelBase} cut-block-cross: one Undo in Note A did not restore it`);
      }
      if (JSON.stringify(stripIds(b.editor.state.doc.toJSON())) !== JSON.stringify(beforeB)) {
        findings.push(`${labelBase} cut-block-cross: one Undo in Note B did not restore it`);
      }
    } finally {
      a.destroy();
      b.destroy();
    }
  }

  // 5C. Drag a Block inside one Note (ProseMirror dragstart -> drop) -> nothing lost/twice, 1 Undo.
  {
    const note = openWalkNote({
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: b1 }] },
          { type: "paragraph", content: [{ type: "text", text: b2 }] },
          { type: "paragraph", content: [{ type: "text", text: b3 }] },
        ],
      },
    });
    try {
      const before = stripIds(note.editor.state.doc.toJSON());
      const pos1 = 0;
      note.editor.view.dispatch(
        note.editor.state.tr.setSelection(NodeSelection.create(note.editor.state.doc, pos1)),
      );
      note.editor.view.posAtCoords = () => ({ pos: 1, inside: 0 });
      const data = syntheticClipboard();
      dispatchClipboard(note.editor, "dragstart", data);
      const dropPos = note.editor.state.doc.content.size;
      note.editor.view.posAtCoords = () => ({ pos: dropPos, inside: -1 });
      dispatchClipboard(note.editor, "drop", data);

      const moved = docVisibleText(note.editor.state.doc);
      for (const word of [b1, b2, b3]) {
        const first = moved.indexOf(word);
        if (first < 0) findings.push(`${labelBase} drag-block-same: lost "${word}"`);
        else if (moved.indexOf(word, first + word.length) >= 0) {
          findings.push(`${labelBase} drag-block-same: duplicated "${word}"`);
        }
      }
      const posB2 = moved.indexOf(b2);
      const posB3 = moved.indexOf(b3);
      const posB1 = moved.indexOf(b1);
      if (!(posB2 >= 0 && posB2 < posB3 && posB3 < posB1)) {
        findings.push(`${labelBase} drag-block-same: expected order b2,b3,b1; got "${moved}"`);
      }
      if (!note.editor.commands.undo()) {
        findings.push(`${labelBase} drag-block-same: Undo returned false`);
      }
      if (JSON.stringify(stripIds(note.editor.state.doc.toJSON())) !== JSON.stringify(before)) {
        findings.push(`${labelBase} drag-block-same: one Undo did not restore original Note`);
      }
    } finally {
      note.destroy();
    }
  }

  // 5D. Drag a Block between two Notes -> arrives in Note B, one Undo in Note B restores it.
  {
    const a = openWalkNote({
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: b1 }] },
          { type: "paragraph", content: [{ type: "text", text: b2 }] },
        ],
      },
    });
    const b = openWalkNote({
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: b3 }] }],
      },
    });
    try {
      const beforeB = stripIds(b.editor.state.doc.toJSON());
      a.editor.view.dispatch(
        a.editor.state.tr.setSelection(NodeSelection.create(a.editor.state.doc, 0)),
      );
      a.editor.view.posAtCoords = () => ({ pos: 1, inside: 0 });
      const data = syntheticClipboard();
      dispatchClipboard(a.editor, "dragstart", data);
      b.editor.view.posAtCoords = () => ({ pos: b.editor.state.doc.content.size, inside: -1 });
      dispatchClipboard(b.editor, "drop", data);

      const textB = docVisibleText(b.editor.state.doc);
      if (!textB.includes(b1) || !textB.includes(b3)) {
        findings.push(`${labelBase} drag-block-cross: Note B missing dragged or existing block`);
      }
      b.editor.commands.undo();
      if (JSON.stringify(stripIds(b.editor.state.doc.toJSON())) !== JSON.stringify(beforeB)) {
        findings.push(`${labelBase} drag-block-cross: one Undo in Note B did not restore it`);
      }
    } finally {
      a.destroy();
      b.destroy();
    }
  }

  // 5E. Table row & column cut/paste inside one Note and between two Notes, plus drag of rows/columns.
  const makeTableDoc = (prefix: string): JSONContent => ({
    type: "doc",
    content: [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                content: [{ type: "paragraph", content: [{ type: "text", text: `${prefix}H0` }] }],
              },
              {
                type: "tableHeader",
                content: [{ type: "paragraph", content: [{ type: "text", text: `${prefix}H1` }] }],
              },
              {
                type: "tableHeader",
                content: [{ type: "paragraph", content: [{ type: "text", text: `${prefix}H2` }] }],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  { type: "paragraph", content: [{ type: "text", text: `${prefix}R1C0` }] },
                ],
              },
              {
                type: "tableCell",
                content: [
                  { type: "paragraph", content: [{ type: "text", text: `${prefix}R1C1` }] },
                ],
              },
              {
                type: "tableCell",
                content: [
                  { type: "paragraph", content: [{ type: "text", text: `${prefix}R1C2` }] },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  { type: "paragraph", content: [{ type: "text", text: `${prefix}R2C0` }] },
                ],
              },
              {
                type: "tableCell",
                content: [
                  { type: "paragraph", content: [{ type: "text", text: `${prefix}R2C1` }] },
                ],
              },
              {
                type: "tableCell",
                content: [
                  { type: "paragraph", content: [{ type: "text", text: `${prefix}R2C2` }] },
                ],
              },
            ],
          },
        ],
      },
      { type: "paragraph", content: [{ type: "text", text: `TAIL_${tag}` }] },
    ],
  });

  const cellPosAt = (note: WalkNote, row: number, col: number): number => {
    const table = note.editor.state.doc.child(0);
    const map = TableMap.get(table);
    return 1 + (map.map[row * map.width + col] ?? 0);
  };

  for (const axis of ["row", "column"] as const) {
    // Same-Note cut & paste of a whole row or column.
    const same = openWalkNote({ content: makeTableDoc(`S_${tag}_`) });
    try {
      const beforeSame = stripIds(same.editor.state.doc.toJSON());
      const $cell = same.editor.state.doc.resolve(cellPosAt(same, 1, 1));
      const sel =
        axis === "row" ? CellSelection.rowSelection($cell) : CellSelection.colSelection($cell);
      same.editor.view.dispatch(same.editor.state.tr.setSelection(sel));
      const clip = syntheticClipboard();
      dispatchClipboard(same.editor, "cut", clip);
      same.history.stopCapturing();
      const afterCut = stripIds(same.editor.state.doc.toJSON());
      const $target = same.editor.state.doc.resolve(
        cellPosAt(same, axis === "row" ? 2 : 0, axis === "row" ? 0 : 2),
      );
      placeCaretAt(same.editor, $target.pos + 2);
      dispatchClipboard(same.editor, "paste", clip);
      const expected =
        axis === "row"
          ? [`S_${tag}_R1C0`, `S_${tag}_R1C1`, `S_${tag}_R1C2`]
          : [`S_${tag}_H1`, `S_${tag}_R1C1`, `S_${tag}_R2C1`];
      const textSame = docVisibleText(same.editor.state.doc);
      for (const word of expected) {
        const at = textSame.indexOf(word);
        if (at < 0) findings.push(`${labelBase} cut-${axis}-same: lost "${word}"`);
        else if (textSame.indexOf(word, at + word.length) >= 0) {
          findings.push(`${labelBase} cut-${axis}-same: duplicated "${word}"`);
        }
      }
      same.editor.commands.undo();
      if (JSON.stringify(stripIds(same.editor.state.doc.toJSON())) !== JSON.stringify(afterCut)) {
        findings.push(`${labelBase} cut-${axis}-same: Undo paste did not restore cut state`);
      }
      same.editor.commands.undo();
      if (JSON.stringify(stripIds(same.editor.state.doc.toJSON())) !== JSON.stringify(beforeSame)) {
        findings.push(`${labelBase} cut-${axis}-same: Undo cut did not restore original table`);
      }
    } finally {
      same.destroy();
    }

    // Cross-Note cut & paste of a whole row or column.
    const a = openWalkNote({ content: makeTableDoc(`A_${tag}_`) });
    const b = openWalkNote({ content: makeTableDoc(`B_${tag}_`) });
    try {
      const beforeA = stripIds(a.editor.state.doc.toJSON());
      const beforeB = stripIds(b.editor.state.doc.toJSON());
      const $cell = a.editor.state.doc.resolve(cellPosAt(a, 1, 1));
      const sel =
        axis === "row" ? CellSelection.rowSelection($cell) : CellSelection.colSelection($cell);
      a.editor.view.dispatch(a.editor.state.tr.setSelection(sel));
      const clip = syntheticClipboard();
      dispatchClipboard(a.editor, "cut", clip);

      const expectedMoved =
        axis === "row"
          ? [`A_${tag}_R1C0`, `A_${tag}_R1C1`, `A_${tag}_R1C2`]
          : [`A_${tag}_H1`, `A_${tag}_R1C1`, `A_${tag}_R2C1`];
      const textA = docVisibleText(a.editor.state.doc);
      for (const cellWord of expectedMoved) {
        if (textA.includes(cellWord)) {
          findings.push(`${labelBase} cut-${axis}: cut left "${cellWord}" in Note A`);
        }
      }
      const $target = b.editor.state.doc.resolve(
        cellPosAt(b, axis === "row" ? 2 : 0, axis === "row" ? 0 : 2),
      );
      placeCaretAt(b.editor, $target.pos + 2);
      dispatchClipboard(b.editor, "paste", clip);
      const textB = docVisibleText(b.editor.state.doc);
      for (const cellWord of expectedMoved) {
        const at = textB.indexOf(cellWord);
        if (at < 0) findings.push(`${labelBase} cut-${axis}: Note B lost "${cellWord}"`);
        else if (textB.indexOf(cellWord, at + cellWord.length) >= 0) {
          findings.push(`${labelBase} cut-${axis}: Note B duplicated "${cellWord}"`);
        }
      }
      a.editor.commands.undo();
      b.editor.commands.undo();
      if (JSON.stringify(stripIds(a.editor.state.doc.toJSON())) !== JSON.stringify(beforeA)) {
        findings.push(`${labelBase} cut-${axis}: one Undo in Note A did not restore table`);
      }
      if (JSON.stringify(stripIds(b.editor.state.doc.toJSON())) !== JSON.stringify(beforeB)) {
        findings.push(`${labelBase} cut-${axis}: one Undo in Note B did not restore table`);
      }
    } finally {
      a.destroy();
      b.destroy();
    }

    // Cross-Note drag & drop of a whole row or column.
    const dragFrom = openWalkNote({ content: makeTableDoc(`DF_${tag}_`) });
    const dragTo = openWalkNote({ content: makeTableDoc(`DT_${tag}_`) });
    try {
      const beforeTo = stripIds(dragTo.editor.state.doc.toJSON());
      const $cell = dragFrom.editor.state.doc.resolve(cellPosAt(dragFrom, 1, 1));
      const sel =
        axis === "row" ? CellSelection.rowSelection($cell) : CellSelection.colSelection($cell);
      dragFrom.editor.view.dispatch(dragFrom.editor.state.tr.setSelection(sel));
      dragFrom.editor.view.posAtCoords = () => ({ pos: $cell.pos + 2, inside: $cell.pos });
      const data = syntheticClipboard();
      dispatchClipboard(dragFrom.editor, "dragstart", data);
      const dropPos = dragTo.editor.state.doc.content.size;
      dragTo.editor.view.posAtCoords = () => ({ pos: dropPos, inside: -1 });
      dispatchClipboard(dragTo.editor, "drop", data);
      const expectedDragged =
        axis === "row"
          ? [`DF_${tag}_R1C0`, `DF_${tag}_R1C1`, `DF_${tag}_R1C2`]
          : [`DF_${tag}_H1`, `DF_${tag}_R1C1`, `DF_${tag}_R2C1`];
      const textTo = docVisibleText(dragTo.editor.state.doc);
      for (const word of expectedDragged) {
        if (!textTo.includes(word)) {
          findings.push(`${labelBase} drag-${axis}-cross: Note B lost "${word}"`);
        }
      }
      dragTo.editor.commands.undo();
      if (JSON.stringify(stripIds(dragTo.editor.state.doc.toJSON())) !== JSON.stringify(beforeTo)) {
        findings.push(`${labelBase} drag-${axis}-cross: one Undo in Note B did not restore it`);
      }
    } finally {
      dragFrom.destroy();
      dragTo.destroy();
    }
  }

  return findings;
}
