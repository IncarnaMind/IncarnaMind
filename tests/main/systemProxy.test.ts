import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProcessLauncher } from "../../src/main/processes";
import {
  aiAddressOf,
  proxyUrlOf,
  setAddressInSettings,
  withSystemProxy,
} from "../../src/main/systemProxy";

const behindProxy = async () => "PROXY proxy.example:8080; DIRECT";
const mac = { platform: "darwin" };

describe("The proxy an answer names", () => {
  it.each([
    ["DIRECT", null],
    ["DIRECT; PROXY proxy.example:8080", null],
    ["PROXY proxy.example:8080", "http://proxy.example:8080"],
    ["PROXY proxy.example:8080; DIRECT", "http://proxy.example:8080"],
    ["HTTPS secure.example:443", "https://secure.example:443"],
    ["PROXY [::1]:3128", "http://[::1]:3128"],
    ["SOCKS5 127.0.0.1:1080", null],
    ["SOCKS5 127.0.0.1:1080; PROXY 127.0.0.1:7890", "http://127.0.0.1:7890"],
    ["PROXY user:secret@proxy.example:8080", null],
    ["", null],
  ])("%s", (answer, proxy) => {
    expect(proxyUrlOf(answer)).toBe(proxy);
  });
});

describe("Which AI's address the system is asked about", () => {
  it.each([
    ["claude", "https://api.anthropic.com/"],
    ["/Users/sam/.local/share/claude/versions/2.1.300", "https://api.anthropic.com/"],
    ["C:\\Users\\Sam\\AppData\\Roaming\\npm\\codex.cmd", "https://chatgpt.com/"],
    ["/opt/homebrew/bin/qwen", "https://chat.qwen.ai/"],
    ["/opt/homebrew/bin/goose", "https://api.openai.com/"],
  ])("%s", (command, address) => {
    expect(aiAddressOf(command)).toBe(address);
  });
});

describe("An AI program's variables behind the system's proxy", () => {
  it("hold the proxy, and never for this computer's own addresses", async () => {
    const env = await withSystemProxy({ PATH: "/bin" }, "claude", behindProxy, mac);
    expect(env).toEqual({
      PATH: "/bin",
      HTTPS_PROXY: "http://proxy.example:8080",
      NO_PROXY: "localhost,127.0.0.1,::1",
      https_proxy: "http://proxy.example:8080",
      no_proxy: "localhost,127.0.0.1,::1",
    });
  });

  it("keep the addresses the User excepted, in one variable on Windows", async () => {
    const env = await withSystemProxy(
      { no_proxy: "intranet.example, localhost" },
      "claude",
      behindProxy,
      { platform: "win32" },
    );
    expect(env).toEqual({
      HTTPS_PROXY: "http://proxy.example:8080",
      NO_PROXY: "intranet.example,localhost,127.0.0.1,::1",
    });
  });

  it.each([
    ["HTTPS_PROXY", "http://user:secret@mine.example:1"],
    ["http_proxy", "http://mine.example:1"],
    ["ALL_PROXY", "socks5://127.0.0.1:1080"],
    ["HTTPS_PROXY", ""],
    ["NO_PROXY", "*"],
  ])("stay as the User set them: %s=%s", async (name, value) => {
    const resolve = vi.fn(behindProxy);
    expect(await withSystemProxy({ [name]: value }, "claude", resolve, mac)).toEqual({
      [name]: value,
    });
    // A check kept apart from the login shell's variables still goes by them.
    const own = { [name]: value };
    expect(await withSystemProxy({}, "claude", resolve, { ...mac, own })).toEqual({});
    expect(resolve).not.toHaveBeenCalled();
  });

  // protects=a company's own gateway goes the way the computer says for it, so one the company excepts from its proxy is still reached directly; fails_when=only the AI maker's address is asked about, or a gateway's name, key or path is passed on
  describe("with a gateway the User named", () => {
    const asked: string[] = [];
    const exceptsInside = async (url: string) => {
      asked.push(url);
      return new URL(url).hostname.endsWith(".inside.example")
        ? "DIRECT"
        : "PROXY proxy.example:8080";
    };
    beforeEach(() => {
      asked.length = 0;
    });

    it("leave one the system excepts direct", async () => {
      const own = { ANTHROPIC_BASE_URL: "https://key:secret@ai.inside.example/claude" };
      const env = await withSystemProxy({}, "claude", exceptsInside, { ...mac, own });
      expect(env.HTTPS_PROXY).toBe("http://proxy.example:8080");
      expect(env.NO_PROXY).toBe("ai.inside.example,localhost,127.0.0.1,::1");
      expect(asked).toEqual(["https://ai.inside.example", "https://api.anthropic.com"]);
    });

    it("send one it doesn't except through the proxy", async () => {
      const inside = async (url: string) =>
        url.includes("gateway") ? "PROXY proxy.example:8080" : "DIRECT";
      const own = { OPENAI_BASE_URL: "https://gateway.example/v1" };
      const env = await withSystemProxy({}, "codex", inside, { ...mac, own });
      expect(env.HTTPS_PROXY).toBe("http://proxy.example:8080");
      expect(env.NO_PROXY).toBe("chatgpt.com,localhost,127.0.0.1,::1");
    });

    it("take the proxy of the program's own gateway, whichever is named first", async () => {
      const each = async (url: string) => `PROXY for-${new URL(url).hostname}:8080`;
      const own = {
        ANTHROPIC_BASE_URL: "https://claude.example",
        OPENAI_BASE_URL: "https://openai.example/v1",
      };
      const proxyOf = async (command: string, variables: Record<string, string>) =>
        (await withSystemProxy({}, command, each, { ...mac, own: variables })).HTTPS_PROXY;
      expect(await proxyOf("claude", own)).toBe("http://for-claude.example:8080");
      expect(await proxyOf("codex", own)).toBe("http://for-openai.example:8080");
      const { OPENAI_BASE_URL } = own;
      expect(await proxyOf("claude", { OPENAI_BASE_URL })).toBe(
        "http://for-api.anthropic.com:8080",
      );
    });

    it("go by the one the program's own settings name, until they name none", async () => {
      setAddressInSettings("/opt/codex", "https://ai.inside.example/v1");
      const env = await withSystemProxy({}, "/opt/codex", exceptsInside, mac);
      expect(env.NO_PROXY).toBe("ai.inside.example,localhost,127.0.0.1,::1");
      setAddressInSettings("/opt/codex", undefined);
      const later = await withSystemProxy({}, "/opt/codex", exceptsInside, mac);
      expect(later.NO_PROXY).toBe("localhost,127.0.0.1,::1");
    });

    it("leave a model on the User's own network direct, without asking", async () => {
      const own = { OPENAI_HOST: "http://192.168.1.20:11434" };
      const env = await withSystemProxy({}, "goose", exceptsInside, { ...mac, own });
      expect(env.NO_PROXY).toBe("192.168.1.20,localhost,127.0.0.1,::1");
      expect(Object.keys(env).filter((name) => /^http_proxy$/i.test(name))).toEqual([]);
      expect(asked).toEqual(["https://api.openai.com"]);
    });
  });

  it("stay as they are with a direct connection, no answer or a failure", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.useFakeTimers();
    try {
      const env = { PATH: "/bin" };
      expect(await withSystemProxy(env, "claude", async () => "DIRECT", mac)).toBe(env);
      const failed = async () => {
        throw new Error("proxy.example refused");
      };
      expect(await withSystemProxy(env, "claude", failed, mac)).toBe(env);
      expect(warned.mock.calls.flat().join(" ")).not.toContain("proxy.example");
      const silent = withSystemProxy(env, "claude", () => new Promise(() => undefined), mac);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await silent).toBe(env);
    } finally {
      vi.useRealTimers();
      warned.mockRestore();
    }
  });
});

describe("A program started behind the system's proxy", () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "incarnamind-proxy-"));
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  // protects=an AI program IncarnaMind starts reaches its AI through the computer's proxy, and a model on the User's network or on this computer without it; fails_when=a plain http address goes to the proxy, or a launch, a sealed one included, leaves the proxy out
  it.each([false, true])("asks its AI through it (sealed: %s)", async (replaceEnv) => {
    const asked: string[] = [];
    const proxy = createServer((request, response) => {
      asked.push(request.url ?? "");
      response.end();
    });
    proxy.on("connect", (request, socket) => {
      asked.push(request.url ?? "");
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    const here = createServer((_request, response) => response.end("reached"));
    await Promise.all(
      [proxy, here].map(
        (server) => new Promise<void>((done) => server.listen(0, "127.0.0.1", done)),
      ),
    );
    const portOf = (server: typeof proxy) => (server.address() as AddressInfo).port;
    try {
      const program = join(folder, "program.mjs");
      await writeFile(
        program,
        `await fetch("https://api.anthropic.com/").catch(() => undefined);
         await fetch("http://192.0.2.20:11434/", { signal: AbortSignal.timeout(300) }).catch(() => undefined);
         const said = await (await fetch("http://127.0.0.1:${portOf(here)}/")).text();
         process.stdout.write(said, () => process.exit());`,
      );
      const own = { PATH: process.env.PATH ?? "", SYSTEMROOT: process.env.SYSTEMROOT ?? "" };
      const launcher = createProcessLauncher(
        async () => own,
        (env, command, shell) =>
          withSystemProxy(env, command, async () => `PROXY 127.0.0.1:${portOf(proxy)}`, {
            own: shell,
          }),
      );
      const child = await launcher.spawn(process.execPath, ["--use-env-proxy", program], {
        ...(replaceEnv && { replaceEnv, env: own }),
      });
      expect((await text(child.stdout ?? process.stdin)).trim()).toBe("reached");
      expect(asked).toEqual(["api.anthropic.com:443"]);
    } finally {
      proxy.close();
      here.close();
    }
  });
});
