import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openDatabase } from "../src/core/storage";
import { translate } from "../src/shared/i18n";
import {
  createDataFolder,
  dismissChatSetup,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

const SAID = {
  en: {
    note: "Harbour budget",
    request: "What does the crane cost?",
    reply: "The lease of the crane is **41,250** a year, paid each quarter.",
    other: "Tide table",
    words: "crane quarter",
  },
  "zh-CN": {
    note: "港口预算",
    request: "吊车要多少钱？",
    reply: "吊车的租金是每年 **41,250** 元，按季度支付。",
    other: "潮汐表",
    words: "租金 季度",
  },
} as const;

let dataDir: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
});

for (const language of ["en", "zh-CN"] as const) {
  // protects=⌘K finds what was said in a Note's conversation and opens it at that turn; fails_when=a Note's conversation can't be found by its words, or opens elsewhere.
  test(`⌘K finds a Note's conversation by what was said in it, and opens it there (${language})`, async () => {
    const said = SAID[language];
    const first = await launchWithOwnAi(dataDir, { home });
    await dismissChatSetup(first.window);
    const pairing = await connectOwnAiStandIn(first.window);
    const mindId = await first.window.evaluate(
      async (title) =>
        (
          await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.createMind({
            title,
          })
        ).id,
      said.note,
    );
    await first.app.close();

    const conversation = randomUUID();
    const holds = randomUUID();
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    const when = (at: number) => new Date(Date.parse("2026-11-01T09:00:00Z") + at * 60_000);
    db.run(
      `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, created_at, updated_at)
       VALUES (?, ?, ?, 'session', ?, ?)`,
      [conversation, mindId, pairing, when(0).toISOString(), when(20).toISOString()],
    );
    db.run(
      `INSERT INTO own_ai_conversation_notes (id, conversation_id, mind_id, mind_title, touched_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), conversation, mindId, said.note, ...Array(3).fill(when(0).toISOString())],
    );
    for (let at = 0; at < 20; at++) {
      const asked = at === 3 ? said.request : `${said.other} ${at}`;
      const reply = at === 3 ? said.reply : "- 06:12\n".repeat(8);
      db.run(
        `INSERT INTO own_ai_turns (id, conversation_id, mind_id, mind_title, request, reply, outcome, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'landed', ?, ?)`,
        [
          at === 3 ? holds : randomUUID(),
          conversation,
          mindId,
          said.note,
          asked,
          reply,
          when(at).toISOString(),
          when(at).toISOString(),
        ],
      );
    }
    db.close();

    const { app, window } = await launchWithOwnAi(dataDir, { home });
    try {
      await setWindowSize(app, window, 1200, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const search = async () => {
        await window.keyboard.press("ControlOrMeta+k");
        await window.getByTestId("palette-search").fill(said.words);
      };
      await search();
      const group = window.locator('[data-testid="palette-group"][data-group="conversationText"]');
      await expect(group).toContainText(translate(language, "palette.group.conversationText"));
      const row = group.getByTestId("palette-item");
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(said.note);
      await expect(row).toContainText("41,250");
      await row.click();
      const turn = window.locator(`[data-turn-id="${holds}"]`).first();
      await expect(turn.getByText(said.request)).toBeInViewport({ ratio: 1 });
      await expect(turn.getByText("41,250")).toBeInViewport({ ratio: 1 });

      const turns = window.getByTestId("note-conversation-body");
      await turns.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
      await expect(turn).not.toBeInViewport();
      await search();
      await row.click();
      await expect(turn.getByText(said.request)).toBeInViewport({ ratio: 1 });
    } finally {
      await app.close();
    }
  });
}
