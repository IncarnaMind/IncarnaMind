/** Pictures held in a Note as data: URLs, read for a Word file: their type and size in pixels. */
export interface DecodedImage {
  data: Uint8Array;
  extension: "png" | "jpeg" | "gif" | "webp" | "bmp";
  /** In pixels. */
  width: number;
  height: number;
}

/** What each picture's part is, in a package's content types. */
export const PICTURE_TYPES: Readonly<Record<DecodedImage["extension"], string>> = {
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};

/**
 * A PNG, JPEG, GIF, WebP or BMP given as a data: URL, with its size. Images
 * elsewhere (on the web) aren't fetched: the export never goes online.
 */
export function decodeImage(src: string): DecodedImage | null {
  const match = /^data:image\/[\w.+-]+;base64,([\s\S]*)$/i.exec(src);
  if (!match?.[1]) return null;
  const data = Buffer.from(match[1], "base64");
  const size = imageSize(data);
  if (!size || size.width <= 0 || size.height <= 0) return null;
  return { data: new Uint8Array(data), ...size };
}

function imageSize(data: Buffer): Omit<DecodedImage, "data"> | null {
  // PNG: the IHDR chunk comes first.
  if (data.length >= 24 && data.readUInt32BE(0) === 0x89504e47) {
    return { extension: "png", width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (data.length >= 10 && data.toString("latin1", 0, 4) === "GIF8") {
    return { extension: "gif", width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  }
  // JPEG: the size is in the first start-of-frame segment.
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 <= data.length && data[offset] === 0xff) {
      const marker = data[offset + 1] as number;
      const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      if (isFrame) {
        return {
          extension: "jpeg",
          height: data.readUInt16BE(offset + 5),
          width: data.readUInt16BE(offset + 7),
        };
      }
      offset += 2 + data.readUInt16BE(offset + 2);
    }
  }
  if (data.length >= 30 && data.toString("latin1", 0, 4) === "RIFF") {
    if (data.toString("latin1", 8, 12) !== "WEBP") return null;
    const chunk = data.toString("latin1", 12, 16);
    if (chunk === "VP8 ") {
      const width = data.readUInt16LE(26) & 0x3fff;
      return { extension: "webp", width, height: data.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === "VP8L") {
      const bits = data.readUInt32LE(21);
      return {
        extension: "webp",
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === "VP8X") {
      return {
        extension: "webp",
        width: data.readUIntLE(24, 3) + 1,
        height: data.readUIntLE(27, 3) + 1,
      };
    }
    return null;
  }
  if (data.length >= 26 && data.toString("latin1", 0, 2) === "BM") {
    // A header of 12 bytes is OS/2's, with 16-bit sizes; a height below 0 is drawn top down.
    if (data.readUInt32LE(14) === 12) {
      return { extension: "bmp", width: data.readUInt16LE(18), height: data.readUInt16LE(20) };
    }
    return {
      extension: "bmp",
      width: data.readInt32LE(18),
      height: Math.abs(data.readInt32LE(22)),
    };
  }
  return null;
}
