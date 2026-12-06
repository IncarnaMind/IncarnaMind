import { writeClipboardText } from "./clipboard";
import { useNotices } from "./notices";

/** Puts text on the clipboard and says so, for a few seconds. */
export async function copyText(text: string): Promise<void> {
  await writeClipboardText(text);
  useNotices.getState().confirm("info.copied");
}
