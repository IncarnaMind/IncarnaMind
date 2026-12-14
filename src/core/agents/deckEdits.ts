/**
 * Agent Tools for targeted edits to a PowerPoint deck already in IncarnaMind (#149 part 2):
 * - `read_deck`: reads a `.pptx` Document in the agent's reach as slides, stable shape ids,
 *   text, autofit kinds, table cells, chart series (index-aligned with formatCode), speaker notes,
 *   reach-checked Citation tags, and `version`.
 * - `propose_deck_changes`: validates and queues a Proposal changing only the named shapes,
 *   table cells, speaker notes, or chart series, re-checking reach and write grant right before
 *   publication, checking text fit against each shape's autofit, and recording IncarnaMind-minted
 *   Citations as ids-only shape tags.
 */

import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { formatLocation } from "../../shared/locations";
import type { AgentToolName, Effect } from "../api";
import type { DeckProposal, DeckProposalDeps } from "../decks/proposals";
import { type DeckSlideSummary, readDeckStructure } from "../decks/readDeck";
import { isRecord, NotFoundError, TranslatableError } from "../errors";
import type { DeckChange, DeckCitationRecord } from "../exports/pptxPatch/deckChanges";
import type { ShapeBox } from "../exports/pptxPatch/shapeEdit";
import type { AdmittedPairing } from "./access";
import type { AgentCitation } from "./citations";
import {
  extractCitationToken,
  type InlineScanOptions,
  rewriteInlineQuoteTags,
  sentenceRefTag,
} from "./inlineCitations";
import type { RunCallRead } from "./readCoverage";
import { AgentRefusedError } from "./refusals";
import {
  DEFAULT_RESULT_BOUND,
  fitWhile,
  RESULT_BYTES,
  type ResultBound,
  resultFits,
  safeSlice,
} from "./resultBound";

const READS_DOCUMENTS: Effect = { action: "read", scope: { kind: "documents" } };
const WRITES_LIBRARY: Effect = { action: "write", scope: { kind: "library" } };

/** Maximum serialized size of `read_deck`'s result, shared with every Tool (#3941). */
export const MAX_READ_DECK_CHARS = RESULT_BYTES;

/** Hard upper bound on pixel coordinates so EMU conversion stays well inside OOXML limits (#149 S12). */
const MAX_BOX_PX = 20_000;

export interface ReadDeckToolInput {
  documentId?: unknown;
  slides?: unknown;
  fromShape?: unknown;
}

export interface ProposeDeckChangesInput {
  documentId?: unknown;
  version?: unknown;
  summary?: unknown;
  changes?: unknown;
}

export interface DeckDocumentInfo {
  id: string;
  name: string;
  kind: string;
  contentHash?: string;
}

export interface DeckEditToolContext {
  /** Result-size bound for the connected AI program (#3941). */
  bound?: ResultBound;
  t(key: MessageKey, params?: MessageParams): string;
  call<T>(
    tool: AgentToolName,
    summary: string,
    effects: Effect[],
    run: (pairing: AdmittedPairing) => Promise<{
      result: T;
      count: number;
      documentIds: string[];
      disclosedDocumentIds?: string[];
      reads?: readonly RunCallRead[];
      summary?: string;
    }>,
  ): Promise<T>;
  /** Re-reads the pairing after an await to confirm reach and write grant still stand. */
  recheck(pairingId: string, needsWrite: boolean): AdmittedPairing;
  documentInScope(pairing: AdmittedPairing, documentId: string): DeckDocumentInfo;
  /** Whether the pairing currently reaches a cited Document's Folder (#149 M3). */
  reachesDocument(pairing: AdmittedPairing, documentId: string): boolean;
  /** Hydrates an ids-only shape Citation tag from IncarnaMind's index when in reach. */
  lookupCitation?(
    documentId: string,
    passageId?: string,
  ): { document: string; location: string | null; quote: string } | null;
  readDeckBytes(documentId: string): Promise<Uint8Array>;
  resolveCitation(pairing: AdmittedPairing, token: string): AgentCitation | null;
  codeSpanScanOptions?(pairing: AdmittedPairing): InlineScanOptions;
  propose: (input: {
    documentId: string;
    agentName: string;
    pairingId: string;
    version: string;
    summary: string;
    changes: readonly DeckChange[];
    stillAllowed?: () => void;
  }) => Promise<DeckProposal>;
}

function asString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new AgentRefusedError("invalid", `${field} must be a non-empty string.`);
  }
  return value.trim();
}

function asSlideNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new AgentRefusedError("invalid", "slide must be a positive integer.");
  }
  return value;
}

function asParagraphs(value: unknown, field = "paragraphs"): string[] {
  if (typeof value === "string") return value.split("\n");
  if (!Array.isArray(value) || value.some((each) => typeof each !== "string")) {
    throw new AgentRefusedError("invalid", `${field} must be a string or array of strings.`);
  }
  return value as string[];
}

function asBox(value: unknown): ShapeBox {
  if (!isRecord(value)) {
    throw new AgentRefusedError("invalid", "box must be an object with x, y, w, h.");
  }
  const { x, y, w, h } = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof w !== "number" ||
    typeof h !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    w <= 0 ||
    h <= 0 ||
    Math.abs(x) > MAX_BOX_PX ||
    Math.abs(y) > MAX_BOX_PX ||
    w > MAX_BOX_PX ||
    h > MAX_BOX_PX
  ) {
    throw new AgentRefusedError(
      "invalid",
      "box requires finite x, y and positive w, h within the slide bounds.",
    );
  }
  return { x, y, w, h };
}

function validateBoxesInSlide(
  changes: readonly DeckChange[],
  slideSize: { width: number; height: number } | null,
): void {
  if (!slideSize) return;
  const maxX = slideSize.width * 1.1;
  const maxY = slideSize.height * 1.1;
  for (const change of changes) {
    if (change.kind !== "box") continue;
    const { x, y, w, h } = change.box;
    if (x < -slideSize.width * 0.1 || y < -slideSize.height * 0.1 || x + w > maxX || y + h > maxY) {
      throw new AgentRefusedError(
        "invalid",
        `box on slide ${change.slide} lies outside the slide (${Math.round(slideSize.width)}×${Math.round(slideSize.height)} px).`,
      );
    }
  }
}

function extractToken(raw: string): string {
  return extractCitationToken(raw);
}

function toDeckCitation(cited: AgentCitation, t: DeckEditToolContext["t"]): DeckCitationRecord {
  const location = cited.location
    ? formatLocation(cited.location, t)
    : cited.pageFrom !== null
      ? `p. ${cited.pageFrom}`
      : null;
  return {
    document: cited.documentName,
    location,
    quote: cited.quote,
    documentId: cited.documentId,
    passageId: cited.passageId,
  };
}

/** Hydrates in-reach ids-only Citation tags from the index, masks out-of-reach known ids, and omits unknown ids (#149 M3). */
function maskSlideCitations(
  slides: readonly DeckSlideSummary[],
  context: DeckEditToolContext,
  pairing: AdmittedPairing,
): DeckSlideSummary[] {
  const restrictedLabel = context.t("agents.citation.outsideReach");
  return slides.map((slide) => ({
    ...slide,
    shapes: slide.shapes.map((shape) => {
      const cleanedSeries = shape.series?.map(({ formula: _, ...rest }) => rest);
      const baseShape = cleanedSeries ? { ...shape, series: cleanedSeries } : shape;
      if (!baseShape.citations || baseShape.citations.length === 0) return baseShape;
      const citations = baseShape.citations.flatMap<DeckCitationRecord>((cite) => {
        if (!cite.documentId) return [];
        if (cite.pointIndex !== undefined && cite.seriesIndex === undefined) return [];
        const hydrated = context.lookupCitation?.(cite.documentId, cite.passageId);
        if (context.lookupCitation && !hydrated) return [];
        if (context.reachesDocument(pairing, cite.documentId)) {
          if (!hydrated) return [];
          return [
            {
              document: hydrated.document,
              location: hydrated.location,
              quote: hydrated.quote,
              documentId: cite.documentId,
              ...(cite.passageId ? { passageId: cite.passageId } : {}),
              ...(cite.row !== undefined ? { row: cite.row } : {}),
              ...(cite.column !== undefined ? { column: cite.column } : {}),
              ...(cite.seriesIndex !== undefined ? { seriesIndex: cite.seriesIndex } : {}),
              ...(cite.seriesName !== undefined ? { seriesName: cite.seriesName } : {}),
              ...(cite.pointIndex !== undefined ? { pointIndex: cite.pointIndex } : {}),
            },
          ];
        }
        return [
          {
            document: restrictedLabel,
            location: null,
            quote: "",
            ...(cite.row !== undefined ? { row: cite.row } : {}),
            ...(cite.column !== undefined ? { column: cite.column } : {}),
            ...(cite.seriesIndex !== undefined ? { seriesIndex: cite.seriesIndex } : {}),
            ...(cite.seriesName !== undefined ? { seriesName: cite.seriesName } : {}),
            ...(cite.pointIndex !== undefined ? { pointIndex: cite.pointIndex } : {}),
            restricted: true as const,
          },
        ];
      });
      if (citations.length === 0) {
        const { citations: _dropped, ...withoutCitations } = baseShape;
        return withoutCitations;
      }
      return { ...baseShape, citations };
    }),
  }));
}

/**
 * Bounds a `read_deck` result to the shared Tool bound (#3941), keeping complete slides where they
 * fit and paging shapes on a single oversized slide when even one slide won't fit whole.
 */
function boundDeckResult(
  base: Record<string, unknown>,
  slides: readonly DeckSlideSummary[],
  totalSlides: number,
  fromShape: number,
  t: DeckEditToolContext["t"],
  bound: ResultBound = DEFAULT_RESULT_BOUND,
): { result: Record<string, unknown>; shapeClipped: boolean } {
  const [headSlide, ...tailSlides] = slides;
  const effectiveSlides =
    fromShape > 0 && headSlide
      ? [{ ...headSlide, shapes: headSlide.shapes.slice(fromShape) }, ...tailSlides]
      : slides;
  const restOf = (keptCount: number) => effectiveSlides.slice(keptCount).map((each) => each.slide);
  const deckLeft = (rest: readonly number[]) =>
    t(rest.length === 1 ? "agents.deck.left.one" : "agents.deck.left.other", {
      count: rest.length,
      total: totalSlides,
      first: rest[0] ?? 1,
      last: rest[rest.length - 1] ?? 1,
    });
  const buildWhole = (keptCount: number) => {
    const rest = restOf(keptCount);
    const nextSlides = rest.length > 500 ? rest.slice(0, 500) : rest;
    return {
      ...base,
      ...(rest.length > 0 && {
        truncated: true,
        nextSlides,
        left: deckLeft(rest),
      }),
      slides: effectiveSlides.slice(0, keptCount),
    };
  };
  const fitted = fitWhile(effectiveSlides.length, buildWhole, bound);
  const [first, ...afterFirst] = effectiveSlides;
  if (fitted.count > 0 || !first) return { result: fitted.result, shapeClipped: false };

  const restSlides = afterFirst.map((each) => each.slide);
  const nextSlides = restSlides.length > 500 ? restSlides.slice(0, 500) : restSlides;
  const shapeLeft = (omittedShapes: number, nextShape: number | null, clippedShape: boolean) => {
    const parts: string[] = [];
    if (clippedShape) {
      parts.push(t("agents.deck.shapeClipped", { slide: first.slide }));
    }
    if (omittedShapes > 0 && nextShape !== null) {
      parts.push(
        t(omittedShapes === 1 ? "agents.deck.shapesLeft.one" : "agents.deck.shapesLeft.other", {
          count: omittedShapes,
          slide: first.slide,
          fromShape: nextShape,
        }),
      );
    }
    if (restSlides.length > 0) parts.push(deckLeft(restSlides));
    return parts.join(" ");
  };
  const buildSlide = (shapeCount: number, notes = first.notes) => {
    const omitted = first.shapes.length - shapeCount;
    const nextShape = omitted > 0 ? fromShape + shapeCount : null;
    return {
      ...base,
      truncated: true,
      ...(nextShape !== null && { nextShape }),
      ...(nextSlides.length > 0 && { nextSlides }),
      left: shapeLeft(omitted, nextShape, notes !== first.notes),
      slides: [{ ...first, notes, shapes: first.shapes.slice(0, shapeCount) }],
    };
  };
  const byShapes = fitWhile(first.shapes.length, (shapeCount) => buildSlide(shapeCount), bound);
  if (byShapes.count > 0) return { result: byShapes.result, shapeClipped: false };

  // A single shape (or speaker notes) alone exceeds the bound: clip its text/rows/notes so it fits.
  const firstShape = first.shapes[0];
  const buildClipped = (chars: number) => {
    const clippedNotes =
      first.notes && first.notes.length > 0
        ? [safeSlice(first.notes.join("\n"), chars)]
        : first.notes;
    const clippedShape = firstShape
      ? {
          ...firstShape,
          ...(firstShape.paragraphs && {
            paragraphs: [safeSlice(firstShape.paragraphs.join("\n"), chars)],
          }),
          ...(firstShape.rows && {
            rows: firstShape.rows
              .slice(0, Math.max(1, Math.floor(chars / 80)))
              .map((row) => row.slice(0, 20).map((cell) => safeSlice(cell, 80))),
          }),
          ...(firstShape.series && {
            series: firstShape.series.slice(0, Math.max(1, Math.floor(chars / 200))).map((s) => ({
              ...s,
              categories: s.categories.slice(0, Math.max(1, Math.floor(chars / 100))),
              values: s.values.slice(0, Math.max(1, Math.floor(chars / 100))),
            })),
          }),
          ...(firstShape.citations && { citations: firstShape.citations.slice(0, 5) }),
        }
      : undefined;
    const omitted = Math.max(0, first.shapes.length - (clippedShape ? 1 : 0));
    const nextShape = omitted > 0 ? fromShape + 1 : null;
    return {
      ...base,
      truncated: true,
      ...(nextShape !== null && { nextShape }),
      ...(nextSlides.length > 0 && { nextSlides }),
      left: shapeLeft(omitted, nextShape, true),
      slides: [
        {
          ...first,
          notes: clippedNotes,
          shapes: clippedShape ? [clippedShape] : [],
        },
      ],
    };
  };
  return { result: fitWhile(bound.bytes, buildClipped, bound).result, shapeClipped: true };
}

const MINTED_CITE_TAG = /\[cite:([a-z0-9]{8})\]/g;

/**
 * Strips inline `[cite:...]` and `[:P.Sxx]` tags (including malformed or slipped handles) from
 * paragraphs while collecting them alongside any explicit `citations` array, resolving each token
 * only when minted for this pairing and still in reach.
 */
function resolveChangeCitations(
  context: DeckEditToolContext,
  pairing: AdmittedPairing,
  paragraphs: string[],
  explicit: unknown,
  unfound: string[],
): { cleaned: string[]; citations: DeckCitationRecord[] } {
  const tokens: string[] = [];
  const malformed: string[] = [];
  const scanned = rewriteInlineQuoteTags(
    paragraphs,
    (tag) => {
      if (tag.kind === "sentence") tokens.push(extractCitationToken(tag.raw));
      else if (tag.kind === "sentence-list")
        tokens.push(...tag.refs.map((ref) => extractCitationToken(sentenceRefTag(ref))));
      else malformed.push(tag.raw);
      return null;
    },
    context.codeSpanScanOptions?.(pairing),
  );
  const cleaned = scanned.map((paragraph) => {
    for (const match of paragraph.matchAll(MINTED_CITE_TAG)) tokens.push(match[1] ?? "");
    return paragraph
      .replace(MINTED_CITE_TAG, "")
      .replace(/\s{2,}/g, " ")
      .replace(/\s+([.,;:!?])/g, "$1")
      .trimEnd();
  });
  if (Array.isArray(explicit))
    for (const item of explicit)
      if (typeof item === "string" && item.trim() !== "") tokens.push(extractToken(item));
  const seen = new Set<string>();
  const citations: DeckCitationRecord[] = [];
  for (const token of tokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    const resolved = context.resolveCitation(pairing, token);
    if (resolved) citations.push(toDeckCitation(resolved, context.t));
    else unfound.push(token);
  }
  for (const raw of malformed)
    if (!seen.has(raw)) {
      seen.add(raw);
      unfound.push(raw);
    }
  return { cleaned, citations };
}

function parsePointCitations(
  context: DeckEditToolContext,
  pairing: AdmittedPairing,
  raw: unknown,
  unfound: string[],
): { pointIndex: number; citations: DeckCitationRecord[] }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: { pointIndex: number; citations: DeckCitationRecord[] }[] = [];
  for (const entry of raw) {
    if (
      !isRecord(entry) ||
      typeof entry.pointIndex !== "number" ||
      !Number.isInteger(entry.pointIndex)
    ) {
      continue;
    }
    const list = Array.isArray(entry.citations) ? entry.citations : [];
    const resolvedList: DeckCitationRecord[] = [];
    for (const item of list) {
      if (typeof item !== "string" || item.trim() === "") continue;
      const token = extractToken(item);
      const resolved = context.resolveCitation(pairing, token);
      if (resolved) resolvedList.push(toDeckCitation(resolved, context.t));
      else unfound.push(token);
    }
    if (resolvedList.length > 0) {
      out.push({ pointIndex: entry.pointIndex, citations: resolvedList });
    }
  }
  return out.length > 0 ? out : undefined;
}

export function createDeckEditTools(context: DeckEditToolContext) {
  /** Maps internal errors to plain, path-free refusals written for an outside AI (#149 S10). */
  const translateError = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof AgentRefusedError) throw error;
      if (error instanceof TranslatableError && error.wording) {
        if (error.wording.key === "error.deck.proposalStale") {
          throw new AgentRefusedError(
            "invalid",
            "The deck changed since you read it. Call read_deck again and re-propose.",
          );
        }
        throw new AgentRefusedError(
          error instanceof NotFoundError ? "not-found" : "invalid",
          context.t(error.wording.key, error.wording.values),
        );
      }
      console.error("Deck edit tool failed:", error);
      throw new AgentRefusedError("invalid", context.t("agents.deck.unavailable"));
    }
  };

  return {
    async readDeck(input: ReadDeckToolInput): Promise<object> {
      const documentId = asString(input.documentId, "documentId");
      let slidesFilter: number[] | undefined;
      if (input.slides !== undefined) {
        if (
          !Array.isArray(input.slides) ||
          input.slides.some(
            (each) => typeof each !== "number" || !Number.isInteger(each) || each < 1,
          )
        ) {
          throw new AgentRefusedError("invalid", "slides must be an array of positive integers.");
        }
        slidesFilter = input.slides as number[];
      }
      let fromShape = 0;
      if (input.fromShape !== undefined) {
        if (
          typeof input.fromShape !== "number" ||
          !Number.isInteger(input.fromShape) ||
          input.fromShape < 0
        ) {
          throw new AgentRefusedError("invalid", context.t("agents.deck.fromShape"));
        }
        fromShape = input.fromShape;
      }
      return context.call("read_deck", documentId, [READS_DOCUMENTS], async (pairing) => {
        const doc = context.documentInScope(pairing, documentId);
        if (doc.kind !== "pptx") {
          throw new AgentRefusedError("invalid", context.t("agents.deck.notADeck"));
        }
        const bytes = await translateError(() => context.readDeckBytes(doc.id));
        const afterRead = context.recheck(pairing.id, false);
        context.documentInScope(afterRead, doc.id);
        const { structure } = await translateError(() =>
          readDeckStructure(bytes, slidesFilter ? { slides: slidesFilter } : undefined),
        );
        // Re-check pairing reach after parsing before returning any slide content (#149 S3).
        const afterParse = context.recheck(pairing.id, false);
        context.documentInScope(afterParse, doc.id);
        const masked = maskSlideCitations(structure.slides, context, afterParse);
        const { result, shapeClipped } = boundDeckResult(
          {
            documentId: doc.id,
            name: doc.name,
            version: structure.version,
            slideCount: structure.slideCount,
            slideSize: structure.slideSize,
            editable: structure.editable,
            refusal: structure.refusal,
            fitChecked: structure.fitChecked,
          },
          masked,
          structure.slideCount,
          fromShape,
          context.t,
          context.bound ?? DEFAULT_RESULT_BOUND,
        );
        const resultSlides = Array.isArray(result.slides)
          ? (result.slides as DeckSlideSummary[])
          : [];
        const keptSlides = resultSlides.length;
        const shapeTruncated = fromShape > 0 || result.nextShape !== undefined || shapeClipped;
        const deliveredSlides = shapeTruncated
          ? []
          : resultSlides.map((slide) => ({
              position: slide.slide - 1,
              start: 0,
              end: 1,
              requiredStart: 0,
              requiredEnd: 1,
            }));
        const read: RunCallRead | undefined =
          doc.contentHash && structure.slideCount > 0
            ? {
                documentId: doc.id,
                contentHash: doc.contentHash,
                totalParts: structure.slideCount,
                ...(deliveredSlides.length === structure.slideCount && { whole: true }),
                ...(shapeTruncated && { incomplete: true }),
                parts: deliveredSlides,
              }
            : undefined;
        const hydratedDocIds = new Set<string>();
        for (const slide of masked) {
          for (const shape of slide.shapes) {
            for (const cite of shape.citations ?? []) {
              if (!cite.restricted && cite.documentId) hydratedDocIds.add(cite.documentId);
            }
          }
        }
        return {
          summary: doc.name,
          count: keptSlides,
          documentIds: [doc.id],
          ...(read && { reads: [read] }),
          ...(hydratedDocIds.size > 0 && { disclosedDocumentIds: [...hydratedDocIds] }),
          result,
        };
      });
    },

    async proposeDeckChanges(input: ProposeDeckChangesInput): Promise<object> {
      const documentId = asString(input.documentId, "documentId");
      const version = asString(input.version, "version");
      const summary = typeof input.summary === "string" ? input.summary.trim() : "";
      if (!Array.isArray(input.changes) || input.changes.length === 0) {
        throw new AgentRefusedError("invalid", "changes must be a non-empty array.");
      }
      const rawChanges: unknown[] = input.changes;

      return context.call(
        "propose_deck_changes",
        summary || documentId,
        [READS_DOCUMENTS, WRITES_LIBRARY],
        async (pairing) => {
          const doc = context.documentInScope(pairing, documentId);
          if (doc.kind !== "pptx") {
            throw new AgentRefusedError("invalid", context.t("agents.deck.notADeck"));
          }
          const unfoundCitations: string[] = [];
          const changes: DeckChange[] = rawChanges.map((raw) => {
            if (!isRecord(raw) || typeof raw.kind !== "string") {
              throw new AgentRefusedError("invalid", "Each change must be an object with kind.");
            }
            const slide = asSlideNumber(raw.slide);
            if (raw.kind === "text") {
              const shape = asString(raw.shape, "shape");
              const rawParagraphs = asParagraphs(raw.paragraphs ?? raw.text, "paragraphs");
              const { cleaned, citations } = resolveChangeCitations(
                context,
                pairing,
                rawParagraphs,
                raw.citations,
                unfoundCitations,
              );
              return {
                kind: "text",
                slide,
                shape,
                paragraphs: cleaned,
                ...(citations.length > 0 && { citations }),
              };
            }
            if (raw.kind === "cell") {
              const shape = asString(raw.shape, "shape");
              if (
                typeof raw.row !== "number" ||
                !Number.isInteger(raw.row) ||
                raw.row < 0 ||
                typeof raw.column !== "number" ||
                !Number.isInteger(raw.column) ||
                raw.column < 0
              ) {
                throw new AgentRefusedError(
                  "invalid",
                  "cell requires non-negative integer row and column.",
                );
              }
              const rawParagraphs = asParagraphs(raw.paragraphs ?? raw.text, "paragraphs");
              const { cleaned, citations } = resolveChangeCitations(
                context,
                pairing,
                rawParagraphs,
                raw.citations,
                unfoundCitations,
              );
              return {
                kind: "cell",
                slide,
                shape,
                row: raw.row,
                column: raw.column,
                paragraphs: cleaned,
                ...(citations.length > 0 && { citations }),
              };
            }
            if (raw.kind === "box") {
              return {
                kind: "box",
                slide,
                shape: asString(raw.shape, "shape"),
                box: asBox(raw.box),
              };
            }
            if (raw.kind === "notes") {
              const rawParagraphs = asParagraphs(raw.paragraphs ?? raw.text, "paragraphs");
              const { cleaned } = resolveChangeCitations(
                context,
                pairing,
                rawParagraphs,
                undefined,
                unfoundCitations,
              );
              return {
                kind: "notes",
                slide,
                paragraphs: cleaned,
              };
            }
            if (raw.kind === "chartSeries") {
              const shape = asString(raw.shape, "shape");
              const series = raw.series;
              if (
                (typeof series !== "number" || !Number.isInteger(series) || series < 0) &&
                (typeof series !== "string" || series.trim() === "")
              ) {
                throw new AgentRefusedError(
                  "invalid",
                  "chartSeries requires series as a non-negative integer index or non-empty series name.",
                );
              }
              if (
                !Array.isArray(raw.values) ||
                raw.values.some(
                  (each) => each !== null && (typeof each !== "number" || !Number.isFinite(each)),
                )
              ) {
                throw new AgentRefusedError(
                  "invalid",
                  "chartSeries values must be an array of finite numbers or nulls.",
                );
              }
              const pointCitations = parsePointCitations(
                context,
                pairing,
                raw.pointCitations,
                unfoundCitations,
              );
              return {
                kind: "chartSeries",
                slide,
                shape,
                series: typeof series === "string" ? series.trim() : series,
                values: raw.values as (number | null)[],
                ...(pointCitations && { pointCitations }),
              };
            }
            throw new AgentRefusedError(
              "invalid",
              `Unknown deck change kind "${raw.kind}". Expected text, cell, box, notes, or chartSeries.`,
            );
          });

          // Validate `box` changes against slide dimensions before proposing (#149 S12).
          if (changes.some((each) => each.kind === "box")) {
            const bytes = await translateError(() => context.readDeckBytes(doc.id));
            const { structure } = await translateError(() =>
              readDeckStructure(bytes, { slides: [] }),
            );
            validateBoxesInSlide(changes, structure.slideSize);
          }

          // Re-check reach and write grant before AND at publication (#149 S3).
          const currentPairing = context.recheck(pairing.id, true);
          context.documentInScope(currentPairing, doc.id);

          const proposal = await translateError(() =>
            context.propose({
              documentId: doc.id,
              agentName: currentPairing.name,
              pairingId: currentPairing.id,
              version,
              summary,
              changes,
              stillAllowed: () => {
                const latest = context.recheck(pairing.id, true);
                context.documentInScope(latest, doc.id);
              },
            }),
          );

          const allOverflow = proposal.items
            .filter((item) => item.overflow !== null)
            .map((item) => ({
              slide: item.change.slide,
              shape: "shape" in item.change ? item.change.shape : null,
              shapeName: item.shapeLabel || item.placeKind,
              autofitKind: item.overflow?.autofitKind,
              note: "Proposed text may not fit its box; the User can shrink, grow, keep as is, or ask you to shorten it.",
            }));
          const buildProposed = (overflowCount: number, unfoundCount: number) => {
            const omittedOverflow = allOverflow.length - overflowCount;
            const omittedUnfound = unfoundCitations.length - unfoundCount;
            const omitted = omittedOverflow + omittedUnfound;
            const keptUnfound = unfoundCitations.slice(0, unfoundCount);
            return {
              proposalId: proposal.id,
              documentId: doc.id,
              status: "waiting",
              changedSlides: proposal.changedSlides,
              unchangedSlides: proposal.unchangedSlides,
              totalSlides: proposal.totalSlides,
              hasOverflow: proposal.hasOverflow,
              ...(proposal.fitUnchecked ? { fitUnchecked: true } : {}),
              note: "Waiting for the User to confirm in IncarnaMind. Confirming writes the deck and keeps the file as it was so the User can put it back in one step. Proposals are held in memory and do not survive a restart.",
              overflow: allOverflow.slice(0, overflowCount),
              ...(keptUnfound.length > 0 && { unfoundCitations: keptUnfound }),
              ...(omitted > 0 && {
                left: context.t(
                  omitted === 1 ? "agents.deck.proposeLeft.one" : "agents.deck.proposeLeft.other",
                  { count: omitted, overflow: omittedOverflow, unfound: omittedUnfound },
                ),
              }),
            };
          };
          const bound = context.bound ?? DEFAULT_RESULT_BOUND;
          let result = buildProposed(allOverflow.length, unfoundCitations.length);
          if (!resultFits(result, bound)) {
            const keptUnfound = fitWhile(
              unfoundCitations.length,
              (u) => buildProposed(Math.min(allOverflow.length, 5), u),
              bound,
            ).count;
            result = fitWhile(
              allOverflow.length,
              (o) => buildProposed(o, keptUnfound),
              bound,
            ).result;
            if (!resultFits(result, bound)) {
              result = fitWhile(unfoundCitations.length, (u) => buildProposed(0, u), bound).result;
            }
          }
          const citedDocIds = new Set<string>();
          for (const change of changes) {
            if ("citations" in change && change.citations) {
              for (const cite of change.citations) {
                if (cite.documentId) citedDocIds.add(cite.documentId);
              }
            }
            if (change.kind === "chartSeries" && change.pointCitations) {
              for (const entry of change.pointCitations) {
                for (const cite of entry.citations) {
                  if (cite.documentId) citedDocIds.add(cite.documentId);
                }
              }
            }
          }
          return {
            summary: doc.name,
            count: proposal.items.length,
            documentIds: [doc.id],
            ...(citedDocIds.size > 0 && { disclosedDocumentIds: [...citedDocIds] }),
            result,
          };
        },
      );
    },
  };
}

export type { DeckProposalDeps };
