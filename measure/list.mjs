import { globSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "@babel/parser";
import { marked, marks } from "./marks.mjs";
const all = [];
for (const path of globSync("src/renderer/**/*.tsx").sort()) {
  const rel = path.slice("src/renderer/".length);
  const code = readFileSync(path, "utf8");
  all.push(...marks(code, rel));
  try { parse(marked(code, rel), { sourceType: "module", plugins: ["typescript", "jsx"] }); } catch (error) { console.log(rel, error.message); }
}
writeFileSync(process.argv[2], JSON.stringify(all.map(({ at, ...each }) => each)));
console.log(all.length, "marked;", all.filter((e) => e.intrinsic).length, "drawn;", all.filter((e) => e.intrinsic && !e.testid).length, "drawn with no test id");
