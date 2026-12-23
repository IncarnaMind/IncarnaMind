import { errorCodeOf } from "./errors";

/** Windows' answer when a program holds the file so nobody else may read it. */
export const isHeldToRead = (error: unknown): boolean => errorCodeOf(error) === "EBUSY";

const HELD_TO_REPLACE = new Set(["EPERM", "EACCES", "EBUSY"]);

/** What Windows answers when the file to replace is open in any program, this one too. */
export const isHeldToReplace = (error: unknown): boolean => HELD_TO_REPLACE.has(errorCodeOf(error));
