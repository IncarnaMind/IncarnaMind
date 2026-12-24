import type { MindExport, NotesExportTold } from "../api";
import { unnamedSourcesOf } from "../checkRecord/withheldLabel";

type NoteFile = Pick<MindExport, "word"> & {
  commentsTell: MindExport["commentsTell"] | undefined;
  unnamedDocuments: MindExport["unnamedDocuments"] | undefined;
};

/** Sums what the files of one export say and tell, a Document or a figure in several of them once. */
export function createNotesTold() {
  let told = false;
  const names = new Set<string>();
  const unnamed = new Map<string, string>();
  const figures = new Set<string>();
  const files: string[][] = [];
  return {
    /** `place`: the folders the file is in, from the outermost, then its name. */
    add({ commentsTell, unnamedDocuments, word }: NoteFile, place: string[]): void {
      if (commentsTell) told = true;
      for (const name of commentsTell?.names ?? []) names.add(name);
      for (const [id, folder] of unnamedDocuments ?? []) unnamed.set(id, folder);
      if (!word?.leftFigures) return;
      for (const figure of word.leftFigures.figures) figures.add(figure);
      files.push(place);
    },
    result: (): NotesExportTold => ({
      ...(told && { tells: { names: [...names] } }),
      ...unnamedSourcesOf({ walled: unnamed }),
      ...(files.length > 0 && { leftFigures: { figures: [...figures], files } }),
    }),
  };
}
