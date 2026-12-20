import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isCitationStyleId, withRecentStyle } from "../../shared/citationStyles";
import {
  chosenExportMarks,
  exportMarksOf,
  isExportMarksChoice,
  isMarkedFormat,
  writeExportMarks,
} from "../../shared/exportMarks";
import { setCitationStyle } from "../../shared/mindCitationStyle";
import { isMindStyle, mindStyleOf, writeMindStyle } from "../../shared/mindStyle";
import { InvalidInputError } from "../errors";
import { systemRegion } from "../language";
import { readMindPageSetup } from "../pageSetup";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiMindStyle(
  ctx: Stage36,
): Pick<
  Core,
  | "formatCitations"
  | "getMindCitationStyle"
  | "setMindCitationStyle"
  | "listCitationStyles"
  | "openCitationStyleLicences"
  | "getMindStyle"
  | "getExportMarks"
  | "setExportMarks"
  | "getPageSetup"
  | "setMindStyle"
  | "getOutputSettings"
  | "setOutputLocation"
  | "setLinkedFolderWriting"
  | "listFileWriteRequests"
  | "respondToFileWrite"
> {
  const {
    adapters,
    citationStyles,
    content,
    library,
    mindCitationStyle,
    minds,
    outputs,
    settings,
    settingsChanged,
    wordImports,
    writableMind,
  } = ctx;
  return {
    formatCitations: (request) => citationStyles.format(request),
    getMindCitationStyle: async (mindId) => mindCitationStyle(minds.get(mindId).id),
    setMindCitationStyle: async (mindId, style, options) => {
      const notAStyle = (value: unknown) =>
        value !== null && value !== undefined && !isCitationStyleId(value);
      if (style === undefined || notAStyle(style)) {
        throw new InvalidInputError(`"${String(style)}" isn't a citation style.`);
      }
      const folderDefault = options?.folderDefault;
      if (notAStyle(folderDefault)) {
        throw new InvalidInputError(`"${String(folderDefault)}" isn't a citation style.`);
      }
      const mind = writableMind(mindId);
      content.editSettings(mind.id, (mindSettings) => setCitationStyle(mindSettings, style));
      // Undo passes the Folder's style back; what it puts back isn't a style the User chose.
      if (style !== null && folderDefault === undefined) {
        const recent = withRecentStyle(settings.get().user.recentCitationStyles, style);
        settings.update({ user: { recentCitationStyles: recent } });
        settingsChanged();
      }
      // The style chosen is the one new Minds in its Folder start in, as a document app keeps
      // the last template used; Undo puts back the one before.
      const { folderId } = minds.get(mind.id);
      if (folderId !== null) {
        if (folderDefault !== undefined) library.setCitationStyle(folderId, folderDefault);
        else if (style !== null) library.setCitationStyle(folderId, style);
      }
      return mindCitationStyle(mind.id);
    },
    listCitationStyles: async () => citationStyles.list(),
    openCitationStyleLicences: async () => {
      if (!adapters.shell)
        throw new Error("This copy of IncarnaMind can't open files in other apps.");
      // The notice is compressed in the pack, so it is written out, into a folder of its own.
      const folder = await mkdtemp(join(adapters.paths.tempDir ?? tmpdir(), "incarnamind-"));
      const path = join(folder, "IncarnaMind citation styles.txt");
      await writeFile(path, citationStyles.notice());
      await adapters.shell.openPath(path);
    },
    getMindStyle: async (mindId) => content.readSettings(minds.get(mindId).id, mindStyleOf),
    getExportMarks: async (mindId, format) => {
      if (!isMarkedFormat(format)) throw new InvalidInputError({ key: "error.exportMarks.format" });
      return content.readSettings(minds.get(mindId).id, (settings) =>
        exportMarksOf(settings, format),
      );
    },
    setExportMarks: async (mindId, marks) => {
      if (!isExportMarksChoice(marks)) {
        throw new InvalidInputError({ key: "error.exportMarks.invalid" });
      }
      const mind = writableMind(mindId);
      content.editSettings(mind.id, (mindSettings) => writeExportMarks(mindSettings, marks));
      return content.readSettings(
        mind.id,
        (settings) => chosenExportMarks(settings) ?? { watermark: "none" },
      );
    },
    getPageSetup: async (mindId) => {
      const mind = minds.get(mindId);
      const region = systemRegion(adapters.systemRegion?.(), adapters.systemLanguages());
      const readPackage =
        wordImports.originalOf(mind.id) === null ? null : () => wordImports.packageOf(mind.id);
      return readMindPageSetup(region, readPackage);
    },
    setMindStyle: async (mindId, style) => {
      if (!isMindStyle(style)) throw new InvalidInputError({ key: "error.mindStyle.invalid" });
      const mind = writableMind(mindId);
      content.editSettings(mind.id, (mindSettings) => writeMindStyle(mindSettings, style));
      return content.readSettings(mind.id, mindStyleOf);
    },
    getOutputSettings: async () => outputs.settings(),
    setOutputLocation: (path) => outputs.setLocation(path),
    setLinkedFolderWriting: async (linkedFolderId, allowed) =>
      outputs.setLinkedFolderWriting(linkedFolderId, allowed),
    listFileWriteRequests: async () => outputs.requests(),
    respondToFileWrite: (requestId, accept) => outputs.respond(requestId, accept),
  };
}
