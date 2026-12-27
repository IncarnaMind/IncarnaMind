import { stat } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { optionsFor } from "../../shared/exportOptions";
import { translate } from "../../shared/i18n";
import { setCitationStyle } from "../../shared/mindCitationStyle";
import { writeMindStyle } from "../../shared/mindStyle";
import { numberedName } from "../../shared/naming";
import { noteWriterOf } from "../../shared/noteWriter";
import { wordFileOf } from "../../shared/wordFiles";
import { silentLogger } from "../activityLog";
import type { StoredHandedFile } from "../agentFiles";
import { copyWithApplied } from "../agents/access/plainNoteRead";
import type { HandedFileAsked } from "../agents/ask";
import { withTabFences } from "../agents/tabs";
import { textTitleOf, wordItemOf } from "../agents/wordFiles";
import { type ExportFile, MIND_CONTENT_FIELD, NOT_IN_A_FOLDER_ID, NOTE_TAB_NODE } from "../api";
import { withheldAnalysisTableText } from "../checkRecord/analysisWall";
import {
  agentWallWritingFor,
  agentWithheldFigureFor,
  withheldChipText,
  withheldComparisonRowName,
} from "../checkRecord/wallWording";
import { NotFoundError } from "../errors";
import { createExports, ExportChangedError } from "../exports";
import { createAgentWordFiles } from "../exports/agentWordFiles";
import { withholdWalledTextFigures } from "../exports/citations";
import { gatedFigureText, withheldFootnoteText } from "../exports/figures";
import { exportLabels } from "../exports/labels";
import { createExportLedger } from "../exports/ledger";
import { renderMarkdown } from "../exports/markdown";
import { freeFileName } from "../fileNames";
import { type Footnote, firstLineOf, NO_MARKS, readBlocks, theirChangesReading } from "../mindText";
import { createOutputFiles } from "../outputFiles";
import type { Stage13 } from "./setupExports";

export function setupOutputFiles(ctx: Stage13) {
  const {
    adapters,
    checkTargets,
    content,
    db,
    documents,
    events,
    exportDependenciesOf,
    folderOfNote,
    handedFiles,
    late,
    liveDocument,
    minds,
    newNoteStyle,
    now,
    recordOwnFile,
    settings,
  } = ctx;
  // New files: in the Output location, or inside a Linked folder the User allowed.
  const outputs = createOutputFiles({
    db,
    events,
    now,
    settings,
    get suggested() {
      return join(adapters.paths.documents, "IncarnaMind");
    },
    linkedFolders: () => documents.linkedFolders.list(),
    recordOwnFile,
    log: adapters.log ?? silentLogger,
  });
  const exportLedger = createExportLedger({ outputs, folderOf: folderOfNote });
  /** A Note as read_mind gives it to an agent, optionally with top-level Block line ranges (#4854). */
  const renderAgentMarkdown = (
    mindId: string,
    footnote: (attributes: Record<string, unknown>) => Footnote,
    {
      withRanges = false,
      whole = false,
      appliedRequests,
    }: { withRanges?: boolean; whole?: boolean; appliedRequests?: ReadonlySet<string> } = {},
  ) => {
    const mind = checkTargets.mind(mindId) ?? minds.get(mindId);
    const { language } = settings.get();
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const wallWriting = agentWallWritingFor(mind.id, ctx, documents.names(), t);
    // Someone's changes from a Word file read as changes, as the assistant reads them (#734).
    const { blocks, title } = checkTargets.peek(mind.id, (stored) => {
      const copy = copyWithApplied(stored, appliedRequests);
      const fragment = copy ? copy.getXmlFragment(MIND_CONTENT_FIELD) : stored;
      // A Note's first tab starts at its first Block (#3414): the heading after it opens it.
      const [start, next] = fragment.toArray();
      const first =
        start instanceof Y.XmlElement && start.nodeName === NOTE_TAB_NODE ? next : start;
      const isTitled = first instanceof Y.XmlElement && first.nodeName === "heading";
      const resolvedTitle = isTitled
        ? ""
        : mind.title ||
          (mind.autoTitle !== "" && (wallWriting || !whole)
            ? firstLineOf(fragment, {
                ...(!whole && { forAi: true }),
                ...(wallWriting && {
                  figureText: (element) => gatedFigureText(element, wallWriting, true),
                  withheldDocumentChip: (element) =>
                    withheldChipText(element, wallWriting.gate, wallWriting),
                }),
              })
            : mind.autoTitle);
      const read = readBlocks(fragment, {
        includeQuestions: true,
        ...(!whole && {
          leftOutText: (several) => t(several ? "agents.mind.leftOutMany" : "agents.mind.leftOut"),
        }),
        footnote,
        comparisonText: t,
        ...(wallWriting && {
          withheldFootnote: (element) => withheldFootnoteText(element, wallWriting),
          withheldDocumentChip: (element) =>
            withheldChipText(element, wallWriting.gate, wallWriting),
          withheldAnalysisTable: (table) =>
            withheldAnalysisTableText(table, wallWriting.gate, wallWriting),
          comparisonRowName: (id) => withheldComparisonRowName(id, wallWriting.gate, wallWriting),
        }),
        trimBeforeCitation: true,
        ...(withRanges && { blockIds: true }),
        ...(fragment.doc && wordFileOf(fragment.doc)
          ? { review: theirChangesReading(fragment.doc) }
          : {}),
      });
      const blocks = wallWriting
        ? withholdWalledTextFigures(read, wallWriting, true, fragment.doc, fragment)
        : read;
      copy?.destroy();
      return { blocks, title: resolvedTitle };
    });
    const parts = withTabFences(blocks, (n) => translate(language, "noteTabs.defaultTitle", { n }));
    const inTab = title !== "" && blocks[0]?.kind === "tab";
    if (inTab) {
      const text = { kind: "text", text: title, marks: NO_MARKS } as const;
      parts.splice(1, 0, { kind: "heading", level: 1, content: [text] });
    }
    return renderMarkdown(inTab ? "" : title, parts, exportLabels(language), {
      agent: true,
      ...(withRanges && { blockRanges: true }),
    });
  };
  const agentMarkdown = (
    mindId: string,
    footnote: (attributes: Record<string, unknown>) => Footnote,
    appliedRequests?: ReadonlySet<string>,
  ): string => renderAgentMarkdown(mindId, footnote, { appliedRequests }).text;
  const agentMarkdownCopy = (
    mindId: string,
    footnote: (attributes: Record<string, unknown>) => Footnote,
  ) => {
    const rendered = renderAgentMarkdown(mindId, footnote, { withRanges: true });
    return {
      text: rendered.text,
      blockRanges: rendered.blockRanges ?? new Map(),
      headings: rendered.headings ?? [],
    };
  };
  const agentWordFiles = createAgentWordFiles({
    mind: (mindId) => minds.get(mindId),
    noteState: (mindId) =>
      content.read(mindId, (blocks) => (blocks.doc ? Y.encodeStateAsUpdate(blocks.doc) : null)),
    wordPackage: (mindId) => late.wordImports.packageOf(mindId),
    given: (mindId) =>
      renderAgentMarkdown(
        mindId,
        (attributes) => ({
          source: typeof attributes.documentName === "string" ? attributes.documentName : "",
          unverified: false,
        }),
        { whole: true },
      ).text,
    wordOf: async (notes, mindId, options, at) => {
      const named = new Set<string>();
      const dependencies = exportDependenciesOf(notes);
      let keepMarks = () => {};
      const exported = await createExports({
        ...dependencies,
        // An agent reads this file, and is never given the User's name.
        userName: () => null,
        wordCitationTracker: (id, reserved) => {
          const tracker = dependencies.wordCitationTracker?.(id, reserved);
          if (!tracker) return null;
          return {
            ...tracker,
            commit: () => {
              keepMarks = tracker.commit;
            },
          };
        },
        now: () => at,
      }).export(mindId, options, false, named);
      return { exported, named: [...named], keepMarks };
    },
    isDocument: (documentId) => liveDocument(documentId) !== undefined,
    wordChoices: () => optionsFor("docx", settings.get().user.exportOptions),
    startSettings: (mindSettings, folderId) => {
      const style = folderId === null ? null : late.library.citationStyle(folderId);
      if (style !== null) setCitationStyle(mindSettings, style);
      const writing = newNoteStyle();
      if (writing !== null) writeMindStyle(mindSettings, writing);
    },
    outputs,
    say: (key, params) => translate(settings.get().language, key, params),
    newId: () => crypto.randomUUID(),
    log: adapters.log ?? silentLogger,
  });
  /** A file or the folder of an export IncarnaMind saved, still where it saved it; refused in plain words once moved or deleted. */
  const stillSaved = async (path: string): Promise<void> => {
    try {
      const there = await stat(path);
      if (there.isFile() || there.isDirectory()) return;
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          "code" in error &&
          ["ENOENT", "ENOTDIR"].includes(String(error.code))
        )
      )
        throw error;
    }
    throw new NotFoundError({ key: "error.files.savedGone" });
  };
  /**
   * Where a handed-over file came from, for a request about its check: its path, or the Note or
   * text `save_as_word` wrote it from, with the Folder a save must name to reach the same item, and
   * whether the agent wrote that Note, as `pairingWrote` decides it (./agents/access).
   */
  const wordFileFrom = (file: StoredHandedFile): HandedFileAsked["from"] => {
    const item = wordItemOf(file.path);
    const folderId = file.folderId ?? NOT_IN_A_FOLDER_ID;
    if (item === null) return { kind: "path", path: file.path };
    if (item.kind === "text") return { kind: "text", folderId };
    const note = minds.list().find((mind) => mind.id === item.mindId);
    if (!note) {
      // Saved under a title the agent's own text has there, the fix would be that file's next version.
      const taken = handedFiles
        .list()
        .filter((each) => each.pairingId === file.pairingId)
        .flatMap((each) => textTitleOf(each.path, file.folderId) ?? []);
      return {
        kind: "deletedNote",
        folderId,
        title: numberedName(file.title, taken) ?? file.title,
      };
    }
    const writer = content.read(item.mindId, (blocks) =>
      blocks.doc ? noteWriterOf(blocks.doc) : null,
    );
    const own =
      writer?.pairingId === file.pairingId &&
      (writer.mindId === undefined
        ? minds.duplicatedFrom(item.mindId) === null
        : writer.mindId === item.mindId);
    return {
      kind: "note",
      mindId: item.mindId,
      own,
      // A plain save keeps a Note's file in the Note's own Folder.
      folderId: note.folderId === file.folderId ? null : folderId,
    };
  };
  /**
   * The files an export writes beside its own, in the folder it went to (#1937): a Markdown
   * export's pictures. The User let that folder take the export, so it takes these too.
   */
  const saveExportFiles = async (
    files: readonly ExportFile[] | undefined,
    folder: string,
    from: string | null,
    /** The names the User allowed, in the order the pictures to write were listed (#2514). */
    approvedNames?: readonly string[],
  ): Promise<void> => {
    let next = 0;
    for (const file of files ?? []) {
      // A picture named after its content: the file there already holds these bytes, so it is
      // linked, not copied again as "picture-… 2.png" (#1937).
      if (await outputs.holds(folder, file.name, file.data)) continue;
      const name = approvedNames?.[next];
      if (approvedNames) {
        // A picture changed since the card, or the list did: nothing is written under a new name.
        if (name === undefined || name !== (await freeFileName(folder, file.name)))
          throw new ExportChangedError();
        next++;
      }
      await outputs.save({
        name: name ?? file.name,
        data: file.data,
        ownFile: "export",
        fromFolder: folderOfNote(from),
        folder,
        approved: true,
        exact: approvedNames !== undefined,
      });
    }
    if (approvedNames && next !== approvedNames.length) throw new ExportChangedError();
  };
  const agentWithheldFigure = (mindId: string) =>
    agentWithheldFigureFor(mindId, ctx, documents.names(), (k, p) =>
      translate(settings.get().language, k, p),
    );
  return {
    agentMarkdown,
    agentMarkdownCopy,
    agentWithheldFigure,
    agentWordFiles,
    exportLedger,
    outputs,
    saveExportFiles,
    stillSaved,
    wordFileFrom,
  };
}

export type Stage14 = Stage13 & ReturnType<typeof setupOutputFiles>;
