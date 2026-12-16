// What a program reads on the files path of a Note's conversation (#4392): the first Document
// `library/INDEX.txt` lists in its folder. Null when the conversation's files are off.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function laidOutFile(folder) {
  const index = join(folder, "library", "INDEX.txt");
  if (!existsSync(index)) return null;
  const listed = readFileSync(index, "utf8").match(/^Documents \(\d+\):\n- ([^|]+?) \| /m)?.[1];
  if (!listed) return null;
  const path = join(folder, listed.startsWith("library/") ? listed : join("library", listed));
  return { path, text: readFileSync(path, "utf8") };
}
