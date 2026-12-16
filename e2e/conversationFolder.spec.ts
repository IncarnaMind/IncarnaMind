import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { FORMER_CONVERSATIONS } from "../src/main/conversationsFolder";
import { LOG_FILE } from "../src/main/log";
import {
  acceptPlainTextKeys,
  askInNote,
  conversationsOf,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  launchApp,
  noteAskBox,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * Where a Note's conversation on the User's own AI works (#3959): in the system's application-data
 * folder, so neither its folder nor any folder above holds the database, the secrets file or the
 * log, on Claude Code, Codex and OpenCode alike, and no folder appears beside the data folder the
 * app is pointed at; a conversation kept inside the data folder before moves out with its files
 * and goes on where it left off; a folder that can't be made, or a conversation whose files can't
 * leave the data folder, is a problem in the Note's conversation, and a new conversation still
 * works. With the stand-ins for the three (no model, no key).
 */

const CLIENTS = [
  { client: "claude-code", name: "Claude Code", command: "claude", fake: "fakeClaudeCode.mjs" },
  { client: "codex", name: "ChatGPT app and Codex", command: "codex", fake: "fakeCodex.mjs" },
  { client: "opencode", name: "OpenCode", command: "opencode", fake: "fakeOpenCode.mjs" },
] as const;
type Client = (typeof CLIENTS)[number];

/** What a folder holds of the data folder's own, by the names the app gives them. */
const KEPT = ["incarnamind.db", "secrets.json", join("logs", LOG_FILE)];

let dataDir: string;
let home: string;
let bin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  for (const { command, fake } of CLIENTS) {
    await writeFile(
      join(bin, command),
      `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", fake)}" "$@"\n`,
    );
    await chmod(join(bin, command), 0o755);
  }
});
test.afterEach(async () => {
  for (const folder of [dataDir, home, bin]) await removeDataFolder(folder);
});

const launched = (data: string, { command }: Client, conversationFiles = false) =>
  launchApp(data, {
    home,
    ...(command === "claude" && { ownAi: join(bin, command) }),
    ...(command === "codex" && { ownCodex: join(bin, command) }),
    ...(command === "opencode" && { ownOpenCode: join(bin, command) }),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
      ...(conversationFiles && { INCARNAMIND_CONVERSATION_FILES: "1" }),
    },
  });

/** "Harbour notes" in "Kestrel Bay", with `client` connected to the folder: its id. */
async function harbourNotes(window: Page, { client, name }: Client): Promise<string> {
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  const path = join(bin, "Ferry interview.md");
  await writeFile(path, "# Ferry interview\n\nThe 07:40 crossing leaves late most weeks.\n");
  const folderId = await window.evaluate(
    async ([file, agent, named]) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      await bridge.addDocuments([file], { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      await bridge.connectAgent({
        name: named,
        client: agent,
        folderIds: [folder.id],
        propose: true,
      });
      return folder.id;
    },
    [path, client, name] as const,
  );
  await expectReadyDocuments(window, 1);
  return writeNote(
    window,
    "Harbour notes",
    [{ text: "The early ferry crossing runs late most weekdays." }],
    { folderId },
  );
}

const turnsOf = (window: Page, mindId: string) =>
  window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.noteTurnsForMind(id)).map(({ outcome, problem }) => ({
      outcome,
      problem,
    }));
  }, mindId);

/** Sends `words` at the Note's foot, allows the first request's consent, and waits for its end. */
async function asked(window: Page, mindId: string, send: () => Promise<unknown>) {
  const before = await turnsOf(window, mindId);
  await writeFile(join(bin, "mode"), "explain");
  await send();
  const consent = window.getByTestId("consent-dialog");
  await expect
    .poll(
      async () => {
        if (await consent.isVisible())
          await pointAndClick(window, consent.getByTestId("consent-allow"));
        const turns = await turnsOf(window, mindId);
        return (
          JSON.stringify(turns) !== JSON.stringify(before) && turns.at(-1)?.outcome !== "working"
        );
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return (await turnsOf(window, mindId)).at(-1);
}

const asking = (window: Page, words: string) => () => askInNote(window, words);

/** Each folder a conversation's program ran in, and each its conversation was opened in. */
const ranIn = async (): Promise<string[]> =>
  existsSync(join(bin, "cwds"))
    ? (await readFile(join(bin, "cwds"), "utf8")).split("\n").filter(Boolean)
    : [];

/** The folders from `folder` up to the top of its disk. */
function upFrom(folder: string): string[] {
  const all = [folder];
  while (dirname(all.at(-1) ?? "") !== all.at(-1)) all.push(dirname(all.at(-1) ?? ""));
  return all;
}

const inside = (folder: string, path: string) => {
  const between = relative(folder, path);
  return between === "" || (!between.startsWith("..") && between !== path);
};

for (const each of CLIENTS) {
  // protects=a Note's conversation on each of the three runs in a folder of the application-data folder, only the User's, where neither it nor any folder above holds the database, the secrets file or the log, and nothing is made beside the data folder (#3959); fails_when=a conversation works in the data folder, so `ls ..` finds the database, or a folder appears beside a data folder the User chose
  test(`a conversation on ${each.name} works where no folder above holds the database, secrets or log`, async () => {
    test.setTimeout(90_000);
    const { app, window } = await launched(dataDir, each);
    try {
      await setWindowSize(app, window, 1280, 860);
      const mindId = await harbourNotes(window, each);
      await openKestrelNote(window, mindId);
      expect(await asked(window, mindId, asking(window, "What does the interview say?"))).toEqual({
        outcome: "landed",
        problem: null,
      });
      const real = await realpath(dataDir);
      for (const name of ["incarnamind.db", join("logs", LOG_FILE)]) {
        expect(existsSync(join(real, name)), name).toBe(true);
      }
      const folders = await Promise.all((await ranIn()).map((folder) => realpath(folder)));
      expect(folders.length).toBeGreaterThan(0);
      for (const at of folders) {
        for (const above of upFrom(at)) {
          for (const name of KEPT)
            expect(existsSync(join(above, name)), join(above, name)).toBe(false);
        }
        expect(inside(real, at), at).toBe(false);
      }
      const conversations = await realpath(conversationsOf(dataDir, home));
      for (const at of folders) expect(inside(conversations, at), at).toBe(true);
      expect(inside(home, conversations)).toBe(true);
      expect(await readdir(dirname(real))).not.toContain(
        `${basename(real)} ${FORMER_CONVERSATIONS}`,
      );
      if (process.platform !== "win32") {
        expect((await stat(conversations)).mode & 0o777).toBe(0o700);
      }
    } finally {
      await app.close();
    }
  });

  // protects=a conversation kept inside the data folder before #3959 moves out at the next start with every file of its own, and its next request goes on with the same conversation in the folder it moved to; fails_when=the move loses a file, leaves the conversation in the data folder, or a resumed conversation on the program starts over
  test(`a conversation on ${each.name} kept in the data folder moves out with its files and goes on`, async () => {
    test.setTimeout(120_000);
    let { app, window } = await launched(dataDir, each);
    let mindId = "";
    try {
      await setWindowSize(app, window, 1280, 860);
      mindId = await harbourNotes(window, each);
      await openKestrelNote(window, mindId);
      expect(
        (await asked(window, mindId, asking(window, "What does the interview say?")))?.outcome,
      ).toBe("landed");
    } finally {
      await app.close();
    }
    // As the app kept it before: the conversation's folder, its records and a file it made, all
    // inside the data folder, and Codex's thread begun there.
    const conversations = conversationsOf(dataDir, home);
    const [key = ""] = (await readdir(conversations)).filter((name) => !name.startsWith("."));
    await writeFile(join(conversations, key, "crossings.md"), "07:40 late on 4 days\n");
    const former = join(dataDir, FORMER_CONVERSATIONS);
    await rename(conversations, former);
    if (each.client === "codex") {
      const threads = JSON.parse(await readFile(join(bin, "folders.json"), "utf8"));
      for (const thread of Object.keys(threads)) threads[thread] = join(former, key);
      await writeFile(join(bin, "folders.json"), JSON.stringify(threads));
    }
    const ranBefore = (await ranIn()).length;

    ({ app, window } = await launched(dataDir, each));
    try {
      await setWindowSize(app, window, 1280, 860);
      await dismissChatSetup(window);
      await openKestrelNote(window, mindId);
      expect(await asked(window, mindId, asking(window, "And on Fridays?"))).toEqual({
        outcome: "landed",
        problem: null,
      });
      expect(existsSync(former)).toBe(false);
      expect(await readFile(join(conversations, key, "crossings.md"), "utf8")).toBe(
        "07:40 late on 4 days\n",
      );
      const now = (await ranIn()).slice(ranBefore);
      expect(now.length).toBeGreaterThan(0);
      const expectedRoot = await realpath(conversations);
      const expectedOwn = await realpath(join(conversations, key));
      if (each.client === "claude-code") {
        for (const folder of now) expect(await realpath(folder)).toBe(expectedOwn);
      } else {
        // Shared Codex / ACP server pools spawn in the parent conversations folder so deleting one
        // conversation never orphans cwd, while every thread/session opens in its own folder.
        expect(now.length % 2).toBe(0);
        for (let i = 0; i < now.length; i += 2) {
          const serverCwd = await realpath(now[i] ?? "");
          const sessionCwd = await realpath(now[i + 1] ?? "");
          expect(serverCwd).toBe(expectedRoot);
          expect(sessionCwd).toBe(expectedOwn);
        }
      }
      if (each.client === "claude-code") {
        const sessions = (await readFile(join(bin, "mode.sessions"), "utf8")).split("\n");
        expect(sessions.filter(Boolean).at(-1)).toMatch(/^resume /);
      } else {
        const requests = (await readFile(join(bin, "requests.jsonl"), "utf8"))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { method: string });
        const resumed = each.client === "codex" ? "thread/resume" : "session/resume";
        expect(requests.filter((request) => request.method === resumed)).toHaveLength(1);
      }
    } finally {
      await app.close();
    }
  });
}

// protects=when the conversation's folder can't be made, the request fails before the AI starts, with a line in the Note's conversation that says so in plain words, and goes once the folder can be made (#3959); fails_when=the request runs in the data folder instead, fails as a generic error, or the problem is only logged
test("a conversation whose folder can't be made says so in the Note", async () => {
  test.setTimeout(90_000);
  const [claude] = CLIENTS;
  const blocked = conversationsOf(dataDir, home);
  await mkdir(dirname(blocked), { recursive: true });
  await writeFile(blocked, "a file where the folder would be");
  const { app, window } = await launched(dataDir, claude);
  try {
    await setWindowSize(app, window, 1280, 860);
    const mindId = await harbourNotes(window, claude);
    await openKestrelNote(window, mindId);
    expect(await asked(window, mindId, asking(window, "What does the interview say?"))).toEqual({
      outcome: "failed",
      problem: "folder",
    });
    const problem = noteAskBox(window).getByTestId("note-ask-problem");
    await expect(problem).toContainText(
      "IncarnaMind couldn’t make a folder for this conversation, so nothing was sent.",
    );
    expect(await ranIn()).toEqual([]);
    expect(existsSync(join(dataDir, FORMER_CONVERSATIONS))).toBe(false);

    await rm(blocked);
    const again = () => pointAndClick(window, problem.getByTestId("note-ask-try-again"));
    expect((await asked(window, mindId, again))?.outcome).toBe("landed");
    expect(await ranIn()).toHaveLength(1);
  } finally {
    await app.close();
  }
});

// protects=a conversation whose files can't leave the data folder (a folder there it can't write) is refused alone, before the AI starts, with a line saying its files are still in the data folder, each file kept where it was, and a new conversation of the Note runs at once (#3959), with the conversation's files on (#4392); fails_when=it runs without its files, the problem is a generic error, a file is lost, or every conversation of the Note is stuck
test("a conversation whose files can't leave the data folder says so, and a new one works", async () => {
  test.skip(
    process.platform === "win32",
    "A folder's mode doesn't stop the owner writing on Windows.",
  );
  test.skip(process.getuid?.() === 0, "The superuser writes to any folder.");
  test.setTimeout(120_000);
  const [claude] = CLIENTS;
  let { app, window } = await launched(dataDir, claude, true);
  let mindId = "";
  try {
    await setWindowSize(app, window, 1280, 860);
    mindId = await harbourNotes(window, claude);
    await openKestrelNote(window, mindId);
    expect(
      (await asked(window, mindId, asking(window, "What does the interview say?")))?.outcome,
    ).toBe("landed");
  } finally {
    await app.close();
  }
  const conversations = conversationsOf(dataDir, home);
  const [key = ""] = (await readdir(conversations)).filter((name) => !name.startsWith("."));
  await writeFile(join(conversations, key, "crossings.md"), "07:40 late on 4 days\n");
  const former = join(dataDir, FORMER_CONVERSATIONS);
  await rename(conversations, former);
  await chmod(former, 0o555);
  const ranBefore = (await ranIn()).length;

  ({ app, window } = await launched(dataDir, claude, true));
  try {
    await setWindowSize(app, window, 1280, 860);
    await dismissChatSetup(window);
    await openKestrelNote(window, mindId);
    expect(await asked(window, mindId, asking(window, "And on Fridays?"))).toEqual({
      outcome: "failed",
      problem: "unmoved",
    });
    await expect(noteAskBox(window).getByTestId("note-ask-problem")).toContainText(
      "This conversation’s files are still in the data folder and couldn’t be moved, so nothing was sent.",
    );
    expect((await ranIn()).length).toBe(ranBefore);
    expect(await readFile(join(former, key, "crossings.md"), "utf8")).toBe(
      "07:40 late on 4 days\n",
    );

    await pointAndClick(window, noteAskBox(window).getByTestId("note-ask-handle-toggle"));
    const panel = noteAskBox(window).getByTestId("note-ask-panel");
    await fromConversationMenu(window, panel, "conversation-new");
    await fromConversationMenu(window, panel, "note-ask-fold");
    expect(await asked(window, mindId, asking(window, "What does the interview say?"))).toEqual({
      outcome: "landed",
      problem: null,
    });
    const now = (await ranIn()).slice(ranBefore);
    expect(now.length).toBeGreaterThan(0);
    for (const folder of now) {
      expect(inside(await realpath(conversations), await realpath(folder))).toBe(true);
      expect(inside(former, folder)).toBe(false);
    }
    expect(existsSync(join(former, key, "crossings.md"))).toBe(true);
  } finally {
    await app.close();
    await chmod(former, 0o755);
  }
});
