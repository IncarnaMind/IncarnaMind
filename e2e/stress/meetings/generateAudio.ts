import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildLongCallTurns } from "./audio";

export async function generateMeetingAudio(folder: string) {
  await buildLongCallTurns(folder, "en", 1000, 0);
  await buildLongCallTurns(folder, "zh-CN", 1000, 0);
  const files = await readdir(folder);
  await Promise.all(
    files.filter((name) => name.endsWith(".aiff")).map((name) => rm(join(folder, name))),
  );
  if (files.filter((name) => name.endsWith(".wav")).length !== 20)
    throw new Error("The meeting audio artifact must have 20 fixtures.");
}
