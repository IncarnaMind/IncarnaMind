import { expect, test } from "vitest";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  sha256,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";

const at = (seconds: number) => new Date(seconds * 1000).toISOString().slice(11, 23);
const vtt = (speakerOf: (line: number) => string) =>
  `WEBVTT\n\n${Array.from(
    { length: 60 },
    (_, line) =>
      `${at(line * 2)} --> ${at(line * 2 + 2)}\n<v ${speakerOf(line)}>Line ${line + 1} was said.`,
  ).join("\n\n")}\n`;

// protects=a Transcript tells which lines of an earlier version changed, and leaves out a version nearly all written anew, so no Document sent to the window carries a whole call's lines once per version (#5048); fails_when=every relabelled line of a long call goes with each status event
test("a version with most of its lines written anew isn't told line by line", async () => {
  const sources = await createSourceFolder();
  const core = startCore(await createTempDataFolder());
  const name = "Call.vtt";
  const first = vtt(() => "Them");
  try {
    const [document] = await addAndProcess(core, [await writeSourceFile(sources, name, first)]);
    if (!document) throw new Error("Nothing was added.");
    const rewrite = async (contents: string) => {
      await writeSourceFile(sources, name, contents);
      await core.reconcileDocuments();
      const [processed] = await waitForProcessing(core, [document.id]);
      expect(processed?.contentHash).toBe(sha256(contents));
      return processed?.transcript;
    };
    expect(await rewrite(vtt((line) => (line === 1 ? "Ana" : "Them")))).toEqual({
      recording: false,
      earlier: [{ contentHash: sha256(first), gone: [{ from: 2000, to: 4000, speaker: "Them" }] }],
    });
    expect(await rewrite(vtt(() => "Ana"))).toBeUndefined();
  } finally {
    core.close();
  }
});
