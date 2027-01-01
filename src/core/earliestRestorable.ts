import { RECENTLY_DELETED_DAYS } from "./api";

/** What was deleted before this moment can't come back. */
export const earliestRestorable = (now: string) =>
  new Date(Date.parse(now) - RECENTLY_DELETED_DAYS * 24 * 60 * 60 * 1000).toISOString();
