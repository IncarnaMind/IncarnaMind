import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { devToolsPorts } from "../../e2e/lifecycle";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const stderrWith = (text: string) => {
  const folder = mkdtempSync(join(tmpdir(), "incarnamind-devtools-ports-"));
  folders.push(folder);
  const file = join(folder, "copy.stderr.log");
  writeFileSync(file, text);
  return file;
};

test("a copy's DevTools port is the one Chromium said it listens on", async () => {
  const file = stderrWith(
    [
      "[5736:1129/022351.640000:WARNING:sandbox/policy/linux/sandbox_linux.cc:405] InitializeSandbox() called with multiple threads in process gpu-process.",
      "",
      "DevTools listening on ws://127.0.0.1:41235/devtools/browser/53daebdf-9df3-482e-acb3-4df4e40248bc",
      "",
    ].join("\n"),
  );
  expect(await devToolsPorts(file)).toEqual([41235]);
});

test("a copy whose DevTools server didn't start has no port", async () => {
  const file = stderrWith(
    "[66163:1129/092315.118367:ERROR:content/browser/devtools/devtools_http_handler.cc:311] Cannot start http server for devtools.\n",
  );
  expect(await devToolsPorts(file)).toEqual([]);
});
