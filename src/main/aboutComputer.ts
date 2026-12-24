import { cpus, totalmem } from "node:os";
import { app } from "electron";
import { freeBytesAt } from "./startupError";

const MB = 1024 * 1024;

/** Windows refuses the path of a Desktop that isn't there: null then, as for the Documents folder (./documentsFolder). */
function desktopInOneDrive(): boolean | null {
  try {
    return /[\\/]OneDrive\b/i.test(app.getPath("desktop"));
  } catch {
    return null;
  }
}

/** What a fault can hang on and nobody thinks to say: never a path, only what is true of it. */
export function aboutTheComputer(dataDir: string) {
  return {
    freeDiskMb: Math.round(freeBytesAt(dataDir) / MB),
    memoryMb: Math.round(totalmem() / MB),
    cpus: cpus().length,
    language: app.getPreferredSystemLanguages()[0],
    desktopInOneDrive: desktopInOneDrive(),
    homeInAscii: /^[\x20-\x7e]*$/.test(app.getPath("home")),
  };
}
