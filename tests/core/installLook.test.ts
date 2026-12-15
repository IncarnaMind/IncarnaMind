import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsCounts = { stat: 0, lstat: 0, readdir: 0 };

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    stat: (...args: Parameters<typeof real.stat>) => {
      fsCounts.stat++;
      return real.stat(...args);
    },
    lstat: (...args: Parameters<typeof real.lstat>) => {
      fsCounts.lstat++;
      return real.lstat(...args);
    },
    readdir: (...args: Parameters<typeof real.readdir>) => {
      fsCounts.readdir++;
      return real.readdir(...args);
    },
  };
});

import { createAgentSetup } from "../../src/core/agents/setup";

function makeSetup(options: {
  home: string;
  applications: readonly string[];
  commandFolders: () => Promise<readonly string[]>;
  platform: NodeJS.Platform;
  tempDir: string;
}) {
  return createAgentSetup({
    agents: {
      settings: () => ({ pairings: [], awaitingInstall: [], shimsOutOfDate: [] }),
      connect: async () => {
        throw new Error("unused");
      },
      connectAgain: async () => {
        throw new Error("unused");
      },
      putBack: () => {
        throw new Error("unused");
      },
      disconnect: async () => undefined,
      launch: async () => ({ command: "", args: [], env: {} }),
      rotateKey: async () => ({ command: "", args: [], env: {} }),
      launchFor: () => ({ command: "", args: [], env: {} }),
      created: () => [],
      recordCreated: () => undefined,
      announce: () => undefined,
      watch: () => undefined,
      held: () => [],
    },
    skills: {
      write: async () => undefined,
      has: () => false,
      recordedPaths: () => [],
      bringUpToDate: async () => undefined,
      remove: async () => "none",
      stateFor: () => ({ installed: false, outOfDate: false }),
      replaceEdited: async () => undefined,
    },
    home: options.home,
    applications: options.applications,
    commandFolders: options.commandFolders,
    platform: options.platform,
    tempDir: options.tempDir,
    shimScript: null,
    version: "0.1.0",
    openLink: null,
    openPath: null,
    say: (key) => key,
    reportError: () => undefined,
  });
}

describe("agent client install scan (#1741)", () => {
  const roots: string[] = [];

  afterEach(async () => {
    for (const dir of roots.splice(0)) {
      await chmod(dir, 0o755).catch(() => undefined);
      await rm(dir, { recursive: true, force: true });
    }
  });

  // protects=#1741: opening Settings -> AI on Windows does not flood libuv with tens of thousands of stat/lstat probes across PATH folders or duplicate concurrent scans; fails_when=clients() probes every command × folder × ending with stat/lstat or fails to coalesce concurrent calls
  it("lists each PATH folder once, coalesces concurrent clients() calls, and sees later installs", async () => {
    const root = await mkdtemp(join(tmpdir(), "im-install-look-"));
    roots.push(root);
    const home = join(root, "home");
    const apps = join(root, "apps");
    await mkdir(home, { recursive: true });
    await mkdir(apps, { recursive: true });

    const folders: string[] = [];
    for (let i = 0; i < 65; i++) {
      const dir = join(root, `path-${i}`);
      await mkdir(dir, { recursive: true });
      folders.push(dir);
    }
    folders.push(join(root, "missing-folder"));

    let folderCalls = 0;
    const setup = makeSetup({
      home,
      applications: [apps],
      commandFolders: async () => {
        folderCalls++;
        return folders;
      },
      platform: "win32",
      tempDir: root,
    });

    fsCounts.stat = 0;
    fsCounts.lstat = 0;
    fsCounts.readdir = 0;
    const [a, b, c] = await Promise.all([setup.clients(), setup.clients(), setup.clients()]);
    expect(folderCalls).toBe(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(a.every((client) => !client.installed)).toBe(true);
    // Single readdir pass per PATH folder + 6 editor extension dirs; no per-candidate PATH stat storm.
    expect(fsCounts.readdir).toBeLessThan(100);
    expect(fsCounts.stat + fsCounts.lstat).toBeLessThan(200);

    // A later scan after settlement picks up a newly installed command (case-insensitively on win32)
    // and still rejects a directory with a command's name.
    await mkdir(join(folders[0] ?? root, "claude.exe"));
    await writeFile(join(folders[10] ?? root, "CODEX.CMD"), "@echo off\r\n");
    const next = await setup.clients();
    expect(folderCalls).toBe(2);
    expect(next.find((each) => each.id === "claude-code")?.installed).toBe(false);
    expect(next.find((each) => each.id === "codex")?.installed).toBe(true);
  });

  // protects=#1741: Windows Store AppExecLink detection via lstat still works through the indexed PATH scan; fails_when=dangling AppExecLink entries are skipped or rejected
  it("still detects Windows Store AppExecLink-style symlinks via lstat", async () => {
    if (process.platform === "win32") return;
    const root = await mkdtemp(join(tmpdir(), "im-install-link-"));
    roots.push(root);
    const home = join(root, "home");
    const apps = join(root, "apps");
    const bin = join(root, "windows-apps");
    await mkdir(home, { recursive: true });
    await mkdir(apps, { recursive: true });
    await mkdir(bin, { recursive: true });
    await symlink(join(root, "nonexistent-store-target"), join(bin, "codex.exe"));

    const setup = makeSetup({
      home,
      applications: [apps],
      commandFolders: async () => [bin],
      platform: "win32",
      tempDir: root,
    });
    const list = await setup.clients();
    expect(list.find((each) => each.id === "codex")?.installed).toBe(true);
    expect(list.find((each) => each.id === "codex")?.noteConversationReady).toBe(true);
  });

  // protects=#1741: an execute-only PATH folder where readdir fails with EACCES still falls back to direct probing; fails_when=commands in chmod 0111 PATH folders are missed
  it("falls back to direct probing on execute-only PATH folders", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const root = await mkdtemp(join(tmpdir(), "im-install-exec-only-"));
    roots.push(root);
    const home = join(root, "home");
    const apps = join(root, "apps");
    const bin = join(root, "exec-only-bin");
    await mkdir(home, { recursive: true });
    await mkdir(apps, { recursive: true });
    await mkdir(bin, { recursive: true });
    const cmd = join(bin, "codex");
    await writeFile(cmd, "#!/bin/sh\nexit 0\n");
    await chmod(cmd, 0o755);
    await chmod(bin, 0o111);

    try {
      const setup = makeSetup({
        home,
        applications: [apps],
        commandFolders: async () => [bin],
        platform: process.platform,
        tempDir: root,
      });
      const list = await setup.clients();
      expect(list.find((each) => each.id === "codex")?.installed).toBe(true);
    } finally {
      await chmod(bin, 0o755);
    }
  });
});
