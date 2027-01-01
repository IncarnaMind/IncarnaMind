import type { NodeJSON } from "../../../shared/blockJson";
import { child, type XmlElement } from "../../documents/formats/xml";
import type { Pendings, TableCell } from "../../mindText";
import {
  applySplices,
  closeTag,
  endOf,
  openTag,
  type Splice,
  selfClosing,
  sliceOf,
  startOf,
} from "../packagePatch/text";
import { trackBlocks } from "../wordReview";
import * as tableChanges from "./tableChanges";
import type { TablePatchHost } from "./tablePatch";

/** Rebuilds one `<w:tc>` element inside a rebuilt Word table, routing continuation splices out. */
export function rebuiltCell(
  host: TablePatchHost,
  node: NodeJSON,
  origin: { tc: XmlElement; node: NodeJSON } | null,
  shape: TableCell,
  width: number,
  tracking: tableChanges.CellTrackingContext,
  baseRowPending: Pendings,
  curRowPending: Pendings,
  emittedConts: ReadonlySet<XmlElement> | undefined,
  continuedSplices: Map<XmlElement, Splice[]>,
  stripped?: { del?: boolean; ins?: boolean },
): string {
  const { text } = host;
  const { tcPrXml, wrapUserBody } = tableChanges.rebuiltCellProperties(
    text,
    node,
    origin,
    shape,
    width,
    tracking,
  );
  let content: string;
  if (origin) {
    const { tc } = origin;
    const activeExtra = (host.merged.get(origin.node) ?? []).filter((each) =>
      emittedConts?.has(each),
    );
    const allSplices = host.cell(
      tc,
      origin.node,
      node,
      baseRowPending,
      curRowPending,
      activeExtra,
      stripped,
    );
    const start = startOf(tc);
    const end = endOf(tc);
    const ownSplices: Splice[] = [];
    for (const splice of allSplices) {
      if (splice.from >= start && splice.to <= end) {
        ownSplices.push({ ...splice, from: splice.from - start, to: splice.to - start });
      } else {
        const target = activeExtra.find(
          (contTc) => splice.from >= startOf(contTc) && splice.to <= endOf(contTc),
        );
        if (target) {
          const list = continuedSplices.get(target) ?? [];
          list.push(splice);
          continuedSplices.set(target, list);
        }
      }
    }
    const patched = applySplices(sliceOf(text, tc), ownSplices);
    const own = child(tc, "w:tcPr");
    const from = (own ? endOf(own) : (tc.openEnd ?? start)) - start;
    content = selfClosing(tc) ? "" : patched.slice(from, patched.length - closeTag(tc).length);
  } else {
    content = host
      .currentOf(node.content ?? [])
      .map((counterpart) => host.counterpartXml(counterpart))
      .join("");
  }
  const trimmed = content.trimEnd();
  if (
    !trimmed.endsWith("</w:p>") &&
    !trimmed.endsWith("<w:p/>") &&
    !(trimmed.endsWith("</w:sdt>") && /<w:p[\s/>]/.test(trimmed))
  )
    content += "<w:p/>";
  const userInsert = wrapUserBody ? host.review.user("insert") : null;
  if (userInsert) content = trackBlocks(content, userInsert, host.ids);
  const open = origin ? openTag(text, origin.tc) : "<w:tc>";
  return `${open}${tcPrXml}${content}</w:tc>`;
}
