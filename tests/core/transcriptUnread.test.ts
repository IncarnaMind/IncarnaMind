/** A stopped call's Transcript left unfinished, its file held by another program at the next start (#5195). */
import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createTempDataFolder } from "../helpers/core";
import {
  meetingNow,
  savedCues,
  stoppedMeeting,
  transcribingCore,
  until,
} from "../helpers/transcription";

const SECOND = 1000;
const held = vi.hoisted(() => ({ name: null as string | null, asked: 0 }));

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const readFileSync = (...args: Parameters<typeof real.readFileSync>) => {
    if (held.name !== null && String(args[0]).endsWith(held.name)) {
      held.asked++;
      throw Object.assign(new Error(`EBUSY: ${String(args[0])}`), { code: "EBUSY" });
    }
    return real.readFileSync(...args);
  };
  return { ...real, default: { ...real, readFileSync }, readFileSync };
});

// protects=a Transcript whose file can't be read at a start, with a stretch still to transcribe, is left as it is, and the next start that can read it finishes it with every line it had (#5195); fails_when=the stretch's lines are written over the file, and the call's earlier lines are gone
test("a Transcript that can't be read at a start isn't written over, and is finished at the next", async () => {
  const dataDir = await createTempDataFolder();
  const first = await transcribingCore(dataDir);
  const { id } = await first.core.createMeeting();
  await first.core.startMeeting({ meetingId: id });
  first.record(9 * SECOND);
  await until(first.core, id, (transcript) => transcript.lines >= 4);
  await stoppedMeeting(first.core, dataDir, id);
  const lines = await savedCues(first.core, id);
  first.core.close();
  const file = join(dataDir, "Transcripts", `${id}.vtt`);
  const record = join(dataDir, "Transcripts", `${id}.json`);
  const before = fs.readFileSync(file, "utf8");
  fs.writeFileSync(
    record,
    JSON.stringify({
      ...JSON.parse(fs.readFileSync(record, "utf8")),
      savedPath: null,
      doneMs: 7 * SECOND,
      pending: [{ fromMs: 7 * SECOND, toMs: 9 * SECOND }],
    }),
  );

  held.name = `${id}.vtt`;
  const second = await transcribingCore(dataDir);
  await vi.waitFor(() => expect(held.asked).toBeGreaterThan(0));
  expect((await meetingNow(second.core, id)).transcript?.state).not.toBe("finishing");
  second.core.close();
  held.name = null;
  expect(fs.readFileSync(file, "utf8")).toBe(before);

  const third = await transcribingCore(dataDir);
  await vi.waitFor(async () =>
    expect((await meetingNow(third.core, id)).transcript?.savedPath).toBe(file),
  );
  expect(await savedCues(third.core, id)).toEqual(expect.arrayContaining(lines));
  third.core.close();
});
