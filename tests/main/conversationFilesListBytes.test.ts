/**
 * A conversation's file list is read back with a limit sized by the bytes it was written with
 * (#4392): thousands of long names would pass a limit sized by its number of entries, and the
 * copies would be laid out afresh with their earlier paths no longer pinned.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationFilePathBinding } from "../../src/core/agents/conversationFilesAdapter";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import {
  MANIFEST_FILE,
  MAX_MANIFEST_BYTES,
  parseManifest,
} from "../../src/main/conversationFilesIo";

const made: string[] = [];

afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

const COUNT = 10_000;

/** 10,000 Documents named in 500 Chinese characters each, every one pinned to its own path. */
function pinnings(): Record<string, ConversationFilePathBinding> {
  const out: Record<string, ConversationFilePathBinding> = {};
  for (let at = 0; at < COUNT; at += 1) {
    const number = String(at).padStart(5, "0");
    out[`Alpha/${"报告".repeat(18)} ${number}.txt`] = {
      documentId: `doc-${number}`,
      name: `${"季度报告摘要".repeat(83).slice(0, 495)}${number}`,
      contentHash: createHash("sha256").update(number).digest("hex"),
    };
  }
  return out;
}

describe("a conversation's file list with thousands of long names (#4392)", () => {
  it("keeps every path pinned across a restart and a second request", async () => {
    const root = await mkdtemp(join(tmpdir(), "incarnamind-list-bytes-"));
    made.push(root);
    const folder = join(root, "conversation");
    await mkdir(folder);
    const options = {
      folderOf: () => folder,
      conversationsRoot: () => root,
      stateFile: join(root, "state.json"),
    };
    const bindings = pinnings();
    const [firstPath] = Object.keys(bindings);
    if (!firstPath) throw new Error("No pinning");
    const item = { relPath: firstPath, contentKey: "h", readContent: () => "harbour text" };

    const first = await createConversationFilesStore(options).sync(
      "c1",
      [item],
      "index",
      undefined,
      Date.now(),
      bindings,
    );
    const manifestPath = join(folder, MANIFEST_FILE);
    expect((await stat(manifestPath)).size).toBeGreaterThan(MAX_MANIFEST_BYTES);

    const restarted = createConversationFilesStore(options);
    const target = await restarted.resolveTarget?.("c1");
    expect(target?.libraryDir).toBe(first?.libraryDir);
    expect(Object.keys(target?.bindings ?? {})).toHaveLength(COUNT);

    await restarted.sync("c1", [item], "index", target?.libraryDir, Date.now());
    const kept = parseManifest(await readFile(manifestPath, "utf8"));
    expect(kept?.bindings).toEqual(bindings);
    expect(await readFile(join(folder, first?.libraryDir ?? "", firstPath), "utf8")).toBe(
      "harbour text",
    );
  }, 60_000);
});
