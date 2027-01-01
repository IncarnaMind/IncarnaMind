/** The pictures of a Markdown export: files beside the text, named after their bytes. */
import { createHash } from "node:crypto";
import type { Block, Image, Inline } from "../mindText";

/** A picture written beside a Markdown export, which the text links by `name`. */
export interface MarkdownPicture {
  name: string;
  mediaType: string;
  data: Uint8Array;
}

/**
 * Where a picture stands in the text: a data URL becomes a file beside the .md,
 * named after its bytes so the same picture is never written twice and a name
 * never changes; a picture from the web keeps its address.
 */
export function pictureFile(
  image: Image,
  pictures: MarkdownPicture[],
): { src: string; alt?: string } | null {
  if (!image.src.startsWith("data:")) return image.src ? { src: image.src } : null;
  const decoded = decodeDataUrl(image.src);
  if (!decoded) return null;
  const name = pictureName(decoded);
  if (!pictures.some((each) => each.name === name)) {
    pictures.push({ name, mediaType: decoded.mediaType, data: decoded.data });
  }
  return { src: name, alt: image.alt };
}

/**
 * Where a picture kept in the Note's data stands, for an outside agent: a short token that keeps
 * models from thinking the picture's bytes are missing (#3465, #4936).
 */
export const PICTURE_IN_NOTE = "picture-in-note";

/** Former `PICTURE_IN_NOTE` value still accepted when editing a Note read before an update (#4936). */
export const LEGACY_PICTURE_IN_NOTE = "shown in the Note; its data is left out here";

/**
 * The picture files a Markdown export writes beside it, by the names it writes, each once
 * (#1937), in the order the text first links them.
 */
export function picturesBeside(blocks: readonly Block[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const count = (image: Image) => {
    if (!image.src.startsWith("data:")) return;
    const decoded = decodeDataUrl(image.src);
    if (!decoded) return;
    const name = pictureName(decoded);
    if (seen.has(name)) return;
    seen.add(name);
    names.push(name);
  };
  const inline = (items: readonly Inline[]) => {
    for (const item of items) {
      if (item.kind === "image") count(item.image);
      else if (item.kind === "footnote") inline(item.content);
    }
  };
  const block = (each: Block) => {
    switch (each.kind) {
      case "paragraph":
      case "heading":
      case "question":
        inline(each.content);
        break;
      case "list":
        for (const item of each.items) item.forEach(block);
        break;
      case "quote":
        each.content.forEach(block);
        break;
      case "table":
        for (const row of each.rows) for (const cell of row) cell.content.forEach(block);
        break;
      case "image":
        count(each.image);
        break;
      case "chart":
        for (const row of each.table) for (const cell of row) cell.content.forEach(block);
        break;
      default:
        break;
    }
  };
  blocks.forEach(block);
  return names;
}

function pictureName(decoded: { data: Uint8Array; extension: string }): string {
  return `picture-${createHash("sha256").update(decoded.data).digest("hex").slice(0, 12)}.${decoded.extension}`;
}

/** Whether a file named `name` holds exactly what a picture file of that name holds (#1937). */
export function isPictureFile(name: string, data: Uint8Array): boolean {
  const extension = name.slice(name.lastIndexOf(".") + 1);
  return name === pictureName({ data, extension });
}

/** A `data:` URL's bytes and media type, and the extension Outlook and Word use for them. */
function decodeDataUrl(
  url: string,
): { data: Uint8Array; mediaType: string; extension: string } | null {
  const match = /^data:(image\/[\w.+-]+);base64,([\s\S]*)$/i.exec(url);
  if (!match?.[1] || !match[2]) return null;
  const extension = match[1].slice("image/".length).toLowerCase().replace("jpeg", "jpg");
  if (!/^(png|jpg|gif|webp)$/.test(extension)) return null;
  const data = new Uint8Array(Buffer.from(match[2], "base64"));
  return data.length > 0 ? { data, mediaType: match[1], extension } : null;
}
