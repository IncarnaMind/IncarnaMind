import { beforeAll, describe, expect, it } from "vitest";
import type { AgentPairing } from "../../src/core/api";
import type * as OwnAiPanel from "../../src/renderer/src/ownAiPanel";

let ownAiPanel: typeof OwnAiPanel;

beforeAll(async () => {
  const bridge = new Proxy({}, { get: () => () => () => undefined });
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
  };
  ownAiPanel = await import("../../src/renderer/src/ownAiPanel");
});

function pairing(id: string, client: string): AgentPairing {
  return {
    id,
    name: client,
    client,
    folderIds: ["all"],
    propose: true,
    createdAt: "2026-12-08T00:00:00.000Z",
    lastUsedAt: null,
  };
}

describe("mergeConnectedAgents", () => {
  it("stays null until both hosted and external reads have settled", () => {
    const hosted = [pairing("hosted-1", "claude-code")];
    expect(ownAiPanel.mergeConnectedAgents(null, null)).toBeNull();
    expect(ownAiPanel.mergeConnectedAgents([], null)).toBeNull();
    expect(ownAiPanel.mergeConnectedAgents(null, hosted)).toBeNull();
  });

  it("includes hosted-only pairings turned on from Settings › AI when no external MCP pairing exists", () => {
    const hosted = [pairing("hosted-1", "claude-code")];
    expect(ownAiPanel.mergeConnectedAgents([], hosted)).toEqual(hosted);
  });

  it("puts hosted pairings first and deduplicates shared pairing ids", () => {
    const shared = pairing("p-1", "claude-code");
    const externalOnly = pairing("p-2", "cursor");
    expect(ownAiPanel.mergeConnectedAgents([shared, externalOnly], [shared])).toEqual([
      shared,
      externalOnly,
    ]);
  });
});
