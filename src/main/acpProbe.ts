/**
 * Isolated ACP v1 `initialize` liveness probe used by program status checks (./acpAdapter, #4049).
 */
import { tmpdir } from "node:os";
import { object, processes, readJsonLines, wholeTree } from "./agentCommand";
import { keptBytes } from "./keptBytes";

const PROBE_MS = 15_000;

export interface AcpProbeOptions {
  agent: string;
  path: string;
  args: readonly string[];
  cwd?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  notedProcesses?: string;
  timeoutMs?: number;
}

/**
 * Verifies that an ACP command is present and answers ACP v1 `initialize` with no model call and
 * no session created.
 */
export async function probeAcp(options: AcpProbeOptions): Promise<boolean> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? PROBE_MS);
  const combined = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  if (combined.aborted) return false;
  let child: Awaited<ReturnType<typeof processes.spawn>>;
  try {
    child = await processes.spawn(options.path, [...options.args], {
      cwd: options.cwd ?? tmpdir(),
      ...(options.env && { env: options.env }),
      processGroup: true,
    });
  } catch {
    return false;
  }
  const closed = new Promise((resolve) => child.once("close", resolve));
  const tree = wholeTree(child, closed, options.notedProcesses);
  try {
    return await readJsonLines<boolean>(child, {
      agent: options.agent,
      signal: combined,
      end: () => tree.end(),
      kept: keptBytes(256 * 1024),
      lineMaxBytes: 1024 * 1024,
      begin(stdin) {
        stdin.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: 1,
              clientCapabilities: {},
              clientInfo: { name: "incarnamind", version: "1" },
            },
          })}\n`,
        );
      },
      onMessage(message) {
        if ("method" in message || message.id !== 1) return undefined;
        if (message.error !== undefined) return false;
        return object(message.result).protocolVersion === 1;
      },
    });
  } catch {
    return false;
  }
}
