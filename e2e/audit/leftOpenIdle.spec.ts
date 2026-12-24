import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { APP_ARGS, homeEnv, KEYCHAIN_ARGS } from "../../tests/helpers/home";
import { openFromAllByKey } from "../all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  linkFolderFromSidebar,
  removeDataFolder,
  writeNote,
} from "../app";
import { launchEnvironment, standIns } from "../launchEnvironment";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "../ownAiStandIn";
import { writeScaleFolder } from "../stress/libraryFixtures";

test.use({ trace: "off", video: "off", screenshot: "off" });

const ROOT = resolve(__dirname, "..", "..");
const OUT = join(ROOT, "test-results", "left-open");

let folders: string[];
test.beforeEach(async () => {
  folders = await Promise.all(Array.from({ length: 5 }, () => createDataFolder()));
});
test.afterEach(async () => {
  await Promise.all(folders.map(removeDataFolder));
});

/** Files under a folder changed since `since`, with their sizes. */
async function changedSince(root: string, since: number): Promise<string[]> {
  const changed: string[] = [];
  for (const name of await readdir(root, { recursive: true })) {
    try {
      const { mtimeMs, size } = statSync(join(root, name));
      if (mtimeMs > since) changed.push(`${name} ${Math.round(size / 1024)} KB`);
    } catch {
      // Removed since the list was read.
    }
  }
  return changed.slice(0, 40);
}

for (const [title, DOCUMENTS, IDLE_MS] of [
  ["briefly", 60, 30_000],
  ["for ten minutes", 2000, 600_000],
] as const)
  test(`nothing happening, ${title}`, async () => {
    test.setTimeout(120 * 60_000);
    mkdirSync(OUT, { recursive: true });
    const [data = "", home = "", linked = "", bin = "", ai = ""] = folders;
    const team = join(linked, "Team library");
    writeScaleFolder(team, DOCUMENTS);
    const ownAi = await installOwnAiDriverShim(bin);
    const extraEnv = { INCARNAMIND_STRESS_SCENARIO_DIR: ai };
    const { app, window } = await launchApp(data, { home, ownAi, extraEnv });
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await linkFolderFromSidebar(app, window, team);
    await expect
      .poll(
        () =>
          window.evaluate(async () => {
            const all = await (
              globalThis as unknown as { incarnamind: CoreBridge }
            ).incarnamind.listDocuments();
            return all.filter((each) => each.status === "ready" || each.status === "failed").length;
          }),
        { timeout: 40 * 60_000, intervals: [5_000] },
      )
      .toBeGreaterThanOrEqual(DOCUMENTS - 5);
    const note = await writeNote(
      window,
      "Harbour plan",
      Array.from({ length: 40 }, (_, at) => ({ text: `Paragraph ${at} of the harbour plan.` })),
    );
    await openFromAllByKey(window, `mind:${note}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", note);
    await window.waitForTimeout(10_000);
    await app.close();

    const out = join(OUT, `idle-${DOCUMENTS}.jsonl`);
    const program = (await import("electron")).default as unknown as string;
    const started = spawn(
      program,
      [
        ...KEYCHAIN_ARGS,
        ...(process.platform === "linux" ? ["--no-sandbox"] : []),
        "-r",
        join(__dirname, "leftOpenIdleHook.cjs"),
        ROOT,
        ...APP_ARGS,
      ],
      {
        stdio: ["ignore", openSync(`${out}.log`, "a"), openSync(`${out}.log`, "a")],
        env: launchEnvironment({
          ...homeEnv(home),
          INCARNAMIND_DATA_DIR: data,
          INCARNAMIND_TEST_HOOKS: "1",
          INCARNAMIND_TEST_AUDIO: "fake",
          INCARNAMIND_TEST_OWN_AI: ownAi,
          INCARNAMIND_TEST_AGENT_APPS: "[]",
          ...standIns(),
          ...extraEnv,
          LEFT_OPEN_IDLE_OUT: out,
          LEFT_OPEN_SETTLE_MS: "120000",
          LEFT_OPEN_IDLE_MS: String(IDLE_MS),
        }),
      },
    );
    const ended = new Promise<void>((done) => started.once("exit", () => done()));
    const lines = () =>
      existsSync(out) ? readFileSync(out, "utf8").split("\n").filter(Boolean) : [];
    const quiet = Date.now() + 160_000;
    await expect.poll(() => lines().length, { timeout: 60_000 }).toBeGreaterThan(0);
    await expect
      .poll(() => lines().some((line) => /"title":"(done|failed)"/.test(line)), {
        timeout: 2 * IDLE_MS + 8 * 60_000,
        intervals: [5_000],
      })
      .toBe(true);
    console.log(
      `CHANGED in the data folder while idle: ${JSON.stringify(await changedSince(data, quiet))}`,
    );
    console.log(
      `CHANGED in the home folder while idle: ${JSON.stringify(await changedSince(home, quiet))}`,
    );
    for (const line of lines()) console.log(JSON.stringify(JSON.parse(line), null, 1));
    await Promise.race([ended, new Promise((done) => setTimeout(done, 20_000))]);
    if (started.exitCode === null) started.kill("SIGKILL");
    expect(lines().at(-1)).toContain('"done"');
  });
