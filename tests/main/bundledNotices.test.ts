import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPackage } from "@electron/asar";
import { afterEach, describe, expect, test } from "vitest";
import {
  bundledNoticeProblems,
  findPackageDir,
  formatBundledNotices,
  readPackageNotice,
} from "../../scripts/bundledNotices.mjs";

const REPO_ROOT = resolve(__dirname, "../..");
const CHECK_PACKAGE = fileURLToPath(new URL("../../scripts/check-package.mjs", import.meta.url));

const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("third-party licence notices for bundled packages", () => {
  test("reads licence texts from installed packages, including those without a LICENSE file", () => {
    for (const pkg of [
      "react",
      "react-dom",
      "@tiptap/core",
      "docx-preview",
      "jszip",
      "highlight.js",
      "lowlight",
      "motion",
      "zustand",
      "@floating-ui/dom",
      "@fontsource/jetbrains-mono",
      "katex",
      "@sentry/server-utils",
    ]) {
      const dir = join(REPO_ROOT, "node_modules", pkg);
      const entry = readPackageNotice(dir);
      expect(entry.name).toBe(pkg);
      expect(entry.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(entry.license).not.toBe("Unknown");
      expect(entry.text.length, `${pkg} licence text`).toBeGreaterThanOrEqual(20);
    }
  });

  test("findPackageDir resolves nested modules and Vite virtual/query ids to their package root", () => {
    const reactFile = join(REPO_ROOT, "node_modules", "react", "index.js");
    expect(findPackageDir(reactFile, REPO_ROOT)).toBe(join(REPO_ROOT, "node_modules", "react"));
    expect(findPackageDir(`\0${reactFile}?commonjs-es-import`, REPO_ROOT)).toBe(
      join(REPO_ROOT, "node_modules", "react"),
    );
    expect(
      findPackageDir(
        "../../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2",
        join(REPO_ROOT, "src/renderer"),
      ),
    ).toBe(join(REPO_ROOT, "node_modules", "@fontsource", "jetbrains-mono"));
    expect(findPackageDir(join(REPO_ROOT, "src/renderer/src/App.tsx"), REPO_ROOT)).toBeNull();
  });

  test("bundledNoticeProblems accepts a complete notice and flags missing entries or empty sections", () => {
    const entries = [
      readPackageNotice(join(REPO_ROOT, "node_modules", "react")),
      readPackageNotice(join(REPO_ROOT, "node_modules", "zustand")),
    ];
    const manifest = entries.map(({ name, version }) => ({ name, version }));
    const notice = formatBundledNotices(entries);

    expect(bundledNoticeProblems(notice, manifest)).toEqual([]);
    expect(bundledNoticeProblems(notice.replaceAll("\n", "\r\n"), manifest)).toEqual([]);
    expect(bundledNoticeProblems(notice, [])).toEqual([
      "out/bundled-packages.json lists no bundled packages",
    ]);

    const missingBullet = notice.replace(/^- zustand .*\n/m, "");
    expect(bundledNoticeProblems(missingBullet, manifest)).toEqual([
      `notices/bundled.txt doesn't list zustand ${entries[1]?.version}`,
    ]);

    const reactHeading = `${"=".repeat(80)}\nreact ${entries[0]?.version}\n${"=".repeat(80)}\n`;
    const start = notice.indexOf(reactHeading);
    const nextBar = notice.indexOf(`\n${"=".repeat(80)}\n`, start + reactHeading.length);
    const emptied = notice.slice(0, start + reactHeading.length) + notice.slice(nextBar);
    expect(bundledNoticeProblems(emptied, manifest)).toEqual([
      `notices/bundled.txt has no licence text for react ${entries[0]?.version}`,
    ]);
  });

  test("check-package fails when a bundled package is missing from notices/bundled.txt", async () => {
    const root = await mkdtemp(join(tmpdir(), "incarnamind-bundled-notices-"));
    tempDirs.push(root);

    const reactEntry = readPackageNotice(join(REPO_ROOT, "node_modules", "react"));
    const zustandEntry = readPackageNotice(join(REPO_ROOT, "node_modules", "zustand"));
    const manifest = [reactEntry, zustandEntry].map(({ name, version, license }) => ({
      name,
      version,
      license,
    }));

    const appDir = join(root, "app");
    await mkdir(join(appDir, "out"), { recursive: true });
    await writeFile(join(appDir, "package.json"), "{}");
    await writeFile(join(appDir, "out", "bundled-packages.json"), JSON.stringify(manifest));

    const resources = join(root, "dist", "mac-arm64", "IncarnaMind.app", "Contents", "Resources");
    await mkdir(join(resources, "notices"), { recursive: true });
    await createPackage(appDir, join(resources, "app.asar"));

    const bundledFailures = () => {
      const { stderr } = spawnSync(process.execPath, [CHECK_PACKAGE, join(root, "dist")], {
        encoding: "utf8",
      });
      return stderr.split("\n").filter((line) => /bundled\.txt|bundled-packages\.json/.test(line));
    };

    // Missing notices/bundled.txt fails.
    expect(bundledFailures()).toEqual([
      `FAIL: ${join(resources, "app.asar")} is missing notices/bundled.txt beside it`,
    ]);

    // Notice missing zustand fails naming zustand.
    await writeFile(join(resources, "notices", "bundled.txt"), formatBundledNotices([reactEntry]));
    expect(bundledFailures()).toEqual([
      `FAIL: ${join(resources, "app.asar")}: notices/bundled.txt doesn't list zustand ${zustandEntry.version}`,
      `FAIL: ${join(resources, "app.asar")}: notices/bundled.txt has no licence text for zustand ${zustandEntry.version}`,
    ]);

    // Notice containing both packages passes the bundled-notices check.
    await writeFile(
      join(resources, "notices", "bundled.txt"),
      formatBundledNotices([reactEntry, zustandEntry]),
    );
    expect(bundledFailures()).toEqual([]);
  });
});
