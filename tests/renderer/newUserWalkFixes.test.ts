import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, test } from "vitest";
import type { LinkedFolder } from "../../src/core/api";
import { connectedAiStepLabel } from "../../src/renderer/src/components/firstRun/yourAiList";
import { appliedLineKey } from "../../src/renderer/src/editor/appliedEditLine";
import { shouldCountHealthNow } from "../../src/renderer/src/editor/noteHealthTiming";
import { linkedFolderEmptyState } from "../../src/renderer/src/linkedFolders";
import { translate } from "../../src/shared/i18n";

const folder = (
  over: Partial<Pick<LinkedFolder, "status" | "progress" | "onlineOnly">> = {},
): Pick<LinkedFolder, "status" | "progress" | "onlineOnly"> => ({
  status: "watching",
  progress: { files: 4, indexed: 4 },
  onlineOnly: { files: 0, bytes: 0, downloading: false },
  ...over,
});

const fakeTr = ({
  docChanged = false,
  meta = new Map<unknown, unknown>(),
}: {
  docChanged?: boolean;
  meta?: ReadonlyMap<unknown, unknown>;
} = {}): Transaction =>
  ({
    docChanged,
    getMeta(key: unknown) {
      return meta.get(key);
    },
  }) as unknown as Transaction;

describe("linkedFolderEmptyState (#822 item 1)", () => {
  test("explains reading, checking, downloading, paused, and empty instead of falling to no-matches", () => {
    expect(
      linkedFolderEmptyState(
        folder({ status: "scanning", progress: { files: 4, indexed: 0 } }),
        false,
      ),
    ).toEqual({ kind: "indexing", files: 4, indexed: 0 });
    expect(
      linkedFolderEmptyState(
        folder({ status: "scanning", progress: { files: 0, indexed: 0 } }),
        false,
      ),
    ).toEqual({ kind: "checking" });
    expect(
      linkedFolderEmptyState(
        folder({ onlineOnly: { files: 2, bytes: 1000, downloading: true } }),
        false,
      ),
    ).toEqual({ kind: "downloading", files: 2 });
    expect(
      linkedFolderEmptyState(
        folder({ status: "paused", progress: { files: 4, indexed: 0 } }),
        false,
      ),
    ).toEqual({ kind: "paused", files: 4, indexed: 0 });
    expect(
      linkedFolderEmptyState(
        folder({ status: "watching", progress: { files: 0, indexed: 0 } }),
        false,
      ),
    ).toEqual({ kind: "empty" });
    expect(linkedFolderEmptyState(folder(), true)).toBeNull();
    expect(linkedFolderEmptyState(undefined, false)).toBeNull();
  });
});

describe("reading status English wording (#822 item 2b)", () => {
  test("uses one reading vocabulary across folder line, cards, and sidebar", () => {
    expect(translate("en", "linkedFolders.state.indexing", { indexed: 0, files: 4 })).toBe(
      "Reading 0 of 4 files",
    );
    expect(translate("en", "linkedFolders.state.indexing.full", { indexed: 0, files: 4 })).toBe(
      "Reading 0 of 4 files, newest first",
    );
    expect(translate("en", "documents.statusShort.queued")).toBe("Waiting");
    expect(translate("en", "documents.statusShort.extracting")).toBe("Reading");
    expect(translate("en", "status.processing.one")).toBe("Reading 1 Document…");
    expect(translate("en", "status.processing.other", { count: 4 })).toBe("Reading 4 Documents…");
  });
});

describe("shouldCountHealthNow (#822 item 3)", () => {
  test("recounts immediately on applied AI edits, remote Yjs syncs, and the first text in an empty Note", () => {
    expect(
      shouldCountHealthNow(
        fakeTr({ meta: new Map<unknown, unknown>([[appliedLineKey, { kind: "applied" }]]) }),
        {
          running: false,
          changed: false,
          lastCheckable: 2,
        },
      ),
    ).toBe(true);
    expect(
      shouldCountHealthNow(
        fakeTr({ docChanged: true, meta: new Map<unknown, unknown>([[ySyncPluginKey, true]]) }),
        {
          running: false,
          changed: true,
          lastCheckable: 2,
        },
      ),
    ).toBe(true);
    expect(
      shouldCountHealthNow(fakeTr({ docChanged: true }), {
        running: false,
        changed: true,
        lastCheckable: 0,
      }),
    ).toBe(true);
  });

  test("keeps debouncing normal local typing once checkable sentences exist, and during a Check run", () => {
    expect(
      shouldCountHealthNow(fakeTr({ docChanged: true }), {
        running: false,
        changed: true,
        lastCheckable: 2,
      }),
    ).toBe(false);
    expect(
      shouldCountHealthNow(
        fakeTr({ docChanged: true, meta: new Map<unknown, unknown>([[appliedLineKey, {}]]) }),
        {
          running: true,
          changed: true,
          lastCheckable: 0,
        },
      ),
    ).toBe(false);
  });
});

describe("connectedAiStepLabel (#822 item 7a)", () => {
  test("returns null when no AI program is connected, and joins connected program names by language", () => {
    expect(connectedAiStepLabel(null, "en")).toBeNull();
    expect(connectedAiStepLabel([], "en")).toBeNull();
    expect(connectedAiStepLabel([{ name: "Claude Code" }], "en")).toBe("Claude Code");
    expect(connectedAiStepLabel([{ name: "Claude Code" }], "zh-CN")).toBe("Claude Code");
    expect(
      connectedAiStepLabel(
        [{ name: "Claude Code" }, { name: "Codex" }, { name: "Claude Code" }],
        "en",
      ),
    ).toBe("Claude Code, Codex");
    expect(connectedAiStepLabel([{ name: "Claude Code" }, { name: "Codex" }], "zh-CN")).toBe(
      "Claude Code、Codex",
    );
  });
});
