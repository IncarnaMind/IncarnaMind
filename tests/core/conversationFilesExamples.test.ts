/**
 * Where a Note's conversation reads the Library from files, no search or list_minds tells its AI
 * that the built-in examples are lent only inside the example Note (#3918), so its request says so,
 * in the words those Tools use, only while that is true (#4392).
 */
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { silentLogger } from "../../src/core/activityLog";
import { type OwnAiPrompt, type OwnAiRunner, resolveOwnAiPrompt } from "../../src/core/adapters";
import { withExamplesLine } from "../../src/core/agents/conversationFilesSession";
import type { ConversationFilesTurnHooks } from "../../src/core/agents/conversationFilesTurn";
import { ALL_SHARED_ID } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { startAgentsCore } from "../helpers/agents";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { replyingModel } from "../helpers/models";

const EXAMPLES = resolve(__dirname, "../../resources/examples");

describe("the built-in examples in a request whose Library comes as files (#4392)", () => {
  // protects=with only the built-in examples in the Library, a files-path request from the User's own Note carries the line search and list_minds give on the old path, in the User's language; asked in the example Note, or once the User has a Document of their own, it doesn't, and with the switch off no request carries it (#3918, #4392); fails_when=the files path never says the examples are only in the example Note, says it when they are lent or when the User has Documents, or the switch-off request changes
  it.each([
    ["en", false],
    ["en", true],
    ["zh-CN", true],
  ] as const)(
    "says the examples are only in the example Note, only while true (%s, conversation files: %s)",
    async (language, files) => {
      const prompts: string[] = [];
      const ownAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => true,
        purge: async () => true,
        async run(request) {
          prompts.push(request.prompt);
          request.started?.();
          return { kind: "finished", reply: "Done." };
        },
      };
      const { core } = await startAgentsCore(
        replyingModel(),
        { paths: { examples: EXAMPLES }, ...(await ownAiWithFiles(ownAi, files)) },
        { modelSetUp: false },
      );
      await core.updateSettings({ user: { language } });
      const made = await core.createExamples();
      await vi.waitFor(
        async () => {
          const read = await core.listDocuments({ linkedFolderId: made.linkedFolderId ?? "" });
          expect(read.length).toBeGreaterThan(0);
          expect(read.every((each) => each.status === "ready")).toBe(true);
        },
        { timeout: 30_000 },
      );
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const line = translate(language, "agents.read.examplesNotShared");
      const ask = async (mindId: string) => {
        const before = prompts.length;
        const started = await core.askInNote({ mindId, words: "What is the gross margin?" });
        expect(started.kind).toBe("started");
        await vi.waitFor(() => expect(prompts.length).toBe(before + 1), { timeout: 15_000 });
        return prompts[before] ?? "";
      };

      const own = await core.createMind({ title: "Margins", folderId: null });
      expect((await ask(own.id)).includes(line)).toBe(files);
      expect(await ask(made.mindId ?? "")).not.toContain(line);

      const sources = await createSourceFolder();
      await addAndProcess(core, [
        await writeSourceFile(sources, "Quay.md", "# Quay\n\nThe quay margin is 12%.\n"),
      ]);
      const later = await core.createMind({ title: "Quay", folderId: null });
      expect(await ask(later.id)).not.toContain(line);
    },
    60_000,
  );

  // protects=a request the User sends into a running one with Send now is formatted when it is handed over, and carries the same line as a request of its own (#4392); fails_when=the handed request leaves the line out
  it("says it in a request sent into one already running (Send now)", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handed: OwnAiPrompt[] = [];
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      purge: async () => true,
      async run(request) {
        request.own?.meanwhile?.(
          (_id, prompt) => handed.push(prompt),
          () => false,
        );
        request.started?.();
        await held;
        return { kind: "finished", reply: "Done." };
      },
    };
    const { core } = await startAgentsCore(
      replyingModel(),
      { paths: { examples: EXAMPLES }, ...(await ownAiWithFiles(ownAi, true)) },
      { modelSetUp: false },
    );
    const made = await core.createExamples();
    await vi.waitFor(
      async () => {
        const read = await core.listDocuments({ linkedFolderId: made.linkedFolderId ?? "" });
        expect(read.length).toBeGreaterThan(0);
        expect(read.every((each) => each.status === "ready")).toBe(true);
      },
      { timeout: 30_000 },
    );
    await core.setOwnAiProgram("antigravity", true);
    const own = await core.createMind({ title: "Margins", folderId: null });
    const first = await core.askInNote({ mindId: own.id, words: "What is the gross margin?" });
    if (first.kind !== "started") throw new Error("The first request did not start.");
    const second = await core.askInNote({
      mindId: own.id,
      words: "And the net margin?",
      conversationId: first.conversationId,
    });
    if (second.kind !== "sent") throw new Error("The second request was not held.");
    await core.sendNowInNote(first.conversationId, second.turnId);
    await vi.waitFor(() => expect(handed).toHaveLength(1), { timeout: 15_000 });
    const prompt = resolveOwnAiPrompt(handed[0] ?? "");
    expect(prompt).toContain("And the net margin?");
    expect(prompt).toContain(translate("en", "agents.read.examplesNotShared"));
    release();
  }, 60_000);

  // protects=the examples line can't fail a request: when reading whether the examples are lent throws, the request goes without the line and the error is logged with its pairing and Note (#4392); fails_when=the error escapes and the request fails before it reaches the AI
  it("leaves the line out and logs when reading the examples fails", () => {
    const warn = vi.fn();
    const opts = { libraryDir: "/conversation/library" };
    const readers = {
      conversationFiles: {} as ConversationFilesTurnHooks,
      examplesNotShared: () => {
        throw new TypeError("database is not open");
      },
      log: { ...silentLogger, warn },
    };
    expect(withExamplesLine(opts, readers, "pairing-1", "mind-1")).toEqual(opts);
    expect(warn).toHaveBeenCalledWith("agents.ownAiConversation.examplesLineFailed", {
      pairingId: "pairing-1",
      mindId: "mind-1",
      error: "TypeError",
    });
  });
});
