/**
 * The stand-in program's line to IncarnaMind's Tools (#5179): the shim's own handshake and MCP on
 * the app's socket, without starting the shim, which would take a tenth of a second each time.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { createInterface } from "node:readline";
import type { AgentLaunch } from "../../../src/core/api";
import {
  AGENT_SOCKET_ENV,
  AGENT_TOKEN_ENV,
  challengeLine,
  clientProofInput,
  clientProofLine,
  keyIdInput,
  parseServerChallenge,
} from "../../../src/shared/agentSocket";

export interface Answer {
  refused: boolean;
  text: string;
  // biome-ignore lint/suspicious/noExplicitAny: each Tool's own result, read by the test's program.
  given: any;
}

const LOST: Answer = { refused: true, text: "The line to the Tools closed.", given: {} };

export class ToolLine {
  private nextId = 1;
  private readonly waiting = new Map<number, (answer: Answer) => void>();
  private lost = false;

  private constructor(private readonly socket: Socket) {
    socket.on("error", () => undefined);
    socket.on("close", () => {
      this.lost = true;
      for (const answer of this.waiting.values()) answer(LOST);
      this.waiting.clear();
    });
  }

  static async open(launch: AgentLaunch): Promise<ToolLine | null> {
    const token = launch.env[AGENT_TOKEN_ENV] ?? "";
    const socket = createConnection(launch.env[AGENT_SOCKET_ENV] ?? "");
    const line = new ToolLine(socket);
    const nonce = randomBytes(32).toString("base64url");
    const keyId = createHash("sha256").update(keyIdInput(token)).digest("hex").slice(0, 16);
    const lines = createInterface({ input: socket });
    lines.on("error", () => undefined);
    const first = new Promise<string | null>((resolve) => {
      lines.once("line", resolve);
      socket.once("close", () => resolve(null));
    });
    socket.write(challengeLine(nonce, keyId));
    const challenge = parseServerChallenge((await first) ?? "");
    if (challenge?.kind !== "challenge") {
      socket.destroy();
      return null;
    }
    const proof = createHmac("sha256", token)
      .update(clientProofInput(challenge.nonce, nonce))
      .digest("hex");
    socket.write(clientProofLine(proof));
    lines.on("line", (text) => {
      const message = JSON.parse(text) as {
        id?: number;
        result?: { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };
        error?: { message?: string };
      };
      const answer = message.id === undefined ? undefined : line.waiting.get(message.id);
      if (!answer || message.id === undefined) return;
      line.waiting.delete(message.id);
      answer({
        refused: message.error !== undefined || message.result?.isError === true,
        text: message.error?.message ?? message.result?.content?.[0]?.text ?? "",
        given: message.result?.structuredContent ?? {},
      });
    });
    await line.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "stand-in", version: "1.0.0" },
    });
    line.write({ method: "notifications/initialized" });
    await line.request("tools/list", {});
    return line;
  }

  private write(message: object): void {
    if (!this.lost) this.socket.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  private request(method: string, params: object): Promise<Answer> {
    if (this.lost) return Promise.resolve(LOST);
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.write({ id, method, params });
    });
  }

  call(name: string, args: object): Promise<Answer> {
    return this.request("tools/call", { name, arguments: args });
  }

  /** Half of a call, and no more. */
  async cut(name: string, args: object): Promise<void> {
    const params = { name, arguments: args };
    const whole = JSON.stringify({ jsonrpc: "2.0", id: this.nextId, method: "tools/call", params });
    if (this.lost) return;
    await new Promise((sent) => this.socket.write(whole.slice(0, whole.length / 2), sent));
    this.close();
  }

  close(): void {
    this.socket.destroy();
  }
}
