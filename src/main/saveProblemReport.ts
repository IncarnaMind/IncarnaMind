import { readdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, type IpcMainInvokeEvent, shell } from "electron";
import type { Core } from "../core";
import type { Language } from "../core/language";
import { FILES_CHANNELS } from "../shared/bridge";
import { translate } from "../shared/i18n";
import { aboutTheComputer } from "./aboutComputer";
import { createScrubber } from "./crashScrubber";
import { documentsFolder } from "./documentsFolder";
import { handle } from "./ipc";
import { logFileNames, logsFolder } from "./log";
import { ownWords, problemReport } from "./problemReport";
import { programsSeen } from "./programsSeen";
import { showSaveDialog } from "./systemDialogs";

/** The log's text, oldest entry first; null when none of it can be read. */
async function readLog(dataDir: string): Promise<string | null> {
  const read = await Promise.all(
    logFileNames().map((name) =>
      readFile(join(logsFolder(dataDir), name), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") console.error("A log file couldn't be read:", error);
        return null;
      }),
    ),
  );
  const found = read.filter((text) => text !== null);
  return found.length > 0 ? found.reverse().join("\n") : null;
}

/** The main process's own code, which this module is built into. */
function* ownCode() {
  for (const name of readdirSync(__dirname)) {
    if (name.endsWith(".js")) yield readFileSync(join(__dirname, name), "utf8");
  }
}

/**
 * Writes a problem report where the User chooses and shows it in their file manager, so they can
 * read it before they attach it anywhere. Nothing is sent. False when they chose nowhere.
 */
export async function saveProblemReport(
  window: BrowserWindow | null,
  dataDir: string,
  language: Language,
): Promise<boolean> {
  const documents = documentsFolder(() => app.getPath("documents"), homedir(), console);
  const { canceled, filePath } = await showSaveDialog(window, {
    title: translate(language, "problemReport.save.title"),
    defaultPath: join(documents, `${translate(language, "problemReport.title")}.txt`),
    filters: [{ name: "TXT", extensions: ["txt"] }],
  });
  if (canceled || !filePath) return false;
  const computer = aboutTheComputer(dataDir);
  const report = problemReport({
    facts: {
      version: app.getVersion(),
      system: process.platform,
      systemVersion: process.getSystemVersion(),
      arch: process.arch,
      locale: computer.language ?? "",
      memoryMb: computer.memoryMb,
      freeDiskMb: computer.freeDiskMb,
      desktopInOneDrive: computer.desktopInOneDrive,
      programs: [...programsSeen.values()],
    },
    log: await readLog(dataDir),
    own: ownWords(ownCode()),
    scrubber: createScrubber({ homeDir: app.getPath("home"), dataDir }),
    language,
  });
  await writeFile(filePath, report);
  shell.showItemInFolder(filePath);
  return true;
}

/** The window's "Save a problem report…", in Send feedback. */
export function serveProblemReport(
  core: Core,
  dataDir: string,
  trusted: (event: IpcMainInvokeEvent) => boolean,
): void {
  handle(FILES_CHANNELS.saveProblemReport, async (event) => {
    if (!trusted(event)) throw new Error("Refused a call from an unknown page.");
    const { language } = await core.getSettings();
    return saveProblemReport(BrowserWindow.fromWebContents(event.sender), dataDir, language);
  });
}
