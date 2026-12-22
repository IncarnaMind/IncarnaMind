import { resolve } from "node:path";

/**
 * The folder a file rule of Claude Code's covers, null for a rule of any other form: `//path/**`
 * every file under that folder, `/path/**` the same inside `conversation`, the conversation's own.
 * On Windows its rules name `C:\Users` as `/c/Users`.
 */
export function ruleFolder(content: string, conversation: string): string | null {
  const under = /^(\/?)(\/[^*]*?)\/\*\*$/.exec(content);
  if (!under) return null;
  const [, absolute, path = ""] = under;
  if (!absolute) return resolve(conversation, `.${path}`);
  return process.platform === "win32" ? path.replace(/^\/([a-z])(?:\/|$)/i, "$1:/") : path;
}
