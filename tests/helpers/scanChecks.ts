/** A scripted own AI over a scanned bill, for the Check of quotes a scan was unsure of (#4346). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { Core, TextRecognizer } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { AgentLaunch, ConsentRequest } from "../../src/core/api";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { connectLegacyAgent } from "./agents";

export const SCANS = join(import.meta.dirname, "../fixtures/scans");
export const picture = (id: string) => readFileSync(join(SCANS, `${id}.jpg`));

export type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
export type RunRequest = Parameters<OwnAiRunner["run"]>[0];
export type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

export const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

export interface DrawnTask {
  task: string;
  sentences: { n: number; text: string }[];
}

export interface ReportOut {
  marked: number;
  unconfirmed: number[];
  unreported: number[];
  how?: string;
}

export const handlesIn = (text: string): string[] =>
  [...text.matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)].map((m) => m[0]);

export function recognizerFor(script: FakeScanScript): TextRecognizer {
  const fake = createFakeTextRecognizer({ script });
  return {
    load: (files) => fake.load(files),
    read: (img, page) => fake.read(img, page),
    readFile: (file, page) => fake.readFile(file, page),
    close: () => fake.close(),
  };
}

/** A recognizer that reads no page until `open` is called: a scan still being read. */
export function heldRecognizerFor(script: FakeScanScript) {
  const fake = createFakeTextRecognizer({ script });
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const recognizer: TextRecognizer = {
    load: (files) => fake.load(files),
    read: async (shown, page) => {
      await opened;
      return fake.read(shown, page);
    },
    readFile: (file, page) => fake.readFile(file, page),
    close: () => fake.close(),
  };
  return { recognizer, open };
}

export function scriptedRunner(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const runs: RunRequest[] = [];
  const errors: unknown[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      const agent = await connectLegacyAgent(request.server as AgentLaunch);
      try {
        return await act(agent, request);
      } catch (error) {
        errors.push(error);
        throw error;
      } finally {
        await agent.close();
      }
    },
  };
  return { adapter, runs, errors };
}

export function acceptConsents(core: Core): ConsentRequest[] {
  const consents: ConsentRequest[] = [];
  core.on("consent.requested", (request) => {
    consents.push(request);
    void core.respondToConsent(request.requestId, true);
  });
  return consents;
}

/** Every handle the agent is given to cite a scanned Document's lines by, in order. */
export async function scanHandles(agent: Agent, documentId: string): Promise<string[]> {
  const read = structured<{ passages: { text: string }[] }>(
    await agent.callTool({
      name: "read_passages",
      arguments: { documentId, cited: true },
    }),
  );
  return handlesIn(read.passages.map((each) => each.text).join("\n"));
}

export async function readScanHandles(agent: Agent, documentId: string) {
  const handles = await scanHandles(agent, documentId);
  if (handles.length < 2) {
    throw new Error(`Expected at least two handles in scanned passage, got: ${handles.join(", ")}`);
  }
  return { unsureHandle: handles[0] ?? "", cleanHandle: handles[1] ?? "" };
}
