import type { TextUnit } from "../../../shared/units";
import type { ScanJob } from "../processing";

/** The pages read before the job, by page number: none when the file is another version now. */
export function pagesReadBefore(keep: ScanJob["keep"], contentHash: string) {
  const { units = [], older = [] } = keep?.contentHash === contentHash ? keep : {};
  const byPage = (pages: readonly TextUnit[]) => new Map(pages.map((unit) => [unit.page, unit]));
  return { keep: byPage(units), older: byPage(older) };
}
