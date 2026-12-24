/** What a deck and a Word file say of a picture they show: how much of it is cut off, its size on the page. */
import { descendants, type XmlElement } from "./xml";

/** The shares of a picture's sides its file cuts off; below 0 where it leaves room round it. */
export interface PictureCrop {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A picture on a slide. */
export interface ShownImage {
  /** As a part of the package. */
  part: string;
  alt: string;
  crop?: PictureCrop;
  /** Whether it is turned or mirrored in its place. */
  turned?: boolean;
}

const WHOLE = 100_000;
const EMU_PER_POINT = 12_700;
const TWIPS_PER_POINT = 20;
const A4 = { width: 595, height: 842 };

/** The crop of the picture `element` holds; undefined for one shown whole. */
export function cropOf(element: XmlElement): PictureCrop | undefined {
  const [rect] = descendants(element, "a:srcRect");
  const side = (name: string) => {
    const share = Number(rect?.attrs[name] ?? 0) / WHOLE;
    return Number.isFinite(share) ? share : 0;
  };
  const crop = { left: side("l"), top: side("t"), right: side("r"), bottom: side("b") };
  if (Object.values(crop).every((each) => each === 0)) return undefined;
  return crop.left + crop.right < 1 && crop.top + crop.bottom < 1 ? crop : undefined;
}

/** A picture in a Word file's text: which it is in the package, by its relationship, and its sides in points. */
export interface WordPicture {
  rel: string;
  width: number;
  height: number;
  crop?: PictureCrop;
}

/** A length of a VML shape's style, in points: "width:200pt". */
function styleLength(style: string, side: "width" | "height"): number {
  const found = new RegExp(`(?:^|;)\\s*${side}\\s*:\\s*([\\d.]+)(pt|in|cm|mm|px)?`, "i").exec(
    style,
  );
  const points = { pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, px: 0.75 };
  const unit = (found?.[2]?.toLowerCase() ?? "px") as keyof typeof points;
  return Number(found?.[1] ?? 0) * points[unit];
}

const sidesOf = (extent: XmlElement | undefined) => ({
  width: Number(extent?.attrs.cx ?? 0) / EMU_PER_POINT,
  height: Number(extent?.attrs.cy ?? 0) / EMU_PER_POINT,
});

/** The pictures of a drawing or an older picture, each of a group of them with its own size. */
export function wordPicturesIn(element: XmlElement): WordPicture[] {
  const pictures = descendants(element, "pic:pic");
  const extent = descendants(element, "wp:extent")[0];
  const drawn = pictures.length > 1 ? pictures : [element];
  const found = drawn.flatMap((each) => {
    const [blip] = descendants(each, "a:blip");
    if (!blip) return [];
    const crop = cropOf(each);
    return [
      {
        rel: blip.attrs["r:embed"] ?? blip.attrs["r:link"] ?? "",
        ...sidesOf(
          each === element ? extent : descendants(each, "a:ext").find(({ attrs }) => attrs.cx),
        ),
        ...(crop && { crop }),
      },
    ];
  });
  if (found.length > 0) return found;
  const [image] = descendants(element, "v:imagedata");
  if (!image) return [];
  const style = descendants(element, "v:shape")[0]?.attrs.style ?? "";
  return [
    {
      rel: image.attrs["r:id"] ?? "",
      width: styleLength(style, "width"),
      height: styleLength(style, "height"),
    },
  ];
}

/** The size of a Word file's pages, in points. */
export function wordSheet(root: XmlElement): { width: number; height: number } {
  const [size] = descendants(root, "w:pgSz");
  return {
    width: Number(size?.attrs["w:w"] ?? 0) / TWIPS_PER_POINT || A4.width,
    height: Number(size?.attrs["w:h"] ?? 0) / TWIPS_PER_POINT || A4.height,
  };
}
