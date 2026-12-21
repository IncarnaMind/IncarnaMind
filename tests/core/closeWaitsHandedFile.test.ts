/**
 * Closing the core while a handed-over file is still being read (#1741): reading has stopped, so
 * the hand-over ends with it instead of holding the close until its own time limit.
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { TextRecognizer } from "../../src/core";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { NO_MODEL_FILES } from "../helpers/core";
import { gate, handOver, started, structured } from "../helpers/handedFiles";
import { buildPdf } from "../helpers/pdf";

const picture = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

/** A recognizer whose pages wait at `held` once it is shut. */
function heldRecognizer() {
  const fake = createFakeTextRecognizer({});
  let held: ReturnType<typeof gate> | null = null;
  const recognizer: TextRecognizer = {
    load: (files) => fake.load(files),
    read: async (picture, page) => {
      if (held) {
        held.reached();
        await held.shut;
      }
      return fake.read(picture, page);
    },
    readFile: (file, page) => fake.readFile(file, page),
    close: () => fake.close(),
  };
  const hold = () => {
    held = gate();
    return held;
  };
  return {
    hold,
    adapters: { textRecognizer: recognizer, textRecognitionModelSource: NO_MODEL_FILES },
  };
}

const closesAtOnce = async (close: void | Promise<void>) => {
  const begun = performance.now();
  await close;
  expect(performance.now() - begun).toBeLessThan(3_000);
};

describe("core.close() while a handed-over file is being read", () => {
  // protects=quitting while a first hand-over waits for its file's scanned page closes at once; fails_when=the wait for the Document's text outlives the core and holds the close
  it("ends a first hand-over's wait for its text", async () => {
    const { hold, adapters } = heldRecognizer();
    const { core, writer, files } = await started([], { adapters });
    const agent = await connectLegacyAgent(writer.launch);
    const path = join(files, "Lease.pdf");
    await writeFile(
      path,
      buildPdf([{ lines: ["The lease runs for five years."] }, { scan: picture }]),
    );
    const page = hold();
    const handed = handOver(agent, { path }).catch(() => undefined);
    await page.at;
    await closesAtOnce(core.close());
    page.open();
    await handed;
  }, 60_000);

  // protects=quitting while the next version of a handed file is being read closes at once; fails_when=the hand-over polls for the new version until its 120-second limit
  it("ends a next version's wait to be read", async () => {
    const { hold, adapters } = heldRecognizer();
    const { core, writer, files } = await started([], { adapters });
    const agent = await connectLegacyAgent(writer.launch);
    const path = join(files, "Lease.pdf");
    await writeFile(path, buildPdf([{ lines: ["The lease runs for five years."] }]));
    expect(structured<{ version: number }>(await handOver(agent, { path })).version).toBe(1);
    await writeFile(path, buildPdf([{ scan: picture }]));
    const page = hold();
    const handed = handOver(agent, { path }).catch(() => undefined);
    await page.at;
    await closesAtOnce(core.close());
    page.open();
    await handed;
  }, 60_000);
});
