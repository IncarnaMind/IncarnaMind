import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");

describe("packaged Orca MIT NOTICE (#4088 #4)", () => {
  // protects=root NOTICE carries Orca's MIT licence and electron-builder.yml copies it in top-level extraResources so macOS, Windows, and Linux builds all ship it; fails_when=NOTICE is missing from extraResources or lacks Orca's copyright
  it("ships root NOTICE in electron-builder top-level extraResources for all platforms", async () => {
    const notice = await readFile(join(ROOT, "NOTICE"), "utf8");
    expect(notice).toContain("Copyright (c) 2026 Lovecast Inc.");
    expect(notice).toContain("4ecbd2556f032f4e586e661282b3524c8814c915");
    expect(notice).toContain("MIT License");

    const builder = await readFile(join(ROOT, "electron-builder.yml"), "utf8");
    const topExtra = builder.slice(
      builder.indexOf("extraResources:"),
      builder.indexOf("asarUnpack:"),
    );
    expect(topExtra).toMatch(/from:\s*NOTICE\b/);
  });
});
