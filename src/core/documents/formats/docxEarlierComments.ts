import { isEarlierCheckComment } from "../../../shared/checkComments";
import { readWordComments } from "./docxComments";
import { textIn } from "./docxRuns";
import { OfficePackage, relationshipOfType } from "./officePackage";
import { walk } from "./xml";
import { openPackage } from "./zip";

/** The `w:id` of each comment an earlier check's export left in a Word file, for its viewer. */
export async function earlierCheckCommentIds(bytes: Uint8Array): Promise<ReadonlySet<string>> {
  const zip = openPackage(bytes);
  const pkg = new OfficePackage(zip);
  const rels = await pkg.relationships(await pkg.mainPart("word/document.xml"));
  const { records } = await readWordComments(
    async (suffix) => {
      const target = relationshipOfType(rels, suffix)?.target;
      return target && zip.has(target) ? zip.readText(target) : undefined;
    },
    (comment) =>
      [...walk(comment)]
        .filter((each) => each.name === "w:p")
        .map((each) => textIn(each).trim())
        .join("\n"),
  );
  return new Set(
    records.filter(isEarlierCheckComment).flatMap(({ word }) => (word ? [String(word.id)] : [])),
  );
}
