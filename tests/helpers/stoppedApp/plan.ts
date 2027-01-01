/** Seeded everyday work as a list a process can follow, one gesture of the User's a step (#5195). */
import { random } from "../random";

export type Step =
  | { do: "note"; title: string; folder: string | null }
  | { do: "type"; note: string; text: string }
  | { do: "pasteText"; note: string; lines: string[] }
  | { do: "pastePicture"; note: string }
  | { do: "undoTyping"; note: string }
  | { do: "renameNote"; note: string; to: string }
  | { do: "duplicateNote"; note: string }
  | { do: "deleteNote"; note: string }
  | { do: "restoreNote"; note: string }
  | { do: "deleteForGood"; note: string }
  | { do: "keepVersion"; note: string; name: string }
  | { do: "backToVersion"; note: string; name: string }
  | { do: "addFiles"; files: { name: string; lines: string[] }[]; folder: string | null }
  | { do: "linkFolder"; folder: string; files: { name: string; lines: string[] }[] }
  | { do: "saveLinkedFile"; folder: string; file: string; lines: string[] }
  | { do: "removeLinkedFolder"; folder: string }
  | { do: "renameFile"; file: string; to: string }
  | { do: "deleteFiles"; files: string[] }
  | { do: "restoreFile"; file: string }
  | { do: "newVersion"; file: string; added: string }
  | { do: "highlight"; file: string; line: string }
  | { do: "folder"; name: string; parent: string | null }
  | { do: "renameFolder"; folder: string; to: string }
  | { do: "deleteFolder"; folder: string }
  | { do: "restoreFolder"; folder: string }
  | { do: "file"; notes: string[]; files: string[]; folder: string | null }
  | { do: "language"; language: "en" | "zh-CN" }
  | { do: "author"; name: string }
  | { do: "key"; provider: "anthropic" | "openai"; key: string }
  | { do: "removeKey" }
  | { do: "openTab"; note: string }
  | { do: "closeTab" }
  | { do: "export"; note: string; format: "docx" | "html" | "markdown" | "pdf" }
  | { do: "exportAgain"; note: string; format: "docx" | "html" | "markdown" | "pdf" }
  | { do: "startCall"; title: string }
  | { do: "talk"; seconds: number }
  | { do: "pauseCall" }
  | { do: "resumeCall" }
  | { do: "stopCall" }
  | { do: "keepLastAudio" }
  | { do: "ask"; note: string; words: string }
  | { do: "askToChange"; note: string; line: string }
  | { do: "undoAiChange" }
  | { do: "redoAiChange" }
  | { do: "exportFigures"; note: string }
  | { do: "addDeck"; deck: string; text: string }
  | { do: "editDeck"; deck: string; text: string }
  | { do: "undoDeckEdit"; deck: string }
  | { do: "putDeckBack"; deck: string }
  | { do: "askForDeckChange"; note: string; deck: string; text: string }
  | { do: "answerDeckChange"; deck: string; accept: boolean }
  | { do: "citeFile"; note: string; file: string; quote: string }
  | { do: "checkNote"; note: string }
  | { do: "checkFile"; file: string };

/** The stations' log: what the files say and the Notes repeat, so a check has something to find. */
export function planOf(seed: number, length: number, namespace = ""): Step[] {
  const line = (at: number) => `${namespace}Station ${at} logged ${at + 10} high tides in March.`;
  const { next, pick } = random(seed);
  const within = (most: number) => Math.floor(next() * most);
  const lines = (count: number) => Array.from({ length: count }, () => line(1 + within(400)));
  let made = 0;
  const name = (word: string) => `${namespace}${word} ${++made}`;

  const notes: string[] = [];
  const deletedNotes: string[] = [];
  const typed = new Map<string, number>();
  const versions = new Map<string, string[]>();
  const files = new Map<string, string[]>();
  const deletedFiles: string[] = [];
  const marked = new Set<string>();
  const linked = new Map<string, string[]>();
  const folders: string[] = [];
  const parents = new Map<string, string | null>();
  const deletedFolders: string[] = [];
  const exported: { note: string; format: "docx" | "html" | "markdown" | "pdf" }[] = [];
  let key = false;
  let tabs = 0;
  let call: "none" | "recording" | "paused" = "none";
  let aiChange: "none" | "done" | "undone" = "none";
  const decks = new Map<string, { edits: number; edited: boolean; waiting: boolean }>();
  const steps: Step[] = [];

  const take = (list: string[]) => list.splice(within(list.length), 1)[0] as string;
  const newFile = () => {
    const file = { name: name("Log"), lines: lines(3 + within(12)) };
    return file;
  };

  const choices: [number, () => Step | null][] = [
    [
      3,
      () => {
        const title = name("Note");
        notes.push(title);
        return {
          do: "note",
          title,
          folder: folders.length > 0 && next() < 0.5 ? pick(folders) : null,
        };
      },
    ],
    [
      10,
      () => {
        if (notes.length === 0) return null;
        const note = pick(notes);
        typed.set(note, (typed.get(note) ?? 0) + 1);
        return { do: "type", note, text: line(1 + within(400)) };
      },
    ],
    [
      2,
      () =>
        notes.length === 0
          ? null
          : { do: "pasteText", note: pick(notes), lines: lines(40 + within(200)) },
    ],
    [1, () => (notes.length === 0 ? null : { do: "pastePicture", note: pick(notes) })],
    [
      2,
      () => {
        const note = [...typed].find(([title, count]) => count > 0 && notes.includes(title))?.[0];
        if (!note) return null;
        typed.set(note, 0);
        return { do: "undoTyping", note };
      },
    ],
    [
      1,
      () => {
        if (notes.length === 0) return null;
        const note = take(notes);
        const to = name("Renamed");
        notes.push(to);
        typed.set(to, typed.get(note) ?? 0);
        versions.set(to, versions.get(note) ?? []);
        for (const each of exported) if (each.note === note) each.note = to;
        return { do: "renameNote", note, to };
      },
    ],
    [1, () => (notes.length === 0 ? null : { do: "duplicateNote", note: pick(notes) })],
    [
      2,
      () => {
        if (notes.length === 0) return null;
        const note = take(notes);
        deletedNotes.push(note);
        return { do: "deleteNote", note };
      },
    ],
    [
      2,
      () => {
        if (deletedNotes.length === 0) return null;
        const note = take(deletedNotes);
        if (next() < 0.25) return { do: "deleteForGood", note };
        notes.push(note);
        typed.set(note, 0);
        return { do: "restoreNote", note };
      },
    ],
    [
      1,
      () => {
        if (notes.length === 0) return null;
        const note = pick(notes);
        const version = name("Draft");
        versions.set(note, [...(versions.get(note) ?? []), version]);
        return { do: "keepVersion", note, name: version };
      },
    ],
    [
      1,
      () => {
        const note = notes.find((each) => (versions.get(each)?.length ?? 0) > 0);
        if (!note) return null;
        typed.set(note, 0);
        return { do: "backToVersion", note, name: pick(versions.get(note) ?? []) };
      },
    ],
    [
      5,
      () => {
        const added = Array.from({ length: 1 + within(4) }, newFile);
        for (const file of added) files.set(file.name, file.lines);
        return {
          do: "addFiles",
          files: added,
          folder: folders.length > 0 && next() < 0.5 ? pick(folders) : null,
        };
      },
    ],
    [
      2,
      () => {
        if (linked.size > 1) return null;
        const folder = name("Shared");
        const inIt = Array.from({ length: 2 + within(8) }, newFile);
        linked.set(
          folder,
          inIt.map((file) => file.name),
        );
        return { do: "linkFolder", folder, files: inIt };
      },
    ],
    [
      2,
      () => {
        if (call !== "none") return null;
        const folder = [...linked.keys()][0];
        if (!folder) return null;
        return {
          do: "saveLinkedFile",
          folder,
          file: pick(linked.get(folder) ?? []),
          lines: lines(5 + within(10)),
        };
      },
    ],
    [
      1,
      () => {
        const folder = [...linked.keys()][0];
        if (!folder) return null;
        linked.delete(folder);
        return { do: "removeLinkedFolder", folder };
      },
    ],
    [
      2,
      () => {
        const file = [...files.keys()].at(within(Math.max(files.size, 1)));
        if (!file) return null;
        const to = name("Report");
        files.set(to, files.get(file) ?? []);
        files.delete(file);
        if (marked.delete(file)) marked.add(to);
        return { do: "renameFile", file, to };
      },
    ],
    [
      2,
      () => {
        const chosen = [...files.keys()].slice(0, 1 + within(3));
        if (chosen.length === 0) return null;
        for (const file of chosen) {
          files.delete(file);
          deletedFiles.push(file);
        }
        return { do: "deleteFiles", files: chosen };
      },
    ],
    [
      2,
      () => {
        if (deletedFiles.length === 0) return null;
        const file = take(deletedFiles);
        return { do: "restoreFile", file };
      },
    ],
    [
      2,
      () => {
        // A file the User renamed keeps that name; one they didn't takes its new version's.
        if (call !== "none") return null;
        const [file, added] = [...files.keys()].filter(
          (each) => !marked.has(each) && each.startsWith(`${namespace}Log `),
        );
        if (!file || !added) return null;
        files.delete(file);
        return { do: "newVersion", file, added };
      },
    ],
    [
      2,
      () => {
        if (call !== "none") return null;
        const [file, written] = [...files].at(-1) ?? [];
        const first = written?.[0];
        if (!file || !first || marked.has(file)) return null;
        marked.add(file);
        return { do: "highlight", file, line: first };
      },
    ],
    [
      2,
      () => {
        const folder = name("Folder");
        const parent = folders.length > 0 && next() < 0.5 ? pick(folders) : null;
        folders.push(folder);
        parents.set(folder, parent);
        return { do: "folder", name: folder, parent };
      },
    ],
    [
      1,
      () => {
        if (folders.length === 0) return null;
        const folder = take(folders);
        const to = name("Case");
        folders.push(to);
        parents.set(to, parents.get(folder) ?? null);
        for (const [child, parent] of parents) if (parent === folder) parents.set(child, to);
        return { do: "renameFolder", folder, to };
      },
    ],
    [
      1,
      () => {
        const inner = folders.filter((each) => !folders.some((of) => parents.get(of) === each));
        if (inner.length === 0) return null;
        const folder = pick(inner);
        folders.splice(folders.indexOf(folder), 1);
        deletedFolders.push(folder);
        return { do: "deleteFolder", folder };
      },
    ],
    [
      1,
      () => {
        if (deletedFolders.length === 0) return null;
        const folder = take(deletedFolders);
        folders.push(folder);
        return { do: "restoreFolder", folder };
      },
    ],
    [
      2,
      () => {
        if (notes.length + files.size === 0) return null;
        return {
          do: "file",
          notes: notes.slice(0, within(3)),
          files: [...files.keys()].slice(0, 1 + within(3)),
          folder: folders.length > 0 && next() < 0.8 ? pick(folders) : null,
        };
      },
    ],
    [1, () => ({ do: "language", language: pick(["en", "zh-CN"] as const) })],
    [1, () => ({ do: "author", name: name("Author") })],
    [
      1,
      () => {
        key = true;
        return {
          do: "key",
          provider: pick(["anthropic", "openai"] as const),
          key: `sk-made-up-${++made}`,
        };
      },
    ],
    [
      1,
      () => {
        if (!key) return null;
        key = false;
        return { do: "removeKey" };
      },
    ],
    [
      2,
      () => {
        if (notes.length === 0) return null;
        tabs++;
        return { do: "openTab", note: pick(notes) };
      },
    ],
    [
      1,
      () => {
        if (tabs === 0) return null;
        tabs = 0;
        return { do: "closeTab" };
      },
    ],
    [
      3,
      () => {
        if (notes.length === 0) return null;
        const note = pick(notes);
        const format = pick(["docx", "html", "markdown", "pdf"] as const);
        exported.push({ note, format });
        return { do: "export", note, format };
      },
    ],
    [
      2,
      () => {
        const one = exported.find((each) => notes.includes(each.note));
        return one ? { do: "exportAgain", ...one } : null;
      },
    ],
    [
      2,
      () => {
        if (call !== "none") return null;
        call = "recording";
        return { do: "startCall", title: name("Call") };
      },
    ],
    [4, () => (call === "recording" ? { do: "talk", seconds: 3 + within(14) } : null)],
    [
      1,
      () => {
        if (call !== "recording") return null;
        call = "paused";
        return { do: "pauseCall" };
      },
    ],
    [
      2,
      () => {
        if (call !== "paused") return null;
        call = "recording";
        return { do: "resumeCall" };
      },
    ],
    [
      2,
      () => {
        if (call === "none") return null;
        call = "none";
        return { do: "stopCall" };
      },
    ],
    [
      2,
      () =>
        notes.length === 0
          ? null
          : { do: "ask", note: pick(notes), words: name("What about station") },
    ],
    [
      2,
      () => {
        if (notes.length === 0) return null;
        aiChange = "done";
        return { do: "askToChange", note: pick(notes), line: line(1 + within(400)) };
      },
    ],
    [
      1,
      () => {
        if (aiChange === "none") return null;
        aiChange = aiChange === "done" ? "undone" : "done";
        return { do: aiChange === "undone" ? "undoAiChange" : "redoAiChange" };
      },
    ],
    [1, () => (notes.length === 0 ? null : { do: "exportFigures", note: pick(notes) })],
    [
      1,
      () => {
        if (decks.size > 1 || call !== "none") return null;
        const deck = name("Deck");
        decks.set(deck, { edits: 0, edited: false, waiting: false });
        return { do: "addDeck", deck, text: line(1 + within(400)) };
      },
    ],
    [
      3,
      () => {
        const [deck, state] = [...decks].at(-1) ?? [];
        if (!deck || !state || state.waiting || call !== "none") return null;
        if (state.edits > 0 && next() < 0.3) {
          state.edits--;
          return { do: "undoDeckEdit", deck };
        }
        if (state.edited && next() < 0.3) {
          state.edits = 0;
          state.edited = false;
          return { do: "putDeckBack", deck };
        }
        state.edits++;
        state.edited = true;
        return { do: "editDeck", deck, text: line(1 + within(400)) };
      },
    ],
    [
      2,
      () => {
        const [deck, state] = [...decks][0] ?? [];
        if (!deck || !state || call !== "none") return null;
        if (state.waiting) {
          state.waiting = false;
          const accept = next() < 0.6;
          if (accept) {
            state.edits = 0;
            state.edited = true;
          }
          return { do: "answerDeckChange", deck, accept };
        }
        if (notes.length === 0) return null;
        state.waiting = true;
        return { do: "askForDeckChange", note: pick(notes), deck, text: line(1 + within(400)) };
      },
    ],
    [
      2,
      () => {
        const note = [...typed].find(([title, count]) => count > 0 && notes.includes(title))?.[0];
        return note && files.size > 0 && call === "none" ? { do: "checkNote", note } : null;
      },
    ],
    [
      1,
      () => {
        const file = [...files.keys()][0];
        return file && call === "none" ? { do: "checkFile", file } : null;
      },
    ],
  ];
  const weight = choices.reduce((sum, [each]) => sum + each, 0);
  while (steps.length < length) {
    let left = next() * weight;
    const chosen = choices.find(([each]) => {
      left -= each;
      return left < 0;
    });
    const step = chosen?.[1]();
    if (step) steps.push(step);
  }
  return steps;
}
