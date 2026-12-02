import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Locator, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { callTool } from "./canvases";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * An outside agent takes a row out of a Note's table, changes a cell and adds a row, in one call
 * (#3958). The change applies at once, as an outside app's does (#3839): the table as asked, every
 * other cell as it was with its Citation. One Undo puts the table back exactly as it was. The home
 * folder is a temporary one.
 */

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
});

/** Each row's cells as the User reads them, with the Citations in it. */
const rowsOf = (table: Locator) =>
  table.locator("tr").evaluateAll((rows) =>
    rows.map((row) =>
      [...row.querySelectorAll("th, td")].map((cell) => ({
        words: (cell.textContent ?? "").trim(),
        cites: cell.querySelectorAll(".citation-marker").length,
      })),
    ),
  );

test("an agent's rows and cell land in a Note's table in one call, every other cell untouched, and one Undo puts it back", async () => {
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await dismissChatSetup(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1280, 900);
    const costs = join(sources, "Fuel.md");
    await writeFile(
      costs,
      "# Fuel\n\nFuel cost 2.7 million in 2025.\n\nFuel cost 3.1 million in 2026.\n",
    );
    const harbour = await window.evaluate(async (path) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "Ferries." });
      await bridge.addDocuments([path], { groupId: folder.id });
      return folder.id;
    }, costs);
    await expectReadyDocuments(window, 1);
    await acceptPlainTextKeys(window);
    const launch = await window.evaluate(async (folderId) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setAgentsEnabled(true);
      return (
        await bridge.connectAgent({ name: "Ferry agent", folderIds: [folderId], propose: true })
      ).launch;
    }, harbour);
    const agent = new Client({ name: "test-agent", version: "1.0.0" });
    await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
    try {
      const found = await callTool<{ passages: { passageId: string }[] }>(agent, "search", {
        query: "fuel cost million",
      });
      const passageId = found.passages[0]?.passageId;
      const cited = await callTool<{ citations: { cite: string | null }[] }>(agent, "cite", {
        citations: [
          { passageId, quote: "Fuel cost 2.7 million in 2025" },
          { passageId, quote: "Fuel cost 3.1 million in 2026" },
        ],
      });
      const [before, now] = cited.citations.map((each) => each.cite ?? "");
      const made = await callTool<{ mindId: string }>(agent, "create_mind", {
        title: "Fuel report",
        markdown: [
          `Harbour ferries burned more marine diesel in 2026 than in any year before ${now}.`,
          "",
          "| Year | Fuel (million) |",
          "|---|---|",
          "| 2024 | 2.5 |",
          `| 2025 | 2.7 ${before} |`,
          `| 2026 | 3.4 ${now} |`,
        ].join("\n"),
      });
      await pointAndClick(
        window,
        window.getByTestId("mind-list-item").filter({ hasText: "Fuel report" }),
      );
      const editor = window.getByTestId("mind-editor");
      const table = editor.locator("table");
      const asRead = [
        [
          { words: "Year", cites: 0 },
          { words: "Fuel (million)", cites: 0 },
        ],
        [
          { words: "2024", cites: 0 },
          { words: "2.5", cites: 0 },
        ],
        [
          { words: "2025", cites: 0 },
          { words: expect.stringContaining("2.7"), cites: 1 },
        ],
        [
          { words: "2026", cites: 0 },
          { words: expect.stringContaining("3.4"), cites: 1 },
        ],
      ];
      await expect.poll(() => rowsOf(table)).toEqual(asRead);

      /** The table sent back to its name: 2024 out, 2026's figure changed, 2027 added. */
      const send = async () => {
        const read = await callTool<{ version: string; markdown: string }>(agent, "read_mind", {
          mindId: made.mindId,
          named: true,
        });
        const name = /^(¶\d+) \(table, \d+ rows\)$/m.exec(read.markdown)?.[1];
        const rows = read.markdown
          .split("\n")
          .filter((line) => line.startsWith("| "))
          .map((line) => line.replace(/¶\d+ /g, ""));
        expect(rows).toHaveLength(5);
        const [heading = "", rule = "", , kept = "", changed = ""] = rows;
        return callTool<{ status: string; waiting: number }>(agent, "propose_changes", {
          mindId: made.mindId,
          version: read.version,
          changes: [
            {
              paragraph: name,
              text: [heading, rule, kept, changed.replace("3.4", "3.1"), "| 2027 | 3.3 |"].join(
                "\n",
              ),
            },
          ],
        });
      };
      const asked = [
        asRead[0],
        asRead[2],
        [
          { words: "2026", cites: 0 },
          { words: expect.stringContaining("3.1"), cites: 1 },
        ],
        [
          { words: "2027", cites: 0 },
          { words: "3.3", cites: 0 },
        ],
      ];
      const line = editor.getByTestId("applied-line");

      expect(await send()).toMatchObject({ status: "applied" });
      await expect.poll(() => rowsOf(table)).toEqual(asked);
      await expect(table.locator("del, ins, .proposal-node")).toHaveCount(0);
      await pointAndClick(window, line.getByTestId("applied-undo"));
      await expect.poll(() => rowsOf(table)).toEqual(asRead);
      await expect(line).toHaveCount(0);

      expect(await send()).toMatchObject({ status: "applied" });
      await expect.poll(() => rowsOf(table)).toEqual(asked);
    } finally {
      await agent.close();
    }
  } finally {
    await app.close();
  }
});
