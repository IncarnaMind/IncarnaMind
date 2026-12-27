/**
 * The everyday flows of a Note's conversation, run with its reachable Documents handed over as
 * files (#4392): what the User sees when the AI asks, when they press Stop or Send now, and when
 * they take consent back or delete a Document while a request runs.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { OwnAiAsk } from "../../src/core/adapters";
import {
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import type { NoteAnswer, NoteRequestStart } from "../../src/core/api";
import {
  addDocToFolder,
  type RunRequest,
  setupCoreWithFiles,
  structured,
  waitTurnEnded,
} from "../helpers/conversationFiles";
import { createSourceFolder, writeSourceFile } from "../helpers/documents";
import { gate } from "../helpers/handedFiles";

const FERRY = "The ferry carried 212,000 passengers in 2025.";
const FARES = "Fares rose by ten percent in 2026.";

const ASKED: OwnAiAsk = {
  step: "toolu_1",
  action: { kind: "command", value: "python3 late_crossings.py delays-2026.csv" },
  suggested: [],
};

const turnOf = (start: NoteRequestStart) => {
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error(`Expected the request to start, not ${start.kind}.`);
  }
  return start;
};

const meanwhileOf = (request: RunRequest) => {
  const sent: { id: string; prompt: string }[] = [];
  request.own?.meanwhile?.((id, prompt) =>
    sent.push({ id, prompt: typeof prompt === "function" ? prompt() : prompt }),
  );
  return sent;
};

/** A core on the new path, with a Folder holding the ferry report and a Note in that Folder. */
async function ferryNote(env: Awaited<ReturnType<typeof setupCoreWithFiles>>) {
  const folder = await env.core.createLibraryGroup({ name: "Harbour", description: "" });
  const sources = await createSourceFolder();
  const report = await addDocToFolder(
    env.core,
    await writeSourceFile(sources, "Report.md", `# Report\n\n${FERRY}\n`),
    folder.id,
  );
  const fares = await addDocToFolder(
    env.core,
    await writeSourceFile(sources, "Fares.md", `# Fares\n\n${FARES}\n`),
    folder.id,
  );
  const mind = await env.core.createMind({ title: "Ferry notes", folderId: folder.id });
  return { mindId: mind.id, report, fares };
}

describe("a Note's conversation on its files: the User's everyday flows (#4392)", () => {
  // protects=on the files path, a step of the AI's own that needs the User's yes waits in every window and the answer reaches the AI; fails_when=the question is lost, a second window can't read it, or the answer never reaches the run
  it("shows the AI's question in every window and gives it the User's answer", async () => {
    const answered: NoteAnswer[] = [];
    const env = await setupCoreWithFiles(async (_agent, request, folder) => {
      expect(existsSync(join(folder, CONVERSATION_INDEX_REL))).toBe(true);
      request.progress?.({
        kind: "own",
        id: ASKED.step ?? "",
        action: ASKED.action,
        state: "going",
      });
      const answer = (await request.own?.ask(ASKED, request.signal)) ?? "deny";
      answered.push(answer);
      request.progress?.({
        kind: "own",
        id: ASKED.step ?? "",
        action: ASKED.action,
        state: answer === "deny" ? "failed" : "done",
      });
      return { kind: "finished", reply: answer === "deny" ? "Didn't run it." : "Ran it." };
    });
    try {
      const { mindId } = await ferryNote(env);
      const start = turnOf(await env.core.askInNote({ mindId, words: "count the late crossings" }));
      await vi.waitFor(() => {
        expect(env.events.at(-1)?.questions).toHaveLength(1);
      });
      const [question] = env.events.at(-1)?.questions ?? [];
      expect(question).toMatchObject({ action: ASKED.action, answers: ["deny", "once"] });
      expect(env.runs[0]?.instructions).toContain(CONVERSATION_LIBRARY_DIR);
      // A window opened meanwhile reads the same question.
      expect((await env.core.noteTurnNow(start.conversationId))?.questions).toEqual([question]);
      expect((await env.core.noteConversation(start.conversationId)).at(-1)?.questions).toEqual([
        question,
      ]);
      await env.core.answerInNote(start.conversationId, question?.id ?? "", "once");
      const end = await waitTurnEnded(env.core, start, env.events);
      expect(end).toMatchObject({ state: "landed", reply: "Ran it.", questions: [] });
      expect(end.steps).toContainEqual(
        expect.objectContaining({ kind: "own", action: ASKED.action, by: "once" }),
      );
      expect(answered).toEqual(["once"]);
    } finally {
      await env.core.close();
    }
  });

  // protects=Stop ends a request running on its files at once, the AI's run is told to stop, and the conversation keeps it as stopped; fails_when=Stop waits on the run, the run goes on, or the request reads as answered
  it("stops a request that is reading its files", async () => {
    const reading = gate();
    let signal: AbortSignal | undefined;
    const env = await setupCoreWithFiles(async (_agent, request, folder) => {
      signal = request.signal;
      await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      reading.reached();
      await new Promise<void>((resolve) => {
        if (request.signal?.aborted) resolve();
        request.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return { kind: "finished", reply: "Too late." };
    });
    try {
      const { mindId } = await ferryNote(env);
      const start = turnOf(
        await env.core.askInNote({ mindId, words: "what does the report say?" }),
      );
      await reading.at;
      await env.core.stopInNote(start.conversationId);
      const end = await waitTurnEnded(env.core, start, env.events);
      expect(end.state).toBe("stopped");
      expect(signal?.aborted).toBe(true);
      expect((await env.core.noteConversation(start.conversationId)).at(-1)).toMatchObject({
        outcome: "stopped",
      });
    } finally {
      await env.core.close();
    }
  });

  // protects=a request typed while one runs is held, and Send now hands it into the same run once its files are laid out, each reply under its own request; fails_when=it starts a second run, never reaches the AI, or its reply lands under the request before
  it("hands a request sent now into the running request, answered under its own line", async () => {
    const step = gate();
    let taken: { id: string; prompt: string }[] = [];
    const env = await setupCoreWithFiles(async (_agent, request) => {
      step.reached();
      await step.shut;
      await vi.waitFor(() => {
        taken = meanwhileOf(request);
        expect(taken).toHaveLength(1);
      });
      request.progress?.({
        kind: "answered",
        end: { kind: "finished", reply: "212,000 passengers." },
      });
      const [next] = taken;
      if (next) request.progress?.({ kind: "taken", id: next.id });
      return { kind: "finished", reply: "Ten percent." };
    });
    try {
      const { mindId } = await ferryNote(env);
      const first = turnOf(await env.core.askInNote({ mindId, words: "how many passengers?" }));
      await step.at;
      const later = turnOf(await env.core.askInNote({ mindId, words: "and the fares?" }));
      expect(later.kind).toBe("sent");
      await env.core.sendNowInNote(first.conversationId, later.turnId);
      step.open();
      const firstEnd = await waitTurnEnded(env.core, first, env.events);
      const laterEnd = await waitTurnEnded(env.core, later, env.events);
      expect(env.runs).toHaveLength(1);
      expect(taken[0]?.prompt).toContain("the User's request: and the fares?");
      expect(env.runs[0]?.instructions).toContain(CONVERSATION_LIBRARY_DIR);
      expect(firstEnd).toMatchObject({ state: "landed", reply: "212,000 passengers." });
      expect(laterEnd).toMatchObject({ state: "landed", reply: "Ten percent." });
    } finally {
      await env.core.close();
    }
  });

  // protects=taking consent back while a request reads its files ends the request as taken back, stops the AI's run and removes the files; fails_when=the run goes on, the request reads as answered, or the files stay on disk
  it("ends a request and removes its files when consent is taken back mid-request", async () => {
    const reading = gate();
    let folderSeen = "";
    let signal: AbortSignal | undefined;
    const env = await setupCoreWithFiles(async (_agent, request, folder) => {
      folderSeen = folder;
      signal = request.signal;
      reading.reached();
      await new Promise<void>((resolve) => {
        if (request.signal?.aborted) resolve();
        request.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return { kind: "finished", reply: "Too late." };
    });
    try {
      const { mindId } = await ferryNote(env);
      const start = turnOf(
        await env.core.askInNote({ mindId, words: "what does the report say?" }),
      );
      await reading.at;
      expect(existsSync(join(folderSeen, CONVERSATION_LIBRARY_DIR))).toBe(true);
      await env.core.revokeConsent("hosted-agents", `agent:${env.pairing.id}`);
      const end = await waitTurnEnded(env.core, start, env.events);
      expect(end).toMatchObject({ state: "failed", problem: "taken-back" });
      expect(signal?.aborted).toBe(true);
      await vi.waitFor(() => {
        expect(existsSync(join(folderSeen, CONVERSATION_LIBRARY_DIR))).toBe(false);
      });
    } finally {
      await env.core.close();
    }
  });

  // protects=a Document deleted while a request runs can't be checked as a source of what the AI wrote, and is gone from the files of the next request; fails_when=a quote from it is marked found, or the next request still lists or holds it
  it("checks no quote from a Document deleted mid-request, and hands the next request none of it", async () => {
    const deleted = gate();
    let reportFile = "";
    const env = await setupCoreWithFiles(async (agent, request, folder) => {
      const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      if (request.prompt.includes("second request")) {
        return { kind: "finished", reply: index.includes("Report.txt") ? "Listed." : "Gone." };
      }
      const rel = index.match(/\S*Report\.txt/)?.[0] ?? "";
      reportFile = join(folder, CONVERSATION_LIBRARY_DIR, rel);
      deleted.reached();
      await deleted.shut;
      const made = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: { title: "Passengers", markdown: FERRY },
        }),
      );
      const task = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: made.mindId } }),
      );
      const reported = structured<{ counts: { supported?: number; notChecked?: number } }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: made.mindId,
            task: task.task,
            results: task.sentences.map(({ n, text }) =>
              text === "Passengers"
                ? { n, verdict: "nothing to check" }
                : { n, verdict: "supported", cites: [{ file: rel, quote: FERRY }] },
            ),
          },
        }),
      );
      return {
        kind: "finished",
        reply: `${reported.counts.supported ?? 0} supported, ${reported.counts.notChecked ?? 0} not checked.`,
      };
    });
    try {
      const { mindId, report } = await ferryNote(env);
      const start = turnOf(
        await env.core.askInNote({ mindId, words: "write the passengers into a new Note" }),
      );
      await deleted.at;
      await env.core.deleteDocument(report.id);
      deleted.open();
      const end = await waitTurnEnded(env.core, start, env.events);
      expect(end).toMatchObject({ state: "landed", reply: "0 supported, 1 not checked." });

      const next = turnOf(
        await env.core.askInNote({
          mindId,
          conversationId: start.conversationId,
          words: "second request",
        }),
      );
      expect(await waitTurnEnded(env.core, next, env.events)).toMatchObject({ reply: "Gone." });
      expect(existsSync(reportFile)).toBe(false);
    } finally {
      await env.core.close();
    }
  });
});
