import { expect, test } from "vitest";
import type { AnswerDocuments } from "../../src/core/answers/citations";
import { modelTranscriptNames } from "../../src/core/answers/meetingFillSources";

test("a withheld Transcript label cannot name a Transcript outside the answer scope", () => {
  const transcript = { id: "transcript", name: "Meeting Transcript", contentHash: "hash" };
  const names = modelTranscriptNames(transcript.id, "Kept inside its Folder", () => [transcript]);
  const documents = { documentNamed: () => null } as unknown as AnswerDocuments;
  expect(names.scoped(documents).documentNamed?.("Kept inside its Folder")).toBeNull();
  const reachable = {
    documentNamed: (name: string) => (name === transcript.name ? transcript.id : null),
  } as unknown as AnswerDocuments;
  expect(names.scoped(reachable).documentNamed?.("Kept inside its Folder")).toBe(transcript.id);
  const different = { documentNamed: () => "another" } as unknown as AnswerDocuments;
  expect(names.scoped(different).documentNamed?.("Kept inside its Folder")).toBeNull();
});
