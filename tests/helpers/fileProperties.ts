import { escapeXml } from "./word";
import type { ZipInput } from "./zip";

const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006";

/** What Office saves about a file beside its pages: its title, its headings and a picture of page one; `written`, its subject, keywords and comments. */
export function fileProperties(title: string, titles: readonly string[], written = "") {
  const parts: ZipInput[] = [
    {
      name: "docProps/core.xml",
      data: `${DECLARATION}<cp:coreProperties xmlns:cp="${PACKAGE}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title)}</dc:title><dc:creator>Dana Kim</dc:creator>${written && `<dc:subject>${escapeXml(written)}</dc:subject><cp:keywords>${escapeXml(written)}</cp:keywords><dc:description>${escapeXml(written)}</dc:description>`}</cp:coreProperties>`,
    },
    {
      name: "docProps/app.xml",
      data: `${DECLARATION}<Properties xmlns="${OFFICE}/extended-properties" xmlns:vt="${OFFICE}/docPropsVTypes"><TitlesOfParts><vt:vector size="${titles.length}" baseType="lpstr">${titles.map((each) => `<vt:lpstr>${escapeXml(each)}</vt:lpstr>`).join("")}</vt:vector></TitlesOfParts><Application>Office</Application></Properties>`,
    },
    { name: "docProps/thumbnail.jpeg", data: Buffer.from("picture of page one") },
  ];
  const relationships =
    `<Relationship Id="rIdCore" Type="${PACKAGE}/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `<Relationship Id="rIdApp" Type="${OFFICE}/relationships/extended-properties" Target="docProps/app.xml"/>` +
    `<Relationship Id="rIdPicture" Type="${PACKAGE}/relationships/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/>`;
  return { parts, relationships };
}

/** What a file's properties say: its title, its headings, and whether it has the picture. */
export function readFileProperties(files: ReadonlyMap<string, Buffer>) {
  const text = (name: string) => files.get(name)?.toString("utf8") ?? "";
  const inside = (xml: string, name: string) =>
    [...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, "g"))].map((each) => each[1]);
  return {
    title: inside(text("docProps/core.xml"), "dc:title")[0],
    titles: inside(text("docProps/app.xml"), "vt:lpstr"),
    picture:
      files.has("docProps/thumbnail.jpeg") || text("_rels/.rels").includes("metadata/thumbnail"),
  };
}
