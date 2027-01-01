import { type AcpProbeOptions, probeAcpResult } from "./acpAdapter";

export async function probeAcp(options: AcpProbeOptions): Promise<boolean> {
  return (await probeAcpResult(options)) === "ready";
}

export function probeOpenCode(
  path: string,
  home: { work: string; env: Record<string, string> },
  config: string,
  signal?: AbortSignal,
  notedProcesses?: string,
) {
  return probeAcpResult({
    agent: "OpenCode",
    path,
    args: ["acp"],
    cwd: home.work,
    env: { ...home.env, OPENCODE_CONFIG_CONTENT: config },
    ...(signal && { signal }),
    ...(notedProcesses && { notedProcesses }),
  });
}
