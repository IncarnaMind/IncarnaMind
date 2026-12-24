import { isAdHost } from "./adHosts";
import { PICTURE_LIMITS } from "./pictures";

/** What a picture is, by its own name: an author's face, a site's logo or an icon, not the article's. */
const NOT_THE_ARTICLES = /avatar|author|byline|profile|logo|icon|emoji|sprite|badge|gravatar/i;

/** The widest a picture is fetched at, of the sizes a `srcset` offers. */
const PREFERRED_WIDTH = 1600;

/** The address in a `srcset` of the widest size up to `PREFERRED_WIDTH`, else of the narrowest. */
function fromSrcset(srcset: string): string | null {
  const sizes = srcset
    .split(/,\s+(?=\S)/)
    .map((entry) => entry.trim().split(/\s+/))
    .flatMap(([address, descriptor]) => {
      if (!address) return [];
      const width = /^(\d+)w$/.exec(descriptor ?? "")?.[1];
      const density = /^([\d.]+)x$/.exec(descriptor ?? "")?.[1];
      return [{ address, width: width ? Number(width) : density ? Number(density) * 800 : 800 }];
    })
    .sort((a, b) => a.width - b.width);
  const within = sizes.filter((size) => size.width <= PREFERRED_WIDTH);
  return (within.at(-1) ?? sizes[0])?.address ?? null;
}

/**
 * Where to fetch an article's picture from, or null for one that isn't kept:
 * smaller than an icon by its own size, named as an avatar, a logo or an
 * icon, not on the web, or from an ad server or a tracker.
 */
export function pictureAddress(
  img: { getAttribute(name: string): string | null },
  base: string,
): string | null {
  for (const side of ["width", "height"]) {
    const size = Number.parseInt(img.getAttribute(side) ?? "", 10);
    if (Number.isInteger(size) && size < PICTURE_LIMITS.minSide) return null;
  }
  const names = ["class", "id", "src"].map((name) => img.getAttribute(name) ?? "").join(" ");
  if (NOT_THE_ARTICLES.test(names)) return null;
  const srcset = img.getAttribute("srcset") ?? img.getAttribute("data-srcset");
  const raw =
    (srcset && fromSrcset(srcset)) ??
    img.getAttribute("data-src") ??
    img.getAttribute("data-original") ??
    img.getAttribute("src");
  if (!raw || raw.startsWith("data:")) return null;
  const url = URL.parse(raw, base);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
  return isAdHost(url.hostname) ? null : url.href;
}
