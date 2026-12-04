/**
 * A note's copy, with the Citations in it as footnotes (see `copyNotes`): HTML Word pastes as
 * footnotes, and text with markers and Sources. Added to every editor that shows Notes.
 */
import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { DOMSerializer, Fragment, Slice } from "@tiptap/pm/model";
import { type EditorState, Plugin } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  CALCULATED_FIGURE_NODE,
  type CalculatedFigureAttributes,
  type RetainedFigureAnalysis,
} from "../../../core/api";
import { canShowPassage, type WallGate } from "../../../core/checkRecord/wallGate";
import { InvalidInputError } from "../../../core/errors";
import type { NodeJSON } from "../../../shared/blockJson";
import { readCalculatedFigureAttributes } from "../../../shared/calculatedFigures";
import {
  boundTablesIn,
  calculatedFiguresIn,
  readFigureRunClosure,
  readTableBinding,
  sameBinding,
} from "../../../shared/figureRuns";
import { withoutInertBrackets } from "../../../shared/inertBrackets";
import type { SourceContext } from "../../../shared/sources";
import { languageNow } from "../i18n";
import { useAppStore } from "../store";
import { rendererWallGate } from "../walls";
import { addFootnotes, copiedText, gateCopiedCitations, wordFootnoteHtml } from "./copyNotes";

export function sourceContext(): SourceContext {
  const { documents, keptCitationTexts } = useAppStore.getState();
  return { language: languageNow(), documents, kept: keptCitationTexts };
}

export const FIGURE_RUNS_ATTRIBUTE = "data-incarnamind-figure-runs";

export const clipboardBlocks = (fragment: Fragment): NodeJSON[] =>
  fragment.content.map((node) => node.toJSON() as NodeJSON);

export const COPY_INCOMPLETE_ATTRIBUTE = "data-copy-incomplete";

/** Takes the plain-text notice off a serialized copy, so the write leaves it out; true when it was there. */
export function takeCopyNotice(dom: ParentNode): boolean {
  const found = dom.querySelectorAll(`[${COPY_INCOMPLETE_ATTRIBUTE}]`);
  for (const element of found) element.removeAttribute(COPY_INCOMPLETE_ATTRIBUTE);
  return found.length > 0;
}

/** Reports the plain-text copy the User made, once the clipboard has it. */
export function reportCopyNotice(): void {
  useAppStore.getState().reportError(new InvalidInputError({ key: "error.figure.copyIncomplete" }));
}

const calculatedFigureAttrs = (node: ProseMirrorNode) =>
  node.type.name === CALCULATED_FIGURE_NODE ? readCalculatedFigureAttributes(node.attrs) : null;

/** Every calculated figure a node is or holds, with its node. */
function eachCalculatedFigure(
  node: ProseMirrorNode,
  visit: (node: ProseMirrorNode, figure: CalculatedFigureAttributes) => void,
): void {
  const own = calculatedFigureAttrs(node);
  if (own) visit(node, own);
  node.forEach((child) => {
    eachCalculatedFigure(child, visit);
  });
}

/** Every Analysis figure a node is or holds, with its node. */
function eachAnalysisFigure(
  node: ProseMirrorNode,
  visit: (node: ProseMirrorNode, figure: CalculatedFigureAttributes) => void,
): void {
  eachCalculatedFigure(node, (found, figure) => {
    if (figure.figure.analysis) visit(found, figure);
  });
}

function analysisFigureIds(fragment: Fragment): string[] {
  const ids: string[] = [];
  fragment.forEach((node) => {
    eachAnalysisFigure(node, (_node, figure) => {
      ids.push(figure.id);
    });
  });
  return ids;
}

function isRunWallBlocked(
  run: RetainedFigureAnalysis,
  gate: WallGate,
  libraryLoaded: boolean,
): boolean {
  if (!libraryLoaded) return true;
  if (gate.seesAllDocuments) return false;
  for (const input of run.inputs) {
    if (input.kind === "figure") {
      if (!canShowPassage(input.input.citation, gate)) return true;
      if (input.input.unitStatement && !canShowPassage(input.input.unitStatement.citation, gate)) {
        return true;
      }
    } else if (!canShowPassage(input.citation, gate)) {
      return true;
    }
  }
  return false;
}

function isFigureWallBlocked(
  attrs: CalculatedFigureAttributes,
  runsById: ReadonlyMap<string, RetainedFigureAnalysis>,
  gate: WallGate,
  libraryLoaded: boolean,
): boolean {
  if (!libraryLoaded) return true;
  if (gate.seesAllDocuments) return false;
  const { figure } = attrs;
  for (const input of figure.inputs) {
    if (!canShowPassage(input.citation, gate)) return true;
    if (input.unitStatement && !canShowPassage(input.unitStatement.citation, gate)) return true;
  }
  if (figure.workbook) {
    const cellInput = figure.workbook.cell.input;
    const textCite = figure.workbook.text?.citation ?? null;
    if (cellInput) {
      if (!canShowPassage(cellInput.citation, gate)) return true;
      if (cellInput.unitStatement && !canShowPassage(cellInput.unitStatement.citation, gate)) {
        return true;
      }
    }
    if (textCite && !canShowPassage(textCite, gate)) return true;
    if (figure.inputs.length === 0 && !cellInput && !textCite) return true;
  }
  if (figure.analysis) {
    const run = attrs.analysisId !== null ? runsById.get(attrs.analysisId) : undefined;
    if (run && isRunWallBlocked(run, gate, libraryLoaded)) return true;
  }
  return false;
}

/** Strips blocked Analysis table bindings and markers from a fragment before serialization (#4059). */
function stripBlockedTablesNode(
  node: ProseMirrorNode,
  blockedRunIds: ReadonlySet<string>,
  dropAll: boolean,
): ProseMirrorNode[] {
  if (node.type.name === ANALYSIS_TABLE_NODE) {
    const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
    if (dropAll || (binding !== null && blockedRunIds.has(binding.id))) return [];
    return [node];
  }
  if (node.isLeaf) return [node];
  const children = Fragment.fromArray(
    node.content.content.flatMap((child) => stripBlockedTablesNode(child, blockedRunIds, dropAll)),
  );
  if (node.type.name === "table") {
    const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
    if (binding !== null && (dropAll || blockedRunIds.has(binding.id))) {
      return [
        node.type.create({ ...node.attrs, [ANALYSIS_TABLE_ATTRIBUTE]: null }, children, node.marks),
      ];
    }
  }
  return [node.copy(children)];
}

const stripBlockedTables = (
  fragment: Fragment,
  blockedRunIds: ReadonlySet<string>,
  dropAll: boolean,
) =>
  Fragment.fromArray(
    fragment.content.flatMap((node) => stripBlockedTablesNode(node, blockedRunIds, dropAll)),
  );

function stripBlockedTablesInSlice(
  slice: Slice,
  figureRuns: CopyCitationsOptions["figureRuns"],
  folderId: string | null,
): Slice {
  const state = useAppStore.getState();
  const library = state.library ?? null;
  const libraryLoaded = library !== null;
  const gate = rendererWallGate(library, state.documents, folderId);
  if (gate.seesAllDocuments && libraryLoaded) return slice;
  const rawBlocks = clipboardBlocks(slice.content);
  const rawBoundTables = boundTablesIn(rawBlocks);
  if (rawBoundTables.length === 0) return slice;
  let availableRuns: readonly RetainedFigureAnalysis[] = [];
  try {
    availableRuns = figureRuns(rawBlocks);
  } catch {
    availableRuns = [];
  }
  const runsById = new Map(availableRuns.map((run) => [run.id, run]));
  const blockedRunIds = new Set<string>();
  for (const bound of rawBoundTables) {
    const run = runsById.get(bound.id);
    if (!run || isRunWallBlocked(run, gate, libraryLoaded)) blockedRunIds.add(bound.id);
  }
  if (libraryLoaded && blockedRunIds.size === 0) return slice;
  return new Slice(
    stripBlockedTables(slice.content, blockedRunIds, !libraryLoaded),
    slice.openStart,
    slice.openEnd,
  );
}

/** The node, with the figures `plain` names written as the value each shows. */
function asPlainText(
  node: ProseMirrorNode,
  plain: ReadonlySet<string>,
  schema: Schema,
): ProseMirrorNode[] {
  const read = calculatedFigureAttrs(node);
  if (read && plain.has(read.id)) return [schema.text(read.figure.shown, node.marks)];
  if (node.isLeaf) return [node];
  return [
    node.copy(
      Fragment.fromArray(
        node.content.content.flatMap((child) => asPlainText(child, plain, schema)),
      ),
    ),
  ];
}

const plainFragment = (fragment: Fragment, plain: ReadonlySet<string>, schema: Schema) =>
  Fragment.fromArray(fragment.content.flatMap((node) => asPlainText(node, plain, schema)));

interface CopyCitationsOptions {
  figureRuns(blocks: readonly NodeJSON[]): readonly RetainedFigureAnalysis[];
  folderId?: () => string | null;
}

/**
 * Cells copied from an Analysis's own table: that table, bound as it is, with its caption, so its
 * run goes with them as a whole table's does (#2378). Null for any other copy.
 */
function cellsAsTheirTable(state: EditorState, slice: Slice): Slice | null {
  const { selection } = state;
  const copied = slice.content.firstChild;
  if (!(selection instanceof CellSelection) || copied?.type.name !== "table") return null;
  const table = selection.$anchorCell.node(-1);
  const binding =
    table.type.name === "table" ? readTableBinding(table.attrs[ANALYSIS_TABLE_ATTRIBUTE]) : null;
  if (!binding) return null;
  // Its caption goes too: a bound table with none is a typed table.
  let caption: ProseMirrorNode | null = null;
  state.doc.forEach((line) => {
    line.descendants((node) => {
      const named =
        node.type.name === ANALYSIS_TABLE_NODE
          ? readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE])
          : null;
      if (caption === null && named && sameBinding(named, binding)) caption = line;
      return caption === null;
    });
  });
  // Closed, so a paste makes it a table of its own rather than cells for the table at the cursor.
  const cells = table.type.create(table.attrs, copied.content);
  return new Slice(Fragment.from(caption ? [caption, cells] : [cells]), 0, 0);
}

export const CopyCitations = Extension.create<CopyCitationsOptions>({
  name: "copyCitations",
  addOptions: () => ({ figureRuns: () => [], folderId: () => null }),
  // Before the editor's own plain-text copy, which writes a Citation as its reference.
  priority: 1000,

  addProseMirrorPlugins() {
    return [
      new Plugin({
        // After the editor's own copy and cut handlers, which set the HTML: Word's conditional
        // blocks can't be made in the DOM, so they are written into the string.
        view: (view) => {
          // An outside agent's inert brackets (#352) are copied as the words read. Pasted into a
          // Note they are words the User typed: a paste makes a Citation only from a copied one.
          const rewrite = (event: Event) => {
            const data = (event as ClipboardEvent).clipboardData;
            let html = data?.getData("text/html") ?? "";
            const text = data?.getData("text/plain");
            let noticed = false;
            if (html.includes(COPY_INCOMPLETE_ATTRIBUTE)) {
              const holder = view.dom.ownerDocument.implementation.createHTMLDocument("").body;
              holder.innerHTML = html;
              noticed = takeCopyNotice(holder);
              html = holder.innerHTML;
            }
            if (data && html)
              data.setData("text/html", withoutInertBrackets(wordFootnoteHtml(html)));
            if (data && text) data.setData("text/plain", withoutInertBrackets(text));
            if (noticed) reportCopyNotice();
          };
          view.dom.addEventListener("copy", rewrite);
          view.dom.addEventListener("cut", rewrite);
          return {
            destroy: () => {
              view.dom.removeEventListener("copy", rewrite);
              view.dom.removeEventListener("cut", rewrite);
            },
          };
        },
        props: {
          transformCopied: (slice) =>
            stripBlockedTablesInSlice(
              cellsAsTheirTable(this.editor.state, slice) ?? slice,
              this.options.figureRuns,
              this.options.folderId?.() ?? null,
            ),
          clipboardSerializer: (() => {
            const base = DOMSerializer.fromSchema(this.editor.schema);
            const serializer = new DOMSerializer(base.nodes, base.marks);
            serializer.serializeFragment = (fragment, options, target) => {
              const state = useAppStore.getState();
              const library = state.library ?? null;
              const libraryLoaded = library !== null;
              const folderId = this.options.folderId?.() ?? null;
              const gate = rendererWallGate(library, state.documents, folderId);

              let working = fragment;
              if (!gate.seesAllDocuments || !libraryLoaded) {
                const rawBlocks = clipboardBlocks(fragment);
                const hasFigures = calculatedFiguresIn(rawBlocks).length > 0;
                const rawBoundTables = boundTablesIn(rawBlocks);
                let availableRuns: readonly RetainedFigureAnalysis[] = [];
                if (hasFigures || rawBoundTables.length > 0) {
                  try {
                    availableRuns = this.options.figureRuns(rawBlocks);
                  } catch {
                    availableRuns = [];
                  }
                }
                const runsById = new Map(availableRuns.map((run) => [run.id, run]));
                const wallPlain = new Set<string>();
                fragment.forEach((top) => {
                  eachCalculatedFigure(top, (_node, attrs) => {
                    if (isFigureWallBlocked(attrs, runsById, gate, libraryLoaded)) {
                      wallPlain.add(attrs.id);
                    }
                  });
                });
                const blockedRunIds = new Set<string>();
                for (const run of availableRuns) {
                  if (isRunWallBlocked(run, gate, libraryLoaded)) blockedRunIds.add(run.id);
                }
                for (const bound of rawBoundTables) {
                  const run = runsById.get(bound.id);
                  if (!run || isRunWallBlocked(run, gate, libraryLoaded)) {
                    blockedRunIds.add(bound.id);
                  }
                }
                if (wallPlain.size > 0) {
                  working = plainFragment(working, wallPlain, this.editor.schema);
                }
                if (!libraryLoaded || blockedRunIds.size > 0) {
                  working = stripBlockedTables(working, blockedRunIds, !libraryLoaded);
                }
              }

              let left = working;
              let runs: RetainedFigureAnalysis[] = [];
              let failure: unknown = null;
              const blocks = clipboardBlocks(working);
              // An Analysis's table goes with the record of its run, as an Analysis figure does (#2378).
              if (
                calculatedFiguresIn(blocks).some(({ figure }) => figure.analysis) ||
                boundTablesIn(blocks).length > 0
              ) {
                // Each Analysis figure is tried on its own: one whose saved inputs are complete
                // keeps its node and record, whatever shares its Block (#2378).
                const plain = new Set<string>();
                working.forEach((top) => {
                  eachAnalysisFigure(top, (node, figure) => {
                    const one = clipboardBlocks(Fragment.from(node));
                    try {
                      readFigureRunClosure(one, this.options.figureRuns(one));
                    } catch (error) {
                      plain.add(figure.id);
                      failure ??= error;
                    }
                  });
                });
                if (plain.size > 0)
                  console.error(
                    `Copying ${plain.size} calculated figure${plain.size === 1 ? "" : "s"} as text: their saved inputs are incomplete.`,
                    failure,
                  );
                left = plain.size > 0 ? plainFragment(working, plain, this.editor.schema) : working;
                try {
                  const leftBlocks = clipboardBlocks(left);
                  runs = readFigureRunClosure(
                    leftBlocks,
                    this.options.figureRuns(leftBlocks),
                  ).filter((run) => !isRunWallBlocked(run, gate, libraryLoaded));
                } catch (error) {
                  // What is left can't be read together: every Analysis figure is its value.
                  failure ??= error;
                  left = plainFragment(
                    working,
                    new Set(analysisFigureIds(working)),
                    this.editor.schema,
                  );
                  runs = [];
                  console.error("Copying a figure: its saved inputs couldn't be read.", error);
                }
              }

              const out = base.serializeFragment(left, options, target);
              if (runs.length > 0) {
                const span = (options?.document ?? document).createElement("span");
                span.setAttribute(FIGURE_RUNS_ATTRIBUTE, JSON.stringify(runs));
                span.hidden = true;
                out.appendChild(span);
              }
              if (failure !== null) {
                const marker = (options?.document ?? document).createElement("span");
                marker.setAttribute(COPY_INCOMPLETE_ATTRIBUTE, "");
                marker.hidden = true;
                out.appendChild(marker);
              }
              gateCopiedCitations(out, left, gate, languageNow());
              addFootnotes(out, left, sourceContext(), gate);
              return out;
            };
            return serializer;
          })(),
          clipboardTextSerializer: (slice, view) => {
            const state = useAppStore.getState();
            const gate = rendererWallGate(
              state.library ?? null,
              state.documents,
              this.options.folderId?.() ?? null,
            );
            return copiedText(slice.content, view.state.schema, sourceContext(), gate);
          },
        },
      }),
    ];
  },
});
