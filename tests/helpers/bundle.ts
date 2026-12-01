import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));

/** A module of the repository as a build with `define` bundles it for Node, as one text. */
export async function bundle(entry: string, define: Record<string, string>): Promise<string> {
  const output = await build({
    configFile: false,
    root,
    logLevel: "silent",
    define,
    build: { ssr: entry, write: false, minify: false },
  });
  const results = Array.isArray(output) ? output : "output" in output ? [output] : [];
  return results
    .flatMap((result) => result.output)
    .map((chunk) => (chunk.type === "chunk" ? chunk.code : ""))
    .join("\n");
}
