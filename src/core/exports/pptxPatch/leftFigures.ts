import type { LeftFigures } from "../../api";
import { child, elements, local, type XmlElement } from "../../documents/formats/xml";
import {
  type ChangedText,
  leftFigures,
  mayHoldFigure,
  type PlaceText,
} from "../packagePatch/leftFigures";
import { descriptionsIn, drawnPlaces, propertyPlaces } from "../packagePatch/leftPlaces";
import { Deck, type DeckSlide, paragraphsOf } from "./deck";
import { notesBody } from "./notes";

/** The paragraphs of each text body a slide shows, its tables' cells included. */
function bodiesIn(element: XmlElement): string[][] {
  if (local(element.name) === "txBody") return [paragraphsOf(element)];
  // What an older PowerPoint would draw in place of what this one does.
  if (element.name === "mc:Fallback") return [];
  return elements(element).flatMap(bodiesIn);
}

/** The texts that differ, a paragraph at a time where none was added or taken out. */
function changedIn(before: readonly string[][], now: readonly string[][]): ChangedText[] {
  const whole = (bodies: readonly string[][]) => bodies.map((each) => each.join("\n"));
  const pairs =
    before.length !== now.length
      ? [{ before: whole(before).join("\n"), now: whole(now).join("\n") }]
      : now.flatMap((body, at) => {
          const was = before[at] ?? [];
          return was.length === body.length
            ? body.map((each, index) => ({ before: was[index] ?? "", now: each }))
            : [{ before: was.join("\n"), now: body.join("\n") }];
        });
  return pairs.filter((each) => each.before !== each.now);
}

async function slideBodies(deck: Deck, { part }: DeckSlide): Promise<string[][]> {
  const slide = await deck.pkg.part(part);
  return slide ? bodiesIn(slide.root) : [];
}

/** What a slide says where the User can't correct it on the slide. */
async function placesOf(deck: Deck, slide: DeckSlide, corrected: boolean): Promise<PlaceText[]> {
  const places: PlaceText[] = [];
  const part = await deck.pkg.part(slide.part);
  if (part) places.push(...descriptionsIn(part.root, "p:cNvPr"));
  // PowerPoint shows the slide without a damaged part of these, and so does the viewer.
  const notes = slide.notes && (await deck.pkg.part(slide.notes).catch(() => null));
  const body = notes ? notesBody(notes.root) : undefined;
  const words = body && child(body, "p:txBody");
  if (words) places.push(...paragraphsOf(words).map((text) => ({ kind: "notes" as const, text })));
  for (const { type, external, target } of (await deck.pkg.relationshipsOf(slide.part)).existing) {
    const kind = type.endsWith("/chart")
      ? ("chart" as const)
      : type.endsWith("/diagramData")
        ? ("diagram" as const)
        : null;
    const drawn = kind && !external && (await deck.pkg.part(target).catch(() => null));
    if (!kind || !drawn) continue;
    // A bare number another slide's chart draws is seldom the figure corrected here.
    places.push(...drawnPlaces(drawn.root, kind).filter((each) => corrected || !each.plotted));
  }
  return places;
}

/** Words changed on a slide of a deck, which may hold a figure corrected. */
export interface SlideChange extends ChangedText {
  /** The slide's part in the file. */
  slide: string;
}

/** The words of its slides that `now` says otherwise than `before`, a slide added or taken out apart. */
export async function slideChanges(before: Uint8Array, now: Uint8Array): Promise<SlideChange[]> {
  const was = Deck.open(before);
  const deck = Deck.open(now);
  const stood = new Set((await was.slides()).map((each) => each.part));
  const changes: SlideChange[] = [];
  for (const slide of await deck.slides()) {
    if (!stood.has(slide.part)) continue;
    if ((await was.pkg.text(slide.part)) === (await deck.pkg.text(slide.part))) continue;
    for (const each of changedIn(await slideBodies(was, slide), await slideBodies(deck, slide)))
      if (mayHoldFigure(each.before)) changes.push({ ...each, slide: slide.part });
  }
  return changes;
}

/**
 * The figures corrected by `changes` that the deck still says where the User can't correct them on
 * a slide. Null for none.
 */
export async function leftInDeck(
  changes: readonly SlideChange[],
  now: Uint8Array,
): Promise<LeftFigures | null> {
  if (changes.length === 0) return null;
  const deck = Deck.open(now);
  const corrected = new Set(changes.map((each) => each.slide));
  const texts: string[] = [];
  const places = await propertyPlaces(deck.pkg);
  for (const slide of await deck.slides()) {
    texts.push(...(await slideBodies(deck, slide)).flat());
    places.push(...(await placesOf(deck, slide, corrected.has(slide.part))));
  }
  return leftFigures(changes, () => texts, places);
}
