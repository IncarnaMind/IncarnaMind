/**
 * A Linked folder IncarnaMind isn't allowed to read says so, and why, until it can read it again:
 * its root, or folders inside it. Its Documents are kept, never taken for deleted.
 */

import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { createIgnore } from "../../src/core/documents/files";
import { createFolderAccess } from "../../src/core/documents/folderAccess";
import { walkLinkedFolderParts } from "../../src/core/documents/linkedFolderWalk";
import { fsWatchFolder } from "../../src/core/documents/watcher";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  documentAt,
  linkAndProcess,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";

const linkedOf = async (core: Core) => {
  const [linked] = await core.listLinkedFolders();
  if (!linked) throw new Error("Nothing is linked.");
  return linked;
};

/** Each of `folders` made readable again, whatever the test did to it. */
const restore = (folders: string[]) =>
  Promise.all(folders.map((folder) => chmod(folder, 0o755).catch(() => undefined)));

describe.skipIf(process.platform === "win32")("a Linked folder IncarnaMind may not read", () => {
  // protects=a root whose own permissions refuse reading shows no access, keeps its Documents, and clears on the next check once readable; fails_when=it reads only as unavailable, its Documents go missing, or no access stays after it is readable
  test("its root: no access while refused, Documents kept, clear on the next check", async () => {
    const root = await createSourceFolder();
    const report = await writeSourceFile(root, "Report.md", "# Report\n\nThe harbour.\n");
    const core = startCore(await createTempDataFolder(), {
      linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
    });
    try {
      await linkAndProcess(core, root);
      expect(await linkedOf(core)).not.toHaveProperty("noAccess");

      await chmod(root, 0o000);
      core.checkWatchedFolders();
      await expect
        .poll(async () => linkedOf(core), { timeout: 10_000 })
        .toMatchObject({ status: "unavailable", noAccess: "permissions" });
      expect(documentAt(await core.listDocuments(), report).fileStatus).toBe("unavailable");

      await chmod(root, 0o755);
      core.checkWatchedFolders();
      await expect
        .poll(async () => (await linkedOf(core)).status, { timeout: 10_000 })
        .toBe("watching");
      expect(await linkedOf(core)).not.toHaveProperty("noAccess");
      await waitForDocuments(core, (docs) => {
        expect(documentAt(docs, report).fileStatus).toBe("available");
      });
    } finally {
      await restore([root]);
      core.close();
    }
  }, 30_000);

  // protects=folders inside a readable Linked folder it may not read are named by the first and counted, and the line clears once they read; fails_when=nothing tells the User, a folder already readable stays named, or the root is taken for refused
  test("folders inside it: the first named and all counted, until they read", async () => {
    const root = await createSourceFolder();
    await writeSourceFile(root, "Open.md", "# Open\n\nRead.\n");
    const taxes = join(root, "Taxes");
    const bank = join(root, "Accounts", "Bank");
    const secret = await writeSourceFile(root, "Taxes/2025.md", "# 2025\n\nTaxes.\n");
    await writeSourceFile(root, "Accounts/Bank/Statement.md", "# Statement\n\nBank.\n");
    const core = startCore(await createTempDataFolder(), {
      linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
    });
    try {
      await linkAndProcess(core, root);
      await chmod(taxes, 0o000);
      await chmod(bank, 0o000);
      core.checkWatchedFolders();
      await expect
        .poll(async () => (await linkedOf(core)).unreadableFolders, { timeout: 10_000 })
        .toEqual({ first: "Accounts/Bank", count: 2, codes: ["EACCES"] });
      const linked = await linkedOf(core);
      expect(linked.status).not.toBe("unavailable");
      expect(linked).not.toHaveProperty("noAccess");
      expect(documentAt(await core.listDocuments(), secret).fileStatus).toBe("available");

      await chmod(bank, 0o755);
      await writeFile(join(bank, "Later.md"), "# Later\n\nNew.\n");
      core.checkWatchedFolders();
      await expect
        .poll(async () => (await linkedOf(core)).unreadableFolders, { timeout: 10_000 })
        .toEqual({ first: "Taxes", count: 1, codes: ["EACCES"] });

      await chmod(taxes, 0o755);
      await writeFile(join(taxes, "2026.md"), "# 2026\n\nTaxes.\n");
      core.checkWatchedFolders();
      await expect
        .poll(async () => linkedOf(core), { timeout: 10_000 })
        .not.toHaveProperty("unreadableFolders");
    } finally {
      await restore([taxes, bank]);
      core.close();
    }
  }, 30_000);

  // protects=a failed check of a Document's file is never reported as an unreadable folder; only a failed folder listing counts; fails_when=walkLinkedFolderParts passes a file path to onWalked when lstat fails
  test("a failed check of a Document's file isn't reported as an unreadable folder", async () => {
    const root = await createSourceFolder();
    const taxes = join(root, "Taxes");
    const secret = await writeSourceFile(root, "Taxes/2025.md", "# 2025\n\nTaxes.\n");
    try {
      await chmod(taxes, 0o000);
      const row = { id: "lf-1", path: root, paused: 0 };
      const walked: { part: string; unreadable: readonly unknown[] }[] = [];
      const knownFile = new Map<string, { path: string }>();
      await walkLinkedFolderParts(row, [secret], {
        ignore: createIgnore(),
        onlineOnly: { detectDataless: false },
        downloading: false,
        isClosed: () => false,
        documentsUnder: (part) => (part === secret ? [{ path: secret }] : []),
        known: knownFile,
        found: new Map(),
        placeholders: new Map(),
        wasPlaceholder: new Set(),
        notRead: new Set(),
        scanned: new Set(),
        onUnreadable: () => undefined,
        onReadable: () => undefined,
        onRootUnreachable: () => undefined,
        onWalked: (part, unreadable) => walked.push({ part, unreadable }),
      });
      expect(walked).toEqual([]);
      expect(knownFile.has(secret)).toBe(false);

      const knownDir = new Map<string, { path: string }>();
      await walkLinkedFolderParts(row, [taxes], {
        ignore: createIgnore(),
        onlineOnly: { detectDataless: false },
        downloading: false,
        isClosed: () => false,
        documentsUnder: (part) => (part === taxes ? [{ path: secret }] : []),
        known: knownDir,
        found: new Map(),
        placeholders: new Map(),
        wasPlaceholder: new Set(),
        notRead: new Set(),
        scanned: new Set(),
        onUnreadable: () => undefined,
        onReadable: () => undefined,
        onRootUnreachable: () => undefined,
        onWalked: (part, unreadable) => walked.push({ part, unreadable }),
      });
      expect(walked).toHaveLength(1);
      expect(walked[0]?.part).toBe(taxes);
      expect(walked[0]?.unreadable).toEqual([{ path: taxes, code: "EACCES" }]);
      expect(knownDir.has(secret)).toBe(false);
    } finally {
      await restore([taxes]);
    }
  });

  // protects=locating a Linked folder to a new root drops the old root's unreadable folders from the count; fails_when=old root unreadable subfolders stay in unreadableFolders after locate
  test("locating a Linked folder to a new root drops the old root's unreadable folders", async () => {
    const oldRoot = await createSourceFolder();
    const newRoot = await createSourceFolder();
    const taxes = join(oldRoot, "Taxes");
    await writeSourceFile(oldRoot, "Report.md", "# Report\n\nOld.\n");
    await writeSourceFile(oldRoot, "Taxes/2025.md", "# 2025\n\nTaxes.\n");
    await writeSourceFile(newRoot, "Report.md", "# Report\n\nNew.\n");
    const core = startCore(await createTempDataFolder(), {
      linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
    });
    try {
      await linkAndProcess(core, oldRoot);
      const linked = await linkedOf(core);
      await chmod(taxes, 0o000);
      core.checkWatchedFolders();
      await expect
        .poll(async () => (await linkedOf(core)).unreadableFolders, { timeout: 10_000 })
        .toMatchObject({ first: "Taxes", count: 1 });

      const moved = await core.locateLinkedFolder(linked.id, newRoot);
      expect(moved).not.toHaveProperty("unreadableFolders");
      expect(moved).not.toHaveProperty("noAccess");
      await expect
        .poll(async () => (await linkedOf(core)).status, { timeout: 10_000 })
        .toBe("watching");
      expect(await linkedOf(core)).not.toHaveProperty("unreadableFolders");
    } finally {
      await restore([taxes]);
      core.close();
    }
  }, 30_000);
});

// protects=the system's own refusal (macOS privacy, EPERM) is told apart from a folder's own permissions (EACCES), and any other failure is no refusal; fails_when=Open System Settings is offered for a folder Settings can't open, or for a gone folder
test("tells the system's refusal from the folder's own permissions", () => {
  const access = createFolderAccess();
  access.root("a", "EPERM");
  access.root("b", "EACCES");
  access.root("c", "EIO");
  expect(access.of("a", "/x")).toEqual({ noAccess: "system" });
  expect(access.of("b", "/x")).toEqual({ noAccess: "permissions" });
  expect(access.of("c", "/x")).toEqual({});
  access.root("a", null);
  expect(access.of("a", "/x")).toEqual({});
});

// protects=subfolder listing failures keep their error codes through to the published LinkedFolder state so non-permission errors (e.g. EIO) are distinguished from EACCES/EPERM; fails_when=error codes are dropped and I/O errors look like permission refusals
test("keeps subfolder listing error codes through to published state", () => {
  const access = createFolderAccess();
  access.walked("a", "/x", [{ path: "/x/Bad", code: "EIO" }]);
  access.walked("b", "/x", [{ path: "/x/Locked", code: "EACCES" }]);
  access.walked("c", "/x", [
    { path: "/x/B", code: "EIO" },
    { path: "/x/A", code: "EACCES" },
  ]);
  expect(access.of("a", "/x")).toEqual({
    unreadableFolders: { first: "Bad", count: 1, codes: ["EIO"] },
  });
  expect(access.of("b", "/x")).toEqual({
    unreadableFolders: { first: "Locked", count: 1, codes: ["EACCES"] },
  });
  expect(access.of("c", "/x")).toEqual({
    unreadableFolders: { first: "A", count: 2, codes: ["EACCES", "EIO"] },
  });
});
