import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { Embedder, Transcriber } from "../../src/core";
import { BUILT_IN_EMBEDDING_MODEL, createEmbeddingModel } from "../../src/core/embedding";
import {
  createTranscriptionModel,
  QWEN3_ASR_0_6B,
  SILERO_VAD,
  STREAMING_ZIPFORMER_ZH_EN,
} from "../../src/core/transcription/model";
import { createTempDataFolder } from "../helpers/core";
import { startModelServer, waitForPartialFile } from "../helpers/embedding";
import { recordingLog } from "../helpers/log";

const disk = vi.hoisted(() => ({ full: false }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    mkdir: (...args: Parameters<typeof fs.mkdir>) =>
      disk.full
        ? Promise.reject(Object.assign(new Error("no space left"), { code: "ENOSPC" }))
        : fs.mkdir(...args),
  };
});

const embedder: Embedder = {
  load: async () => {},
  embed: async () => new Float32Array(),
  close() {},
};
const transcriber: Transcriber = {
  load: async () => {},
  words() {},
  push() {},
  finish: async () => {},
  drop() {},
  dropCloud: async () => {},
  open() {},
  listen() {},
  close() {},
};
const empty = { baseUrl: "http://127.0.0.1:9/", files: [] };

describe.each(["embedding", "speech"] as const)("%s downloads", (kind) => {
  async function fixture() {
    const dataDir = await createTempDataFolder();
    const server = await startModelServer({ "model.bin": 100_000 });
    const events: { state: string; downloadedBytes: number; totalBytes: number }[] = [];
    const folder = join(
      dataDir,
      "models",
      kind === "speech" ? QWEN3_ASR_0_6B.folder : BUILT_IN_EMBEDDING_MODEL.folder,
    );
    const create = () =>
      kind === "speech"
        ? createTranscriptionModel({
            dataDir,
            transcriber,
            source: { model: server.source, vad: empty },
            speed: () => ({}),
            emitStatus: (s) => events.push(s),
            log: recordingLog().log,
          })
        : createEmbeddingModel({
            dataDir,
            embedder,
            definition: BUILT_IN_EMBEDDING_MODEL,
            reportError() {},
            source: server.source,
            emitStatus: (s) => events.push(s),
          });
    return { server, dataDir, folder, events, create };
  }

  test("a previously verified model is ready without another download", async () => {
    const { server, folder, create } = await fixture();
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "model.bin"), server.contents.get("model.bin") as Uint8Array);
    await writeFile(join(folder, "verified.json"), JSON.stringify({ files: server.source.files }));
    const model = create();
    expect(model.status()).toMatchObject({
      state: "ready",
      downloadedBytes: 100_000,
      totalBytes: 100_000,
    });
    model.ensure();
    expect(await model.load()).toBe(true);
    expect(server.requests).toHaveLength(0);
    model.close();
  });

  test("two callers start one download and see its progress", async () => {
    const { server, events, create } = await fixture();
    server.behave("model.bin", { held: true, chunkDelayMs: 80 });
    const model = create();
    model.ensure();
    model.ensure();
    await vi.waitFor(() => expect(server.requests).toHaveLength(1));
    expect(events[0]).toMatchObject({
      state: "downloading",
      downloadedBytes: 0,
      totalBytes: 100_000,
    });
    server.release();
    await vi.waitFor(() =>
      expect(
        events.some((event) => event.downloadedBytes > 0 && event.downloadedBytes < 100_000),
      ).toBe(true),
    );
    await vi.waitFor(() => expect(model.status().state).toBe("ready"));
    expect(events.at(-1)).toMatchObject({
      state: "ready",
      downloadedBytes: 100_000,
      totalBytes: 100_000,
    });
    expect(server.requests).toHaveLength(1);
    model.close();
  });

  test("a bad checksum is reported, discarded, and a retry succeeds", async () => {
    const { server, folder, create } = await fixture();
    server.behave("model.bin", { corrupt: true });
    const model = create();
    model.ensure();
    await vi.waitFor(() => expect(model.status().state).toBe("failed"));
    expect(model.status().error?.kind).toBe("integrity");
    await expect(stat(join(folder, "model.bin"))).rejects.toMatchObject({ code: "ENOENT" });
    server.behave("model.bin", {});
    model.retry();
    await vi.waitFor(() => expect(model.status().state).toBe("ready"));
    expect(new Uint8Array(await readFile(join(folder, "model.bin")))).toEqual(
      server.contents.get("model.bin"),
    );
    model.close();
  });

  test("a stopped download keeps its bytes and resumes on retry", async () => {
    const { server, folder, create } = await fixture();
    server.behave("model.bin", { stallAfter: 40_000 });
    const model = create();
    model.ensure();
    const partial = join(folder, "model.bin.partial");
    await waitForPartialFile(partial);
    server.release();
    await vi.waitFor(() => expect(model.status().state).toBe("failed"));
    expect(model.status().error?.kind).toBe("network");
    const kept = (await stat(partial)).size;
    expect(kept).toBeGreaterThan(0);
    server.behave("model.bin", {});
    model.retry();
    await vi.waitFor(() => expect(model.status().state).toBe("ready"));
    expect(server.requests.map((request) => request.range)).toEqual([null, `bytes=${kept}-`]);
    model.close();
  });

  test("closing during a download stops it, and the next start resumes it", async () => {
    const { server, folder, create } = await fixture();
    server.behave("model.bin", { chunkDelayMs: 80 });
    const first = create();
    first.ensure();
    await waitForPartialFile(join(folder, "model.bin.partial"));
    first.close();
    await vi.waitFor(() => expect(server.requests[0]?.closed).toBe(true));
    const kept = (await stat(join(folder, "model.bin.partial"))).size;
    server.behave("model.bin", {});
    const second = create();
    second.ensure();
    await vi.waitFor(() => expect(second.status().state).toBe("ready"));
    expect(server.requests.at(-1)?.range).toBe(`bytes=${kept}-`);
    second.close();
  });

  test("no network gives a network problem and retry works when it returns", async () => {
    const { server, create } = await fixture();
    server.behave("model.bin", { cutAfter: 0 });
    const model = create();
    model.ensure();
    await vi.waitFor(() => expect(model.status().state).toBe("failed"));
    expect(model.status().error?.kind).toBe("network");
    server.behave("model.bin", {});
    model.retry();
    await vi.waitFor(() => expect(model.status().state).toBe("ready"));
    model.close();
  });

  test("an unreachable server gives a network problem", async () => {
    const { server, create } = await fixture();
    const model = create();
    await server.close();
    model.ensure();
    await vi.waitFor(() => expect(model.status().state).toBe("failed"));
    expect(model.status().error?.kind).toBe("network");
    model.close();
  });

  test("a full disk gives a storage problem and retry works after space is freed", async () => {
    const { create } = await fixture();
    const model = create();
    disk.full = true;
    try {
      model.ensure();
      await vi.waitFor(() => expect(model.status().state).toBe("failed"));
      expect(model.status().error).toMatchObject({
        kind: "storage",
        message: expect.stringContaining("no space left"),
      });
    } finally {
      disk.full = false;
    }
    model.retry();
    await vi.waitFor(() => expect(model.status().state).toBe("ready"));
    model.close();
  });

  test("a listener that fails does not stop the other ready listeners", async () => {
    const { create } = await fixture();
    const model = create();
    const next = vi.fn();
    model.onReady(() => {
      throw new Error("listener failed");
    });
    model.onReady(next);
    model.ensure();
    await vi.waitFor(() => expect(next).toHaveBeenCalledOnce());
    expect(model.status().state).toBe("ready");
    model.close();
  });
});

test("a speech model already saved with voice detection and live files needs no download", async () => {
  const dataDir = await createTempDataFolder();
  const modelServer = await startModelServer({ "decoder.onnx": 1000 });
  const vadServer = await startModelServer({ "vad.onnx": 100 });
  const liveServer = await startModelServer({ "encoder.onnx": 300 });
  for (const [folder, server] of [
    [QWEN3_ASR_0_6B.folder, modelServer],
    [SILERO_VAD.folder, vadServer],
    [STREAMING_ZIPFORMER_ZH_EN.folder, liveServer],
  ] as const) {
    const directory = join(dataDir, "models", folder);
    await mkdir(directory, { recursive: true });
    for (const [name, content] of server.contents) await writeFile(join(directory, name), content);
    await writeFile(
      join(directory, "verified.json"),
      JSON.stringify({ files: server.source.files }),
    );
  }
  const model = createTranscriptionModel({
    dataDir,
    transcriber,
    source: { model: modelServer.source, vad: vadServer.source, live: liveServer.source },
    speed: () => ({}),
    emitStatus() {},
    log: recordingLog().log,
  });
  expect(model.status()).toMatchObject({ state: "ready", downloadedBytes: 1400, totalBytes: 1400 });
  model.ensure();
  expect(await model.load()).toBe(true);
  expect([modelServer.requests, vadServer.requests, liveServer.requests]).toEqual([[], [], []]);
  model.close();
});

test("speech and voice detection requests share an in-progress voice detector download", async () => {
  const dataDir = await createTempDataFolder();
  const vad = await startModelServer({ "vad.onnx": 100_000 });
  vad.behave("vad.onnx", { held: true });
  const model = createTranscriptionModel({
    dataDir,
    transcriber,
    source: { model: empty, vad: vad.source },
    speed: () => ({}),
    emitStatus() {},
    log: recordingLog().log,
  });
  const first = model.vadFile();
  await vi.waitFor(() => expect(vad.requests).toHaveLength(1));
  model.ensure();
  await new Promise((resolve) => setTimeout(resolve, 500));
  try {
    expect(vad.requests).toHaveLength(1);
  } finally {
    vad.release();
  }
  await first;
  await vi.waitFor(() => expect(model.status().state).toBe("ready"));
  model.close();
});
