import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, expect, type TestInfo, test } from "@playwright/test";
import * as Y from "yjs";
import type { CoreBridge } from "../src/core/api";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  checkCard,
  checkNote,
  createDataFolder,
  launchApp,
  markShownFor,
  mindNode,
  motionSettled,
  noteCheck,
  openCardMenu,
  openExample,
  openPrivacySettings,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

let dataDir: string;
let app: ElectronApplication | null = null;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
});

async function launch(testInfo: TestInfo, language: "en" | "zh-CN", examples = false) {
  const bin = await realpath(await createDataFolder());
  const modeFile = join(bin, "mode");
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
  await writeFile(modeFile, "check");
  const launched = await launchApp(dataDir, {
    ownAi: join(bin, "claude"),
    examples,
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
  });
  app = launched.app;
  const window = launched.window;
  await setWindowSize(launched.app, window, 900, 760);
  await acceptPlainTextKeys(window);
  await setLanguage(window, language);
  const seen: Record<string, unknown> = {};
  const save = () => writeFile(testInfo.outputPath("seen.json"), JSON.stringify(seen, null, 2));
  const step = async (name: string, body: () => Promise<unknown>) => {
    try {
      seen[name] = await body();
    } catch (error) {
      seen[name] = `STEP FAILED: ${String(error).slice(0, 400)}`;
    }
    await save();
  };
  const shot = async (name: string) => {
    await motionSettled(window).catch(() => undefined);
    await window.screenshot({
      path: testInfo.outputPath(`${name}-${language}-900.png`),
      animations: "disabled",
    });
  };
  const pairing = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const after = await bridge.setOwnAiProgram("claude-code", true);
    return after.pairings.find((each) => each.client === "claude-code")?.id ?? "";
  });
  return { window, bin, step, shot, pairing, save, seen };
}

for (const language of ["en", "zh-CN"] as const) {
  test(`stills #4292 ${language}: unfiled Note card, chip and card line`, async () => {
    const testInfo = test.info();
    test.setTimeout(500_000);
    const sources = await mkdtemp(join(tmpdir(), "incarnamind-4292-stills-"));
    const p = await launch(testInfo, language);
    const { window, step, shot, seen } = p;
    const pane = () => window.locator('[data-testid="tab-group"][data-focused]');
    try {
      const texts: Record<string, string> = {
        Harbour: "The 07:40 crossing leaves the harbour late most weeks.\n",
        Desert: "The desert beacon runs on solar panels year round.\n",
        Loose: "The loose memo says the ferry fare rose to 4 pounds.\n",
        Blank: "   \n",
      };
      const paths: Record<string, string> = {};
      for (const [name, text] of Object.entries(texts)) {
        paths[name] = join(sources, `${name}.txt`);
        await writeFile(paths[name] ?? "", text);
      }
      const ids = await window.evaluate(async (paths) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const harbour = await bridge.createLibraryGroup({ name: "Harbour pack", description: "" });
        const other = await bridge.createLibraryGroup({ name: "Other pack", description: "" });
        await bridge.addDocuments([paths.Harbour ?? "", paths.Blank ?? ""], {
          groupId: harbour.id,
        });
        await bridge.addDocuments([paths.Desert ?? ""], { groupId: other.id });
        await bridge.addDocuments([paths.Loose ?? ""]);
        const docs = await bridge.listDocuments();
        const by = (name: string) => docs.find((each) => each.name === name)?.id ?? "";
        return {
          harbour: harbour.id,
          harbourDoc: by("Harbour"),
          blankDoc: by("Blank"),
        };
      }, paths);
      await window.waitForTimeout(4000);
      const noteWith = async (
        title: string,
        folderId: string | null,
        scope: unknown,
        sentences = ["The 07:40 crossing leaves the harbour late most weeks."],
      ) => {
        const ydoc = new Y.Doc();
        for (const sentence of sentences) {
          const text = new Y.XmlText();
          text.insert(0, sentence);
          ydoc
            .getXmlFragment("blocks")
            .push([mindNode("paragraph", { id: crypto.randomUUID() }, [text])]);
        }
        const update = Array.from(Y.encodeStateAsUpdate(ydoc));
        const id = await window.evaluate(
          async ({ title, folderId, scope, update }) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const mind = await bridge.createMind({
              title,
              folderId,
              ...(scope ? { scope: scope as never } : {}),
            });
            await bridge.applyMindUpdate(mind.id, new Uint8Array(update));
            await bridge.closeMind(mind.id);
            return mind.id;
          },
          { title, folderId, scope, update },
        );
        await openFromAllByKey(window, `mind:${id}`);
        await expect(noteCheck(pane())).toBeVisible({ timeout: 15_000 });
        await window.waitForTimeout(1200);
        return id;
      };
      const marksLanded = () =>
        expect(pane().getByTestId("claim-mark").first()).toBeVisible({ timeout: 90_000 });

      await step("unfiled Note, AI given one Folder", async () => {
        await window.evaluate(
          async ({ pairing, harbour }) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateAgent(
              pairing,
              { folderIds: [harbour] },
            ),
          { pairing: p.pairing, harbour: ids.harbour },
        );
        await writeFile(join(p.bin, "mode"), "check-reply-mixed");
        await noteWith("Unfiled plan", null, null, [
          "The 07:40 crossing leaves the harbour late most weeks.",
          "The second ferry ramp opens in 2029.",
          "The crossing is late most weeks because freight vans are loaded first.",
        ]);
        await shot("a1-unfiled-note");
        const card = await checkCard(window, pane());
        await window.waitForTimeout(1500);
        await shot("a1b-unfiled-card-before");
        seen.readyCard = (await card.textContent())?.replace(/\s+/g, " ").slice(0, 300);
        await checkNote(window, pane());
        await expect(card.getByTestId("check-card-head").first()).toHaveAttribute(
          "data-stage",
          /done|clean/,
          { timeout: 90_000 },
        );
        await window.waitForTimeout(1500);
        await shot("a2-unfiled-card");
        const body = card.locator(".check-card-body").first();
        const fits = await body
          .evaluate((element) => element.scrollHeight <= element.clientHeight + 1)
          .catch(() => null);
        const text = (await card.textContent())?.replace(/\s+/g, " ").slice(0, 400);
        await window.keyboard.press("Escape");
        await writeFile(join(p.bin, "mode"), "check");
        return { fits, text };
      });

      await step("chosen scope with one Document left out", async () => {
        await window.evaluate(
          async ({ pairing }) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateAgent(
              pairing,
              { folderIds: ["all"] },
            ),
          { pairing: p.pairing },
        );
        await noteWith("Scoped plan", ids.harbour, {
          folderIds: [],
          tagIds: [],
          documentIds: [ids.harbourDoc, ids.blankDoc],
        });
        await shot("b1-chip-not-read");
        const chip = pane().getByTestId("note-ask-scope-chip").first();
        const chipText = await chip.textContent();
        const chipTitle = await chip.getAttribute("title");
        await checkNote(window, pane());
        await marksLanded();
        const mark = pane().getByTestId("claim-mark").first();
        await markShownFor(window, mark);
        await pointAndClick(window, mark);
        const card = window.getByTestId("claim-card");
        await expect(card).toBeVisible();
        await window.waitForTimeout(500);
        await shot("b2-card-not-read");
        const face = (await card.textContent())?.replace(/\s+/g, " ");
        const menu = await openCardMenu(window, card);
        const about = await menu.getByTestId("claim-about").textContent();
        await window.keyboard.press("Escape");
        return { chipText, chipTitle, face, about: about?.replace(/\s+/g, " ") };
      });
    } finally {
      await p.save();
      await rm(sources, { recursive: true, force: true });
      await removeDataFolder(p.bin);
    }
  });

  test(`stills #4292 ${language}: example Note paused, Privacy and Settings rows`, async () => {
    const testInfo = test.info();
    test.setTimeout(400_000);
    const p = await launch(testInfo, language, true);
    const { window, step, shot } = p;
    try {
      await step("example Note, Local mode", async () => {
        await window.evaluate(async () =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(true),
        );
        await openExample(window);
        await window.waitForTimeout(1500);
        await shot("c1-example-paused");
        await window.evaluate(async () =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(false),
        );
      });
      await step("Privacy, agreement taken back", async () => {
        await window.evaluate(
          async ({ pairing }) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.revokeConsent(
              "hosted-agents",
              `agent:${pairing}`,
            ),
          { pairing: p.pairing },
        );
        await setLanguage(window, "en");
        await openPrivacySettings(window);
        await setLanguage(window, language);
        await window.waitForTimeout(1000);
        await shot("d1-privacy-taken-back");
        await window.keyboard.press("Escape");
      });
      await step("Settings › AI, program missing", async () => {
        await rm(join(p.bin, "claude"), { force: true });
        await window.evaluate(async () =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getAgents(),
        );
        await setLanguage(window, "en");
        await openSettings(window, "ai");
        await setLanguage(window, language);
        await window.waitForTimeout(1500);
        const missing = window.getByTestId("agent-pairing-missing").first();
        await missing.scrollIntoViewIfNeeded().catch(() => undefined);
        await shot("d2-settings-program-missing");
        return missing.textContent();
      });
    } finally {
      await p.save();
      await removeDataFolder(p.bin);
    }
  });
}
