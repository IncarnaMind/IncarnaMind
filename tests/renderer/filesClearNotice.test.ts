import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentActivity, CoreEvents } from "../../src/core/api";
import { activityWords } from "../../src/renderer/src/components/agents/agentWords";
import { errorLine } from "../../src/renderer/src/errorDetails";
import { describeError } from "../../src/renderer/src/errors";
import { translate } from "../../src/shared/i18n";

const mocks = vi.hoisted(() => ({
  handler: null as null | ((payload: CoreEvents["agents.filesClearLeftBehind"]) => void),
  reportError: vi.fn<(error: unknown) => void>(),
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: (name: string, handler: (payload: CoreEvents["agents.filesClearLeftBehind"]) => void) => {
      if (name === "agents.filesClearLeftBehind") mocks.handler = handler;
      return () => {
        if (mocks.handler === handler) mocks.handler = null;
      };
    },
  },
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: { getState: () => ({ reportError: mocks.reportError }) },
}));

import {
  installFilesClearNotice,
  resetFilesClearNoticeForTest,
} from "../../src/renderer/src/filesClearNotice";

const tEn = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);
const tZh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("zh-CN", key, params);

function clearFailedActivity(summary: string): AgentActivity {
  return {
    id: "a1",
    pairingId: "p1",
    tool: null,
    summary,
    outcome: "failed",
    problem: "files-clear-failed",
    count: null,
    request: null,
    documentIds: [],
    effects: [],
    durationMs: 0,
    at: "2026-01-01T00:00:00.000Z",
  };
}

describe("unverified conversation folder notice and Activity wording", () => {
  beforeEach(() => {
    mocks.handler = null;
    mocks.reportError.mockReset();
    resetFilesClearNoticeForTest();
  });

  it("formats files-clear-failed Activity with the folder path and plain next step in EN and zh-CN, while preserving generic wording when summary is empty", () => {
    const folder = "/Users/example/conversations/conv-old";
    const enWithPath = activityWords(clearFailedActivity(folder), tEn);
    const zhWithPath = activityWords(clearFailedActivity(folder), tZh);
    expect(enWithPath).toBe(
      `Couldn’t remove the Document copies in ${folder}. Check the folder and delete copies you don’t need.`,
    );
    expect(zhWithPath).toBe(`未能清除 ${folder} 中的文档副本。查看该文件夹，删除不再需要的副本。`);

    expect(activityWords(clearFailedActivity(""), tEn)).toBe(
      "Couldn’t remove the conversation’s copies of your Documents after access was taken back",
    );
    expect(activityWords(clearFailedActivity(""), tZh)).toBe(
      "收回权限后，未能清除对话中的文档副本",
    );
  });

  it("reports agents.filesClearLeftBehind each time as a plain Problem notice in both languages", () => {
    installFilesClearNotice();
    expect(mocks.handler).not.toBeNull();

    const folderA = "/tmp/conversations/conv-alpha";
    const folderB = "/tmp/conversations/conv-beta";
    mocks.handler?.({ path: folderA });
    mocks.handler?.({ path: "   " });
    expect(mocks.reportError).toHaveBeenCalledTimes(1);

    const firstError = mocks.reportError.mock.calls[0]?.[0];
    const described = describeError(firstError);
    const notice = { id: 1, ...described, action: null };
    expect(errorLine(tEn, notice)).toBe(
      `That didn’t work: Couldn’t remove the Document copies in ${folderA}. Check the folder and delete copies you don’t need.`,
    );
    expect(errorLine(tZh, notice)).toBe(
      `无法完成操作：未能清除 ${folderA} 中的文档副本。查看该文件夹，删除不再需要的副本。`,
    );

    // A second clear that leaves the same folder says so again (#4392).
    mocks.handler?.({ path: folderA });
    mocks.handler?.({ path: folderB });
    expect(mocks.reportError).toHaveBeenCalledTimes(3);
  });
});
