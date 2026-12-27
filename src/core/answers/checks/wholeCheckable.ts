import { isFileCheckTarget } from "../../../shared/fileCheckTarget";

export const onlyHeadingLines = (
  mindId: string,
  figures: readonly string[] | null,
  blocks: readonly string[] | null,
  lines: readonly { element: { nodeName: string } }[],
): boolean =>
  !isFileCheckTarget(mindId) &&
  figures === null &&
  blocks === null &&
  lines.length > 0 &&
  lines.every(({ element }) => element.nodeName === "heading");
