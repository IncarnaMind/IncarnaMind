import { ChannelClosedError, channelRequests } from "./channelRequests";

interface Answer {
  id: number;
  error?: string;
}

interface Channel<Command, Response extends Answer> {
  send(request: Command & { id: number }): void;
  onResponse(listener: (response: Response) => void): void;
  onExit(listener: (code: number | null) => void): void;
  stop(): void;
}

export function createModelChannel<
  Command,
  Response extends Answer,
  Files,
  Loaded,
  C extends Channel<Command, Response>,
>(options: {
  start(): C;
  stopped(code: number | null): string | Error;
  closed: string;
  loadCommand(files: Files): Command;
  readLoad(response: Response): Loaded;
}) {
  let channel: C | undefined;
  let loaded: { key: string; value: Loaded } | undefined;
  let loading: { key: string; done: Promise<Loaded> } | undefined;
  const requests = channelRequests<C, Response>();
  const listeners = new Set<(channel: C, id: number) => void>();

  function drop(target: C, error: Error): Set<number> {
    const ids = new Set(requests.out(target));
    requests.rejectAll(target, error);
    if (channel === target) {
      channel = undefined;
      loaded = undefined;
    }
    return ids;
  }

  function open(): C {
    const started = options.start();
    started.onResponse((answer) => {
      requests.answer(answer.id, answer);
      for (const listener of listeners) listener(started, answer.id);
    });
    started.onExit((code) => {
      const stopped = options.stopped(code);
      drop(started, stopped instanceof Error ? stopped : new Error(stopped));
    });
    return started;
  }

  function request(command: Command): Promise<Response> {
    channel ??= open();
    const target = channel;
    return requests
      .add(target, (id) => target.send({ ...command, id }))
      .then((response) => {
        if (response.error !== undefined) throw new Error(response.error);
        return response;
      });
  }

  return {
    current: () => channel,
    isLoaded: () => channel !== undefined && loaded !== undefined,
    onAnswer(listener: (channel: C, id: number) => void) {
      listeners.add(listener);
    },
    request,
    drop,
    async load(files: Files): Promise<Loaded> {
      const key = JSON.stringify(files);
      if (channel && loaded?.key === key) return loaded.value;
      if (loading?.key !== key) {
        const done = request(options.loadCommand(files))
          .then((response) => {
            const value = options.readLoad(response);
            loaded = { key, value };
            return value;
          })
          .finally(() => {
            if (loading?.done === done) loading = undefined;
          });
        loading = { key, done };
      }
      return loading.done;
    },
    close(): { channel: C; ids: Set<number> } | undefined {
      const stopping = channel;
      loading = undefined;
      if (!stopping) return undefined;
      return { channel: stopping, ids: drop(stopping, new ChannelClosedError(options.closed)) };
    },
  };
}

export function serveModelChannel<Request extends { id: number }>(
  port: { onRequest(listener: (request: Request) => void): void; respond(answer: Answer): void },
  handle: (request: Request) => Promise<Answer>,
): void {
  async function answer(request: Request): Promise<Answer> {
    try {
      return await handle(request);
    } catch (error) {
      return {
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  let queue = Promise.resolve();
  port.onRequest((request) => {
    queue = queue.then(async () => port.respond(await answer(request)));
  });
}
