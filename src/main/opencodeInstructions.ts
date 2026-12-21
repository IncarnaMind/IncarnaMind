import { lstat, rm } from "node:fs/promises";
import nodePath from "node:path";

/** Regenerated OpenCode instructions file written inside the shared pool's working folder. */
export const OPENCODE_INSTRUCTIONS = ".incarnamind-opencode-instructions.md";

/** Removes a regular regenerated OpenCode instructions file from a former folder, never a symlink. */
export async function clearFormerOpenCodeInstructions(former: string): Promise<void> {
  const file = nodePath.join(former, OPENCODE_INSTRUCTIONS);
  try {
    if (!(await lstat(file)).isFile()) return;
    await rm(file, { force: true });
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "unknown";
    if (code !== "ENOENT") {
      console.warn("Could not remove OpenCode's instructions file from the former folder:", code);
    }
  }
}
