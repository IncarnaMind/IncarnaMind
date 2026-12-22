/**
 * The id a Word file saved with Citations carries, so that what is gone from it is only ever told
 * by its own record (#4949): a custom property, which Word keeps when it saves the file. It is a
 * digest of the random names of the marks the file holds, so it says nothing of them, and a file
 * written again with the same marks keeps its bytes.
 */
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { relationshipOfType, relationshipsOf } from "../documents/formats/officePackage";
import { elements, local, textOf } from "../documents/formats/xml";
import { openPackage } from "../documents/formats/zip";
import { checkWellFormed, PackageWriter, type PartText } from "./packagePatch/package";
import { appendInside, applySplices, endOf, startOf } from "./packagePatch/text";
import { XML_DECLARATION } from "./wordml";

const PROPERTY = "_im_file";
const ID_RE = /^[0-9a-f]{32}$/;
const DEFAULT_PART = "docProps/custom.xml";
const CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.custom-properties+xml";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006";
/** The format id every custom property has, by the standard. */
const FORMAT_ID = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}";

export const citationFileId = (marks: readonly string[]): string =>
  createHash("sha256")
    .update([...marks].sort().join("\n"))
    .digest("hex")
    .slice(0, 32);

async function customPart(writer: PackageWriter): Promise<(PartText & { name: string }) | null> {
  const name = relationshipOfType(
    await relationshipsOf(writer.zip, ""),
    "/custom-properties",
  )?.target;
  const part = name === undefined ? null : await writer.part(name);
  return name === undefined || part === null ? null : { ...part, name };
}

const ownProperty = ({ root }: PartText) =>
  elements(root).find((each) => local(each.name) === "property" && each.attrs.name === PROPERTY);

/** The id a file carries; null when it has none. Throws when its properties can't be read. */
export async function citationFileIdOf(data: Uint8Array): Promise<string | null> {
  const part = await customPart(new PackageWriter(openPackage(data)));
  const property = part && ownProperty(part);
  const id = property ? textOf(property).trim() : "";
  return ID_RE.test(id) ? id : null;
}

/** The file with `id` as the one it carries, or with none; the same bytes when it already is so. */
export async function withCitationFileId(data: Uint8Array, id: string | null): Promise<Uint8Array> {
  const writer = new PackageWriter(openPackage(data));
  const part = await customPart(writer);
  const own = part && ownProperty(part);
  if ((own ? textOf(own).trim() : null) === id) return data;
  const pids = part ? elements(part.root).map((each) => Number(each.attrs.pid) || 0) : [];
  const property =
    id === null
      ? ""
      : `<property xmlns="${OFFICE}/custom-properties" xmlns:vt="${OFFICE}/docPropsVTypes" ` +
        `fmtid="${FORMAT_ID}" pid="${own?.attrs.pid ?? Math.max(1, ...pids) + 1}" ` +
        `name="${PROPERTY}"><vt:lpwstr>${id}</vt:lpwstr></property>`;
  if (part) {
    const splice = own
      ? { from: startOf(own), to: endOf(own), text: property }
      : appendInside(part.text, part.root, property);
    writer.set(part.name, applySplices(part.text, [splice]));
  } else {
    const name = writer.has(DEFAULT_PART)
      ? writer.freeName("docProps/custom", "xml")
      : DEFAULT_PART;
    writer.add(
      name,
      `${XML_DECLARATION}<Properties xmlns="${OFFICE}/custom-properties">${property}</Properties>`,
    );
    await writer.addContentType(name, CONTENT_TYPE);
    (await writer.relationshipsOf("")).add(`${OFFICE}/relationships/custom-properties`, name);
  }
  return writer.write(deflateRawSync, checkWellFormed);
}
