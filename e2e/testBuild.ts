import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * What only a build made with `--mode test` reads: every other build drops the code that does.
 * Looked for as code, since a comment may name them in any build.
 */
const FAKES = ["process.env.INCARNAMIND_TEST_AUDIO", "process.env.INCARNAMIND_TEST_TRANSCRIBER"];

function mainBuildFiles(checkout: string): string[] {
  const mainDir = join(checkout, "out", "main");
  const main = join(mainDir, "index.js");
  if (!existsSync(main)) return [];
  const files = [main];
  for (const name of readdirSync(mainDir)) {
    if (name.endsWith(".js") && name !== "index.js") files.push(join(mainDir, name));
  }
  const chunksDir = join(mainDir, "chunks");
  if (existsSync(chunksDir)) {
    for (const name of readdirSync(chunksDir)) {
      if (name.endsWith(".js")) files.push(join(chunksDir, name));
    }
  }
  return files;
}

/**
 * Throws unless the app built in `checkout` is a test build. Any other build ignores the fakes a
 * launch asks for, so a Meeting would record with the real microphone and download the real speech
 * model (#2941).
 */
export function assertTestBuild(checkout = resolve(__dirname, "..")): void {
  const remaining = new Set(FAKES);
  for (const file of mainBuildFiles(checkout)) {
    const built = readFileSync(file, "utf8");
    for (const fake of remaining) {
      if (built.includes(fake)) remaining.delete(fake);
    }
    if (remaining.size === 0) return;
  }
  throw new Error(
    `${join(checkout, "out")} is not a test build, so the app would use the real microphone and the real models. Build it first: npx electron-vite build --mode test`,
  );
}
