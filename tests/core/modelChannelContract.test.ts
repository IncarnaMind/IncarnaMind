import { describe, expect, test, vi } from "vitest";
import {
  createChannelTextRecognizer,
  serveTextRecognizer,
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
  const embedder = kind === "embedding" ? createChannelEmbedder(start) : null;
  const reranker = kind === "reranking" ? createChannelCrossEncoder(start) : null;
  const scan = kind === "scan" ? createChannelTextRecognizer(start) : null;
  const load = async (other = false) => {
    const files = {
      model: other ? "other" : "m",
      tokenizer: "t",
      tokenizerConfig: "c",
      maxTokens: 512,
    };
    if (embedder) await embedder.load(files);
    if (reranker) await reranker.load(files);
    if (scan) await scan.load({ detector: other ? "other" : "d", recognizer: "r" });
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
  const name = kind === "scan" ? "text recognition" : kind;
  const crashMessage = `The ${name} process stopped (exit code 137).`;
  const closedMessage = `The ${name} model was stopped.`;
  test("a crash during load rejects it", async () => {
    const model = setup(kind);
    const rejected = expect(model.load()).rejects.toMatchObject({ message: crashMessage });
    model.processes[0]?.exit(137);
    await rejected;
  });

  test("a crash rejects both outstanding requests", async () => {
    const model = setup(kind);
    const loading = model.load();
    model.loaded();
    await loading;
    const first = expect(model.act()).rejects.toMatchObject({ message: crashMessage });
    const second = expect(model.act()).rejects.toMatchObject({ message: crashMessage });
    model.processes[0]?.exit(137);
    await Promise.all([first, second]);
  });

  test("closing a load rejects it, and a later load starts a new process", async () => {
    const model = setup(kind);
    const first = expect(model.load()).rejects.toMatchObject({ message: closedMessage });
    model.close();
    expect(model.processes[0]?.stopped).toBe(kind === "scan");
    const second = model.load();
    expect(model.processes).toHaveLength(2);
    model.loaded(0);
    model.loaded(1);
    await Promise.all([first, second]);
    expect(model.processes[0]?.stopped).toBe(true);
    model.close();
  });

  test("an old exit and late answer do not settle a new process's request", async () => {
    const model = setup(kind);
    const first = expect(model.load()).rejects.toMatchObject({ message: closedMessage });
    model.close();
    const next = model.load();
    model.loaded(0);
    model.processes[0]?.exit(137);
    const state = await Promise.race([
      next.then(() => "ended"),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 50)),
    ]);
    expect(state).toBe("waiting");
    model.loaded(1);
    await Promise.all([first, next]);
    const action = model.act();
    model.result(1, 1);
    await action;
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
    const first = expect(model.act()).rejects.toMatchObject({ message: closedMessage });
    model.close();
    model.result(0, 1);
    await first;
    expect(model.processes[0]?.stopped).toBe(true);
  });
});

test("an embedding vector is copied before it is returned", async () => {
  const model = setup("embedding");
  const loading = model.load();
  model.loaded();
  await loading;
  const result = model.act();
  const process = model.processes[0];
  const request = process?.requests[1];
  if (!process || !request) throw new Error("No request");
  const vector = new Float32Array([1]);
  process.answer({ id: request.id, vector });
  const returned = await result;
  expect(returned).not.toBe(vector);
  vector[0] = 2;
  expect(returned).toEqual(new Float32Array([1]));
  model.close();
});

test("the scan server processes requests in their arrival order", async () => {
  const pages: number[] = [];
  const answers: TextRecognizerResponse[] = [];
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let send: (request: TextRecognizerRequest) => void = () => {};
  serveTextRecognizer(
    {
      load: async () => {},
      async read(_picture, page) {
        pages.push(page);
        if (page === 1) {
          started.resolve();
          await release.promise;
        }
        return [];
      },
      readFile: async () => ({ lines: [], width: 1, height: 1 }),
      close() {},
    },
    {
      onRequest(listener) {
        send = listener;
      },
      respond(answer) {
        answers.push(answer);
      },
    },
  );
  const picture = { width: 1, height: 1, pixels: new Uint8Array(1) };
  send({ id: 1, type: "load", files: { detector: "d", recognizer: "r" } });
  send({ id: 2, type: "read", picture, page: 1 });
  send({ id: 3, type: "read", picture, page: 2 });
  await started.promise;
  expect(pages).toEqual([1]);
  release.resolve();
  await vi.waitFor(() => expect(answers.map((answer) => answer.id)).toEqual([1, 2, 3]));
  expect(pages).toEqual([1, 2]);
});
