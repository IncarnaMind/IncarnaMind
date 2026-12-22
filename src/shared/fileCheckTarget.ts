/** What starts the target id of a file's or a Canvas's check, which never collides with a Note's id (#4170). */
export const FILE_CHECK_PREFIX = "file:";

export const isFileCheckTarget = (targetId: string): boolean =>
  targetId.startsWith(FILE_CHECK_PREFIX);
