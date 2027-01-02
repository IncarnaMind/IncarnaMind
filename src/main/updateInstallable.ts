import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { dirname, posix } from "node:path";

const PERMISSION_CODES = new Set(["EACCES", "EPERM", "EROFS"]);

/** Strips Accept-Language from Chromium's updater net session so no system locale leaves. */
export function stripUpdateSessionHeaders(netSession: Pick<Electron.Session, "webRequest">): void {
  netSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    for (const name of Object.keys(requestHeaders)) {
      if (name.toLowerCase() === "accept-language") delete requestHeaders[name];
    }
    callback({ requestHeaders });
  });
}

function execText(file: string, args: readonly string[]): Promise<string | null> {
  return new Promise((done) => {
    execFile(file, args, (error, stdout) => {
      done(error ? null : stdout);
    });
  });
}

/** Parses macOS `df -P <path>` and `/sbin/mount` to tell whether `<path>` sits on a read-only volume. */
export function isMountedReadOnly(dfOutput: string, mountOutput: string): boolean {
  const line = dfOutput.trim().split(/\r?\n/)[1];
  const mountPoint = line?.match(/\s\d+%\s+(.+)$/)?.[1]?.trim();
  if (!mountPoint) return false;
  const marker = ` on ${mountPoint} (`;
  for (const row of mountOutput.split(/\r?\n/)) {
    const start = row.indexOf(marker);
    if (start === -1) continue;
    const end = row.lastIndexOf(")");
    if (end <= start + marker.length) continue;
    const flags = row
      .slice(start + marker.length, end)
      .split(",")
      .map((flag) => flag.trim());
    return flags.includes("read-only");
  }
  return false;
}

async function isReadOnlyVolumeMac(bundle: string): Promise<boolean> {
  const [dfOutput, mountOutput] = await Promise.all([
    execText("/bin/df", ["-P", bundle]),
    execText("/sbin/mount", []),
  ]);
  if (dfOutput === null || mountOutput === null) return false;
  return isMountedReadOnly(dfOutput, mountOutput);
}

/**
 * Squirrel.Mac only installs updates into an app signed with a Developer ID and not running from
 * App Translocation or a read-only volume (e.g. a mounted DMG). On Linux only an AppImage in a
 * writable folder replaces itself. If a check itself fails unexpectedly, fall through to today's
 * answer so updates are not lost over a flaky check.
 */
export async function canInstallUpdates(): Promise<boolean> {
  if (process.platform === "linux") {
    const appImage = process.env.APPIMAGE;
    if (!appImage) return false;
    try {
      accessSync(dirname(appImage), constants.W_OK);
      return true;
    } catch (error) {
      return !PERMISSION_CODES.has((error as NodeJS.ErrnoException).code ?? "");
    }
  }
  if (process.platform !== "darwin") return true;
  // …/IncarnaMind.app/Contents/MacOS/IncarnaMind → …/IncarnaMind.app
  const bundle = posix.resolve(process.execPath, "../../..");
  if (bundle.includes("/AppTranslocation/")) return false;
  if (await isReadOnlyVolumeMac(bundle)) return false;
  return new Promise((done) => {
    execFile("/usr/bin/codesign", ["--display", "--verbose=2", bundle], (error, _out, details) => {
      done(!error && /^Authority=Developer ID Application:/m.test(details));
    });
  });
}
