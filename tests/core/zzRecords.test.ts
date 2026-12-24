import { readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "vitest";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess } from "../helpers/documents";
test("records", async () => {
  const FILES = resolve("walk/named-sources/files");
  const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
  const added = await addAndProcess(core, ["papers", "文献"].flatMap((f) => readdirSync(join(FILES, f)).sort().map((n) => join(FILES, f, n))));
  writeFileSync(resolve("../out/named/records.json"), JSON.stringify(added.map((d) => ({ name: d.name, reference: (d as { reference?: unknown }).reference }))));
}, 100_000);
