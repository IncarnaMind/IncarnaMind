/**
 * Where a Note's conversation reads the Library from files, no search or list_minds tells its AI
 * that the built-in examples are lent only inside the example Note (#3918), so its request says so,
 * in the words those Tools use, only while that is true (#4392).
 */
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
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
});
