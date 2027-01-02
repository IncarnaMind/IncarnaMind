import { citedLocation } from "../../shared/citations";
import { translate } from "../../shared/i18n";
import type { Translate } from "../../shared/locations";
import type { SourceDocument } from "../../shared/sources";
import type { SavedCanvasExport } from "../api";
import { createWallGate, isWallBlocked } from "../checkRecord/wallGate";
import { unnamedSourcesOf, withheldDocumentLabel } from "../checkRecord/withheldLabel";
import { notSaved } from "../core/setupDecisions";
import { safeFileName } from "../fileNames";
import type { Language } from "../language";
import type { OutputFiles } from "../outputFiles";
import { buildCanvasExportHtml, type ExportCompanionFile } from "./exportHtml";
import type { Canvases } from "./index";

const utf8 = new TextEncoder();

export interface CanvasExportsDependencies {
  canvases: Canvases;
  outputs: OutputFiles;
  language(): Language;
  documents(): readonly SourceDocument[];
  walledFolderId(folderId: string | null): string | null;
  walledDocument(documentId: string): string | null;
  walledFolderName(documentId: string): string | null;
  hasWallOutsideFolder(folderId: string | null): boolean;
}

export function createCanvasExports(deps: CanvasExportsDependencies) {
  const { canvases, outputs } = deps;

  const saveBytes = async (
    name: string,
    data: Uint8Array,
    fromFolder: string | null,
  ): Promise<SavedCanvasExport> => {
    try {
      const file = await outputs.save({ name, data, ownFile: "export", fromFolder });
      return { status: "saved", file };
    } catch (error) {
      return notSaved(error);
    }
  };

  return {
    /**
     * Exports a Canvas version as one standalone `.html` file in the Output location: companion
     * files inlined as `data:` URIs, Citations linked to an end-of-page Sources list (gated by
     * kept-inside Folders), no storage shim and no user-entered data, and a no-network CSP `<meta>`.
     */
    async saveHtml(canvasId: string, version?: number): Promise<SavedCanvasExport> {
      const canvas = canvases.require(canvasId);
      const shown = await canvases.version(canvasId, version);
      const files: ExportCompanionFile[] = [];
      for (const file of shown.files) {
        const bytes = await canvases.readFile(file.hash);
        if (bytes) files.push({ name: file.name, type: file.type, bytes });
      }
      const hasEnteredData = canvases.hasStorage(canvasId);
      const t: Translate = (key, params) => translate(deps.language(), key, params);
      const liveDocs = deps.documents();
      const liveById = new Map(liveDocs.map((doc) => [doc.id, doc]));
      const canvasWall = deps.walledFolderId(canvas.folderId);
      const gate = createWallGate({
        documents: liveDocs,
        keptInside: (documentId) => {
          const docWall = deps.walledDocument(documentId);
          return docWall === null || docWall === canvasWall
            ? null
            : (deps.walledFolderName(documentId) ?? "");
        },
        hasWall: deps.hasWallOutsideFolder(canvas.folderId),
      });
      const byToken = new Map(shown.citations.map((citation) => [citation.token, citation]));
      const resolved = new Map<string, { document: string; location: string | null }>();
      const describe = (token: string) => {
        const cached = resolved.get(token);
        if (cached) return cached;
        const citation = byToken.get(token);
        if (!citation) return { document: "", location: null };
        const checked = gate.checkCitation({
          documentId: citation.documentId,
          ...(citation.contentHash && { contentHash: citation.contentHash }),
          documentName: citation.documentName,
        });
        const entry = isWallBlocked(checked)
          ? { document: withheldDocumentLabel(t), location: null }
          : (() => {
              const doc = liveById.get(citation.documentId);
              return {
                document: doc?.name ?? citation.documentName,
                location: citedLocation(citation, t, doc ? [doc] : null),
              };
            })();
        resolved.set(token, entry);
        return entry;
      };
      const html = buildCanvasExportHtml({
        html: shown.html,
        files,
        cited: new Set(byToken.keys()),
        words: {
          sourcesHeading: t("canvas.export.sources"),
          notFound: t("canvas.cite.notFound"),
          label: (token, n) => {
            const { document, location } = describe(token);
            return location
              ? t("canvas.cite.label", { n, document, location })
              : t("canvas.cite.labelPlain", { n, document });
          },
          source: (token) => {
            const { document, location } = describe(token);
            return location ? t("canvas.export.sourcePlace", { document, location }) : document;
          },
        },
      });
      const name = `${safeFileName(shown.title, t("canvas.untitled"))}.html`;
      const saved = await saveBytes(name, utf8.encode(html), canvas.folderId);
      if (saved.status !== "saved") return saved;
      return {
        ...saved,
        ...unnamedSourcesOf(gate),
        ...(hasEnteredData && { enteredDataOmitted: true }),
      };
    },

    /** Saves PDF or PNG bytes captured from a live Canvas showing in the Output location. */
    async saveFile(
      canvasId: string,
      format: "pdf" | "png",
      data: Uint8Array,
      options?: { version?: number; clipped?: boolean },
    ): Promise<SavedCanvasExport> {
      const canvas = canvases.require(canvasId);
      const title =
        options?.version !== undefined
          ? (await canvases.version(canvasId, options.version)).title
          : canvas.title;
      const fallback = translate(deps.language(), "canvas.untitled");
      const name = `${safeFileName(title, fallback)}.${format}`;
      const saved = await saveBytes(name, data, canvas.folderId);
      if (saved.status !== "saved") return saved;
      return { ...saved, ...(options?.clipped && { clipped: true }) };
    },
  };
}
