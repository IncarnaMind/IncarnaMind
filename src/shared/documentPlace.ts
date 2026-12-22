import type { TabItem } from "../core/api";
import { oneTabEach } from "./layoutReveal";

/** Whether a Document from a list opens where `shown` is, rather than to its side. */
export const documentOpensOver = (shown: TabItem | undefined): boolean =>
  shown !== undefined && (shown.kind === "document" || oneTabEach(shown));
