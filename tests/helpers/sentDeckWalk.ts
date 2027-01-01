/** A User correcting a deck in random order, and what the file they send must hold each time. */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Core } from "../../src/core";
import type { DeckEdit, LeftFigures } from "../../src/core/api";
import { MAX_WAITING_PER_DECK } from "../../src/core/decks/proposals";
import { readDeckStructure } from "../../src/core/decks/readDeck";
import { hashBytes } from "../../src/core/documents/files";
import { descendants, parseXml } from "../../src/core/documents/formats/xml";
import type { ShapeEdit } from "../../src/core/exports/pptxPatch/shapeEdit";
import { connectLegacyAgent } from "./agents";
import { addAndProcess } from "./documents";
import { unzip } from "./docx";
import { handOver, started, structured } from "./handedFiles";
import { random } from "./random";
import {
  boxAt,
  type Changed,
  editedOf,
  fitAt,
  type Letter,
  type Line,
  linesAt,
  type Place,
  placesOf,
  restOf,
  wordsOf,
  xmlOf,
} from "./sentDeckBodies";
import { type SentDeck, sentDeck } from "./sentDeckFile";
import { type Parts, packageFaults, tellsAdded } from "./sentPackage";
import { FIGURE, figuresIn, type Random } from "./sentWords";

type App = Awaited<ReturnType<typeof started>>;

/** One app, its Library and an AI program connected to it, for some decks in turn. */
export async function openDeckApp() {
  let clock = Date.parse("2026-10-02T09:00:00Z");
  // Each look at the clock is a minute on, so no hourly limit is met.
  const now = () => {
    clock += 60_000;
    return new Date(clock);
  };
  const app = await started([], { adapters: { now }, asItLands: false });
  return { app, now, core: app.core as Core, agent: await connectLegacyAgent(app.writer.launch) };
}
export type DeckApp = Awaited<ReturnType<typeof openDeckApp>>;

interface Step {
  id: string;
  before: Uint8Array;
  after: Uint8Array;
}

interface Suggestion {
  id: string;
  expect: Expected;
  /** What it is about, as the deck had it then. */
  had: string;
}

/** What a change is to leave: the lines of each place written, and what else it may touch. */
interface Expected {
  lines: { place: Place; lines: Line[] }[];
  changed: Changed[];
  notes?: { slide: number; lines: Line[] };
  chart?: { slide: number; series: number; values: number[] };
}

const plain = (letter: string): Letter => ({ letter, source: null, look: null, field: false });
const typed = (text: string) => [...text].map(plain);

export class DeckWalk {
  readonly faults: string[] = [];
  readonly steps: string[] = [];
  readonly deck: SentDeck;
  private readonly rng: Random;
  private readonly handed: boolean;
  bytes: Uint8Array;
  private path = "";
  private documentId = "";
  private sitting: { id: string; steps: Step[]; done: number } | null = null;
  private suggestions: Suggestion[] = [];
  private undoable: { id: string; before: Uint8Array } | null = null;
  /** The deck before anything was corrected in this app, and the figures corrected on its slides since. */
  private began: Uint8Array;
  /** Figures another figure took the place of, since words were last cut. */
  private replaced = new Set<string>();

  constructor(
    seed: number,
    private readonly at: DeckApp,
  ) {
    this.rng = random(seed);
    this.deck = sentDeck(this.rng);
    this.handed = this.rng.next() < 0.4;
    this.bytes = new Uint8Array(this.deck.bytes);
    this.began = this.bytes;
  }

  private get app(): App {
    return this.at.app;
  }

  private say(line: string) {
    this.faults.push(line);
  }

  async open(seed: number) {
    this.path = join(this.app.files, `Review ${seed}.pptx`);
    await writeFile(this.path, this.bytes);
    if (this.handed) return this.hand();
    const [document] = await addAndProcess(this.at.core, [this.path]);
    if (!document) throw new Error("not added");
    await this.at.core.assignDocumentGroup(document.id, this.app.coast.id);
    this.documentId = document.id;
  }

  private async hand() {
    const answer = await handOver(this.at.agent, { path: this.path, folderId: this.app.coast.id });
    const { fileId } = structured<{ fileId: string }>(answer);
    this.documentId = (await this.read(fileId)).documentId;
  }

  private async read(documentId: string) {
    const answer = await this.at.agent.callTool({ name: "read_deck", arguments: { documentId } });
    return structured<{ documentId: string; version: string }>(answer);
  }

  /** What a slide says, over every copy of its shapes. */
  private xml(slide: number) {
    return xmlOf(unzip(this.bytes), `ppt/slides/slide${slide}.xml`);
  }

  private get places(): Place[] {
    const parts = unzip(this.bytes);
    return [...parts.keys()].flatMap((name) => {
      const slide = Number(/^ppt\/slides\/slide(\d+)\.xml$/.exec(name)?.[1]);
      return slide ? placesOf(xmlOf(parts, name), slide, name) : [];
    });
  }

  /** The lines changed as someone types: a figure, a word, a line more or less. */
  private rewritten(lines: readonly Line[], suggested: boolean): { lines: Line[]; kind: string } {
    const { next, pick } = this.rng;
    const now = lines.map((each) => ({ ...each, letters: [...each.letters] }));
    const line = now[Math.floor(next() * now.length)];
    if (!line) return { lines: now, kind: "nothing" };
    const at = now.indexOf(line);
    const found = [...wordsOf(line).matchAll(FIGURE)];
    const kinds = ["figure", "figure", "words", "gone", "line", "line gone", "break"];
    let kind = pick(suggested ? kinds : [...kinds, "split", "joined"]);
    if (kind === "figure" && found.length === 0) kind = "words";
    if (["gone", "line gone", "joined"].includes(kind)) this.replaced.clear();
    // A figure's place counted in letters: no letter of these texts takes two units but an emoji.
    const { letters } = line;
    const spot = () => {
      const free = [...letters.keys(), letters.length].filter(
        (index) => !letters[index]?.field && !letters[index - 1]?.field,
      );
      return free.length > 0 ? pick(free) : letters.length;
    };
    const like = (index: number): Letter["source"] =>
      suggested ? null : (letters[index - 1]?.source ?? letters[index]?.source ?? null);
    const put = (index: number, out: number, text: string) => {
      const source = like(index);
      const look = suggested ? null : (letters[index - 1]?.look ?? letters[index]?.look ?? null);
      letters.splice(
        index,
        out,
        ...typed(text).map((each) =>
          each.letter === "\n" ||
          source === null ||
          look?.startsWith("br") ||
          look?.startsWith("fld")
            ? each
            : { ...each, source, look },
        ),
      );
    };
    switch (kind) {
      case "figure": {
        const one = pick(found);
        const index = one.index;
        // "Cost39,868", its space taken out by an earlier step, reads as a code, not a figure.
        if (!/[a-z]/i.test(wordsOf(line)[index - 1] ?? "")) this.replaced.add(one[0]);
        const source = letters[index]?.source ?? null;
        const look = letters[index]?.look ?? null;
        letters.splice(
          index,
          one[0].length,
          ...typed(this.deck.figure()).map((each) =>
            suggested ? each : { ...each, source, look },
          ),
        );
        break;
      }
      case "words":
        put(
          spot(),
          0,
          pick([" ", ""]) + this.deck.sentence() + pick(["", " ", ' <R&D> "x"', "\u{1F4C8}"]),
        );
        break;
      case "gone": {
        const from = spot();
        let to = from;
        while (to < letters.length && to < from + 12 && !letters[to]?.field) to++;
        letters.splice(from, to - from);
        break;
      }
      case "break":
        put(spot(), 0, "\n");
        break;
      case "split": {
        const index = spot();
        now.splice(at + 1, 0, { ...line, letters: letters.splice(index) });
        break;
      }
      case "joined": {
        const following = now[at + 1];
        if (following) {
          letters.push(...following.letters);
          now.splice(at + 1, 1);
        }
        break;
      }
      case "line":
        now.splice(Math.floor(next() * (now.length + 1)), 0, {
          source: null,
          look: null,
          letters: typed(this.deck.sentence()),
        });
        break;
      default:
        if (now.length > 1) now.splice(at, 1);
    }
    return { lines: now, kind };
  }

  private readonly acts: Record<string, () => Promise<void>> = {
    corrected: () => this.correct(),
    "corrected again": () => this.correct(),
    moved: () => this.move(),
    "a suggestion": () => this.suggest(),
    accepted: () => this.accept(),
    refused: async () => {
      const one = (await this.at.core.deckProposals(this.documentId)).at(-1);
      if (one) {
        await this.at.core.rejectDeckProposal(one.id);
        this.suggestions = this.suggestions.filter((each) => each.id !== one.id);
      }
    },
    undo: () => this.back("undo"),
    redo: () => this.back("redo"),
    "the suggestion taken back": async () => {
      const taken = this.undoable;
      if (!taken) return;
      this.undoable = null;
      const undone = await this.at.core.undoDeckProposal(taken.id);
      this.sitting = null;
      if (hashBytes(undone.bytes) !== hashBytes(taken.before)) this.say("not the deck from before");
      this.bytes = undone.bytes;
    },
    "the viewer closed": async () => {
      if (this.sitting) await this.at.core.closeDeckSitting(this.sitting.id);
      this.sitting = null;
    },
    "changed in another program": () => this.elsewhere(),
    "the app opened again": async () => {
      this.at.core = await this.app.restart(this.at.now);
      this.at.agent = await connectLegacyAgent(this.app.writer.launch);
      this.sitting = null;
      this.suggestions = [];
      this.undoable = null;
      this.began = this.bytes;
    },
    "put back": async () => {
      if (this.handed) return;
      const states = await this.at.core.keptDeckStates(this.documentId);
      const state = states.first ?? states.sitting;
      if (!state || state.contentHash === hashBytes(this.bytes)) return;
      const back = await this.at.core.restoreKeptDeck({
        documentId: this.documentId,
        keptId: state.id,
        shown: hashBytes(this.bytes),
      });
      if (hashBytes(back.bytes) !== state.contentHash) this.say("not the deck that was kept");
      this.bytes = back.bytes;
      this.sitting = null;
      this.undoable = null;
      this.began = this.bytes;
    },
  };

  private async edit(edits: ShapeEdit[], expected: Expected) {
    const edit = await this.at.core.editDeck({
      documentId: this.documentId,
      sittingId: this.sitting?.id ?? null,
      shown: hashBytes(this.bytes),
      edits,
    });
    const step = { before: this.bytes, after: this.saved(edit) };
    if (edit.kind !== "saved") return;
    if (this.sitting?.id !== edit.sittingId)
      this.sitting = { id: edit.sittingId, steps: [], done: 0 };
    this.sitting.steps.splice(this.sitting.done);
    this.sitting.steps.push({ id: edit.stepId, ...step });
    this.sitting.done++;
    this.undoable = null;
    this.compare(step.before, step.after, expected);
    this.checkTold(edit.leftFigures);
  }

  private saved(edit: DeckEdit): Uint8Array {
    if (edit.kind !== "saved") {
      this.say(`not saved: ${edit.why}`);
      return this.bytes;
    }
    this.bytes = edit.bytes;
    return edit.bytes;
  }

  private async correct() {
    const { pick, next } = this.rng;
    const count = next() < 0.2 ? 2 : 1;
    const edits: ShapeEdit[] = [];
    const expected: Expected = { lines: [], changed: [] };
    for (let index = 0; index < count; index++) {
      const place = pick(this.places);
      const [lines] = linesAt(this.xml(place.slide), place);
      if (!lines || expected.changed.some((each) => sameShape(each.place, place))) continue;
      const { lines: wanted, kind } = this.rewritten(lines, false);
      this.steps.push(`  ${kind} on ${place.slide}/${place.shape}${place.cell ?? ""}`);
      const { slide, shape, cell } = place;
      const paragraphs = editedOf(wanted);
      edits.push(
        cell
          ? { kind: "cell", slide, shape, row: cell[0], column: cell[1], paragraphs }
          : { kind: "text", slide, shape, paragraphs },
      );
      expected.lines.push({ place, lines: wanted });
      expected.changed.push({ place, words: true });
    }
    await this.edit(edits, expected);
  }

  private async move() {
    const { next, pick } = this.rng;
    const { structure } = await readDeckStructure(this.bytes);
    const { slide, shapes } = pick(structure.slides);
    const { shapeId } = pick(shapes);
    const box = {
      x: Math.round(next() * 400),
      y: Math.round(next() * 300),
      w: 80 + Math.round(next() * 300),
      h: 40 + Math.round(next() * 200),
    };
    const place = { slide, part: `ppt/slides/slide${slide}.xml`, shape: shapeId };
    this.steps.push(`  box on ${slide}/${shapeId}`);
    await this.edit([{ kind: "box", slide, shape: shapeId, box }], {
      lines: [],
      changed: [{ place, box: true }],
    });
    const now = (await readDeckStructure(this.bytes)).structure.slides
      .find((each) => each.slide === slide)
      ?.shapes.find((each) => each.shapeId === shapeId)?.box;
    for (const side of ["x", "y", "w", "h"] as const)
      if (Math.abs((now?.[side] ?? Number.NaN) - box[side]) > 1 || !now)
        this.say(`moved to ${JSON.stringify(now)} for ${JSON.stringify(box)}`);
  }

  private async back(way: "undo" | "redo") {
    const { sitting } = this;
    const step = sitting?.steps[way === "undo" ? sitting.done - 1 : sitting.done];
    if (!sitting || !step) return;
    this.replaced.clear();
    const edit = await (way === "undo"
      ? this.at.core.undoDeckEdit(sitting.id, step.id)
      : this.at.core.redoDeckEdit(sitting.id, step.id));
    const now = unzip(this.saved(edit));
    sitting.done += way === "undo" ? -1 : 1;
    const was = unzip(way === "undo" ? step.before : step.after);
    const other = differing(was, now);
    if (other.length > 0) this.say(`${way} left ${other.join(", ")} otherwise`);
    if (way === "undo" && sitting.done === 0 && hashBytes(this.bytes) !== hashBytes(step.before))
      this.say("everything undone, and other than it was");
  }

  private async suggest() {
    if ((await this.at.core.deckProposals(this.documentId)).length >= MAX_WAITING_PER_DECK) {
      this.steps.push("  a waiting suggestion refused");
      await this.acts.refused?.();
    }
    const { next, pick } = this.rng;
    const read = await this.read(this.documentId);
    if (read.version !== hashBytes(this.bytes)) this.say("the AI reads another version");
    const parts = unzip(this.bytes);
    const expect: Expected = { lines: [], changed: [] };
    const charts = [...parts.keys()].flatMap((name) => {
      const slide = Number(/^ppt\/charts\/chart(\d+)\.xml$/.exec(name)?.[1]);
      return slide || [];
    });
    const kind = next();
    let change: Record<string, unknown>;
    let how = "chart";
    if (kind < 0.25 && charts.length > 0) {
      const slide = pick(charts);
      const series = pick([0, 1]);
      const values = [0, 1].map(() => Number(this.deck.figure().replace(",", "")));
      change = { kind: "chartSeries", slide, shape: "5", series, values };
      expect.chart = { slide, series, values };
    } else if (kind < 0.45) {
      const slide = pick(this.places).slide;
      const lines = notesAt(parts, slide);
      const { lines: wanted, kind: done } = this.rewritten(
        lines.length > 0 ? lines : [blank()],
        true,
      );
      how = `${done} in the notes of ${slide}`;
      change = { kind: "notes", slide, paragraphs: wanted.map(wordsOf) };
      expect.notes = { slide, lines: wanted };
    } else {
      const place = pick(this.places);
      const [lines = []] = linesAt(this.xml(place.slide), place);
      const { lines: wanted, kind: done } = this.rewritten(lines, true);
      how = `${done} on ${place.slide}/${place.shape}${place.cell ?? ""}`;
      const { slide, shape, cell } = place;
      const paragraphs = wanted.map(wordsOf);
      change = cell
        ? { kind: "cell", slide, shape, row: cell[0], column: cell[1], paragraphs }
        : { kind: "text", slide, shape, paragraphs };
      expect.lines.push({ place, lines: wanted });
      expect.changed.push({ place, words: true, fit: !cell });
    }
    this.steps.push(`  ${how}`);
    const answer = await this.at.agent.callTool({
      name: "propose_deck_changes",
      arguments: {
        documentId: this.documentId,
        version: read.version,
        summary: "Corrected",
        changes: [change],
      },
    });
    if (answer.isError) {
      this.faults.push(`refused: ${change.kind}: ${JSON.stringify(answer.content).slice(0, 300)}`);
      return;
    }
    const { proposalId } = structured<{ proposalId: string }>(answer);
    this.suggestions.push({ id: proposalId, expect, had: this.standing(expect) });
  }

  /** The words with their fit, box, notes or chart a suggestion is about, as the deck has them. */
  private standing({ lines, notes, chart }: Expected): string {
    const parts = unzip(this.bytes);
    return JSON.stringify([
      lines.map(({ place }) => [
        linesAt(this.xml(place.slide), place),
        boxAt(this.xml(place.slide), place),
        fitAt(this.xml(place.slide), place),
      ]),
      notes && notesAt(parts, notes.slide),
      chart && xmlOf(parts, `ppt/charts/chart${chart.slide}.xml`),
    ]);
  }

  private async accept() {
    if (this.suggestions.length === 0) return;
    const one = this.rng.pick(this.suggestions);
    this.suggestions = this.suggestions.filter((each) => each !== one);
    const before = this.bytes;
    let accepted: Awaited<ReturnType<Core["acceptDeckProposal"]>>;
    try {
      accepted = await this.at.core.acceptDeckProposal(one.id);
    } catch (error) {
      // Asked again only where the User changed the same words since.
      if (this.standing(one.expect) === one.had)
        this.faults.push(`refused: accept: ${(error as Error).message}`);
      return;
    }
    this.bytes = accepted.bytes;
    this.sitting = null;
    this.undoable = { id: accepted.undoId, before };
    this.compare(before, accepted.bytes, one.expect);
    this.checkTold(accepted.leftFigures);
  }

  /** Another program saves the User's file: nothing of the app's may be written over it. */
  private async elsewhere() {
    const parts = unzip(await readFile(this.path));
    const place = this.rng.pick(this.places);
    const now = new Map<string, string>();
    const xml = xmlOf(parts, place.part).replace(FIGURE, (figure) => {
      const other = now.get(figure) ?? this.deck.figure();
      now.set(figure, other);
      return other;
    });
    const { buildZip } = await import("./zip");
    const saved = buildZip(
      [...parts].map(([name, data]) => ({ name, data: name === place.part ? xml : data })),
    );
    await writeFile(this.path, saved);
    const { sitting } = this;
    this.sitting = null;
    this.suggestions = [];
    this.undoable = null;
    if (this.handed) {
      await this.hand();
      this.bytes = new Uint8Array(saved);
      this.began = this.bytes;
      return;
    }
    const last = sitting?.steps[sitting.done - 1];
    if (sitting && last) {
      const refused = await this.at.core.undoDeckEdit(sitting.id, last.id).then(
        () => false,
        () => true,
      );
      if (!refused) this.say("Undo wrote over what another program saved");
    }
    this.bytes = new Uint8Array(saved);
    this.began = this.bytes;
    if (!(await readFile(this.path)).equals(saved)) this.say("another program's file written over");
  }

  /** What was to change did, as it was to, and nothing else. */
  private compare(from: Uint8Array, to: Uint8Array, expected: Expected) {
    const [before, after] = [unzip(from), unzip(to)];
    const touched = new Set(expected.changed.map((each) => each.place.part));
    for (const { place, lines } of expected.lines) {
      for (const copy of linesAt(xmlOf(after, place.part), place)) this.checkLines(lines, copy);
    }
    for (const part of touched) {
      const own = expected.changed.filter((each) => each.place.part === part);
      const [was, now] = [before, after].map((each) => restOf(xmlOf(each, part), own));
      if (was !== now) this.say(`${part}, beside what was corrected: ${difference(was, now)}`);
    }
    // The picture of the first page goes with the page it shows (#5002).
    const allowed = [/^docProps\/thumbnail\.jpeg$/, /^_rels\/\.rels$/];
    allowed.push(...[...touched].map((each) => new RegExp(`^${each}$`)));
    if (expected.notes) {
      const { slide, lines } = expected.notes;
      const name = notesPart(before, slide);
      allowed.push(
        name
          ? new RegExp(`^${name}$`)
          : new RegExp(
              `^(?:ppt/notes.*|ppt/theme/.*|ppt/slides/_rels/slide${slide}.xml.rels|ppt/presentation.xml|ppt/_rels/presentation.xml.rels|\\[Content_Types\\].xml)$`,
            ),
      );
      this.checkLines(lines, notesAt(after, slide));
    }
    if (expected.chart) {
      const { slide, series, values } = expected.chart;
      const name = `ppt/charts/chart${slide}.xml`;
      allowed.push(new RegExp(`^${name}$`), new RegExp(`^ppt/embeddings/Data${slide}.xlsx$`));
      const drawn = chartValues(xmlOf(after, name))[series];
      if (drawn?.join() !== values.join()) this.say(`the chart draws ${drawn} for ${values}`);
      const rest = (xml: string) => xml.replace(/<c:v>[^<]*<\/c:v>/g, "");
      if (rest(xmlOf(before, name)) !== rest(xmlOf(after, name)))
        this.say(
          `${name}, beside its values: ${difference(rest(xmlOf(before, name)), rest(xmlOf(after, name)))}`,
        );
    }
    const other = differing(before, after).filter(
      (name) => !allowed.some((each) => each.test(name)),
    );
    if (other.length > 0) this.say(`changed too: ${other.join(", ")}`);
  }

  private checkLines(wanted: readonly Line[], now: readonly Line[]) {
    const [words, are] = [wanted.map(wordsOf), now.map(wordsOf)];
    if (JSON.stringify(words) !== JSON.stringify(are)) {
      this.say(`says ${JSON.stringify(are)} for ${JSON.stringify(words)}`);
      return;
    }
    wanted.forEach((line, at) => {
      const own = now[at];
      if (line.look !== null && line.look !== own?.look)
        this.say(`the paragraph ${JSON.stringify(words[at])} took ${own?.look} for ${line.look}`);
      const off = line.letters.findIndex(
        ({ look }, index) => look !== null && look !== own?.letters[index]?.look,
      );
      if (off >= 0)
        this.say(
          `${JSON.stringify(words[at])} at ${off}: ${own?.letters[off]?.look} for ${line.letters[off]?.look}`,
        );
    });
  }

  /**
   * A figure replaced on every slide that still stands where a slide doesn't show it is told; one in
   * a sentence that was cut isn't.
   */
  private checkTold(told: LeftFigures | undefined) {
    const [was, now] = [unzip(this.began), unzip(this.bytes)];
    const onSlides = (parts: Parts) =>
      new Set(
        [...parts].flatMap(([name, data]) =>
          /^ppt\/slides\/[^/]*\.xml$/.test(name)
            ? descendants(parseXml(data.toString("utf8")), "a:p").flatMap((each) =>
                figuresIn(
                  descendants(each, "a:t")
                    .map((t) => t.children.join(""))
                    .join(""),
                ),
              )
            : [],
        ),
      );
    const still = onSlides(now);
    const gone = [...onSlides(was)].filter((each) => !still.has(each) && this.replaced.has(each));
    const beside = [...now]
      .filter(([name]) =>
        /^(?:ppt\/(?:notesSlides|charts)\/[^/]*\.xml|docProps\/core\.xml)$/.test(name),
      )
      .map(([, data]) =>
        data
          .toString("utf8")
          .replace(/<\/a:p>/g, "\n")
          .replace(/<[^>]*>/g, ""),
      )
      .concat(
        [...now].flatMap(([name, data]) =>
          name.startsWith("ppt/slides/slide")
            ? [...data.toString("utf8").matchAll(/descr="([^"]*)"/g)].map((each) => each[1] ?? "")
            : [],
        ),
      )
      .join("\n");
    const left = gone.filter((each) => beside.includes(each));
    const missing = left.filter((each) => !told?.figures.some((one) => one.includes(each)));
    if (missing.length > 0) this.say(`${missing.join(" ")} still stands off the slides, untold`);
  }

  async step() {
    const act = this.rng.pick(Object.keys(this.acts));
    this.steps.push(act);
    await this.acts[act]?.();
  }

  async check() {
    const parts = unzip(this.bytes);
    for (const each of packageFaults(parts)) this.say(each);
    for (const each of tellsAdded(unzip(this.deck.bytes), parts, [
      this.app.dataDir,
      this.documentId,
    ]))
      this.say(each);
    if (!this.handed && hashBytes(await readFile(this.path)) !== hashBytes(this.bytes))
      this.say("the User's file isn't the deck shown");
    const { structure } = await readDeckStructure(this.bytes);
    for (const { slide, shapes } of structure.slides) {
      const xml = xmlOf(parts, `ppt/slides/slide${slide}.xml`);
      for (const place of placesOf(xml, slide, "")) {
        if (place.cell) continue;
        const [lines = []] = linesAt(xml, place);
        const read = shapes.find((each) => each.shapeId === place.shape)?.paragraphs ?? [];
        if (
          JSON.stringify(read) !== JSON.stringify(lines.map(wordsOf)) &&
          lines.some((each) => each.letters.length)
        )
          this.say(
            `read again on ${slide}/${place.shape}: ${JSON.stringify(read)} for ${JSON.stringify(lines.map(wordsOf))}`,
          );
      }
    }
    for (const [name, data] of parts) {
      const at = /^ppt\/charts\/chart(\d+)\.xml$/.exec(name)?.[1];
      if (at)
        this.checkChart(
          chartValues(data.toString("utf8")),
          parts.get(`ppt/embeddings/Data${at}.xlsx`),
        );
    }
  }

  /** The chart, its cells and every formula on them say one thing. */
  private checkChart(drawn: number[][], workbook: Buffer | undefined) {
    const book = unzip(workbook ?? Buffer.alloc(0));
    const cells = (name: string) =>
      new Map(
        descendants(parseXml(xmlOf(book, name)), "c").map((each) => [
          each.attrs.r ?? "",
          descendants(each, "v")[0]?.children.join("") ?? "",
        ]),
      );
    const data = cells("xl/worksheets/sheet1.xml");
    const value = (ref: string) => (data.get(ref) ? Number(data.get(ref)) : Number.NaN);
    const [north = [], south = [], total = []] = drawn;
    for (const [column, series] of [
      ["B", north],
      ["C", south],
      ["D", total],
    ] as const) {
      series.forEach((each, index) => {
        if (value(`${column}${index + 2}`) !== each)
          this.say(
            `the chart draws ${each}, its cell ${column}${index + 2} holds ${value(`${column}${index + 2}`)}`,
          );
      });
      const sum = series.reduce((all, each) => all + each, 0);
      const held = value(`${column}${series.length + 2}`);
      if (held !== sum && !Number.isNaN(held))
        this.say(`the hidden sum of ${column} holds ${held} for ${sum}`);
    }
    total.forEach((each, index) => {
      const sum = (north[index] ?? 0) + (south[index] ?? 0);
      if (each !== sum) this.say(`the chart draws a total of ${each} for ${sum}`);
    });
    const other = cells("xl/worksheets/sheet2.xml").get("A1");
    if (other && Number(other) !== (north[0] ?? 0) * 2)
      this.say(`a hidden sheet holds ${other} for ${(north[0] ?? 0) * 2}`);
  }

  async undoneWhole() {
    const { sitting } = this;
    const first = sitting?.steps[0]?.before;
    while (sitting && sitting.done > 0 && this.faults.length === 0) await this.back("undo");
    if (first && hashBytes(first) !== hashBytes(this.bytes))
      this.say("everything undone, and other than it was");
  }

  get more() {
    return this.rng.next() < 0.88;
  }
}

const blank = (): Line => ({ source: null, look: null, letters: [] });

const sameShape = (one: Place, two: Place) => one.slide === two.slide && one.shape === two.shape;

const notesPart = (parts: Parts, slide: number): string | null => {
  const relations = xmlOf(parts, `ppt/slides/_rels/slide${slide}.xml.rels`);
  const target = /Target="\.\.\/(notesSlides\/[^"]*)"/.exec(relations)?.[1];
  return target ? `ppt/${target}` : null;
};

const notesAt = (parts: Parts, slide: number): Line[] => {
  const part = notesPart(parts, slide);
  if (!part) return [];
  const xml = xmlOf(parts, part);
  const shape = /<p:cNvPr id="(\d+)"[^>]*>(?:(?!<\/p:sp>).)*?<p:ph type="body"/s.exec(
    xml.slice(xml.indexOf('name="Notes') - 20),
  )?.[1];
  return linesAt(xml, { slide, part: "", shape: shape ?? "" })[0] ?? [];
};

const chartValues = (xml: string) =>
  descendants(parseXml(xml), "c:val").map((each) =>
    descendants(each, "c:v").map((value) => Number(value.children.join(""))),
  );

const differing = (before: Parts, after: Parts) =>
  [...new Set([...before.keys(), ...after.keys()])].filter((name) => {
    const [was, now] = [before.get(name), after.get(name)];
    return !was || !now || !was.equals(now);
  });

function difference(was = "", now = ""): string {
  let at = 0;
  while (at < was.length && was[at] === now[at]) at++;
  return `${was.slice(Math.max(0, at - 60), at + 160)} ==> ${now.slice(Math.max(0, at - 60), at + 160)}`;
}

/** One deck, corrected and sent: the steps taken, and what broke after which. */
export async function walkDeck(seed: number, app: DeckApp) {
  const each = new DeckWalk(seed, app);
  try {
    await each.open(seed);
    await each.check();
    for (let at = 0; each.faults.length === 0 && at < 14 && each.more; at++) {
      await each.step();
      await each.check();
    }
    if (each.faults.length === 0) await each.undoneWhole();
  } catch (error) {
    each.faults.push(`threw: ${(error as Error).stack?.split("\n").slice(0, 7).join(" | ")}`);
  }
  return each;
}
