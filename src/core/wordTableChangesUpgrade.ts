/**
 * Upgrades Notes imported from Word before tracked table changes (`w:trPr/w:del`, `w:trPr/w:ins`,
 * `w:tcPr/w:cellDel`, `w:tcPr/w:cellIns`) became Note proposals (#5192). Runs from the kept
 * package without an Undo step; any row or cell the User already edited keeps its words and its
 * new Proposal is immediately out of date (never accepted silently).
 */
import * as Y from "yjs";
import type { NodeJSON } from "../shared/blockJson";
import { countingMarksOf, markValueOf } from "../shared/markKeys";
import {
  proposalRequestOf,
  readProposalAttribute,
  readProposalRef,
  recordProposalRequest,
} from "../shared/proposals";
import {
  setWordSource,
  wordFingerprint,
  wordFingerprintBeforeLook,
  wordSourceOf,
} from "../shared/wordFiles";
import {
  setWordTableChangesVersion,
  WORD_TABLE_CHANGES_VERSION,
  wordTableChangesVersionOf,
} from "../shared/wordTableVersion";
import {
  BLOCK_ID_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
  WORD_CHANGE_ID,
  type WordChangeRequest,
} from "./api";
import type { WordStructure } from "./documents/formats/docxImport";

type AttrElement = Y.XmlElement<Record<string, object | number | string | null>>;

const setProposalAttr = (el: Y.XmlElement, attr: ProposalAttribute) =>
  (el as unknown as AttrElement).setAttribute(PROPOSAL_ATTRIBUTE, { ...attr });

/** Whether the Note was imported before tracked table changes became Note proposals. */
export const needsTableChangesUpgraded = (doc: Y.Doc): boolean =>
  wordTableChangesVersionOf(doc) < WORD_TABLE_CHANGES_VERSION;

/** Whether `blocks` holds any table (fast-paths Notes with no tables without reading disk). */
export function hasImportedTables(blocks: Y.XmlFragment | Y.XmlElement): boolean {
  for (const child of blocks.toArray()) {
    if (child instanceof Y.XmlElement) {
      if (child.nodeName === "table" || hasImportedTables(child)) return true;
    }
  }
  return false;
}

const isWordProposal = (value: unknown) => {
  const attr = readProposalAttribute(value);
  return attr?.id.startsWith(WORD_CHANGE_ID) ? attr : null;
};

function tableHasWordProposal(table: NodeJSON): boolean {
  if (isWordProposal(table.attrs?.[PROPOSAL_ATTRIBUTE])) return true;
  for (const row of table.content ?? []) {
    if (isWordProposal(row.attrs?.[PROPOSAL_ATTRIBUTE])) return true;
    for (const cell of row.content ?? []) {
      if (isWordProposal(cell.attrs?.[PROPOSAL_ATTRIBUTE])) return true;
    }
  }
  return false;
}

function paragraphPlacesOf(
  node: NodeJSON,
  sources: ReadonlyMap<string, { n: string }>,
  out: string[] = [],
): string[] {
  const id = node.attrs?.[BLOCK_ID_ATTRIBUTE];
  if (typeof id === "string") {
    const src = sources.get(id);
    if (src) out.push(src.n);
  }
  const retained = node.attrs?.source;
  if (typeof retained === "string" && retained) out.push(`s:${retained}`);
  for (const child of node.content ?? []) {
    if (child.type !== "table") paragraphPlacesOf(child, sources, out);
  }
  return out;
}

function yParagraphPlacesOf(doc: Y.Doc, element: Y.XmlElement, out: string[] = []): string[] {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  if (typeof id === "string") {
    const src = wordSourceOf(doc, id);
    if (src) out.push(src.n);
  }
  const retained = element.getAttribute("source");
  if (typeof retained === "string" && retained) out.push(`s:${retained}`);
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement && child.nodeName !== "table")
      yParagraphPlacesOf(doc, child, out);
  }
  return out;
}

/**
 * Strips inline marks of `kind` by `author` inside `element` that were absorbed by the new import
 * (no longer present in `structureChanges`), keeping replacement pairs and other authors intact.
 */
function stripAbsorbedInlineMarks(
  doc: Y.Doc,
  element: Y.XmlElement,
  kind: "delete" | "insert",
  author: string | null,
  structureChanges: ReadonlyMap<string, WordChangeRequest>,
): void {
  const targetMark = kind === "delete" ? PROPOSAL_DELETE_MARK : PROPOSAL_INSERT_MARK;
  const oppositeMark = kind === "delete" ? PROPOSAL_INSERT_MARK : PROPOSAL_DELETE_MARK;
  const oppositeKind = kind === "delete" ? "insert" : "delete";
  const opposite = new Set<string>();

  const scanOpposite = (el: Y.XmlElement) => {
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as { attributes?: Record<string, unknown> }[]) {
          const ref = readProposalRef(markValueOf(oppositeMark, run.attributes));
          if (ref) opposite.add(ref.request);
        }
      } else if (child instanceof Y.XmlElement && child.nodeName !== "table") {
        const attr = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
        if (attr?.kind === oppositeKind) opposite.add(attr.request);
        scanOpposite(child);
      }
    }
  };
  scanOpposite(element);

  const absorbed = (request: string) => {
    if (opposite.has(request) || structureChanges.has(request)) return false;
    const made = proposalRequestOf(doc, request);
    return made?.source === "word-change" && made.author === author;
  };

  const strip = (el: Y.XmlElement) => {
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlText) {
        let offset = 0;
        for (const run of child.toDelta() as {
          insert: unknown;
          attributes?: Record<string, unknown>;
        }[]) {
          const len = typeof run.insert === "string" ? run.insert.length : 1;
          for (const { key, attrs } of countingMarksOf(targetMark, run.attributes)) {
            const ref = readProposalRef(attrs);
            if (ref && absorbed(ref.request)) child.format(offset, len, { [key]: null });
          }
          offset += len;
        }
      } else if (child instanceof Y.XmlElement && child.nodeName !== "table") {
        const attr = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
        if (attr?.kind === kind && absorbed(attr.request)) {
          child.removeAttribute(PROPOSAL_ATTRIBUTE);
        }
        strip(child);
      }
    }
  };
  strip(element);
}

/**
 * Applies tracked table proposals from `structure` onto a Note imported before #5192.
 * Inside a Yjs transaction (`content.upgrade`). Returns true when any table was updated.
 */
export function upgradeWordTableChanges(
  doc: Y.Doc,
  blocks: Y.XmlFragment,
  structure: WordStructure,
): boolean {
  if (!needsTableChangesUpgraded(doc)) return false;
  const baseTables = new Map<string, NodeJSON>();
  const collectTables = (nodes: readonly NodeJSON[]) => {
    for (const node of nodes) {
      if (node.type === "table") {
        const id = node.attrs?.[BLOCK_ID_ATTRIBUTE];
        const src = typeof id === "string" ? structure.sources.get(id) : undefined;
        if (src && tableHasWordProposal(node)) baseTables.set(src.n, node);
      }
      if (node.content) collectTables(node.content);
    }
  };
  collectTables(structure.blocks);

  let updated = 0;
  let complete = true;
  const record = (request: string) => {
    const made = structure.changes.get(request);
    if (made) recordProposalRequest(doc, request, made);
    return made ?? null;
  };

  const yTables: Y.XmlElement[] = [];
  const collectYTables = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlElement) {
        if (child.nodeName === "table") yTables.push(child);
        collectYTables(child);
      }
    }
  };
  collectYTables(blocks);

  for (const child of yTables) {
    const tableId = child.getAttribute(BLOCK_ID_ATTRIBUTE);
    const source = typeof tableId === "string" ? wordSourceOf(doc, tableId) : null;
    const baseTable = source ? baseTables.get(source.n) : undefined;
    if (!source || !baseTable) continue;

    const wasUnchanged =
      wordFingerprint(child) === source.f || wordFingerprintBeforeLook(child) === source.f;
    let touched = false;

    const wholeAttr = isWordProposal(baseTable.attrs?.[PROPOSAL_ATTRIBUTE]);
    if (wholeAttr) {
      if (!child.getAttribute(PROPOSAL_ATTRIBUTE)) {
        const made = record(wholeAttr.request);
        stripAbsorbedInlineMarks(
          doc,
          child,
          wholeAttr.kind,
          made?.author ?? null,
          structure.changes,
        );
        setProposalAttr(child, wholeAttr);
        touched = true;
      }
    } else {
      const rowByPlace = new Map<string, NodeJSON>();
      const cellByPlace = new Map<string, NodeJSON>();
      for (const baseRow of baseTable.content ?? []) {
        for (const baseCell of baseRow.content ?? []) {
          for (const place of paragraphPlacesOf(baseCell, structure.sources)) {
            rowByPlace.set(place, baseRow);
            cellByPlace.set(place, baseCell);
          }
        }
      }
      const baseRows = baseTable.content ?? [];
      const yRows = child
        .toArray()
        .filter((r): r is Y.XmlElement => r instanceof Y.XmlElement && r.nodeName === "tableRow");
      const matchedRows = new Set<NodeJSON>();
      const matchedCells = new Set<NodeJSON>();
      yRows.forEach((yRow, r) => {
        const rowPlaces = yParagraphPlacesOf(doc, yRow);
        const baseRow =
          rowPlaces.map((p) => rowByPlace.get(p)).find((x) => x !== undefined) ??
          (wasUnchanged && rowPlaces.length === 0 && yRows.length === baseRows.length
            ? baseRows[r]
            : undefined);
        if (baseRow) matchedRows.add(baseRow);
        const rowAttr = baseRow ? isWordProposal(baseRow.attrs?.[PROPOSAL_ATTRIBUTE]) : null;
        if (rowAttr) {
          if (!yRow.getAttribute(PROPOSAL_ATTRIBUTE)) {
            const made = record(rowAttr.request);
            stripAbsorbedInlineMarks(
              doc,
              yRow,
              rowAttr.kind,
              made?.author ?? null,
              structure.changes,
            );
            setProposalAttr(yRow, rowAttr);
            touched = true;
          }
          return;
        }
        const yCells = yRow.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
        yCells.forEach((yCell, c) => {
          const cellPlaces = yParagraphPlacesOf(doc, yCell);
          const baseCell =
            cellPlaces.map((p) => cellByPlace.get(p)).find((x) => x !== undefined) ??
            (wasUnchanged &&
            cellPlaces.length === 0 &&
            baseRow &&
            yCells.length === (baseRow.content?.length ?? 0)
              ? baseRow.content?.[c]
              : undefined);
          if (baseCell) matchedCells.add(baseCell);
          const cellAttr = baseCell ? isWordProposal(baseCell.attrs?.[PROPOSAL_ATTRIBUTE]) : null;
          if (cellAttr && !yCell.getAttribute(PROPOSAL_ATTRIBUTE)) {
            const made = record(cellAttr.request);
            stripAbsorbedInlineMarks(
              doc,
              yCell,
              cellAttr.kind,
              made?.author ?? null,
              structure.changes,
            );
            setProposalAttr(yCell, cellAttr);
            touched = true;
          }
        });
      });
      if (
        wasUnchanged &&
        baseRows.some(
          (br) =>
            (isWordProposal(br.attrs?.[PROPOSAL_ATTRIBUTE]) && !matchedRows.has(br)) ||
            (br.content ?? []).some(
              (bc) => isWordProposal(bc.attrs?.[PROPOSAL_ATTRIBUTE]) && !matchedCells.has(bc),
            ),
        )
      ) {
        complete = false;
      }
    }

    if (touched) {
      updated++;
      if (wasUnchanged && typeof tableId === "string") {
        setWordSource(doc, tableId, { ...source, f: wordFingerprint(child) });
      }
    }
  }

  if (complete) setWordTableChangesVersion(doc);
  return updated > 0;
}
