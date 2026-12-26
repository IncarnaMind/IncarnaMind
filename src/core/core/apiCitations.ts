import { parseQuotedWords, quoteNotAtItsPlace } from "../../shared/citations";
import { parseLocation } from "../../shared/locations";
import { citeSelection } from "../answers/citations";
import { captureSelectionAround } from "../answers/selectionAnchor";
import type { AnnotationColour } from "../api";
import { parseCheckedDocument, passageResult } from "../documents/evidence";
import { InvalidInputError, isRecord, NotFoundError } from "../errors";
import { parseMindId } from "../minds";
import { parseSearchScope } from "../scope";
import { parseAround, parseDocumentId, parseSelectedPart, selectionArea } from "./helpers";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiCitations(
  ctx: Stage36,
): Pick<
  Core,
  | "recheckCitation"
  | "citeSelection"
  | "createAnnotation"
  | "listAnnotations"
  | "annotationsIn"
  | "annotationCounts"
  | "updateAnnotation"
  | "deleteAnnotation"
  | "restoreAnnotation"
  | "searchAnnotations"
  | "saveAnnotationsExport"
  | "searchPassages"
  | "findPassages"
  | "citePassage"
  | "searchEvidence"
  | "setCountedAsEvidence"
  | "setNotCited"
> {
  const {
    annotations,
    annotationsChanged,
    citing,
    documents,
    documentsToSearch,
    evidence,
    lookElsewhere,
    parsePassagePlace,
    recheckIn,
    saveExport,
    scopeDocuments,
    settings,
    walledDocument,
    walledFolder,
  } = ctx;
  return {
    recheckCitation: async (input) => {
      if (!isRecord(input) || typeof input.documentId !== "string" || input.documentId === "") {
        throw new InvalidInputError("recheckCitation needs the Citation's Document id.");
      }
      const page = (value: unknown) =>
        typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
      // Left out, the Note can't be judged, so it is never taken as one outside a wall.
      if (input.mindId !== null && typeof input.mindId !== "string") {
        throw new InvalidInputError({ key: "error.citation.recheckNote" });
      }
      // A conversation named must be one that can be judged; left out, the Citation is browsing.
      if (
        input.conversationId !== undefined &&
        input.conversationId !== null &&
        (typeof input.conversationId !== "string" || input.conversationId === "")
      ) {
        throw new InvalidInputError({ key: "error.citation.recheckPlace" });
      }
      const asked = {
        documentId: input.documentId,
        quote: typeof input.quote === "string" ? input.quote : "",
        pageFrom: page(input.pageFrom),
        pageTo: page(input.pageTo) ?? page(input.pageFrom),
        contentHash: typeof input.contentHash === "string" ? input.contentHash : null,
        quotedWords: parseQuotedWords(input.quotedWords),
        ...(input.location !== undefined && { location: parseLocation(input.location) }),
        mindId: input.mindId,
        conversationId: input.conversationId ?? null,
      };
      const checked = recheckIn(asked);
      if (input.lookElsewhere !== true || !quoteNotAtItsPlace(checked)) return checked;
      return { ...checked, elsewhere: await lookElsewhere(asked, checked.contentHash) };
    },
    citeSelection: async (input) => {
      if (!isRecord(input) || !Array.isArray(input.parts)) {
        throw new InvalidInputError({ key: "error.selection.none" });
      }
      const area = input.area === undefined ? undefined : selectionArea(input.area);
      const parts = input.parts.map(parseSelectedPart);
      if (parts.every((part) => part.text.trim() === "") && area === undefined) {
        throw new InvalidInputError({ key: "error.selection.none" });
      }
      const unit =
        typeof input.unit === "number" && Number.isInteger(input.unit) && input.unit >= 1
          ? input.unit
          : null;
      const around = parseAround(input.around);
      const documentId = parseDocumentId(input.documentId);
      if (input.mindId !== undefined) {
        // One in Recently deleted is behind no wall `walledDocument` sees, so none may be cited.
        if (documents.getMany([documentId]).length === 0) {
          throw new NotFoundError({ key: "error.document.gone" });
        }
        if (walledDocument(documentId) !== walledFolder(parseMindId(input.mindId))) {
          throw new InvalidInputError({ key: "error.folder.wall" });
        }
      }
      return citeSelection(documents, {
        documentId,
        parts,
        ...(area !== undefined && { area }),
        unit,
        ...(around && { around }),
      });
    },
    createAnnotation: async (input) => {
      if (!isRecord(input) || !Array.isArray(input.parts)) {
        throw new InvalidInputError({ key: "error.selection.none" });
      }
      const parts = input.parts.map(parseSelectedPart);
      const area = input.area === undefined ? undefined : selectionArea(input.area);
      if (parts.every((part) => part.text.trim() === "") && area === undefined) {
        throw new InvalidInputError({ key: "error.selection.none" });
      }
      const unit =
        typeof input.unit === "number" && Number.isInteger(input.unit) && input.unit >= 1
          ? input.unit
          : null;
      const around = parseAround(input.around);
      const documentId = parseDocumentId(input.documentId);
      const cited = citeSelection(documents, {
        documentId,
        parts,
        ...(area && { area }),
        unit,
        ...(around && { around }),
      });
      const unsure = cited.check === "cant-check" && cited.checkReason === "unsure-word";
      // A region of a picture is cited as a picture: there is nothing in it to check.
      const pictured = area !== undefined && cited.checkReason === "picture";
      // A picture's place is its page: a region on a Unit the Document doesn't have is refused.
      if (pictured && cited.location === null) {
        throw new InvalidInputError({ key: "error.annotation.refused" });
      }
      if (cited.check !== "found" && !unsure && !pictured) {
        throw new InvalidInputError({
          key:
            cited.checkReason === "too-many-pages"
              ? "error.annotation.refused.pages"
              : cited.checkReason === "in-several-places"
                ? "error.annotation.refused.places"
                : cited.checkReason === "no-text"
                  ? "error.annotation.refused.noText"
                  : "error.annotation.refused",
        });
      }
      const storedAround =
        cited.check === "found" || unsure
          ? captureSelectionAround(documents, documentId, cited, parts, around)
          : around;
      const saved = annotations.create({
        documentId,
        parts,
        colour: input.colour,
        note: typeof input.note === "string" ? input.note : null,
        ...(area && { area }),
        unit,
        ...(storedAround && { around: storedAround }),
        ...cited,
      });
      annotationsChanged(documentId);
      return saved;
    },
    listAnnotations: async (documentId) => annotations.list(parseDocumentId(documentId)),
    annotationsIn: async (input) => {
      if (!isRecord(input)) throw new InvalidInputError({ key: "error.annotation.collect" });
      const colour = typeof input.colour === "string" ? input.colour : undefined;
      return annotations.in({
        ...(typeof input.documentId === "string" && { documentId: input.documentId }),
        ...(typeof input.folderId === "string" && { folderId: input.folderId }),
        ...(colour !== undefined && { colour: colour as AnnotationColour }),
      });
    },
    annotationCounts: async () => annotations.counts(),
    updateAnnotation: async (id, edit) => {
      if (typeof id !== "string" || id === "")
        throw new InvalidInputError({ key: "error.annotation.needed" });
      if (!isRecord(edit)) throw new InvalidInputError({ key: "error.annotation.edit" });
      const changed = annotations.update(id, {
        ...(edit.note !== undefined && { note: edit.note as string | null }),
        ...(edit.colour !== undefined && { colour: edit.colour as AnnotationColour }),
      });
      annotationsChanged(changed.documentId);
      return changed;
    },
    deleteAnnotation: async (id) => {
      if (typeof id !== "string" || id === "")
        throw new InvalidInputError({ key: "error.annotation.needed" });
      const removed = annotations.remove(id);
      annotationsChanged(removed.documentId);
      return removed;
    },
    restoreAnnotation: async (id) => {
      if (typeof id !== "string" || id === "")
        throw new InvalidInputError({ key: "error.annotation.needed" });
      const restored = annotations.restore(id);
      annotationsChanged(restored.documentId);
      return restored;
    },
    searchAnnotations: async (query, options) => {
      if (typeof query !== "string")
        throw new InvalidInputError({ key: "error.annotation.search" });
      const limit =
        isRecord(options) && typeof options.limit === "number" && options.limit > 0
          ? Math.min(Math.floor(options.limit), 200)
          : 50;
      return annotations.search(query, limit);
    },
    saveAnnotationsExport: async (documentId) => {
      const id = parseDocumentId(documentId);
      if (annotations.list(id).length === 0) return { status: "empty" };
      const { name, text } = annotations.markdown(id, settings.get().language);
      return saveExport(name, new TextEncoder().encode(text), null);
    },
    searchPassages: async (query, options) => {
      const place = parsePassagePlace(isRecord(options) ? options.place : undefined);
      if (place === null) return documents.search(query, options);
      if (options?.documentIds !== undefined) {
        throw new InvalidInputError({ key: "error.search.place" });
      }
      const documentIds = documentsToSearch(parseSearchScope(options?.scope), place);
      return documents.search(query, {
        mode: options?.mode,
        limit: options?.limit,
        ...(documentIds !== null && { documentIds }),
      });
    },
    findPassages: async (input) => {
      if (!isRecord(input) || typeof input.text !== "string") {
        throw new InvalidInputError({ key: "error.cite.words" });
      }
      const scope = parseSearchScope(input.scope);
      const mindId = typeof input.mindId === "string" && input.mindId !== "" ? input.mindId : null;
      const found = await citing.findPassages(input.text, scopeDocuments(scope, mindId));
      // The User's own workings are never offered to cite: no row of theirs, no Citation.
      return found.filter((passage) => !passage.notCited);
    },
    citePassage: async (input) => {
      if (!isRecord(input) || typeof input.passageId !== "string" || input.passageId === "") {
        throw new InvalidInputError({ key: "error.cite.passage" });
      }
      const text = typeof input.text === "string" ? input.text : "";
      return citing.citeBest(input.passageId, text);
    },
    searchEvidence: async (query, options) => {
      if (typeof query !== "string") throw new InvalidInputError("A search query must be text.");
      if (options !== undefined && !isRecord(options)) {
        throw new InvalidInputError("searchEvidence's options must be an object.");
      }
      const scope = parseSearchScope(options?.scope);
      const mindId = typeof options?.mindId === "string" ? options.mindId : null;
      const checked = parseCheckedDocument(options?.checked);
      await evidence.ready(
        undefined,
        () => checked,
        () => scopeDocuments(scope, mindId),
      );
      const found = await evidence.search(
        query,
        evidence.scope(mindId, scopeDocuments(scope, mindId), checked),
      );
      return { passages: found.passages.map(passageResult), excluded: found.excluded };
    },
    setCountedAsEvidence: async (documentId, counted) =>
      documents.setCountedAsEvidence(documentId, counted),
    setNotCited: async (documentId, notCited) => documents.setNotCited(documentId, notCited),
  };
}
