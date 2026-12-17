import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, expect, test } from "@playwright/test";
import * as Y from "yjs";
import { ALL_SHARED_ID, type CoreBridge, NOT_IN_A_FOLDER_ID } from "../src/core/api";
import { allItem, openAll, openFromAllByKey, showAllAs } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  createDataFolder,
  launchApp,
  mindNode,
  openExample,
  openPrivacySettings,
  releaseReading,
  pointAndClick,
  removeDataFolder,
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

test("probe #4292 on main: what the screen shows", async ({}, testInfo) => {
  test.setTimeout(600_000);
  const seen: Record<string, unknown> = {};
  const step = async (name: string, body: () => Promise<unknown>) => {
    try {
      seen[name] = await body();
    } catch (error) {
      seen[name] = `STEP FAILED: ${String(error).slice(0, 400)}`;
    }
    await writeFile(testInfo.outputPath("seen.json"), JSON.stringify(seen, null, 2));
  };
  const sources = await mkdtemp(join(tmpdir(), "incarnamind-4292-probe-"));
  const bin = await realpath(await createDataFolder());
  const modeFile = join(bin, "mode");
  try {
    await writeFile(
      join(bin, "claude"),
      `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
    );
    await chmod(join(bin, "claude"), 0o755);
    await writeFile(modeFile, "check");
    const files = {
      Harbour: "The 07:40 crossing leaves the harbour late most weeks.\n",
      Estuary: "Commuters miss the 08:15 train when the ferry is delayed.\n",
      Desert: "The desert beacon runs on solar panels year round.\n",
      Loose: "The loose memo says the ferry fare rose to 4 pounds.\n",
    };
    const paths = await Promise.all(
      Object.entries(files).map(async ([name, text]) => {
        const path = join(sources, `${name}.txt`);
        await writeFile(path, text);
        return path;
      }),
    );
    const launched = await launchApp(dataDir, {
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
    });
    app = launched.app;
    const window = launched.window;
    await setWindowSize(launched.app, window, 900, 760);
    await acceptPlainTextKeys(window);
    await addDocuments(window, paths);
    const blankPath = join(sources, "Blank.txt");
    await writeFile(blankPath, "   \n");
    await window.evaluate(
      async (path) => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addDocuments([path]),
      blankPath,
    );
    await window.waitForTimeout(3000);
    const shot = async (name: string) =>
      window.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: "disabled" });
    const pane = () => window.locator('[data-testid="tab-group"][data-focused]');
    const lines = async () =>
      window.evaluate(() =>
        [
          ...document.querySelectorAll(
            '[role="status"], [data-testid$="-problem"], [data-testid*="no-ai"], [data-testid*="scope-outside"], [data-testid="error-notice"], [data-testid="copied-line"], [data-testid*="cant-read"], [data-testid="example-line"], [data-testid*="scope-chip"], [data-testid="checks-problem"]',
          ),
        ]
          .filter((el) => (el as HTMLElement).offsetParent !== null)
          .map(
            (el) =>
              `${el.getAttribute("data-testid") ?? el.getAttribute("role")}: ${(el.textContent ?? "").trim().slice(0, 200)}`,
          ),
      );

    const ids = await window.evaluate(async (NIF) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const harbour = await bridge.createLibraryGroup({ name: "Harbour pack", description: "" });
      const other = await bridge.createLibraryGroup({ name: "Other pack", description: "" });
      const docs = await bridge.listDocuments();
      const by = (name: string) => docs.find((each) => each.name === name)?.id ?? "";
      await bridge.moveToFolder({
        documentIds: [by("Harbour"), by("Estuary"), by("Blank")],
        mindIds: [],
        folderId: harbour.id,
      });
      await bridge.moveToFolder({ documentIds: [by("Desert")], mindIds: [], folderId: other.id });
      const tag = await bridge.createTag({ name: "Ferries" });
      const after = await bridge.setOwnAiProgram("claude-code", true);
      const cc = after.pairings.find((each) => each.client === "claude-code");
      if (!cc) throw new Error("no pairing");
      await bridge.updateAgent(cc.id, { folderIds: [harbour.id] });
      void NIF;
      return {
        harbour: harbour.id,
        other: other.id,
        tag: tag.id,
        pairing: cc.id,
        harbourDoc: by("Harbour"),
        estuaryDoc: by("Estuary"),
        desertDoc: by("Desert"),
        looseDoc: by("Loose"),
        blankDoc: by("Blank"),
        docs: docs.map((d) => ({
          name: d.name,
          status: (d as { status?: string }).status ?? null,
        })),
      };
    }, NOT_IN_A_FOLDER_ID);
    seen.ids = ids;

    const noteWith = async (title: string, folderId: string | null, scope: unknown) => {
      const doc = new Y.Doc();
      const text = new Y.XmlText();
      text.insert(0, "The 07:40 crossing leaves the harbour late most weeks.");
      doc
        .getXmlFragment("blocks")
        .push([mindNode("paragraph", { id: crypto.randomUUID() }, [text])]);
      const update = Array.from(Y.encodeStateAsUpdate(doc));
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
      await expect(pane().getByTestId("note-ask-input")).toBeVisible({ timeout: 15_000 });
      await window.waitForTimeout(800);
      return id;
    };
    const sendBox = async () => {
      const box = await pane().getByTestId("note-ask-send").boundingBox();
      const input = await pane().getByTestId("note-ask-box").boundingBox();
      return { send: box, box: input };
    };

    // C1.1 and C2.5: a Note in Harbour scoped to a Folder its AI wasn't given.
    await step("C1.1 scoped to Other pack (not given)", async () => {
      await noteWith("Outside scope", ids.harbour, {
        folderIds: [ids.other],
        tagIds: [],
        documentIds: [],
      });
      await shot("c11-outside-900");
      const withLine = await sendBox();
      await pane().getByTestId("note-ask-input").click();
      await window.keyboard.type("What changed");
      const typing = await sendBox();
      return { lines: await lines(), withLine, typing };
    });
    await step("C2.5 same box with no outside scope", async () => {
      await noteWith("Inside scope", ids.harbour, {
        folderIds: [ids.harbour],
        tagIds: [],
        documentIds: [],
      });
      return { lines: await lines(), box: await sendBox() };
    });

    // C1.2 and C2.2: deleted, blank and walled items in a Note's scope.
    await step("C1.2 chosen Document deleted", async () => {
      const id = await noteWith("Deleted doc", ids.harbour, {
        folderIds: [],
        tagIds: [],
        documentIds: [ids.harbourDoc, ids.estuaryDoc],
      });
      await window.evaluate(
        async (doc) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.deleteDocument(doc),
        ids.estuaryDoc,
      );
      await window.waitForTimeout(800);
      await shot("c12-deleted-doc-900");
      await checkNote(window, pane());
      await window.waitForTimeout(4000);
      return { id, lines: await lines() };
    });
    await step("C2.2 blank Document in scope", async () => {
      await noteWith("Blank in scope", ids.harbour, {
        folderIds: [],
        tagIds: [],
        documentIds: [ids.harbourDoc, ids.blankDoc],
      });
      await shot("c22-blank-900");
      return { lines: await lines() };
    });
    await step("C2.2 chosen Tag deleted", async () => {
      await noteWith("Deleted tag", ids.harbour, {
        folderIds: [],
        tagIds: [ids.tag],
        documentIds: [ids.harbourDoc],
      });
      await window.evaluate(
        async (tag) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.deleteTag(tag),
        ids.tag,
      );
      await window.waitForTimeout(800);
      await shot("c22-deleted-tag-900");
      return { lines: await lines() };
    });
    await step("C2.2 chosen Folder deleted", async () => {
      await noteWith("Deleted folder", ids.harbour, {
        folderIds: [ids.other],
        tagIds: [],
        documentIds: [],
      });
      await window.evaluate(
        async (other) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.deleteLibraryGroup(
            other,
          ),
        ids.other,
      );
      await window.waitForTimeout(800);
      await shot("c22-deleted-folder-900");
      return { lines: await lines() };
    });

    // B1: an unfiled Note with no scope, Check pressed, for three reaches.
    for (const [label, reach] of [
      ["Harbour only", [ids.harbour]],
      ["Harbour and Not in a Folder", [ids.harbour, NOT_IN_A_FOLDER_ID]],
      ["everything", [ALL_SHARED_ID]],
    ] as const) {
      await step(`B1 unfiled no scope, AI given ${label}`, async () => {
        await window.evaluate(
          async ({ pairing, reach }) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateAgent(
              pairing,
              { folderIds: [...reach] },
            ),
          { pairing: ids.pairing, reach },
        );
        await noteWith(`Unfiled ${label}`, null, null);
        const foot = await lines();
        await checkNote(window, pane()).catch(
          (e: unknown) => `checkNote: ${String(e).slice(0, 200)}`,
        );
        await window.waitForTimeout(5000);
        await shot(`b1-${label.replace(/\s+/g, "-")}-900`);
        return {
          foot,
          afterCheck: await lines(),
          marks: await pane().getByTestId("claim-mark").count(),
        };
      });
    }

    // C1.3 and C2.4: AI given only Not in a Folder, asked about an unfiled Document.
    await step("C1.3 Not in a Folder only, ask about Loose", async () => {
      await window.evaluate(
        async ({ pairing, NIF }) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateAgent(pairing, {
            folderIds: [NIF],
          }),
        { pairing: ids.pairing, NIF: NOT_IN_A_FOLDER_ID },
      );
      await openAll(window);
      await showAllAs(window, "list");
      await pointAndClick(window, allItem(window, "Loose").getByTestId("all-open"), {
        button: "right",
      });
      await window
        .getByTestId("document-file-actions")
        .filter({ visible: true })
        .getByTestId("document.ask")
        .click();
      await window.waitForTimeout(1200);
      await shot("c13-home-900");
      return {
        lines: await lines(),
        home: (await window.getByTestId("home").textContent())?.slice(0, 600),
        inputVisible: await window
          .getByTestId("home-ask-input")
          .isVisible()
          .catch(() => false),
      };
    });

    // B3: the example Note and a Note's foot under each paused state.
    await window.evaluate(
      async ({ pairing }) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateAgent(pairing, {
          folderIds: ["all"],
        }),
      { pairing: ids.pairing },
    );
    const paused: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      [
        "local mode",
        () =>
          window.evaluate(() =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(true),
          ),
        () =>
          window.evaluate(() =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(false),
          ),
      ],
      [
        "agreement taken back",
        () =>
          window.evaluate(
            (pairing) =>
              (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.revokeConsent(
                "hosted-agents",
                `agent:${pairing}`,
              ),
            ids.pairing,
          ),
        async () => undefined,
      ],
    ];
    for (const [label, set, unset] of paused) {
      await step(`B3 example Note, ${label}`, async () => {
        await set();
        await openExample(window);
        await window.waitForTimeout(1500);
        await shot(`b3-example-${label.replace(/\s+/g, "-")}-900`);
        const example = await lines();
        await noteWith(`Paused ${label}`, ids.harbour, null);
        await shot(`b3-note-${label.replace(/\s+/g, "-")}-900`);
        return { example, note: await lines() };
      });
      if (label === "agreement taken back") {
        await step("B4 Privacy page after agreement taken back", async () => {
          const page = await openPrivacySettings(window);
          await window.waitForTimeout(800);
          await shot("b4-privacy-900");
          const rows = await window.evaluate(() =>
            [
              ...document.querySelectorAll(
                '[data-testid="data-service"], [data-testid="data-flow"]',
              ),
            ].map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 300)),
          );
          await window.keyboard.press("Escape");
          return { rows, page: await page.count() };
        });
      }
      await unset();
    }

    // B3 and B4: the program missing from the computer.
    await step("B3 program missing", async () => {
      await rm(join(bin, "claude"), { force: true });
      await window.evaluate(async () =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getAgents(),
      );
      await openExample(window);
      await window.waitForTimeout(2500);
      await shot("b3-example-missing-900");
      const example = await lines();
      await noteWith("Program missing", ids.harbour, null);
      await shot("b3-note-missing-900");
      const note = await lines();
      const action = window.locator('[data-testid="note-foot-ask"] button').first();
      let opened = "";
      if ((await action.count()) > 0) {
        await action.click();
        await window.waitForTimeout(800);
        opened =
          (await window
            .getByTestId("settings-page-title")
            .first()
            .textContent()
            .catch(() => "")) ?? "";
        await shot("b4-missing-settings-900");
        await window.keyboard.press("Escape");
      }
      return { example, note, opened };
    });
  } finally {
    await writeFile(testInfo.outputPath("seen.json"), JSON.stringify(seen, null, 2));
    await rm(sources, { recursive: true, force: true });
    await removeDataFolder(bin);
  }
});

const LINES = `[role="status"], [data-testid$="-problem"], [data-testid*="no-ai"], [data-testid*="scope-outside"], [data-testid="error-notice"], [data-testid="copied-line"], [data-testid*="cant-read"], [data-testid="example-line"], [data-testid*="scope-chip"], [data-testid="checks-problem"], [data-testid="note-foot-ask"], [data-testid*="own-ai"], [data-testid*="check-line"], [data-testid="note-ask-input"]`;

async function launchProbe(
  testInfo: { outputPath: (name: string) => string },
  holdReading = false,
  examples = false,
) {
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
    holdReading,
    examples,
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
  });
  app = launched.app;
  const window = launched.window;
  await setWindowSize(launched.app, window, 900, 760);
  await acceptPlainTextKeys(window);
  const seen: Record<string, unknown> = {};
  const save = () => writeFile(testInfo.outputPath("seen.json"), JSON.stringify(seen, null, 2));
  const step = async (name: string, body: () => Promise<unknown>) => {
    try {
      seen[name] = await body();
    } catch (error) {
      seen[name] = `STEP FAILED: ${String(error).slice(0, 300)}`;
    }
    await save();
  };
  const shot = (name: string) =>
    window.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: "disabled" });
  const lines = () =>
    window.evaluate(
      (selector) =>
        [...document.querySelectorAll(selector)]
          .filter((el) => (el as HTMLElement).offsetParent !== null)
          .map(
            (el) =>
              `${el.getAttribute("data-testid") ?? el.getAttribute("role")}: ${(el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200)}`,
          )
          .filter((line) => !line.endsWith(": ")),
      LINES,
    );
  const pairing = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const after = await bridge.setOwnAiProgram("claude-code", true);
    return after.pairings.find((each) => each.client === "claude-code")?.id ?? "";
  });
  return { window, bin, step, shot, lines, pairing, seen, save };
}

test("probe #4292 on main: paused AI, example Note, Privacy page, program missing", async ({}, testInfo) => {
  test.setTimeout(400_000);
  const p = await launchProbe(testInfo, false, true);
  const { window, step, shot, lines } = p;
  let revokedAt: string | null = null;
  const bridgeCall = (name: "local" | "unlocal" | "revoke") =>
    window.evaluate(
      async ({ name, pairing }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        if (name === "local") await bridge.setLocalOnly(true);
        else if (name === "unlocal") await bridge.setLocalOnly(false);
        else return bridge.revokeConsent("hosted-agents", `agent:${pairing}`);
        return null;
      },
      { name, pairing: p.pairing },
    );
  try {
    await step("example, AI ready", async () => {
      await openExample(window);
      await window.waitForTimeout(1500);
      await shot("ex-ready-900");
      return lines();
    });
    await step("example, local mode", async () => {
      await bridgeCall("local");
      await window.waitForTimeout(1500);
      await shot("ex-local-900");
      return lines();
    });
    await bridgeCall("unlocal");
    await step("example, agreement taken back", async () => {
      revokedAt = await bridgeCall("revoke");
      await window.waitForTimeout(1500);
      await shot("ex-revoked-900");
      return lines();
    });
    await step("Privacy page, agreement taken back", async () => {
      await openPrivacySettings(window);
      await window.waitForTimeout(1000);
      await shot("privacy-revoked-900");
      const rows = await window.evaluate(() =>
        [...document.querySelectorAll('[data-testid="data-service"]')].map((el) =>
          (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
        ),
      );
      await window.keyboard.press("Escape");
      return rows;
    });
    await step("example, program missing", async () => {
      if (revokedAt)
        await window.evaluate(
          async ({ pairing, at }) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.restoreConsent(
              "hosted-agents",
              `agent:${pairing}`,
              at,
            ),
          { pairing: p.pairing, at: revokedAt },
        );
      await rm(join(p.bin, "claude"), { force: true });
      await window.evaluate(async () =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getAgents(),
      );
      await openExample(window);
      await window.waitForTimeout(2500);
      await shot("ex-missing-900");
      const shown = await lines();
      const action = window.locator('[data-testid="example-line"] ~ * button, [data-testid*="no-ai"] button').first();
      let opened = "";
      if ((await action.count()) > 0) {
        await action.click();
        await window.waitForTimeout(1000);
        opened =
          (await window.getByTestId("settings-page-title").first().textContent().catch(() => "")) ?? "";
        await shot("missing-settings-900");
      }
      return { shown, opened };
    });
  } finally {
    await p.save();
    await removeDataFolder(p.bin);
  }
});

test("probe #4292 on main: unfiled Note with a narrow AI, a Note inside a wall, a Document not read yet", async ({}, testInfo) => {
  test.setTimeout(400_000);
  const sources = await mkdtemp(join(tmpdir(), "incarnamind-4292-probe3-"));
  const p = await launchProbe(testInfo, true);
  const { window, step, shot, lines } = p;
  const pane = () => window.locator('[data-testid="tab-group"][data-focused]');
  try {
    const files = ["Harbour", "Desert", "Unread"].map((name) => join(sources, `${name}.txt`));
    for (const [i, path] of files.entries()) {
      await writeFile(path, ["The ferry leaves late.\n", "The tower flashes red.\n", "Fares rose.\n"][i] ?? "");
    }
    const ids = await window.evaluate(async (paths) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const harbour = await bridge.createLibraryGroup({ name: "Harbour pack", description: "" });
      const other = await bridge.createLibraryGroup({ name: "Other pack", description: "" });
      await bridge.addDocuments([paths[0] ?? ""], { groupId: harbour.id });
      await bridge.addDocuments([paths[1] ?? ""], { groupId: other.id });
      await bridge.addDocuments([paths[2] ?? ""], { groupId: harbour.id });
      const docs = await bridge.listDocuments();
      return {
        harbour: harbour.id,
        other: other.id,
        docs: docs.map((d) => ({ id: d.id, name: d.name })),
      };
    }, files);
    const doc = (name: string) => ids.docs.find((each) => each.name === name)?.id ?? "";
    const noteWith = async (title: string, folderId: string | null, scope: unknown) => {
      const ydoc = new Y.Doc();
      const text = new Y.XmlText();
      text.insert(0, "The ferry leaves late most weeks.");
      ydoc.getXmlFragment("blocks").push([mindNode("paragraph", { id: crypto.randomUUID() }, [text])]);
      const update = Array.from(Y.encodeStateAsUpdate(ydoc));
      const id = await window.evaluate(
        async ({ title, folderId, scope, update }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const mind = await bridge.createMind({ title, folderId, ...(scope ? { scope: scope as never } : {}) });
          await bridge.applyMindUpdate(mind.id, new Uint8Array(update));
          await bridge.closeMind(mind.id);
          return mind.id;
        },
        { title, folderId, scope, update },
      );
      await openFromAllByKey(window, `mind:${id}`);
      await window.waitForTimeout(1500);
      return id;
    };
    await step("not read yet, chosen in scope", async () => {
      await noteWith("Unread in scope", ids.harbour, {
        folderIds: [],
        tagIds: [],
        documentIds: [doc("Harbour"), doc("Unread")],
      });
      await shot("unread-scope-900");
      return { docs: ids.docs, lines: await lines() };
    });
    await releaseReading(app as ElectronApplication);
    await window.waitForTimeout(3000);
    for (const [label, reach] of [
      ["Harbour only", [ids.harbour]],
      ["Harbour and Not in a Folder", [ids.harbour, NOT_IN_A_FOLDER_ID]],
    ] as const) {
      await step(`B1 unfiled, AI given ${label}`, async () => {
        await window.evaluate(
          async ({ pairing, reach }) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateAgent(pairing, {
              folderIds: [...reach],
            }),
          { pairing: p.pairing, reach },
        );
        await noteWith(`Unfiled ${label}`, null, null);
        await shot(`b1-${label.replace(/\s+/g, "-")}-before-900`);
        const before = await lines();
        let pressed = "pressed";
        await checkNote(window, pane()).catch((e: unknown) => {
          pressed = `no Check: ${String(e).slice(0, 160)}`;
        });
        await window.waitForTimeout(5000);
        await shot(`b1-${label.replace(/\s+/g, "-")}-after-900`);
        return { before, pressed, after: await lines() };
      });
    }
    await step("Note inside a wall, scope outside it", async () => {
      await window.evaluate(
        async ({ pairing, harbour }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.updateAgent(pairing, { folderIds: ["all"] });
          await bridge.updateLibraryGroup(harbour, { name: "Harbour pack", description: "", keepInside: true });
        },
        { pairing: p.pairing, harbour: ids.harbour },
      );
      await noteWith("Walled with outside scope", ids.harbour, {
        folderIds: [ids.other],
        tagIds: [],
        documentIds: [],
      });
      await shot("wall-outside-900");
      const before = await lines();
      let pressed = "pressed";
      await checkNote(window, pane()).catch((e: unknown) => {
        pressed = `no Check: ${String(e).slice(0, 160)}`;
      });
      await window.waitForTimeout(5000);
      await shot("wall-outside-after-900");
      return { before, pressed, after: await lines() };
    });
  } finally {
    await p.save();
    await rm(sources, { recursive: true, force: true });
    await removeDataFolder(p.bin);
  }
});
