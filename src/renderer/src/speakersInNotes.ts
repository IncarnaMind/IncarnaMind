import { create } from "zustand";
import type { CoreApi, Document } from "../../core/api";
import { core } from "./core";

/** The Transcripts whose notes couldn't take the names their Speakers have now (#5036). */
export const useNotesUnnamed = create<Readonly<Record<string, true>>>()(() => ({}));

export async function saveSpeakers(
  input: Parameters<CoreApi["setTranscriptSpeakers"]>[0],
): Promise<Document> {
  const { notesUnnamed, ...document } = await core.setTranscriptSpeakers(input);
  const { [document.id]: _was, ...others } = useNotesUnnamed.getState();
  useNotesUnnamed.setState(notesUnnamed ? { ...others, [document.id]: true } : others, true);
  return document;
}
