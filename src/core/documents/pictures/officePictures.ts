import { extractDocx } from "../formats/docx";
import { wordSheet } from "../formats/drawnPicture";
import { mainRootOf, OfficePackage } from "../formats/officePackage";
import { extractPptx } from "../formats/pptx";
import { openPackage, type ZipArchive } from "../formats/zip";
import { pictureProblem, pictureSize, pictureType } from "../web/pictures";
import {
  type DocumentPicture,
  LEAST_SIDE,
  largeEnough,
  MOST_BYTES,
  type NextPicture,
} from "./found";

type PackagePicture = DocumentPicture & { part: string };

async function slidePictures(bytes: Uint8Array): Promise<PackagePicture[]> {
  const { slides } = await extractPptx(bytes);
  return slides.flatMap(({ number, images }) =>
    images
      .filter(({ place }) => place === null || largeEnough(place))
      .map(({ part, place, crop, turned }) => ({
        unit: number,
        source: part,
        part,
        // A turned picture's lines don't stand where its rectangle has them.
        place: turned ? null : place,
        ...(crop && { crop }),
      })),
  );
}

async function wordFilePictures(bytes: Uint8Array): Promise<PackagePicture[]> {
  const { pictures } = await extractDocx(bytes);
  if (pictures.length === 0) return [];
  const zip = openPackage(bytes);
  const pkg = new OfficePackage(zip);
  const main = await pkg.mainPart("word/document.xml");
  const root = mainRootOf(await zip.readText(main), main, "document", "Not a Word document");
  const rels = await pkg.relationships(main);
  const sheet = wordSheet(root);
  return pictures.flatMap(({ unit, rel, width, height, crop }) => {
    const target = rels.get(rel);
    const shares = { width: width / sheet.width, height: height / sheet.height };
    if (!target || target.external || unit < 1 || !largeEnough(shares)) return [];
    return [{ unit, source: rel, part: target.target, place: null, ...(crop && { crop }) }];
  });
}

/** A picture's file, unless it is none IncarnaMind reads, too large, or too small to hold a line. */
async function fileOf(
  zip: ZipArchive,
  part: string,
): Promise<{ file: Uint8Array; ownPixels: number } | null> {
  const file = await zip.read(part, MOST_BYTES).catch(() => undefined);
  const type = file && pictureType(file);
  if (!type || pictureProblem(file) !== null) return null;
  const size = pictureSize(file, type);
  if (!size || Math.min(size.width, size.height) < LEAST_SIDE) return null;
  // Copied out: the package's own bytes stay, while this moves to the core.
  return { file: new Uint8Array(file), ownPixels: size.width * size.height };
}

/** A deck's or a Word file's pictures, in order; one shown again is read once, where it is first. */
export async function* officePictures(
  kind: "pptx" | "docx",
  bytes: Uint8Array,
): AsyncGenerator<NextPicture> {
  const pictures = await (kind === "pptx" ? slidePictures(bytes) : wordFilePictures(bytes));
  const zip = openPackage(bytes);
  const read = new Set<string>();
  for (const { part, ...picture } of pictures) {
    if (read.has(part)) continue;
    read.add(part);
    const file = await fileOf(zip, part);
    yield file ? { found: { ...picture, ...file } } : { looking: true };
  }
}
