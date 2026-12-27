/**
 * The real core on a data folder a test keeps between processes (#5195): the app's own files for
 * secrets and conversations, the scripted models, a made-up call, and one program that answers a
 * Note's requests, changes the Note when asked to and judges what a check gives it.
 */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Core } from "../../../src/core";
import type { OwnAiEnd, OwnAiRunner } from "../../../src/core/adapters";
import { agentSocketPath } from "../../../src/core/agents";
import { ALL_SHARED_ID } from "../../../src/core/api";
import { createFakeCapture } from "../../../src/core/meetings/fakeCapture";
import { createFileKeychain, SECRETS_FILE } from "../../../src/main/secretsFile";
import { legacyAgentClient } from "../agentClients";
import { checkingModel } from "../checks";
import { startCore, watchFoldersForReal } from "../core";
import { scriptedModels } from "../models";
import { type Agent, called, type Given, judging, mindIdOf } from "../ownRunShared";
import { fakePrinter } from "../printer";
import { inProcessTranscriber, NO_TRANSCRIPTION_FILES } from "../transcription";
import { DECK_BOX } from "./deck";

export interface Places {
  root: string;
  dataDir: string;
  /** Where the User keeps files, outside the data folder. */
  files: string;
  /** Where IncarnaMind writes what the User exports. */
  output: string;
  temp: string;
}

export function placesIn(folder: string): Places {
  mkdirSync(folder, { recursive: true });
  // In full, as the app names its files: Windows gives a temporary folder a short name too.
  const root = realpathSync.native(folder);
  const places = {
    root,
    dataDir: join(root, "data"),
    files: join(root, "files"),
    output: join(root, "output"),
    temp: join(root, "temp"),
  };
  for (const each of Object.values(places)) mkdirSync(each, { recursive: true });
  return places;
}

const plainCipher = {
  protection: () => "os" as const,
  allowPlainText: () => undefined,
  encrypt: async (text: string) => Buffer.from(text),
  decrypt: async (bytes: Buffer) => bytes.toString(),
};

/** The words that ask the program to add a line to the Note. */
export const ADD = "Add this line: ";
/** The words that ask it to change a deck: its Document's id and the new text follow. */
export const CHANGE_DECK = "Change the deck ";

/** Offers the deck's text box new words, which wait for the User's answer. */
async function offerDeckChange(agent: Agent, asked: string): Promise<OwnAiEnd> {
  const [documentId = "", ...text] = asked.split(" ");
  const read = await called(agent, "read_deck", { documentId });
  if (read.refused) return { kind: "failed", reason: "other" };
  const { version } = read.given as Given & { version?: string };
  const offered = await called(agent, "propose_deck_changes", {
    documentId,
    version,
    summary: "New words",
    changes: [{ kind: "text", slide: 1, shape: DECK_BOX, paragraphs: [text.join(" ")] }],
  });
  if (offered.refused) return { kind: "failed", reason: "other" };
  return { kind: "finished", reply: "The change waits for your answer." };
}

function program(): OwnAiRunner {
  return {
    installed: async () => true,
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code",
    status: async () => ({ kind: "ready" }),
    async run(request) {
      request.rules?.held();
      request.started?.();
      const agent = await legacyAgentClient(request.server);
      try {
        // A check's own request can report results and change nothing.
        if (request.tools?.includes("report_check") && !request.tools.includes("propose_changes")) {
          return await judging({ drawn: [], bytes: [] })(agent, request);
        }
        const deck = request.prompt.split(CHANGE_DECK)[1]?.split("\n")[0];
        if (deck !== undefined) return await offerDeckChange(agent, deck);
        const added = request.prompt.split(ADD)[1]?.split("\n")[0];
        if (added === undefined) return { kind: "finished", reply: "The log doesn't say." };
        const mindId = mindIdOf(request);
        const read = await called(agent, "read_mind", { mindId, named: true });
        const { version } = read.given as Given & { version?: string };
        const changed = await called(agent, "propose_changes", {
          mindId,
          version,
          changes: [{ paragraph: "¶+", text: added }],
        });
        return { kind: "finished", reply: changed.refused ? changed.text : "I added the line." };
      } finally {
        await agent.close();
      }
    },
  };
}

/** Starts the core on the folder, as the app does. `run`: which start this is, its clock an hour on. */
export async function startWorld(places: Places, shim: string, run: number, clockAt?: number) {
  watchFoldersForReal();
  let ahead = clockAt === undefined ? run * 3_600_000 : 0;
  const now = () => new Date((clockAt ?? Date.now()) + ahead);
  const capture = createFakeCapture({ now: () => now().getTime() });
  // One line a side: an engine started again would begin its script again, and a stretch read twice
  // is known by its words.
  const engine = inProcessTranscriber({
    lines: ["We start with the launch date."],
    theirLines: ["Dana joins from the Leeds office."],
  });
  const logged: string[] = [];
  const keep = (level: string) => (event: string, fields?: object) => {
    logged.push(`${level} ${event} ${JSON.stringify(fields ?? {})}`);
  };
  const { dataDir, temp } = places;
  const core: Core = startCore(dataDir, {
    createChatModel: scriptedModels(checkingModel({}, [])).createChatModel,
    keychain: createFileKeychain(join(dataDir, SECRETS_FILE), plainCipher),
    printer: fakePrinter().printer,
    log: { info: keep("info"), warn: keep("warn"), error: keep("error") },
    ownAi: program(),
    agents: {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [shim] },
      version: "0.0.0-test",
    },
    audioCapture: capture,
    transcriber: engine.transcriber,
    transcriptionModelSource: NO_TRANSCRIPTION_FILES,
    transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
    now,
    paths: { tempDir: temp },
  });
  const talk = (ms: number) => {
    for (let at = 0; at < ms; at += 500) {
      ahead += 500;
      capture.push("microphone", 500);
      capture.push("system", 500);
    }
  };
  return { core, places, logged, talk, now };
}

export type World = Awaited<ReturnType<typeof startWorld>>;

/** What a User has before the day starts: the program connected, and where exports go. */
export async function setUpWorld({ core, places }: World): Promise<void> {
  await core.updateSettings({ device: { meetingNoticeAccepted: true } });
  await core.setOutputLocation(places.output);
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  await core.allowDataFlow("agents", `agent:${pairing.id}`);
  await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
}
