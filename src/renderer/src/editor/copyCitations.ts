/**
 * A note's copy, with the Citations in it as footnotes (see `copyNotes`): HTML Word pastes as
 * footnotes, and text with markers and Sources. Added to every editor that shows Notes.
 */
import { Extension, getTextBetween, getTextSerializersFromSchema } from "@tiptap/core";
import UniqueID from "@tiptap/extension-unique-id";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { DOMSerializer, Fragment, Slice } from "@tiptap/pm/model";
import { type EditorState, Plugin } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  type AnalysisTableBinding,
  CALCULATED_FIGURE_NODE,
  type CalculatedFigureAttributes,
  CHART_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  NOTE_TAB_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type RetainedFigureAnalysis,
} from "../../../core/api";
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
import { withoutTableBindings } from "./analysisTableCommands";
import { withoutCitationIds } from "./citationSchema";
import { addFootnotes, copiedText, gateCopiedCitations, wordFootnoteHtml } from "./copyNotes";
import {
  blockedSelectionLabel,
  isRunWallBlocked,
  sanitizeCopiedFragment,
  sanitizeCopiedSlice,
} from "./copySanitizer";
import {
  clearLastInternalCopy,
  getLastInternalCopy,
  INTERNAL_COPY_MARK_ATTRIBUTE,
  type InternalCopyRecord,
  setLastInternalCopy,
} from "./lastInternalCopy";
import { titlePaste } from "./titleLine";

export { clearLastInternalCopy, INTERNAL_COPY_MARK_ATTRIBUTE };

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
  mindId?: () => string | null;
}

const UNPASTEABLE_MARKS: ReadonlySet<string> = new Set([
  CLAIM_CHECK_MARK,
  PROPOSAL_INSERT_MARK,
  PROPOSAL_DELETE_MARK,
  COMMENT_MARK,
]);

const normalizeNewlines = (value: string): string => value.replace(/\r\n?/g, "\n");

function normalizeClipboardHtml(html: string): string {
  let normalized = normalizeNewlines(html).trim();
  const startMarker = "<!--StartFragment-->";
  const endMarker = "<!--EndFragment-->";
  const start = normalized.indexOf(startMarker);
  const end = normalized.lastIndexOf(endMarker);
  if (start >= 0 && end > start) {
    normalized = normalized.slice(start + startMarker.length, end).trim();
  } else {
    const body = normalized.match(
      /^<html\b[^>]*>[\s\S]*?<body\b[^>]*>([\s\S]*)<\/body>[\s\S]*<\/html>$/i,
    );
    if (body?.[1] !== undefined) normalized = body[1].trim();
  }
  normalized = normalized.replace(/^\s*<meta\b[^>]*charset[^>]*>\s*/i, "");
  return normalized.trim();
}

const INTERNAL_COPY_MARK_PATTERN = new RegExp(
  `${INTERNAL_COPY_MARK_ATTRIBUTE}=(?:"([^"]+)"|'([^']+)')`,
  "i",
);

function extractInternalCopyMark(html: string): string | null {
  const match = html.match(INTERNAL_COPY_MARK_PATTERN);
  const value = match?.[1] ?? match?.[2] ?? "";
  return value !== "" ? value : null;
}

function matchesClipboard(
  record: InternalCopyRecord,
  data: DataTransfer | null | undefined,
): boolean {
  if (!data) return false;
  const pastedHtml = normalizeClipboardHtml(data.getData("text/html") ?? "");
  const pastedPlain = normalizeNewlines(data.getData("text/plain") ?? "");
  if (pastedHtml === "" || extractInternalCopyMark(pastedHtml) !== record.mark) return false;
  return pastedHtml === record.html && pastedPlain === record.plain;
}

function noteKeyOf(view: EditorView, options: CopyCitationsOptions): string | object {
  const id = options.mindId?.() ?? null;
  return typeof id === "string" && id !== "" ? id : view;
}

function maxSliceDepth(fragment: Fragment, side: "start" | "end"): number {
  let depth = 0;
  let current = fragment;
  while (current.childCount > 0) {
    const edge = side === "start" ? current.firstChild : current.lastChild;
    if (!edge || edge.isLeaf) break;
    depth += 1;
    current = edge.content;
  }
  return depth;
}

function stripUnpasteableFromFragment(fragment: Fragment): Fragment {
  const nodes: ProseMirrorNode[] = [];
  fragment.forEach((node) => {
    if (node.type.name === NOTE_TAB_NODE) return;
    const marks = node.marks.some((mark) => UNPASTEABLE_MARKS.has(mark.type.name))
      ? node.marks.filter((mark) => !UNPASTEABLE_MARKS.has(mark.type.name))
      : node.marks;
    const stripProposal =
      PROPOSAL_ATTRIBUTE in node.attrs && node.attrs[PROPOSAL_ATTRIBUTE] !== null;
    const stripClaimCheck =
      (node.type.name === CALCULATED_FIGURE_NODE || node.type.name === CHART_NODE) &&
      node.attrs.claimCheck !== null &&
      node.attrs.claimCheck !== undefined;
    const attrs =
      stripProposal || stripClaimCheck
        ? {
            ...node.attrs,
            ...(stripProposal && { [PROPOSAL_ATTRIBUTE]: null }),
            ...(stripClaimCheck && { claimCheck: null }),
          }
        : node.attrs;
    if (node.isLeaf) {
      nodes.push(
        attrs === node.attrs
          ? marks === node.marks
            ? node
            : node.mark(marks)
          : node.type.create(attrs, null, marks),
      );
      return;
    }
    const children = stripUnpasteableFromFragment(node.content);
    nodes.push(
      attrs === node.attrs && marks === node.marks
        ? node.copy(children)
        : node.type.create(attrs, children, marks),
    );
  });
  return Fragment.fromArray(nodes);
}

function stripUnpasteableFromSlice(slice: Slice): Slice {
  const content = stripUnpasteableFromFragment(slice.content);
  return new Slice(
    content,
    Math.min(slice.openStart, maxSliceDepth(content, "start")),
    Math.min(slice.openEnd, maxSliceDepth(content, "end")),
  );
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

function sanitizeContext(
  editorState: EditorState,
  options: CopyCitationsOptions,
  includeSelection = false,
): {
  schema: Schema;
  gate: ReturnType<typeof rendererWallGate>;
  libraryLoaded: boolean;
  documents: ReturnType<typeof useAppStore.getState>["documents"];
  walledFolderNames: ReadonlySet<string>;
  walledFolderIds: ReadonlySet<string>;
  language: ReturnType<typeof languageNow>;
  figureRuns: CopyCitationsOptions["figureRuns"];
  sourceDoc: ProseMirrorNode;
  selection: { from: number; to: number } | null;
} {
  const state = useAppStore.getState();
  const library = state.library ?? null;
  const libraryLoaded = library !== null;
  const folderId = options.folderId?.() ?? null;
  const gate = rendererWallGate(library, state.documents, folderId);
  const walledGroups = (library?.groups ?? []).filter((group) => group.keepInside);
  const walledFolderNames = new Set(walledGroups.map((group) => group.name));
  const walledFolderIds = new Set(walledGroups.map((group) => group.id));
  const { selection } = editorState;
  return {
    schema: editorState.schema,
    gate,
    libraryLoaded,
    documents: state.documents,
    walledFolderNames,
    walledFolderIds,
    language: languageNow(),
    figureRuns: options.figureRuns,
    sourceDoc: editorState.doc,
    selection:
      includeSelection && !selection.empty ? { from: selection.from, to: selection.to } : null,
  };
}

export const CopyCitations = Extension.create<CopyCitationsOptions>({
  name: "copyCitations",
  addOptions: () => ({ figureRuns: () => [], folderId: () => null, mindId: () => null }),
  // Ahead of UniqueID/CarriedTableIds so same-Note paste restores the original slice before IDs
  // are renewed, and ahead of FigureEvidence so same-Note Analysis figures paste without needing a
  // walled run carrier on the system clipboard (#4059, R2).
  priority: (UniqueID.config.priority ?? 0) + 2,

  addProseMirrorPlugins() {
    let pendingCopy: {
      slice: Slice;
      noteKey: string | object;
      folderId: string | null;
      restricted: boolean;
      modified: boolean;
    } | null = null;
    let draggedOriginal: Slice | null = null;
    let lastRestrictedPlain: string | null = null;
    let hasActivePaste = false;
    let activePasteSliceJson: unknown = null;
    let restoredInternalPaste = false;

    const captureCopy = (view: EditorView) => {
      if (view.state.selection.empty) {
        pendingCopy = null;
        return false;
      }
      const raw = view.state.selection.content();
      const ctx = sanitizeContext(view.state, this.options);
      pendingCopy = {
        slice: cellsAsTheirTable(view.state, raw) ?? raw,
        noteKey: noteKeyOf(view, this.options),
        folderId: this.options.folderId?.() ?? null,
        restricted: !ctx.libraryLoaded || !ctx.gate.seesAllDocuments,
        modified: false,
      };
      return false;
    };

    const capturePaste = (view: EditorView, event: Event) => {
      hasActivePaste = false;
      activePasteSliceJson = null;
      restoredInternalPaste = false;
      const remembered = getLastInternalCopy();
      if (!remembered) return false;
      const data = (event as ClipboardEvent).clipboardData;
      if (!data) return false;
      if (!matchesClipboard(remembered, data)) {
        clearLastInternalCopy();
        return false;
      }
      if (
        remembered.noteKey === noteKeyOf(view, this.options) &&
        remembered.folderId === (this.options.folderId?.() ?? null)
      ) {
        hasActivePaste = true;
        activePasteSliceJson = remembered.sliceJson;
      }
      return false;
    };

    return [
      new Plugin({
        // After the editor's own copy and cut handlers, which set the HTML: Word's conditional
        // blocks can't be made in the DOM, so they are written into the string.
        view: (view) => {
          // An outside agent's inert brackets (#352) are copied as the words read. Pasted into a
          // Note they are words the User typed: a paste makes a Citation only from a copied one.
          const rewrite = (event: Event) => {
            const captured = pendingCopy;
            pendingCopy = null;
            const restrictedPlain = lastRestrictedPlain;
            lastRestrictedPlain = null;
            const data = (event as ClipboardEvent).clipboardData;
            let html = data?.getData("text/html") ?? "";
            const text =
              restrictedPlain !== null ? restrictedPlain : (data?.getData("text/plain") ?? "");
            let noticed = false;
            if (html.includes(COPY_INCOMPLETE_ATTRIBUTE)) {
              const holder = view.dom.ownerDocument.implementation.createHTMLDocument("").body;
              holder.innerHTML = html;
              noticed = takeCopyNotice(holder);
              html = holder.innerHTML;
            }
            const finalHtml = html ? withoutInertBrackets(wordFootnoteHtml(html)) : "";
            const finalPlain = text ? withoutInertBrackets(text) : "";
            if (captured?.restricted && captured.modified && !noticed && data && finalHtml !== "") {
              const mark = crypto.randomUUID();
              const markedHtml = `${finalHtml}<span ${INTERNAL_COPY_MARK_ATTRIBUTE}="${mark}"></span>`;
              data.setData("text/html", markedHtml);
              data.setData("text/plain", finalPlain);
              setLastInternalCopy({
                view,
                noteKey: captured.noteKey,
                folderId: captured.folderId,
                sliceJson: stripUnpasteableFromSlice(captured.slice).toJSON(),
                mark,
                html: normalizeClipboardHtml(markedHtml),
                plain: normalizeNewlines(finalPlain),
              });
            } else {
              if (data) {
                if (finalHtml || (captured?.modified && restrictedPlain !== null)) {
                  data.setData("text/html", finalHtml);
                }
                if (finalPlain || (captured?.modified && restrictedPlain !== null)) {
                  data.setData("text/plain", finalPlain);
                }
                clearLastInternalCopy();
              }
            }
            if (noticed) reportCopyNotice();
          };
          const clearPaste = () => {
            hasActivePaste = false;
            activePasteSliceJson = null;
            restoredInternalPaste = false;
          };
          // ProseMirror's own dragstart populates `dataTransfer` with the sanitized slice from
          // `transformCopied` and stores that slice in `view.dragging`. Restore
          // `view.dragging.slice` for same-editor moves so rearranging text inside one Note keeps
          // figures intact, while external drags stay sanitized (#4059).
          const restoreInternalMove = (event: Event) => {
            const original = draggedOriginal;
            draggedOriginal = null;
            const restrictedPlain = lastRestrictedPlain;
            lastRestrictedPlain = null;
            if (restrictedPlain !== null) {
              (event as DragEvent).dataTransfer?.setData("text/plain", restrictedPlain);
            }
            const dragging = view.dragging;
            if (dragging?.move && original) dragging.slice = original;
          };
          view.dom.addEventListener("copy", rewrite);
          view.dom.addEventListener("cut", rewrite);
          view.dom.addEventListener("paste", clearPaste);
          view.dom.addEventListener("dragstart", restoreInternalMove);
          return {
            destroy: () => {
              view.dom.removeEventListener("copy", rewrite);
              view.dom.removeEventListener("cut", rewrite);
              view.dom.removeEventListener("paste", clearPaste);
              view.dom.removeEventListener("dragstart", restoreInternalMove);
              const remembered = getLastInternalCopy();
              if (
                remembered &&
                (remembered.view === view || remembered.noteKey === noteKeyOf(view, this.options))
              ) {
                clearLastInternalCopy();
              }
            },
          };
        },
        props: {
          handleDOMEvents: {
            copy: (view) => captureCopy(view),
            cut: (view) => captureCopy(view),
            // Recognise our own last copy on paste into the same Note without ever putting the
            // original on the system clipboard; if the clipboard changed in between, never restore
            // (#4059, R2).
            paste: (view, event) => capturePaste(view, event),
            dragstart: (view) => {
              draggedOriginal = view.state.selection.empty ? null : view.state.selection.content();
              return false;
            },
          },
          transformPasted: (slice, view, plainText) => {
            const canRestore = hasActivePaste && !plainText && this.editor.isEditable;
            const json = activePasteSliceJson;
            hasActivePaste = false;
            activePasteSliceJson = null;
            restoredInternalPaste = false;
            let result = slice;
            if (canRestore) {
              try {
                const restored = Slice.fromJSON(view.state.schema, json);
                if (restored) {
                  restoredInternalPaste = true;
                  result = restored;
                }
              } catch {
                // Fall back to the sanitized clipboard slice if the saved JSON can't be read.
              }
            }
            if (!view.dragging?.move) {
              const ctx = sanitizeContext(view.state, this.options);
              const citeType = view.state.schema.nodes[CITATION_NODE];
              if (citeType && (!ctx.libraryLoaded || !ctx.gate.seesAllDocuments)) {
                result = withoutCitationIds(result, citeType);
              }
            }
            return result;
          },
          handlePaste: (view, _event, slice) => {
            const restored = restoredInternalPaste;
            restoredInternalPaste = false;
            if (!restored || !this.editor.isEditable) return false;
            const blocks = clipboardBlocks(slice.content);
            const analysis = calculatedFiguresIn(blocks).some(({ figure }) => figure.analysis);
            const tables = boundTablesIn(blocks).length > 0;
            if (!analysis && !tables) return false;
            let targetSlice = slice;
            if (tables) {
              const held = boundTablesIn(view.state.doc.toJSON().content ?? []);
              const repeated = (binding: AnalysisTableBinding) =>
                held.some((each) => sameBinding(each, binding));
              if (boundTablesIn(blocks).some(repeated)) {
                targetSlice = new Slice(
                  withoutTableBindings(slice.content, repeated),
                  slice.openStart,
                  slice.openEnd,
                );
              }
            }
            const prepared = titlePaste(view.state, targetSlice);
            const tr = prepared?.transaction ?? view.state.tr;
            if (!prepared?.inserted) {
              const single =
                targetSlice.openStart === 0 &&
                targetSlice.openEnd === 0 &&
                targetSlice.content.childCount === 1
                  ? targetSlice.content.firstChild
                  : null;
              if (single) tr.replaceSelectionWith(single);
              else tr.replaceSelection(targetSlice);
            }
            view.dispatch(tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
            return true;
          },
          transformCopied: (slice, view) => {
            const { selection } = view.state;
            const matchesSelection =
              !selection.empty &&
              (slice.eq(selection.content()) ||
                slice.eq(view.state.doc.slice(selection.from, selection.to)));
            const ctx = sanitizeContext(view.state, this.options, matchesSelection);
            const prepared = cellsAsTheirTable(view.state, slice) ?? slice;
            if (!ctx.libraryLoaded || !ctx.gate.seesAllDocuments) {
              if (matchesSelection) {
                const blockedLabel = blockedSelectionLabel(view.state, ctx);
                if (blockedLabel !== null) {
                  if (pendingCopy) pendingCopy.modified = true;
                  if (blockedLabel === "") return Slice.empty;
                  const paragraph = view.state.schema.nodes.paragraph;
                  return paragraph
                    ? new Slice(
                        Fragment.from(paragraph.create(null, view.state.schema.text(blockedLabel))),
                        0,
                        0,
                      )
                    : Slice.empty;
                }
              }
            }
            const sanitized = sanitizeCopiedSlice(prepared, ctx);
            if (pendingCopy && !sanitized.eq(prepared)) pendingCopy.modified = true;
            return sanitized;
          },
          clipboardSerializer: (() => {
            const base = DOMSerializer.fromSchema(this.editor.schema);
            const serializer = new DOMSerializer(base.nodes, base.marks);
            serializer.serializeFragment = (fragment, options, target) => {
              const sel = this.editor.state.selection;
              const matchesSel =
                !sel.empty &&
                (fragment.eq(sel.content().content) ||
                  fragment.eq(this.editor.state.doc.slice(sel.from, sel.to).content));
              const ctx = sanitizeContext(this.editor.state, this.options, matchesSel);
              const { gate, libraryLoaded } = ctx;
              const walledFolderNames = libraryLoaded ? ctx.walledFolderNames : undefined;
              const working = sanitizeCopiedFragment(fragment, ctx);
              if (pendingCopy && !working.eq(fragment)) pendingCopy.modified = true;

              let left = working;
              let runs: RetainedFigureAnalysis[] = [];
              let failure: unknown = null;
              const blocks = clipboardBlocks(working);
              // An Analysis's table goes with the record of its run, as an Analysis figure does (#2378).
              // Walled figures and tables were already stripped above; open Analysis figures and tables
              // still carry their open runs under an unrelated wall so copy matches `main` (#4059).
              if (
                libraryLoaded &&
                (calculatedFiguresIn(blocks).some(({ figure }) => figure.analysis) ||
                  boundTablesIn(blocks).length > 0)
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
              if (
                gateCopiedCitations(out, left, gate, ctx.language, walledFolderNames) &&
                pendingCopy
              ) {
                pendingCopy.modified = true;
              }
              addFootnotes(out, left, sourceContext(), gate, walledFolderNames);
              return out;
            };
            return serializer;
          })(),
          clipboardTextSerializer: (slice, view) => {
            const sel = view.state.selection;
            const matchesSel =
              !sel.empty &&
              (slice.eq(sel.content()) || slice.eq(view.state.doc.slice(sel.from, sel.to)));
            const ctx = sanitizeContext(view.state, this.options, matchesSel);
            const restricted = !ctx.libraryLoaded || !ctx.gate.seesAllDocuments;
            const content = restricted ? sanitizeCopiedFragment(slice.content, ctx) : slice.content;
            const text = copiedText(
              content,
              view.state.schema,
              sourceContext(),
              ctx.gate,
              ctx.libraryLoaded ? ctx.walledFolderNames : undefined,
            );
            if (text !== "") {
              lastRestrictedPlain = restricted ? text : null;
              return text;
            }
            const { schema } = view.state;
            const copied = schema.topNodeType.create(null, content);
            // Respect the slice's open depth so partial list/code/table/CJK selections match
            // `main`'s exact leading/trailing newlines (both with no wall and under an unrelated
            // wall) without ever reading raw `editor.state.doc`.
            const from = Math.min(slice.openStart, copied.content.size);
            const to = Math.max(from, copied.content.size - slice.openEnd);
            const plain = getTextBetween(
              copied,
              { from, to },
              { textSerializers: getTextSerializersFromSchema(schema) },
            );
            lastRestrictedPlain = restricted ? plain : null;
            return plain;
          },
        },
      }),
    ];
  },
});
