import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, onTestFinished, test } from "vitest";
import { ANTHROPIC_OAUTH } from "../../src/core/providers/claudeAccount/config";
import { COPILOT_PROFILES } from "../../src/core/providers/copilot/config";
import { bundle } from "../helpers/bundle";

const root = fileURLToPath(new URL("../..", import.meta.url));

const required = <T>(value: T | null | undefined): T => {
  if (!value) throw new Error("Tests build with the experimental sign-in routes on.");
  return value;
};

/** Each route's config module, and every text only its experimental profile holds, which nothing else may name. */
function routes(): { config: string; texts: string[] }[] {
  const claude = required(ANTHROPIC_OAUTH);
  const editor = required(COPILOT_PROFILES.editor);
  return [
    {
      config: "src/core/providers/claudeAccount/config.ts",
      texts: [
        claude.clientId,
        claude.authorizeUrl,
        claude.tokenUrl,
        ...(claude.redirect.kind === "page" ? [claude.redirect.uri] : []),
        ...(claude.request?.systemBlocks ?? []),
        ...Object.values(claude.request?.headers ?? {}),
      ],
    },
    {
      config: "src/core/providers/copilot/config.ts",
      texts: [
        editor.clientId,
        ...Object.values(editor.signInHeaders ?? {}),
        ...Object.values(editor.requestHeaders ?? {}),
        ...(editor.tokenExchange ? [editor.tokenExchange.url] : []),
        ...Object.values(editor.tokenExchange?.headers ?? {}),
      ],
    },
  ];
}

const bundled = (config: string, on: boolean) =>
  bundle(config, { __EXPERIMENTAL_SIGN_IN_ROUTES__: JSON.stringify(on) });

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("The experimental sign-in routes", () => {
  test("are in a bundle built with them, and not at all in one built without", async () => {
    for (const { config, texts } of routes()) {
      const withRoutes = await bundled(config, true);
      const without = await bundled(config, false);
      for (const text of texts) {
        expect(withRoutes, text).toContain(text);
        expect(without, text).not.toContain(text);
      }
    }
  });

  test("leave Copilot only IncarnaMind's own app in a build without them", async () => {
    const folder = await mkdtemp(join(tmpdir(), "copilot-config-"));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    const file = join(folder, "config.mjs");
    await writeFile(file, await bundled("src/core/providers/copilot/config.ts", false));
    const built: {
      COPILOT_PROFILES: Record<string, { clientId: string; experimental?: boolean }>;
    } = await import(pathToFileURL(file).href);

    expect(Object.keys(built.COPILOT_PROFILES)).toEqual(["own"]);
    expect(built.COPILOT_PROFILES.own).toMatchObject({ clientId: "Ov23liF4c8fKcl0K4ziJ" });
    expect(built.COPILOT_PROFILES.own?.experimental).toBeUndefined();
  });

  test("are named only in their config module", async () => {
    const all = routes();
    for (const file of await sourceFiles(join(root, "src"))) {
      const source = await readFile(file, "utf8");
      for (const { config, texts } of all) {
        if (relative(root, file) === config) continue;
        for (const text of texts) expect(source.includes(text), `${file}: ${text}`).toBe(false);
      }
    }
  });
});
