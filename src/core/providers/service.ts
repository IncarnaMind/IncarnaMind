/** What counts as on this computer, and the service an address sends data to: the one rule, for Local mode and consent. */

import { isLoopbackHost } from "../../shared/loopback";
import type { ExternalService } from "../api";

export { isLoopbackHost } from "../../shared/loopback";

/** The service at an address, by its origin: null when it is on this computer. Shared by Ollama, a server the User gives and the presets. */
export function serviceAt(address: string, name: string): ExternalService | null {
  const url = new URL(address);
  return isLoopbackHost(url.hostname) ? null : { id: url.origin, name };
}

/** The service a server URL sends data to, or null when the server runs on this computer. */
export const serviceForUrl = (baseUrl: string): ExternalService | null =>
  serviceAt(baseUrl, new URL(baseUrl).host);
