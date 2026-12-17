import { describe, expect, test } from "vitest";
import {
  createChannelTextRecognizer,
  type TextRecognizerRequest,
  type TextRecognizerResponse,
} from "../../src/core/documents/scan/channel";
import {
  createChannelEmbedder,
  type EmbedderRequest,
  type EmbedderResponse,
} from "../../src/core/embedding/channel";
import {
  type CrossEncoderRequest,
  type CrossEncoderResponse,
  createChannelCrossEncoder,
} from "../../src/core/reranking/channel";

type Request = EmbedderRequest | CrossEncoderRequest | TextRecognizerRequest;
type Response = EmbedderResponse & CrossEncoderResponse & TextRecognizerResponse;

function setup(kind: "embedding" | "reranking" | "scan") {
  const processes: {
    requests: Request[];
    stopped: boolean;
    answer(response: Response): void;
    exit(code: number): void;
  }[] = [];
  const start = () => {
    let answer: (response: Response) => void = () => {};
    let exit: (code: number | null) => void = () => {};
    const process = {
      requests: [] as Request[],
      stopped: false,
      answer: (response: Response) => answer(response),
      exit: (code: number) => exit(code),
    };
    processes.push(process);
    return {
      send: (request: Request) => {
        process.requests.push(request);
      },
      onResponse: (listener: (response: Response) => void) => {
        answer = listener;
      },
      onExit: (listener: (code: number | null) => void) => {
        exit = listener;
      },
      stop: () => {
        process.stopped = true;
      },
    };
  };
  const files =
    kind === "embedding"
      ? { model: "m", tokenizer: "t", tokenizerConfig: "c", maxTokens: 512 }
      : kind === "reranking"
        ? { model: "m", tokenizer: "t", tokenizerConfig: "c", maxTokens: 512 }
        : { detector: "d", recognizer: "r" };
  const changed = { ...files, model: "other", detector: "other" };
  const embedder = kind === "embedding" ? createChannelEmbedder(start) : null;
  const reranker = kind === "reranking" ? createChannelCrossEncoder(start) : null;
  const scan = kind === "scan" ? createChannelTextRecognizer(start) : null;
  const load = async (other = false) => {
    const selected = other ? changed : files;
    if (embedder && "tokenizer" in selected) await embedder.load(selected);
    if (reranker && "tokenizer" in selected) await reranker.load(selected);
    if (scan && "detector" in selected) await scan.load(selected);
  };
  const act = () => {
    if (embedder) return embedder.embed("a");
    if (reranker) return reranker.score("a", ["b"]);
    if (scan) return scan.read({ width: 1, height: 1, pixels: new Uint8Array(1) }, 1);
    throw new Error("No model");
  };
  const close = () => {
    embedder?.close();
    reranker?.close();
    scan?.close();
  };
  const loaded = (processIndex = 0, requestIndex = 0) => {
    const process = processes[processIndex];
    const request = process?.requests[requestIndex];
    if (!process || !request) throw new Error("No request");
    process.answer({ id: request.id, device: { device: "cpu" } });
  };
  const result = (processIndex: number, requestIndex: number) => {
    const process = processes[processIndex];
    const request = process?.requests[requestIndex];
    if (!process || !request) throw new Error("No request");
    process.answer({ id: request.id, vector: new Float32Array([1]), scores: [1], lines: [] });
  };
  return { processes, load, act, close, loaded, result };
}

describe.each(["embedding", "reranking", "scan"] as const)("%s channel lifecycle", (kind) => {
  test("a crash during load rejects it", async () => {
    const model = setup(kind);
    const rejected = expect(model.load()).rejects.toThrow("process stopped");
    model.processes[0]?.exit(137);
    await rejected;
  });

  test("a crash rejects both outstanding requests", async () => {
    const model = setup(kind);
    const loading = model.load();
    model.loaded();
    await loading;
    const first = expect(model.act()).rejects.toThrow("process stopped");
    const second = expect(model.act()).rejects.toThrow("process stopped");
    model.processes[0]?.exit(137);
    await Promise.all([first, second]);
  });

  test("closing a load rejects it, and a later load starts a new process", async () => {
    const model = setup(kind);
    const first = expect(model.load()).rejects.toThrow("model was stopped");
    model.close();
    const second = model.load();
    expect(model.processes).toHaveLength(2);
    model.loaded(1);
    await Promise.all([first, second]);
    model.close();
  });

  test("an old exit and late answer do not settle a new process's request", async () => {
    const model = setup(kind);
    const first = expect(model.load()).rejects.toThrow("model was stopped");
    model.close();
    const next = model.load();
    model.loaded(0);
    model.processes[0]?.exit(137);
    let done = false;
    void next.then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    model.loaded(1);
    await Promise.all([first, next]);
    model.close();
  });

  test("two loads of the same files share one request", async () => {
    const model = setup(kind);
    const first = model.load();
    const second = model.load();
    expect(model.processes[0]?.requests).toHaveLength(1);
    model.loaded();
    await Promise.all([first, second]);
    await model.load();
    expect(model.processes[0]?.requests).toHaveLength(1);
    model.close();
  });

  test("other files get their own load while a load is running", async () => {
    const model = setup(kind);
    const first = model.load();
    const second = model.load(true);
    expect(model.processes[0]?.requests).toHaveLength(2);
    model.loaded(0, 0);
    model.loaded(0, 1);
    await Promise.all([first, second]);
    await model.load(true);
    expect(model.processes[0]?.requests).toHaveLength(2);
    model.close();
  });

  test("a failed load can be followed by a successful one", async () => {
    const model = setup(kind);
    const first = expect(model.load()).rejects.toThrow("failed to load");
    const request = model.processes[0]?.requests[0];
    if (!request) throw new Error("No request");
    model.processes[0]?.answer({ id: request.id, error: "failed to load" });
    await first;
    const second = model.load();
    model.loaded(0, 1);
    await second;
    expect(model.processes[0]?.requests).toHaveLength(2);
    model.close();
  });

  test("closing a request rejects it and ignores its later answer", async () => {
    const model = setup(kind);
    const loading = model.load();
    model.loaded();
    await loading;
    const first = expect(model.act()).rejects.toThrow("model was stopped");
    model.close();
    model.result(0, 1);
    await first;
    expect(model.processes[0]?.stopped).toBe(true);
  });
});
