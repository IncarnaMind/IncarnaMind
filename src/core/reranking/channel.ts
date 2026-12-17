/**
 * The built-in reranking model run somewhere else, talking in messages: both
 * ends of the protocol, as for the embedding model (see ../embedding/channel).
 * The desktop app runs it in an Electron utility process of its own
 * (src/main/reranker.ts and src/main/rerankerProcess.ts); the evaluation
 * (eval/) runs it on a Node worker thread.
 *
 * Requests are { id, type: "load", files } or { id, type: "score", query,
 * texts }; the other end answers { id, scores } (or { id, device } for a load)
 * or { id, error }, taking one request at a time, in order.
 */
import type { CrossEncoder, RerankingDevice, RerankingModelFiles } from "../adapters";
import { channelStops } from "../channelStop";
import { createModelChannel, serveModelChannel } from "../modelChannel";

export type CrossEncoderCommand =
  | { type: "load"; files: RerankingModelFiles }
  | { type: "score"; query: string; texts: string[] };

/** `id` pairs a response with its request. */
export type CrossEncoderRequest = CrossEncoderCommand & { id: number };

/** Scores for "score", where the model runs for "load", or what went wrong. */
export interface CrossEncoderResponse {
  id: number;
  scores?: number[];
  device?: RerankingDevice;
  error?: string;
}

/** A running process or thread that serves the model, as the side that sends requests sees it. */
export interface CrossEncoderChannel {
  send(request: CrossEncoderRequest): void;
  onResponse(listener: (response: CrossEncoderResponse) => void): void;
  /** It stopped: crashed, ran out of memory, or was stopped. */
  onExit(listener: (code: number | null) => void): void;
  stop(): void;
}

/**
 * The core's `CrossEncoder`, backed by a channel that `start` opens on the
 * first `load`. If it stops, or is closed, what is still out on it fails, and
 * the next `load` opens a new one.
 */
export function createChannelCrossEncoder(start: () => CrossEncoderChannel): CrossEncoder {
  const stops = channelStops<CrossEncoderChannel>();
  const channel = createModelChannel<
    CrossEncoderCommand,
    CrossEncoderResponse,
    RerankingModelFiles,
    RerankingDevice,
    CrossEncoderChannel
  >({
    start,
    stopped: (code) => `The reranking process stopped (exit code ${code}).`,
    closed: "The reranking model was stopped.",
    loadCommand: (files) => ({ type: "load", files }),
    readLoad: ({ device }) => {
      if (!device) throw new Error("The reranking process didn't say where the model runs.");
      return device;
    },
  });
  channel.onAnswer(stops.answered);
  return {
    load: channel.load,
    async score(query, texts) {
      if (!channel.isLoaded()) throw new Error("The reranking model isn't loaded.");
      const { scores } = await channel.request({ type: "score", query, texts: [...texts] });
      if (!scores || scores.length !== texts.length) {
        throw new Error("The reranking process returned no scores.");
      }
      return scores;
    },
    close() {
      const stopped = channel.close();
      if (stopped) stops.close(stopped.channel, stopped.ids);
    },
  };
}

/** The serving end's connection to the side that sends requests. */
export interface CrossEncoderPort {
  onRequest(listener: (request: CrossEncoderRequest) => void): void;
  respond(response: CrossEncoderResponse): void;
}

/** Serves `crossEncoder` over `port`: one request at a time, in the order they came. */
export function serveCrossEncoder(crossEncoder: CrossEncoder, port: CrossEncoderPort): void {
  serveModelChannel(port, async (request): Promise<CrossEncoderResponse> => {
    if (request.type === "load") {
      return { id: request.id, device: await crossEncoder.load(request.files) };
    }
    return { id: request.id, scores: await crossEncoder.score(request.query, request.texts) };
  });
}
