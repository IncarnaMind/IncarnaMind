import { describeError } from "./errors";
import type { Translate } from "./objects";

/**
 * "Untitled Folder", or the first of "Untitled Folder 2", "Untitled Folder 3"…
 * that no Folder has: Folder names are unique, whatever their case.
 */
function untitledFolderName(t: Translate, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  const plain = t("folder.untitled");
  if (!used.has(plain.toLowerCase())) return plain;
  for (let number = 2; ; number++) {
    const name = t("folder.untitled.numbered", { number });
    if (!used.has(name.toLowerCase())) return name;
  }
}

/**
 * Makes a Folder named "Untitled Folder", or its next number. Another New Folder may still be on
 * its way, from a second press or window, and take the name first: then it is the one after.
 */
export async function makeUntitledFolder<Made>(
  t: Translate,
  taken: () => readonly string[],
  make: (name: string) => Promise<Made>,
  refresh: () => Promise<void>,
): Promise<Made> {
  for (let tries = 1; ; tries++) {
    try {
      return await make(untitledFolderName(t, taken()));
    } catch (error) {
      if (tries === 5 || describeError(error).wording?.key !== "error.folder.nameTaken")
        throw error;
      await refresh();
    }
  }
}
