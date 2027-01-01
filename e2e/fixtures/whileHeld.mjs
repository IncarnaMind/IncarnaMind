import { existsSync } from "node:fs";

/**
 * Waits while a test keeps `<mode file>.held`. A stand-in reports the moment it has slipped, where
 * a model takes a turn, and a check's program is ended at its last report, read or not (#4036).
 */
export const whileHeld = async (modeFile) => {
  while (existsSync(`${modeFile}.held`)) await new Promise((resolve) => setTimeout(resolve, 20));
};
