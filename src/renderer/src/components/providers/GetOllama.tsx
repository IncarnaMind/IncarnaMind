import { OLLAMA_DOWNLOAD_URL } from "../../../../core/providers/catalog/billing";

export function getOllama(): void {
  // The main process opens it in the User's browser.
  window.open(OLLAMA_DOWNLOAD_URL, "_blank", "noreferrer");
}
