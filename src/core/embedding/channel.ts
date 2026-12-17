/**
 * The built-in embedding model run somewhere else, talking in messages: both
 * ends of the protocol, so every host speaks the same one. The desktop app
 * runs the model in an Electron utility process (src/main/embedder.ts and
 * src/main/embedderProcess.ts); the evaluation (eval/) runs it on a Node
 * worker thread.
 *
 * Requests are { id, type: "load", files } or { id, type: "embed", text };
 * the other end answers { id, vector } (or { id } for a load) or { id, error },
 * taking one request at a time, in order (ADR-0009): a query waits for at
 * most the Passage in progress.
 */
import type { Embedder, EmbeddingModelFiles } from "../adapters";
import { channelStops } from "../channelStop";
import { createModelChannel, serveModelChannel } from "../modelChannel";

export type EmbedderCommand =
  | { type: "load"; files: EmbeddingModelFiles }
  | { type: "embed"; text: string };

/** `id` pairs a response with its request. */
export type EmbedderRequest = EmbedderCommand & { id: number };

/** A vector for "embed", nothing more for "load", or what went wrong. */
export interface EmbedderResponse {
  id: number;
  vector?: Float32Array;
  error?: string;
}

/** A running process or thread that serves the model, as the side that sends requests sees it. */
export interface EmbedderChannel {
  send(request: EmbedderRequest): void;
  onResponse(listener: (response: EmbedderResponse) => void): void;
  /** It stopped: crashed, ran out of memory, or was stopped. */
  onExit(listener: (code: number | null) => void): void;
  stop(): void;
}

/**
 * The core's `Embedder`, backed by a channel that `start` opens. The channel
 * opens on the first `load`. If it stops, or is closed, what is still out on
 * it fails, and the core's next `load` opens a new one.
 */
export function createChannelEmbedder(start: () => EmbedderChannel): Embedder {
  const stops = channelStops<EmbedderChannel>();
  const channel = createModelChannel<
    EmbedderCommand,
    EmbedderResponse,
    EmbeddingModelFiles,
    void,
    EmbedderChannel
  >({
    start,
    stopped: (code) => `The embedding process stopped (exit code ${code}).`,
    closed: "The embedding model was stopped.",
    loadCommand: (files) => ({ type: "load", files }),
    readLoad: () => {},
  });
  channel.onAnswer(stops.answered);
  return {
    load: channel.load,
    async embed(text) {
      if (!channel.isLoaded()) throw new Error("The embedding model isn't loaded.");
      const { vector } = await channel.request({ type: "embed", text });
      if (!vector) throw new Error("The embedding process returned no vector.");
      return new Float32Array(vector);
    },
    close() {
      const stopped = channel.close();
      if (stopped) stops.close(stopped.channel, stopped.ids);
    },
  };
}

/** The serving end's connection to the side that sends requests. */
export interface EmbedderPort {
  onRequest(listener: (request: EmbedderRequest) => void): void;
  respond(response: EmbedderResponse): void;
}

/** Serves `embedder` over `port`: one request at a time, in the order they came. */
export function serveEmbedder(embedder: Embedder, port: EmbedderPort): void {
  serveModelChannel(port, async (request): Promise<EmbedderResponse> => {
    if (request.type === "load") {
      await embedder.load(request.files);
      return { id: request.id };
    }
    return { id: request.id, vector: await embedder.embed(request.text) };
  });
}
