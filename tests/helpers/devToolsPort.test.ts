import type { ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { devToolsPort, startLifecycleCopy } from "../../e2e/lifecycle";

const folders: string[] = [];
const copies: ChildProcess[] = [];
afterEach(() => {
  for (const copy of copies.splice(0)) copy.kill("SIGKILL");
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A packaged app stand-in that runs `script` in a shell. */
function copyRunning(script: string): ChildProcess {
  const home = mkdtempSync(join(tmpdir(), "incarnamind-devtools-port-"));
  folders.push(home);
  const executable = join(home, "app.sh");
  writeFileSync(executable, `#!/bin/sh\n${script}\n`);
  chmodSync(executable, 0o755);
  const copy = startLifecycleCopy(join(home, "data"), home, ["--remote-debugging-port=0"], {
    INCARNAMIND_PACKAGED_APP: executable,
  });
  copies.push(copy);
  return copy;
}

test.skipIf(process.platform === "win32")(
  "a copy's DevTools port is the one Chromium says it listens on",
  async () => {
    const copy = copyRunning(
      [
        "echo '[5736:1129/022351.640000:WARNING:sandbox_linux.cc:405] InitializeSandbox() called with multiple threads.' >&2",
        "sleep 0.2",
        "echo 'DevTools listening on ws://127.0.0.1:41235/devtools/browser/53daebdf-9df3-482e-acb3-4df4e40248bc' >&2",
        "sleep 30",
      ].join("\n"),
    );
    expect(await devToolsPort(copy, 10_000)).toBe(41_235);
  },
);

test.skipIf(process.platform === "win32")(
  "a copy that ends before it has a DevTools port fails with its exit code and its last words",
  async () => {
    const copy = copyRunning(
      [
        "echo '[66163:1129/092315.118367:ERROR:devtools_http_handler.cc:311] Cannot start http server for devtools.' >&2",
        "echo 'Missing X server or $DISPLAY' >&2",
        "exit 3",
      ].join("\n"),
    );
    await expect(devToolsPort(copy, 30_000)).rejects.toThrow(
      /ended \(exit code 3, signal null\) before printing its DevTools port[\s\S]*Cannot start http server for devtools\.\nMissing X server or \$DISPLAY$/,
    );
  },
);
