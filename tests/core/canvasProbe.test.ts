import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { CanvasLoadProbe } from "../../src/core/adapters";
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder } from "../helpers/core";
import { replyingModel } from "../helpers/models";

interface Published {
  canvasId: string;
  version: number;
  errors?: string[];
  errorNote?: string;
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

describe("Unseen Canvas load probe on publish_canvas and update_canvas", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("reports up to three 200-char uncaught errors with a plain fix line, and omits them when clean", async () => {
    const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
    let nextErrors: string[] = [];
    const seenUrls: string[] = [];
    let servedInProbe = "";
    let writeDuringProbe: unknown = "not-called";
    const canvasProbe: CanvasLoadProbe = {
      async probe(url) {
        seenUrls.push(url);
        const host = new URL(url).hostname;
        const page = await core.serveCanvas(host, "/");
        servedInProbe = new TextDecoder().decode(page?.bytes);
        writeDuringProbe = core.writeCanvasStorage(host, {
          clear: false,
          changes: [["leaked", "from-probe"]],
        });
        return nextErrors;
      },
    };
    const { core } = await startAgentsCore(replyingModel(), { canvasFiles, canvasProbe });
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [NOT_IN_A_FOLDER_ID],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    // Broken page: capped at 3 errors, each <= 200 chars, with one plain line.
    const longError = `Uncaught SyntaxError: ${"x".repeat(250)}`;
    nextErrors = [
      "Uncaught SyntaxError: Identifier 'top' has already been declared",
      longError,
      "Uncaught ReferenceError:\n  foo is not defined",
      "Uncaught TypeError: fourth error must be dropped",
    ];
    const published = structured<Published>(
      await agent.callTool({
        name: "publish_canvas",
        arguments: { title: "Chart", html: "<!doctype html><script>const top = 1;</script>" },
      }),
    );
    expect(published.errors).toEqual([
      "Uncaught SyntaxError: Identifier 'top' has already been declared",
      longError.slice(0, 200),
      "Uncaught ReferenceError: foo is not defined",
    ]);
    expect(published.errorNote).toBe(translate("en", "agents.canvas.loadErrors"));
    expect(servedInProbe).toContain("WRITABLE=false");
    expect(writeDuringProbe).toBeNull();
    // Probe showing is forgotten as soon as the probe completes.
    const probeHost = new URL(seenUrls[0] ?? "").hostname;
    expect(core.canvasShowing(probeHost)).toBeNull();

    // Save real user data into the Canvas before update_canvas.
    const liveHost = new URL((await core.showCanvas(published.canvasId)).url).hostname;
    expect(
      core.writeCanvasStorage(liveHost, {
        clear: false,
        changes: [["userSecret", "do-not-expose-to-probe"]],
      }),
    ).toMatchObject({ ok: true });

    // Clean update_canvas: answer stays without errors/errorNote, and probe never receives user storage.
    nextErrors = [];
    const updated = structured<Published>(
      await agent.callTool({
        name: "update_canvas",
        arguments: {
          canvasId: published.canvasId,
          version: 1,
          html: "<!doctype html><p>Fixed</p>",
        },
      }),
    );
    expect(updated.version).toBe(2);
    expect("errors" in updated).toBe(false);
    expect("errorNote" in updated).toBe(false);
    expect(servedInProbe).not.toContain("do-not-expose-to-probe");

    // User's saved storage is still intact for real showings.
    const afterHost = new URL((await core.showCanvas(published.canvasId)).url).hostname;
    const afterHtml = new TextDecoder().decode((await core.serveCanvas(afterHost, "/"))?.bytes);
    expect(afterHtml).toContain("do-not-expose-to-probe");
    expect(afterHtml).not.toContain("from-probe");

    await agent.close();
    await core.close();
  });

  it("answers cleanly when the host supplies no canvasProbe adapter or the probe throws", async () => {
    const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
    const { core } = await startAgentsCore(replyingModel(), {
      canvasFiles,
      canvasProbe: {
        probe: async () => {
          throw new Error("probe crashed");
        },
      },
    });
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [NOT_IN_A_FOLDER_ID],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const published = structured<Published>(
      await agent.callTool({
        name: "publish_canvas",
        arguments: { title: "Safe", html: "<!doctype html><p>Ok</p>" },
      }),
    );
    expect("errors" in published).toBe(false);
    expect("errorNote" in published).toBe(false);
    await agent.close();
    await core.close();
  });
});
