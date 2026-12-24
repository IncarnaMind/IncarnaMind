/** The pictures on a PDF's pages of text, each cut out of the page as it shows (#5038). */
import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api";
import type { PagePicture } from "../../adapters";
import type { SlidePlace } from "../formats/pptx";
import { FILLS, repeatedPictures } from "../largePictures";
import { loadPdfJs, type PdfJs, pdfjsDataUrls } from "../pdfjs";
import { type CanvasFactory, eachPicture, pagePicture, pictureObjects } from "../scan/pages";
import { PICTURE_LIMITS } from "../web/pictures";
import { LEAST_SIDE, largeEnough, type NextPicture, type TextBox } from "./found";

/** Two pictures nearer than this share of the page are one, drawn in strips. */
const TOUCHING = 0.004;
/** A page of more pictures than this is drawn of them: its strips are joined among its largest. */
const MOST_JOINED = 400;

interface Placed extends SlidePlace {
  /** What tells it from the file's others (see `pictureObjects`). */
  object: string;
  /** Its own size, "640x480"; "" when not given. */
  pixels: string;
}

type Viewport = ReturnType<PDFPageProxy["getViewport"]>;

/** The box round some points of a page, as shares of the page as it shows, without what is off it. */
function boxOf(points: readonly (readonly [number, number])[], viewport: Viewport): SlidePlace {
  const shown = points.map(([x, y]) => viewport.convertToViewportPoint(x, y));
  const within = (values: readonly number[], side: number): [number, number] => {
    const shares = values.map((each) => Math.min(Math.max(each / side, 0), 1));
    return [Math.min(...shares), Math.max(...shares)];
  };
  const [left, right] = within(
    shown.map(([x = 0]) => x),
    viewport.width,
  );
  const [top, bottom] = within(
    shown.map(([, y = 0]) => y),
    viewport.height,
  );
  return { left, top, width: right - left, height: bottom - top };
}

async function placedOn(page: PDFPageProxy, ops: PdfJs["OPS"]): Promise<Placed[]> {
  const viewport = page.getViewport({ scale: 1 });
  const placed: (Omit<Placed, "object"> & { name: string })[] = [];
  await eachPicture(page, ops, ([a, b, c, d, e, f], [name, width, height]) => {
    placed.push({
      ...boxOf(
        [
          [e, f],
          [e + a, f + b],
          [e + c, f + d],
          [e + a + c, f + b + d],
        ],
        viewport,
      ),
      name: typeof name === "string" ? name : "",
      pixels: typeof width === "number" && typeof height === "number" ? `${width}x${height}` : "",
    });
  });
  const objectOf = await pictureObjects(
    page,
    placed.map(({ name }) => name),
  );
  return placed.map(({ name, ...at }) => ({ ...at, object: objectOf(name) }));
}

const touch = (a: SlidePlace, b: SlidePlace): boolean =>
  a.left <= b.left + b.width + TOUCHING &&
  b.left <= a.left + a.width + TOUCHING &&
  a.top <= b.top + b.height + TOUCHING &&
  b.top <= a.top + a.height + TOUCHING;

/** How many pixels a region has, as fine as the largest picture in it is; undefined if unknown. */
function pixelsOf(region: SlidePlace, pictures: readonly Placed[]): number | undefined {
  const area = ({ width, height }: SlidePlace) => width * height;
  const [largest] = pictures
    .filter((each) => touch(each, region))
    .sort((a, b) => area(b) - area(a));
  const [width = 0, height = 0] = (largest?.pixels ?? "").split("x").map(Number);
  return largest && width * height > 0
    ? (width * height * area(region)) / area(largest)
    : undefined;
}

function around(a: SlidePlace, b: SlidePlace): SlidePlace {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(a.left + a.width, b.left + b.width) - left,
    height: Math.max(a.top + a.height, b.top + b.height) - top,
  };
}

/** The parts of a page its pictures cover, those that touch as one, from the top down. */
export function pictureRegions(pictures: readonly SlidePlace[]): SlidePlace[] {
  const area = ({ width, height }: SlidePlace) => width * height;
  let regions = [...pictures].sort((a, b) => area(b) - area(a)).slice(0, MOST_JOINED);
  for (let before = Infinity; regions.length < before; ) {
    before = regions.length;
    regions = regions.reduce<SlidePlace[]>((joined, each) => {
      const at = joined.findIndex((other) => touch(other, each));
      const other = joined[at];
      if (other) joined[at] = around(other, each);
      else joined.push(each);
      return joined;
    }, []);
  }
  return regions
    .filter((region) => largeEnough(region) && area(region) < FILLS)
    .sort((a, b) => a.top - b.top || a.left - b.left);
}

/** Where a page's own text stands, as shares of the page. */
async function textOn(page: PDFPageProxy): Promise<SlidePlace[]> {
  const viewport = page.getViewport({ scale: 1 });
  const { items } = await page.getTextContent();
  return items.flatMap((item) => {
    if (!("str" in item) || item.str.trim() === "") return [];
    const [a = 1, b = 0, , , x = 0, y = 0] = item.transform as number[];
    const length = Math.hypot(a, b) || 1;
    const along = [a / length, b / length] as const;
    const at = (over: number, up: number): [number, number] => [
      x + along[0] * over - along[1] * up,
      y + along[1] * over + along[0] * up,
    ];
    const [low, high] = [-0.25 * item.height, item.height];
    return [boxOf([at(0, low), at(item.width, low), at(0, high), at(item.width, high)], viewport)];
  });
}

/** The part of a page's picture in `place`, with the page's own text in it. */
function cutOut(
  page: PagePicture,
  place: SlidePlace,
  text: readonly SlidePlace[],
): { picture: PagePicture; ownText: TextBox[] } | null {
  const left = Math.floor(place.left * page.width);
  const top = Math.floor(place.top * page.height);
  const width = Math.min(Math.ceil(place.width * page.width), page.width - left);
  const height = Math.min(Math.ceil(place.height * page.height), page.height - top);
  if (Math.min(width, height) < LEAST_SIDE) return null;
  const pixels = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) {
    const from = (top + row) * page.width + left;
    pixels.set(page.pixels.subarray(from, from + width), row * width);
  }
  const ownText = text
    .filter((each) => touch(each, place))
    .map((each) => ({
      left: each.left * page.width - left,
      top: each.top * page.height - top,
      right: (each.left + each.width) * page.width - left,
      bottom: (each.top + each.height) * page.height - top,
    }));
  return { picture: { width, height, pixels }, ownText };
}

/** A file with no picture in it isn't opened: a picture's own dictionary is never compressed. */
function namesAPicture(bytes: Uint8Array): boolean {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const name = "/Image";
  for (let at = file.indexOf(name); at !== -1; at = file.indexOf(name, at + name.length)) {
    // Not "/ImageC" or "/ImageMask", which a file with no picture names too.
    if (!/[A-Za-z]/.test(String.fromCharCode(file[at + name.length] ?? 0))) return true;
  }
  return false;
}

/** `scans`: pages read from their picture as a whole. `done`: pages whose pictures are read. */
export async function* pdfPictures(
  bytes: Uint8Array,
  {
    password,
    scans,
    done,
  }: { password?: string; scans: readonly number[]; done: readonly number[] },
): AsyncGenerator<NextPicture> {
  if (!namesAPicture(bytes)) return;
  const { getDocument, OPS } = await loadPdfJs();
  const task = getDocument({
    // pdf.js may take ownership of the buffer, so give it a copy.
    data: new Uint8Array(bytes),
    ...(password !== undefined && { password }),
    ...pdfjsDataUrls(),
    cMapPacked: true,
    disableFontFace: true,
    useSystemFonts: false,
    maxImageSize: PICTURE_LIMITS.maxPixels,
    verbosity: 0,
  });
  try {
    const document = await task.promise;
    const placed = new Map<number, Placed[]>();
    for (let number = 1; number <= document.numPages; number++) {
      if (scans.includes(number)) continue;
      const page = await document.getPage(number);
      const pictures = await placedOn(page, OPS);
      page.cleanup();
      if (pictures.length > 0) placed.set(number, pictures);
      yield { looking: true };
    }
    const repeated = repeatedPictures([...placed.values()]);
    for (const [number, pictures] of placed) {
      if (done.includes(number)) continue;
      const shown = pictures.filter((each) => !repeated(each) && each.width * each.height < FILLS);
      const regions = pictureRegions(shown);
      if (regions.length === 0) continue;
      const page = await document.getPage(number);
      const text = await textOn(page);
      const { picture } = await pagePicture(page, document.canvasFactory as CanvasFactory);
      page.cleanup();
      for (const [index, place] of regions.entries()) {
        const cut = cutOut(picture, place, text);
        if (!cut) continue;
        const ownPixels = pixelsOf(place, shown);
        yield { found: { unit: number, source: String(index + 1), place, ownPixels, ...cut } };
      }
    }
  } finally {
    await task.destroy();
  }
}
