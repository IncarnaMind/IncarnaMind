import { type AcpProbeOptions, probeAcpResult } from "./acpAdapter";

export async function probeAcp(options: AcpProbeOptions): Promise<boolean> {
  return (await probeAcpResult(options)) === "ready";
}
