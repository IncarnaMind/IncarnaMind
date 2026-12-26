/**
 * What an export cut in two when a paragraph went that held one end of it.
 *
 * - A comment over several paragraphs, whose end and mark went with the last of them: Word doesn't
 *   show a comment without its mark, so it ends with the words it still covers.
 * - A field over several paragraphs, as a table of contents is, whose first or last went: Word
 *   can't read one half, so the paragraphs left hold the whole field. What the User wrote between
 *   them goes after it: Word throws away what stands in a field when it updates it.
 */
import {
  descendants,
  elements,
  parseXml,
  walk,
  type XmlElement,
} from "../../documents/formats/xml";
import {
  applySplices,
  closeTag,
  endOf,
  parentsOf,
  type Splice,
  sliceOf,
  startOf,
} from "../packagePatch/text";
import { withoutCopiedIds } from "./controls";
import { readFields } from "./readFields";

/**
 * `trackedIds`: an id for one more tracked change, when the User's edits are tracked, so what they
 * took out is still there, as their deletion; null when they aren't.
 */
export function mendPairs(
  base: { text: string; root: XmlElement },
  text: string,
  trackedIds: (() => number) | null,
): string {
  if (text === base.text) return text;
  const whole = trackedIds ? wholeDeletions(base.text, text, trackedIds) : text;
  const mended = mendFields(base, whole, trackedIds !== null);
  return mendComments(
    base,
    trackedIds ? withoutCopiedIds(typedAfterFields(base.text, mended)) : mended,
  );
}

/**
 * One end of a field deleted and not the other: accepted, the deletion would leave half a field,
 * and what follows it in Word's hands. That end stays, outside the deletion, as Word itself keeps it.
 */
function wholeDeletions(before: string, text: string, newId: () => number): string {
  const root = parseXml(text);
  const parents = parentsOf(root);
  const deletionOf = (element: XmlElement) => {
    let at = parents.get(element);
    while (at && at.name !== "w:del") at = parents.get(at);
    return at;
  };
  const stays = new Map<XmlElement, Set<XmlElement>>();
  for (const { begin, end } of readFields(root)) {
    const [from, to] = [deletionOf(begin), deletionOf(end)];
    const deletion = from ?? to;
    if (!deletion || (from && to) || before.includes(sliceOf(text, deletion))) continue;
    const runs = elements(deletion);
    const at = runs.findIndex((run) => elements(run).includes(from ? begin : end));
    const until = from ? runs.findIndex((run, index) => index >= at && marksSeparate(run)) : at;
    const kept = stays.get(deletion) ?? new Set<XmlElement>();
    for (const run of runs.slice(at, until + 1)) kept.add(run);
    stays.set(deletion, kept);
  }
  const splices = [...stays].map(([deletion, kept]): Splice => {
    const open = text.slice(startOf(deletion), deletion.openEnd ?? 0);
    let written = "";
    let deleted = "";
    let used = false;
    const flush = () => {
      if (!deleted) return;
      const tag = used ? open.replace(/w:id="[^"]*"/, `w:id="${newId()}"`) : open;
      written += `${tag}${deleted}${closeTag(deletion)}`;
      deleted = "";
      used = true;
    };
    for (const each of elements(deletion)) {
      if (!kept.has(each)) deleted += sliceOf(text, each);
      else {
        flush();
        written += sliceOf(text, each).replaceAll("w:delInstrText", "w:instrText");
      }
    }
    flush();
    return { from: startOf(deletion), to: endOf(deletion), text: written };
  });
  return applySplices(text, splices);
}

const marksSeparate = (run: XmlElement) =>
  elements(run).some((each) => each.attrs["w:fldCharType"] === "separate");

/** The file's comments, by `w:id`, whose mark went from the main part with all the words they were on. */
export function unmarkedComments(before: XmlElement, text: string): Set<string> {
  const marks = byId(before, "w:commentReference");
  if (marks.size === 0) return new Set();
  const now = byId(parseXml(text), "w:commentReference");
  return new Set([...marks.keys()].filter((id) => !now.has(id)));
}

const byId = (root: XmlElement, name: string) =>
  new Map(descendants(root, name).map((each) => [each.attrs["w:id"] ?? "", each]));

function mendComments(base: { text: string; root: XmlElement }, text: string): string {
  const marks = byId(base.root, "w:commentReference");
  if (marks.size === 0) return text;
  const root = parseXml(text);
  const now = byId(root, "w:commentReference");
  const starts = byId(root, "w:commentRangeStart");
  const cut = [...marks].filter(([id]) => !now.has(id) && starts.has(id));
  if (cut.length === 0) return text;
  const ends = byId(root, "w:commentRangeEnd");
  const parents = parentsOf(base.root);
  const before = descendants(base.root, "w:p");
  const paragraphs = descendants(root, "w:p");
  const splices: Splice[] = [];
  for (const [id, mark] of cut) {
    const start = startOf(starts.get(id) as XmlElement);
    const run = parents.get(mark) ?? mark;
    const written = new Map(
      paragraphs.filter((p) => endOf(p) > start).map((p) => [sliceOf(text, p), p]),
    );
    const last = before
      .filter((p) => endOf(p) < startOf(mark))
      .reverse()
      .flatMap((p) => written.get(sliceOf(base.text, p)) ?? [])[0];
    const home = last ?? paragraphs.findLast((p) => startOf(p) < start && endOf(p) > start);
    if (!home) continue;
    const at = endOf(home) - closeTag(home).length;
    const end = ends.get(id);
    if (end) splices.push({ from: startOf(end), to: endOf(end), text: "" });
    // Its words went too: the comment goes with them, and the export says so.
    if (!/<w:(?:t|delText)[\s>]/.test(text.slice(start, at))) {
      const open = starts.get(id) as XmlElement;
      splices.push({ from: start, to: endOf(open), text: "" });
      continue;
    }
    splices.push({
      from: at,
      to: at,
      text: `<w:commentRangeEnd w:id="${id}"/>${sliceOf(base.text, run)}`,
    });
  }
  return applySplices(text, splices);
}

function paragraphAround(parents: ReadonlyMap<XmlElement, XmlElement>, element: XmlElement) {
  let at = parents.get(element);
  while (at && at.name !== "w:p") at = parents.get(at);
  return at;
}

/** A field's runs in its first paragraph up to its result, and its end, each as the file has it. */
interface Halves {
  members: XmlElement[];
  head: string;
  tail: string;
}

function spanningFields(base: { text: string; root: XmlElement }): Halves[] {
  const parents = parentsOf(base.root);
  return readFields(base.root).flatMap((field) => {
    const [first, last] = [field.begin, field.end].map((each) => paragraphAround(parents, each));
    const parent = first && parents.get(first);
    if (!first || !last || first === last || !parent || parents.get(last) !== parent) return [];
    const siblings = elements(parent);
    const members = siblings.slice(siblings.indexOf(first), siblings.indexOf(last) + 1);
    const separate = [...walk(first)].find(
      (each) =>
        each.name === "w:fldChar" &&
        each.attrs["w:fldCharType"] === "separate" &&
        startOf(each) > startOf(field.begin),
    );
    const [from, to, end] = [field.begin, separate, field.end].map(
      (each) => each && parents.get(each),
    );
    if (!from || !to || !end) return [];
    if (parents.get(from) !== first || parents.get(to) !== first || parents.get(end) !== last)
      return [];
    return [
      {
        members,
        head: base.text.slice(startOf(from), endOf(to)),
        tail: sliceOf(base.text, end),
      },
    ];
  });
}

function mendFields(
  base: { text: string; root: XmlElement },
  text: string,
  tracked: boolean,
): string {
  let out = text;
  for (const { members, head, tail } of spanningFields(base)) {
    const found: { member: XmlElement; from: number; to: number }[] = [];
    for (const member of members) {
      const xml = sliceOf(base.text, member);
      const from = out.indexOf(xml, found.at(-1)?.to ?? 0);
      if (from >= 0) found.push({ member, from, to: from + xml.length });
    }
    const [first, last] = [found[0], found.at(-1)];
    if (!first || !last) continue;
    const gaps = found.slice(1).map((each, at) => out.slice(found[at]?.to ?? each.from, each.from));
    const whole = first.member === members[0] && last.member === members.at(-1);
    let between = "";
    const keptGaps = gaps.map((gap) => {
      if (!tracked || !whole || !gap.trim()) {
        between += gap;
        return "";
      }
      const wrapped = `<root>${gap}</root>`;
      let kept = "";
      for (const child of elements(parseXml(wrapped))) {
        const properties = elements(child).find((each) => each.name === "w:pPr");
        const mark = properties && elements(properties).find((each) => each.name === "w:rPr");
        if (child.name === "w:p" && mark && elements(mark).some((each) => each.name === "w:del"))
          kept += sliceOf(wrapped, child);
        else between += sliceOf(wrapped, child);
      }
      return kept;
    });
    if (whole ? !between.trim() : tracked) continue;
    const kept = found.map((each) => out.slice(each.from, each.to));
    if (first.member !== members[0]) kept[0] = withHead(kept[0] ?? "", head);
    if (last.member !== members.at(-1))
      kept[kept.length - 1] = (kept.at(-1) ?? "").replace(/<\/w:p>$/, `${tail}</w:p>`);
    out =
      out.slice(0, first.from) +
      kept.map((part, at) => (keptGaps[at - 1] ?? "") + part).join("") +
      between +
      out.slice(last.to);
  }
  return out;
}

/** What the User wrote beside a line they took out, still in the field with the deletion: it goes after it. */
function typedAfterFields(before: string, text: string): string {
  const root = parseXml(text);
  const parents = parentsOf(root);
  const styleOf = (p: XmlElement) => descendants(p, "w:pStyle")[0]?.attrs["w:val"];
  const isTyped = (p: XmlElement) =>
    /^<w:p(?:\s[^>]*)?><w:pPr>(?:(?!<\/w:pPr>).)*<w:rPr>\s*<w:ins /s.test(sliceOf(text, p)) &&
    !before.includes(sliceOf(text, p));
  const splices = readFields(root).flatMap(({ begin, end }): Splice[] => {
    const [first, last] = [begin, end].map((each) => paragraphAround(parents, each));
    const parent = first && parents.get(first);
    if (!first || !last || first === last || !parent || parents.get(last) !== parent) return [];
    const siblings = elements(parent);
    const typed = siblings
      .slice(siblings.indexOf(first) + 1, siblings.indexOf(last))
      .filter((p) => p.name === "w:p" && styleOf(p) !== styleOf(first) && isTyped(p));
    if (typed.length === 0) return [];
    const after = typed.map((p) => sliceOf(text, p)).join("");
    return [
      ...typed.map((p) => ({ from: startOf(p), to: endOf(p), text: "" })),
      { from: endOf(last), to: endOf(last), text: after },
    ];
  });
  return splices.length > 0 ? applySplices(text, splices) : text;
}

const withHead = (paragraph: string, head: string) =>
  paragraph.replace(
    /^<w:p(?:\s[^>]*)?>(?:<w:pPr\s*\/>|<w:pPr[\s>].*?<\/w:pPr>(?!<\/w:pPrChange>))?/s,
    (all) => all + head,
  );
