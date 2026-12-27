/**
 * The check record of a Mind (#738): what IncarnaMind checked in it and how, as a PDF to file with
 * the work or a CSV for the User's own records. It is made from what the Mind keeps of its
 * checks (see ./read), on this computer; the host decides where the bytes go, and nothing is sent.
 */

import type * as Y from "yjs";
import type { LiveDocument } from "../../shared/citations";
import { checkedScope } from "../../shared/claimChecks";
import { mindName } from "../../shared/naming";
import type { PrintPaper } from "../../shared/printDocument";
import { readableQuoteText } from "../../shared/readableQuote";
import { SCOPE_KINDS, scopeIds } from "../../shared/searchScope";
import { sentWords } from "../../shared/sentWords";
import type { UnreadPlace } from "../../shared/unreadPlaces";
import type { Printer } from "../adapters";
import type {
  ChatProvider,
  CheckRecordFormat,
  CitationAttributes,
  FigureScheduleRow,
  KeptCitationText,
  Mind,
  UnnamedSources,
  UnreadFile,
} from "../api";
import { describeModel } from "../chatModelNames";
import type { CheckRecordDocument } from "../documents/sideTables";
import { TranslatableError } from "../errors";
import { gatedFigureText } from "../exports/figures";
import { printedPdf } from "../exports/printedPdf";
import { safeFileName } from "../fileNames";
import type { Language } from "../language";
import { firstLineOf } from "../mindText";
import { renderCsv } from "./csv";
import {
  gateFigureScheduleRow,
  type RecordFigureRow,
  walledScheduleBlocksIn,
} from "./figureScheduleWall";
import { renderRecordHtml } from "./html";
import { modelLabel, translatorFor } from "./labels";
import { type CitationItem, type RecordCiteItem, readRecord, type SentenceItem } from "./read";
import { collectDocumentRefs, type DocumentRefs } from "./recordRefs";
import type { UnlistedPlaces } from "./unlistedPlaces";
import { leftUnread } from "./unread";
import { createWallGate } from "./wallGate";
import { wallWording } from "./wallWording";
import { unnamedSourcesOf, withheldDocumentLabel } from "./withheldLabel";

export interface CheckRecordDependencies {
  /** Throws `NotFoundError` unless the Mind exists. */
  mind(mindId: unknown): Mind;
  /** Reads a Mind's Blocks; the Mind is left as it is. */
  read<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T;
  providers(): Promise<ChatProvider[]>;
  documents(): readonly CheckRecordDocument[];
  /** Loads only the Documents referenced by the Note when `reach === null` and `hasWall` is known (#4411). */
  documentsFor?(refs: DocumentRefs): readonly CheckRecordDocument[];
  keptCitationTexts(): readonly KeptCitationText[];
  /** A Citation's quote as its Document's text reads it, or null when the Document or the quote isn't there. */
  readableQuote(attributes: Partial<CitationAttributes>): string | null;
  /** Per-build cached `readableQuote` reader when available (#4376). */
  readableQuoteReader?(): (attributes: Partial<CitationAttributes>) => string | null;
  /** A Document's name; null for one that isn't there. */
  documentName(id: string): string | null;
  localMode(): boolean;
  language(): Language;
  /** The name the User gave themselves, which stands for "Me" in what somebody else reads. */
  userName?(): string | null;
  printer: Printer | null;
  paper(): PrintPaper;
  now(): string;
  /** The note's Figure schedule: the figures of its one Check (#1932). */
  figures(
    mindId: string,
    known?: {
      documents: readonly CheckRecordDocument[];
      libraryVersion: string | (() => string | null | undefined) | null;
      blocks?: Y.XmlFragment;
    },
  ): readonly FigureScheduleRow[];
  /** The User, whose own check marks are theirs (#1933); null before they make one. */
  personId(): string | null;
  /** The version of the Library's own lists on this Note's side of the Folder walls (#2525). */
  libraryVersion?(mindId: string): string;
  /** The walled Folder that keeps a Document inside it, seen from the Mind; null when it may read it. */
  keptInside?(mindId: string, documentId: string): string | null;
  /** Whether any kept-inside Folder exists outside this Mind (even if currently empty) (#4050). */
  hasWall?(mindId: string): boolean;
  outsideCitationGate?(mindId: string): import("./read").RecordSources["outsideCitationGate"];
}

export interface CheckRecord {
  mind: string;
  /** When it was made, ISO 8601 UTC. */
  exportedAt: string;
  /** What the sentence checks searched; empty when none ran. */
  searched: string[];
  localMode: boolean;
  models: string[];
  /** What the checks couldn't read when they started (#740); empty when they read everything. */
  unread: UnreadFile[];
  /** Unread files kept in the count without naming them when walled or outside reach (#4050). */
  unreadUnnamed?: number;
  /** What says something and no check reads (#4978); none when left out. */
  unreadPlaces?: readonly UnreadPlace[];
  /** A checked file's large pictures (#4992); none when left out. */
  unreadPictures?: number;
  sentences: SentenceItem[];
  citations: CitationItem[];
  recordCites: RecordCiteItem[];
  figures: readonly RecordFigureRow[];
  /** The live Documents, so a figure's Citation of a Transcript names its Speaker as now (#138). */
  documents: readonly LiveDocument[];
  language: Language;
  /** How many unmarked claims and Analysis table columns not recalculated the page counts as not checked (#3460). */
  notChecked: number;
  unlisted?: UnlistedPlaces;
  /** For the User alone, and in no file; absent when the record is for an outside agent. */
  unnamedSources?: UnnamedSources;
}

export interface CheckRecordFile {
  fileName: string;
  data: Uint8Array;
}

export interface CheckRecordMaker {
  format: CheckRecordFormat;
  make(): Promise<CheckRecordFile>;
}

export function createCheckRecord(deps: CheckRecordDependencies) {
  /**
   * `reach`: the Documents an outside agent the record is for reaches; null for the User.
   * `listKept`: see `RecordSources`. `sent`: worded for somebody else to read (`sentWords`).
   */
  async function build(
    mindId: unknown,
    reach: ReadonlySet<string> | null = null,
    libraryVersion: string | null = null,
    { listKept = false, sent = false }: { listKept?: boolean; sent?: boolean } = {},
  ): Promise<CheckRecord> {
    const mind = deps.mind(mindId);
    const language = deps.language();
    const providers = await deps.providers();
    const t = sent ? sentWords(language, deps.userName?.() ?? null) : translatorFor(language);
    const keptInside = deps.keptInside
      ? (documentId: string) => deps.keptInside?.(mind.id, documentId) ?? null
      : null;
    const hasWall = deps.hasWall ? deps.hasWall(mind.id) : undefined;
    let cachedLibraryVersion: string | null | undefined;
    const resolveLibraryVersion = () => {
      if (cachedLibraryVersion === undefined) {
        cachedLibraryVersion = deps.libraryVersion?.(mind.id) ?? null;
      }
      return cachedLibraryVersion;
    };
    const resolvedLibraryVersion =
      reach === null
        ? (libraryVersion ?? (deps.libraryVersion ? resolveLibraryVersion : null))
        : libraryVersion;
    let resolvedTitle = mindName(mind);
    const {
      documents,
      gate,
      sentences,
      citations,
      recordCites,
      unread,
      unreadUnnamed,
      unreadPlaces,
      unreadPictures,
      notChecked,
      unlisted,
      rawFigures,
      walledBlocks,
    } = deps.read(mind.id, (fragment) => {
      const refs =
        reach === null && hasWall !== undefined && deps.documentsFor
          ? collectDocumentRefs(fragment)
          : null;
      const loadedDocuments =
        refs && deps.documentsFor ? deps.documentsFor(refs) : deps.documents();
      const loadedGate = createWallGate({
        documents: loadedDocuments,
        reach,
        keptInside,
        ...(hasWall !== undefined && { hasWall }),
      });
      const figureWriting = {
        gate: loadedGate,
        ...wallWording(t),
      };
      if (!loadedGate.seesAllDocuments && mind.title === "") {
        resolvedTitle =
          mind.autoTitle !== ""
            ? firstLineOf(fragment, {
                figureText: (element) => gatedFigureText(element, figureWriting),
              })
            : "";
      }
      const record = readRecord({
        fragment,
        language,
        documents: loadedDocuments,
        kept: deps.keptCitationTexts(),
        listKept,
        folderId: mind.folderId,
        title: resolvedTitle,
        t,
        model: (providerId, modelId, agent) => describeModel(providers, providerId, modelId, agent),
        readQuote: (() => {
          const read = deps.readableQuoteReader?.() ?? deps.readableQuote;
          return (attributes: Partial<CitationAttributes>) =>
            attributes.quote ? (read(attributes) ?? readableQuoteText(attributes.quote)) : null;
        })(),
        personId: deps.personId(),
        reach,
        libraryVersion: resolvedLibraryVersion,
        keptInside,
        ...(hasWall !== undefined && { hasWall }),
        gate: loadedGate,
        ...(reach !== null && { outsideCitationGate: deps.outsideCitationGate?.(mind.id) }),
      });
      const loadedFigures =
        reach === null
          ? deps.figures(mind.id, {
              documents: loadedDocuments,
              libraryVersion: deps.libraryVersion ? resolveLibraryVersion : null,
              blocks: fragment,
            })
          : null;
      const walledBlocks = walledScheduleBlocksIn(fragment, loadedGate);
      return {
        documents: loadedDocuments,
        gate: loadedGate,
        ...record,
        ...leftUnread(fragment, record.requests, loadedGate),
        rawFigures: loadedFigures,
        walledBlocks,
      };
    });

    const searched = new Set<string>();
    const models = new Map<string, number>();
    for (const { check } of sentences) {
      if (!check) continue;
      const looked = checkedScope(check.scope);
      const names = looked
        ? SCOPE_KINDS.flatMap((kind) =>
            scopeIds(looked, kind).flatMap((id) => {
              // The record goes to others, whom the User's own Folder and Tag names don't concern.
              if (kind !== "document") return [t("checkRecord.summary.someDocuments")];
              const outcome = gate.checkId(id);
              if (outcome.walledFolder !== null) {
                return reach === null ? [withheldDocumentLabel(t)] : [];
              }
              if (outcome.outsideReach || outcome.goneUnderWall) return [];
              return [deps.documentName(id) ?? t("scope.chip.deleted.document")];
            }),
          )
        : [t("checkRecord.summary.allDocuments")];
      for (const name of names) searched.add(name);
      // A sentence counts once for each model that judged a part of it.
      const labels = new Set(
        (check.parts ?? [{ model: check.model }]).map(({ model }) =>
          model ? modelLabel(model, t) : t("checkRecord.notRecorded"),
        ),
      );
      for (const label of labels) models.set(label, (models.get(label) ?? 0) + 1);
    }

    const figures = (rawFigures ?? deps.figures(mind.id, undefined)).map((row) =>
      gateFigureScheduleRow(row, gate, reach, t, walledBlocks),
    );

    return {
      mind: resolvedTitle || t("mind.untitled"),
      exportedAt: deps.now(),
      searched: [...searched],
      localMode: deps.localMode(),
      models: [...models]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([model, count]) =>
          count === 1
            ? t("checkRecord.models.one", { model })
            : t("checkRecord.models.other", { model, count }),
        ),
      unread,
      ...(unreadUnnamed > 0 && { unreadUnnamed }),
      unreadPlaces,
      ...(unreadPictures > 0 && { unreadPictures }),
      sentences,
      citations,
      recordCites,
      figures,
      documents,
      language,
      notChecked,
      unlisted,
      ...(reach === null && unnamedSourcesOf(gate)),
    };
  }

  return {
    build,

    /** The record's files, the PDF first, each made when asked so that one failing leaves the other. */
    async files(mindId: unknown): Promise<{ record: CheckRecord; makers: CheckRecordMaker[] }> {
      const record = await build(mindId, null, null, { listKept: true, sent: true });
      const { language } = record;
      const t = translatorFor(language);
      const base = t("checkRecord.fileName", { name: safeFileName(record.mind, "Note") });
      const makers: CheckRecordMaker[] = [
        {
          format: "pdf",
          async make() {
            if (!deps.printer) throw new TranslatableError({ key: "error.checkRecord.noPdf" });
            const data = await printedPdf(deps.printer, {
              language,
              paper: deps.paper(),
              title: base,
              body: renderRecordHtml(record, deps.userName?.() ?? null),
              notes: [],
              footer: t("checkRecord.note"),
            });
            return { fileName: `${base}.pdf`, data };
          },
        },
        {
          format: "csv",
          async make() {
            return { fileName: `${base}.csv`, data: new TextEncoder().encode(renderCsv(record)) };
          },
        },
      ];
      return { record, makers };
    },
  };
}
