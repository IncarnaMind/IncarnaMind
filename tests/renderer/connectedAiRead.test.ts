import { beforeAll, describe, expect, it } from "vitest";
import type { AgentPairing } from "../../src/core/api";
import type * as AskYourAi from "../../src/renderer/src/askYourAi";

let askYourAi: typeof AskYourAi;

beforeAll(async () => {
  const bridge = new Proxy({}, { get: () => () => () => undefined });
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
  };
  askYourAi = await import("../../src/renderer/src/askYourAi");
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
  it("includes hosted-only pairings turned on from Settings › AI when no external MCP pairing exists", () => {
    const hosted = [pairing("hosted-1", "claude-code")];
    expect(askYourAi.mergeConnectedAgents([], hosted)).toEqual(hosted);
  });

  it("keeps external pairings when no hosted pairing exists", () => {
    const external = [pairing("ext-1", "cursor")];
    expect(askYourAi.mergeConnectedAgents(external, [])).toEqual(external);
  });

  it("puts hosted pairings first and deduplicates shared pairing ids", () => {
    const shared = pairing("p-1", "claude-code");
    const externalOnly = pairing("p-2", "cursor");
    expect(askYourAi.mergeConnectedAgents([shared, externalOnly], [shared])).toEqual([
      shared,
      externalOnly,
    ]);
  });
});
