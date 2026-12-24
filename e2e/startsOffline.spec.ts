import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createDataFolder, launchApp, newMindAndType, removeDataFolder } from "./app";

const LOOPBACK = /^(?:127\.\d+\.\d+\.\d+|\[::1\]|localhost)(?::\d+)?$/;
const TYPED = "Teh harbour recieved thier letter";

// Windows checks spelling itself in the languages it has installed, and Chromium asked Google for a
// dictionary only in the others: German is one a test machine doesn't have.
for (const language of ["en-US", "de"]) {
  // protects=a start and writing in a Note ask nothing outside this computer for anything, Chromium's own requests (a spelling dictionary) included; fails_when=any session looks for an address that isn't loopback; no_claim=what the core's own Node requests reach.
  test(`a start and a misspelt word in a Note reach nothing outside this computer (${language})`, async () => {
    const dataDir = await createDataFolder();
    const logs = await mkdtemp(join(tmpdir(), "incarnamind-net-"));
    const file = join(logs, "net.json");
    try {
      const { app, window } = await launchApp(dataDir, {
        switches: [`--log-net-log=${file}`, `--lang=${language}`],
      });
      await newMindAndType(window, TYPED);
      await expect(window.getByText(TYPED).first()).toBeVisible();
      // A request made at the start is in the log within a second or two.
      await window.waitForTimeout(3000);
      await app.close();
      const log = await readFile(file, "utf8");
      expect(log).toContain("URL_REQUEST");
      const hosts = [...log.matchAll(/"(?:https?|wss?):\/\/([^/"?#\s]+)/g)].map(
        (found) => found[1] ?? "",
      );
      expect([...new Set(hosts)].filter((host) => !LOOPBACK.test(host))).toEqual([]);
    } finally {
      await removeDataFolder(dataDir);
      await rm(logs, { recursive: true, force: true });
    }
  });
}
