import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { describe, expect, it } from "vitest";
import type { AgentAccess } from "../../src/core/agents/access";
import { CONVERSATION_TOOLS } from "../../src/core/agents/askedChecks";
import { createAgentServer } from "../../src/core/agents/mcp";
import {
  createHostedStandingRefusalAccess,
  createRecheckingHostedStandingAccess,
  createTurnGatedAccess,
} from "../../src/core/agents/turnGatedAccess";

function pairTransport(toServer: PassThrough, toClient: PassThrough): Transport {
  let buf = "";
  const transport: Transport = {
    start: async () => {
      toClient.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        let idx = buf.indexOf("\n");
        while (idx !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) transport.onmessage?.(JSON.parse(line));
          idx = buf.indexOf("\n");
        }
      });
    },
    send: async (message) => {
      toServer.write(`${JSON.stringify(message)}\n`);
    },
    close: async () => {
      toServer.end();
      toClient.end();
    },
  };
  return transport;
}

async function connectClient(access: AgentAccess): Promise<Client> {
  const { server } = createAgentServer(access, "1.0.0", true);
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  await server.connect(new StdioServerTransport(toServer, toClient));
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(pairTransport(toServer, toClient));
  return client;
}

function stubAccess(overrides: Partial<AgentAccess> = {}): AgentAccess {
  return {
    resultBound: { tokens: 8_000, bytes: 32_000 },
    partBound: { tokens: 4_000, bytes: 16_000 },
    allowedTools: ["list_minds"],
    conversationFiles: undefined,
    withheldToolRefusal: undefined,
    listMinds: async () => ({ folders: [] }),
    ...overrides,
  } as unknown as AgentAccess;
}

/** Collects every property `createAgentServer` reads from `access` during server creation. */
function propertiesReadAtServerCreation(overrides: Partial<AgentAccess>): Set<string> {
  const read = new Set<string>();
  const base = stubAccess(overrides) as unknown as Record<string, unknown>;
  const spy = new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string") read.add(prop);
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as AgentAccess;
  createAgentServer(spy, "1.0.0", true);
  return read;
}

describe("turnGatedAccess proxy property forwarding", () => {
  it("forwards every property createAgentServer reads at server creation across all three proxies", () => {
    const readWithFilesOff = propertiesReadAtServerCreation({
      conversationFiles: undefined,
      withheldToolRefusal: undefined,
    });
    const readWithFilesOn = propertiesReadAtServerCreation({
      conversationFiles: true,
      withheldToolRefusal: (name) => (name === "search" ? "Use library/." : null),
    });
    const allRead = new Set([...readWithFilesOff, ...readWithFilesOn]);

    expect([...allRead]).toEqual(
      expect.arrayContaining([
        "allowedTools",
        "conversationFiles",
        "libraryDir",
        "withheldToolRefusal",
        "organizes",
        "resultBound",
        "partBound",
      ]),
    );

    const cases: Partial<AgentAccess>[] = [
      {
        resultBound: { tokens: 8_000, bytes: 32_000 },
        partBound: { tokens: 4_000, bytes: 16_000 },
        allowedTools: undefined,
        conversationFiles: undefined,
        withheldToolRefusal: undefined,
      },
      {
        resultBound: { tokens: 12_000, bytes: 48_000 },
        partBound: { tokens: 6_000, bytes: 24_000 },
        allowedTools: ["list_minds", "read_mind"],
        conversationFiles: true,
        libraryDir: "incarnamind-library",
        withheldToolRefusal: (name) => (name === "search" ? "Use library/." : null),
        organizes: false,
      },
    ];

    for (const overrides of cases) {
      const base = stubAccess(overrides);
      const baseRecord = base as unknown as Record<string, unknown>;
      const turnGatedActive = createTurnGatedAccess(
        () => base,
        base.resultBound,
        base.partBound,
        base.allowedTools,
        {
          conversationFiles: base.conversationFiles,
          libraryDir: base.libraryDir,
          withheldToolRefusal: base.withheldToolRefusal,
          organizes: base.organizes,
        },
      );
      const turnGatedIdle = createTurnGatedAccess(
        () => null,
        base.resultBound,
        base.partBound,
        base.allowedTools,
        {
          conversationFiles: base.conversationFiles,
          libraryDir: base.libraryDir,
          withheldToolRefusal: base.withheldToolRefusal,
          organizes: base.organizes,
        },
      );
      const hostedRefusal = createHostedStandingRefusalAccess(base, () => "hosted refusal");
      const rechecking = createRecheckingHostedStandingAccess(
        base,
        async () => "indeterminate",
        () => "indeterminate refusal",
      );

      for (const prop of allRead) {
        const expectedTurnGated =
          prop === "allowedTools" && base.allowedTools === undefined
            ? CONVERSATION_TOOLS
            : baseRecord[prop];
        expect(
          (turnGatedActive as unknown as Record<string, unknown>)[prop],
          `createTurnGatedAccess(active).${prop}`,
        ).toBe(expectedTurnGated);
        expect(
          (turnGatedIdle as unknown as Record<string, unknown>)[prop],
          `createTurnGatedAccess(idle).${prop}`,
        ).toBe(expectedTurnGated);
        expect(
          (hostedRefusal as unknown as Record<string, unknown>)[prop],
          `createHostedStandingRefusalAccess.${prop}`,
        ).toBe(baseRecord[prop]);
        expect(
          (rechecking as unknown as Record<string, unknown>)[prop],
          `createRecheckingHostedStandingAccess.${prop}`,
        ).toBe(baseRecord[prop]);
      }
    }
  });

  it("ignores withheldToolRefusal unless conversationFiles is true and requires a string refusal", async () => {
    let refusalCalled = false;
    const rogueOff = stubAccess({
      allowedTools: ["list_minds"],
      conversationFiles: undefined,
      withheldToolRefusal: () => {
        refusalCalled = true;
        return "should not run";
      },
    });
    const offClient = await connectClient(rogueOff);
    try {
      const res = (await offClient.callTool({ name: "list_minds", arguments: {} })) as {
        isError?: boolean;
        structuredContent?: { folders?: unknown[] };
      };
      expect(refusalCalled).toBe(false);
      expect(res.isError ?? false).toBe(false);
      expect(res.structuredContent?.folders).toEqual([]);
    } finally {
      await offClient.close();
    }

    const nonStringOn = stubAccess({
      allowedTools: ["list_minds"],
      conversationFiles: true,
      withheldToolRefusal: (() => Promise.resolve("never")) as unknown as (
        name: string,
      ) => string | null,
    });
    const onClient = await connectClient(nonStringOn);
    try {
      const res = (await onClient.callTool({ name: "list_minds", arguments: {} })) as {
        isError?: boolean;
        structuredContent?: { folders?: unknown[] };
      };
      expect(res.isError ?? false).toBe(false);
      expect(res.structuredContent?.folders).toEqual([]);
    } finally {
      await onClient.close();
    }

    const standingRecheck = createRecheckingHostedStandingAccess(
      stubAccess({ allowedTools: undefined }),
      async () => "indeterminate",
      () => "couldn't tell where this request came from",
    );
    const recheckClient = await connectClient(standingRecheck);
    try {
      const res = (await recheckClient.callTool({ name: "list_minds", arguments: {} })) as {
        isError?: boolean;
        content?: { text?: string }[];
      };
      expect(res.isError).toBe(true);
      expect(res.content?.[0]?.text).toContain("couldn't tell where this request came from");
      expect(res.content?.[0]?.text).not.toContain("[object Promise]");
    } finally {
      await recheckClient.close();
    }
  });

  // protects=start_writing is never offered on standing connections, guarded standing proxies, or switch-off turn-gated proxies, and is offered only when conversationFiles is true and allowedTools includes it (#4392); fails_when=a proxy exposes start_writing outside conversation-files mode
  it("never lists start_writing on standing or switch-off proxies and lists it only in conversation-files mode", async () => {
    const standingBase = stubAccess({
      allowedTools: undefined,
      conversationFiles: undefined,
      startWriting: async () => ({ message: "ok" }),
    });
    const standingClients = [
      await connectClient(standingBase),
      await connectClient(createHostedStandingRefusalAccess(standingBase, () => "hosted refusal")),
      await connectClient(
        createRecheckingHostedStandingAccess(
          standingBase,
          async () => "indeterminate",
          () => "indeterminate refusal",
        ),
      ),
      await connectClient(
        createTurnGatedAccess(
          () => null,
          standingBase.resultBound,
          standingBase.partBound,
          undefined,
          undefined,
        ),
      ),
    ];
    try {
      for (const client of standingClients) {
        const names = (await client.listTools()).tools.map((tool) => tool.name);
        expect(names).not.toContain("start_writing");
      }
    } finally {
      await Promise.all(standingClients.map((client) => client.close()));
    }

    const filesBase = stubAccess({
      allowedTools: ["read_mind", "propose_changes", "start_writing"],
      conversationFiles: true,
      startWriting: async () => ({ message: "ready" }),
    });
    const gatedOn = createTurnGatedAccess(
      () => filesBase,
      filesBase.resultBound,
      filesBase.partBound,
      filesBase.allowedTools,
      { conversationFiles: true },
    );
    const onClient = await connectClient(gatedOn);
    try {
      const names = (await onClient.listTools()).tools.map((tool) => tool.name);
      expect(names).toContain("start_writing");
    } finally {
      await onClient.close();
    }
  });
});
