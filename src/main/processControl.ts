import { type ChildProcess, spawn } from "node:child_process";

/**
 * Whether an environment variable's name looks like it holds a secret: it
 * contains KEY, SECRET, TOKEN, PASSWORD or CREDENTIAL, in any case
 * (`GITHUB_TOKEN`, `OPENAI_API_KEY`, `PGPASSWORD`).
 */
export const looksLikeSecret = (name: string): boolean =>
  /KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL/i.test(name);

/**
 * Stops a process and every process it started, at once: its process group
 * on macOS and Linux (started as the group's leader), its process tree on
 * Windows. Best effort: one that has gone already is fine.
 */
export function stopProcessTree(child: ChildProcess): void {
  const { pid } = child;
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return;
  const killChild = () => {
    try {
      child.kill("SIGKILL");
    } catch {
      // Gone already.
    }
  };
  if (process.platform === "win32") {
    try {
      const taskkill = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      taskkill.on("error", killChild);
    } catch {
      killChild();
    }
    return;
  }
  try {
    process.kill(-pid, "SIGSTOP");
  } catch {
    killChild();
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    killChild();
  }
}
