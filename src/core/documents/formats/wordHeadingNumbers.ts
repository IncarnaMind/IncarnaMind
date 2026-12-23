import type { NodeJSON } from "../../../shared/blockJson";
import { BLOCK_ID_ATTRIBUTE } from "../../api";
import type { WordDocument } from "./docxImport";
import { drawnNumbers } from "./docxNumbers";
import type { WordPackage } from "./docxPackage";
import { relationshipOfType, relationshipsOf } from "./officePackage";
import { readStyleTable } from "./wordStyleTable";
import { child, parseXml } from "./xml";

/** The number Word draws before each heading, by Block id: a heading's Block doesn't hold it, as a list's item does. */
export async function wordHeadingNumbers(
  { zip, part }: WordPackage,
  { structure, root, places }: Pick<WordDocument, "structure" | "root" | "places">,
): Promise<Record<string, string>> {
  const rels = await relationshipsOf(zip, part);
  const rootOf = async (suffix: string) => {
    const target = relationshipOfType(rels, suffix)?.target;
    const xml = target && zip.has(target) ? await zip.readText(target) : undefined;
    return xml ? parseXml(xml) : undefined;
  };
  const numbering = await rootOf("/numbering");
  const body = child(root, "w:body");
  if (!numbering || !body) return {};
  const drawn = drawnNumbers(body, numbering, readStyleTable(await rootOf("/styles")));
  const numbersIn = (node: NodeJSON): [string, string][] => {
    if (node.type !== "heading") return (node.content ?? []).flatMap(numbersIn);
    const id = node.attrs?.[BLOCK_ID_ATTRIBUTE];
    const source = typeof id === "string" ? structure.sources.get(id) : undefined;
    const paragraph = source && places.get(source.n);
    const number = paragraph && drawn.get(paragraph);
    return number ? [[id as string, number]] : [];
  };
  return Object.fromEntries(structure.blocks.flatMap(numbersIn));
}
