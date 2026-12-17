import { describe, expect, test, vi } from "vitest";
import type { Embedder, Transcriber } from "../../src/core";
import { ChannelClosedError } from "../../src/core/channelRequests";
import { BUILT_IN_EMBEDDING_MODEL, createEmbeddingModel } from "../../src/core/embedding";
import { createTranscriptionModel } from "../../src/core/transcription/model";
import { createTempDataFolder } from "../helpers/core";
import { recordingLog } from "../helpers/log";

const emptySource = { baseUrl: "https://example.invalid/", files: [] };

function modelOf(kind: "embedding" | "speech", dataDir: string, load: () => Promise<void>) {
  return kind === "embedding"
    ? createEmbeddingModel({
        dataDir,
        definition: BUILT_IN_EMBEDDING_MODEL,
        source: emptySource,
        embedder: { load, embed: async () => new Float32Array(), close() {} } satisfies Embedder,
        emitStatus() {},
      })
    : createTranscriptionModel({
        dataDir,
        source: { model: emptySource, vad: emptySource },
        transcriber: {
          load,
          words() {},
          push() {},
          finish: async () => {},
          drop() {},
          dropCloud: async () => {},
          open() {},
          listen() {},
          close() {},
        } satisfies Transcriber,
        speed: () => ({}),
        emitStatus() {},
        log: recordingLog().log,
      });
}

describe.each(["embedding", "speech"] as const)("%s model loading", (kind) => {
  test("two callers share one running load", async () => {
    const dataDir = await createTempDataFolder();
    let release: () => void = () => {};
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const load = vi.fn(() => wait);
    const model = modelOf(kind, dataDir, load);
    const first = model.load();
    const second = model.load();
    expect(load).toHaveBeenCalledTimes(1);
    release();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    model.close();
  });

  test("a stopped runner does not turn a ready model into a failed download", async () => {
    const dataDir = await createTempDataFolder();
    const model = modelOf(kind, dataDir, async () => {
      throw new ChannelClosedError("Stopped");
    });
    expect(await model.load()).toBe(false);
    expect(model.status().state).toBe("ready");
    model.close();
  });

  test("a load failure waits for an explicit retry before starting again", async () => {
    const dataDir = await createTempDataFolder();
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("cannot start"))
      .mockResolvedValue(undefined);
    const model = modelOf(kind, dataDir, load);
    expect(await model.load()).toBe(false);
    expect(model.status().error).toMatchObject({ kind: "load", message: "cannot start" });
    model.ensure();
    expect(model.status().state).toBe("failed");
    expect(load).toHaveBeenCalledTimes(1);
    model.retry();
    await vi.waitFor(() => expect(model.status().state).toBe("ready"));
    expect(await model.load()).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
    model.close();
  });
});
