import { describe, expect, test } from "vitest";
import type { ExecRequest, ExecResult, Executor } from "../../src/core/adapters";
import { createLazyOsExecutor } from "../../src/main/lazySandbox";
import type { OsSandbox } from "../../src/main/sandbox";

const SAMPLE_REQUEST: ExecRequest = {
  command: "echo",
  args: ["ok"],
  cwd: ".",
  env: {},
  allow: { read: [], write: [], network: "none" },
  timeoutMs: 5_000,
  maxOutputBytes: 4_096,
  signal: new AbortController().signal,
};

const OK_RESULT: ExecResult = {
  exitCode: 0,
  timedOut: false,
  stdout: "ok\n",
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
};

describe("createLazyOsExecutor (#4226)", () => {
  test("does not load the sandbox at startup and blocks scripts until the sandbox is ready", async () => {
    let loadCalls = 0;
    let resolveLoad!: (value: OsSandbox) => void;
    const events: string[] = [];

    const executor = createLazyOsExecutor(
      () => {
        loadCalls += 1;
        events.push("load:start");
        return new Promise<OsSandbox>((resolve) => {
          resolveLoad = resolve;
        });
      },
      (): Executor => ({
        level: "os",
        async run(request) {
          events.push(`run:${request.args.join(",")}`);
          return OK_RESULT;
        },
      }),
    );

    expect(executor.level).toBe("os");
    expect(loadCalls).toBe(0);

    // Two concurrent script runs before the sandbox has loaded must wait for the single load.
    const first = executor.run({ ...SAMPLE_REQUEST, args: ["first"] });
    const second = executor.run({ ...SAMPLE_REQUEST, args: ["second"] });
    await Promise.resolve();
    expect(loadCalls).toBe(1);
    expect(events).toEqual(["load:start"]);

    resolveLoad({
      available: true,
      createExecutor: () => {
        throw new Error("unused in unit test");
      },
    });
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toEqual(OK_RESULT);
    expect(r2).toEqual(OK_RESULT);
    expect(loadCalls).toBe(1);
    expect(events).toEqual(["load:start", "run:first", "run:second"]);
  });

  test("fails closed when the sandbox is unavailable or throws, never starting a script unsandboxed", async () => {
    let buildCalls = 0;
    const unavailable = createLazyOsExecutor(
      async () => ({ available: false, reason: "sandbox-exec missing" }),
      () => {
        buildCalls += 1;
        return { level: "os", run: async () => OK_RESULT };
      },
    );
    await expect(unavailable.run(SAMPLE_REQUEST)).rejects.toThrow(
      "OS sandbox unavailable: sandbox-exec missing",
    );
    expect(buildCalls).toBe(0);

    let attempt = 0;
    const transient = createLazyOsExecutor(
      async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("transient load failure");
        return {
          available: true,
          createExecutor: () => {
            throw new Error("unused");
          },
        };
      },
      () => ({ level: "os", run: async () => OK_RESULT }),
    );
    await expect(transient.run(SAMPLE_REQUEST)).rejects.toThrow("transient load failure");
    expect(await transient.run(SAMPLE_REQUEST)).toEqual(OK_RESULT);
  });
});
