// What a program reads on the files path of a Note's conversation (#4392): the first Document
// `library/INDEX.txt` lists in its folder. Null when the conversation's files are off.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function laidOutFiles(folder) {
  const index = join(folder, "library", "INDEX.txt");
  if (!existsSync(index)) return [];
  const raw = readFileSync(index, "utf8");
  const docsBlock = raw.split(/\n\n+/).find((block) => /^Documents \(\d+\):/.test(block));
  if (!docsBlock) return [];
  const results = [];
  for (const match of docsBlock.matchAll(/^- ([^|\n]+?) \| ([^|\n]+?) \|/gm)) {
    const listed = match[1].trim();
    const name = match[2].trim();
    const path = join(folder, listed.startsWith("library/") ? listed : join("library", listed));
    if (existsSync(path)) results.push({ path, name, text: readFileSync(path, "utf8") });
  }
  return results;
}

export function laidOutFile(folder) {
  const first = laidOutFiles(folder)[0];
  return first ? { path: first.path, text: first.text } : null;
}
